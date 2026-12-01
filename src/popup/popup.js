const $ = (s) => document.querySelector(s);
let tab, lastCover;

function send(type, payload = {}) {
  return new Promise((resolve, reject) =>
    chrome.runtime.sendMessage({ type, ...payload }, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      res?.ok ? resolve(res.data) : reject(new Error(res?.error || "Unknown error"));
    })
  );
}

function status(text, kind = "") {
  const el = $("#status");
  el.textContent = text;
  el.className = `status ${kind}`;
}

function busy(btn, on, label) {
  btn.disabled = on;
  if (on) { btn.dataset.label = btn.textContent; btn.textContent = label; }
  else if (btn.dataset.label) btn.textContent = btn.dataset.label;
}

function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
}

const canScript = (url) => /^https?:/.test(url || "");

async function init() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const state = await send("getState");
  if (!state.resume && !state.profile.email) {
    $("#setup").hidden = false;
    $("#main").hidden = true;
    return;
  }
  $("#who").textContent = `${state.profile.name || state.profile.email} · ${state.resume?.fileName || "profile only"}`;
  const aiReady = state.settings.apiKey || state.settings.provider === "openai-compatible";
  if (!aiReady) status("Add an API key in settings to answer questions, tailor resumes and write cover letters.", "warn");

  if (!canScript(tab?.url)) {
    $("#job").textContent = "Open a job application page to use AI Apply.";
    ["#fill", "#cover", "#tailored"].forEach((s) => ($(s).disabled = true));
    return;
  }
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => (window.__aiApplyGetJobContext ? window.__aiApplyGetJobContext() : null),
    });
    const job = res?.result;
    $("#job").textContent = job ? [job.title, job.company].filter(Boolean).join(" · ") || "Job page detected" : "Reload the page if the form isn't detected.";
  } catch {
    $("#job").textContent = "This page can't be accessed by extensions.";
  }
}

$("#settings").addEventListener("click", () => chrome.runtime.openOptionsPage());
$("#openSetup").addEventListener("click", () => chrome.runtime.openOptionsPage());

$("#fill").addEventListener("click", async () => {
  const btn = $("#fill");
  busy(btn, true, "Filling… (this can take ~20s)");
  status("");
  try {
    const r = await send("fillTab", { tabId: tab.id });
    const bits = [];
    if (r.filled) bits.push(`${r.filled} fields filled`);
    if (r.files) bits.push(`${r.files} document${r.files > 1 ? "s" : ""} attached`);
    status(bits.length ? `✓ ${bits.join(", ")}. Review before submitting.` : "No empty fields found on this page.", bits.length ? "ok" : "");
    if (r.errors?.length) status($("#status").textContent + "\n⚠ " + r.errors.join("\n⚠ "), bits.length ? "ok" : "error");
  } catch (e) {
    status(e.message, "error");
  } finally {
    busy(btn, false);
  }
});

$("#cover").addEventListener("click", async () => {
  const btn = $("#cover");
  busy(btn, true, "Writing…");
  try {
    lastCover = await send("coverLetterForTab", { tabId: tab.id });
    $("#coverText").value = lastCover.text;
    $("#coverWrap").hidden = false;
    status("");
  } catch (e) {
    status(e.message, "error");
  } finally {
    busy(btn, false);
  }
});

$("#tailored").addEventListener("click", async () => {
  const btn = $("#tailored");
  busy(btn, true, "Tailoring…");
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => (window.__aiApplyGetJobContext ? window.__aiApplyGetJobContext() : null),
    });
    const job = res?.result;
    const state = await send("getState");
    const tailored = { ...state.profile, ...(await send("ai:tailorResume", { job })) };
    const { resumeToPdf, safeFileName } = globalThis.AIApplyPDF;
    download(resumeToPdf(tailored), `${safeFileName(tailored.name || "Resume")}_Resume${job?.company ? "_" + safeFileName(job.company) : ""}.pdf`);
    status("✓ Tailored resume downloaded.", "ok");
  } catch (e) {
    status(e.message, "error");
  } finally {
    busy(btn, false);
  }
});

$("#copyCover").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("#coverText").value);
  status("✓ Copied", "ok");
});

$("#pdfCover").addEventListener("click", () => {
  const { coverLetterToPdf, safeFileName } = globalThis.AIApplyPDF;
  const profile = lastCover?.profile || {};
  const co = lastCover?.job?.company ? "_" + safeFileName(lastCover.job.company) : "";
  download(coverLetterToPdf($("#coverText").value, profile), `${safeFileName(profile.name || "Cover")}_Cover_Letter${co}.pdf`);
});

init().catch((e) => status(e.message, "error"));
