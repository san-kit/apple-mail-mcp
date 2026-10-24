// Unit tests for the pure parts (no Mail needed): node --test test/
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ConfigError,
  loadConfig,
  parseMailboxRule,
  recipientAllowed,
  normalizeRecipientPattern,
  addressAllowed,
} from "../../dist/config.js";
import { markdownToRich, parseInline } from "../../dist/markdown.js";
import {
  checkAttachment,
  checkOutputDir,
  safeFileName,
  sensitiveReason,
  writeNewFile,
} from "../../dist/paths.js";
import { jxaPolicy, Policy } from "../../dist/policy.js";
import { parseAddress, normalizeDate } from "../../dist/tools/util.js";

const cfg = (env = {}, argv = []) => loadConfig(env, argv);

test("default permissions: read, organize, draft — no send/delete/settings", () => {
  const c = cfg();
  assert.equal(c.mode, "default");
  assert.deepEqual(c.allow, {
    organize: true,
    compose: true,
    send: false,
    delete: false,
    settings: false,
    script: false,
  });
  assert.deepEqual([...c.confirm].sort(), ["delete", "send"]);
});

test("permissions list, read-only and flags", () => {
  const all = cfg({ APPLE_MAIL_PERMISSIONS: "all" }).allow;
  assert.ok(
    all.send &&
      all.delete &&
      all.settings &&
      all.organize &&
      all.compose &&
      !all.script,
  );
  const sendOnly = cfg({ APPLE_MAIL_PERMISSIONS: "send" }).allow;
  assert.ok(
    sendOnly.send && sendOnly.compose && !sendOnly.organize,
    "send implies draft",
  );
  assert.equal(cfg({ APPLE_MAIL_PERMISSIONS: "none" }).mode, "read-only");
  assert.equal(
    cfg({ APPLE_MAIL_PERMISSIONS: " " }).mode,
    "default",
    "empty value = default",
  );
  const ro = cfg({
    APPLE_MAIL_READ_ONLY: "true",
    APPLE_MAIL_PERMISSIONS: "all",
  });
  assert.equal(ro.mode, "read-only");
  assert.ok(!Object.values(ro.allow).some(Boolean), "read-only wins");
  assert.equal(ro.warnings.length, 1);
  assert.equal(cfg({}, ["--read-only"]).mode, "read-only");
  assert.ok(
    cfg({ APPLE_MAIL_PERMISSIONS: "draft" }, ["--permissions=draft,send"]).allow
      .send,
    "flags win over env",
  );
});

test("fails closed on typos and bad values", () => {
  assert.throws(
    () => cfg({ APPLE_MAIL_ACOUNTS: "x" }),
    /Unknown setting APPLE_MAIL_ACOUNTS/,
  );
  assert.throws(() => cfg({ APPLE_MAIL_READ_ONLY: "maybe" }), ConfigError);
  assert.throws(() => cfg({ APPLE_MAIL_PERMISSIONS: "admin" }), ConfigError);
  assert.throws(
    () => cfg({ APPLE_MAIL_ALLOW_SEND: "true" }),
    /Unknown setting/,
  );
  assert.throws(() => cfg({}, ["--allow-send"]), /Unknown flag/);
  assert.throws(() => cfg({}, ["--acounts=x"]), ConfigError);
  assert.throws(() => cfg({}, ["oops"]), ConfigError);
  assert.throws(() => cfg({ APPLE_MAIL_CONFIRM: "send,none" }), ConfigError);
  assert.throws(() => cfg({ APPLE_MAIL_MAX_BULK: "0" }), ConfigError);
  assert.throws(
    () =>
      cfg({
        APPLE_MAIL_PERMISSIONS: "scripts",
        APPLE_MAIL_ADDRESSES: "a@x.com",
      }),
    ConfigError,
  );
  assert.throws(
    () => cfg({ APPLE_MAIL_ADDRESSES: "!a@x.com" }),
    /at least one/,
  );
  assert.throws(() => cfg({ APPLE_MAIL_ADDRESSES: "*" }), ConfigError);
  assert.doesNotThrow(() => cfg({ PATH: "/bin", APPLE_MAILBOX: "unrelated" }));
});

test("address rules: exact, catch-all wildcard, exclusions", () => {
  const exact = cfg({ APPLE_MAIL_ADDRESSES: "me@example.com" }).addresses;
  assert.ok(addressAllowed("Me@Example.com", exact));
  assert.ok(
    !addressAllowed("random123@example.com", exact),
    "catch-all mail is excluded with an exact address",
  );
  assert.ok(!addressAllowed("colleague@example.com", exact));
  const domain = cfg({
    APPLE_MAIL_ADDRESSES: "*@example.com, !sales@example.com",
  }).addresses;
  assert.ok(
    addressAllowed("random123@example.com", domain),
    "catch-all mail is included with a wildcard",
  );
  assert.ok(addressAllowed("me@example.com", domain));
  assert.ok(!addressAllowed("sales@example.com", domain), "exclusion wins");
  assert.ok(!addressAllowed("someone@gmail.com", domain));
  assert.ok(!addressAllowed("x@example.com.evil.io", domain));
  assert.deepEqual(cfg({ APPLE_MAIL_ADDRESSES: "example.com" }).addresses, [
    { pattern: "*@example.com", exclude: false },
  ]);
  const p = jxaPolicy(
    cfg({
      APPLE_MAIL_ADDRESSES: "me@example.com, *@example.org, !x@example.org",
    }),
  );
  assert.deepEqual(p.needles.sort(), ["@example.org", "me@example.com"]);
  assert.equal(p.local, false, "On My Mac hidden under an address limit");
  assert.equal(p.addresses.length, 3);
});

test("lists and mailbox rules", () => {
  const c = cfg({
    APPLE_MAIL_ACCOUNTS: "Work, me@x.com ,On My Mac",
    APPLE_MAIL_MAILBOXES: "Work:Clients/Acme,INBOX,Work:Projects/*",
  });
  assert.deepEqual(c.accounts, ["Work", "me@x.com", "On My Mac"]);
  assert.deepEqual(c.mailboxes, [
    { account: "Work", pattern: "Clients/Acme", glob: false },
    { account: "*", pattern: "INBOX", glob: false },
    { account: "Work", pattern: "Projects/*", glob: true },
  ]);
  assert.deepEqual(parseMailboxRule("me@x.com:/Inbox/"), {
    account: "me@x.com",
    pattern: "Inbox",
    glob: false,
  });
  assert.throws(() => parseMailboxRule("Work:"), ConfigError);
});

test("jxa policy: local access and lower-casing", () => {
  const base = { addresses: null, needles: [] };
  assert.deepEqual(jxaPolicy(cfg()), {
    accounts: null,
    local: true,
    mailboxes: null,
    ...base,
  });
  assert.deepEqual(jxaPolicy(cfg({ APPLE_MAIL_ACCOUNTS: "Work" })), {
    accounts: ["work"],
    local: false,
    mailboxes: null,
    ...base,
  });
  assert.deepEqual(jxaPolicy(cfg({ APPLE_MAIL_ACCOUNTS: "On My Mac" })), {
    accounts: [],
    local: true,
    mailboxes: null,
    ...base,
  });
  assert.equal(
    jxaPolicy(cfg({ APPLE_MAIL_MAILBOXES: "Work:INBOX" })).local,
    false,
  );
  assert.equal(
    jxaPolicy(cfg({ APPLE_MAIL_MAILBOXES: "Projects" })).local,
    true,
  );
  assert.equal(
    jxaPolicy(cfg({ APPLE_MAIL_MAILBOXES: "local:Projects" })).mailboxes[0]
      .account,
    "on my mac",
  );
});

test("recipient allow-list", () => {
  const p = ["bob@x.com", "*@acme.com", "@corp.io", "*.example.org"].map(
    normalizeRecipientPattern,
  );
  assert.deepEqual(p, [
    "bob@x.com",
    "*@acme.com",
    "*@corp.io",
    "*@*.example.org",
  ]);
  for (const ok of [
    "bob@x.com",
    "BOB@X.COM",
    "jane@acme.com",
    "a@corp.io",
    "z@mail.example.org",
  ])
    assert.ok(recipientAllowed(ok, p), ok);
  for (const bad of [
    "eve@x.com",
    "jane@acme.com.evil.io",
    "jane@sub.acme.com",
    "x@example.org",
    "bob@x.com.evil",
  ])
    assert.ok(!recipientAllowed(bad, p), bad);
  assert.ok(recipientAllowed("anyone@anywhere.com", null));
  const pol = new Policy(cfg({ APPLE_MAIL_ALLOWED_RECIPIENTS: "*@acme.com" }));
  assert.throws(
    () => pol.checkRecipients(["a@acme.com", "b@evil.com"]),
    /b@evil.com/,
  );
  assert.doesNotThrow(() => pol.checkRecipients(["a@acme.com"]));
});

test("policy requires capabilities", () => {
  const pol = new Policy(cfg());
  assert.throws(
    () => pol.require("send"),
    /add "send" to APPLE_MAIL_PERMISSIONS/,
  );
  assert.doesNotThrow(() => pol.require("organize"));
  const ro = new Policy(cfg({ APPLE_MAIL_READ_ONLY: "true" }));
  assert.throws(() => ro.require("organize"), /APPLE_MAIL_READ_ONLY=true/);
  const scoped = new Policy(cfg({ APPLE_MAIL_ADDRESSES: "me@example.com" }));
  assert.ok(scoped.scoped);
  assert.match(
    scoped.instructionsBlock(),
    /Only mail sent to or from these addresses/,
  );
});

test("address parsing rejects header injection", () => {
  assert.deepEqual(parseAddress("Jane Doe <jane@x.com>"), {
    name: "Jane Doe",
    address: "jane@x.com",
  });
  assert.deepEqual(parseAddress('"Doe, Jane" <jane@x.com>'), {
    name: "Doe, Jane",
    address: "jane@x.com",
  });
  assert.deepEqual(parseAddress("mailto:a@b.co"), { address: "a@b.co" });
  for (const bad of [
    "not-an-email",
    "a@b",
    "a@b.com\nBcc: evil@x.com",
    "a@b.com, c@d.com",
    "<>",
  ])
    assert.throws(() => parseAddress(bad), bad);
});

test("dates: bare dates are local midnight", () => {
  const iso = normalizeDate("since", "2026-12-01");
  assert.equal(new Date(iso).getHours(), 0);
  assert.equal(new Date(iso).getDate(), 1);
  assert.throws(() => normalizeDate("since", "yesterday-ish"));
});

test("markdown: styles map to UTF-16 offsets", () => {
  const r = markdownToRich(
    "# Title\nHi 👋🏽 **bold** and *it* `code`\n- item one\n> quoted\n[site](https://a.io)",
  );
  assert.equal(
    r.text,
    "Title\nHi 👋🏽 bold and it code\n• item one\nquoted\nsite (https://a.io)",
  );
  const at = (run) => r.text.slice(run.start - 1, run.end);
  const byText = Object.fromEntries(r.runs.map((x) => [at(x), x]));
  assert.equal(byText.Title.font, "Helvetica-Bold");
  assert.equal(byText.Title.size, 22);
  assert.equal(byText.bold.font, "Helvetica-Bold");
  assert.equal(byText.it.font, "Helvetica-Oblique");
  assert.equal(byText.code.font, "Menlo-Regular");
  assert.ok(byText.quoted.color);
});

test("markdown: leaves ordinary text alone", () => {
  assert.equal(
    markdownToRich("snake_case_name and 2 * 3 * 4").text,
    "snake_case_name and 2 * 3 * 4",
  );
  assert.equal(markdownToRich("snake_case_name").runs.length, 0);
  assert.equal(markdownToRich("a \\*literal\\* star").text, "a *literal* star");
  assert.equal(
    parseInline("**unclosed")
      .map((s) => s.text)
      .join(""),
    "**unclosed",
  );
  const fence = markdownToRich("```\nx = *y*\n```");
  assert.equal(fence.text, "x = *y*\n");
  assert.equal(fence.runs[0].font, "Menlo-Regular");
});

test("paths: sensitive files are refused even when allowed", () => {
  const home = homedir();
  assert.match(sensitiveReason(join(home, ".ssh", "id_rsa")), /hidden/);
  assert.match(
    sensitiveReason(join(home, "Library", "Keychains", "x")),
    /Library/,
  );
  assert.equal(
    sensitiveReason(
      join(home, "Library", "Mobile Documents", "com~apple~CloudDocs", "a.pdf"),
    ),
    null,
  );
  assert.match(sensitiveReason(join(home, "Documents", "server.pem")), /key/);
  assert.match(
    sensitiveReason(join(home, "Documents", ".env.local")),
    /hidden|secrets/,
  );
  assert.match(sensitiveReason("/etc/passwd"), /outside/);
  assert.equal(sensitiveReason(join(home, "Downloads", "report.pdf")), null);
});

test("paths: attachments must come from allowed folders; symlinks can't escape", () => {
  const base = mkdtempSync(join(tmpdir(), "amm-test-"));
  try {
    const allowed = join(base, "allowed");
    const other = join(base, "other");
    mkdirSync(allowed);
    mkdirSync(other);
    writeFileSync(join(allowed, "ok.txt"), "x");
    writeFileSync(join(other, "secret.txt"), "x");
    symlinkSync(join(other, "secret.txt"), join(allowed, "link.txt"));
    const c = cfg({
      APPLE_MAIL_ATTACHMENT_DIRS: allowed,
      APPLE_MAIL_OUTPUT_DIRS: allowed,
    });
    assert.ok(checkAttachment(c, join(allowed, "ok.txt")).endsWith("ok.txt"));
    assert.throws(
      () => checkAttachment(c, join(other, "secret.txt")),
      /only be attached/,
    );
    assert.throws(
      () => checkAttachment(c, join(allowed, "link.txt")),
      /only be attached/,
    );
    assert.throws(
      () => checkAttachment(c, join(allowed, "missing.txt")),
      /not found/,
    );
    assert.ok(checkOutputDir(c, join(allowed, "sub")).endsWith("sub"));
    assert.throws(() => checkOutputDir(c, other), /only be saved/);
    symlinkSync(other, join(allowed, "escape"));
    assert.throws(
      () => checkOutputDir(c, join(allowed, "escape")),
      /only be saved/,
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("paths: safe names and no clobbering", () => {
  assert.equal(safeFileName("../../etc/passwd", "f"), "etc_passwd");
  assert.equal(safeFileName("..hidden", "f"), "hidden");
  assert.equal(safeFileName("a:b\u0000c.txt", "f"), "a_b_c.txt");
  assert.equal(safeFileName("", "fallback"), "fallback");
  const dir = mkdtempSync(join(tmpdir(), "amm-w-"));
  try {
    const a = writeNewFile(dir, "x.txt", "1");
    const b = writeNewFile(dir, "x.txt", "2");
    assert.notEqual(a, b);
    assert.match(b, /x \(2\)\.txt$/);
    symlinkSync("/etc/hosts", join(dir, "link.txt"));
    assert.throws(
      () => writeNewFile(dir, "link.txt", "evil", true),
      /not a regular file/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("version comes from package.json", async () => {
  const { SERVER_VERSION } = await import("../../dist/server.js");
  const pkg = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  );
  assert.equal(SERVER_VERSION, pkg.version);
});
