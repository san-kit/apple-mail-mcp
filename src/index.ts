#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { createRequestStateCodec } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Audit } from "./audit.js";
import { ConfigError, loadConfig } from "./config.js";
import { configureRunner } from "./osa.js";
import { jxaPolicy, Policy } from "./policy.js";
import { buildServer, SERVER_VERSION } from "./server.js";
import { type ConfirmState, setMaxChars } from "./tools/util.js";

const HELP = `apple-mail-mcp ${SERVER_VERSION} — MCP server for Apple Mail (macOS)

Run by an MCP client (Claude, Cursor, OpenCode, VS Code…) over stdio; not meant
to be used directly in a terminal.

Settings come from APPLE_MAIL_* environment variables, or the same names as
flags (flags win):
  APPLE_MAIL_READ_ONLY=true            --read-only
  APPLE_MAIL_PERMISSIONS=organize,draft --permissions=organize,draft
  APPLE_MAIL_ACCOUNTS=Work             --accounts=Work
  APPLE_MAIL_ADDRESSES=me@example.com  --addresses=me@example.com
  APPLE_MAIL_MAILBOXES, APPLE_MAIL_ALLOWED_RECIPIENTS, APPLE_MAIL_CONFIRM,
  APPLE_MAIL_ATTACHMENT_DIRS, APPLE_MAIL_OUTPUT_DIRS, APPLE_MAIL_MAX_BULK,
  APPLE_MAIL_AUDIT_LOG, APPLE_MAIL_DISABLED_TOOLS, APPLE_MAIL_TIMEOUT_MS,
  APPLE_MAIL_MAX_RESPONSE_CHARS

Other flags: --help, --version. Full documentation: see the README.`;

function main() {
  if (process.argv.includes("--version")) {
    console.log(SERVER_VERSION);
    return;
  }
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(HELP);
    return;
  }
  if (process.platform !== "darwin") {
    console.error(
      "apple-mail-mcp only runs on macOS (it controls Apple Mail).",
    );
    process.exit(1);
  }
  let cfg;
  try {
    cfg = loadConfig();
  } catch (e) {
    // Fail closed: a bad security setting must never fall back to wider access.
    console.error(
      `apple-mail-mcp: configuration error: ${(e as Error).message}`,
    );
    process.exit(2);
  }
  for (const w of cfg.warnings) console.error(`apple-mail-mcp: warning: ${w}`);
  const policy = new Policy(cfg);
  const audit = Audit.from(cfg);
  configureRunner({ timeoutMs: cfg.timeoutMs, policy: jxaPolicy(cfg) });
  setMaxChars(cfg.maxResponseChars);

  // One key per process: every round of a confirmation flow is served by this process.
  const stateCodec = createRequestStateCodec<ConfirmState>({
    key: randomBytes(32),
    ttlSeconds: 900,
    bind: (ctx) => ctx.mcpReq.method,
  });
  try {
    buildServer(policy, audit, stateCodec); // validates tool-dependent settings up front
  } catch (e) {
    console.error(`apple-mail-mcp: configuration error: ${(e as Error).message}`);
    process.exit(2);
  }
  const handle = serveStdio(() => buildServer(policy, audit, stateCodec), {
    onerror: (e) => console.error(`apple-mail-mcp: ${e.message}`),
  });
  // A stray rejection (e.g. a client that went away mid-call) must not take the server down.
  process.on("unhandledRejection", (e) =>
    console.error(`apple-mail-mcp: unexpected error: ${(e as Error)?.message ?? e}`),
  );
  const stop = () => void handle.close().finally(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

try {
  main();
} catch (e) {
  console.error(e instanceof ConfigError ? e.message : e);
  process.exit(1);
}
