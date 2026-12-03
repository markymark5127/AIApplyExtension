// AI Apply service worker: owns the API key, talks to the LLM, and orchestrates filling across frames.
import "../shared/defaults.js";
import { parseResume, answerQuestions, tailorResume, coverLetter, callAI } from "./ai.js";

const { DEFAULT_SETTINGS, DEFAULT_PREFERENCES, EMPTY_PROFILE } = globalThis.AIApplyDefaults;

const CONTENT_FILES = ["lib/jspdf/jspdf.umd.min.js", "src/shared/pdf.js", "src/content/fields.js", "src/content/content.js"];

// ---------- storage ----------
async function getState() {
  const s = await chrome.storage.local.get(["settings", "profile", "preferences", "resume"]);
  return {
    settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) },
    profile: { ...EMPTY_PROFILE, ...(s.profile || {}) },
    preferences: { ...DEFAULT_PREFERENCES, ...(s.preferences || {}) },
    resume: s.resume || null, // { fileName, mimeType, dataBase64, text, savedAt }
  };
}

function aiCtx(state) {
  return { profile: state.profile, resumeText: state.resume?.text || "", preferences: state.preferences };
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function jobKey(job) {
  const u = (job?.url || "").split("#")[0].split("?")[0];
  return hash(u + "|" + (job?.title || "") + "|" + (job?.description || "").slice(0, 800));
}

// Cache tailored resumes / cover letters per job so multi-page applications don't regenerate them.
async function cached(kind, job, producer) {
  const key = `${kind}:${jobKey(job)}`;
  const hit = (await chrome.storage.session.get(key))[key];
  if (hit) return hit;
  const value = await producer();
  await chrome.storage.session.set({ [key]: value });
  return value;
}

// Answers are cached per job and per question (label, type, options), so a page that re-renders or a
// multi-page form only sends the questions that haven't been answered yet.
function questionKey(q) {
  return hash([q.label, q.type, JSON.stringify(q.options || [])].join("|"));
}

async function answerWithCache(state, job, questions) {
  const key = `answers:${jobKey(job)}`;
  const store = (await chrome.storage.session.get(key))[key] || {};
  const out = {};
  const missing = [];
  for (const q of questions) {
    const hit = store[questionKey(q)];
    if (hit !== undefined) out[q.id] = hit;
    else missing.push(q);
  }
  if (!missing.length) return out;
  let fresh = await answerQuestions(state.settings, aiCtx(state), job, missing);
  if (Array.isArray(fresh)) {
    // [{id, value}] or a bare list in question order
    fresh = Object.fromEntries(
      fresh.map((item, i) => {
        const obj = item && typeof item === "object" && !Array.isArray(item);
        return [obj ? item.id ?? missing[i]?.id : missing[i]?.id, obj ? item.value ?? item.answer : item];
      })
    );
  }
  if (!fresh || typeof fresh !== "object") return out;
  const byId = new Map(missing.map((q) => [q.id, q]));
  for (const [id, v] of Object.entries(fresh)) {
    if (byId.has(id) && v !== "" && v != null) store[questionKey(byId.get(id))] = v;
  }
  await chrome.storage.session.set({ [key]: store });
  return { ...out, ...fresh };
}

async function logApplication(job, report) {
  if (!job?.url) return;
  const { history = [] } = await chrome.storage.local.get("history");
  const url = job.url.split("#")[0];
  const existing = history.find((h) => h.url === url);
  const entry = {
    url,
    title: job.title || "",
    company: job.company || "",
    date: new Date().toISOString(),
    filled: (existing?.filled || 0) + (report?.filled || 0),
  };
  const next = [entry, ...history.filter((h) => h.url !== url)].slice(0, 500);
  await chrome.storage.local.set({ history: next });
}

// ---------- tab orchestration ----------
async function ensureContentScripts(tabId) {
  const probe = await chrome.scripting
    .executeScript({ target: { tabId, allFrames: true }, func: () => typeof window.__aiApplyFill === "function" })
    .catch(() => []);
  if (!probe.length || probe.some((r) => !r.result)) {
    await chrome.scripting.insertCSS({ target: { tabId, allFrames: true }, files: ["src/content/content.css"] }).catch(() => {});
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: CONTENT_FILES });
  }
}

async function getJobContext(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => (window.__aiApplyGetJobContext ? window.__aiApplyGetJobContext() : null),
  });
  const contexts = results.map((r) => r.result).filter(Boolean);
  if (!contexts.length) return null;
  // Prefer structured JobPosting data, then the frame with the longest description.
  contexts.sort((a, b) => (b.structured ? 1 : 0) - (a.structured ? 1 : 0) || (b.description?.length || 0) - (a.description?.length || 0));
  const best = { ...contexts[0] };
  const top = results.find((r) => r.frameId === 0)?.result;
  if (top) best.url = top.url;
  for (const c of contexts) {
    best.title ||= c.title;
    best.company ||= c.company;
    best.location ||= c.location;
  }
  return best;
}

async function fillTab(tabId) {
  const state = await getState();
  if (!state.resume && !state.profile.email) {
    chrome.runtime.openOptionsPage();
    throw new Error("Upload your resume in AI Apply settings first.");
  }
  await ensureContentScripts(tabId);
  const job = await getJobContext(tabId);
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: (job) => (window.__aiApplyFill ? window.__aiApplyFill(job) : null),
    args: [job],
  });
  const reports = results.map((r) => r.result).filter(Boolean);
  const total = reports.reduce(
    (acc, r) => ({
      filled: acc.filled + (r.filled || 0),
      skipped: acc.skipped + (r.skipped || 0),
      files: acc.files + (r.files || 0),
      errors: acc.errors.concat(r.errors || []),
    }),
    { filled: 0, skipped: 0, files: 0, errors: [] }
  );
  if (total.filled || total.files) await logApplication(job, total);
  return { job, ...total };
}

async function coverLetterForTab(tabId) {
  await ensureContentScripts(tabId);
  const job = await getJobContext(tabId);
  const state = await getState();
  const text = await cached("cover", job, () => coverLetter(state.settings, aiCtx(state), job));
  return { job, text, profile: state.profile };
}

// ---------- messages ----------
const handlers = {
  async "ai:parseResume"({ text }) {
    const { settings } = await getState();
    return parseResume(settings, text);
  },
  async "ai:answerQuestions"({ job, questions }) {
    const state = await getState();
    return answerWithCache(state, job, questions);
  },
  // cachedOnly: return a resume already tailored for this job (e.g. from the popup), or null; never calls the AI.
  async "ai:tailorResume"({ job, cachedOnly }) {
    if (cachedOnly) {
      const key = `resume:${jobKey(job)}`;
      return (await chrome.storage.session.get(key))[key] || null;
    }
    const state = await getState();
    if (!state.settings.apiKey && state.settings.provider !== "openai-compatible") return state.profile;
    return cached("resume", job, () => tailorResume(state.settings, aiCtx(state), job));
  },
  async "ai:coverLetter"({ job }) {
    const state = await getState();
    return cached("cover", job, () => coverLetter(state.settings, aiCtx(state), job));
  },
  async "ai:test"() {
    const { settings } = await getState();
    const out = await callAI(settings, { system: "Reply with JSON only.", prompt: 'Reply with {"ok": true}', maxTokens: 20 });
    return out;
  },
  async getState() {
    return getState();
  },
  async startFill(_msg, sender) {
    return fillTab(sender.tab.id);
  },
  async fillTab({ tabId }) {
    return fillTab(tabId);
  },
  async coverLetterForTab({ tabId }) {
    return coverLetterForTab(tabId);
  },
  async clearCache() {
    await chrome.storage.session.clear();
    return true;
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const h = handlers[msg?.type];
  if (!h) return false;
  Promise.resolve()
    .then(() => h(msg, sender))
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
  return true;
});

// ---------- context menu + keyboard shortcut ----------
chrome.runtime.onInstalled.addListener((details) => {
  chrome.contextMenus.create({ id: "aiapply-fill", title: "AI Apply: fill this application", contexts: ["page", "editable"] });
  if (details.reason === "install") chrome.runtime.openOptionsPage();
  // 1.3.0 made automatic resume tailoring opt-in; turn it off once for people upgrading from older versions.
  if (details.reason === "update" && /^1\.[0-2]\./.test(details.previousVersion || "")) {
    chrome.storage.local.get("settings").then(({ settings }) => {
      if (settings?.tailorResume) chrome.storage.local.set({ settings: { ...settings, tailorResume: false } });
    });
  }
});

async function notifyTab(tabId, text, kind = "info") {
  await chrome.scripting
    .executeScript({
      target: { tabId },
      func: (text, kind) => window.__aiApplyToast && window.__aiApplyToast(text, kind),
      args: [text, kind],
    })
    .catch(() => {});
}

async function fillFromShortcut(tabId) {
  try {
    await fillTab(tabId);
  } catch (e) {
    notifyTab(tabId, e.message, "error");
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "aiapply-fill" && tab?.id) fillFromShortcut(tab.id);
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "fill-application") return;
  const t = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (t?.id) fillFromShortcut(t.id);
});
