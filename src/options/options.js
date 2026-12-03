// AI Apply settings page: resume upload/parsing (pdf.js + mammoth.js), profile editor, preferences, history.
import * as pdfjsLib from "../../lib/pdfjs/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("lib/pdfjs/pdf.worker.min.mjs");

const { DEFAULT_SETTINGS, DEFAULT_MODELS, DEFAULT_FAST_MODELS, DEFAULT_BASE_URLS, DEFAULT_PREFERENCES, EMPTY_PROFILE } = globalThis.AIApplyDefaults;
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

let state = { settings: {}, profile: {}, preferences: {}, resume: null };

function send(type, payload = {}) {
  return new Promise((resolve, reject) =>
    chrome.runtime.sendMessage({ type, ...payload }, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      res?.ok ? resolve(res.data) : reject(new Error(res?.error || "Unknown error"));
    })
  );
}

const getPath = (obj, path) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
function setPath(obj, path, value) {
  const keys = path.split(".");
  let o = obj;
  keys.slice(0, -1).forEach((k) => (o = o[k] ??= {}));
  o[keys.at(-1)] = value;
}

function flash(text = "Saved") {
  const el = $("#saved");
  el.textContent = text;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 1600);
}

// ---------- load / render ----------
async function load() {
  const s = await chrome.storage.local.get(["settings", "profile", "preferences", "resume"]);
  state.settings = { ...DEFAULT_SETTINGS, ...(s.settings || {}) };
  state.profile = structuredClone({ ...EMPTY_PROFILE, ...(s.profile || {}) });
  state.preferences = { ...DEFAULT_PREFERENCES, ...(s.preferences || {}) };
  state.resume = s.resume || null;
  render();
  renderHistory();
}

function render() {
  $$("[data-s]").forEach((el) => {
    const v = state.settings[el.dataset.s];
    if (el.type === "checkbox") el.checked = !!v;
    else el.value = v ?? "";
  });
  $$("[data-q]").forEach((el) => (el.value = state.preferences[el.dataset.q] ?? ""));
  renderProfile();
  updateProviderUI();
  renderResumeStatus();
}

function renderProfile() {
  $$("[data-p]").forEach((el) => {
    const v = getPath(state.profile, el.dataset.p);
    el.value = Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(", ") : v ?? "";
  });
  const { experience = [], projects = [], certifications = [] } = state.profile;
  $("#advancedJson").value = JSON.stringify({ experience, projects, certifications }, null, 2);
  renderEducation();
}

// ---------- education editor ----------
const EDU_FIELDS = [
  ["school", "College / university", "York College of Pennsylvania"],
  ["degree", "Degree", "Bachelor of Science"],
  ["field", "Field of study / major", "Computer Science"],
  ["start", "Start date", "Aug 2014"],
  ["end", "End date (or expected)", "May 2018"],
];

function eduRow(entry = {}) {
  const row = document.createElement("div");
  row.className = "edu-entry";
  row._entry = entry; // keeps fields the form doesn't show (e.g. details)
  const grid = document.createElement("div");
  grid.className = "grid";
  for (const [key, label, placeholder] of EDU_FIELDS) {
    const l = document.createElement("label");
    l.textContent = label;
    const input = document.createElement("input");
    input.dataset.e = key;
    input.placeholder = placeholder;
    input.value = entry[key] ?? "";
    l.appendChild(input);
    grid.appendChild(l);
  }
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "secondary danger edu-remove";
  remove.textContent = "Remove";
  remove.addEventListener("click", () => {
    row.remove();
    if (!$(".edu-entry")) $("#educationList").appendChild(eduRow());
  });
  row.append(remove, grid);
  return row;
}

function renderEducation() {
  const list = $("#educationList");
  list.textContent = "";
  const edu = Array.isArray(state.profile.education) ? state.profile.education : [];
  (edu.length ? edu : [{}]).forEach((e) => list.appendChild(eduRow(typeof e === "object" && e ? e : { school: String(e) })));
}

function collectEducation() {
  return $$(".edu-entry")
    .map((row) => {
      const o = { ...row._entry };
      row.querySelectorAll("[data-e]").forEach((i) => (o[i.dataset.e] = i.value.trim()));
      return o;
    })
    .filter((o) => EDU_FIELDS.some(([k]) => o[k]));
}

function renderResumeStatus() {
  const el = $("#resumeStatus");
  if (!state.resume) {
    el.innerHTML = '<span class="warn">No resume saved yet.</span>';
    return;
  }
  const d = new Date(state.resume.savedAt || Date.now()).toLocaleString();
  el.innerHTML = `<span class="ok">✓</span> <strong></strong> saved ${d}`;
  el.querySelector("strong").textContent = state.resume.fileName;
}

function updateProviderUI() {
  const p = $("[data-s=provider]").value;
  $("#baseUrlWrap").style.display = DEFAULT_BASE_URLS[p] ? "" : "none";
  $("#baseUrlInput").placeholder = DEFAULT_BASE_URLS[p] || "";
  // Don't carry another provider's default URL over (e.g. Ollama's URL into the Claude bridge).
  if (Object.values(DEFAULT_BASE_URLS).includes($("#baseUrlInput").value) && $("#baseUrlInput").value !== DEFAULT_BASE_URLS[p]) $("#baseUrlInput").value = "";
  $("#modelInput").placeholder = DEFAULT_MODELS[p];
  $("#fastModelInput").placeholder = DEFAULT_FAST_MODELS[p] || DEFAULT_MODELS[p];
  $("#keyLabel").textContent = p === "claude-code" ? "Bridge token" : p === "openai-compatible" ? "API key (optional)" : "API key";
  $("[data-s=apiKey]").placeholder = p === "claude-code" ? "aiapply-…" : "sk-…";
  $("#bridgeHelp").style.display = p === "claude-code" ? "" : "none";
}

// ---------- collect / save ----------
function collect() {
  $$("[data-s]").forEach((el) => (state.settings[el.dataset.s] = el.type === "checkbox" ? el.checked : el.value.trim()));
  $$("[data-q]").forEach((el) => (state.preferences[el.dataset.q] = el.value.trim()));
  $$("[data-p]").forEach((el) => {
    const path = el.dataset.p;
    if (path === "skills") setPath(state.profile, path, el.value.split(",").map((s) => s.trim()).filter(Boolean));
    else setPath(state.profile, path, el.value.trim());
  });
  state.profile.education = collectEducation();
  $("#jsonError").textContent = "";
  try {
    const adv = JSON.parse($("#advancedJson").value || "{}");
    for (const k of ["experience", "projects", "certifications"]) if (Array.isArray(adv[k])) state.profile[k] = adv[k];
  } catch (e) {
    $("#jsonError").textContent = "Invalid JSON — experience/projects were not saved: " + e.message;
    $("#advancedJson").closest("details").open = true;
    return false;
  }
  return true;
}

async function saveAll() {
  const ok = collect();
  await chrome.storage.local.set({ settings: state.settings, profile: state.profile, preferences: state.preferences });
  await send("clearCache").catch(() => {});
  flash(ok ? "Saved" : "Saved (fix JSON)");
}

// ---------- resume parsing ----------
async function extractText(file) {
  const name = file.name.toLowerCase();
  const buf = await file.arrayBuffer();
  if (name.endsWith(".pdf") || file.type === "application/pdf") {
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      // Rebuild lines using y positions so sections stay readable.
      let lastY = null, line = "", lines = [];
      for (const item of content.items) {
        const y = Math.round(item.transform[5]);
        if (lastY !== null && Math.abs(y - lastY) > 2) { lines.push(line.trim()); line = ""; }
        line += item.str + (item.hasEOL ? "" : " ");
        lastY = y;
      }
      lines.push(line.trim());
      pages.push(lines.filter(Boolean).join("\n"));
    }
    return pages.join("\n\n");
  }
  if (name.endsWith(".docx")) {
    const { value } = await globalThis.mammoth.extractRawText({ arrayBuffer: buf });
    return value;
  }
  return new TextDecoder().decode(buf);
}

// Offline fallback when no AI is configured: pull the obvious contact fields with regexes.
function quickParse(text) {
  const p = structuredClone(EMPTY_PROFILE);
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  p.email = (text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/) || [""])[0];
  p.phone = (text.match(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/) || [""])[0];
  const li = text.match(/(https?:\/\/)?(www\.)?linkedin\.com\/in\/[\w-]+\/?/i);
  if (li) p.links.linkedin = li[0].startsWith("http") ? li[0] : "https://" + li[0];
  const gh = text.match(/(https?:\/\/)?(www\.)?github\.com\/[\w-]+/i);
  if (gh) p.links.github = gh[0].startsWith("http") ? gh[0] : "https://" + gh[0];
  const nameLine = lines.find((l) => /^[A-Za-z][A-Za-z.'\- ]{2,40}$/.test(l) && l.split(" ").length <= 4);
  if (nameLine) {
    p.name = nameLine;
    const parts = nameLine.split(/\s+/);
    p.firstName = parts[0];
    p.lastName = parts.slice(1).join(" ");
  }
  const loc = text.match(/([A-Z][a-zA-Z .]+),\s*([A-Z]{2})\b(\s+\d{5})?/);
  if (loc) { p.location.city = loc[1].trim(); p.location.state = loc[2]; p.location.zip = (loc[3] || "").trim(); }
  return p;
}

function mergeProfile(base, incoming) {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(incoming || {})) {
    if (v && typeof v === "object" && !Array.isArray(v)) out[k] = mergeProfile(out[k] || {}, v);
    else if (Array.isArray(v) ? v.length : v) out[k] = v;
  }
  return out;
}

async function parseIntoProfile(text) {
  const status = $("#resumeStatus");
  let profile = mergeProfile(EMPTY_PROFILE, quickParse(text));
  const s = state.settings;
  if (s.apiKey || s.provider === "openai-compatible") {
    status.insertAdjacentHTML("beforeend", '<div class="muted" id="parsing">Reading your resume with AI…</div>');
    try {
      const ai = await send("ai:parseResume", { text });
      profile = mergeProfile(profile, ai);
    } catch (e) {
      status.insertAdjacentHTML("beforeend", `<div class="error"></div>`);
      status.lastElementChild.textContent = "AI parsing failed (" + e.message + "). Basic contact info was filled — add an API key in section 4 for full parsing.";
    }
    $("#parsing")?.remove();
  } else {
    status.insertAdjacentHTML("beforeend", '<div class="muted">Add an API key in section 4 and click "Re-read profile" to import experience and education too.</div>');
  }
  // Keep anything the user already typed by hand that the resume doesn't have.
  state.profile = mergeProfile(state.profile, profile);
  renderProfile();
  await chrome.storage.local.set({ profile: state.profile });
  flash("Profile updated");
}

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function handleFile(file) {
  if (!file) return;
  collect();
  await chrome.storage.local.set({ settings: state.settings });
  $("#resumeStatus").innerHTML = '<span class="muted">Reading file…</span>';
  try {
    const text = await extractText(file);
    if (!text.trim()) throw new Error("No text found. If this is a scanned PDF, export it as a text PDF or DOCX.");
    const mimeType = file.type || (file.name.endsWith(".pdf") ? "application/pdf" : file.name.endsWith(".docx") ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "text/plain");
    state.resume = { fileName: file.name, mimeType, dataBase64: toBase64(await file.arrayBuffer()), text, savedAt: Date.now() };
    await chrome.storage.local.set({ resume: state.resume });
    await send("clearCache").catch(() => {});
    renderResumeStatus();
    await parseIntoProfile(text);
  } catch (e) {
    $("#resumeStatus").innerHTML = '<span class="error"></span>';
    $("#resumeStatus .error").textContent = e.message;
  }
}

function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- history ----------
async function renderHistory() {
  const { history = [] } = await chrome.storage.local.get("history");
  const body = $("#historyBody");
  body.innerHTML = "";
  if (!history.length) {
    body.innerHTML = '<tr><td colspan="4" class="muted">Applications you fill will show up here.</td></tr>';
    return;
  }
  for (const h of history) {
    const tr = document.createElement("tr");
    const a = document.createElement("a");
    a.href = h.url; a.target = "_blank"; a.textContent = h.title || h.url;
    [new Date(h.date).toLocaleDateString(), h.company || "", a, String(h.filled || 0)].forEach((v) => {
      const td = document.createElement("td");
      typeof v === "string" ? (td.textContent = v) : td.appendChild(v);
      tr.appendChild(td);
    });
    body.appendChild(tr);
  }
}

// ---------- events ----------
$("#saveAll").addEventListener("click", saveAll);
$("#addEducation").addEventListener("click", () => $("#educationList").appendChild(eduRow()).querySelector("input").focus());
$("[data-s=provider]").addEventListener("change", updateProviderUI);
$$("[data-s]").forEach((el) => el.addEventListener("change", () => { collect(); chrome.storage.local.set({ settings: state.settings }); }));
$("#resumeFile").addEventListener("change", (e) => handleFile(e.target.files[0]));
const drop = $("#drop");
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => handleFile(e.dataTransfer.files[0]));

$("#reparse").addEventListener("click", async () => {
  if (!state.resume?.text) return flash("Upload a resume first");
  collect();
  await chrome.storage.local.set({ settings: state.settings });
  state.profile = structuredClone(EMPTY_PROFILE);
  await parseIntoProfile(state.resume.text);
});
$("#downloadOriginal").addEventListener("click", () => {
  if (!state.resume) return flash("No resume saved");
  const bin = atob(state.resume.dataBase64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  download(new Blob([bytes], { type: state.resume.mimeType }), state.resume.fileName);
});
$("#previewPdf").addEventListener("click", () => {
  collect();
  const blob = globalThis.AIApplyPDF.resumeToPdf(state.profile);
  window.open(URL.createObjectURL(blob), "_blank");
});
$("#testAI").addEventListener("click", async () => {
  collect();
  await chrome.storage.local.set({ settings: state.settings });
  const r = $("#testResult");
  r.textContent = "Testing…";
  r.className = "status";
  try {
    await send("ai:test");
    r.textContent = "✓ Connected";
    r.className = "status ok";
  } catch (e) {
    r.textContent = e.message;
    r.className = "status error";
  }
});
$("#exportCsv").addEventListener("click", async () => {
  const { history = [] } = await chrome.storage.local.get("history");
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = ["Date,Company,Role,URL,Fields filled", ...history.map((h) => [h.date, h.company, h.title, h.url, h.filled].map(esc).join(","))].join("\n");
  download(new Blob([csv], { type: "text/csv" }), "ai-apply-history.csv");
});
$("#clearHistory").addEventListener("click", async () => {
  await chrome.storage.local.set({ history: [] });
  renderHistory();
});
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); saveAll(); }
});

load();
