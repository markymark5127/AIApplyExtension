#!/usr/bin/env node
// Stand-in for the `claude` CLI in tests: mimics `claude -p --output-format json`.
import { fakeAI } from "./mock-server.mjs";
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("0.0.0 (fake claude)"); process.exit(0); }
const sys = args.includes("--system-prompt") ? args[args.indexOf("--system-prompt") + 1] : "";
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  const ok = args.includes("-p") && args.includes("json") && args[args.indexOf("--tools") + 1] === "";
  const result = ok ? fakeAI(sys + "\n" + input) : "bad args: " + args.join(" ");
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: !ok, result, usage: { input_tokens: 10, output_tokens: 5 } }));
});
