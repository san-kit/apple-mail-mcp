// Release consistency: one version everywhere, packaging files point at the npm package.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p) => JSON.parse(readFileSync(new URL(`../../${p}`, import.meta.url), "utf8"));
const pkg = read("package.json");
const plugin = read(".claude-plugin/plugin.json");
const market = read(".claude-plugin/marketplace.json");
const mcpb = read("mcpb/manifest.json");

test("Claude Code plugin version matches package.json", () => assert.equal(plugin.version, pkg.version));
test("Claude Code plugin runs this exact npm version", () =>
  assert.deepEqual(plugin.mcpServers["apple-mail"].args, ["-y", `${pkg.name}@${pkg.version}`]));
test("marketplace lists the plugin from this folder", () => {
  assert.equal(market.plugins.length, 1);
  assert.equal(market.plugins[0].name, plugin.name);
  assert.equal(market.plugins[0].source, "./");
});
test("plugin env only uses APPLE_MAIL_* settings fed by its userConfig", () => {
  for (const [k, v] of Object.entries(plugin.mcpServers["apple-mail"].env)) {
    assert.match(k, /^APPLE_MAIL_[A-Z_]+$/);
    const key = v.match(/^\$\{user_config\.(\w+)\}$/)?.[1];
    assert.ok(key && plugin.userConfig[key], `${k} → ${v}`);
  }
});
test("desktop extension: every env var comes from a declared user_config field", () => {
  for (const [k, v] of Object.entries(mcpb.server.mcp_config.env)) {
    assert.match(k, /^APPLE_MAIL_[A-Z_]+$/);
    const key = v.match(/^\$\{user_config\.(\w+)\}$/)?.[1];
    assert.ok(key && mcpb.user_config[key], `${k} → ${v}`);
  }
});
test("desktop extension: safe defaults (no send/delete, confirmations on)", () => {
  assert.equal(mcpb.user_config.permissions.default, "organize,draft");
  assert.equal(mcpb.user_config.confirm.default, "send,delete");
  assert.equal(mcpb.user_config.read_only.default, false);
});
test("desktop extension: macOS only, node entry point is the built server", () => {
  assert.deepEqual(mcpb.compatibility.platforms, ["darwin"]);
  assert.equal(mcpb.server.type, "node");
  assert.equal(mcpb.server.entry_point, "dist/index.js");
});
test("package ships only the built server and README", () => {
  assert.deepEqual(pkg.files, ["dist", "!dist/**/*.map", "README.md"]);
  assert.equal(pkg.bin["apple-mail-mcp"], "dist/index.js");
  assert.deepEqual(pkg.os, ["darwin"]);
});
