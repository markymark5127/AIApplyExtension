// Local test server: serves fixtures and a fake OpenAI-compatible /v1/chat/completions endpoint.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
export const calls = [];

function reply(content) {
  return { choices: [{ message: { role: "assistant", content } }] };
}

export function fakeAI(prompt) {
  if (prompt.includes("Extract this resume")) {
    return JSON.stringify({
      name: "Jane Q. Developer", firstName: "Jane", lastName: "Developer", email: "jane@example.com", phone: "(555) 123-4567",
      headline: "Full-Stack Engineer", location: { city: "York", state: "PA", zip: "17401", country: "United States" },
      links: { linkedin: "https://linkedin.com/in/janedev", github: "https://github.com/janedev" },
      summary: "Engineer with 8 years of React.", skills: ["React", "TypeScript", "C#", "Azure"],
      experience: [{ title: "Senior Developer", company: "Widgets Inc", start: "2020", end: "Present", bullets: ["Built React dashboards"] }],
      education: [{ school: "York College of Pennsylvania", degree: "B.S.", field: "Computer Science", start: "Aug 2014", end: "May 2018" }],
    });
  }
  if (prompt.includes("Answer each application question")) {
    const m = prompt.match(/Questions \(JSON\):\n([\s\S]*?)\n\nRespond as:/);
    const qs = JSON.parse(m[1]);
    const answers = {};
    for (const q of qs) {
      const l = q.label.toLowerCase();
      if (q.options) {
        if (/sponsor/.test(l)) answers[q.id] = q.options.find((o) => /^no/i.test(o));
        else if (/authorized/.test(l)) answers[q.id] = q.options.find((o) => /^yes/i.test(o));
        else if (/gender/.test(l)) answers[q.id] = q.options.find((o) => /decline/i.test(o)) || q.options[0];
        else if (/hear about/.test(l)) answers[q.id] = q.options.find((o) => /linkedin/i.test(o)) || q.options[0];
        else if (/veteran/.test(l)) answers[q.id] = q.options.find((o) => /not a protected/i.test(o)) || q.options[0];
        else if (/start/.test(l)) answers[q.id] = q.options.find((o) => /2 weeks/i.test(o)) || q.options[0];
        else if (/education/.test(l)) answers[q.id] = q.options.find((o) => /bachelor/i.test(o)) || q.options[0];
        else if (/time zone/.test(l)) answers[q.id] = q.options.find((o) => /eastern/i.test(o)) || q.options[0];
        else answers[q.id] = q.type === "checkbox-group" ? [q.options[0]] : q.options[0];
      } else if (q.type === "checkbox") answers[q.id] = true;
      else if (q.type === "number") answers[q.id] = 8;
      else answers[q.id] = `Mock answer for: ${q.label.slice(0, 40)}`;
    }
    return JSON.stringify({ answers });
  }
  if (prompt.includes("Rewrite the candidate's resume")) {
    return "```json\n" + JSON.stringify({
      name: "Jane Q. Developer", email: "jane@example.com", phone: "(555) 123-4567", headline: "Senior Frontend Engineer (React/TypeScript)",
      location: { city: "York", state: "PA" }, links: { linkedin: "https://linkedin.com/in/janedev" },
      summary: "Frontend-focused engineer with 8 years of React and TypeScript building operational dashboards.",
      skills: ["React", "TypeScript", "REST APIs", "Azure", "C#"],
      experience: [{ title: "Senior Developer", company: "Widgets Inc", start: "2020", end: "Present", bullets: ["Built real-time React dashboards used by 200+ operators", "Designed REST APIs in .NET"] }],
      education: [{ school: "York College of Pennsylvania", degree: "B.S.", field: "Computer Science", end: "2018" }],
    }) + "\n```";
  }
  if (prompt.includes("Write a cover letter")) {
    return "Dear Hiring Manager,\n\nI build React dashboards for a living, and Acme Robotics' fleet tooling is exactly the kind of work I want to do next.\n\nAt Widgets Inc I built real-time dashboards used by 200+ operators.\n\nSincerely,\nJane Q. Developer";
  }
  return '{"ok": true}';
}

export function start(port = 0) {
  const server = http.createServer((req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "*");
    if (req.method === "OPTIONS") return res.end();
    if (req.url.startsWith("/v1/chat/completions")) {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const data = JSON.parse(body);
        const prompt = data.messages.map((m) => m.content).join("\n");
        calls.push(prompt.slice(0, 80));
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(reply(fakeAI(prompt))));
      });
      return;
    }
    const file = path.join(dir, "fixtures", path.basename(req.url.split("?")[0]) || "application.html");
    if (fs.existsSync(file)) {
      res.setHeader("content-type", file.endsWith(".html") ? "text/html" : "application/octet-stream");
      return res.end(fs.readFileSync(file));
    }
    res.statusCode = 404;
    res.end("not found");
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
