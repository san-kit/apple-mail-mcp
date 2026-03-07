#!/usr/bin/env node
// Talk to the built server over MCP stdio, like an MCP client would.
//   node scripts/call.mjs --list                    list tools and prompts
//   node scripts/call.mjs <tool> '<json args>'      call one tool
//   node scripts/call.mjs --batch calls.json        run [[tool, args], ...] in one session
// Options (before the command):
//   --legacy         use the 2025 protocol instead of 2026-07-28
//   --yes / --no     answer confirmation popups automatically (default: ask on the terminal)
//   --no-popups      act like a client that can't show popups
// Server settings come from the environment (APPLE_MAIL_*), e.g.
//   APPLE_MAIL_READ_ONLY=true node scripts/call.mjs --list
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const argv = process.argv.slice(2);
const flag = (f) => {
  const i = argv.indexOf(f);
  if (i >= 0) argv.splice(i, 1);
  return i >= 0;
};
const legacy = flag("--legacy");
const yes = flag("--yes");
const no = flag("--no");
const noPopups = flag("--no-popups");

const server = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [server],
  env: process.env,
  stderr: "inherit",
});
const client = new Client(
  { name: "apple-mail-mcp-cli", version: "2.0.0" },
  {
    capabilities: noPopups ? {} : { elicitation: { form: {} } },
    versionNegotiation: legacy
      ? { mode: "legacy" }
      : { mode: { pin: "2026-07-28" } },
  },
);
if (!noPopups)
  client.setRequestHandler("elicitation/create", async (req) => {
    console.error(`\n[popup] ${req.params.message}`);
    let ok = yes;
    if (!yes && !no) {
      const rl = createInterface({
        input: process.stdin,
        output: process.stderr,
      });
      ok = /^y/i.test(await rl.question("Confirm? [y/N] "));
      rl.close();
    }
    console.error(ok ? "[popup] accepted" : "[popup] declined");
    return ok
      ? { action: "accept", content: { confirm: true } }
      : { action: "decline" };
  });

await client.connect(transport);
const [cmd, arg] = argv;
try {
  if (!cmd || cmd === "--list") {
    const { tools } = await client.listTools();
    for (const t of tools) console.log(`${t.name.padEnd(26)} ${t.title ?? ""}`);
    const { prompts } = await client.listPrompts();
    console.log(
      `\n${tools.length} tools; prompts: ${prompts.map((p) => p.name).join(", ")}; protocol era: ${client.getProtocolEra()}`,
    );
  } else {
    const calls =
      cmd === "--batch"
        ? JSON.parse(readFileSync(arg, "utf8"))
        : [[cmd, arg ? JSON.parse(arg) : {}]];
    for (const [name, args] of calls) {
      const t0 = Date.now();
      const res = await client.callTool(
        { name, arguments: args },
        { timeout: 900_000 },
      );
      console.log(
        `--- ${name} (${Date.now() - t0} ms)${res.isError ? " ERROR" : ""}`,
      );
      for (const c of res.content ?? [])
        console.log(c.type === "text" ? c.text : c);
    }
  }
} finally {
  await client.close();
}
