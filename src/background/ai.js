// Provider-agnostic LLM client + prompts. Runs in the extension service worker.
import "../shared/defaults.js";

const { DEFAULT_MODELS, DEFAULT_FAST_MODELS, DEFAULT_BASE_URLS } = globalThis.AIApplyDefaults;

// fast: simple, high-volume work (form answers, cover letters) goes to a cheaper model.
export function pickModel(settings, fast = false) {
  const provider = settings.provider || "anthropic";
  const main = settings.model || DEFAULT_MODELS[provider];
  return fast ? settings.fastModel || DEFAULT_FAST_MODELS[provider] || main : main;
}

export async function callAI(settings, { system, prompt, maxTokens = 2000, json = true, fast = false }) {
  const provider = settings.provider || "anthropic";
  const model = pickModel(settings, fast);
  if (provider === "claude-code" && !settings.apiKey) {
    throw new Error("Paste the Claude bridge token into AI Apply settings (run: node bridge/claude-bridge.mjs --token).");
  }
  if (provider !== "openai-compatible" && provider !== "claude-code" && !settings.apiKey) {
    throw new Error("No API key set. Open AI Apply settings and add your API key.");
  }

  if (provider === "anthropic") {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": settings.apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Anthropic API error ${res.status}: ${data?.error?.message || res.statusText}`);
    return (data.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
  }

  // OpenAI, the local Claude Code bridge, and OpenAI-compatible servers (Ollama, LM Studio, OpenRouter, Gemini, ...)
  const base = (provider === "openai" ? "https://api.openai.com/v1" : settings.baseUrl || DEFAULT_BASE_URLS[provider]).replace(/\/+$/, "");
  const body = {
    model,
    max_tokens: maxTokens,
    messages: [
      { role: "system", content: system },
      { role: "user", content: prompt },
    ],
  };
  if (json && provider === "openai") body.response_format = { type: "json_object" };
  const headers = { "content-type": "application/json" };
  if (settings.apiKey) headers.authorization = `Bearer ${settings.apiKey}`;
  let res;
  try {
    res = await fetch(`${base}/chat/completions`, { method: "POST", headers, body: JSON.stringify(body) });
  } catch (e) {
    if (provider === "claude-code") throw new Error("Can't reach the Claude bridge at " + base + ". Start it with: node bridge/claude-bridge.mjs");
    throw e;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`AI API error ${res.status}: ${data?.error?.message || res.statusText}`);
  return data.choices?.[0]?.message?.content || "";
}

export function parseJSON(text) {
  let t = String(text || "").trim();
  t = t.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "");
  try {
    return JSON.parse(t);
  } catch {
    const start = t.search(/[[{]/);
    const end = Math.max(t.lastIndexOf("}"), t.lastIndexOf("]"));
    if (start >= 0 && end > start) return JSON.parse(t.slice(start, end + 1));
    throw new Error("The AI response was not valid JSON.");
  }
}

const RESUME_SCHEMA = `{
  "name": string, "firstName": string, "lastName": string,
  "email": string, "phone": string, "headline": string (short professional title),
  "location": { "address": string, "city": string, "state": string, "zip": string, "country": string },
  "links": { "linkedin": string, "github": string, "portfolio": string, "other": string[] },
  "summary": string,
  "skills": string[],
  "experience": [{ "title": string, "company": string, "location": string, "start": string, "end": string, "bullets": string[] }],
  "education": [{ "school": string, "degree": string, "field": string, "start": string, "end": string, "details": string }],
  "projects": [{ "name": string, "link": string, "description": string, "bullets": string[] }],
  "certifications": string[]
}`;

function jobBlock(job) {
  if (!job) return "(no job description found)";
  return [
    job.title && `Job title: ${job.title}`,
    job.company && `Company: ${job.company}`,
    job.location && `Location: ${job.location}`,
    job.url && `URL: ${job.url}`,
    `Job description:\n${(job.description || "").slice(0, 12000) || "(not found on page)"}`,
  ]
    .filter(Boolean)
    .join("\n");
}

// Drop empty strings, arrays and objects so the prompt carries only real information.
export function compact(v) {
  if (Array.isArray(v)) {
    const a = v.map(compact).filter((x) => x !== undefined);
    return a.length ? a : undefined;
  }
  if (v && typeof v === "object") {
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      const c = compact(x);
      if (c !== undefined) o[k] = c;
    }
    return Object.keys(o).length ? o : undefined;
  }
  if (typeof v === "string") return v.trim() ? v.trim() : undefined;
  return v ?? undefined;
}

function hasParsedProfile(p) {
  return !!(p && (p.experience?.length || p.education?.length || p.skills?.length));
}

function candidateBlock({ profile, resumeText, preferences }) {
  // The parsed profile already holds the resume; only send the raw text when parsing hasn't happened.
  const raw = !hasParsedProfile(profile) && resumeText ? resumeText.slice(0, 15000) : "";
  const prefs = compact(preferences);
  return [
    `Candidate profile (JSON):\n${JSON.stringify(compact(profile) || {})}`,
    raw ? `Resume text:\n${raw}` : "",
    prefs ? `Candidate's own answers to common questions (use these verbatim when relevant):\n${JSON.stringify(prefs)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function parseResume(settings, resumeText) {
  const out = await callAI(settings, {
    system: "You extract structured data from resumes. Respond with JSON only, no commentary.",
    prompt: `Extract this resume into JSON matching exactly this schema. Use "" or [] for anything missing. Keep bullet text faithful to the original.\n\nSchema:\n${RESUME_SCHEMA}\n\nResume:\n${resumeText.slice(0, 20000)}`,
    maxTokens: 4000,
  });
  return parseJSON(out);
}

export async function answerQuestions(settings, ctx, job, questions) {
  const out = await callAI(settings, {
    system:
      "You fill out job applications on behalf of the candidate. Answer in the first person as the candidate, concisely and professionally. " +
      "Never invent facts about the candidate (employers, degrees, certifications, clearances, years of experience, licenses). " +
      "If the candidate's info doesn't answer a factual question, give the most reasonable honest answer or an empty string. Respond with JSON only.",
    prompt: `${candidateBlock(ctx)}

${jobBlock(job)}

Answer each application question below. Rules:
- For "select", "radio", "combobox" and "dropdown" questions that have "options", the value MUST be copied exactly from that question's "options". A "combobox" without options accepts free text.
- A "text" question with "options" lists suggestions: prefer one of them when it fits.
- For "checkbox-group", return an array of option strings copied exactly from "options".
- For a single "checkbox" (e.g. "I agree", "I acknowledge"), return true or false. Return true for acknowledgements/consents to terms and privacy policies.
- For voluntary demographic (EEO) questions, use the candidate's stated answer, mapped to the closest option.
- For free-text questions, write 1-4 sentences tailored to this job unless the question asks for more; respect "maxLength" if given.
- For salary questions, use the candidate's desired salary if provided, otherwise "Negotiable".
- If you truly cannot answer and the field is not required, return "".

Questions (JSON):
${JSON.stringify(questions)}

Respond as: {"answers": {"<question id>": <value>, ...}}`,
    maxTokens: 4000,
    fast: true,
  });
  const parsed = parseJSON(out);
  return parsed.answers || parsed;
}

// The model returns only what tailoring changes (headline, summary, skill order, bullets); everything else
// (contact info, titles, companies, dates, education) is copied from the profile, so output stays small
// and those facts can't drift.
export async function tailorResume(settings, ctx, job) {
  const profile = ctx.profile || {};
  const out = await callAI(settings, {
    system:
      "You are an expert resume writer. You tailor resumes to a specific job without fabricating anything. Respond with JSON only.",
    prompt: `${candidateBlock(ctx)}

${jobBlock(job)}

Rewrite the candidate's resume so it is targeted at this job. Rules:
- Do NOT invent employers, job titles, dates, degrees, certifications, or skills the candidate does not have.
- Rewrite the headline and summary for this role, reorder skills to put the most relevant first, reorder and rephrase bullets to emphasize relevant work, and naturally use the job's keywords where they truthfully apply.
- You may trim weak bullets on older roles. Aim for 1-2 pages.

Return ONLY the changed parts, as JSON:
{"headline": string, "summary": string, "skills": string[],
 "experience": [{"i": <index of the job in the profile's experience array>, "bullets": string[]}],
 "projects": [{"i": <index in the profile's projects array>, "bullets": string[]}]}
Include every job in "experience". Omit "projects" if the profile has none.`,
    maxTokens: 3000,
  });
  return mergeTailored(profile, parseJSON(out));
}

export function mergeTailored(profile, t = {}) {
  const withBullets = (orig = [], changes) => {
    if (!Array.isArray(changes)) return orig;
    const next = orig.map((x) => ({ ...x }));
    changes.forEach((c, n) => {
      const i = Number.isInteger(c?.i) ? c.i : n;
      if (next[i] && Array.isArray(c?.bullets) && c.bullets.length) next[i].bullets = c.bullets;
    });
    return next;
  };
  return {
    ...profile,
    headline: t.headline || profile.headline,
    summary: t.summary || profile.summary,
    skills: Array.isArray(t.skills) && t.skills.length ? t.skills : profile.skills,
    experience: withBullets(profile.experience, t.experience),
    projects: withBullets(profile.projects, t.projects),
  };
}

export async function coverLetter(settings, ctx, job) {
  const out = await callAI(settings, {
    system: "You write concise, specific, genuine cover letters. Output plain text only - no markdown, no placeholders like [Company].",
    prompt: `${candidateBlock(ctx)}

${jobBlock(job)}

Write a cover letter for this job from the candidate. 250-350 words, 3-4 paragraphs.
- Open with "Dear Hiring Manager," (or the hiring manager's name if the posting gives one).
- Connect 2-3 specific accomplishments from the resume to the job's requirements. Do not invent facts.
- Sound like a real person, not a template. No clichés like "I am writing to express my interest".
- End with "Sincerely," and the candidate's name on the next line.
Return only the letter text.`,
    maxTokens: 1500,
    json: false,
    fast: true,
  });
  return out.trim();
}
