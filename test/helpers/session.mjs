// A real MCP client session against the built server (dist/index.js) over stdio.
// Used by the live suites (integration.mjs, accounts.mjs).
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

export const SERVER = fileURLToPath(
  new URL("../../dist/index.js", import.meta.url),
);

/**
 * Start the server with `env` (only these APPLE_MAIL_* settings plus PATH/HOME/TMPDIR)
 * and connect. `popups`: advertise elicitation; answer with s.answer ("accept"/"decline").
 */
export async function session(
  env = {},
  { legacy = false, popups = true, base = {} } = {},
) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR ?? "",
      ...base,
      ...env,
    },
    stderr: "pipe",
  });
  const client = new Client(
    { name: "live-test", version: "1" },
    {
      capabilities: popups ? { elicitation: { form: {} } } : {},
      versionNegotiation: legacy
        ? { mode: "legacy" }
        : { mode: { pin: "2026-07-28" } },
    },
  );
  const s = { answer: "decline", popups: [] };
  if (popups)
    client.setRequestHandler("elicitation/create", async (req) => {
      s.popups.push(req.params.message);
      return s.answer === "accept"
        ? { action: "accept", content: { confirm: true } }
        : { action: "decline" };
    });
  await client.connect(transport);
  s.client = client;
  s.tools = async () => (await client.listTools()).tools.map((t) => t.name);
  s.call = async (name, args = {}) => {
    const r = await client.callTool(
      { name, arguments: args },
      { timeout: 900_000 },
    );
    const text = r.content?.map((c) => c.text ?? "").join("\n") ?? "";
    let data = text;
    try {
      data = JSON.parse(text.replace(/^[^{[]*\n\n(?=[{[])/s, ""));
    } catch {}
    return { error: !!r.isError, text, data };
  };
  s.ok = async (name, args) => {
    const r = await s.call(name, args);
    if (r.error) throw new Error(`${name}: ${r.text}`);
    return r.data;
  };
  s.close = () => client.close();
  return s;
}

export const ref = (m) => ({
  account: m.account,
  mailbox: m.mailbox,
  id: m.id,
});

/** Run named steps, print PASS/FAIL lines, keep going after failures. */
export function stepper() {
  const results = [];
  let failures = 0;
  const step = async (name, fn) => {
    try {
      await fn();
      results.push(`PASS ${name}`);
    } catch (e) {
      failures++;
      results.push(`FAIL ${name}: ${String(e.message).split("\n")[0]}`);
    }
    console.log(results.at(-1));
  };
  return { step, results, failures: () => failures };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
