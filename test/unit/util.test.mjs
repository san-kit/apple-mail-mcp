// Unit tests for dist/tools/util.js: address parsing, dates, filters, annotations, response text,
// tool gating and the confirmation gate (with hand-made env/ctx objects, no MCP transport).
// Run: node --test test/unit/util.test.mjs
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { createRequestStateCodec } from "@modelcontextprotocol/server";
import { z } from "zod";
import { loadConfig } from "../../dist/config.js";
import { Policy, PolicyError } from "../../dist/policy.js";
import {
  allAddresses,
  annotationsFor,
  confirmGate,
  defineTool,
  errorResult,
  KNOWN_TOOLS,
  hasFilter,
  isResult,
  normalizeDate,
  parseAddress,
  pickFilters,
  recipients,
  setMaxChars,
  supportsPopups,
  text,
  toolEnabled,
} from "../../dist/tools/util.js";

const policy = (env = {}) =>
  new Policy(loadConfig({ APPLE_MAIL_AUDIT_LOG: "off", ...env }, []));

// ---------------------------------------------------------------- parseAddress

for (const [input, name, address] of [
  ["jane@example.com", undefined, "jane@example.com"],
  ["  jane@example.com  ", undefined, "jane@example.com"],
  ["Jane Doe <jane@example.com>", "Jane Doe", "jane@example.com"],
  ['"Doe, Jane" <jane@example.com>', "Doe, Jane", "jane@example.com"],
  ["<jane@example.com>", undefined, "jane@example.com"],
  ["Jane <JANE+tag@Example.COM>", "Jane", "JANE+tag@Example.COM"],
  ["Zoë Ünïcode <zoe@example.org>", "Zoë Ünïcode", "zoe@example.org"],
  ["mailto:jane@example.com", undefined, "jane@example.com"],
  ["MAILTO:jane@example.com", undefined, "jane@example.com"],
  ["o'brien@mail.example.net", undefined, "o'brien@mail.example.net"],
  ["Jane   <  jane@example.com  >", "Jane", "jane@example.com"],
])
  test(`parseAddress(${JSON.stringify(input)})`, () => {
    const r = parseAddress(input);
    assert.equal(r.address, address);
    assert.equal(r.name, name);
  });

for (const bad of [
  "not-an-email",
  "",
  "a@b",
  "@example.com",
  "jane@",
  "jane@@example.com",
  "jane doe@example.com",
  "jane@example.com, bob@example.com",
  "Jane <jane@example.com>, Bob <bob@example.com>",
  "jane@example.com;bob@example.com",
  "<>",
  "Jane <jane@example>",
  "jane@exa(mple).com",
  '"jane"@example.com',
  "mailto:jane@example.com%0D%0ABcc:eve@example.net",
])
  test(`parseAddress rejects ${JSON.stringify(bad)}`, () => {
    assert.throws(
      () => parseAddress(bad),
      (e) => e.message.includes("Not a valid email address"),
    );
  });

for (const evil of [
  "jane@example.com\r\nBcc: eve@example.net",
  "jane@example.com\n",
  "\njane@example.com",
  "jane@example.com\r",
  "Jane\r\nBcc: eve@example.net <jane@example.com>",
  "Jane <jane@example.com>\r\n",
])
  test(`parseAddress refuses header injection ${JSON.stringify(evil)}`, () => {
    assert.throws(
      () => parseAddress(evil),
      /Not a valid email address|Invalid characters in address/,
    );
  });

test("parseAddress: a trailing newline is caught even though the address itself is valid", () => {
  assert.throws(
    () => parseAddress("jane@example.com\n"),
    /Invalid characters in address/,
  );
});

test("recipients: parses each list; missing lists are empty", () => {
  assert.deepEqual(
    recipients({ to: ["a@example.com"], cc: ["B <b@example.com>"] }),
    {
      to: [{ address: "a@example.com" }],
      cc: [{ name: "B", address: "b@example.com" }],
      bcc: [],
    },
  );
  assert.deepEqual(recipients({}), { to: [], cc: [], bcc: [] });
});

test("recipients: one invalid Bcc fails the whole call", () => {
  assert.throws(
    () => recipients({ to: ["a@example.com"], bcc: ["oops"] }),
    /Not a valid email address: "oops"/,
  );
});

test("allAddresses: To, then Cc, then Bcc, addresses only", () => {
  const r = recipients({
    to: ["A <a@example.com>"],
    cc: ["c@example.org"],
    bcc: ["Bee <b@example.net>"],
  });
  assert.deepEqual(allAddresses(r), [
    "a@example.com",
    "c@example.org",
    "b@example.net",
  ]);
});

// ---------------------------------------------------------------- normalizeDate

test("normalizeDate: a bare date means local midnight", () => {
  assert.equal(
    normalizeDate("since", "2026-12-01"),
    new Date(2026, 11, 1, 0, 0, 0).toISOString(),
  );
});

test("normalizeDate: a bare date with spaces is still local midnight", () => {
  assert.equal(
    normalizeDate("since", " 2026-03-15 "),
    new Date(2026, 2, 15).toISOString(),
  );
});

for (const [input, iso] of [
  ["2026-12-01T10:00:00Z", "2026-12-01T10:00:00.000Z"],
  ["2026-12-01T10:00:00+02:00", "2026-12-01T08:00:00.000Z"],
  ["2026-12-01T10:30:15.250Z", "2026-12-01T10:30:15.250Z"],
])
  test(`normalizeDate(${input}) → ${iso}`, () => {
    assert.equal(normalizeDate("before", input), iso);
  });

for (const bad of ["yesterday", "", "2026-13-01", "2026-02-32", "not a date"])
  test(`normalizeDate rejects ${JSON.stringify(bad)} naming the field`, () => {
    assert.throws(
      () => normalizeDate("before", bad),
      (e) => e.message === `before is not a valid date: ${bad}`,
    );
  });

for (const impossible of ["2026-02-30", "2026-04-31"])
  test(`normalizeDate rejects the impossible calendar date ${impossible} instead of rolling over`, () => {
    assert.throws(() => normalizeDate("since", impossible), /not a valid date/);
  });

// ---------------------------------------------------------------- pickFilters / hasFilter

test("pickFilters keeps only filter fields and oldest_first", () => {
  assert.deepEqual(
    pickFilters({
      account: "Work",
      mailbox: "INBOX",
      limit: 5,
      unread: true,
      from: "alex",
      subject: "x",
      oldest_first: true,
      junk: 1,
    }),
    { unread: true, from: "alex", subject: "x", oldest_first: true },
  );
});

test("pickFilters keeps false values and drops undefined ones", () => {
  assert.deepEqual(
    pickFilters({ unread: false, flagged: undefined, has_attachments: false }),
    { unread: false, has_attachments: false },
  );
});

test("pickFilters keeps every documented filter", () => {
  const all = {
    unread: true,
    flagged: true,
    flag_color: "red",
    from: "a",
    to: "b",
    subject: "c",
    body: "d",
    query: "e",
    query_in_body: true,
    has_attachments: true,
    replied: false,
  };
  assert.deepEqual(pickFilters(all), all);
});

test("pickFilters normalises since/before", () => {
  const f = pickFilters({
    since: "2026-12-01",
    before: "2026-12-02T00:00:00Z",
  });
  assert.equal(f.since, new Date(2026, 11, 1).toISOString());
  assert.equal(f.before, "2026-12-02T00:00:00.000Z");
});

test("pickFilters throws on a bad date", () => {
  assert.throws(
    () => pickFilters({ since: "soon" }),
    /since is not a valid date: soon/,
  );
});

for (const [f, expected] of [
  [{}, false],
  [{ oldest_first: true }, false],
  [{ unread: false }, true],
  [{ from: "x", oldest_first: false }, true],
])
  test(`hasFilter(${JSON.stringify(f)}) is ${expected}`, () => {
    assert.equal(hasFilter(f), expected);
  });

test("hasFilter after pickFilters: non-filter args don't count", () => {
  assert.equal(
    hasFilter(pickFilters({ account: "Work", mailbox: "INBOX", limit: 10 })),
    false,
  );
});

// ---------------------------------------------------------------- annotationsFor

for (const [cap, expected] of [
  ["read", { readOnlyHint: true, openWorldHint: false }],
  [
    "send",
    { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  ],
  [
    "delete",
    { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  ],
  [
    "script",
    { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  ],
  [
    "organize",
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  ],
  [
    "compose",
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  ],
  [
    "settings",
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  ],
])
  test(`annotationsFor(${cap})`, () => {
    assert.deepEqual(annotationsFor(cap), expected);
  });

// ---------------------------------------------------------------- text() / errorResult / isResult

test("text: strings pass through, objects are JSON (indent 1)", () => {
  assert.deepEqual(text("hello"), {
    content: [{ type: "text", text: "hello" }],
  });
  assert.equal(
    text({ a: [1] }).content[0].text,
    JSON.stringify({ a: [1] }, null, 1),
  );
});

test("text: a note goes first, separated by a blank line", () => {
  assert.equal(
    text({ ok: true }, "Saved to Drafts.").content[0].text,
    `Saved to Drafts.\n\n${JSON.stringify({ ok: true }, null, 1)}`,
  );
});

test("text: answers over the limit are cut with a paging hint", () => {
  setMaxChars(2000);
  try {
    const t = text("x".repeat(2500)).content[0].text;
    assert.equal(
      t,
      `${"x".repeat(2000)}\n…[truncated 500 chars — narrow the request with limit/offset/max_chars]`,
    );
  } finally {
    setMaxChars(60_000);
  }
});

test("text: exactly at the limit is not cut", () => {
  setMaxChars(2000);
  try {
    assert.equal(text("y".repeat(2000)).content[0].text, "y".repeat(2000));
  } finally {
    setMaxChars(60_000);
  }
});

test("text: the note is kept whole and not counted against the limit", () => {
  setMaxChars(2000);
  try {
    const note = "N".repeat(1500);
    const t = text("b".repeat(1000), note).content[0].text;
    assert.equal(t, `${note}\n\n${"b".repeat(1000)}`);
  } finally {
    setMaxChars(60_000);
  }
});

test("text: JSON is truncated by characters of the serialised form", () => {
  setMaxChars(2000);
  try {
    const data = { items: Array.from({ length: 500 }, (_, i) => ({ id: i })) };
    const full = JSON.stringify(data, null, 1);
    const t = text(data).content[0].text;
    assert.ok(t.startsWith(full.slice(0, 2000)));
    assert.ok(
      t.endsWith(
        `[truncated ${full.length - 2000} chars — narrow the request with limit/offset/max_chars]`,
      ),
    );
  } finally {
    setMaxChars(60_000);
  }
});

test("errorResult: Error message, marked as error", () => {
  assert.deepEqual(errorResult(new Error("boom")), {
    content: [{ type: "text", text: "boom" }],
    isError: true,
  });
});

test("errorResult: PolicyError message is passed on", () => {
  assert.equal(
    errorResult(new PolicyError("Not allowed: x")).content[0].text,
    "Not allowed: x",
  );
});

test("errorResult: non-Error values are stringified", () => {
  assert.equal(errorResult("plain failure").content[0].text, "plain failure");
  assert.equal(errorResult(42).content[0].text, "42");
});

for (const [x, expected] of [
  [{ data: 1 }, true],
  [{ data: undefined, note: "n" }, true],
  [{ data: 1, content: [] }, false],
  [{ content: [] }, false],
  [null, false],
  ["data", false],
])
  test(`isResult(${JSON.stringify(x)}) is ${expected}`, () => {
    assert.equal(isResult(x), expected);
  });

// ---------------------------------------------------------------- toolEnabled

for (const [name, env, def, expected] of [
  [
    "read tool in read-only mode",
    { APPLE_MAIL_READ_ONLY: "true" },
    { name: "list_messages", capability: "read" },
    true,
  ],
  [
    "organize tool in read-only mode",
    { APPLE_MAIL_READ_ONLY: "true" },
    { name: "move_messages", capability: "organize" },
    false,
  ],
  [
    "send tool by default",
    {},
    { name: "send_draft_now", capability: "send" },
    false,
  ],
  [
    "disabled tool even though allowed",
    { APPLE_MAIL_DISABLED_TOOLS: "export_messages" },
    { name: "export_messages", capability: "read" },
    false,
  ],
  [
    "other tools unaffected by DISABLED_TOOLS",
    { APPLE_MAIL_DISABLED_TOOLS: "export_messages" },
    { name: "list_messages", capability: "read" },
    true,
  ],
  [
    "extra capability missing",
    { APPLE_MAIL_PERMISSIONS: "settings" },
    { name: "delete_rule", capability: "settings", also: ["delete"] },
    false,
  ],
  [
    "extra capability present",
    { APPLE_MAIL_PERMISSIONS: "settings,delete" },
    { name: "delete_rule", capability: "settings", also: ["delete"] },
    true,
  ],
  [
    "global tool, no limits",
    { APPLE_MAIL_PERMISSIONS: "settings" },
    { name: "create_rule", capability: "settings", global: true },
    true,
  ],
  [
    "global tool hidden while accounts are limited",
    { APPLE_MAIL_PERMISSIONS: "settings", APPLE_MAIL_ACCOUNTS: "Work" },
    { name: "create_rule", capability: "settings", global: true },
    false,
  ],
  [
    "global tool hidden while mailboxes are limited",
    { APPLE_MAIL_PERMISSIONS: "settings", APPLE_MAIL_MAILBOXES: "INBOX" },
    { name: "save_signature", capability: "settings", global: true },
    false,
  ],
  [
    "get_settings stays while scoped",
    { APPLE_MAIL_ACCOUNTS: "Work" },
    { name: "get_settings", capability: "read", global: true },
    true,
  ],
  [
    "global tool not hidden by a recipients-only limit",
    {
      APPLE_MAIL_PERMISSIONS: "settings",
      APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.com",
    },
    { name: "create_rule", capability: "settings", global: true },
    true,
  ],
  [
    "account-wide tool hidden under an address limit",
    { APPLE_MAIL_ADDRESSES: "me@example.com" },
    { name: "rename_mailbox", capability: "organize", accountWide: true },
    false,
  ],
  [
    "account-wide tool allowed under an account limit",
    { APPLE_MAIL_ACCOUNTS: "Work" },
    { name: "rename_mailbox", capability: "organize", accountWide: true },
    true,
  ],
])
  test(`toolEnabled: ${name} → ${expected}`, () => {
    assert.equal(toolEnabled({ policy: policy(env) }, def), expected);
  });

// ---------------------------------------------------------------- supportsPopups

const ENVELOPE = "io.modelcontextprotocol/clientCapabilities";
const mkEnv = (serverCaps, env = {}) => ({
  policy: policy(env),
  stateCodec: createRequestStateCodec({
    key: randomBytes(32),
    ttlSeconds: 900,
    bind: (ctx) => ctx.mcpReq.method,
  }),
  server: { server: { getClientCapabilities: () => serverCaps } },
});
const mkCtx = ({ envelopeCaps, state, responses } = {}) => ({
  mcpReq: {
    method: "tools/call",
    envelope:
      envelopeCaps === undefined ? undefined : { [ENVELOPE]: envelopeCaps },
    requestState: () => state,
    inputResponses: responses,
  },
});

for (const [name, serverCaps, envelopeCaps, expected] of [
  ["server-side caps: elicitation {}", { elicitation: {} }, undefined, true],
  [
    "server-side caps: elicitation.form",
    { elicitation: { form: {} } },
    undefined,
    true,
  ],
  [
    "server-side caps: url-only elicitation",
    { elicitation: { url: {} } },
    undefined,
    false,
  ],
  ["server-side caps: no elicitation", {}, undefined, false],
  ["no caps at all", undefined, undefined, false],
  [
    "per-request envelope caps with form",
    {},
    { elicitation: { form: {} } },
    true,
  ],
  [
    "per-request envelope caps win over server caps",
    { elicitation: {} },
    {},
    false,
  ],
])
  test(`supportsPopups: ${name} → ${expected}`, () => {
    assert.equal(
      supportsPopups(mkEnv(serverCaps), mkCtx({ envelopeCaps })),
      expected,
    );
  });

// ---------------------------------------------------------------- confirmGate

const digest = (key, binding) =>
  createHash("sha256")
    .update(key)
    .update("\u0000")
    .update(JSON.stringify(binding))
    .digest("base64url");
const POPUPS = { elicitation: { form: {} } };

test("confirmGate: kinds that don't need confirmation pass without touching the request", async () => {
  const g = await confirmGate(
    mkEnv(POPUPS, { APPLE_MAIL_CONFIRM: "delete" }),
    /* ctx unused */ null,
    "send",
    "k",
    "Send?",
  );
  assert.deepEqual(g, { status: "ok" });
});

test("confirmGate: CONFIRM=none never asks", async () => {
  assert.deepEqual(
    await confirmGate(
      mkEnv(POPUPS, { APPLE_MAIL_CONFIRM: "none" }),
      null,
      "delete",
      "k",
      "Delete?",
    ),
    { status: "ok" },
  );
});

test("confirmGate: a client without popups → unsupported", async () => {
  assert.deepEqual(
    await confirmGate(mkEnv({}), mkCtx(), "send", "send:1", "Send?"),
    { status: "unsupported" },
  );
});

test("confirmGate: with popups it asks, showing exactly the message", async () => {
  const g = await confirmGate(
    mkEnv(POPUPS),
    mkCtx(),
    "send",
    "send:1",
    "Send 'Hi' to bob@example.com?",
  );
  assert.equal(g.status, "ask");
  const req = g.result.inputRequests["send:1"];
  assert.equal(req.method, "elicitation/create");
  assert.equal(req.params.message, "Send 'Hi' to bob@example.com?");
  assert.equal(req.params.requestedSchema.properties.confirm.type, "boolean");
  assert.equal(typeof g.result.requestState, "string");
});

/** A retried request carrying the user's answer and the signed state {key, digest, one-time nonce}. */
const answered = (key, binding, response, stateOverride) =>
  mkCtx({
    state:
      stateOverride === undefined
        ? { k: key, d: digest(key, binding), n: randomUUID() }
        : stateOverride,
    responses: { [key]: response },
  });

test("confirmGate: accepted with confirm=true for what was shown → ok", async () => {
  const b = { to: ["bob@example.com"], subject: "Hi" };
  const g = await confirmGate(
    mkEnv(POPUPS),
    answered("send:1", b, { action: "accept", content: { confirm: true } }),
    "send",
    "send:1",
    "Send?",
    b,
  );
  assert.deepEqual(g, { status: "ok" });
});

test("confirmGate: binding defaults to the message text", async () => {
  const g = await confirmGate(
    mkEnv(POPUPS),
    answered("k", "Delete 3 messages?", {
      action: "accept",
      content: { confirm: true },
    }),
    "delete",
    "k",
    "Delete 3 messages?",
  );
  assert.deepEqual(g, { status: "ok" });
});

for (const [name, response] of [
  [
    "accepted but confirm unticked",
    { action: "accept", content: { confirm: false } },
  ],
  ["accepted with no content", { action: "accept" }],
  [
    "accepted with a non-boolean confirm",
    { action: "accept", content: { confirm: "yes" } },
  ],
  ["declined", { action: "decline" }],
  ["cancelled", { action: "cancel" }],
])
  test(`confirmGate: ${name} → declined`, async () => {
    const g = await confirmGate(
      mkEnv(POPUPS),
      answered("k", "Send?", response),
      "send",
      "k",
      "Send?",
    );
    assert.deepEqual(g, { status: "declined" });
  });

test("confirmGate: a Yes for different content (recipients changed) doesn't count — it asks again", async () => {
  const shown = { to: ["bob@example.com"] };
  const now = { to: ["eve@example.net"] };
  const ctx = answered("send:1", shown, {
    action: "accept",
    content: { confirm: true },
  });
  const g = await confirmGate(
    mkEnv(POPUPS),
    ctx,
    "send",
    "send:1",
    "Send?",
    now,
  );
  assert.equal(g.status, "ask");
});

test("confirmGate: a Yes for a different key doesn't count", async () => {
  const ctx = answered(
    "send:1",
    "Send?",
    { action: "accept", content: { confirm: true } },
    { k: "send:2", d: digest("send:2", "Send?"), n: randomUUID() },
  );
  assert.equal(
    (await confirmGate(mkEnv(POPUPS), ctx, "send", "send:1", "Send?")).status,
    "ask",
  );
});

test("confirmGate: a Yes without signed state doesn't count", async () => {
  const ctx = answered(
    "k",
    "Send?",
    { action: "accept", content: { confirm: true } },
    null,
  );
  assert.equal(
    (await confirmGate(mkEnv(POPUPS), ctx, "send", "k", "Send?")).status,
    "ask",
  );
});

test("confirmGate: a Yes without signed state from a client without popups is unsupported, not ok", async () => {
  const ctx = answered(
    "k",
    "Send?",
    { action: "accept", content: { confirm: true } },
    null,
  );
  assert.deepEqual(await confirmGate(mkEnv({}), ctx, "send", "k", "Send?"), {
    status: "unsupported",
  });
});

test("confirmGate: an approval counts once — replaying the same answer asks again", async () => {
  const env = mkEnv(POPUPS);
  const state = { k: "send:9", d: digest("send:9", "Send?"), n: randomUUID() };
  const yes = { action: "accept", content: { confirm: true } };
  const first = await confirmGate(
    env,
    answered("send:9", "Send?", yes, state),
    "send",
    "send:9",
    "Send?",
  );
  const replay = await confirmGate(
    env,
    answered("send:9", "Send?", yes, { ...state }),
    "send",
    "send:9",
    "Send?",
  );
  assert.deepEqual(first, { status: "ok" });
  assert.equal(replay.status, "ask");
});

test("confirmGate: a replayed approval from a client without popups is unsupported, not ok", async () => {
  const env = mkEnv({});
  const state = { k: "k", d: digest("k", "Send?"), n: randomUUID() };
  const yes = { action: "accept", content: { confirm: true } };
  assert.deepEqual(
    await confirmGate(
      env,
      answered("k", "Send?", yes, state),
      "send",
      "k",
      "Send?",
    ),
    { status: "ok" },
  );
  assert.deepEqual(
    await confirmGate(
      env,
      answered("k", "Send?", yes, state),
      "send",
      "k",
      "Send?",
    ),
    { status: "unsupported" },
  );
});

test("confirmGate: signed state without a nonce never approves", async () => {
  const ctx = answered(
    "k",
    "Send?",
    { action: "accept", content: { confirm: true } },
    { k: "k", d: digest("k", "Send?") },
  );
  assert.equal(
    (await confirmGate(mkEnv(POPUPS), ctx, "send", "k", "Send?")).status,
    "ask",
  );
});

test("confirmGate: each popup carries a fresh one-time nonce", async () => {
  const env = mkEnv(POPUPS);
  const states = [];
  env.stateCodec = { mint: async (s) => (states.push(s), "signed") };
  await confirmGate(env, mkCtx(), "send", "k", "Send?");
  await confirmGate(env, mkCtx(), "send", "k", "Send?");
  assert.equal(states.length, 2);
  assert.equal(states[0].k, "k");
  assert.equal(states[0].d, digest("k", "Send?"));
  assert.equal(typeof states[0].n, "string");
  assert.notEqual(states[0].n, states[1].n);
});

// ---------------------------------------------------------------- defineTool (fake server + audit)

/** Register `def` on a fake MCP server; returns the registration, audit records and a caller. */
function define(def, envSettings = {}) {
  const tools = new Map();
  const records = [];
  const env = {
    server: {
      server: { getClientCapabilities: () => ({}) },
      registerTool: (name, meta, handler) => tools.set(name, { meta, handler }),
    },
    policy: policy(envSettings),
    audit: { record: (r) => records.push(r) },
  };
  const full = {
    title: "Title",
    description: "Description",
    input: z.object({ x: z.number().optional() }),
    handler: async () => ({ data: { ok: true } }),
    ...def,
  };
  defineTool(env, full);
  return {
    env,
    records,
    reg: tools.get(full.name),
    call: (args = {}) =>
      tools.get(full.name).handler(args, { mcpReq: { signal: undefined } }),
  };
}

test("defineTool: an allowed tool is registered with title, description, schema and capability annotations", () => {
  const input = z.object({ id: z.number() });
  const { reg } = define({ name: "t_read", capability: "read", input });
  assert.equal(reg.meta.title, "Title");
  assert.equal(reg.meta.description, "Description");
  assert.equal(reg.meta.inputSchema, input);
  assert.deepEqual(reg.meta.annotations, {
    readOnlyHint: true,
    openWorldHint: false,
  });
});

test("defineTool: a tool that also needs delete is annotated as destructive", () => {
  const { reg } = define(
    { name: "t_delete_rule", capability: "settings", also: ["delete"] },
    { APPLE_MAIL_PERMISSIONS: "settings,delete" },
  );
  assert.equal(reg.meta.annotations.destructiveHint, true);
  assert.equal(reg.meta.annotations.readOnlyHint, false);
});

test("defineTool: explicit annotations win", () => {
  const annotations = { readOnlyHint: false, idempotentHint: true };
  assert.deepEqual(
    define({ name: "t_ann", capability: "organize", annotations }).reg.meta
      .annotations,
    annotations,
  );
});

test("defineTool: a tool that isn't allowed is not registered but its name is known", () => {
  const { reg } = define({ name: "t_send_hidden", capability: "send" });
  assert.equal(reg, undefined);
  assert.ok(
    KNOWN_TOOLS.has("t_send_hidden"),
    "known names let DISABLED_TOOLS typos be detected",
  );
});

test("defineTool: a disabled tool is not registered but its name is known", () => {
  const { reg } = define(
    { name: "t_disabled", capability: "read" },
    { APPLE_MAIL_DISABLED_TOOLS: "t_disabled" },
  );
  assert.equal(reg, undefined);
  assert.ok(KNOWN_TOOLS.has("t_disabled"));
});

test("defineTool: the handler gets the arguments; data and note become the text answer", async () => {
  let got;
  const { call } = define({
    name: "t_answer",
    capability: "read",
    handler: async (args) => {
      got = args;
      return { data: { n: 1 }, note: "Heads up." };
    },
  });
  const r = await call({ x: 5 });
  assert.deepEqual(got, { x: 5 });
  assert.equal(r.isError, undefined);
  assert.equal(
    r.content[0].text,
    `Heads up.\n\n${JSON.stringify({ n: 1 }, null, 1)}`,
  );
});

test("defineTool: a change is audited with outcome, status and extra details", async () => {
  const { call, records } = define({
    name: "t_move",
    capability: "organize",
    handler: async () => ({
      data: { status: "moved", count: 2 },
      audit: { mailbox: "Archive", count: 2 },
    }),
  });
  await call();
  assert.equal(records.length, 1);
  const { ms, ...rec } = records[0];
  assert.equal(typeof ms, "number");
  assert.deepEqual(rec, {
    tool: "t_move",
    capability: "organize",
    ok: true,
    status: "moved",
    failed: undefined,
    mailbox: "Archive",
    count: 2,
  });
});

for (const [name, data, failed] of [
  [
    "results with errors",
    { results: [{ ok: true }, { error: "x" }, { error: "y" }] },
    2,
  ],
  ["an errors list", { errors: ["a"] }, 1],
  ["no failures", { results: [{ ok: true }] }, undefined],
])
  test(`defineTool: audit counts failures from ${name}`, async () => {
    const { call, records } = define({
      name: `t_bulk_${failed}`,
      capability: "organize",
      handler: async () => ({ data }),
    });
    await call();
    assert.equal(records[0].failed, failed);
  });

test("defineTool: plain reading is not audited", async () => {
  const { call, records } = define({ name: "t_list", capability: "read" });
  await call();
  assert.deepEqual(records, []);
});

test("defineTool: a read tool that returns audit details is audited (e.g. saving files)", async () => {
  const { call, records } = define({
    name: "t_save",
    capability: "read",
    handler: async () => ({ data: {}, audit: { files: 2 } }),
  });
  await call();
  assert.equal(records.length, 1);
  assert.equal(records[0].files, 2);
});

test("defineTool: a failing change returns an error result and is audited as failed", async () => {
  const { call, records } = define(
    {
      name: "t_fail",
      capability: "delete",
      handler: async () => {
        throw new Error("Mailbox not found: Nope");
      },
    },
    { APPLE_MAIL_PERMISSIONS: "delete" },
  );
  const r = await call();
  assert.deepEqual(r, {
    content: [{ type: "text", text: "Mailbox not found: Nope" }],
    isError: true,
  });
  assert.equal(records.length, 1);
  assert.equal(records[0].ok, false);
  assert.equal(records[0].error, "Mailbox not found: Nope");
  assert.equal(records[0].denied, undefined);
});

test("defineTool: audited error text is cut to 200 characters", async () => {
  const { call, records } = define({
    name: "t_long_err",
    capability: "organize",
    handler: async () => {
      throw new Error("e".repeat(500));
    },
  });
  await call();
  assert.equal(records[0].error.length, 200);
});

test("defineTool: a failing read is not audited", async () => {
  const { call, records } = define({
    name: "t_read_fail",
    capability: "read",
    handler: async () => {
      throw new Error("nope");
    },
  });
  assert.equal((await call()).isError, true);
  assert.deepEqual(records, []);
});

test("defineTool: permissions are checked again at call time (handler not run, audited as denied)", async () => {
  let ran = false;
  const { call, records, env } = define({
    name: "t_recheck",
    capability: "organize",
    handler: async () => {
      ran = true;
      return { data: {} };
    },
  });
  env.policy.cfg.allow.organize = false;
  const r = await call();
  assert.equal(ran, false);
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /^Not allowed: mark read\/unread/);
  assert.equal(records[0].denied, true);
});

test("defineTool: the extra capability is checked again at call time", async () => {
  let ran = false;
  const { call, env } = define(
    {
      name: "t_recheck_also",
      capability: "settings",
      also: ["delete"],
      handler: async () => {
        ran = true;
        return { data: {} };
      },
    },
    { APPLE_MAIL_PERMISSIONS: "settings,delete" },
  );
  env.policy.cfg.allow.delete = false;
  const r = await call();
  assert.equal(ran, false);
  assert.match(r.content[0].text, /add "delete" to APPLE_MAIL_PERMISSIONS/);
});

test("defineTool: a hand-built result (e.g. a popup request) is passed through unaudited", async () => {
  const built = { content: [{ type: "text", text: "raw" }] };
  const { call, records } = define(
    { name: "t_raw", capability: "send", handler: async () => built },
    { APPLE_MAIL_PERMISSIONS: "send" },
  );
  assert.equal(await call(), built);
  assert.deepEqual(records, []);
});
