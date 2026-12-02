// End-to-end test: loads the unpacked extension in Chrome, uploads a resume on the settings page,
// then fills a sample job application using a mock OpenAI-compatible AI server.
// Usage: npm install && CHROME_PATH=/path/to/chrome npm test
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { start, calls } from "./mock-server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "test", "output");
fs.mkdirSync(outDir, { recursive: true });

const chromePath = process.env.CHROME_PATH || ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => fs.existsSync(p));

let failures = 0;
const check = (name, cond, detail = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name}${detail ? "  — " + detail : ""}`);
  if (!cond) failures++;
};

const server = await start();
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

// --bridge: route AI through bridge/claude-bridge.mjs (with a fake `claude` CLI) instead of the mock API directly.
const useBridge = process.argv.includes("--bridge");
let bridge, aiSettings = { provider: "openai-compatible", baseUrl: `${base}/v1`, model: "mock", apiKey: "" };
if (useBridge) {
  const bridgePort = 18787 + Math.floor(Math.random() * 1000);
  bridge = spawn(process.execPath, [path.join(root, "bridge/claude-bridge.mjs")], {
    env: { ...process.env, PORT: String(bridgePort), CLAUDE_BIN: path.join(root, "test/fake-claude.mjs"), AIAPPLY_BRIDGE_TOKEN: "test-token" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((r) => bridge.stdout.once("data", r));
  aiSettings = { provider: "claude-code", baseUrl: `http://127.0.0.1:${bridgePort}/v1`, model: "sonnet", apiKey: "test-token" };
  // Bridge security checks
  const u = `http://127.0.0.1:${bridgePort}/v1/chat/completions`;
  const bad = await fetch(u, { method: "POST", headers: { authorization: "Bearer nope" }, body: "{}" });
  check("bridge rejects a wrong token", bad.status === 401);
  const site = await fetch(u, { method: "POST", headers: { authorization: "Bearer test-token", origin: "https://evil.example" }, body: "{}" });
  check("bridge rejects requests from websites", site.status === 403);
  console.log("  mode: Claude Code bridge");
}

const browser = await puppeteer.launch({
  executablePath: chromePath,
  headless: true,
  args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`, "--no-sandbox", "--no-first-run"],
});

try {
  const swTarget = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().startsWith("chrome-extension://"), { timeout: 15000 });
  const extId = new URL(swTarget.url()).host;
  check("extension service worker loaded", !!extId, extId);
  // Use an extension page for chrome.storage access (service-worker evaluate is flaky across Chrome versions).
  const sw = await browser.newPage();
  await sw.goto(`chrome-extension://${extId}/icons/icon16.png`);

  await sw.evaluate(async (ai) => {
    await chrome.storage.local.set({
      settings: { ...ai, tailorResume: true, uploadCoverLetter: true, answerWithAI: true, overwriteFilled: false, showFloatingButton: true },
      preferences: { workAuthorization: "Yes", requiresSponsorship: "No" },
    });
  }, aiSettings);

  // ---- 1. Settings page: upload + parse resume (pdf.js + AI) ----
  const opt = await browser.newPage();
  opt.on("pageerror", (e) => console.log("  [options pageerror]", e.message));
  await opt.goto(`chrome-extension://${extId}/src/options/options.html`);
  await opt.waitForSelector("#resumeFile");
  const input = await opt.$("#resumeFile");
  await input.uploadFile(path.join(root, "test/fixtures/sample-resume.pdf"));
  await opt.waitForFunction(() => document.querySelector('[data-p="email"]').value === "jane@example.com", { timeout: 15000 });
  const parsed = await opt.evaluate(() => ({
    first: document.querySelector('[data-p="firstName"]').value,
    city: document.querySelector('[data-p="location.city"]').value,
    adv: document.querySelector("#advancedJson").value,
  }));
  check("resume parsed into profile", parsed.first === "Jane" && parsed.city === "York", JSON.stringify({ first: parsed.first, city: parsed.city }));
  check("experience imported", parsed.adv.includes("Widgets Inc"));
  const eduForm = await opt.evaluate(() => Object.fromEntries([...document.querySelectorAll(".edu-entry [data-e]")].map((i) => [i.dataset.e, i.value])));
  check("education shown in the College / university form", eduForm.school === "York College of Pennsylvania" && eduForm.start === "Aug 2014" && eduForm.end === "May 2018", JSON.stringify(eduForm));
  // Edit through the form and save: the change must reach storage.
  await opt.$eval('.edu-entry [data-e="field"]', (i) => (i.value = "Computer Engineering"));
  await opt.click("#saveAll");
  await new Promise((r) => setTimeout(r, 300));
  const savedEdu = await opt.evaluate(async () => (await chrome.storage.local.get("profile")).profile.education[0]);
  check("education edits saved", savedEdu?.field === "Computer Engineering" && savedEdu.degree === "B.S.", JSON.stringify(savedEdu));
  const stored = await sw.evaluate(async () => (await chrome.storage.local.get("resume")).resume);
  check("resume file saved in extension storage", stored?.fileName === "sample-resume.pdf" && stored.text.includes("Jane"), stored?.fileName);
  await opt.setViewport({ width: 1100, height: 900 });
  await opt.screenshot({ path: path.join(outDir, "settings-page.png") });
  await opt.close();

  // ---- 2. Job application page ----
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.log("  [page error]", e.message));
  await page.goto(`${base}/application.html`);
  await page.waitForSelector(".aiapply-fab", { timeout: 10000 });
  check("floating AI Apply button shown on application page", true);

  await page.click(".aiapply-fab");
  await page.waitForFunction(() => document.querySelector(".aiapply-toast.aiapply-success, .aiapply-toast.aiapply-error"), { timeout: 30000 });
  const toast = await page.$eval(".aiapply-toast", (t) => t.textContent);
  console.log("  toast:", toast);

  const r = await page.evaluate(async () => {
    const v = (id) => document.getElementById(id).value;
    const f = (id) => document.getElementById(id).files[0];
    const toB64 = async (file) => {
      if (!file) return null;
      const bytes = new Uint8Array(await file.arrayBuffer());
      let s = "";
      bytes.forEach((b) => (s += String.fromCharCode(b)));
      return btoa(s);
    };
    return {
      first: v("first_name"), last: v("last_name"), email: v("email"), phone: v("phone"),
      location: document.querySelector('[name="job_application[location]"]').value,
      linkedin: v("li"), web: v("web"), state: v("state"),
      q1: v("q1"), sponsor: document.querySelector('input[name=sponsor]:checked')?.value,
      hear: document.getElementById("hear").dataset.value, vet: document.getElementById("vet-display").textContent,
      start: v("start"), deg: v("deg"),
      proud: v("proud"),
      eduSchool: v("edu_school"), eduDisc: v("edu_disc"), eduSm: v("edu_sm"), eduSy: v("edu_sy"), eduEnd: v("edu_end"),
      why: v("why"), years: v("years"), tz: v("tz"), gender: v("gender"), agree: document.getElementById("agree").checked,
      resumeName: f("resume")?.name, resumeType: f("resume")?.type, resumeB64: await toB64(f("resume")),
      coverName: f("cover_letter")?.name, coverB64: await toB64(f("cover_letter")),
      submitted: !!window.__submitted,
    };
  });
  check("first/last name", r.first === "Jane" && r.last === "Developer", `${r.first} ${r.last}`);
  check("email + phone", r.email === "jane@example.com" && r.phone === "(555) 123-4567", `${r.email} ${r.phone}`);
  check("div-labelled location field", r.location === "York, PA", r.location);
  check("LinkedIn URL", r.linkedin.includes("linkedin.com/in/janedev"), r.linkedin);
  check("website falls back to GitHub", r.web.includes("github.com/janedev"), r.web);
  check("state select matched 'PA' -> Pennsylvania", r.state === "PA", r.state);
  check("work authorization select (AI)", r.q1 === "1", r.q1);
  check("sponsorship radio (AI)", r.sponsor === "no", r.sponsor);
  check("free-text question (AI)", r.why.startsWith("Mock answer"), r.why.slice(0, 50));
  check("education: school + discipline", r.eduSchool === "York College of Pennsylvania" && r.eduDisc === "Computer Engineering", `${r.eduSchool} / ${r.eduDisc}`);
  check("education: start month select + year", r.eduSm === "8" && r.eduSy === "2014", `${r.eduSm}/${r.eduSy}`);
  check("education: end date (month input)", r.eduEnd === "2018-05", r.eduEnd);
  check("AI answer lands in a field the page re-rendered", r.proud.startsWith("Mock answer"), r.proud.slice(0, 50));
  check("number question (AI)", r.years === "8", r.years);
  check("custom combobox (AI)", r.tz === "Eastern Time (ET)", r.tz);
  check("button-triggered listbox (AI)", r.hear === "LinkedIn", r.hear);
  check("react-select style read-only combobox (AI)", r.vet === "I am not a protected veteran", r.vet);
  check("native select hidden behind styled widget (AI)", r.start === "2w", r.start);
  check("datalist suggestion input (AI)", r.deg === "Bachelor's degree", r.deg);
  check("EEO select", r.gender === "Decline To Self Identify", r.gender);
  check("acknowledgement checkbox", r.agree === true);
  check("tailored resume PDF attached", r.resumeName === "Jane_Q_Developer_Resume_Acme_Robotics.pdf" && r.resumeType === "application/pdf", r.resumeName);
  check("cover letter PDF attached", r.coverName === "Jane_Q_Developer_Cover_Letter_Acme_Robotics.pdf", r.coverName);
  check("form was NOT submitted", !r.submitted);
  if (r.resumeB64) fs.writeFileSync(path.join(outDir, r.resumeName), Buffer.from(r.resumeB64, "base64"));
  if (r.coverB64) fs.writeFileSync(path.join(outDir, r.coverName), Buffer.from(r.coverB64, "base64"));
  await page.screenshot({ path: path.join(outDir, "filled-application.png"), fullPage: true });

  const history = await sw.evaluate(async () => (await chrome.storage.local.get("history")).history);
  check("application logged to history", history?.[0]?.company === "Acme Robotics", history?.[0]?.title);
  console.log("  AI calls:", useBridge ? "(via bridge)" : calls.length);
} catch (e) {
  failures++;
  console.error("✗ test crashed:", e);
} finally {
  await browser.close();
  server.close();
  bridge?.kill();
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
