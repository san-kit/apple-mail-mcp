// Signatures, Mail preferences, account settings, import_mailbox and run_mail_script.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { start, standardWorld, tmp } from "../helpers/harness.mjs";
import { callsOf, withMail } from "./d-util.mjs";

const SET = { APPLE_MAIL_PERMISSIONS: "organize,draft,settings" };
const SET_DEL = { APPLE_MAIL_PERMISSIONS: "organize,draft,settings,delete" };
const SCRIPTS = { APPLE_MAIL_PERMISSIONS: "scripts" };

// ---------------------------------------------------------------- signatures

test("list_signatures lists names and text; no default when Mail says None", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("list_signatures", {});
    assert.deepEqual(r, {
      signatures: [{ name: "Work sig", content: "-- \nPat Example" }],
      default: null,
    });
    const short = await h.ok("list_signatures", { include_content: false });
    assert.deepEqual(short.signatures, [{ name: "Work sig" }]);
  });
});

test("save_signature creates a signature and can make it the default", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const r = await h.ok("save_signature", {
      name: "Short",
      content: "Pat",
      make_default: true,
    });
    assert.deepEqual(r, {
      name: "Short",
      created: true,
      updated: false,
      is_default: true,
    });
    assert.deepEqual(
      h.world.signatures.map((s) => [s.name, s.content]),
      [
        ["Work sig", "-- \nPat Example"],
        ["Short", "Pat"],
      ],
    );
    assert.equal(h.world.selectedSignature, "Short");
    assert.equal((await h.ok("list_signatures", {})).default, "Short");
  });
});

test("save_signature with an existing name replaces its text (no second signature)", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const r = await h.ok("save_signature", {
      name: "Work sig",
      content: "-- \nPat, Work",
    });
    assert.deepEqual(r, {
      name: "Work sig",
      created: false,
      updated: true,
      is_default: false,
    });
    assert.equal(h.world.signatures.length, 1);
    assert.equal(h.world.signatures[0].content, "-- \nPat, Work");
    assert.equal(h.world.selectedSignature, "None", "default unchanged");
  });
});

test("delete_signature deletes after the popup", async () => {
  await withMail({ world: standardWorld(), env: SET_DEL }, async (h) => {
    const r = await h.ok("delete_signature", { name: "Work sig" });
    assert.deepEqual(r, { deleted: true, name: "Work sig" });
    assert.equal(h.popups[0], 'Delete the signature "Work sig"?');
    assert.deepEqual(h.world.signatures, []);
  });
});

test("delete_signature declined keeps it", async () => {
  await withMail(
    { world: standardWorld(), env: SET_DEL, answer: "decline" },
    async (h) => {
      const r = await h.ok("delete_signature", { name: "Work sig" });
      assert.deepEqual(r, { status: "cancelled_by_user" });
      assert.equal(h.world.signatures.length, 1);
      assert.equal(callsOf(h, "delete").length, 0);
    },
  );
});

test("delete_signature of an unknown signature fails", async () => {
  await withMail({ world: standardWorld(), env: SET_DEL }, async (h) => {
    const err = await h.fail("delete_signature", { name: "Nope" });
    assert.match(err, /No signature named "Nope"/);
    assert.equal(h.world.signatures.length, 1);
  });
});

test("signature tools: save needs settings, delete needs settings and delete, both hidden under limits", async (t) => {
  const cases = [
    [
      "default",
      {},
      { save_signature: false, delete_signature: false, list_signatures: true },
    ],
    [
      "settings",
      SET,
      { save_signature: true, delete_signature: false, list_signatures: true },
    ],
    [
      "settings,delete",
      SET_DEL,
      { save_signature: true, delete_signature: true, list_signatures: true },
    ],
    [
      "all + mailbox limit",
      { APPLE_MAIL_PERMISSIONS: "all", APPLE_MAIL_MAILBOXES: "inbox" },
      {
        save_signature: false,
        delete_signature: false,
        list_signatures: false,
      },
    ],
  ];
  for (const [label, env, expected] of cases)
    await t.test(label, async () => {
      await withMail({ world: standardWorld(), env }, async (h) => {
        const names = await h.toolNames();
        for (const [tool, shown] of Object.entries(expected))
          assert.equal(names.includes(tool), shown, tool);
      });
    });
});

// ---------------------------------------------------------------- get_settings / update_settings

test("get_settings returns Mail's preferences under snake_case names", async () => {
  const w = standardWorld({
    settings: { fetchInterval: 15, levelTwoQuotingColor: "orange" },
  });
  w.selectedSignature = "Work sig";
  await withMail({ world: w }, async (h) => {
    const r = await h.ok("get_settings", {});
    assert.equal(r.application_version, "16.0");
    assert.equal(r.fetch_interval, 15);
    assert.equal(r.level_two_quoting_color, "orange");
    assert.equal(r.default_message_format, "rich format");
    assert.equal(r.selected_signature, "Work sig");
    assert.equal(r.use_fixed_width_font, false);
    for (const k of [
      "always_bcc_myself",
      "always_cc_myself",
      "check_spelling_while_typing",
      "choose_signature_when_composing",
      "color_quoted_text",
      "default_message_format",
      "download_html_attachments",
      "expand_group_addresses",
      "fetch_interval",
      "fetches_automatically",
      "fixed_width_font",
      "fixed_width_font_size",
      "highlight_selected_conversation",
      "include_all_original_message_text",
      "level_one_quoting_color",
      "level_two_quoting_color",
      "level_three_quoting_color",
      "message_font",
      "message_font_size",
      "message_list_font",
      "message_list_font_size",
      "new_mail_sound",
      "quote_original_message",
      "same_reply_format",
      "should_play_other_mail_sounds",
      "use_address_completion",
      "use_fixed_width_font",
      "header_detail",
    ])
      assert.notEqual(r[k], null, `${k} reported`);
  });
});

test("get_settings reports Mail's header detail setting", async (t) => {
  for (const [label, spec, expected] of [
    ["simulation default", {}, "default"],
    ["all headers", { settings: { headerDetail: "all" } }, "all"],
  ])
    await t.test(label, async () => {
      await withMail({ world: standardWorld(spec) }, async (h) => {
        assert.equal((await h.ok("get_settings", {})).header_detail, expected);
      });
    });
});

test("header_detail is read-only: update_settings doesn't accept it", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const tool = (await h.tools()).find((x) => x.name === "update_settings");
    assert.ok(!("header_detail" in tool.inputSchema.properties));
    const r = await h.call("update_settings", { header_detail: "all" });
    assert.equal(r.error, true, r.text);
    assert.equal(h.world.settings.headerDetail, "default");
  });
});

test("update_settings changes each kind of preference", async (t) => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const cases = [
      ["always_bcc_myself", true, "alwaysBccMyself"],
      ["default_message_format", "plain format", "defaultMessageFormat"],
      ["fetch_interval", 5, "fetchInterval"],
      ["message_font_size", 14, "messageFontSize"],
      ["message_font", "Menlo", "messageFont"],
      ["level_one_quoting_color", "purple", "levelOneQuotingColor"],
      ["new_mail_sound", "None", "newMailSound"],
      [
        "include_all_original_message_text",
        false,
        "includeAllOriginalMessageText",
      ],
    ];
    for (const [field, value, prop] of cases)
      await t.test(`${field} = ${JSON.stringify(value)}`, async () => {
        const r = await h.ok("update_settings", { [field]: value });
        assert.deepEqual(r, { updated: [field], errors: {} });
        assert.equal(h.world.settings[prop], value);
        assert.equal((await h.ok("get_settings", {}))[field], value);
      });
    await t.test("selected_signature sets the default signature", async () => {
      const r = await h.ok("update_settings", {
        selected_signature: "Work sig",
      });
      assert.deepEqual(r.updated, ["selected_signature"]);
      assert.equal(h.world.selectedSignature, "Work sig");
    });
  });
});

test("update_settings changes several preferences in one call", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const r = await h.ok("update_settings", {
      always_cc_myself: true,
      fetches_automatically: false,
      quote_original_message: false,
    });
    assert.deepEqual(r.updated.sort(), [
      "always_cc_myself",
      "fetches_automatically",
      "quote_original_message",
    ]);
    assert.equal(h.world.settings.alwaysCcMyself, true);
    assert.equal(h.world.settings.fetchesAutomatically, false);
    assert.equal(h.world.settings.quoteOriginalMessage, false);
  });
});

test("update_settings with nothing to change is refused without asking Mail", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const scripts = h.mail.scripts.length;
    const err = await h.fail("update_settings", {});
    assert.match(err, /Pass at least one setting to change/);
    assert.equal(h.mail.scripts.length, scripts);
  });
});

test("update_settings rejects values outside the allowed ones", async (t) => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    for (const args of [
      { default_message_format: "html" },
      { level_one_quoting_color: "pink" },
      { message_font_size: 200 },
    ])
      await t.test(JSON.stringify(args), async () => {
        const r = await h.call("update_settings", args);
        assert.equal(r.error, true);
      });
    assert.equal(h.world.settings.defaultMessageFormat, "rich format");
    assert.equal(h.world.settings.messageFontSize, 13);
  });
});

test("update_settings is hidden without settings and while accounts are limited; get_settings stays", async (t) => {
  for (const [label, env] of [
    ["default", {}],
    [
      "accounts limited",
      { APPLE_MAIL_PERMISSIONS: "all", APPLE_MAIL_ACCOUNTS: "Work" },
    ],
  ])
    await t.test(label, async () => {
      await withMail({ world: standardWorld(), env }, async (h) => {
        const names = await h.toolNames();
        assert.ok(!names.includes("update_settings"));
        assert.ok(names.includes("get_settings"));
      });
    });
});

// ---------------------------------------------------------------- update_account

test("update_account changes the given account fields", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const r = await h.ok("update_account", {
      account: "Work",
      full_name: "Pat E.",
      email_addresses: ["pat@work.example", "p.example@work.example"],
      empty_trash_frequency: 7,
      store_drafts_on_server: false,
      message_caching: "only messages I have read",
      include_when_getting_new_mail: false,
    });
    assert.equal(r.account, "Work");
    // Work is an Exchange-style account (type "unknown"): it has no IMAP settings.
    assert.deepEqual(Object.keys(r.errors).sort(), ["message_caching", "store_drafts_on_server"]);
    assert.match(r.errors.message_caching, /^Only IMAP and iCloud accounts have this setting \(this account is unknown\)\.$/);
    assert.deepEqual(r.updated.sort(), [
      "email_addresses",
      "empty_trash_frequency",
      "full_name",
      "include_when_getting_new_mail",
    ]);
    const acc = h.world.account("Work");
    assert.equal(acc.fullName, "Pat E.");
    assert.deepEqual(
      [...acc.emails],
      ["pat@work.example", "p.example@work.example"],
    );
    assert.equal(acc.props.emptyTrashFrequency, 7);
    assert.notEqual(acc.props.storeDraftsOnServer, false, "IMAP setting left alone");
    assert.notEqual(acc.props.messageCaching, "only messages I have read");
    assert.equal(acc.props.includeWhenGettingNewMail, false);
    assert.equal(
      h.world.account("Personal").fullName,
      "Pat Example",
      "other accounts untouched",
    );
  });
});

test("update_account can disable an account (found by its email address)", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const r = await h.ok("update_account", {
      account: "pat@work.example",
      enabled: false,
    });
    assert.equal(r.account, "Work");
    assert.equal(h.world.account("Work").enabled, false);
  });
});

test("update_account sets the outgoing SMTP server by name", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const r = await h.ok("update_account", {
      account: "Work",
      smtp_server: "Gmail",
    });
    assert.deepEqual(r.updated, ["smtp_server"]);
    assert.equal(h.world.account("Work").smtp.name, "Gmail");
    const listed = await h.ok("list_accounts", {});
    assert.equal(
      listed.accounts.find((a) => a.name === "Work").smtp_server,
      "Gmail",
    );
  });
});

test("update_account reports an unknown SMTP server and keeps the current one", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const r = await h.ok("update_account", {
      account: "Work",
      smtp_server: "No Such SMTP",
    });
    assert.deepEqual(r.updated, []);
    assert.ok(r.errors.smtp_server, "error reported for smtp_server");
    assert.equal(h.world.account("Work").smtp.name, "Work");
  });
});

test("update_account of an unknown account fails and lists the accounts", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const err = await h.fail("update_account", {
      account: "Nope",
      enabled: false,
    });
    assert.match(
      err,
      /Account "Nope" is not available.*Accounts: Personal, Gmail, Work/s,
    );
  });
});

test("update_account with nothing to change is refused", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const err = await h.fail("update_account", { account: "Work" });
    assert.match(err, /Pass at least one setting to change/);
  });
});

test("update_account can't reach accounts outside APPLE_MAIL_ACCOUNTS", async () => {
  await withMail(
    { world: standardWorld(), env: { ...SET, APPLE_MAIL_ACCOUNTS: "Work" } },
    async (h) => {
      const err = await h.fail("update_account", {
        account: "Personal",
        full_name: "Hacked",
      });
      assert.match(err, /not available/);
      assert.equal(h.world.account("Personal").fullName, "Pat Example");
    },
  );
});

test("update_account is hidden under an address limit (account settings are shared)", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...SET, APPLE_MAIL_ADDRESSES: "pat@work.example" },
    },
    async (h) => {
      assert.ok(!(await h.toolNames()).includes("update_account"));
    },
  );
});

// ---------------------------------------------------------------- IMAP- and POP-only account settings

const IMAP_ONLY = [
  "message_caching",
  "compact_mailboxes_when_closing",
  "store_drafts_on_server",
  "store_sent_messages_on_server",
  "store_junk_mail_on_server",
  "store_deleted_messages_on_server",
];
const POP_ONLY = [
  "big_message_warning_size",
  "delayed_message_deletion_interval",
  "delete_mail_on_server",
  "delete_messages_when_moved_from_inbox",
];

/** standardWorld plus a POP account. */
function popWorld() {
  const w = standardWorld();
  w.accounts.push({
    name: "Home POP",
    type: "pop",
    fullName: "Pat Example",
    emails: ["pat@pop.example"],
    mailboxes: {
      INBOX: [
        {
          subject: "POP hello",
          from: "x@pop.example",
          to: ["pat@pop.example"],
        },
      ],
    },
  });
  return w;
}
const accountOf = (list, name) => list.accounts.find((a) => a.name === name);

test("list_accounts shows compact_mailboxes_when_closing (and the other IMAP settings) only for IMAP/iCloud accounts", async (t) => {
  await withMail({ world: popWorld() }, async (h) => {
    const list = await h.ok("list_accounts", {});
    for (const [name, type] of [
      ["Personal", "iCloud"],
      ["Gmail", "imap"],
    ])
      await t.test(`${name} (${type})`, async () => {
        const a = accountOf(list, name);
        assert.equal(a.account_type, type);
        assert.equal(a.compact_mailboxes_when_closing, true);
        for (const k of IMAP_ONLY) assert.ok(k in a, `${k} shown`);
        for (const k of POP_ONLY)
          assert.ok(!(k in a), `${k} not shown for IMAP`);
      });
    await t.test("Work (Exchange, type unknown) shows neither", async () => {
      const a = accountOf(list, "Work");
      for (const k of [...IMAP_ONLY, ...POP_ONLY]) assert.ok(!(k in a), k);
    });
  });
});

test("list_accounts shows the four POP settings only for a POP account", async () => {
  await withMail({ world: popWorld() }, async (h) => {
    const a = accountOf(await h.ok("list_accounts", {}), "Home POP");
    assert.equal(a.account_type, "pop");
    assert.deepEqual(Object.fromEntries(POP_ONLY.map((k) => [k, a[k]])), {
      big_message_warning_size: -1,
      delayed_message_deletion_interval: 7,
      delete_mail_on_server: true,
      delete_messages_when_moved_from_inbox: false,
    });
    for (const k of IMAP_ONLY) assert.ok(!(k in a), `${k} not shown for POP`);
  });
});

test("update_account sets compact_mailboxes_when_closing on an IMAP account", async () => {
  await withMail({ world: popWorld(), env: SET }, async (h) => {
    const r = await h.ok("update_account", {
      account: "Gmail",
      compact_mailboxes_when_closing: false,
    });
    assert.deepEqual(r, {
      account: "Gmail",
      updated: ["compact_mailboxes_when_closing"],
      errors: {},
    });
    assert.equal(
      h.world.account("Gmail").props.compactMailboxesWhenClosing,
      false,
    );
    const a = accountOf(await h.ok("list_accounts", {}), "Gmail");
    assert.equal(a.compact_mailboxes_when_closing, false);
  });
});

test("update_account refuses POP settings on an IMAP account and IMAP settings on a POP account", async () => {
  await withMail({ world: popWorld(), env: SET }, async (h) => {
    const before = h.world.account("Gmail").props.deleteMailOnServer;
    const r = await h.ok("update_account", {
      account: "Gmail",
      delete_mail_on_server: !before,
      full_name: "Pat G.",
    });
    assert.deepEqual(r.updated, ["full_name"]);
    assert.match(r.errors.delete_mail_on_server, /^Only POP accounts have this setting \(this account is imap\)\.$/);
    assert.equal(h.world.account("Gmail").props.deleteMailOnServer, before, "not changed");
    const r2 = await h.ok("update_account", {
      account: "Home POP",
      compact_mailboxes_when_closing: false,
      store_drafts_on_server: false,
    });
    assert.deepEqual(r2.updated, []);
    assert.match(r2.errors.compact_mailboxes_when_closing, /^Only IMAP and iCloud accounts have this setting \(this account is pop\)\.$/);
    assert.match(r2.errors.store_drafts_on_server, /^Only IMAP and iCloud accounts/);
  });
});

test("update_account sets each POP setting of a POP account", async (t) => {
  await withMail({ world: popWorld(), env: SET }, async (h) => {
    const cases = [
      ["big_message_warning_size", 2048, "bigMessageWarningSize"],
      ["big_message_warning_size", -1, "bigMessageWarningSize"],
      [
        "delayed_message_deletion_interval",
        30,
        "delayedMessageDeletionInterval",
      ],
      [
        "delayed_message_deletion_interval",
        0,
        "delayedMessageDeletionInterval",
      ],
      ["delete_mail_on_server", false, "deleteMailOnServer"],
      [
        "delete_messages_when_moved_from_inbox",
        true,
        "deleteMessagesWhenMovedFromInbox",
      ],
    ];
    for (const [field, value, prop] of cases)
      await t.test(`${field} = ${value}`, async () => {
        const r = await h.ok("update_account", {
          account: "Home POP",
          [field]: value,
        });
        assert.deepEqual(r, {
          account: "Home POP",
          updated: [field],
          errors: {},
        });
        assert.equal(h.world.account("Home POP").props[prop], value);
        const a = accountOf(await h.ok("list_accounts", {}), "Home POP");
        assert.equal(a[field], value);
      });
  });
});

test("update_account validates the POP setting ranges before asking Mail", async (t) => {
  await withMail({ world: popWorld(), env: SET }, async (h) => {
    const before = { ...h.world.account("Home POP").props };
    for (const args of [
      { big_message_warning_size: -2 },
      { big_message_warning_size: 1.5 },
      { delayed_message_deletion_interval: -1 },
      { delayed_message_deletion_interval: 2.5 },
      { delete_mail_on_server: "yes" },
      { delete_messages_when_moved_from_inbox: 1 },
      { compact_mailboxes_when_closing: "false" },
    ])
      await t.test(JSON.stringify(args), async () => {
        const scripts = h.mail.scripts.length;
        const r = await h.call("update_account", {
          account: "Home POP",
          ...args,
        });
        assert.equal(r.error, true, r.text);
        assert.equal(h.mail.scripts.length, scripts, "Mail was not asked");
      });
    assert.deepEqual(h.world.account("Home POP").props, before);
  });
});

// ---------------------------------------------------------------- import_mailbox

test("import_mailbox of a missing file fails before asking Mail", async () => {
  const dir = tmp("amm-d-imp-");
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const err = await h.fail("import_mailbox", {
      path: join(dir, "missing.mbox"),
    });
    assert.match(err, /File not found/);
    assert.equal(callsOf(h, "import").length, 0);
  });
});

test("import_mailbox refuses sensitive paths", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const err = await h.fail("import_mailbox", { path: "/etc/hosts" });
    assert.match(err, /Refusing to import .*outside your home folder/);
    assert.equal(callsOf(h, "import").length, 0);
  });
});

test("import_mailbox asks Mail to import an mbox file or an .mbox folder", async (t) => {
  const dir = tmp("amm-d-imp-");
  const file = join(dir, "old.mbox");
  writeFileSync(
    file,
    "From someone@example.org Mon Jan  1 00:00:00 2024\nSubject: hi\n\nbody\n",
  );
  const folder = join(dir, "Saved.mbox");
  mkdirSync(folder);
  writeFileSync(join(folder, "mbox"), "From x@example.org\n\n");
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    for (const p of [file, folder])
      await t.test(p.split("/").pop(), async () => {
        const r = await h.ok("import_mailbox", { path: p });
        assert.match(r.imported, /(old\.mbox|Saved\.mbox)$/);
        assert.match(r.note, /On My Mac › Import/);
        assert.equal(callsOf(h, "import").at(-1).path, r.imported);
      });
  });
});

test("import_mailbox is hidden without settings and while mailboxes are limited", async (t) => {
  for (const [label, env] of [
    ["default", {}],
    [
      "mailboxes limited",
      { APPLE_MAIL_PERMISSIONS: "all", APPLE_MAIL_MAILBOXES: "inbox" },
    ],
  ])
    await t.test(label, async () => {
      await withMail({ world: standardWorld(), env }, async (h) => {
        assert.ok(!(await h.toolNames()).includes("import_mailbox"));
      });
    });
});

// ---------------------------------------------------------------- run_mail_script

test("run_mail_script exists only with the scripts permission (not even with all)", async (t) => {
  for (const [env, shown] of [
    [{ APPLE_MAIL_PERMISSIONS: "all" }, false],
    [SCRIPTS, true],
  ])
    await t.test(env.APPLE_MAIL_PERMISSIONS, async () => {
      await withMail({ world: standardWorld(), env }, async (h) => {
        assert.equal((await h.toolNames()).includes("run_mail_script"), shown);
      });
    });
});

test("run_mail_script returns a JavaScript script's value", async () => {
  await withMail({ world: standardWorld(), env: SCRIPTS }, async (h) => {
    const r = await h.ok("run_mail_script", {
      language: "javascript",
      script: "Application('Mail').accounts.name()",
    });
    assert.deepEqual(r, ["Personal", "Gmail", "Work"]);
  });
});

test("run_mail_script runs AppleScript and returns its result", async () => {
  await withMail(
    {
      world: { ...standardWorld(), scriptResult: "Personal, Gmail, Work" },
      env: SCRIPTS,
    },
    async (h) => {
      const script = 'tell application "Mail" to get name of every account';
      const r = await h.call("run_mail_script", {
        language: "applescript",
        script,
      });
      assert.equal(r.error, false);
      assert.equal(r.text, "Personal, Gmail, Work");
      assert.equal(callsOf(h, "raw applescript").at(-1).script, script);
    },
  );
});

test("run_mail_script says '(no result)' when the script returns nothing", async () => {
  await withMail({ world: standardWorld(), env: SCRIPTS }, async (h) => {
    const r = await h.call("run_mail_script", {
      language: "javascript",
      script: "undefined",
    });
    assert.equal(r.text, "(no result)");
  });
});

test("run_mail_script reports a failing script as an error", async () => {
  await withMail({ world: standardWorld(), env: SCRIPTS }, async (h) => {
    const err = await h.fail("run_mail_script", {
      language: "javascript",
      script: "throw new Error('boom from script')",
    });
    assert.match(err, /boom from script/);
  });
});

test("the scripts permission can't be combined with access limits (server refuses to start)", async (t) => {
  for (const [key, value] of [
    ["APPLE_MAIL_ACCOUNTS", "Work"],
    ["APPLE_MAIL_ADDRESSES", "pat@example.com"],
    ["APPLE_MAIL_MAILBOXES", "inbox"],
    ["APPLE_MAIL_ALLOWED_RECIPIENTS", "*@example.com"],
  ])
    await t.test(key, async () => {
      await assert.rejects(
        start({ world: standardWorld(), env: { ...SCRIPTS, [key]: value } }),
        (e) => e.name === "ConfigError" && /cannot be combined/.test(e.message),
      );
    });
});
