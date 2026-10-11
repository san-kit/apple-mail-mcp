// Unit tests for dist/policy.js: the JXA policy object, capability checks, describe() and instructions.
// Run: node --test test/unit/policy.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { addressPatternSource, loadConfig } from "../../dist/config.js";
import { jxaPolicy, Policy, PolicyError } from "../../dist/policy.js";

const cfg = (env = {}) =>
  loadConfig({ APPLE_MAIL_AUDIT_LOG: "off", ...env }, []);
const pol = (env = {}) => new Policy(cfg(env));
const CAPS = [
  "read",
  "organize",
  "compose",
  "send",
  "delete",
  "settings",
  "script",
];

// ---------------------------------------------------------------- jxaPolicy: accounts and local folders

for (const [name, env, expected] of [
  [
    "no limits: everything incl. On My Mac",
    {},
    { accounts: null, local: true },
  ],
  [
    "accounts are lower-cased",
    { APPLE_MAIL_ACCOUNTS: "Work, Personal" },
    { accounts: ["work", "personal"], local: false },
  ],
  [
    "email address as account entry is lower-cased",
    { APPLE_MAIL_ACCOUNTS: "Me@Example.COM" },
    { accounts: ["me@example.com"], local: false },
  ],
  [
    "'On My Mac' is removed from accounts and shows local folders",
    { APPLE_MAIL_ACCOUNTS: "Work, On My Mac" },
    { accounts: ["work"], local: true },
  ],
  [
    "'local' alias (any case) shows local folders",
    { APPLE_MAIL_ACCOUNTS: "Work, LOCAL" },
    { accounts: ["work"], local: true },
  ],
  [
    "only 'on my mac': no accounts at all ([] not null), local visible",
    { APPLE_MAIL_ACCOUNTS: "on my mac" },
    { accounts: [], local: true },
  ],
  [
    "address limit hides local folders",
    { APPLE_MAIL_ADDRESSES: "me@example.com" },
    { accounts: null, local: false },
  ],
  [
    "address limit + accounts listing On My Mac shows local folders",
    {
      APPLE_MAIL_ADDRESSES: "me@example.com",
      APPLE_MAIL_ACCOUNTS: "Personal, On My Mac",
    },
    { accounts: ["personal"], local: true },
  ],
  [
    "address limit + accounts without On My Mac keeps local hidden",
    { APPLE_MAIL_ADDRESSES: "me@example.com", APPLE_MAIL_ACCOUNTS: "Personal" },
    { accounts: ["personal"], local: false },
  ],
  [
    "mailbox rule with an account hides local folders",
    { APPLE_MAIL_MAILBOXES: "Work:INBOX" },
    { accounts: null, local: false },
  ],
  [
    "mailbox rule without account applies to local folders too",
    { APPLE_MAIL_MAILBOXES: "Projects" },
    { accounts: null, local: true },
  ],
  [
    "mailbox rule 'On My Mac:' shows local folders",
    { APPLE_MAIL_MAILBOXES: "On My Mac:Projects" },
    { accounts: null, local: true },
  ],
  [
    "mailbox rule 'local:' shows local folders",
    { APPLE_MAIL_MAILBOXES: "local:Projects" },
    { accounts: null, local: true },
  ],
  [
    "mixed mailbox rules: one account-less rule is enough",
    { APPLE_MAIL_MAILBOXES: "Work:INBOX, Archive" },
    { accounts: null, local: true },
  ],
  [
    "accounts without local win over an account-less mailbox rule",
    { APPLE_MAIL_ACCOUNTS: "Work", APPLE_MAIL_MAILBOXES: "Projects" },
    { accounts: ["work"], local: false },
  ],
  [
    "On My Mac account but only account-specific mailbox rules: local hidden",
    {
      APPLE_MAIL_ACCOUNTS: "Work, On My Mac",
      APPLE_MAIL_MAILBOXES: "Work:INBOX",
    },
    { accounts: ["work"], local: false },
  ],
  [
    "allowed recipients don't affect visibility",
    { APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.com" },
    { accounts: null, local: true },
  ],
])
  test(`jxaPolicy: ${name}`, () => {
    const p = jxaPolicy(cfg(env));
    assert.deepEqual(p.accounts, expected.accounts);
    assert.equal(p.local, expected.local);
  });

test("jxaPolicy: mailbox rules lower-case the account but keep the path's case", () => {
  assert.deepEqual(
    jxaPolicy(
      cfg({
        APPLE_MAIL_MAILBOXES:
          "Work:Clients/Acme, ON MY MAC:Projects, Local:Old, Clients/*",
      }),
    ).mailboxes,
    [
      { account: "work", pattern: "Clients/Acme", glob: false },
      { account: "on my mac", pattern: "Projects", glob: false },
      { account: "on my mac", pattern: "Old", glob: false },
      { account: "*", pattern: "Clients/*", glob: true },
    ],
  );
});

test("jxaPolicy: no mailbox limit → mailboxes null", () => {
  assert.equal(jxaPolicy(cfg()).mailboxes, null);
});

test("jxaPolicy: addresses become regex sources with exclude flags", () => {
  const p = jxaPolicy(
    cfg({ APPLE_MAIL_ADDRESSES: "*@example.com, !sales@example.com" }),
  );
  assert.deepEqual(p.addresses, [
    { re: addressPatternSource("*@example.com"), exclude: false },
    { re: addressPatternSource("sales@example.com"), exclude: true },
  ]);
  assert.ok(new RegExp(p.addresses[0].re).test("me@example.com"));
});

test("jxaPolicy: the policy object survives JSON (it is embedded in every script)", () => {
  const p = jxaPolicy(
    cfg({
      APPLE_MAIL_ACCOUNTS: "Work",
      APPLE_MAIL_ADDRESSES: "me@example.com",
      APPLE_MAIL_MAILBOXES: "INBOX",
    }),
  );
  assert.deepEqual(JSON.parse(JSON.stringify(p)), p);
});

// ---------------------------------------------------------------- jxaPolicy: needles (fast pre-filter)

for (const [addresses, needles] of [
  ["me@example.com", ["me@example.com"]],
  ["*@example.org", ["@example.org"]],
  ["Me@Example.com, *@example.org", ["me@example.com", "@example.org"]],
  ["*@example.org, @example.org, example.org", ["@example.org"]],
  ["*@example.com, !sales@example.com", ["@example.com"]],
  ["*.example.org", [".example.org"]],
  ["me@example.com, a@*", []],
  ["*@ab", []],
  ["*@a.b", ["@a.b"]],
])
  test(`jxaPolicy needles for ${JSON.stringify(addresses)} → ${JSON.stringify(needles)}`, () => {
    assert.deepEqual(
      jxaPolicy(cfg({ APPLE_MAIL_ADDRESSES: addresses })).needles,
      needles,
    );
  });

test("jxaPolicy: no address limit → no needles", () => {
  assert.deepEqual(jxaPolicy(cfg()).needles, []);
});

// ---------------------------------------------------------------- Policy.can / require / settingFor

test("can(read) is always true, even read-only", () => {
  assert.equal(pol({ APPLE_MAIL_READ_ONLY: "true" }).can("read"), true);
  assert.equal(pol({ APPLE_MAIL_PERMISSIONS: "none" }).can("read"), true);
});

for (const [perm, cap] of [
  ["organize", "organize"],
  ["draft", "compose"],
  ["send", "send"],
  ["delete", "delete"],
  ["settings", "settings"],
  ["scripts", "script"],
])
  test(`can(${cap}) follows permission "${perm}"`, () => {
    assert.equal(pol({ APPLE_MAIL_PERMISSIONS: perm }).can(cap), true);
    assert.equal(pol({ APPLE_MAIL_PERMISSIONS: "none" }).can(cap), false);
  });

for (const [cap, perm] of [
  ["organize", "organize"],
  ["compose", "draft"],
  ["send", "send"],
  ["delete", "delete"],
  ["settings", "settings"],
  ["script", "scripts"],
])
  test(`settingFor(${cap}) names the permission "${perm}"`, () => {
    assert.equal(
      pol({ APPLE_MAIL_PERMISSIONS: "none" }).settingFor(cap),
      `add "${perm}" to APPLE_MAIL_PERMISSIONS`,
    );
  });

test("settingFor in read-only mode points at APPLE_MAIL_READ_ONLY for every capability", () => {
  const p = pol({ APPLE_MAIL_READ_ONLY: "true" });
  for (const c of CAPS)
    assert.equal(p.settingFor(c), "APPLE_MAIL_READ_ONLY=true");
});

test("require: allowed capability passes", () => {
  assert.doesNotThrow(() => pol().require("organize"));
  assert.doesNotThrow(() => pol().require("compose"));
  assert.doesNotThrow(() => pol().require("read"));
});

for (const [cap, text] of [
  [
    "send",
    'Not allowed: send email is turned off for this server (add "send" to APPLE_MAIL_PERMISSIONS).',
  ],
  [
    "delete",
    'Not allowed: move messages to Trash, empty mailboxes into Trash, delete rules and signatures is turned off for this server (add "delete" to APPLE_MAIL_PERMISSIONS).',
  ],
  [
    "settings",
    "change Mail preferences, account settings, rules and signatures",
  ],
  [
    "script",
    'run raw AppleScript/JXA is turned off for this server (add "scripts" to APPLE_MAIL_PERMISSIONS)',
  ],
])
  test(`require(${cap}) refused with a PolicyError explaining what and how`, () => {
    assert.throws(
      () => pol().require(cap),
      (e) =>
        e instanceof PolicyError &&
        e.name === "PolicyError" &&
        e.message.includes(text) &&
        e.message.includes("Ask the user to enable it"),
    );
  });

test("require with a custom description uses it", () => {
  assert.throws(
    () => pol().require("send", "sending this reply"),
    (e) =>
      e.message.startsWith("Not allowed: sending this reply is turned off") &&
      !e.message.includes("send email"),
  );
});

test("require in read-only mode gives the read-only hint, not the permission hint", () => {
  assert.throws(
    () => pol({ APPLE_MAIL_READ_ONLY: "true" }).require("compose"),
    (e) =>
      e.message.includes("(APPLE_MAIL_READ_ONLY=true)") &&
      !e.message.includes("APPLE_MAIL_PERMISSIONS"),
  );
});

test("needsConfirm follows CONFIRM", () => {
  const p = pol({ APPLE_MAIL_CONFIRM: "organize" });
  assert.equal(p.needsConfirm("organize"), true);
  assert.equal(p.needsConfirm("send"), false);
  assert.equal(pol().needsConfirm("send"), true);
  assert.equal(pol().needsConfirm("delete"), true);
  assert.equal(pol().needsConfirm("settings"), false);
});

test("scoped: accounts/addresses/mailboxes yes; recipients only no", () => {
  assert.equal(pol().scoped, false);
  assert.equal(pol({ APPLE_MAIL_ACCOUNTS: "Work" }).scoped, true);
  assert.equal(pol({ APPLE_MAIL_ADDRESSES: "me@example.com" }).scoped, true);
  assert.equal(pol({ APPLE_MAIL_MAILBOXES: "INBOX" }).scoped, true);
  assert.equal(
    pol({ APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.com" }).scoped,
    false,
  );
});

// ---------------------------------------------------------------- checkRecipients

test("checkRecipients: no allow-list → anyone", () => {
  assert.doesNotThrow(() =>
    pol().checkRecipients(["anyone@example.net", "other@example.org"]),
  );
});

test("checkRecipients: all allowed passes; empty list passes", () => {
  const p = pol({
    APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.com, partner@example.org",
  });
  assert.doesNotThrow(() =>
    p.checkRecipients(["a@example.com", "Partner@Example.org"]),
  );
  assert.doesNotThrow(() => p.checkRecipients([]));
});

test("checkRecipients: one outsider → 'is outside' with the allow-list", () => {
  const p = pol({ APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.com" });
  assert.throws(
    () => p.checkRecipients(["a@example.com", "eve@example.net"]),
    (e) =>
      e instanceof PolicyError &&
      e.message ===
        "Not allowed: eve@example.net is outside the recipients this server may send to (APPLE_MAIL_ALLOWED_RECIPIENTS: *@example.com).",
  );
});

test("checkRecipients: several outsiders → 'are outside', all listed, insiders not", () => {
  const p = pol({ APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.com" });
  assert.throws(
    () =>
      p.checkRecipients([
        "eve@example.net",
        "ok@example.com",
        "mallory@sub.example.com",
      ]),
    (e) =>
      e.message.includes(
        "eve@example.net, mallory@sub.example.com are outside",
      ) && !e.message.includes("ok@example.com are"),
  );
});

// ---------------------------------------------------------------- describe()

test("describe(): default configuration", () => {
  const d = new Policy(loadConfig({}, [])).describe();
  assert.equal(d.mode, "default");
  assert.deepEqual(d.permissions, ["read", "organize", "draft"]);
  assert.deepEqual(d.allowed, [
    "read and search mail, export, save attachments",
    "mark read/unread, flag, move, copy, archive, junk, create/rename mailboxes",
    "write drafts and open compose windows",
  ]);
  assert.deepEqual(d.not_allowed, [
    'send email (add "send" to APPLE_MAIL_PERMISSIONS)',
    'move messages to Trash, empty mailboxes into Trash, delete rules and signatures (add "delete" to APPLE_MAIL_PERMISSIONS)',
    'change Mail preferences, account settings, rules and signatures (add "settings" to APPLE_MAIL_PERMISSIONS)',
    'run raw AppleScript/JXA (add "scripts" to APPLE_MAIL_PERMISSIONS)',
  ]);
  assert.equal(d.accounts, "all");
  assert.equal(d.addresses, "all");
  assert.equal(d.mailboxes, "all");
  assert.equal(d.allowed_recipients, "any");
  assert.deepEqual(d.confirmation_popups.sort(), ["delete", "send"]);
  assert.equal(d.max_bulk, 100);
  assert.equal(d.global_tools_hidden, undefined);
  assert.equal(d.disabled_tools, undefined);
  assert.equal(d.warnings, undefined);
  assert.match(d.audit_log, /Library\/Logs\/apple-mail-mcp\/audit\.log$/);
  assert.ok(Array.isArray(d.attachment_folders));
  assert.ok(Array.isArray(d.output_folders));
});

test("describe(): permissions list in fixed order with every permission name", () => {
  assert.deepEqual(
    pol({ APPLE_MAIL_PERMISSIONS: "scripts,all" }).describe().permissions,
    ["read", "organize", "draft", "send", "delete", "settings", "scripts"],
  );
  assert.deepEqual(
    pol({ APPLE_MAIL_PERMISSIONS: "scripts,all" }).describe().not_allowed,
    [],
  );
});

test("describe(): read-only lists everything else as not allowed with the read-only hint", () => {
  const d = pol({ APPLE_MAIL_READ_ONLY: "true" }).describe();
  assert.equal(d.mode, "read-only");
  assert.deepEqual(d.permissions, ["read"]);
  assert.equal(d.not_allowed.length, 6);
  assert.ok(
    d.not_allowed.every((x) => x.endsWith("(APPLE_MAIL_READ_ONLY=true)")),
  );
});

test("describe(): limits, exclusions, mailbox labels, disabled tools, audit off", () => {
  const d = pol({
    APPLE_MAIL_ACCOUNTS: "Work",
    APPLE_MAIL_ADDRESSES: "*@example.com, !sales@example.com",
    APPLE_MAIL_MAILBOXES: "Work:INBOX, Archive",
    APPLE_MAIL_ALLOWED_RECIPIENTS: "example.org",
    APPLE_MAIL_CONFIRM: "none",
    APPLE_MAIL_MAX_BULK: "25",
    APPLE_MAIL_DISABLED_TOOLS: "export_messages",
    APPLE_MAIL_ATTACHMENT_DIRS: "*",
  }).describe();
  assert.deepEqual(d.accounts, ["Work"]);
  assert.deepEqual(d.addresses, ["*@example.com", "!sales@example.com"]);
  assert.deepEqual(d.mailboxes, ["Work:INBOX", "Archive"]);
  assert.deepEqual(d.allowed_recipients, ["*@example.org"]);
  assert.deepEqual(d.confirmation_popups, []);
  assert.equal(d.max_bulk, 25);
  assert.match(
    d.global_tools_hidden,
    /rules, signatures, preferences and import/,
  );
  assert.deepEqual(d.disabled_tools, ["export_messages"]);
  assert.equal(d.audit_log, "off");
  assert.equal(d.attachment_folders, "*");
});

test("describe(): warnings are surfaced", () => {
  const d = pol({
    APPLE_MAIL_READ_ONLY: "true",
    APPLE_MAIL_PERMISSIONS: "send",
  }).describe();
  assert.equal(d.warnings.length, 1);
  assert.match(d.warnings[0], /APPLE_MAIL_PERMISSIONS ignored/);
});

test("describe(): global tools are not hidden for a recipients-only limit", () => {
  assert.equal(
    pol({ APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.com" }).describe()
      .global_tools_hidden,
    undefined,
  );
});

// ---------------------------------------------------------------- instructionsBlock()

const lines = (p) => p.instructionsBlock().split("\n");

test("instructions (default): access line, not-allowed line, confirm line, nothing else", () => {
  const l = lines(pol());
  assert.equal(l.length, 3);
  assert.equal(
    l[0],
    "Access: allowed — read and search mail, export, save attachments; mark read/unread, flag, move, copy, archive, junk, create/rename mailboxes; write drafts and open compose windows.",
  );
  assert.match(
    l[1],
    /^Not allowed — send email \(add "send" to APPLE_MAIL_PERMISSIONS\);/,
  );
  assert.match(
    l[1],
    /Don't try these; tell the user which setting enables them\.$/,
  );
  assert.match(
    l[2],
    /^The user confirms (send\/delete|delete\/send) actions in a popup; if they decline, accept it and don't retry\.$/,
  );
});

test("instructions: everything allowed and no popups → a single line", () => {
  const l = lines(
    pol({
      APPLE_MAIL_PERMISSIONS: "all,scripts",
      APPLE_MAIL_CONFIRM: "none",
    }),
  );
  assert.equal(l.length, 1);
  assert.match(l[0], /^Access: allowed — /);
  assert.match(l[0], /run raw AppleScript\/JXA\.$/);
});

test("instructions: never contain empty lines", () => {
  for (const env of [
    {},
    { APPLE_MAIL_CONFIRM: "none" },
    { APPLE_MAIL_ACCOUNTS: "Work" },
    { APPLE_MAIL_PERMISSIONS: "all,scripts", APPLE_MAIL_CONFIRM: "none" },
  ])
    assert.ok(
      !pol(env).instructionsBlock().includes("\n\n"),
      JSON.stringify(env),
    );
});

test("instructions: account limit line", () => {
  assert.ok(
    lines(pol({ APPLE_MAIL_ACCOUNTS: "Work, On My Mac" })).includes(
      "Only these accounts are visible: Work, On My Mac.",
    ),
  );
});

test("instructions: address limit line includes exclusions", () => {
  assert.ok(
    lines(
      pol({ APPLE_MAIL_ADDRESSES: "me@example.com, !old@example.com" }),
    ).includes(
      "Only mail sent to or from these addresses is visible, and mail can only be sent from them: me@example.com, !old@example.com.",
    ),
  );
});

test("instructions: mailbox limit line uses account: prefixes only when given", () => {
  assert.ok(
    lines(pol({ APPLE_MAIL_MAILBOXES: "Work:Clients/Acme, inbox" })).includes(
      "Only these mailboxes are visible: Work:Clients/Acme, inbox.",
    ),
  );
});

test("instructions: recipient limit line", () => {
  assert.ok(
    lines(
      pol({ APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.com, boss@example.org" }),
    ).includes("Mail may only be sent to: *@example.com, boss@example.org."),
  );
});

test("instructions: no confirm line when CONFIRM=none", () => {
  assert.ok(
    !pol({ APPLE_MAIL_CONFIRM: "none" }).instructionsBlock().includes("popup"),
  );
});

test("instructions: confirm line lists every confirmed kind", () => {
  const l = lines(pol({ APPLE_MAIL_CONFIRM: "all" })).find((x) =>
    x.startsWith("The user confirms"),
  );
  for (const k of ["send", "delete", "organize", "settings"])
    assert.ok(l.includes(k), k);
});

test("instructions: read-only mode tells the model which setting blocks it", () => {
  const text = pol({ APPLE_MAIL_READ_ONLY: "true" }).instructionsBlock();
  assert.match(
    text,
    /^Access: allowed — read and search mail, export, save attachments\.$/m,
  );
  assert.match(text, /send email \(APPLE_MAIL_READ_ONLY=true\)/);
});
