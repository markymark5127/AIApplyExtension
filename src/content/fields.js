// Form field discovery, labeling, classification and value setting.
// Exposes globalThis.AIApplyFields for content.js. Works on plain HTML forms and React/Vue-controlled inputs
// (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, iCIMS, ...).
(function () {
  if (globalThis.AIApplyFields) return;

  const SKIP_TYPES = new Set(["hidden", "submit", "button", "reset", "image", "password", "search", "range", "color"]);
  let idCounter = 0;

  // ---------- helpers ----------
  const norm = (s) =>
    String(s ?? "")
      .toLowerCase()
      .replace(/[’']/g, "")
      .replace(/[^a-z0-9+#]+/g, " ")
      .trim();

  const clip = (s, n = 300) => {
    s = String(s ?? "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n) + "…" : s;
  };

  function isVisible(el) {
    if (!el.isConnected) return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return el.getClientRects().length > 0;
  }

  function aid(el) {
    if (!el.dataset.aiapplyId) el.dataset.aiapplyId = `f${++idCounter}`;
    return el.dataset.aiapplyId;
  }

  // Text of a node, excluding form controls and hidden helpers.
  function textOf(node) {
    if (!node) return "";
    const clone = node.cloneNode(true);
    clone.querySelectorAll("input,select,textarea,option,button,script,style,svg,[aria-hidden=true],.aiapply-ignore").forEach((n) => n.remove());
    return clip(clone.textContent, 400);
  }

  function byIds(ids) {
    return String(ids || "")
      .split(/\s+/)
      .map((id) => id && document.getElementById(id))
      .filter(Boolean)
      .map(textOf)
      .join(" ")
      .trim();
  }

  // Walk up looking for nearby question text (div-based forms without <label>).
  function nearbyText(el, maxDepth = 5) {
    let node = el;
    for (let d = 0; d < maxDepth && node && node !== document.body; d++) {
      let sib = node.previousElementSibling;
      let hops = 0;
      while (sib && hops < 3) {
        if (!sib.matches("input,select,textarea") && !sib.querySelector("input,select,textarea")) {
          const t = textOf(sib);
          if (t && t.length > 1) return t;
        }
        sib = sib.previousElementSibling;
        hops++;
      }
      node = node.parentElement;
      // Container whose own text (minus controls) is short enough to be a label
      if (node && node.querySelectorAll("input,select,textarea").length <= 1) {
        const t = textOf(node);
        if (t && t.length > 1 && t.length < 250) return t;
      }
    }
    return "";
  }

  function getLabel(el) {
    const parts = [];
    const labelled = byIds(el.getAttribute("aria-labelledby"));
    if (labelled) parts.push(labelled);
    if (el.labels && el.labels.length) parts.push([...el.labels].map(textOf).join(" "));
    if (!parts.length && el.getAttribute("aria-label")) parts.push(el.getAttribute("aria-label"));
    if (!parts.length) {
      const wrap = el.closest("label");
      if (wrap) parts.push(textOf(wrap));
    }
    if (!parts.length) {
      const t = nearbyText(el);
      if (t) parts.push(t);
    }
    if (!parts.length && el.placeholder) parts.push(el.placeholder);
    if (!parts.length && el.title) parts.push(el.title);
    if (!parts.length) parts.push(humanize(el.name || el.id || ""));
    return clip(parts.join(" ").replace(/\*/g, "").trim(), 300);
  }

  function groupLabel(inputs) {
    const first = inputs[0];
    const group = first.closest('fieldset,[role=radiogroup],[role=group]');
    if (group) {
      const legend = group.querySelector("legend");
      const t =
        (legend && textOf(legend)) ||
        byIds(group.getAttribute("aria-labelledby")) ||
        group.getAttribute("aria-label") ||
        "";
      if (t) return clip(t.replace(/\*/g, ""), 300);
    }
    // Climb until the container holds all options, then take preceding text.
    let container = first.parentElement;
    while (container && container !== document.body && !inputs.every((i) => container.contains(i))) container = container.parentElement;
    const t = container ? nearbyText(container, 3) : "";
    return clip((t || humanize(first.name || "")).replace(/\*/g, ""), 300);
  }

  function optionLabel(input) {
    if (input.labels && input.labels.length) return textOf(input.labels[0]);
    const wrap = input.closest("label");
    if (wrap) return textOf(wrap);
    const al = input.getAttribute("aria-label");
    if (al) return al;
    const next = input.nextElementSibling || input.parentElement?.nextElementSibling;
    if (next) {
      const t = textOf(next);
      if (t) return t;
    }
    return input.value;
  }

  function humanize(s) {
    return String(s)
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[_\-\[\].]+/g, " ")
      .trim();
  }

  function isRequired(el) {
    if (el.required || el.getAttribute("aria-required") === "true") return true;
    const lbl = el.labels?.[0]?.textContent || "";
    return /\*/.test(lbl);
  }

  // ---------- discovery ----------
  // Returns an array of field descriptors: { id, kind, el|els, label, options, required, ... }
  function collect(root = document) {
    const fields = [];
    const radioGroups = new Map();
    const checkGroups = new Map();

    const controls = root.querySelectorAll("input, textarea, select");
    for (const el of controls) {
      if (el.disabled || el.readOnly) continue;
      if (el.closest(".aiapply-root")) continue;
      const type = (el.getAttribute("type") || el.tagName).toLowerCase();
      if (SKIP_TYPES.has(type)) continue;

      if (type === "file") {
        fields.push({ id: aid(el), kind: "file", el, label: getLabel(el), accept: el.accept || "", required: isRequired(el) });
        continue;
      }
      // Radios/checkboxes are often visually hidden behind custom styling; check their label instead.
      const visTarget = (type === "radio" || type === "checkbox") && !isVisible(el) ? el.labels?.[0] || el.parentElement : el;
      if (!visTarget || !isVisible(visTarget)) continue;

      if (type === "radio") {
        const key = el.name || el.closest('[role=radiogroup],fieldset')?.id || aid(el);
        if (!radioGroups.has(key)) radioGroups.set(key, []);
        radioGroups.get(key).push(el);
        continue;
      }
      if (type === "checkbox") {
        const key = el.name && root.querySelectorAll(`input[type=checkbox][name="${CSS.escape(el.name)}"]`).length > 1 ? el.name : null;
        if (key) {
          if (!checkGroups.has(key)) checkGroups.set(key, []);
          checkGroups.get(key).push(el);
        } else {
          fields.push({ id: aid(el), kind: "checkbox", el, label: getLabel(el), required: isRequired(el) });
        }
        continue;
      }
      if (el.tagName === "SELECT") {
        const options = [...el.options]
          .filter((o) => !isPlaceholderOption(o))
          .map((o) => clip(o.textContent, 120))
          .filter(Boolean);
        fields.push({ id: aid(el), kind: "select", el, label: getLabel(el), options, required: isRequired(el) });
        continue;
      }
      const isCombo = el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete") === "list";
      fields.push({
        id: aid(el),
        kind: isCombo ? "combobox" : el.tagName === "TEXTAREA" ? "textarea" : type === "text" || type === "input" ? "text" : type,
        el,
        label: getLabel(el),
        placeholder: el.placeholder || "",
        autocomplete: (el.getAttribute("autocomplete") || "").toLowerCase(),
        maxLength: el.maxLength > 0 ? el.maxLength : undefined,
        required: isRequired(el),
      });
    }

    for (const els of radioGroups.values()) {
      fields.push({ id: aid(els[0]), kind: "radio", els, el: els[0], label: groupLabel(els), options: els.map(optionLabel), required: els.some(isRequired) });
    }
    for (const els of checkGroups.values()) {
      fields.push({ id: aid(els[0]), kind: "checkbox-group", els, el: els[0], label: groupLabel(els), options: els.map(optionLabel), required: false });
    }
    return fields;
  }

  function isPlaceholderOption(o) {
    const t = norm(o.textContent);
    return (o.value === "" && (!t || /select|choose|please|^ $/.test(t))) || /^(select|choose|please select|select one|select an option|--+)$/.test(t);
  }

  function hasValue(f) {
    switch (f.kind) {
      case "radio":
        return f.els.some((e) => e.checked);
      case "checkbox-group":
        return f.els.some((e) => e.checked);
      case "checkbox":
        return f.el.checked;
      case "select": {
        const o = f.el.selectedOptions[0];
        return !!o && !isPlaceholderOption(o);
      }
      case "file":
        return f.el.files && f.el.files.length > 0;
      default:
        return String(f.el.value || "").trim().length > 0;
    }
  }

  // ---------- classification of standard profile fields ----------
  // Patterns are tested against "label name id placeholder" (normalized). Order matters.
  const RULES = [
    ["coverLetterText", /cover letter/],
    ["email", /e ?mail/],
    ["linkedin", /linkedin/],
    ["github", /github/],
    ["firstName", /\b(first|given|fore) ?name\b|\bfname\b|preferred (first )?name|nickname/],
    ["lastName", /\b(last|family|sur) ?name\b|\blname\b|\bsurname\b/],
    ["middleName", /\bmiddle ?name\b|middle initial/],
    ["phone", /\b(phone|mobile|cell|telephone)\b(?! (type|extension|ext|country))/],
    ["portfolio", /portfolio|personal (web)?site|\bwebsite\b|\bblog\b|other url|\burl\b/],
    ["location", /^location\b|current location|where are you (currently )?(located|based)|city state|location city/],
    ["address", /street|address ?(line)? ?1\b|^address$|mailing address|home address|street address/],
    ["city", /\bcity\b|\btown\b/],
    ["state", /\bstate\b|province|\bregion\b/],
    ["zip", /\bzip\b|postal|post code|postcode/],
    ["country", /\bcountry\b(?! code)/],
    ["currentCompany", /current (company|employer)|most recent (company|employer)|^company$|^employer$/],
    ["currentTitle", /current (job )?title|current (role|position)|most recent (job )?title|^title$|^job title$/],
    ["school", /^school$|^university$|school name|^college$|institution name/],
    ["degree", /^degree$|degree type|highest degree/],
    ["fullName", /^name$|full ?name|legal name|your name|candidate name|^name /],
  ];

  const AUTOCOMPLETE = {
    "given-name": "firstName",
    "family-name": "lastName",
    "additional-name": "middleName",
    name: "fullName",
    email: "email",
    tel: "phone",
    "tel-national": "phone",
    "street-address": "address",
    "address-line1": "address",
    "address-level2": "city",
    "address-level1": "state",
    "postal-code": "zip",
    country: "country",
    "country-name": "country",
    organization: "currentCompany",
    "organization-title": "currentTitle",
    url: "portfolio",
  };

  function classify(f) {
    if (!["text", "email", "tel", "url", "textarea", "select", "combobox", "number"].includes(f.kind)) return null;
    if (f.autocomplete && AUTOCOMPLETE[f.autocomplete]) return AUTOCOMPLETE[f.autocomplete];
    if (f.kind === "email") return "email";
    if (f.kind === "tel") return "phone";
    const label = norm(f.label);
    if (label.length > 70 && !/cover letter/.test(label)) return null; // real questions go to the AI
    const hay = [label, norm(humanize(f.el.name || "")), norm(humanize(f.el.id || "")), norm(f.placeholder)].join(" | ");
    for (const [key, re] of RULES) {
      if (key === "coverLetterText" && f.kind !== "textarea") continue;
      if (re.test(label) || (label.length < 3 && re.test(hay))) return key;
    }
    // name/id-only matches for unlabeled inputs
    for (const [key, re] of RULES) {
      if (key === "coverLetterText" || key === "fullName") continue;
      if (re.test(hay)) return key;
    }
    return null;
  }

  function standardValue(key, profile) {
    const p = profile || {};
    const loc = p.location || {};
    const links = p.links || {};
    const nameParts = String(p.name || "").trim().split(/\s+/);
    const first = p.firstName || nameParts[0] || "";
    const last = p.lastName || (nameParts.length > 1 ? nameParts.slice(1).join(" ") : "");
    const exp0 = (p.experience || [])[0] || {};
    const edu0 = (p.education || [])[0] || {};
    switch (key) {
      case "firstName": return first;
      case "lastName": return last;
      case "middleName": return p.middleName || "";
      case "fullName": return p.name || [first, last].filter(Boolean).join(" ");
      case "email": return p.email || "";
      case "phone": return p.phone || "";
      case "linkedin": return links.linkedin || "";
      case "github": return links.github || "";
      case "portfolio": return links.portfolio || links.github || "";
      case "address": return loc.address || "";
      case "city": return loc.city || "";
      case "state": return loc.state || "";
      case "zip": return loc.zip || "";
      case "country": return loc.country || "";
      case "location": return [loc.city, loc.state].filter(Boolean).join(", ") || loc.country || "";
      case "currentCompany": return exp0.company || "";
      case "currentTitle": return exp0.title || "";
      case "school": return edu0.school || "";
      case "degree": return edu0.degree || "";
      default: return "";
    }
  }

  // ---------- value setting (React/Vue safe) ----------
  function setNativeValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    el.focus({ preventScroll: true });
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
  }

  // Best option match: exact > starts-with > contains > token overlap.
  function bestMatch(options, answer) {
    const a = norm(answer);
    if (!a) return -1;
    const opts = options.map(norm);
    let i = opts.indexOf(a);
    if (i >= 0) return i;
    // common synonyms
    const syn = { yes: ["yes", "true", "i am", "i do", "i will", "i have"], no: ["no", "false", "i am not", "i do not", "i dont", "i will not"] };
    for (const [k, list] of Object.entries(syn)) {
      if (list.includes(a)) {
        i = opts.findIndex((o) => o === k || o.startsWith(k + " "));
        if (i >= 0) return i;
      }
    }
    i = opts.findIndex((o) => o.startsWith(a) || a.startsWith(o));
    if (i >= 0 && opts[i].length > 1) return i;
    i = opts.findIndex((o) => o.includes(a) || (o.length > 3 && a.includes(o)));
    if (i >= 0) return i;
    const at = new Set(a.split(" ").filter((w) => w.length > 2));
    let best = -1, bestScore = 0;
    opts.forEach((o, idx) => {
      const score = o.split(" ").filter((w) => at.has(w)).length;
      if (score > bestScore) { best = idx; bestScore = score; }
    });
    return best;
  }

  // US state abbreviations so "PA" matches "Pennsylvania" and vice versa.
  const STATES = { AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming" };
  function expandAnswer(answer) {
    const s = String(answer ?? "").trim();
    const up = s.toUpperCase();
    if (STATES[up]) return [s, STATES[up]];
    const abbr = Object.keys(STATES).find((k) => STATES[k].toLowerCase() === s.toLowerCase());
    if (abbr) return [s, abbr];
    if (/^(us|usa|u s a|united states of america)$/i.test(s.replace(/\./g, " ").trim())) return [s, "United States"];
    return [s];
  }

  function selectOption(select, answer) {
    const opts = [...select.options];
    const labels = opts.map((o) => o.textContent);
    for (const a of expandAnswer(answer)) {
      let i = bestMatch(labels, a);
      if (i < 0) i = opts.findIndex((o) => norm(o.value) === norm(a));
      if (i >= 0 && !isPlaceholderOption(opts[i])) {
        setNativeValue(select, opts[i].value);
        return true;
      }
    }
    return false;
  }

  function clickChoice(input, want = true) {
    if (input.checked === want) return;
    const target = input.labels?.[0] && !isVisible(input) ? input.labels[0] : input;
    target.click();
    if (input.checked !== want) {
      input.checked = want;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Custom dropdowns (react-select, Workday, etc.): open, read visible options, pick one.
  async function openCombobox(el) {
    el.focus();
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, bubbles: true }));
    await sleep(250);
  }
  function visibleOptions(el) {
    const listId = el.getAttribute("aria-controls") || el.getAttribute("aria-owns");
    const scope = (listId && document.getElementById(listId)) || document;
    return [...scope.querySelectorAll('[role=option]')].filter(isVisible);
  }
  async function readComboboxOptions(el) {
    await openCombobox(el);
    const opts = visibleOptions(el).map((o) => clip(o.textContent, 120)).slice(0, 60);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
    el.blur();
    await sleep(80);
    return opts;
  }
  async function pickCombobox(el, answer) {
    for (const a of expandAnswer(answer)) {
      setNativeValue(el, a);
      await openCombobox(el);
      setNativeValue(el, a);
      await sleep(350);
      const opts = visibleOptions(el);
      const i = bestMatch(opts.map((o) => o.textContent), a);
      if (i >= 0) {
        opts[i].dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        opts[i].click();
        await sleep(100);
        return true;
      }
    }
    // Free-text combobox (e.g. location autocomplete with no match): leave typed value.
    return String(el.value || "").length > 0;
  }

  async function applyValue(f, value) {
    if (value === undefined || value === null || value === "") return false;
    switch (f.kind) {
      case "select":
        return selectOption(f.el, Array.isArray(value) ? value[0] : value);
      case "radio": {
        const i = bestMatch(f.options, String(value));
        if (i < 0) return false;
        clickChoice(f.els[i], true);
        return true;
      }
      case "checkbox": {
        const want = value === true || /^(true|yes|y|checked|1|agree)$/i.test(String(value));
        clickChoice(f.el, want);
        return want;
      }
      case "checkbox-group": {
        const wanted = (Array.isArray(value) ? value : [value]).map(String);
        let any = false;
        for (const w of wanted) {
          const i = bestMatch(f.options, w);
          if (i >= 0) { clickChoice(f.els[i], true); any = true; }
        }
        return any;
      }
      case "combobox":
        return pickCombobox(f.el, String(value));
      case "date": {
        const d = new Date(value);
        const v = /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? String(value) : isNaN(d) ? "" : d.toISOString().slice(0, 10);
        if (!v) return false;
        setNativeValue(f.el, v);
        return true;
      }
      case "number": {
        const n = String(value).match(/-?\d+(\.\d+)?/);
        if (!n) return false;
        setNativeValue(f.el, n[0]);
        return true;
      }
      default: {
        let v = Array.isArray(value) ? value.join(", ") : String(value);
        if (f.maxLength && v.length > f.maxLength) v = v.slice(0, f.maxLength);
        setNativeValue(f.el, v);
        return true;
      }
    }
  }

  function setFile(input, file) {
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    // Some uploaders listen for drops on a wrapping zone instead of change on the input.
    if (!input.files.length) {
      const zone = input.closest("[class*=drop],[class*=upload]") || input.parentElement;
      zone?.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: dt }));
    }
  }

  function fileRole(f, allFileFields) {
    const t = norm(f.label + " " + (f.el.name || "") + " " + (f.el.id || ""));
    if (/cover/.test(t)) return "cover";
    if (/resume|\bcv\b|curriculum/.test(t)) return "resume";
    if (/transcript|portfolio|writing sample|photo|headshot|image|certificate|other|additional/.test(t)) return null;
    return allFileFields.length === 1 ? "resume" : null;
  }

  function highlight(el, ok = true) {
    let target = el;
    if (el.type === "radio") target = el.closest("fieldset,[role=radiogroup]") || el.closest("label") || el;
    else if (el.type === "checkbox") target = el.closest("label") || el;
    target.classList.add(ok ? "aiapply-filled" : "aiapply-review");
  }

  globalThis.AIApplyFields = {
    collect, hasValue, classify, standardValue, applyValue, setFile, fileRole, readComboboxOptions,
    highlight, isVisible, norm, clip, sleep, bestMatch,
  };
})();
