#!/usr/bin/env node
// AI Apply ↔ Claude Code bridge.
// Runs a tiny OpenAI-compatible server on localhost that answers with `claude -p`, so the extension
// uses your Claude Pro/Max subscription (via your logged-in Claude Code) instead of a paid API key.
//
//   node bridge/claude-bridge.mjs            start the bridge (prints your token)
//   node bridge/claude-bridge.mjs --token    print the token and exit
//
// Env: PORT (8787), HOST (127.0.0.1), CLAUDE_MODEL (sonnet), CLAUDE_BIN (claude),
//      MAX_CONCURRENT (2), TIMEOUT_MS (240000), AIAPPLY_BRIDGE_TOKEN (override token)
// No dependencies. Personal use only: it runs on your machine with your own Claude login.

import http from "node:http";
import { spawn, execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const DEFAULT_MODEL = process.env.CLAUDE_MODEL || "sonnet";
const CLAUDE_BIN = process.env.CLAUDE_BIN || "claude";
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT || 2);
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 240000);

// ---------- token (stops random websites from using your Claude quota via localhost) ----------
const configDir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "aiapply-bridge");
const tokenFile = path.join(configDir, "token");
function loadToken() {
  if (process.env.AIAPPLY_BRIDGE_TOKEN) return process.env.AIAPPLY_BRIDGE_TOKEN;
  try {
    const t = fs.readFileSync(tokenFile, "utf8").trim();
    if (t) return t;
  } catch {}
  const t = "aiapply-" + crypto.randomBytes(18).toString("base64url");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(tokenFile, t + "\n", { mode: 0o600 });
  return t;
}
const TOKEN = loadToken();

if (process.argv.includes("--token")) {
  console.log(TOKEN);
  process.exit(0);
}

// Empty working dir so no project CLAUDE.md / settings leak into prompts.
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "aiapply-bridge-"));

// ---------- claude -p runner with a small queue ----------
let running = 0;
const queue = [];
function withSlot(fn) {
  return new Promise((resolve, reject) => {
    const run = async () => {
      running++;
      try {
        resolve(await fn());
      } catch (e) {
        reject(e);
      } finally {
        running--;
        queue.shift()?.();
      }
    };
    running < MAX_CONCURRENT ? run() : queue.push(run);
  });
}

function runClaude({ system, prompt, model }) {
  return withSlot(
    () =>
      new Promise((resolve, reject) => {
        const args = [
          "-p",
          "--output-format", "json",
          "--model", model || DEFAULT_MODEL,
          "--tools", "",
          "--strict-mcp-config",
          "--no-session-persistence",
          "--disable-slash-commands",
        ];
        if (system) args.push("--system-prompt", system);
        const child = spawn(CLAUDE_BIN, args, { cwd: workDir, env: process.env, stdio: ["pipe", "pipe", "pipe"] });
        let out = "", err = "";
        const timer = setTimeout(() => {
          child.kill("SIGTERM");
          reject(new Error(`claude timed out after ${TIMEOUT_MS / 1000}s`));
        }, TIMEOUT_MS);
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (err += d));
        child.on("error", (e) => {
          clearTimeout(timer);
          reject(new Error(e.code === "ENOENT" ? `Could not find "${CLAUDE_BIN}". Install Claude Code and run "claude" once to log in.` : e.message));
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          let data;
          try {
            data = JSON.parse(out.trim().split("\n").filter(Boolean).pop() || "{}");
          } catch {
            return reject(new Error(`claude exited ${code}: ${(err || out).slice(0, 500)}`));
          }
          if (data.is_error || code !== 0) {
            const msg = data.result || data.error || err || `claude exited with code ${code}`;
            return reject(new Error(/log ?in|auth|credential/i.test(msg) ? `${msg} — run "claude" in a terminal and log in with your Claude account.` : msg));
          }
          resolve({ text: data.result ?? "", usage: data.usage || {}, cost: data.total_cost_usd });
        });
        child.stdin.end(prompt);
      })
  );
}

// OpenAI chat messages -> one system prompt + one prompt for claude -p
function flatten(messages = []) {
  const text = (c) => (Array.isArray(c) ? c.map((p) => p.text || "").join("\n") : String(c ?? ""));
  const system = messages.filter((m) => m.role === "system").map((m) => text(m.content)).join("\n\n");
  const convo = messages.filter((m) => m.role !== "system");
  const prompt =
    convo.length === 1
      ? text(convo[0].content)
      : convo.map((m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${text(m.content)}`).join("\n\n");
  return { system, prompt };
}

// ---------- usage log ----------
// Tokens per request plus a running total since the bridge started, so you can see what each feature costs.
// Claude Code caches prompts, so most input shows up as cache writes/reads rather than plain input tokens.
const totals = { requests: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, cost: 0 };
function recordUsage(usage = {}, cost) {
  const u = {
    input: usage.input_tokens || 0,
    cacheWrite: usage.cache_creation_input_tokens || 0,
    cacheRead: usage.cache_read_input_tokens || 0,
    output: usage.output_tokens || 0,
    cost: Number(cost) || 0,
  };
  totals.requests++;
  for (const k of ["input", "cacheWrite", "cacheRead", "output", "cost"]) totals[k] += u[k];
  return u;
}
const fmtUsage = (u) =>
  `in ${u.input + u.cacheWrite + u.cacheRead} (cache write ${u.cacheWrite}, read ${u.cacheRead}), out ${u.output}` +
  (u.cost ? `, ~$${u.cost.toFixed(4)} API-equivalent` : "");

// ---------- HTTP ----------
function isExtensionOrigin(origin) {
  return /^(chrome|moz)-extension:\/\//.test(origin || "");
}

function send(res, status, body, origin) {
  const headers = { "content-type": "application/json" };
  if (isExtensionOrigin(origin)) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-headers"] = "authorization, content-type";
    headers["access-control-allow-methods"] = "GET, POST, OPTIONS";
  }
  res.writeHead(status, headers);
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  // Block calls from ordinary websites. Extensions, curl and local scripts are allowed.
  if (origin && !isExtensionOrigin(origin)) return send(res, 403, { error: { message: "Origin not allowed" } });
  if (req.method === "OPTIONS") return send(res, 204, "", origin);

  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
    return send(res, 200, { ok: true, service: "aiapply-claude-bridge", model: DEFAULT_MODEL, running, queued: queue.length, usage: totals }, origin);
  }

  const auth = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(auth), b = Buffer.from(TOKEN);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return send(res, 401, { error: { message: "Bad bridge token. Paste the token printed by the bridge into AI Apply settings." } }, origin);
  }

  if (req.method === "GET" && url.pathname === "/v1/models") {
    return send(res, 200, { object: "list", data: ["sonnet", "opus", "haiku"].map((id) => ({ id, object: "model", owned_by: "anthropic" })) }, origin);
  }

  if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 5e6) req.destroy();
    });
    req.on("end", async () => {
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return send(res, 400, { error: { message: "Invalid JSON" } }, origin);
      }
      const { system, prompt } = flatten(body.messages);
      const started = Date.now();
      try {
        const model = body.model || DEFAULT_MODEL;
        const { text, usage, cost } = await runClaude({ system, prompt, model });
        const u = recordUsage(usage, cost);
        console.log(
          `[bridge] ${new Date().toLocaleTimeString()} ${model} ok in ${((Date.now() - started) / 1000).toFixed(1)}s — ${fmtUsage(u)}` +
            ` | session: ${totals.requests} req, ${totals.input + totals.cacheWrite + totals.cacheRead} in, ${totals.output} out` +
            (totals.cost ? `, ~$${totals.cost.toFixed(3)}` : "")
        );
        send(res, 200, {
          id: "chatcmpl-" + crypto.randomUUID(),
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
          usage: { prompt_tokens: u.input + u.cacheWrite + u.cacheRead, completion_tokens: u.output },
        }, origin);
      } catch (e) {
        console.error(`[bridge] error: ${e.message}`);
        send(res, 502, { error: { message: e.message } }, origin);
      }
    });
    return;
  }

  send(res, 404, { error: { message: "Not found" } }, origin);
});

server.listen(PORT, HOST, () => {
  execFile(CLAUDE_BIN, ["--version"], (err, stdout) => {
    console.log(`AI Apply Claude bridge listening on http://${HOST}:${PORT}/v1`);
    console.log(err ? `⚠ Could not run "${CLAUDE_BIN}" — install Claude Code and log in first.` : `Using Claude Code ${stdout.trim()} (model: ${DEFAULT_MODEL})`);
    console.log(`Bridge token (paste into AI Apply → AI provider): ${TOKEN}`);
  });
});

const cleanup = () => {
  try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  process.exit(0);
};
process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);
