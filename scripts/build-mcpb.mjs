#!/usr/bin/env node
// Build the Claude Desktop extension (.mcpb): dist + production dependencies + manifest.
// Usage: npm run build && node scripts/build-mcpb.mjs   → build/apple-mail-mcp-<version>.mcpb
// Claude Desktop runs it with its built-in Node.js, so users need nothing installed.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import {
  createRequestStateCodec,
  InMemoryTransport,
} from "@modelcontextprotocol/server";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const stage = join(root, "build", "mcpb");
const out = join(root, "build", `apple-mail-mcp-${pkg.version}.mcpb`);
if (!existsSync(join(root, "dist", "index.js")))
  throw new Error("Run `npm run build` first.");

// 1. The tool list shown in Claude's extension settings, read from the server itself
//    (every tool, as with all permissions on; Mail is never contacted for listing).
const { loadConfig } = await import(join(root, "dist/config.js"));
const { Policy } = await import(join(root, "dist/policy.js"));
const { Audit } = await import(join(root, "dist/audit.js"));
const { buildServer } = await import(join(root, "dist/server.js"));
const cfg = loadConfig(
  { APPLE_MAIL_PERMISSIONS: "all,scripts", APPLE_MAIL_AUDIT_LOG: "off" },
  [],
);
const server = buildServer(
  new Policy(cfg),
  new Audit(null),
  createRequestStateCodec({ key: Buffer.alloc(32, 1), ttlSeconds: 60 }),
);
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(b);
const client = new Client({ name: "build", version: "1" });
await client.connect(a);
const tools = (await client.listTools()).tools.map((t) => ({
  name: t.name,
  description: t.description.split(/(?<=\.)\s/)[0],
}));
const prompts = (await client.listPrompts()).prompts.map((p) => ({
  name: p.name,
  description: p.description,
  text: p.description,
}));
await client.close();

// 2. Stage: manifest + dist (no source maps) + package.json + README + LICENSE, then production deps.
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
const manifest = JSON.parse(
  readFileSync(join(root, "mcpb", "manifest.json"), "utf8"),
);
manifest.version = pkg.version;
manifest.tools = tools;
writeFileSync(
  join(stage, "manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
cpSync(join(root, "dist"), join(stage, "dist"), {
  recursive: true,
  filter: (p) => !p.endsWith(".map"),
});
for (const f of ["package.json", "package-lock.json", "README.md", "LICENSE"])
  if (existsSync(join(root, f))) cpSync(join(root, f), join(stage, f));
execFileSync(
  "npm",
  ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
  { cwd: stage, stdio: "inherit" },
);

// 3. Validate and pack with the official CLI.
execFileSync(
  "npx",
  ["-y", "@anthropic-ai/mcpb", "validate", join(stage, "manifest.json")],
  { stdio: "inherit" },
);
execFileSync("npx", ["-y", "@anthropic-ai/mcpb", "pack", stage, out], {
  stdio: "inherit",
});
console.log(
  `\nBuilt ${out} (${readdirSync(join(stage, "node_modules")).length} top-level dependencies, ${tools.length} tools)`,
);
