// Unit tests for dist/config.js: APPLE_MAIL_* settings and --flags (fail-closed parsing).
// Run: node --test test/unit/config.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  addressAllowed,
  addressPatternSource,
  ConfigError,
  DEFAULT_PERMISSIONS,
  expandHome,
  isScoped,
  loadConfig,
  normalizeRecipientPattern,
  parseArgs,
  parseBool,
  parseList,
  parseMailboxRule,
  recipientAllowed,
} from "../../dist/config.js";

const cfg = (env = {}, argv = []) => loadConfig(env, argv);
const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
const HOME = homedir();
const PROJECT_ROOT = real(fileURLToPath(new URL("../..", import.meta.url)));
const ALL_KEYS = [
  "READ_ONLY",
  "PERMISSIONS",
  "ACCOUNTS",
  "ADDRESSES",
  "MAILBOXES",
  "ALLOWED_RECIPIENTS",
  "CONFIRM",
  "ATTACHMENT_DIRS",
  "OUTPUT_DIRS",
  "MAX_BULK",
  "AUDIT_LOG",
  "DISABLED_TOOLS",
  "TIMEOUT_MS",
  "MAX_RESPONSE_CHARS",
];
const capsOn = (c) =>
  Object.entries(c.allow)
    .filter(([, v]) => v)
    .map(([k]) => k)
    .sort();

/** Run fn with process.cwd() temporarily changed. */
function inDir(dir, fn) {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return fn();
  } finally {
    process.chdir(before);
  }
}

// ---------------------------------------------------------------- parseBool

for (const v of ["1", "true", "TRUE", "yes", "On", "  true  "])
  test(`parseBool: "${v}" is true`, () => {
    assert.equal(parseBool("APPLE_MAIL_X", v), true);
  });

for (const v of ["0", "false", "No", "OFF", "", "   "])
  test(`parseBool: "${v}" is false`, () => {
    assert.equal(parseBool("APPLE_MAIL_X", v), false);
  });

for (const v of ["maybe", "2", "y", "enabled"])
  test(`parseBool: "${v}" is rejected with the key and value in the message`, () => {
    assert.throws(
      () => parseBool("APPLE_MAIL_READ_ONLY", v),
      (e) =>
        e instanceof ConfigError &&
        e.message.includes("APPLE_MAIL_READ_ONLY") &&
        e.message.includes(`"${v}"`),
    );
  });

// ---------------------------------------------------------------- parseList

for (const [input, expected] of [
  ["a,b,c", ["a", "b", "c"]],
  ["  a ,  b ,c  ", ["a", "b", "c"]],
  ["a\nb\nc", ["a", "b", "c"]],
  ["a\r\nb", ["a", "b"]],
  ["a,\nb", ["a", "b"]],
  ["a,,b,", ["a", "b"]],
  ["", []],
  [" , ,\n", []],
  ["Smith\\, Jane,Doe", ["Smith, Jane", "Doe"]],
  ["a\\,b\\,c", ["a,b,c"]],
  ["Work Account, On My Mac", ["Work Account", "On My Mac"]],
])
  test(`parseList(${JSON.stringify(input)}) → ${JSON.stringify(expected)}`, () => {
    assert.deepEqual(parseList(input), expected);
  });

// ---------------------------------------------------------------- expandHome

test('expandHome: "~" is the home folder', () => {
  assert.equal(expandHome("~"), HOME);
});
test('expandHome: "~/x/y" is inside the home folder', () => {
  assert.equal(
    expandHome("~/Documents/Invoices"),
    join(HOME, "Documents", "Invoices"),
  );
});
test("expandHome: absolute paths are normalised", () => {
  assert.equal(expandHome("/a/b/../c/"), "/a/c");
});
test('expandHome: "~" in the middle of a path is not expanded', () => {
  assert.equal(expandHome("/data/~/x"), "/data/~/x");
});

// ---------------------------------------------------------------- defaults

test("defaults: empty env gives mode default with organize+draft only", () => {
  const c = cfg();
  assert.equal(c.mode, "default");
  assert.equal(c.readOnly, false);
  assert.deepEqual(capsOn(c), ["compose", "organize"]);
  assert.equal(DEFAULT_PERMISSIONS, "organize,draft");
});

test("defaults: no scope limits, no recipient limit, nothing disabled, no warnings", () => {
  const c = cfg();
  assert.equal(c.accounts, null);
  assert.equal(c.addresses, null);
  assert.equal(c.mailboxes, null);
  assert.equal(c.allowedRecipients, null);
  assert.equal(c.disabledTools.size, 0);
  assert.deepEqual(c.warnings, []);
  assert.equal(isScoped(c), false);
});

test("defaults: numeric limits", () => {
  const c = cfg();
  assert.equal(c.maxBulk, 100);
  assert.equal(c.timeoutMs, 180_000);
  assert.equal(c.maxResponseChars, 60_000);
});

test("defaults: audit log in ~/Library/Logs/apple-mail-mcp", () => {
  assert.equal(
    cfg().auditLog,
    join(HOME, "Library", "Logs", "apple-mail-mcp", "audit.log"),
  );
});

test("defaults: send and delete need confirmation", () => {
  assert.deepEqual([...cfg().confirm].sort(), ["delete", "send"]);
});

// ---------------------------------------------------------------- READ_ONLY

test("READ_ONLY=true: nothing besides reading, mode read-only", () => {
  const c = cfg({ APPLE_MAIL_READ_ONLY: "true" });
  assert.equal(c.readOnly, true);
  assert.equal(c.mode, "read-only");
  assert.deepEqual(capsOn(c), []);
  assert.deepEqual(c.warnings, [], "no warning when PERMISSIONS isn't set");
});

test("READ_ONLY=false keeps the default permissions", () => {
  const c = cfg({ APPLE_MAIL_READ_ONLY: "false" });
  assert.equal(c.readOnly, false);
  assert.equal(c.mode, "default");
  assert.deepEqual(capsOn(c), ["compose", "organize"]);
});

test("READ_ONLY=yes (any true spelling) works", () => {
  assert.equal(cfg({ APPLE_MAIL_READ_ONLY: "YES" }).readOnly, true);
});

test("READ_ONLY with an invalid value fails closed", () => {
  assert.throws(
    () => cfg({ APPLE_MAIL_READ_ONLY: "sometimes" }),
    /APPLE_MAIL_READ_ONLY must be true or false/,
  );
});

test("READ_ONLY=true wins over PERMISSIONS=all,scripts and warns once", () => {
  const c = cfg({
    APPLE_MAIL_READ_ONLY: "1",
    APPLE_MAIL_PERMISSIONS: "all,scripts",
  });
  assert.deepEqual(capsOn(c), []);
  assert.equal(c.mode, "read-only");
  assert.equal(c.warnings.length, 1);
  assert.match(c.warnings[0], /APPLE_MAIL_PERMISSIONS ignored/);
  assert.match(c.warnings[0], /APPLE_MAIL_READ_ONLY=true/);
});

test("READ_ONLY=true with PERMISSIONS=none gives no warning (nothing was ignored)", () => {
  assert.deepEqual(
    cfg({ APPLE_MAIL_READ_ONLY: "true", APPLE_MAIL_PERMISSIONS: "none" })
      .warnings,
    [],
  );
});

test("READ_ONLY=true disables scripts before the scope check (no conflict error)", () => {
  const c = cfg({
    APPLE_MAIL_READ_ONLY: "true",
    APPLE_MAIL_PERMISSIONS: "scripts",
    APPLE_MAIL_ACCOUNTS: "Work",
  });
  assert.equal(c.allow.script, false);
  assert.deepEqual(c.accounts, ["Work"]);
});

// ---------------------------------------------------------------- PERMISSIONS

const ALL5 = ["compose", "delete", "organize", "send", "settings"];
for (const [value, caps] of [
  ["read", []],
  ["none", []],
  ["organize", ["organize"]],
  ["draft", ["compose"]],
  ["drafts", ["compose"]],
  ["compose", ["compose"]],
  ["send", ["compose", "send"]],
  ["delete", ["delete"]],
  ["settings", ["settings"]],
  ["scripts", ["script"]],
  ["all", ALL5],
  ["all,scripts", [...ALL5, "script"].sort()],
  ["organize,draft,send", ["compose", "organize", "send"]],
  ["delete,settings", ["delete", "settings"]],
  ["read,organize", ["organize"]],
  ["ORGANIZE, Draft", ["compose", "organize"]],
  ["  send  ", ["compose", "send"]],
  ["organize\ndelete", ["delete", "organize"]],
  ["organize,,delete,", ["delete", "organize"]],
  ["organize,organize", ["organize"]],
])
  test(`PERMISSIONS=${JSON.stringify(value)} → ${caps.join("+") || "(read only)"}`, () => {
    assert.deepEqual(capsOn(cfg({ APPLE_MAIL_PERMISSIONS: value })), caps);
  });

test('PERMISSIONS: "all" never includes scripts', () => {
  assert.equal(cfg({ APPLE_MAIL_PERMISSIONS: "all" }).allow.script, false);
});

test("Config.allow has exactly the six capabilities", () => {
  assert.deepEqual(Object.keys(cfg().allow).sort(), [
    "compose",
    "delete",
    "organize",
    "script",
    "send",
    "settings",
  ]);
});

for (const bad of [
  "admin",
  "script",
  "write",
  "sending",
  "*",
  "organise",
  "draft;send",
  "true",
  "ADMIN",
])
  test(`PERMISSIONS: unknown permission "${bad}" fails closed and names it`, () => {
    assert.throws(
      () => cfg({ APPLE_MAIL_PERMISSIONS: bad }),
      (e) =>
        e instanceof ConfigError &&
        e.message.includes(`unknown permission "${bad.toLowerCase()}"`) &&
        e.message.includes(
          "(use organize, draft, send, delete, settings, scripts, all or none)",
        ),
    );
  });

test("PERMISSIONS: one bad entry rejects the whole list", () => {
  assert.throws(
    () => cfg({ APPLE_MAIL_PERMISSIONS: "organize,draft,bogus" }),
    /unknown permission "bogus"/,
  );
});

for (const [env, mode] of [
  [{}, "default"],
  [{ APPLE_MAIL_PERMISSIONS: "organize,draft" }, "custom"],
  [{ APPLE_MAIL_PERMISSIONS: "send" }, "custom"],
  [{ APPLE_MAIL_PERMISSIONS: "scripts" }, "custom"],
  [{ APPLE_MAIL_PERMISSIONS: "none" }, "read-only"],
  [{ APPLE_MAIL_PERMISSIONS: "read" }, "read-only"],
  [{ APPLE_MAIL_PERMISSIONS: "read,none" }, "read-only"],
  [{ APPLE_MAIL_READ_ONLY: "true" }, "read-only"],
  [{ APPLE_MAIL_READ_ONLY: "false", APPLE_MAIL_PERMISSIONS: "all" }, "custom"],
])
  test(`mode for ${JSON.stringify(env)} is ${mode}`, () => {
    assert.equal(cfg(env).mode, mode);
  });

// ---------------------------------------------------------------- empty values mean "not set"

for (const [key, blank] of [
  ["READ_ONLY", ""],
  ["PERMISSIONS", ""],
  ["PERMISSIONS", "   "],
  ["ACCOUNTS", ""],
  ["ADDRESSES", " "],
  ["MAILBOXES", ""],
  ["ALLOWED_RECIPIENTS", "\n"],
  ["CONFIRM", ""],
  ["CONFIRM", "  \t "],
  ["ATTACHMENT_DIRS", ""],
  ["OUTPUT_DIRS", "  "],
  ["MAX_BULK", ""],
  ["AUDIT_LOG", ""],
  ["DISABLED_TOOLS", " "],
  ["TIMEOUT_MS", ""],
  ["MAX_RESPONSE_CHARS", " "],
])
  test(`empty APPLE_MAIL_${key}=${JSON.stringify(blank)} is treated as not set (defaults apply)`, () => {
    const c = cfg({ [`APPLE_MAIL_${key}`]: blank });
    const d = cfg();
    assert.equal(c.mode, d.mode);
    assert.equal(c.readOnly, false);
    assert.deepEqual(c.allow, d.allow);
    assert.equal(c.accounts, null);
    assert.equal(c.addresses, null);
    assert.equal(c.mailboxes, null);
    assert.equal(c.allowedRecipients, null);
    assert.deepEqual([...c.confirm].sort(), ["delete", "send"]);
    assert.deepEqual(c.attachmentDirs, d.attachmentDirs);
    assert.deepEqual(c.outputDirs, d.outputDirs);
    assert.equal(c.maxBulk, 100);
    assert.equal(c.timeoutMs, 180_000);
    assert.equal(c.maxResponseChars, 60_000);
    assert.equal(c.auditLog, d.auditLog);
    assert.notEqual(
      c.auditLog,
      null,
      "a blank AUDIT_LOG must not switch the log off",
    );
    assert.equal(c.disabledTools.size, 0);
  });

test("empty --confirm= flag is not set: confirmations keep their default", () => {
  assert.deepEqual([...cfg({}, ["--confirm="]).confirm].sort(), [
    "delete",
    "send",
  ]);
});

test("empty --permissions= flag is not set: default permissions apply", () => {
  const c = cfg({}, ["--permissions="]);
  assert.equal(c.mode, "default");
  assert.deepEqual(capsOn(c), ["compose", "organize"]);
});

test("empty --audit-log= flag keeps the default audit log", () => {
  assert.equal(cfg({}, ["--audit-log="]).auditLog, cfg().auditLog);
});

// ---------------------------------------------------------------- ACCOUNTS

test("ACCOUNTS: names, emails and On My Mac are kept as written (trimmed)", () => {
  const c = cfg({ APPLE_MAIL_ACCOUNTS: " Work ,me@example.com,\nOn My Mac" });
  assert.deepEqual(c.accounts, ["Work", "me@example.com", "On My Mac"]);
  assert.equal(isScoped(c), true);
});

test("ACCOUNTS: an escaped comma stays inside one account name", () => {
  assert.deepEqual(cfg({ APPLE_MAIL_ACCOUNTS: "Doe\\, Jane,Work" }).accounts, [
    "Doe, Jane",
    "Work",
  ]);
});

test("ACCOUNTS: a list of only separators gives an empty list (nothing visible), not null", () => {
  assert.deepEqual(cfg({ APPLE_MAIL_ACCOUNTS: ",," }).accounts, []);
});

// ---------------------------------------------------------------- ADDRESSES

for (const [value, rules] of [
  ["me@example.com", [{ pattern: "me@example.com", exclude: false }]],
  ["Me@Example.COM", [{ pattern: "me@example.com", exclude: false }]],
  ["*@example.com", [{ pattern: "*@example.com", exclude: false }]],
  ["@example.com", [{ pattern: "*@example.com", exclude: false }]],
  ["example.com", [{ pattern: "*@example.com", exclude: false }]],
  ["*.example.com", [{ pattern: "*@*.example.com", exclude: false }]],
  [
    "*@example.com, !sales@example.com",
    [
      { pattern: "*@example.com", exclude: false },
      { pattern: "sales@example.com", exclude: true },
    ],
  ],
  [
    "example.org,! Sales@Example.org",
    [
      { pattern: "*@example.org", exclude: false },
      { pattern: "sales@example.org", exclude: true },
    ],
  ],
  [
    "me@example.com\nme@example.net",
    [
      { pattern: "me@example.com", exclude: false },
      { pattern: "me@example.net", exclude: false },
    ],
  ],
])
  test(`ADDRESSES=${JSON.stringify(value)} parses to rules`, () => {
    assert.deepEqual(cfg({ APPLE_MAIL_ADDRESSES: value }).addresses, rules);
  });

for (const bad of [
  "me@@example.com",
  "me @example.com",
  "@",
  "*",
  "*@*",
  "me@",
  "a@b@example.com",
  "!",
  "me@exa mple.com",
])
  test(`ADDRESSES: invalid entry ${JSON.stringify(bad)} fails closed`, () => {
    assert.throws(
      () => cfg({ APPLE_MAIL_ADDRESSES: `me@example.com, ${bad}` }),
      (e) => e instanceof ConfigError && /APPLE_MAIL_ADDRESSES/.test(e.message),
    );
  });

test("ADDRESSES: only exclusions is an error (needs at least one include)", () => {
  assert.throws(
    () => cfg({ APPLE_MAIL_ADDRESSES: "!a@example.com, !b@example.com" }),
    /needs at least one address to include/,
  );
});

test('ADDRESSES: "*" alone is refused (would match everything)', () => {
  assert.throws(
    () => cfg({ APPLE_MAIL_ADDRESSES: "*" }),
    /not an address or address pattern/,
  );
});

test("ADDRESSES: a list of only separators fails (no include)", () => {
  assert.throws(() => cfg({ APPLE_MAIL_ADDRESSES: ",," }), /at least one/);
});

// ---------------------------------------------------------------- address matching

const RULES = cfg({
  APPLE_MAIL_ADDRESSES:
    "*@example.com, !sales@example.com, pat+mcp@example.org, a.b@example.net",
}).addresses;
for (const [addr, ok] of [
  ["anyone@example.com", true],
  ["ANYONE@EXAMPLE.COM", true],
  ["  spaced@example.com  ", true],
  ["sales@example.com", false],
  ["SALES@example.com", false],
  ["x@sub.example.com", false],
  ["x@example.com.evil.example", false],
  ["x@notexample.com", false],
  ["a@b@example.com", false],
  ["pat+mcp@example.org", true],
  ["pattmcp@example.org", false],
  ["patmcp@example.org", false],
  ["pat@example.org", false],
  ["a.b@example.net", true],
  ["axb@example.net", false],
  ["a.b@example.netx", false],
])
  test(`addressAllowed(${JSON.stringify(addr)}) is ${ok}`, () => {
    assert.equal(addressAllowed(addr, RULES), ok);
  });

test("addressAllowed: no rules = everything allowed", () => {
  assert.equal(addressAllowed("anyone@anywhere.example", null), true);
});

test("addressAllowed: exclusion wins even when listed before the include", () => {
  const rules = [
    { pattern: "boss@example.com", exclude: true },
    { pattern: "*@example.com", exclude: false },
  ];
  assert.equal(addressAllowed("boss@example.com", rules), false);
  assert.equal(addressAllowed("me@example.com", rules), true);
});

for (const [pattern, src] of [
  ["me@x.com", "^me@x\\.com$"],
  ["*@x.com", "^[^@]*@x\\.com$"],
  ["*@*.x.com", "^[^@]*@[^@]*\\.x\\.com$"],
  ["a+b@x.com", "^a\\+b@x\\.com$"],
  [
    "a?(b)|[c]$^{d}\\@x.com",
    "^a\\?\\(b\\)\\|\\[c\\]\\$\\^\\{d\\}\\\\@x\\.com$",
  ],
])
  test(`addressPatternSource(${JSON.stringify(pattern)}) escapes regex characters`, () => {
    const s = addressPatternSource(pattern);
    assert.equal(s, src);
    assert.doesNotThrow(() => new RegExp(s));
  });

test('addressPatternSource: "*" never crosses "@"', () => {
  const re = new RegExp(addressPatternSource("*@example.com"));
  assert.ok(re.test("x@example.com"));
  assert.ok(!re.test("x@y@example.com"));
  const re2 = new RegExp(addressPatternSource("me@*"));
  assert.ok(re2.test("me@anything.example"));
  assert.ok(!re2.test("me@a@b.example"));
});

test("addressPatternSource: special characters are literal, not regex syntax", () => {
  const re = new RegExp(addressPatternSource("a?(b)@example.com"));
  assert.ok(re.test("a?(b)@example.com"));
  assert.ok(!re.test("b@example.com"));
  assert.ok(!re.test("ab@example.com"));
});

// ---------------------------------------------------------------- recipients

for (const [input, expected] of [
  ["Bob@X.example", "bob@x.example"],
  ["  bob@x.example  ", "bob@x.example"],
  ["*@acme.example", "*@acme.example"],
  ["@acme.example", "*@acme.example"],
  ["acme.example", "*@acme.example"],
  ["ACME.example", "*@acme.example"],
  ["*.acme.example", "*@*.acme.example"],
])
  test(`normalizeRecipientPattern(${JSON.stringify(input)}) → ${expected}`, () => {
    assert.equal(normalizeRecipientPattern(input), expected);
  });

test("ALLOWED_RECIPIENTS are normalised in order", () => {
  assert.deepEqual(
    cfg({
      APPLE_MAIL_ALLOWED_RECIPIENTS:
        "Boss@Example.com, @example.org,example.net\n*.corp.example",
    }).allowedRecipients,
    ["boss@example.com", "*@example.org", "*@example.net", "*@*.corp.example"],
  );
});

test("ALLOWED_RECIPIENTS alone does not count as a scope limit", () => {
  assert.equal(
    isScoped(cfg({ APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.com" })),
    false,
  );
});

const RECIP = [
  "boss@example.com",
  "*@example.org",
  "*@*.corp.example",
  "a+b@example.net",
];
for (const [addr, ok] of [
  ["boss@example.com", true],
  ["Boss@Example.COM", true],
  [" boss@example.com ", true],
  ["boss2@example.com", false],
  ["xboss@example.com", false],
  ["anyone@example.org", true],
  ["anyone@sub.example.org", false],
  ["anyone@example.org.evil.example", false],
  ["x@mail.corp.example", true],
  ["x@a.b.corp.example", true],
  ["x@corp.example", false],
  ["x@evilcorp.example", false],
  ["a+b@example.net", true],
  ["aab@example.net", false],
  ["x@y@example.org", false],
])
  test(`recipientAllowed(${JSON.stringify(addr)}) is ${ok}`, () => {
    assert.equal(recipientAllowed(addr, RECIP), ok);
  });

test("recipientAllowed: null patterns allow anyone; an empty list allows no one", () => {
  assert.equal(recipientAllowed("x@example.com", null), true);
  assert.equal(recipientAllowed("x@example.com", []), false);
});

// ---------------------------------------------------------------- MAILBOXES

for (const [entry, rule] of [
  ["INBOX", { account: "*", pattern: "INBOX", glob: false }],
  [
    "Work:Clients/Acme",
    { account: "Work", pattern: "Clients/Acme", glob: false },
  ],
  [
    " Work : Clients/Acme ",
    { account: "Work", pattern: "Clients/Acme", glob: false },
  ],
  [
    "On My Mac:Projects",
    { account: "On My Mac", pattern: "Projects", glob: false },
  ],
  [
    "me@example.com:INBOX",
    { account: "me@example.com", pattern: "INBOX", glob: false },
  ],
  ["Work:Projects/*", { account: "Work", pattern: "Projects/*", glob: true }],
  ["*/Receipts", { account: "*", pattern: "*/Receipts", glob: true }],
  ["Clients/*/2026", { account: "*", pattern: "Clients/*/2026", glob: true }],
  ["/Clients/Acme/", { account: "*", pattern: "Clients/Acme", glob: false }],
  ["Work://Archive//", { account: "Work", pattern: "Archive", glob: false }],
  ["Work:a:b", { account: "Work", pattern: "a:b", glob: false }],
  ["inbox", { account: "*", pattern: "inbox", glob: false }],
  ["Work:sent", { account: "Work", pattern: "sent", glob: false }],
])
  test(`parseMailboxRule(${JSON.stringify(entry)})`, () => {
    assert.deepEqual(parseMailboxRule(entry), rule);
  });

for (const bad of ["Work:", "Work:/", "Work:  ", "/", "//", "  "])
  test(`parseMailboxRule(${JSON.stringify(bad)}) → empty mailbox path error`, () => {
    assert.throws(() => parseMailboxRule(bad), /empty mailbox path/);
  });

test("MAILBOXES: list of rules with aliases and globs", () => {
  const c = cfg({ APPLE_MAIL_MAILBOXES: "inbox, archive, Work:Clients/*" });
  assert.deepEqual(c.mailboxes, [
    { account: "*", pattern: "inbox", glob: false },
    { account: "*", pattern: "archive", glob: false },
    { account: "Work", pattern: "Clients/*", glob: true },
  ]);
  assert.equal(isScoped(c), true);
});

test("MAILBOXES: one empty rule fails the whole setting", () => {
  assert.throws(
    () => cfg({ APPLE_MAIL_MAILBOXES: "INBOX, Work:" }),
    ConfigError,
  );
});

// ---------------------------------------------------------------- CONFIRM

for (const [value, kinds] of [
  ["send", ["send"]],
  ["delete", ["delete"]],
  ["organize", ["organize"]],
  ["settings", ["settings"]],
  ["send,delete,organize", ["delete", "organize", "send"]],
  ["all", ["delete", "organize", "send", "settings"]],
  ["ALL", ["delete", "organize", "send", "settings"]],
  ["all,send", ["delete", "organize", "send", "settings"]],
  ["none", []],
  [" None ", []],
  ["Send, ORGANIZE", ["organize", "send"]],
  ["send\nsettings", ["send", "settings"]],
])
  test(`CONFIRM=${JSON.stringify(value)} → ${kinds.join(",") || "(none)"}`, () => {
    assert.deepEqual(
      [...cfg({ APPLE_MAIL_CONFIRM: value }).confirm].sort(),
      kinds,
    );
  });

for (const bad of ["none,send", "send,none", "all,none"])
  test(`CONFIRM=${JSON.stringify(bad)}: "none" can't be combined`, () => {
    assert.throws(
      () => cfg({ APPLE_MAIL_CONFIRM: bad }),
      /"none" cannot be combined/,
    );
  });

for (const bad of ["draft", "sends", "*", "yes", "true", "compose"])
  test(`CONFIRM=${JSON.stringify(bad)} is an unknown value`, () => {
    assert.throws(
      () => cfg({ APPLE_MAIL_CONFIRM: bad }),
      (e) =>
        e instanceof ConfigError &&
        e.message.includes(`unknown value "${bad}"`) &&
        e.message.includes("send, delete, organize, settings, all or none"),
    );
  });

test("CONFIRM made only of separators must not silently switch confirmations off", () => {
  // "," is not blank, but it contains no value: it must either fail or keep the safe default.
  let c;
  try {
    c = cfg({ APPLE_MAIL_CONFIRM: "," });
  } catch (e) {
    assert.ok(e instanceof ConfigError);
    return;
  }
  assert.deepEqual([...c.confirm].sort(), ["delete", "send"]);
});

// ---------------------------------------------------------------- ATTACHMENT_DIRS / OUTPUT_DIRS

const DEFAULT_ATTACH = [
  "~/Downloads",
  "~/Documents",
  "~/Desktop",
  "~/Library/Mobile Documents/com~apple~CloudDocs",
].map((p) => real(expandHome(p)));

test("ATTACHMENT_DIRS default: Downloads, Documents, Desktop, iCloud Drive + project folder (cwd inside home)", () => {
  const c = inDir(PROJECT_ROOT, () => cfg());
  assert.deepEqual(c.attachmentDirs, [...DEFAULT_ATTACH, PROJECT_ROOT]);
});

test("OUTPUT_DIRS default: Downloads + project folder + system temp", () => {
  const c = inDir(PROJECT_ROOT, () => cfg());
  assert.deepEqual(c.outputDirs, [
    real(join(HOME, "Downloads")),
    PROJECT_ROOT,
    real(tmpdir()),
  ]);
});

test("project folder: cwd outside home (temp) is not added", () => {
  const t = mkdtempSync(join(tmpdir(), "amm-cfg-"));
  try {
    const c = inDir(t, () => cfg());
    assert.deepEqual(c.attachmentDirs, DEFAULT_ATTACH);
    assert.deepEqual(c.outputDirs, [
      real(join(HOME, "Downloads")),
      real(tmpdir()),
    ]);
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
});

test("project folder: cwd = home itself is not added", () => {
  const c = inDir(HOME, () => cfg());
  assert.deepEqual(c.attachmentDirs, DEFAULT_ATTACH);
  assert.ok(!c.outputDirs.includes(real(HOME)));
});

test('project folder: cwd = "/" is not added', () => {
  const c = inDir("/", () => cfg());
  assert.deepEqual(c.attachmentDirs, DEFAULT_ATTACH);
  assert.equal(c.outputDirs.length, 2);
});

test('ATTACHMENT_DIRS="*" allows any folder', () => {
  assert.equal(cfg({ APPLE_MAIL_ATTACHMENT_DIRS: "*" }).attachmentDirs, "*");
  assert.equal(
    cfg({ APPLE_MAIL_ATTACHMENT_DIRS: "  *  " }).attachmentDirs,
    "*",
  );
});

test("ATTACHMENT_DIRS: ~ paths expand and replace the defaults", () => {
  const c = cfg({
    APPLE_MAIL_ATTACHMENT_DIRS: "~/Documents/Invoices, ~/Desktop",
  });
  assert.deepEqual(c.attachmentDirs, [
    join(HOME, "Documents", "Invoices"),
    real(join(HOME, "Desktop")),
  ]);
});

test("ATTACHMENT_DIRS / OUTPUT_DIRS: existing folders are stored as real paths (symlinks resolved)", () => {
  const t = mkdtempSync(join(tmpdir(), "amm-cfg-"));
  try {
    // os.tmpdir() is under /var, a symlink to /private/var on macOS.
    const c = cfg({ APPLE_MAIL_ATTACHMENT_DIRS: t, APPLE_MAIL_OUTPUT_DIRS: t });
    assert.deepEqual(c.attachmentDirs, [realpathSync(t)]);
    assert.deepEqual(c.outputDirs, [realpathSync(t)]);
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
});

test("OUTPUT_DIRS: a missing absolute folder is kept (normalised)", () => {
  assert.deepEqual(
    cfg({ APPLE_MAIL_OUTPUT_DIRS: "/nonexistent-amm/a/../b/" }).outputDirs,
    ["/nonexistent-amm/b"],
  );
});

test("OUTPUT_DIRS: an escaped comma keeps a folder name with a comma", () => {
  assert.deepEqual(
    cfg({ APPLE_MAIL_OUTPUT_DIRS: "/nonexistent-amm/Smith\\, Jane" })
      .outputDirs,
    ["/nonexistent-amm/Smith, Jane"],
  );
});

for (const [key, value] of [
  ["ATTACHMENT_DIRS", "Documents"],
  ["OUTPUT_DIRS", "./out"],
  ["ATTACHMENT_DIRS", "~someone/files"],
])
  test(`APPLE_MAIL_${key}=${JSON.stringify(value)}: a relative path is rejected (paths must be absolute or start with ~/)`, () => {
    assert.throws(
      () => cfg({ [`APPLE_MAIL_${key}`]: value }),
      (e) =>
        e instanceof ConfigError &&
        e.message.includes(`APPLE_MAIL_${key}`) &&
        /not an absolute path/.test(e.message),
    );
  });

// ---------------------------------------------------------------- numeric settings

for (const [key, min, max, def] of [
  ["MAX_BULK", 1, 5000, 100],
  ["TIMEOUT_MS", 5000, 3_600_000, 180_000],
  ["MAX_RESPONSE_CHARS", 2000, 2_000_000, 60_000],
]) {
  const field = {
    MAX_BULK: "maxBulk",
    TIMEOUT_MS: "timeoutMs",
    MAX_RESPONSE_CHARS: "maxResponseChars",
  }[key];
  test(`${key}: minimum ${min} and maximum ${max} are accepted`, () => {
    assert.equal(cfg({ [`APPLE_MAIL_${key}`]: String(min) })[field], min);
    assert.equal(cfg({ [`APPLE_MAIL_${key}`]: String(max) })[field], max);
  });
  test(`${key}: surrounding spaces are fine`, () => {
    assert.equal(
      cfg({ [`APPLE_MAIL_${key}`]: ` ${min + 1} ` })[field],
      min + 1,
    );
  });
  test(`${key}: unset or empty = default ${def}`, () => {
    assert.equal(cfg()[field], def);
    assert.equal(cfg({ [`APPLE_MAIL_${key}`]: "" })[field], def);
  });
  for (const bad of [
    String(min - 1),
    String(max + 1),
    "1.5",
    "abc",
    "Infinity",
  ])
    test(`${key}=${JSON.stringify(bad)} is rejected with the allowed range`, () => {
      assert.throws(
        () => cfg({ [`APPLE_MAIL_${key}`]: bad }),
        (e) =>
          e instanceof ConfigError &&
          e.message.includes(
            `APPLE_MAIL_${key} must be an integer between ${min} and ${max}`,
          ) &&
          e.message.includes(`"${bad}"`),
      );
    });
}

// ---------------------------------------------------------------- AUDIT_LOG

for (const off of ["off", "OFF", "false", "0", "none", "None", "  off  "])
  test(`AUDIT_LOG=${JSON.stringify(off)} switches the log off`, () => {
    assert.equal(cfg({ APPLE_MAIL_AUDIT_LOG: off }).auditLog, null);
  });

test("AUDIT_LOG: ~ path expands", () => {
  assert.equal(
    cfg({ APPLE_MAIL_AUDIT_LOG: "~/Documents/mail-audit.log" }).auditLog,
    join(HOME, "Documents", "mail-audit.log"),
  );
});

test("AUDIT_LOG: absolute path is used as is", () => {
  assert.equal(
    cfg({ APPLE_MAIL_AUDIT_LOG: "/tmp/amm/audit.log" }).auditLog,
    "/tmp/amm/audit.log",
  );
});

test("AUDIT_LOG: a relative path is rejected (paths must be absolute or start with ~/)", () => {
  assert.throws(
    () => cfg({ APPLE_MAIL_AUDIT_LOG: "logs/audit.log" }),
    ConfigError,
  );
});

// ---------------------------------------------------------------- DISABLED_TOOLS

test("DISABLED_TOOLS: list of tool names", () => {
  const c = cfg({
    APPLE_MAIL_DISABLED_TOOLS:
      "export_messages, get_message_source\nsend_draft",
  });
  assert.deepEqual([...c.disabledTools].sort(), [
    "export_messages",
    "get_message_source",
    "send_draft",
  ]);
});

test("DISABLED_TOOLS: duplicates collapse", () => {
  assert.equal(
    cfg({ APPLE_MAIL_DISABLED_TOOLS: "a_tool,a_tool" }).disabledTools.size,
    1,
  );
});

// ---------------------------------------------------------------- scripts + limits

for (const [key, value] of [
  ["ACCOUNTS", "Work"],
  ["ADDRESSES", "me@example.com"],
  ["MAILBOXES", "INBOX"],
  ["ALLOWED_RECIPIENTS", "*@example.com"],
])
  test(`scripts permission cannot be combined with APPLE_MAIL_${key}`, () => {
    assert.throws(
      () =>
        cfg({
          APPLE_MAIL_PERMISSIONS: "organize,scripts",
          [`APPLE_MAIL_${key}`]: value,
        }),
      /scripts permission cannot be combined/,
    );
  });

test("scripts permission alone is fine (and only enables script)", () => {
  const c = cfg({ APPLE_MAIL_PERMISSIONS: "scripts" });
  assert.deepEqual(capsOn(c), ["script"]);
});

test("scripts with CONFIRM / MAX_BULK (not limits) is fine", () => {
  assert.doesNotThrow(() =>
    cfg({
      APPLE_MAIL_PERMISSIONS: "scripts",
      APPLE_MAIL_CONFIRM: "all",
      APPLE_MAIL_MAX_BULK: "5",
    }),
  );
});

test("all permissions with every limit is fine (only scripts conflicts)", () => {
  const c = cfg({
    APPLE_MAIL_PERMISSIONS: "all",
    APPLE_MAIL_ACCOUNTS: "Work",
    APPLE_MAIL_ADDRESSES: "me@example.com",
    APPLE_MAIL_MAILBOXES: "INBOX",
    APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.com",
  });
  assert.deepEqual(capsOn(c), ALL5);
  assert.equal(isScoped(c), true);
});

// ---------------------------------------------------------------- unknown settings

test("unknown APPLE_MAIL_* setting names the typo and lists every valid setting", () => {
  assert.throws(
    () => cfg({ APPLE_MAIL_PERMISSION: "all" }),
    (e) =>
      e instanceof ConfigError &&
      e.message.startsWith("Unknown setting APPLE_MAIL_PERMISSION.") &&
      ALL_KEYS.every((k) => e.message.includes(`APPLE_MAIL_${k}`)),
  );
});

for (const typo of [
  "APPLE_MAIL_ALLOW_SEND",
  "APPLE_MAIL_read_only",
  "APPLE_MAIL_",
  "APPLE_MAIL_ADDRESS",
  "APPLE_MAIL_CONFIRMATIONS",
  "APPLE_MAIL_TEST_MAILBOX",
])
  test(`unknown setting ${typo} fails closed`, () => {
    assert.throws(
      () => cfg({ [typo]: "x" }),
      new RegExp(`Unknown setting ${typo}\\.`),
    );
  });

test("an unknown setting fails even when its value is empty", () => {
  assert.throws(
    () => cfg({ APPLE_MAIL_ACOUNTS: "" }),
    /Unknown setting APPLE_MAIL_ACOUNTS/,
  );
});

test("an unknown setting whose value is undefined is skipped", () => {
  assert.doesNotThrow(() => cfg({ APPLE_MAIL_TYPO: undefined }));
});

test("variables that don't start with APPLE_MAIL_ are ignored", () => {
  const c = cfg({
    PATH: "/bin",
    HOME: "/nowhere",
    APPLE_MAILBOX: "x",
    MY_APPLE_MAIL_READ_ONLY: "true",
    apple_mail_read_only: "true",
    APPLEMAIL_PERMISSIONS: "all",
  });
  assert.equal(c.mode, "default");
  assert.equal(c.readOnly, false);
});

// ---------------------------------------------------------------- command-line flags

test("parseArgs: flags map to setting keys; bare flags mean true", () => {
  assert.deepEqual(
    parseArgs([
      "--read-only",
      "--permissions=send",
      "--max-response-chars=5000",
    ]),
    {
      READ_ONLY: "true",
      PERMISSIONS: "send",
      MAX_RESPONSE_CHARS: "5000",
    },
  );
});

test("parseArgs: values may contain = and newlines", () => {
  assert.deepEqual(parseArgs(["--mailboxes=Work:a=b\nINBOX"]), {
    MAILBOXES: "Work:a=b\nINBOX",
  });
});

test("flag --read-only makes the server read-only", () => {
  assert.equal(cfg({}, ["--read-only"]).mode, "read-only");
});

test("flag --read-only=false keeps writing allowed", () => {
  assert.equal(cfg({}, ["--read-only=false"]).readOnly, false);
});

test("flag --read-only overrides APPLE_MAIL_READ_ONLY=false", () => {
  assert.equal(
    cfg({ APPLE_MAIL_READ_ONLY: "false" }, ["--read-only"]).readOnly,
    true,
  );
});

test("flags win over env: --permissions replaces APPLE_MAIL_PERMISSIONS", () => {
  assert.deepEqual(
    capsOn(cfg({ APPLE_MAIL_PERMISSIONS: "all" }, ["--permissions=organize"])),
    ["organize"],
  );
});

test("every setting has a flag", () => {
  const c = cfg({}, [
    "--accounts=Work",
    "--addresses=me@example.com",
    "--mailboxes=INBOX",
    "--allowed-recipients=example.com",
    "--confirm=all",
    "--attachment-dirs=*",
    "--output-dirs=/nonexistent-amm",
    "--max-bulk=7",
    "--audit-log=off",
    "--disabled-tools=export_messages",
    "--timeout-ms=6000",
    "--max-response-chars=3000",
  ]);
  assert.deepEqual(c.accounts, ["Work"]);
  assert.deepEqual(c.addresses, [
    { pattern: "me@example.com", exclude: false },
  ]);
  assert.deepEqual(c.mailboxes, [
    { account: "*", pattern: "INBOX", glob: false },
  ]);
  assert.deepEqual(c.allowedRecipients, ["*@example.com"]);
  assert.equal(c.confirm.size, 4);
  assert.equal(c.attachmentDirs, "*");
  assert.deepEqual(c.outputDirs, ["/nonexistent-amm"]);
  assert.equal(c.maxBulk, 7);
  assert.equal(c.auditLog, null);
  assert.deepEqual([...c.disabledTools], ["export_messages"]);
  assert.equal(c.timeoutMs, 6000);
  assert.equal(c.maxResponseChars, 3000);
});

test("--permissions with no value is an error (not a silent default)", () => {
  assert.throws(() => cfg({}, ["--permissions"]), /unknown permission "true"/);
});

test("flag values are validated like env values", () => {
  assert.throws(
    () => cfg({}, ["--max-bulk=0"]),
    /APPLE_MAIL_MAX_BULK must be an integer/,
  );
  assert.throws(
    () => cfg({}, ["--confirm=maybe"]),
    /APPLE_MAIL_CONFIRM: unknown value/,
  );
});

test("unknown flag lists every valid flag", () => {
  assert.throws(
    () => cfg({}, ["--allow-send"]),
    (e) =>
      e instanceof ConfigError &&
      e.message.startsWith("Unknown flag --allow-send.") &&
      ALL_KEYS.every((k) =>
        e.message.includes(`--${k.toLowerCase().replace(/_/g, "-")}`),
      ),
  );
});

for (const arg of [
  "oops",
  "-r",
  "--",
  "--READ-ONLY",
  "--read_only",
  "read-only",
  "--max bulk=5",
  "---read-only",
])
  test(`malformed argument ${JSON.stringify(arg)} is rejected`, () => {
    assert.throws(
      () => cfg({}, [arg]),
      (e) =>
        e instanceof ConfigError && /Unknown (argument|flag)/.test(e.message),
    );
  });
