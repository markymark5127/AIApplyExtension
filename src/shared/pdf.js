// Renders a structured resume and a cover letter to PDF with jsPDF (https://github.com/parallax/jsPDF).
// Loaded as a classic script in content scripts and extension pages; exposes globalThis.AIApplyPDF.
(function () {
  const PAGE = { w: 612, h: 792, margin: 54 }; // US Letter, points

  function getJsPDF() {
    const ns = globalThis.jspdf;
    if (!ns || !ns.jsPDF) throw new Error("jsPDF failed to load");
    return ns.jsPDF;
  }

  // jsPDF's built-in fonts only cover WinAnsi; normalize common unicode punctuation.
  function clean(s) {
    return String(s ?? "")
      .replace(/[‘’‛]/g, "'")
      .replace(/[“”‟]/g, '"')
      .replace(/[–—−]/g, "-")
      .replace(/[•●▪‣]/g, "-")
      .replace(/…/g, "...")
      .replace(/ /g, " ")
      .replace(/[^\x09\x0A\x0D\x20-\x7E¡-ÿ]/g, "");
  }

  function makeWriter(doc) {
    const maxW = PAGE.w - PAGE.margin * 2;
    let y = PAGE.margin;

    const ensure = (h) => {
      if (y + h > PAGE.h - PAGE.margin) {
        doc.addPage();
        y = PAGE.margin;
      }
    };

    return {
      get y() { return y; },
      set y(v) { y = v; },
      maxW,
      gap(h) { y += h; },
      text(str, { size = 10.5, style = "normal", indent = 0, lineGap = 1.25, align = "left", color = [20, 20, 20] } = {}) {
        str = clean(str);
        if (!str.trim()) return;
        doc.setFont("helvetica", style);
        doc.setFontSize(size);
        doc.setTextColor(...color);
        const lines = doc.splitTextToSize(str, maxW - indent);
        const lh = size * lineGap;
        for (const line of lines) {
          ensure(lh);
          const x = align === "center" ? PAGE.w / 2 : align === "right" ? PAGE.w - PAGE.margin : PAGE.margin + indent;
          doc.text(line, x, y + size * 0.8, { align });
          y += lh;
        }
      },
      // Left text + right-aligned text on the same line (e.g. job title ... dates)
      row(left, right, { size = 10.5, style = "bold", rightStyle = "normal" } = {}) {
        left = clean(left); right = clean(right);
        doc.setFontSize(size);
        doc.setFont("helvetica", rightStyle);
        const rw = right ? doc.getTextWidth(right) + 10 : 0;
        doc.setFont("helvetica", style);
        const lines = doc.splitTextToSize(left, maxW - rw);
        const lh = size * 1.25;
        ensure(lh * lines.length);
        doc.setTextColor(20, 20, 20);
        lines.forEach((line, i) => doc.text(line, PAGE.margin, y + size * 0.8 + i * lh));
        if (right) {
          doc.setFont("helvetica", rightStyle);
          doc.text(right, PAGE.w - PAGE.margin, y + size * 0.8, { align: "right" });
        }
        y += lh * lines.length;
      },
      bullet(str, { size = 10.5 } = {}) {
        str = clean(str);
        if (!str.trim()) return;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(size);
        doc.setTextColor(20, 20, 20);
        const indent = 12;
        const lines = doc.splitTextToSize(str, maxW - indent);
        const lh = size * 1.25;
        lines.forEach((line, i) => {
          ensure(lh);
          if (i === 0) doc.text("-", PAGE.margin + 2, y + size * 0.8);
          doc.text(line, PAGE.margin + indent, y + size * 0.8);
          y += lh;
        });
      },
      heading(str) {
        ensure(30);
        y += 8;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11.5);
        doc.setTextColor(30, 60, 110);
        doc.text(clean(str).toUpperCase(), PAGE.margin, y + 9);
        y += 13;
        doc.setDrawColor(30, 60, 110);
        doc.setLineWidth(0.7);
        doc.line(PAGE.margin, y, PAGE.w - PAGE.margin, y);
        y += 6;
      },
    };
  }

  function contactLine(r) {
    const loc = r.location || {};
    const place = [loc.city, loc.state].filter(Boolean).join(", ");
    const links = r.links || {};
    return [r.email, r.phone, place, links.linkedin, links.github, links.portfolio]
      .filter(Boolean)
      .join("  |  ");
  }

  function dateRange(a, b) {
    return [a, b].filter(Boolean).join(" - ");
  }

  function resumeToPdf(r) {
    const jsPDF = getJsPDF();
    const doc = new jsPDF({ unit: "pt", format: "letter" });
    const w = makeWriter(doc);

    w.text(r.name || "Resume", { size: 20, style: "bold", align: "center" });
    if (r.headline) w.text(r.headline, { size: 11, align: "center", color: [70, 70, 70] });
    w.gap(2);
    w.text(contactLine(r), { size: 9.5, align: "center", color: [70, 70, 70] });

    if (r.summary) {
      w.heading("Summary");
      w.text(r.summary);
    }

    if (Array.isArray(r.skills) && r.skills.length) {
      w.heading("Skills");
      // skills may be strings or {category, items}
      if (typeof r.skills[0] === "object") {
        for (const g of r.skills) {
          w.text(`${g.category ? g.category + ": " : ""}${(g.items || []).join(", ")}`);
        }
      } else {
        w.text(r.skills.join(", "));
      }
    }

    if (Array.isArray(r.experience) && r.experience.length) {
      w.heading("Experience");
      r.experience.forEach((job, i) => {
        if (i) w.gap(5);
        w.row([job.title, job.company].filter(Boolean).join(" - "), dateRange(job.start, job.end));
        if (job.location) w.text(job.location, { size: 9.5, style: "italic", color: [90, 90, 90] });
        (job.bullets || []).forEach((b) => w.bullet(b));
      });
    }

    if (Array.isArray(r.projects) && r.projects.length) {
      w.heading("Projects");
      r.projects.forEach((p, i) => {
        if (i) w.gap(4);
        w.row(p.name || "", p.link || "", { rightStyle: "normal" });
        if (p.description) w.text(p.description);
        (p.bullets || []).forEach((b) => w.bullet(b));
      });
    }

    if (Array.isArray(r.education) && r.education.length) {
      w.heading("Education");
      r.education.forEach((e) => {
        const degree = [e.degree, e.field].filter(Boolean).join(", ");
        w.row([e.school, degree].filter(Boolean).join(" - "), dateRange(e.start, e.end));
        if (e.details) w.text(e.details, { size: 9.5 });
      });
    }

    if (Array.isArray(r.certifications) && r.certifications.length) {
      w.heading("Certifications");
      r.certifications.forEach((c) => w.bullet(typeof c === "string" ? c : [c.name, c.issuer, c.date].filter(Boolean).join(" - ")));
    }

    return doc.output("blob");
  }

  function coverLetterToPdf(text, profile = {}) {
    const jsPDF = getJsPDF();
    const doc = new jsPDF({ unit: "pt", format: "letter" });
    const w = makeWriter(doc);
    if (profile.name) w.text(profile.name, { size: 16, style: "bold" });
    const contact = contactLine(profile);
    if (contact) w.text(contact, { size: 9.5, color: [70, 70, 70] });
    w.gap(10);
    w.text(new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }));
    w.gap(10);
    for (const para of clean(text).split(/\n\s*\n/)) {
      w.text(para.replace(/\n/g, " "), { size: 11, lineGap: 1.35 });
      w.gap(8);
    }
    return doc.output("blob");
  }

  function safeFileName(s) {
    return clean(s).replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "_") || "document";
  }

  globalThis.AIApplyPDF = { resumeToPdf, coverLetterToPdf, safeFileName };
})();
