// AI Apply content script: detects job applications, extracts the job posting, and fills the form.
(function () {
  if (window.__aiApplyLoaded) return;
  window.__aiApplyLoaded = true;

  const F = globalThis.AIApplyFields;
  const isTop = window.top === window;

  const ATS_HOSTS = /greenhouse\.io|lever\.co|myworkdayjobs\.com|workday\.com|ashbyhq\.com|smartrecruiters\.com|icims\.com|jobvite\.com|bamboohr\.com|taleo\.net|oraclecloud\.com|workable\.com|breezy\.hr|recruitee\.com|jazzhr\.com|applytojob\.com|successfactors|paylocity\.com|paycomonline\.net|ultipro\.com|ukg\.net|adp\.com|rippling\.com|dover\.com|teamtailor\.com|personio|pinpointhq\.com|wellfound\.com|indeed\.com|linkedin\.com\/jobs|ziprecruiter\.com|dice\.com/i;

  function send(type, payload = {}) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type, ...payload }, (res) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (!res) return reject(new Error("No response from AI Apply"));
        res.ok ? resolve(res.data) : reject(new Error(res.error));
      });
    });
  }

  // ---------- job posting extraction ----------
  function htmlToText(html) {
    const d = document.createElement("div");
    d.innerHTML = String(html || "").replace(/<(br|\/p|\/li|\/h\d|\/div)>/gi, "$&\n");
    return (d.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
  }

  function findJobPostingLD() {
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const data = JSON.parse(s.textContent);
        const stack = Array.isArray(data) ? [...data] : [data];
        while (stack.length) {
          const o = stack.shift();
          if (!o || typeof o !== "object") continue;
          const t = o["@type"];
          if (t === "JobPosting" || (Array.isArray(t) && t.includes("JobPosting"))) return o;
          if (Array.isArray(o["@graph"])) stack.push(...o["@graph"]);
        }
      } catch {}
    }
    return null;
  }

  function companyFromUrl() {
    const h = location.hostname, p = location.pathname.split("/").filter(Boolean);
    if (/greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|recruitee\.com|smartrecruiters\.com/.test(h) && p[0]) return p[0].replace(/[-_]/g, " ");
    const m = h.match(/^([^.]+)\.(myworkdayjobs|bamboohr|breezy|applytojob|jobvite|teamtailor|pinpointhq)/);
    if (m) return m[1].replace(/[-_]/g, " ");
    return "";
  }

  const DESC_SELECTORS = [
    "[data-automation-id=jobPostingDescription]",
    "#content .job-post", ".job-post-content", "#job-description", ".job-description", ".jobDescription",
    ".posting-page .section-wrapper", ".posting-description", "[class*=jobDescription]", "[class*=job-description]",
    "[class*=JobDescription]", "[data-testid*=description]", ".description", "article", "main", "[role=main]",
  ];

  function getJobContext() {
    const ld = findJobPostingLD();
    if (ld) {
      const loc = [].concat(ld.jobLocation || [])[0]?.address || {};
      return {
        url: location.href,
        title: ld.title || "",
        company: (typeof ld.hiringOrganization === "object" ? ld.hiringOrganization?.name : ld.hiringOrganization) || companyFromUrl(),
        location: [loc.addressLocality, loc.addressRegion, loc.addressCountry?.name || loc.addressCountry].filter(Boolean).join(", ") || (ld.jobLocationType === "TELECOMMUTE" ? "Remote" : ""),
        description: htmlToText(ld.description).slice(0, 15000),
        structured: true,
      };
    }
    let best = "";
    for (const sel of DESC_SELECTORS) {
      for (const el of document.querySelectorAll(sel)) {
        if (el.closest(".aiapply-root")) continue;
        const t = (el.innerText || "").trim();
        if (t.length > best.length && t.length > 200) best = t;
      }
      if (best.length > 1500) break;
    }
    if (!best) best = (document.body?.innerText || "").trim();
    const og = (n) => document.querySelector(`meta[property="og:${n}"]`)?.content || "";
    const h1 = document.querySelector("h1")?.innerText?.trim() || "";
    return {
      url: location.href,
      title: h1 || og("title") || document.title,
      company: og("site_name") || companyFromUrl(),
      location: "",
      description: best.slice(0, 15000),
      structured: false,
    };
  }

  // ---------- UI ----------
  function root() {
    let r = document.querySelector(".aiapply-root");
    if (!r) {
      r = document.createElement("div");
      r.className = "aiapply-root aiapply-ignore";
      document.documentElement.appendChild(r);
    }
    return r;
  }

  let toastTimer;
  function toast(text, kind = "info", sticky = false) {
    const r = root();
    let t = r.querySelector(".aiapply-toast");
    if (!t) {
      t = document.createElement("div");
      t.className = "aiapply-toast";
      r.appendChild(t);
    }
    t.className = `aiapply-toast aiapply-${kind}`;
    t.textContent = text;
    clearTimeout(toastTimer);
    if (!sticky) toastTimer = setTimeout(() => t.remove(), kind === "error" ? 9000 : 7000);
  }

  function showButton() {
    if (!isTop || document.querySelector(".aiapply-fab")) return;
    const b = document.createElement("button");
    b.className = "aiapply-fab";
    b.type = "button";
    b.title = "Fill this application with AI Apply (Alt+Shift+F)";
    b.innerHTML = '<span class="aiapply-spark">✦</span> AI Apply';
    b.addEventListener("click", async () => {
      if (b.disabled) return;
      b.disabled = true;
      b.classList.add("aiapply-busy");
      try {
        const r = await send("startFill");
        toast(summaryText(r), r.filled || r.files ? "success" : "info");
      } catch (e) {
        toast(e.message, "error");
      } finally {
        b.disabled = false;
        b.classList.remove("aiapply-busy");
      }
    });
    const close = document.createElement("span");
    close.className = "aiapply-fab-close";
    close.textContent = "×";
    close.title = "Hide on this page";
    close.addEventListener("click", (e) => {
      e.stopPropagation();
      b.remove();
    });
    b.appendChild(close);
    root().appendChild(b);
  }

  function summaryText(r) {
    if (!r) return "Nothing to fill on this page.";
    const bits = [];
    if (r.filled) bits.push(`filled ${r.filled} field${r.filled === 1 ? "" : "s"}`);
    if (r.files) bits.push(`attached ${r.files} document${r.files === 1 ? "" : "s"}`);
    if (!bits.length) return "AI Apply didn't find any empty fields to fill here.";
    let s = `AI Apply ${bits.join(" and ")}. Review everything before submitting.`;
    if (r.errors?.length) s += ` (${r.errors.length} issue${r.errors.length === 1 ? "" : "s"}: ${r.errors[0]})`;
    return s;
  }

  function looksLikeApplication() {
    if (ATS_HOSTS.test(location.href)) return true;
    if ([...document.querySelectorAll("iframe")].some((f) => ATS_HOSTS.test(f.src || ""))) return true;
    const fields = F.collect();
    const hasFile = fields.some((f) => f.kind === "file");
    const hasEmail = fields.some((f) => f.kind === "email" || /e ?mail/.test(F.norm(f.label)));
    const textHint = /apply|application|career|job|position|candidate/i.test(location.href + " " + document.title);
    return (fields.length >= 4 && (hasFile || hasEmail)) || (textHint && fields.length >= 3 && (hasFile || hasEmail));
  }

  async function maybeShowButton() {
    if (!isTop) return;
    try {
      const { settings } = await chrome.storage.local.get("settings");
      if (settings && settings.showFloatingButton === false) return;
    } catch {
      return;
    }
    if (looksLikeApplication()) showButton();
  }

  // ---------- filling ----------
  function base64ToFile(b64, name, type) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], name, { type });
  }

  function docName(profile, kind, job) {
    const { safeFileName } = globalThis.AIApplyPDF;
    const who = safeFileName(profile.name || [profile.firstName, profile.lastName].join(" ") || "Candidate");
    const co = job?.company ? "_" + safeFileName(job.company) : "";
    return `${who}_${kind}${co}.pdf`;
  }

  async function buildResumeFile(state, job, errors) {
    const { settings, profile, resume } = state;
    const aiReady = settings.apiKey || settings.provider === "openai-compatible";
    if (aiReady && job?.description) {
      try {
        // Automatic tailoring is opt-in; otherwise use a resume tailored for this job from the popup, if any.
        const tailored = await send("ai:tailorResume", { job, cachedOnly: !settings.tailorResume });
        if (!tailored) throw null;
        const merged = { ...profile, ...tailored, email: profile.email || tailored.email, phone: profile.phone || tailored.phone, name: profile.name || tailored.name };
        const blob = globalThis.AIApplyPDF.resumeToPdf(merged);
        return new File([blob], docName(merged, "Resume", job), { type: "application/pdf" });
      } catch (e) {
        if (e) errors.push("Resume tailoring failed, used your original: " + e.message);
      }
    }
    if (resume?.dataBase64) return base64ToFile(resume.dataBase64, resume.fileName || "Resume.pdf", resume.mimeType || "application/pdf");
    if (profile?.experience?.length) {
      const blob = globalThis.AIApplyPDF.resumeToPdf(profile);
      return new File([blob], docName(profile, "Resume", job), { type: "application/pdf" });
    }
    return null;
  }

  // Accept the answer shapes models actually return: {id: value}, {answers: {...}}, [{id, value}], or keyed by label.
  function normalizeAnswers(raw, batch) {
    let a = raw;
    while (a && typeof a === "object" && !Array.isArray(a) && a.answers && typeof a.answers === "object") a = a.answers;
    const out = {};
    if (Array.isArray(a)) {
      a.forEach((item, i) => {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const id = item.id ?? item.question_id ?? item.questionId ?? item.qid;
          const value = item.value ?? item.answer ?? item.response;
          out[id ?? batch[i]?.id] = value;
        } else if (batch[i]) out[batch[i].id] = item;
      });
      return out;
    }
    if (!a || typeof a !== "object") return out;
    const ids = new Set(batch.map((q) => q.id));
    const byLabel = new Map(batch.map((q) => [F.norm(q.label), q.id]));
    for (const [k, v] of Object.entries(a)) {
      if (ids.has(k)) out[k] = v;
      else if (byLabel.has(F.norm(k))) out[byLabel.get(F.norm(k))] = v;
      else {
        // Truncated or reworded label: closest question by label
        const i = F.bestMatch(batch.map((q) => q.label), k);
        if (i >= 0 && !(batch[i].id in out)) out[batch[i].id] = v;
      }
    }
    return out;
  }

  let coverLetterPromise = null;
  function getCoverLetter(job) {
    coverLetterPromise ||= send("ai:coverLetter", { job }).catch((e) => {
      coverLetterPromise = null;
      throw e;
    });
    return coverLetterPromise;
  }

  async function fill(job) {
    // Open collapsed sections first; their fields are hidden and would be skipped.
    if (F.expandSections()) {
      await F.sleep(300);
      await F.waitForQuiet(600, 4000);
    }
    let fields = F.collect();
    if (!fields.length) return null;

    const state = await send("getState");
    const { settings, profile, preferences } = state;
    const aiReady = !!(settings.apiKey || settings.provider === "openai-compatible");
    const report = { filled: 0, skipped: 0, files: 0, errors: [] };
    const canWrite = (f) => settings.overwriteFilled || !F.hasValue(f);
    toast("AI Apply is reading the application…", "info", true);

    // 1) Documents first: many ATSs parse the uploaded resume and prefill fields themselves.
    const fileFields = fields.filter((f) => f.kind === "file");
    const presentRoles = new Set(fileFields.map((f) => F.fileRole(f, fileFields)).filter(Boolean));
    const uploads = fileFields.map((f) => ({ f, role: F.fileRole(f, fileFields) })).filter((u) => u.role && canWrite(u.f));
    const wantCover = settings.uploadCoverLetter && aiReady;
    // Some sites have no file input until you click their upload button, which opens a pop-up (SuccessFactors).
    const triggers = F.uploadTriggers().filter((t) => !presentRoles.has(t.role) && (t.role === "resume" || wantCover));
    // Start writing the cover letter right away, so it isn't still being written while the page reacts
    // to the resume upload.
    if (wantCover && (uploads.some((u) => u.role === "cover") || triggers.some((t) => t.role === "cover"))) getCoverLetter(job).catch(() => {});

    async function documentFor(role) {
      if (role === "resume") {
        toast(settings.tailorResume && aiReady ? "Tailoring your resume to this job…" : "Attaching your resume…", "info", true);
        return buildResumeFile(state, job, report.errors);
      }
      if (role === "cover" && wantCover) {
        toast("Writing your cover letter…", "info", true);
        const text = await getCoverLetter(job);
        const blob = globalThis.AIApplyPDF.coverLetterToPdf(text, profile);
        return new File([blob], docName(profile, "Cover_Letter", job), { type: "application/pdf" });
      }
      return null;
    }

    // A resume upload can make the site re-render the form (Rippling, Ashby), replacing the other file
    // inputs; find the live input for a role again just before using it.
    const liveFileInput = (u) => {
      if (u.f.el.isConnected) return u.f.el;
      const r = F.refresh(u.f);
      if (r?.el?.isConnected) return r.el;
      const again = F.collect().filter((g) => g.kind === "file");
      return again.find((g) => F.fileRole(g, again) === u.role)?.el || null;
    };
    for (const u of uploads) {
      const { role } = u;
      try {
        const file = await documentFor(role);
        if (!file) continue;
        const el = liveFileInput(u);
        if (!el) { report.errors.push(`${role} upload: the upload box disappeared`); continue; }
        F.setFile(el, file);
        F.highlight(el);
        report.files++;
      } catch (e) {
        report.errors.push(`${role} upload: ${e.message}`);
      }
    }
    for (const role of ["resume", "cover"]) {
      const t = triggers.find((x) => x.role === role);
      if (!t) continue;
      try {
        const file = await documentFor(role);
        if (!file) continue;
        // Find the button again: the resume upload may have re-rendered the page.
        const live = t.el.isConnected ? t : F.uploadTriggers().find((x) => x.role === role);
        if (live && (await F.uploadViaTrigger(live.el, file))) report.files++;
        else report.errors.push(`couldn't attach your ${role === "cover" ? "cover letter" : "resume"} through the page's upload button`);
      } catch (e) {
        report.errors.push(`${role} upload: ${e.message}`);
      }
    }
    if (report.files) {
      // Uploads often make the site re-render the form (resume parsing); fill only after it settles.
      toast("Waiting for the page to process the upload…", "info", true);
      await F.sleep(1500);
      await F.waitForQuiet();
      fields = F.collect();
    }

    // 2) Standard profile fields (name, email, phone, links, address...) — no AI needed.
    const pending = [];
    for (const f of fields) {
      if (f.kind === "file") continue;
      if (!canWrite(f)) { report.skipped++; continue; }
      const key = F.classify(f);
      if (key === "coverLetterText") {
        if (settings.uploadCoverLetter && aiReady) pending.push({ f, cover: true });
        continue;
      }
      if (key) {
        if (await F.applyStandard(f, key, profile)) { F.highlight(f.el); report.filled++; continue; }
        if (key === "middleName") continue;
      }
      pending.push({ f });
    }

    // Cover letter text areas
    for (const p of pending.filter((p) => p.cover)) {
      try {
        toast("Writing your cover letter…", "info", true);
        const text = await getCoverLetter(job);
        if (await F.applyValue(p.f, text)) { F.highlight(p.f.el); report.filled++; }
      } catch (e) {
        report.errors.push("cover letter: " + e.message);
      }
    }

    // 3) Everything else -> AI answers based on resume + job posting.
    const questions = pending.filter((p) => !p.cover);
    if (questions.length && settings.answerWithAI && aiReady) {
      toast(`Answering ${questions.length} question${questions.length === 1 ? "" : "s"} with AI…`, "info", true);
      const payload = [];
      for (const { f } of questions) {
        const q = { id: f.id, label: f.label, type: f.kind, required: !!f.required };
        if (f.options) q.options = f.options;
        if (f.kind === "combobox" || f.kind === "dropdown") {
          const opts = await F.readComboboxOptions(f.el).catch(() => []);
          if (opts.length) q.options = opts;
        }
        if (f.maxLength) q.maxLength = f.maxLength;
        if (f.placeholder) q.placeholder = f.placeholder;
        if (f.kind === "date") q.format = "YYYY-MM-DD";
        payload.push(q);
      }
      const byId = new Map(questions.map(({ f }) => [f.id, f]));
      const unplaced = [];
      for (let i = 0; i < payload.length; i += 35) {
        const batch = payload.slice(i, i + 35);
        try {
          const answers = normalizeAnswers(await send("ai:answerQuestions", { job, questions: batch }), batch);
          if (!Object.keys(answers).length) report.errors.push("the AI returned no usable answers");
          for (const [id, value] of Object.entries(answers)) {
            const orig = byId.get(id);
            if (!orig || value === "" || value == null) continue;
            const f = F.refresh(orig);
            try {
              if (f && (await F.applyValue(f, value))) { F.highlight(f.el); report.filled++; }
              else {
                unplaced.push(F.clip(orig.label, 40));
                if (f?.required) F.highlight(f.el, false);
              }
            } catch (e) {
              report.errors.push(`"${F.clip(f.label, 40)}": ${e.message}`);
            }
          }
        } catch (e) {
          report.errors.push(e.message);
          break;
        }
      }
      if (unplaced.length) report.errors.push(`couldn't place ${unplaced.length} AI answer${unplaced.length === 1 ? "" : "s"} (e.g. "${unplaced[0]}")`);
    } else if (questions.length && !aiReady) {
      questions.forEach(({ f }) => f.required && F.highlight(f.el, false));
      report.errors.push("Add an API key in settings to answer custom questions");
    }

    // Flag required fields still empty
    for (const f of F.collect()) if (f.required && !F.hasValue(f)) F.highlight(f.el, false);

    toast(summaryText(report), report.errors.length && !report.filled ? "error" : "success");
    return report;
  }

  window.__aiApplyGetJobContext = getJobContext;
  window.__aiApplyFill = fill;
  window.__aiApplyToast = toast;

  // ---------- boot ----------
  maybeShowButton();
  if (isTop) {
    // SPAs (Workday, Ashby) render forms late; re-check a few times as the DOM changes.
    let checks = 0, timer;
    const mo = new MutationObserver(() => {
      if (document.querySelector(".aiapply-fab") || checks > 20) return mo.disconnect();
      clearTimeout(timer);
      timer = setTimeout(() => { checks++; maybeShowButton(); }, 800);
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => mo.disconnect(), 60000);
  }
})();
