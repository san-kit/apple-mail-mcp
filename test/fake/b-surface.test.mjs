// Tool surface: which tools each configuration exposes, their schemas and annotations,
// argument validation, hidden-tool calls and the runtime re-checks behind them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ref, standardWorld, start } from "../helpers/harness.mjs";

// After a harness closes, scripts must never reach the real Mail: park a throwing
// executor (the harness does this too; kept here so these tests never depend on it).
async function withServer(opts, fn) {
  const h = await start({ world: standardWorld(), ...opts });
  try {
    return await fn(h);
  } finally {
    await h.close();
  }
}

// ------------------------------------------------------------------ tool metadata
// Copied from src/tools/*.ts (capability / also / global / accountWide), in the
// registration order of src/server.ts (the tools/list order is kept stable).
const TOOLS = [
  ["get_access_policy", "read"],
  ["list_accounts", "read"],
  ["check_mail", "read"],
  ["update_account", "settings", { accountWide: true }],
  ["get_settings", "read", { global: true }],
  ["update_settings", "settings", { global: true }],
  ["get_inbox_overview", "read"],
  ["list_messages", "read"],
  ["search_messages", "read"],
  ["get_message", "read"],
  ["list_attachments", "read"],
  ["get_message_source", "read"],
  ["get_thread", "read"],
  ["get_selected_messages", "read"],
  ["show_in_mail", "organize"],
  ["get_top_senders", "read"],
  ["get_statistics", "read"],
  ["get_needs_response", "read"],
  ["get_awaiting_reply", "read"],
  ["list_mailboxes", "read"],
  ["create_mailbox", "organize"],
  ["rename_mailbox", "organize", { accountWide: true }],
  ["empty_mailbox", "delete"],
  ["import_mailbox", "settings", { global: true }],
  ["update_messages", "organize"],
  ["move_messages", "organize"],
  ["copy_messages", "organize"],
  ["archive_messages", "organize"],
  ["set_junk", "organize"],
  ["delete_messages", "delete"],
  ["save_attachments", "read"],
  ["export_messages", "read"],
  ["compose_message", "compose"],
  ["reply_message", "compose"],
  ["forward_message", "compose"],
  ["redirect_message", "compose"],
  ["list_outgoing_messages", "read"],
  ["update_outgoing_message", "compose"],
  ["send_draft", "compose"],
  ["list_rules", "read", { global: true }],
  ["create_rule", "settings", { global: true }],
  ["update_rule", "settings", { global: true }],
  ["delete_rule", "settings", { global: true, also: ["delete"] }],
  ["list_signatures", "read", { global: true }],
  ["save_signature", "settings", { global: true }],
  ["delete_signature", "settings", { global: true, also: ["delete"] }],
  ["run_mail_script", "script"],
].map(([name, cap, o = {}]) => ({ name, cap, also: [], ...o }));
const ALL_NAMES = TOOLS.map((t) => t.name);
const META = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

// Permission names (APPLE_MAIL_PERMISSIONS) → capabilities.
const PERM = {
  none: [],
  read: [],
  organize: ["organize"],
  draft: ["compose"],
  drafts: ["compose"],
  compose: ["compose"],
  send: ["send", "compose"],
  delete: ["delete"],
  settings: ["settings"],
  scripts: ["script"],
  all: ["organize", "compose", "send", "delete", "settings"],
};
const capsOf = (perms) =>
  new Set(
    perms
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .flatMap((p) => PERM[p]),
  );

/** The gating rule (src/tools/util.ts toolEnabled), stated independently. */
function expectedVisible(t, c) {
  const can = (cap) => cap === "read" || c.caps.has(cap);
  if (c.disabled?.includes(t.name)) return false;
  if (!can(t.cap) || !t.also.every(can)) return false;
  if (t.global && c.scoped && t.name !== "get_settings") return false;
  if (t.accountWide && c.addressLimit) return false;
  return true;
}

const MATRIX = [
  { name: "default (no settings)", env: {}, perms: "organize,draft" },
  {
    name: "APPLE_MAIL_READ_ONLY=true",
    env: { APPLE_MAIL_READ_ONLY: "true" },
    perms: "",
  },
  {
    name: "READ_ONLY=true wins over PERMISSIONS=all,scripts",
    env: {
      APPLE_MAIL_READ_ONLY: "true",
      APPLE_MAIL_PERMISSIONS: "all,scripts",
    },
    perms: "",
  },
  {
    name: "PERMISSIONS=none",
    env: { APPLE_MAIL_PERMISSIONS: "none" },
    perms: "",
  },
  {
    name: "PERMISSIONS=read",
    env: { APPLE_MAIL_PERMISSIONS: "read" },
    perms: "",
  },
  {
    name: "PERMISSIONS=organize",
    env: { APPLE_MAIL_PERMISSIONS: "organize" },
    perms: "organize",
  },
  {
    name: "PERMISSIONS=draft",
    env: { APPLE_MAIL_PERMISSIONS: "draft" },
    perms: "draft",
  },
  {
    name: "PERMISSIONS=drafts (alias)",
    env: { APPLE_MAIL_PERMISSIONS: "drafts" },
    perms: "draft",
  },
  {
    name: "PERMISSIONS=compose (alias)",
    env: { APPLE_MAIL_PERMISSIONS: "compose" },
    perms: "draft",
  },
  {
    name: "PERMISSIONS=send (includes draft)",
    env: { APPLE_MAIL_PERMISSIONS: "send" },
    perms: "send",
  },
  {
    name: "PERMISSIONS=delete",
    env: { APPLE_MAIL_PERMISSIONS: "delete" },
    perms: "delete",
  },
  {
    name: "PERMISSIONS=settings",
    env: { APPLE_MAIL_PERMISSIONS: "settings" },
    perms: "settings",
  },
  {
    name: "PERMISSIONS=settings,delete",
    env: { APPLE_MAIL_PERMISSIONS: "settings,delete" },
    perms: "settings,delete",
  },
  {
    name: "PERMISSIONS=all",
    env: { APPLE_MAIL_PERMISSIONS: "all" },
    perms: "all",
  },
  {
    name: "PERMISSIONS=all,scripts",
    env: { APPLE_MAIL_PERMISSIONS: "all,scripts" },
    perms: "all,scripts",
  },
  {
    name: "PERMISSIONS=scripts alone",
    env: { APPLE_MAIL_PERMISSIONS: "scripts" },
    perms: "scripts",
  },
  {
    name: "all + ACCOUNTS=Personal (account limit)",
    env: { APPLE_MAIL_PERMISSIONS: "all", APPLE_MAIL_ACCOUNTS: "Personal" },
    perms: "all",
    scoped: true,
  },
  {
    name: "all + ACCOUNTS=On My Mac (local only)",
    env: { APPLE_MAIL_PERMISSIONS: "all", APPLE_MAIL_ACCOUNTS: "On My Mac" },
    perms: "all",
    scoped: true,
  },
  {
    name: "all + ADDRESSES=pat@example.com (address limit)",
    env: {
      APPLE_MAIL_PERMISSIONS: "all",
      APPLE_MAIL_ADDRESSES: "pat@example.com",
    },
    perms: "all",
    scoped: true,
    addressLimit: true,
  },
  {
    name: "all + MAILBOXES=INBOX (mailbox limit)",
    env: { APPLE_MAIL_PERMISSIONS: "all", APPLE_MAIL_MAILBOXES: "INBOX" },
    perms: "all",
    scoped: true,
  },
  {
    name: "all + ALLOWED_RECIPIENTS (not a visibility limit)",
    env: {
      APPLE_MAIL_PERMISSIONS: "all",
      APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.org",
    },
    perms: "all",
  },
  {
    name: "all + DISABLED_TOOLS hides the named tools",
    env: {
      APPLE_MAIL_PERMISSIONS: "all",
      APPLE_MAIL_DISABLED_TOOLS:
        "export_messages, get_message_source,delete_messages\ncreate_rule",
    },
    perms: "all",
    disabled: [
      "export_messages",
      "get_message_source",
      "delete_messages",
      "create_rule",
    ],
  },
  {
    name: "READ_ONLY + DISABLED_TOOLS=save_attachments",
    env: {
      APPLE_MAIL_READ_ONLY: "true",
      APPLE_MAIL_DISABLED_TOOLS: "save_attachments",
    },
    perms: "",
    disabled: ["save_attachments"],
  },
];

for (const c of MATRIX) {
  test(`visibility matrix: ${c.name}`, () =>
    withServer({ env: c.env }, async (h) => {
      const caps = capsOf(c.perms);
      const want = TOOLS.filter((t) => expectedVisible(t, { ...c, caps })).map(
        (t) => t.name,
      );
      const got = await h.toolNames();
      const extra = got.filter((n) => !want.includes(n));
      const missing = want.filter((n) => !got.includes(n));
      assert.deepEqual(
        { extra, missing },
        { extra: [], missing: [] },
        `unexpected tools: ${extra.join(", ") || "-"}; missing: ${missing.join(", ") || "-"}`,
      );
      assert.deepEqual(
        got,
        want,
        "tools/list order follows registration order",
      );
    }));
}

test("all,scripts exposes exactly the 47 tools, each once", () =>
  withServer({ env: { APPLE_MAIL_PERMISSIONS: "all,scripts" } }, async (h) => {
    const got = await h.toolNames();
    assert.equal(got.length, 47);
    assert.equal(new Set(got).size, 47, "no duplicate tool names");
    assert.deepEqual([...got].sort(), [...ALL_NAMES].sort());
  }));

// ------------------------------------------------------------------ permission table
const ADDS = {
  organize: [
    "update_messages",
    "move_messages",
    "copy_messages",
    "archive_messages",
    "set_junk",
    "create_mailbox",
    "rename_mailbox",
    "show_in_mail",
  ],
  draft: [
    "compose_message",
    "reply_message",
    "forward_message",
    "redirect_message",
    "update_outgoing_message",
    "send_draft",
  ],
  delete: ["delete_messages", "empty_mailbox"],
  settings: [
    "update_settings",
    "update_account",
    "create_rule",
    "update_rule",
    "save_signature",
    "import_mailbox",
  ],
  scripts: ["run_mail_script"],
};

async function namesFor(env) {
  return withServer({ env }, async (h) => new Set(await h.toolNames()));
}
const minus = (a, b) => [...a].filter((x) => !b.has(x)).sort();

test("read-only exposes exactly the 22 reading tools", async () => {
  const ro = await namesFor({ APPLE_MAIL_PERMISSIONS: "none" });
  assert.deepEqual(
    [...ro].sort(),
    TOOLS.filter((t) => t.cap === "read")
      .map((t) => t.name)
      .sort(),
  );
  assert.equal(ro.size, 22);
});

for (const [perm, tools] of Object.entries(ADDS)) {
  test(`permission "${perm}" adds exactly ${tools.length} tool(s) over read-only`, async () => {
    const base = await namesFor({ APPLE_MAIL_PERMISSIONS: "none" });
    const withPerm = await namesFor({ APPLE_MAIL_PERMISSIONS: perm });
    assert.deepEqual(minus(withPerm, base), [...tools].sort());
    assert.deepEqual(
      minus(base, withPerm),
      [],
      "a permission never hides reading tools",
    );
  });
}

test('"send" adds no tools over "draft" (only the send action)', async () => {
  const draft = await namesFor({ APPLE_MAIL_PERMISSIONS: "draft" });
  const send = await namesFor({ APPLE_MAIL_PERMISSIONS: "send" });
  assert.deepEqual([...send].sort(), [...draft].sort());
});

test("delete_rule and delete_signature need settings AND delete", async () => {
  const s = await namesFor({ APPLE_MAIL_PERMISSIONS: "settings" });
  const d = await namesFor({ APPLE_MAIL_PERMISSIONS: "delete" });
  const sd = await namesFor({ APPLE_MAIL_PERMISSIONS: "settings,delete" });
  for (const n of ["delete_rule", "delete_signature"]) {
    assert.ok(!s.has(n), `${n} hidden with settings only`);
    assert.ok(!d.has(n), `${n} hidden with delete only`);
    assert.ok(sd.has(n), `${n} visible with settings,delete`);
  }
});

test('"all" is everything except scripts', async () => {
  const all = await namesFor({ APPLE_MAIL_PERMISSIONS: "all" });
  assert.deepEqual(minus(new Set(ALL_NAMES), all), ["run_mail_script"]);
});

test("while accounts are limited, every-account tools are hidden but get_settings stays", async () => {
  const names = await namesFor({
    APPLE_MAIL_PERMISSIONS: "all",
    APPLE_MAIL_ACCOUNTS: "Work",
  });
  for (const n of [
    "list_rules",
    "create_rule",
    "update_rule",
    "delete_rule",
    "list_signatures",
    "save_signature",
    "delete_signature",
    "update_settings",
    "import_mailbox",
  ])
    assert.ok(!names.has(n), `${n} hidden`);
  assert.ok(names.has("get_settings"), "get_settings stays");
  // Per-account tools are unaffected by an account limit.
  for (const n of [
    "update_account",
    "rename_mailbox",
    "empty_mailbox",
    "compose_message",
  ])
    assert.ok(names.has(n), `${n} visible`);
});

test("while addresses are limited, renaming folders and account settings are hidden too", async () => {
  const names = await namesFor({
    APPLE_MAIL_PERMISSIONS: "all",
    APPLE_MAIL_ADDRESSES: "*@example.com, !sales@example.com",
  });
  for (const n of [
    "rename_mailbox",
    "update_account",
    "create_rule",
    "save_signature",
  ])
    assert.ok(!names.has(n), `${n} hidden`);
  for (const n of [
    "create_mailbox",
    "empty_mailbox",
    "delete_messages",
    "get_settings",
  ])
    assert.ok(names.has(n), `${n} stays visible`);
});

test("DISABLED_TOOLS with a misspelled tool name is refused at startup (fail-closed)", async () => {
  // README › Security: "Typos and invalid values stop the server instead of falling
  // back to wider access." A typo here would leave delete_messages visible.
  let h;
  try {
    h = await start({
      world: standardWorld(),
      env: {
        APPLE_MAIL_PERMISSIONS: "all",
        APPLE_MAIL_DISABLED_TOOLS: "delete_mesages",
      },
    });
  } catch (e) {
    assert.match(String(e.message), /DISABLED_TOOLS|delete_mesages/);
    return;
  }
  const visible = (await h.toolNames()).includes("delete_messages");
  await h.close();
  assert.fail(
    `server started with an unknown tool name in APPLE_MAIL_DISABLED_TOOLS (delete_messages still visible: ${visible})`,
  );
});

test("DISABLED_TOOLS naming a tool that doesn't exist is refused and names it", async () => {
  await assert.rejects(
    start({
      world: standardWorld(),
      env: {
        APPLE_MAIL_PERMISSIONS: "all",
        APPLE_MAIL_DISABLED_TOOLS: "send_fax",
      },
    }),
    /APPLE_MAIL_DISABLED_TOOLS: unknown tool name\(s\): send_fax/,
  );
});

// ------------------------------------------------------------------ schemas & annotations
const SEND_CAPABLE = new Set([
  "compose_message",
  "reply_message",
  "forward_message",
  "redirect_message",
  "update_outgoing_message",
  "send_draft",
]);
// Read-capability tools that still write something (files on disk, or trigger fetching).
const READ_BUT_NOT_READONLY = new Set([
  "check_mail",
  "save_attachments",
  "export_messages",
]);

test("every tool's annotations and input schema match its capability (all,scripts)", (t) =>
  withServer({ env: { APPLE_MAIL_PERMISSIONS: "all,scripts" } }, async (h) => {
    const tools = await h.tools();
    assert.equal(tools.length, 47);
    for (const tool of tools)
      await t.test(tool.name, () => {
        const m = META[tool.name];
        assert.ok(m, `unknown tool ${tool.name}`);
        const a = tool.annotations ?? {};
        assert.equal(typeof tool.title, "string");
        assert.ok(
          tool.title.length > 0 && tool.description.length > 20,
          "title and description",
        );
        // readOnlyHint: true exactly for reading tools that write nothing.
        assert.equal(
          a.readOnlyHint,
          m.cap === "read" && !READ_BUT_NOT_READONLY.has(tool.name),
          "readOnlyHint",
        );
        // destructiveHint: tools that need the delete (or scripts) permission.
        const destructive =
          m.cap === "delete" || m.cap === "script" || m.also.includes("delete");
        assert.equal(!!a.destructiveHint, destructive, "destructiveHint");
        // openWorldHint: mail can leave the Mac (send allowed here) or Mail fetches.
        assert.equal(
          !!a.openWorldHint,
          SEND_CAPABLE.has(tool.name) || tool.name === "check_mail",
          "openWorldHint",
        );
        // inputSchema is a JSON Schema object whose required keys exist.
        const s = tool.inputSchema;
        assert.equal(s.type, "object");
        assert.equal(typeof s.properties, "object");
        assert.ok(!Array.isArray(s.properties));
        for (const r of s.required ?? [])
          assert.ok(r in s.properties, `required "${r}" is a property`);
        for (const [k, p] of Object.entries(s.properties))
          assert.equal(typeof p, "object", `property ${k} has a schema`);
      });
  }));

test("empty_mailbox: title, schema {account, mailbox}, says Trash can't be erased", () =>
  withServer({ env: { APPLE_MAIL_PERMISSIONS: "delete" } }, async (h) => {
    const t = (await h.tools()).find((x) => x.name === "empty_mailbox");
    assert.equal(t.title, "Empty mailbox");
    assert.deepEqual(Object.keys(t.inputSchema.properties).sort(), [
      "account",
      "mailbox",
    ]);
    assert.deepEqual(t.inputSchema.required, ["mailbox"]);
    assert.match(t.description, /to Trash/);
    assert.match(t.description, /already in Trash can't be erased by script/);
    assert.match(t.description, /confirms in a popup/);
  }));

test("with send off, the writing tools are not open-world", () =>
  withServer({ env: { APPLE_MAIL_PERMISSIONS: "draft" } }, async (h) => {
    const tools = await h.tools();
    for (const n of SEND_CAPABLE) {
      const t = tools.find((x) => x.name === n);
      assert.equal(t.annotations.openWorldHint, false, n);
      assert.equal(t.annotations.readOnlyHint, false, n);
    }
  }));

test("delete_rule and delete_signature are destructive; the other rule/signature tools are not", () =>
  withServer({ env: { APPLE_MAIL_PERMISSIONS: "all" } }, async (h) => {
    const ann = Object.fromEntries(
      (await h.tools()).map((t) => [t.name, t.annotations]),
    );
    for (const n of ["delete_rule", "delete_signature"]) {
      assert.equal(ann[n].destructiveHint, true, n);
      assert.equal(ann[n].readOnlyHint, false, n);
    }
    for (const n of [
      "create_rule",
      "update_rule",
      "save_signature",
      "update_settings",
    ]) {
      assert.equal(ann[n].destructiveHint, false, n);
      assert.equal(ann[n].readOnlyHint, false, n);
      assert.equal(ann[n].openWorldHint, false, n);
    }
  }));

const enumOf = (tools, tool, prop) =>
  tools.find((t) => t.name === tool).inputSchema.properties[prop]?.enum;

const ACTION_ENUMS = [
  ["compose_message", "action", ["draft", "open"], ["draft", "send", "open"]],
  ["reply_message", "action", ["draft", "open"], ["draft", "send", "open"]],
  ["forward_message", "action", ["draft", "open"], ["draft", "send", "open"]],
  ["redirect_message", "action", ["open"], ["open", "send"]],
  ["send_draft", "action", ["open"], ["send", "open"]],
  [
    "update_outgoing_message",
    "then",
    ["keep_open", "draft", "close"],
    ["keep_open", "draft", "close", "send"],
  ],
];

test("send appears in the action enums only when send is allowed", async (t) => {
  const draftTools = await withServer(
    { env: { APPLE_MAIL_PERMISSIONS: "draft" } },
    (h) => h.tools(),
  );
  const sendTools = await withServer(
    { env: { APPLE_MAIL_PERMISSIONS: "send" } },
    (h) => h.tools(),
  );
  for (const [tool, prop, without, withSend] of ACTION_ENUMS)
    await t.test(`${tool}.${prop}`, () => {
      assert.deepEqual(enumOf(draftTools, tool, prop), without);
      assert.deepEqual(enumOf(sendTools, tool, prop), withSend);
    });
});

test("descriptions only promise sending when send is allowed", async () => {
  const off = await withServer(
    { env: { APPLE_MAIL_PERMISSIONS: "draft" } },
    (h) => h.tools(),
  );
  const on = await withServer(
    { env: { APPLE_MAIL_PERMISSIONS: "send" } },
    (h) => h.tools(),
  );
  const get = (tools, n) => tools.find((t) => t.name === n);
  assert.match(
    get(off, "compose_message").inputSchema.properties.action.description,
    /Sending is disabled/,
  );
  assert.doesNotMatch(
    get(on, "compose_message").inputSchema.properties.action.description,
    /Sending is disabled/,
  );
  assert.doesNotMatch(
    get(off, "compose_message").description,
    /confirm every send/,
  );
  assert.match(
    get(on, "compose_message").description,
    /confirm every send in a popup/,
  );
  assert.equal(get(off, "send_draft").title, "Reopen a saved draft");
  assert.equal(get(on, "send_draft").title, "Send or reopen a saved draft");
  assert.doesNotMatch(
    get(off, "update_outgoing_message").description,
    /or send it/,
  );
  assert.match(get(on, "update_outgoing_message").description, /or send it/);
});

test("get_message offers mark_read only with organize", async () => {
  for (const [perms, has] of [
    ["none", false],
    ["draft", false],
    ["organize", true],
    ["all", true],
  ]) {
    const tools = await withServer(
      { env: { APPLE_MAIL_PERMISSIONS: perms } },
      (h) => h.tools(),
    );
    const props = tools.find((t) => t.name === "get_message").inputSchema
      .properties;
    assert.equal("mark_read" in props, has, `PERMISSIONS=${perms}`);
  }
});

test("schemas mark the essential arguments as required", () =>
  withServer({ env: { APPLE_MAIL_PERMISSIONS: "all" } }, async (h) => {
    const tools = await h.tools();
    const req = (n) =>
      [...(tools.find((t) => t.name === n).inputSchema.required ?? [])].sort();
    assert.deepEqual(req("get_message"), ["message"]);
    assert.deepEqual(req("reply_message"), ["body", "message"]);
    assert.deepEqual(req("redirect_message"), ["message", "to"]);
    assert.deepEqual(req("move_messages"), ["to_mailbox"]);
    assert.deepEqual(req("create_rule"), ["conditions", "name"]);
    assert.deepEqual(req("compose_message"), []);
  }));

// ------------------------------------------------------------------ Mail preferences
test("get_settings reports header_detail; update_settings cannot change it", () =>
  withServer({ env: { APPLE_MAIL_PERMISSIONS: "settings" } }, async (h) => {
    const s = await h.ok("get_settings", {});
    assert.equal(s.header_detail, "default");
    h.world.settings.headerDetail = "all";
    assert.equal(
      (await h.ok("get_settings", {})).header_detail,
      "all",
      "read from Mail each time",
    );
    const upd = (await h.tools()).find((t) => t.name === "update_settings");
    assert.ok(
      !("header_detail" in upd.inputSchema.properties),
      "not in the schema",
    );
    // An unknown key is dropped by validation: nothing left to change.
    const t = await h.fail("update_settings", { header_detail: "custom" });
    assert.match(t, /Pass at least one setting to change/);
    // Mixed with a real setting, only the real one changes.
    const r = await h.ok("update_settings", {
      header_detail: "custom",
      always_cc_myself: true,
    });
    assert.deepEqual(
      r.updated,
      ["always_cc_myself"],
      "reported under the argument name",
    );
    assert.equal(h.world.settings.headerDetail, "all");
    assert.equal(h.world.settings.alwaysCcMyself, true);
  }));

// ------------------------------------------------------------------ validation
const composeCalls = (w) =>
  w.calls.filter((c) =>
    /^(compose|send$|redirect$|reply$|forward$)/.test(c.cmd),
  );

test("send actions are rejected by validation when send is off, and nothing is written", (t) =>
  withServer({ env: {} }, async (h) => {
    const inbox = await h.ok("list_messages", { account: "Personal" });
    const msg = ref(inbox.messages[0]);
    const cases = [
      [
        "compose_message",
        { to: ["a@example.org"], subject: "x", body: "y", action: "send" },
        /"draft"\|"open"/,
      ],
      [
        "reply_message",
        { message: msg, body: "y", action: "send" },
        /"draft"\|"open"/,
      ],
      [
        "forward_message",
        { message: msg, to: ["a@example.org"], action: "send" },
        /"draft"\|"open"/,
      ],
      [
        "redirect_message",
        { message: msg, to: ["a@example.org"], action: "send" },
        /"open"/,
      ],
      ["send_draft", { message: msg, action: "send" }, /"open"/],
      [
        "update_outgoing_message",
        { outgoing_id: 1, then: "send" },
        /"keep_open"\|"draft"\|"close"/,
      ],
    ];
    for (const [tool, args, expected] of cases)
      await t.test(tool, async () => {
        const r = await h.call(tool, args);
        assert.equal(r.error, true);
        assert.equal(
          r.raw.isError,
          true,
          "validation failure is a tool error result",
        );
        assert.match(r.text, /Input validation error/);
        assert.match(r.text, expected);
      });
    assert.deepEqual(h.world.sent, []);
    assert.deepEqual(composeCalls(h.world), []);
    assert.deepEqual(h.popups, []);
  }));

test("an action outside the enum is rejected even when send is on", () =>
  withServer({ env: { APPLE_MAIL_PERMISSIONS: "all" } }, async (h) => {
    const r = await h.call("compose_message", {
      to: ["a@example.org"],
      action: "publish",
    });
    assert.equal(r.error, true);
    assert.match(r.text, /Input validation error.*action/s);
    assert.deepEqual(composeCalls(h.world), []);
  }));

test("wrong argument types are rejected before Mail is touched", () =>
  withServer({ env: {} }, async (h) => {
    const before = h.mail.scripts.length;
    for (const [tool, args] of [
      ["list_messages", { limit: "ten" }],
      [
        "get_message",
        { message: { account: "Personal", mailbox: "INBOX", id: "1" } },
      ],
      ["get_message", {}],
      ["update_messages", { messages: [], read: true }],
      ["create_mailbox", { path: "" }],
    ]) {
      const r = await h.call(tool, args);
      assert.equal(r.error, true, tool);
      assert.match(r.text, /Input validation error/, tool);
    }
    assert.equal(h.mail.scripts.length, before, "no script ran");
  }));

// ------------------------------------------------------------------ hidden tools
const HIDDEN_CALLS = [
  [
    "default: delete_messages",
    {},
    "delete_messages",
    (w) => ({ messages: [ref(w)] }),
  ],
  [
    "all: run_mail_script",
    { APPLE_MAIL_PERMISSIONS: "all" },
    "run_mail_script",
    () => ({ language: "javascript", script: "1" }),
  ],
  [
    "read-only: compose_message",
    { APPLE_MAIL_READ_ONLY: "true" },
    "compose_message",
    () => ({ to: ["a@example.org"] }),
  ],
  [
    "account limit: create_rule",
    { APPLE_MAIL_PERMISSIONS: "all", APPLE_MAIL_ACCOUNTS: "Personal" },
    "create_rule",
    () => ({ name: "r", conditions: [{ field: "from", value: "x" }] }),
  ],
  [
    "address limit: rename_mailbox",
    { APPLE_MAIL_PERMISSIONS: "all", APPLE_MAIL_ADDRESSES: "pat@example.com" },
    "rename_mailbox",
    () => ({ account: "Personal", mailbox: "Archive", new_name: "Old" }),
  ],
  [
    "disabled: export_messages",
    { APPLE_MAIL_DISABLED_TOOLS: "export_messages" },
    "export_messages",
    (w) => ({ messages: [ref(w)], format: "eml" }),
  ],
  [
    "no delete: empty_mailbox",
    {
      APPLE_MAIL_PERMISSIONS: "organize,settings",
    },
    "empty_mailbox",
    () => ({ account: "Personal", mailbox: "Clients/Acme" }),
  ],
  [
    "no delete: delete_signature",
    { APPLE_MAIL_PERMISSIONS: "settings" },
    "delete_signature",
    () => ({ name: "Work sig" }),
  ],
];

for (const [label, env, tool, args] of HIDDEN_CALLS)
  test(`calling a hidden tool fails with "not found" (${label})`, () =>
    withServer({ env }, async (h) => {
      const inbox = await h.ok("list_messages", { account: "Personal" });
      const scripts = h.mail.scripts.length;
      const calls = h.world.calls.length;
      await assert.rejects(h.call(tool, args(inbox.messages[0])), /not found/i);
      assert.equal(h.mail.scripts.length, scripts, "no script ran");
      assert.equal(h.world.calls.length, calls, "Mail received no command");
      assert.ok(!(await h.toolNames()).includes(tool));
    }));

test("hidden tools stay hidden on the legacy protocol era too", () =>
  withServer({ env: {}, legacy: true }, async (h) => {
    assert.ok(!(await h.toolNames()).includes("delete_messages"));
    await assert.rejects(
      h.call("delete_messages", { messages: [{ id: 1 }] }),
      /not found/i,
    );
  }));

// ------------------------------------------------------------------ defence in depth
const RULE = {
  name: "Auto",
  conditions: [{ field: "from", value: "boss@work.example" }],
};

const RULE_REFUSALS = [
  [
    "forward_to",
    { forward_to: "fwd@example.org" },
    /rules that forward mail.*add "send" to APPLE_MAIL_PERMISSIONS/,
  ],
  [
    "redirect_to",
    { redirect_to: "fwd@example.org" },
    /rules that redirect mail.*add "send"/,
  ],
  ["reply_text", { reply_text: "Away" }, /rules that reply mail.*add "send"/],
  [
    "forward_to + reply_text",
    { forward_to: "fwd@example.org", reply_text: "Away" },
    /rules that forward\/reply mail/,
  ],
  [
    "delete",
    { delete: true },
    /rules that delete messages.*add "delete" to APPLE_MAIL_PERMISSIONS/,
  ],
];

test("create_rule refuses rule actions whose permission is off (organize,settings)", (t) =>
  withServer(
    { env: { APPLE_MAIL_PERMISSIONS: "organize,settings" } },
    async (h) => {
      for (const [label, extra, msg] of RULE_REFUSALS)
        await t.test(label, async () => {
          const text = await h.fail("create_rule", { ...RULE, ...extra });
          assert.match(text, /^Not allowed: /);
          assert.match(text, msg);
          assert.deepEqual(h.world.rules, [], "no rule created");
        });
      // Clearing an auto-forward ('' = off) is not sending: allowed.
      const ok = await h.ok("create_rule", { ...RULE, forward_to: "" });
      assert.equal(ok.created, "Auto");
    },
  ));

test("update_rule cannot switch on auto-forwarding without send", () =>
  withServer(
    {
      world: standardWorld({ rules: [{ name: "Auto" }] }),
      env: { APPLE_MAIL_PERMISSIONS: "organize,settings" },
    },
    async (h) => {
      const t = await h.fail("update_rule", {
        name: "Auto",
        forward_to: "fwd@example.org",
      });
      assert.match(t, /Not allowed: rules that forward mail/);
      assert.ok(!h.world.rules[0].forwardMessage, "rule unchanged");
    },
  ));

test("rule forward targets must be allowed recipients", () =>
  withServer(
    {
      env: {
        APPLE_MAIL_PERMISSIONS: "all",
        APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.org",
      },
    },
    async (h) => {
      const t = await h.fail("create_rule", {
        ...RULE,
        forward_to: "out@elsewhere.example",
      });
      assert.match(
        t,
        /out@elsewhere\.example is outside the recipients this server may send to/,
      );
      assert.deepEqual(h.world.rules, []);
      const ok = await h.ok("create_rule", {
        ...RULE,
        forward_to: "in@example.org",
      });
      assert.equal(ok.created, "Auto");
    },
  ));

test("emptying Trash is refused (in every form) and leaves Trash untouched", (t) =>
  withServer({ env: { APPLE_MAIL_PERMISSIONS: "all" } }, async (h) => {
    // Put something in Work's Trash so there is something to protect.
    await h.ok("delete_messages", {
      messages: [
        ref((await h.ok("list_messages", { account: "Work" })).messages[0]),
      ],
    });
    const trashed = h.world.account("Work").special.trash.messages.length;
    assert.equal(trashed, 1);
    for (const [label, args] of [
      ["account trash alias", { account: "Work", mailbox: "trash" }],
      ["account trash by name", { account: "Work", mailbox: "Deleted Items" }],
      ["unified trash alias", { mailbox: "trash" }],
    ])
      await t.test(label, async () => {
        const text = await h.fail("empty_mailbox", args);
        assert.equal(
          text,
          "Mail can't erase messages already in Trash by script. The user can choose Mailbox › Erase Deleted Items in Mail, or set the account's empty_trash_frequency (update_account).",
        );
      });
    assert.equal(
      h.world.account("Work").special.trash.messages.length,
      trashed,
    );
  }));

// ------------------------------------------------------------------ compose windows can be followed up
test("action open returns the compose window's outgoing_id, which list_outgoing_messages lists", (t) =>
  withServer({ env: { APPLE_MAIL_PERMISSIONS: "draft" } }, async (h) => {
    const inbox = await h.ok("list_messages", { account: "Personal" });
    const msg = ref(
      inbox.messages.find((m) => m.subject === "Lunch on Friday?"),
    );
    const cases = [
      [
        "compose_message",
        {
          to: ["x@example.org"],
          subject: "Open me",
          body: "b",
          action: "open",
        },
        "Open me",
      ],
      [
        "reply_message",
        { message: msg, body: "b", action: "open" },
        "Re: Lunch on Friday?",
      ],
      [
        "forward_message",
        { message: msg, to: ["z@example.org"], action: "open" },
        "Fwd: Lunch on Friday?",
      ],
    ];
    const ids = [];
    for (const [tool, args, subject] of cases)
      await t.test(tool, async () => {
        const r = await h.ok(tool, args);
        assert.equal(r.status, "open_in_compose_window");
        assert.equal(typeof r.outgoing_id, "number");
        assert.ok(!ids.includes(r.outgoing_id), "each window has its own id");
        ids.push(r.outgoing_id);
        const { outgoing } = await h.ok("list_outgoing_messages", {});
        const w = outgoing.find((o) => o.outgoing_id === r.outgoing_id);
        assert.ok(w, `window ${r.outgoing_id} listed`);
        assert.equal(w.subject, subject);
        assert.equal(w.visible, true);
      });
    // The id is usable directly: edit and save the first window as a draft.
    const saved = await h.ok("update_outgoing_message", {
      outgoing_id: ids[0],
      subject: "Edited",
      then: "draft",
    });
    assert.equal(saved.status, "saved_to_drafts");
    const left = (await h.ok("list_outgoing_messages", {})).outgoing.map(
      (o) => o.outgoing_id,
    );
    assert.deepEqual(left.sort(), ids.slice(1).sort());
    assert.equal(h.world.find("Edited").length, 1, "the edited draft exists");
  }));

test("drafts and sends close their window: no outgoing_id, nothing left open", () =>
  withServer(
    { env: { APPLE_MAIL_PERMISSIONS: "send", APPLE_MAIL_CONFIRM: "none" } },
    async (h) => {
      const d = await h.ok("compose_message", {
        to: ["x@example.org"],
        subject: "D",
        body: "b",
      });
      const s = await h.ok("compose_message", {
        to: ["x@example.org"],
        subject: "S",
        body: "b",
        action: "send",
      });
      assert.equal(d.status, "saved_to_drafts");
      assert.equal(s.status, "sent");
      assert.ok(!("outgoing_id" in d) && !("outgoing_id" in s));
      assert.deepEqual((await h.ok("list_outgoing_messages", {})).outgoing, []);
    },
  ));
