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
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "") // résumé -> resume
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
    // A <label> may have no text of its own and point at its caption with aria-labelledby (Rippling uploads).
    const labelText = (l) => textOf(l) || byIds(l.getAttribute("aria-labelledby")) || l.getAttribute("aria-label") || "";
    const fromLabels = [...(el.labels || [])].map(labelText).filter(Boolean).join(" ");
    if (fromLabels) parts.push(fromLabels);
    if (!parts.length && el.getAttribute("aria-label")) parts.push(el.getAttribute("aria-label"));
    if (!parts.length) {
      const wrap = el.closest("label");
      const t = wrap && labelText(wrap);
      if (t) parts.push(t);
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

  // Inputs that act as dropdown triggers (react-select, Workday, MUI Autocomplete, ...).
  function isComboInput(el) {
    const hp = el.getAttribute("aria-haspopup");
    return el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete") === "list" || hp === "listbox" || (hp === "true" && el.hasAttribute("aria-expanded"));
  }

  // Non-input elements that open a list of options (button/div based dropdowns).
  const TRIGGER_SEL = '[role=combobox], [aria-haspopup=listbox], button[aria-haspopup=true][aria-expanded], [aria-haspopup=true][role=button][aria-expanded]';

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

    const selects = new Set();

    const controls = root.querySelectorAll("input, textarea, select");
    for (const el of controls) {
      if (el.disabled) continue;
      if (el.closest(".aiapply-root")) continue;
      const type = (el.getAttribute("type") || el.tagName).toLowerCase();
      if (SKIP_TYPES.has(type)) continue;
      const comboLike = el.tagName === "INPUT" && isComboInput(el);
      // Read-only inputs are skipped, except non-searchable dropdowns (react-select renders a read-only input).
      if (el.readOnly && !comboLike) continue;

      if (type === "file") {
        fields.push({ id: aid(el), kind: "file", el, label: getLabel(el), accept: el.accept || "", required: isRequired(el) });
        continue;
      }
      // Radios/checkboxes are often visually hidden behind custom styling; check their label instead.
      // Native selects hidden behind a styled widget (select2, Chosen, bootstrap-select) still drive the value.
      // Tiny/transparent combobox inputs: check their wrapper.
      const visTarget =
        ((type === "radio" || type === "checkbox") && !isVisible(el)) ? el.labels?.[0] || el.parentElement
        : (el.tagName === "SELECT" || comboLike) && !isVisible(el) ? el.parentElement
        : el;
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
        if (!options.length) continue;
        selects.add(el);
        fields.push({ id: aid(el), kind: "select", el, label: getLabel(el), options, required: isRequired(el) });
        continue;
      }
      // <input list="..."> with a <datalist> of suggestions
      const datalist = el.list && !comboLike ? [...el.list.options].map((o) => clip(o.value || o.label, 120)).filter(Boolean).slice(0, 200) : null;
      fields.push({
        id: aid(el),
        kind: comboLike ? "combobox" : el.tagName === "TEXTAREA" ? "textarea" : type === "text" || type === "input" ? "text" : type,
        el,
        ...(datalist?.length ? { options: datalist, datalist: true } : {}),
        label: getLabel(el),
        placeholder: el.placeholder || "",
        autocomplete: (el.getAttribute("autocomplete") || "").toLowerCase(),
        maxLength: el.maxLength > 0 ? el.maxLength : undefined,
        required: isRequired(el),
      });
    }

    // Custom dropdowns with no form control inside (Workday, Ashby, Headless UI, Radix, MUI Select, ...).
    const triggers = [];
    for (const el of root.querySelectorAll(TRIGGER_SEL)) {
      if (el.matches("input,select,textarea")) continue;
      if (el.closest(".aiapply-root,[role=listbox],[role=option],[role=menu]")) continue;
      if (el.getAttribute("aria-disabled") === "true" || el.disabled) continue;
      if (el.querySelector("input:not([type=hidden]),select,textarea")) continue; // its inner control is collected above
      if (triggers.some((t) => t.contains(el) || el.contains(t))) continue;
      if (!isVisible(el)) continue;
      // Widget that only mirrors a native <select> we already handle.
      let anc = el.parentElement, mirrors = false;
      for (let d = 0; d < 3 && anc && !mirrors; d++, anc = anc.parentElement) mirrors = [...anc.children].some((c) => selects.has(c));
      if (mirrors) continue;
      triggers.push(el);
      fields.push({ id: aid(el), kind: "dropdown", el, label: getLabel(el), required: isRequired(el) });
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
      case "combobox":
      case "dropdown":
        return !isPlaceholderText(displayText(f.el));
      default:
        return String(f.el.value || "").trim().length > 0;
    }
  }

  // What a custom dropdown currently shows as its selection.
  function displayText(el) {
    if (el.tagName !== "INPUT") return clip(el.innerText || el.textContent, 200);
    if (String(el.value || "").trim()) return el.value;
    // react-select & friends render the chosen value next to an empty input.
    let node = el.parentElement;
    for (let d = 0; d < 5 && node && node !== document.body; d++, node = node.parentElement) {
      const v = node.querySelector('[class*="singleValue"],[class*="single-value"],[class*="multiValue"],[class*="multi-value"],.select2-selection__rendered,[class*="selected-value"],.MuiChip-label');
      if (v) return clip(v.textContent, 200);
    }
    return "";
  }
  function isPlaceholderText(t) {
    const n = norm(t);
    return !n || /^(select|choose|please|pick|search|start typing|type to|none selected|nothing selected|no selection)\b/.test(n);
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
    ["school", /^school$|^university$|^college$|^institution$|(school|university|college|institution) name|name of (your )?(school|university|college|institution)|college ?university|school ?university|^school or university/],
    ["degree", /^degree$|degree type|highest degree|^degree (earned|obtained|received)/],
    ["fieldOfStudy", /field of study|^major$|^major field|area of study|^discipline$|^concentration$|^program of study/],
    ["eduEnd", /graduation (date|year|month)|expected graduation|year of graduation|date of graduation|^graduation$|^graduated$/],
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

  // Is this control inside an application's Education section?
  function inEducationSection(el) {
    if (/educat/i.test(`${el.name || ""} ${el.id || ""}`)) return true;
    let node = el.parentElement;
    for (let d = 0; d < 8 && node && node !== document.body; d++, node = node.parentElement) {
      const attrs = [node.id, typeof node.className === "string" ? node.className : "", node.getAttribute("data-automation-id"), node.getAttribute("aria-label"), node.getAttribute("name")].join(" ");
      if (/educat/i.test(attrs)) return true;
      if (/experience|employment|work.?history/i.test(attrs)) return false;
      const head = node.querySelector(":scope > legend, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > [role=heading]");
      if (head) return /educat|school|universit|college/i.test(head.textContent);
    }
    return false;
  }

  function classify(f) {
    if (!["text", "email", "tel", "url", "textarea", "select", "combobox", "dropdown", "number", "date", "month"].includes(f.kind)) return null;
    // Start/end dates of school: "Start date", "From", "End date year", "To"... only inside an Education section.
    {
      const label = norm(f.label);
      const hay = [label, norm(humanize(f.el.name || "")), norm(humanize(f.el.id || ""))].join(" ");
      if (label.length < 50 && /date|month|year|^from\b|^to\b|^start|^end|attended/.test(hay) && inEducationSection(f.el)) {
        if (/\b(start|from|began|begin|beginning|attended from)\b/.test(hay)) return "eduStart";
        if (/\b(end|to|until|graduat\w*|completion|completed|finish\w*)\b/.test(hay)) return "eduEnd";
      }
    }
    if (["date", "month"].includes(f.kind)) return /graduat/.test(norm(f.label)) ? "eduEnd" : null;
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
      case "fieldOfStudy": return edu0.field || "";
      case "eduStart": return edu0.start || "";
      case "eduEnd": return /present|current/i.test(edu0.end || "") ? "" : edu0.end || "";
      default: return "";
    }
  }

  // ---------- dates ("Aug 2014", "2014-08", "08/2014", "May 2018", "Expected May 2027", "2018") ----------
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function parseLooseDate(s) {
    s = String(s ?? "").trim();
    if (!s || /^(present|current|now)$/i.test(s)) return null;
    let m = s.match(/\b((?:19|20)\d{2})-(\d{1,2})\b/);
    if (m) return { year: +m[1], month: +m[2] };
    m = s.match(/\b(\d{1,2})\/(?:\d{1,2}\/)?((?:19|20)\d{2})\b/);
    if (m) return { year: +m[2], month: +m[1] };
    const y = s.match(/\b(19|20)\d{2}\b/);
    if (!y) return null;
    const lower = s.toLowerCase();
    const mi = MONTHS.findIndex((n) => new RegExp(`\\b${n.slice(0, 3).toLowerCase()}`).test(lower));
    if (mi < 0 && /\b(fall|autumn)\b/.test(lower)) return { year: +y[0], month: 9 };
    if (mi < 0 && /\bspring\b/.test(lower)) return { year: +y[0], month: 5 };
    if (mi < 0 && /\bsummer\b/.test(lower)) return { year: +y[0], month: 6 };
    if (mi < 0 && /\bwinter\b/.test(lower)) return { year: +y[0], month: 12 };
    return { year: +y[0], month: mi >= 0 ? mi + 1 : 0 };
  }
  // Ways to write a date for this particular control, best first.
  function dateCandidates(raw, f) {
    const d = parseLooseDate(raw);
    if (!d) return [raw];
    const hay = norm([f.label, humanize(f.el.name || ""), humanize(f.el.id || ""), f.placeholder || ""].join(" "));
    const mm = d.month ? String(d.month).padStart(2, "0") : "";
    const wantsMonth = /\bmonth\b|\bmm\b/.test(hay), wantsYear = /\byear\b|\byyyy\b/.test(hay);
    if (wantsMonth && !wantsYear) return d.month ? [MONTHS[d.month - 1], MONTHS[d.month - 1].slice(0, 3), mm, String(d.month)] : [];
    if (wantsYear && !wantsMonth) return [String(d.year)];
    if (f.kind === "date") return [`${d.year}-${mm || "01"}-01`];
    if (f.kind === "month") return [`${d.year}-${mm || "01"}`];
    const ph = String(f.placeholder || "").toLowerCase();
    if (/mm ?\/ ?yyyy/.test(ph) && mm) return [`${mm}/${d.year}`];
    if (/mm ?\/ ?dd ?\/ ?yyyy/.test(ph)) return [`${mm || "01"}/01/${d.year}`];
    if (/yyyy-mm/.test(ph) && mm) return [`${d.year}-${mm}`];
    return [raw, d.month ? `${MONTHS[d.month - 1]} ${d.year}` : String(d.year), String(d.year)];
  }

  // Fill a classified profile field; dates are tried in each format the control might accept.
  async function applyStandard(f, key, profile) {
    const v = standardValue(key, profile);
    if (!v) return false;
    const candidates = key === "eduStart" || key === "eduEnd" ? dateCandidates(v, f) : [v];
    for (const c of candidates) if (await applyValue(f, c)) return true;
    return false;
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

  // ---------- custom dropdowns (react-select, Workday, Ashby, MUI, Radix, Headless UI, select2, ...) ----------
  const OPTION_SEL = "[role=option],[role=menuitemradio],[role=menuitem]";
  const OPTION_FALLBACK_SEL = '[role=listbox] li,[class*="menu"] [class*="option"],[class*="dropdown"] li,[class*="results"] li,.select2-results__option,.chosen-results li';
  const NON_OPTION = /^(no (options|results|matches)|loading|searching|type to search|start typing)/;

  function fire(el, type) {
    const init = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: /down$/.test(type) ? 1 : 0 };
    const ev = type.startsWith("pointer") && typeof PointerEvent === "function" ? new PointerEvent(type, { ...init, pointerId: 1, pointerType: "mouse", isPrimary: true }) : new MouseEvent(type, init);
    el.dispatchEvent(ev);
  }
  function press(el, key) {
    const codes = { ArrowDown: 40, Enter: 13, Escape: 27, " ": 32 };
    const init = { key, code: key === " " ? "Space" : key, keyCode: codes[key], which: codes[key], bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent("keydown", init));
    el.dispatchEvent(new KeyboardEvent("keyup", init));
  }
  function realClick(el) {
    fire(el, "pointerover"); fire(el, "mouseover"); fire(el, "mousemove");
    fire(el, "pointerdown"); fire(el, "mousedown");
    fire(el, "pointerup"); fire(el, "mouseup");
    fire(el, "click");
  }
  // Set an input's value like typing would, without blurring (blur closes most dropdowns).
  function typeInto(el, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    el.focus({ preventScroll: true });
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    // Some comboboxes filter on keyup rather than input (SuccessFactors picklists).
    const last = String(value).slice(-1);
    if (last) el.dispatchEvent(new KeyboardEvent("keyup", { key: last, bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  const optText = (o) => clip(o.innerText || o.textContent, 120);

  function outermost(list) {
    return list.filter((o) => !list.some((p) => p !== o && p.contains(o)));
  }
  function usable(o) {
    return isVisible(o) && !o.closest(".aiapply-root") && o.getAttribute("aria-disabled") !== "true" && !NON_OPTION.test(norm(optText(o))) && optText(o);
  }
  function allVisibleOptions(scope = document) {
    let opts = [...scope.querySelectorAll(OPTION_SEL)].filter(usable);
    if (!opts.length) opts = [...scope.querySelectorAll(OPTION_FALLBACK_SEL)].filter(usable);
    return outermost(opts);
  }
  // Options belonging to this dropdown: its aria-controls list if any, else options that appeared after opening it.
  function visibleOptions(el, before) {
    const ids = [el.getAttribute("aria-controls"), el.getAttribute("aria-owns"), el.closest("[aria-controls]")?.getAttribute("aria-controls")]
      .join(" ").split(/\s+/).filter(Boolean);
    for (const id of ids) {
      const scope = document.getElementById(id);
      if (scope) {
        const o = allVisibleOptions(scope);
        if (o.length) return o;
      }
    }
    const opts = allVisibleOptions();
    // Options that were already showing belong to some other dropdown left open.
    return before ? opts.filter((o) => !before.has(o)) : opts;
  }

  // Options each dropdown last showed, in case its menu didn't close (some ignore Escape/blur).
  const lastOptions = new WeakMap();
  function stillOpen(el) {
    const prev = (lastOptions.get(el) || []).filter((o) => o.isConnected && usable(o));
    return prev.length ? prev : null;
  }

  // Try progressively stronger ways of opening, stopping as soon as options show (so toggles aren't closed again).
  async function openDropdown(el, before = new Set(allVisibleOptions())) {
    el.scrollIntoView({ block: "nearest" });
    el.focus({ preventScroll: true });
    const steps = [
      () => { fire(el, "pointerdown"); fire(el, "mousedown"); },
      () => { fire(el, "pointerup"); fire(el, "mouseup"); fire(el, "click"); },
      () => press(el, "ArrowDown"),
      () => { if (el.tagName !== "INPUT") press(el, "Enter"); },
      () => { if (el.tagName !== "INPUT") press(el, " "); },
    ];
    for (const step of steps) {
      step();
      await sleep(220);
      const opts = visibleOptions(el, before);
      if (opts.length) {
        lastOptions.set(el, opts);
        return opts;
      }
      const prev = stillOpen(el);
      if (prev) return prev;
    }
    return [];
  }
  async function closeDropdown(el) {
    const active = document.activeElement;
    if (active && active !== el && active !== document.body) press(active, "Escape");
    press(el, "Escape");
    el.blur();
    await sleep(80);
  }

  async function readComboboxOptions(el) {
    const opts = (await openDropdown(el)).map(optText).filter(Boolean).slice(0, 80);
    await closeDropdown(el);
    return opts;
  }

  async function choose(opt) {
    opt.scrollIntoView({ block: "nearest" });
    realClick(opt);
    await sleep(150);
  }

  // Button/div dropdowns and read-only combobox inputs: open, pick, and use an in-popup search box if there is one.
  async function pickDropdown(el, answer) {
    for (const a of expandAnswer(answer)) {
      const before = new Set(allVisibleOptions());
      let opts = await openDropdown(el, before);
      let i = bestMatch(opts.map(optText), a);
      if (i < 0) {
        const search = document.activeElement;
        if (search && search !== el && search.tagName === "INPUT" && !search.readOnly) {
          typeInto(search, a);
          await sleep(450);
          opts = visibleOptions(el, before);
          i = bestMatch(opts.map(optText), a);
        }
      }
      if (i >= 0) {
        await choose(opts[i]);
        return true;
      }
      await closeDropdown(el);
    }
    return false;
  }

  // Searchable comboboxes: type to filter, then click the best option. Falls back to the unfiltered list.
  async function pickCombobox(el, answer) {
    if (el.readOnly) return pickDropdown(el, answer);
    let sawOptions = false;
    for (const a of expandAnswer(answer)) {
      const before = new Set(allVisibleOptions());
      typeInto(el, a);
      await sleep(400);
      let opts = visibleOptions(el, before);
      if (!opts.length) {
        await openDropdown(el, before);
        typeInto(el, a);
        await sleep(400);
        opts = visibleOptions(el, before);
      }
      // The full answer may filter everything out ("Yes, I am authorized" vs "Yes"): show the whole list.
      if (!opts.length || bestMatch(opts.map(optText), a) < 0) {
        typeInto(el, "");
        await sleep(200);
        const all = visibleOptions(el, before);
        opts = all.length ? all : await openDropdown(el, before);
      }
      sawOptions ||= opts.length > 0;
      const i = bestMatch(opts.map(optText), a);
      if (i >= 0) {
        await choose(opts[i]);
        return true;
      }
    }
    if (sawOptions) {
      // A list of fixed choices with no match: don't leave junk text behind.
      typeInto(el, "");
      await closeDropdown(el);
      return false;
    }
    // Free-text combobox (no suggestions at all): keep the typed value.
    typeInto(el, String(answer));
    el.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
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
        return pickCombobox(f.el, Array.isArray(value) ? String(value[0]) : String(value));
      case "dropdown":
        return pickDropdown(f.el, Array.isArray(value) ? String(value[0]) : String(value));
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
        if (f.datalist) {
          const i = bestMatch(f.options, v);
          if (i >= 0) v = f.options[i];
        }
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
    // "Autofill from resume" boxes (Ashby, Greenhouse...) make the site parse the file and re-render the
    // whole form later, wiping what we filled. Skip them when the form has its own resume field.
    if (/autofill|auto fill|parse your resume/.test(t)) {
      const others = allFileFields.filter((g) => g !== f && /resume|\bcv\b/.test(norm(g.label + " " + (g.el.name || "") + " " + (g.el.id || ""))));
      if (others.length) return null;
    }
    if (/cover/.test(t)) return "cover";
    if (/resume|\bcv\b|curriculum/.test(t)) return "resume";
    if (/transcript|portfolio|writing sample|photo|headshot|image|certificate|other|additional/.test(t)) return null;
    return allFileFields.length === 1 ? "resume" : null;
  }

  // ---- upload buttons that open a pop-up instead of being a file input (SuccessFactors "Upload a Resume") ----
  const UPLOAD_VERB = /\b(upload|attach|add|select|choose|browse)\b/;
  const UPLOAD_ELSEWHERE = /linkedin|indeed|dropbox|google|drive|onedrive|icloud|paste|type|manually|glassdoor|seek|previous|existing|remove|delete|replace|view|download/;
  function docRole(text) {
    if (/cover/.test(text)) return "cover";
    if (/resume|\bcv\b/.test(text)) return "resume";
    return null;
  }
  function uploadTriggers(root = document) {
    const found = [];
    for (const el of root.querySelectorAll("button,a,[role=button],label,div,span")) {
      if (el.closest(".aiapply-root") || el.querySelector("input,select,textarea") || !isVisible(el)) continue;
      const text = norm(el.innerText || el.textContent);
      if (!text || text.length > 40 || !UPLOAD_VERB.test(text) || UPLOAD_ELSEWHERE.test(text)) continue;
      // "Upload a Resume", or a bare "Upload"/"Attach" whose field label names the document
      const role = docRole(text) || (/^(upload|attach|browse|choose file|select file|add file)( a file)?$/.test(text) ? docRole(norm(nearbyText(el))) : null);
      if (role) found.push({ el, role });
    }
    // Keep the innermost match (the visible text), clicks bubble up to the widget's handler.
    return found.filter((t) => !found.some((o) => o !== t && t.el.contains(o.el)));
  }

  // Click an upload button, catch the file input it opens (never letting the OS file picker open), give it
  // the file, then confirm the upload pop-up if it has an Upload/OK button.
  async function uploadViaTrigger(trigger, file) {
    const before = new Set(document.querySelectorAll("input[type=file]"));
    let caught = null;
    const block = (e) => {
      if (e.target instanceof HTMLInputElement && e.target.type === "file") {
        e.preventDefault();
        caught = e.target;
      }
    };
    window.addEventListener("click", block, true);
    try {
      realClick(trigger);
      let input = null;
      for (let i = 0; i < 30 && !input; i++) {
        await sleep(200);
        input = caught || [...document.querySelectorAll("input[type=file]")].find((x) => !before.has(x)) || null;
        if (!input && i === 8) {
          // A source chooser ("From my computer" / "Dropbox" / ...): pick the computer option.
          const opt = [...document.querySelectorAll("button,a,[role=button],[role=menuitem],li,span")].find(
            (e) => isVisible(e) && !e.closest(".aiapply-root") && /^(upload )?(from )?(my )?(computer|device)$|^(choose|select) (a )?file$|^browse( files)?$/.test(norm(e.textContent))
          );
          if (opt) realClick(opt);
        }
      }
      if (!input) return false;
      setFile(input, file);
      await sleep(800);
      await confirmUploadDialog(input, file);
      return true;
    } finally {
      window.removeEventListener("click", block, true);
    }
  }

  async function confirmUploadDialog(input, file) {
    if (!input.isConnected) return;
    const dlg = input.closest('[role=dialog],[aria-modal=true],[class*="dialog" i],[class*="modal" i],[class*="popup" i]');
    if (!dlg || !isVisible(dlg)) return;
    const others = [...dlg.querySelectorAll("input:not([type=hidden]):not([type=file]),select,textarea")].filter(isVisible);
    if (others.length > 3) return; // a whole form, not an upload pop-up
    for (const t of others) {
      if (t.tagName === "INPUT" && t.type === "text" && !t.value) typeInto(t, file.name.replace(/\.[^.]+$/, "").replace(/_/g, " "));
    }
    await sleep(200);
    const btn = [...dlg.querySelectorAll("button,[role=button],input[type=submit],input[type=button]")].find(
      (b) => isVisible(b) && /^(upload|attach|ok|done|save|confirm|continue)$/.test(norm(b.textContent || b.value))
    );
    if (btn) {
      realClick(btn);
      await sleep(1500);
    }
  }

  // The page may have re-rendered since the field was found (React/Vue forms often replace inputs after
  // other fields change). Find the live element again: same aiapply id, else same kind + label.
  function refresh(f) {
    const els = f.els || [f.el];
    if (els.every((e) => e.isConnected)) return f;
    const fresh = collect();
    return (
      fresh.find((g) => g.id === f.id && g.kind === f.kind) ||
      fresh.find((g) => g.kind === f.kind && norm(g.label) === norm(f.label)) ||
      fresh.find((g) => norm(g.label) === norm(f.label)) ||
      null
    );
  }

  // Open collapsed sections so their fields can be found. Clicks only "Expand all" links and collapsed
  // section toggles: never menus, dropdowns, nav, or buttons that add/remove/submit/navigate.
  const UNSAFE_TOGGLE = /\b(add|new|remove|delete|clear|next|continue|back|previous|submit|apply|save|cancel|sign|log ?(in|out)|menu|options|language|filter|sort|share|cookie|close)\b/;
  function expandSections(root = document) {
    let clicked = 0;
    const click = (el) => { try { el.click(); clicked++; } catch {} };
    for (const d of root.querySelectorAll("details:not([open])")) {
      if (d.closest(".aiapply-root,nav,header,footer") || !d.querySelector("input,select,textarea") && !d.querySelector("summary")) continue;
      d.open = true;
      clicked++;
    }
    const clickable = 'a,button,[role=button],[tabindex="0"]';
    const expandAll = [...root.querySelectorAll(clickable)].filter((el) => isVisible(el) && /^\W*expand all\b/.test(norm(el.textContent)) && el.textContent.length < 60);
    expandAll.forEach(click);
    if (!expandAll.length) {
      for (const el of root.querySelectorAll('button[aria-expanded="false"],[role=button][aria-expanded="false"],a[aria-expanded="false"]')) {
        if (!isVisible(el)) continue;
        if (el.closest(".aiapply-root,nav,header,footer,[role=navigation],[role=menu],[role=menubar],[role=listbox],[role=dialog]")) continue;
        if (el.hasAttribute("aria-haspopup") || /combobox|menu|tab|option/.test(el.getAttribute("role") || "")) continue;
        if (/dropdown|menu|navbar|select/i.test(el.className?.baseVal ?? el.className ?? "")) continue;
        const text = norm(el.textContent || el.getAttribute("aria-label") || el.title);
        if (!text || text.length > 80 || UNSAFE_TOGGLE.test(text)) continue;
        click(el);
      }
    }
    return clicked;
  }

  // Resolve once the page has stopped changing for quietMs (or after maxMs), e.g. after an upload that the
  // site processes and answers by re-rendering the form.
  function waitForQuiet(quietMs = 1200, maxMs = 12000) {
    return new Promise((resolve) => {
      let timer;
      const done = () => { mo.disconnect(); clearTimeout(timer); clearTimeout(cap); resolve(); };
      const mo = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, quietMs); });
      mo.observe(document.body || document.documentElement, { childList: true, subtree: true, characterData: true });
      timer = setTimeout(done, quietMs);
      const cap = setTimeout(done, maxMs);
    });
  }

  function highlight(el, ok = true) {
    let target = el;
    if (el.type === "radio") target = el.closest("fieldset,[role=radiogroup]") || el.closest("label") || el;
    else if (el.type === "checkbox") target = el.closest("label") || el;
    else if (!isVisible(el)) target = el.nextElementSibling && isVisible(el.nextElementSibling) ? el.nextElementSibling : el.parentElement || el;
    target.classList.add(ok ? "aiapply-filled" : "aiapply-review");
  }

  globalThis.AIApplyFields = {
    collect, hasValue, classify, standardValue, applyStandard, applyValue, setFile, fileRole, readComboboxOptions,
    highlight, isVisible, norm, clip, sleep, waitForQuiet, expandSections, uploadTriggers, uploadViaTrigger, bestMatch, refresh,
  };
})();
