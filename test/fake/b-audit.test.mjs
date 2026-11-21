// Audit log: every change (and every refused change) is one JSON line; reading is not
// logged; subjects and bodies never appear; recipients of sends do; file mode 0600.
import assert from "node:assert/strict";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ref, standardWorld, start, tmp } from "../helpers/harness.mjs";

async function serve(opts, fn) {
  const { worldExtra, ...rest } = opts;
  const h = await start({ world: standardWorld(worldExtra ?? {}), ...rest });
  try {
    return await fn(h);
  } finally {
    await h.close();
  }
}

const lines = (h) => {
  const raw = readFileSync(h.auditPath, "utf8");
  if (!raw) return [];
  assert.ok(raw.endsWith("\n"), "every record ends with a newline");
  return raw
    .trimEnd()
    .split("\n")
    .map((l) => JSON.parse(l));
};
const msgRef = async (h, subject, account = "Personal") => {
  const r = await h.ok("list_messages", { account });
  const m = r.messages.find((x) => x.subject === subject);
  assert.ok(m, subject);
  return ref(m);
};
const ALL = { APPLE_MAIL_PERMISSIONS: "all" };

// ------------------------------------------------------------------ what is (not) logged
test("reading is never logged (including failed reads)", () =>
  serve({ env: { APPLE_MAIL_PERMISSIONS: "all" } }, async (h) => {
    assert.ok(existsSync(h.auditPath), "the log file is created at start");
    const msg = await msgRef(h, "Lunch on Friday?");
    const reads = [
      ["get_access_policy", {}],
      ["list_accounts", {}],
      ["check_mail", {}],
      ["get_settings", {}],
      ["get_inbox_overview", {}],
      ["list_messages", { account: "Work" }],
      ["search_messages", { query: "invoice" }],
      ["get_message", { message: msg }],
      ["get_message", { message: msg, mark_read: false }],
      ["list_attachments", { message: msg }],
      ["get_message_source", { message: msg }],
      ["get_thread", { message: msg }],
      ["get_selected_messages", {}],
      ["get_top_senders", {}],
      ["get_statistics", {}],
      ["get_needs_response", {}],
      ["get_awaiting_reply", {}],
      ["list_mailboxes", {}],
      ["list_outgoing_messages", {}],
      ["list_rules", {}],
      ["list_signatures", {}],
    ];
    for (const [tool, args] of reads) await h.ok(tool, args);
    await h.fail("get_message", { message: { ...msg, id: 999999 } });
    await h.fail("search_messages", {});
    assert.deepEqual(lines(h), []);
  }));

test("get_message with mark_read is logged as a change", () =>
  serve({ env: {} }, async (h) => {
    const msg = await msgRef(h, "Lunch on Friday?");
    await h.ok("get_message", { message: msg, mark_read: true });
    const [rec, ...rest] = lines(h);
    assert.deepEqual(rest, []);
    assert.equal(rec.tool, "get_message");
    assert.equal(rec.capability, "read");
    assert.equal(rec.ok, true);
    assert.equal(rec.marked_read, 1);
    assert.equal(h.world.find("Lunch on Friday?")[0].read, true);
  }));

test("without organize, mark_read is ignored: message stays unread and nothing is logged", () =>
  serve({ env: { APPLE_MAIL_READ_ONLY: "true" } }, async (h) => {
    const msg = await msgRef(h, "Lunch on Friday?");
    await h.ok("get_message", { message: msg, mark_read: true });
    assert.equal(h.world.find("Lunch on Friday?")[0].read, false);
    assert.deepEqual(lines(h), []);
  }));

test("every changing call is logged once with tool, capability, outcome and duration", (t) =>
  serve({ env: { ...ALL, APPLE_MAIL_CONFIRM: "send,delete" } }, async (h) => {
    const lunch = await msgRef(h, "Lunch on Friday?");
    const news = await msgRef(h, "Weekly newsletter");
    const cases = [
      [
        "update_messages",
        { messages: [lunch], flagged: true },
        "organize",
        {
          action: "update messages",
          messages: 1,
          mailboxes: ["Personal:INBOX"],
          changes: { flagged: true },
        },
      ],
      [
        "create_mailbox",
        { account: "Personal", path: "Receipts" },
        "organize",
        { account: "Personal", mailbox: "Receipts" },
      ],
      [
        "rename_mailbox",
        { account: "Personal", mailbox: "Receipts", new_name: "Bills" },
        "organize",
        { account: "Personal", mailbox: "Receipts", new_path: "Bills" },
      ],
      [
        "move_messages",
        { messages: [news], to_account: "Personal", to_mailbox: "Archive" },
        "organize",
        {
          action: "move to Archive",
          messages: 1,
          to: "Personal:Archive",
          mailboxes: ["Personal:INBOX"],
        },
      ],
      [
        "show_in_mail",
        { account: "Personal", mailbox: "INBOX" },
        "organize",
        {},
      ],
      [
        "compose_message",
        { to: ["a@example.org", "b@example.org"], subject: "draft", body: "x" },
        "compose",
        { action: "draft", recipients: 2, status: "saved_to_drafts" },
      ],
      [
        "delete_messages",
        { messages: [lunch] },
        "delete",
        { action: "move to Trash", messages: 1, mailboxes: ["Personal:INBOX"] },
      ],
      [
        "create_rule",
        {
          name: "Filer",
          conditions: [{ field: "from", value: "x@shop.example" }],
          flag: "red",
        },
        "settings",
        { rule: "Filer", summary: "1 condition(s), match all; flag red" },
      ],
      [
        "save_signature",
        { name: "Short", content: "-- P" },
        "settings",
        { signature: "Short" },
      ],
      [
        "update_settings",
        { always_bcc_myself: true },
        "settings",
        { fields: ["always_bcc_myself"] },
      ],
      [
        "update_account",
        { account: "Work", full_name: "P. Example" },
        "settings",
        { account: "Work", fields: ["full_name"] },
      ],
      [
        "empty_mailbox",
        { account: "Personal", mailbox: "Clients/Globex" },
        "delete",
        { mailboxes: "Personal › Clients/Globex", messages: 1 },
      ],
    ];
    for (const [tool, args, capability, extra] of cases)
      await t.test(tool, async () => {
        const before = lines(h).length;
        const t0 = Date.now();
        await h.ok(tool, args);
        const recs = lines(h).slice(before);
        assert.equal(recs.length, 1, "exactly one record");
        const r = recs[0];
        assert.equal(r.tool, tool);
        assert.equal(r.capability, capability);
        assert.equal(r.ok, true);
        assert.equal(r.pid, process.pid);
        assert.equal(typeof r.ms, "number");
        assert.ok(r.ms >= 0 && r.ms < 10_000);
        assert.ok(Math.abs(Date.parse(r.ts) - t0) < 10_000, "ISO timestamp");
        for (const [k, v] of Object.entries(extra))
          assert.deepEqual(r[k], v, k);
        assert.ok(!("denied" in r) && !("error" in r));
      });
  }));

test("a popup-confirmed send is one record with every recipient address", () =>
  serve({ env: { APPLE_MAIL_PERMISSIONS: "send" } }, async (h) => {
    await h.ok("compose_message", {
      to: ["Ann <ann@example.org>"],
      cc: ["cc@example.org"],
      bcc: ["hidden@example.org"],
      subject: "Hello",
      body: "x",
      action: "send",
    });
    assert.equal(h.popups.length, 1);
    const recs = lines(h);
    assert.equal(recs.length, 1, "the asking round is not logged separately");
    assert.equal(recs[0].tool, "compose_message");
    assert.equal(recs[0].action, "send");
    assert.equal(recs[0].status, "sent");
    assert.deepEqual(recs[0].recipients, [
      "ann@example.org",
      "cc@example.org",
      "hidden@example.org",
    ]);
  }));

test("reply and forward sends log their actual recipients", () =>
  serve({ env: { APPLE_MAIL_PERMISSIONS: "send" } }, async (h) => {
    await h.ok("reply_message", {
      message: await msgRef(h, "Lunch on Friday?"),
      body: "Yes",
      action: "send",
    });
    await h.ok("forward_message", {
      message: await msgRef(h, "Invoice 42"),
      to: ["acct@example.org"],
      action: "send",
    });
    const [reply, fwd] = lines(h);
    assert.deepEqual(
      [reply.tool, reply.recipients],
      ["reply_message", ["alex@friends.example"]],
    );
    assert.deepEqual(
      [fwd.tool, fwd.recipients],
      ["forward_message", ["acct@example.org"]],
    );
  }));

test("declined popups are logged with their outcome", () =>
  serve({ env: ALL, answer: "decline" }, async (h) => {
    await h.ok("compose_message", {
      to: ["a@example.org"],
      subject: "no",
      action: "send",
    });
    await h.ok("delete_messages", {
      messages: [await msgRef(h, "Lunch on Friday?")],
    });
    const recs = lines(h);
    assert.deepEqual(
      recs.map((r) => [r.tool, r.ok, r.status]),
      [
        ["compose_message", true, "not_sent"],
        ["delete_messages", true, "cancelled_by_user"],
      ],
    );
  }));

test("a send without popup support is logged as a draft, not a send", () =>
  serve(
    { env: { APPLE_MAIL_PERMISSIONS: "send" }, popups: false },
    async (h) => {
      await h.ok("compose_message", {
        to: ["a@example.org"],
        subject: "x",
        action: "send",
      });
      const [r] = lines(h);
      assert.equal(r.action, "draft");
      assert.equal(r.status, "saved_to_drafts");
      assert.equal(r.recipients, 1, "drafts log a recipient count only");
    },
  ));

// ------------------------------------------------------------------ refusals and failures
test("policy refusals are logged with ok:false and denied:true", (t) =>
  serve(
    {
      env: {
        APPLE_MAIL_PERMISSIONS: "organize,draft,send,settings",
        APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.org",
      },
    },
    async (h) => {
      const cases = [
        [
          "compose_message",
          { to: ["out@else.example"], subject: "x", action: "send" },
          "compose",
          /outside the recipients/,
        ],
        [
          "create_rule",
          {
            name: "R",
            conditions: [{ field: "from", value: "x" }],
            delete: true,
          },
          "settings",
          /rules that delete messages/,
        ],
        [
          "create_rule",
          {
            name: "R",
            conditions: [{ field: "from", value: "x" }],
            forward_to: "out@else.example",
          },
          "settings",
          /outside the recipients/,
        ],
      ];
      for (const [tool, args, capability, msg] of cases)
        await t.test(`${tool}: ${msg.source}`, async () => {
          const before = lines(h).length;
          await h.fail(tool, args);
          const recs = lines(h).slice(before);
          assert.equal(recs.length, 1);
          assert.equal(recs[0].tool, tool);
          assert.equal(recs[0].capability, capability);
          assert.equal(recs[0].ok, false);
          assert.equal(recs[0].denied, true);
          assert.match(recs[0].error, /^Not allowed: /);
          assert.match(recs[0].error, msg);
        });
    },
  ));

test("other failed changes are logged with ok:false and the error, without denied", () =>
  serve({ env: ALL, popups: false }, async (h) => {
    const lunch = await msgRef(h, "Lunch on Friday?");
    await h.fail("move_messages", {
      messages: [lunch],
      to_account: "Personal",
      to_mailbox: "No Such Box",
    });
    await h.fail("delete_messages", { messages: [lunch] });
    h.mail.failNext = {
      message: "Mail got an error: AppleEvent timed out.",
      errorNumber: -1712,
    };
    await h.fail("create_mailbox", { account: "Personal", path: "Later" });
    const recs = lines(h);
    assert.deepEqual(
      recs.map((r) => [r.tool, r.ok, "denied" in r]),
      [
        ["move_messages", false, false],
        ["delete_messages", false, false],
        ["create_mailbox", false, false],
      ],
    );
    assert.match(recs[0].error, /No Such Box/);
    assert.match(
      recs[1].error,
      /can't show one\. Set APPLE_MAIL_CONFIRM without 'delete'/,
    );
    assert.match(
      recs[2].error,
      /AppleEvent timed out\.\nApple Mail timed out answering/,
    );
  }));

test("logged error messages are capped at 200 characters", () =>
  serve({ env: ALL }, async (h) => {
    h.mail.failNext = {
      message: `Mail exploded: ${"x".repeat(600)}`,
      errorNumber: -1728,
    };
    const text = await h.fail("create_mailbox", {
      account: "Personal",
      path: "Boom",
    });
    assert.ok(text.length > 600, "the tool error itself is complete");
    const [r] = lines(h);
    assert.equal(r.error.length, 200);
    assert.ok(text.startsWith(r.error));
  }));

// ------------------------------------------------------------------ privacy
test("subjects and bodies never reach the audit log", () => {
  const dir = tmp();
  writeFileSync(join(dir, "zebra-attachment.txt"), "file");
  return serve(
    { env: { ...ALL, APPLE_MAIL_ATTACHMENT_DIRS: dir } },
    async (h) => {
      const secrets = [
        // existing mail
        "Lunch on Friday?",
        "Can you make lunch on Friday",
        "Weekly newsletter",
        "Deals of the week",
        "Invoice 42",
        "Your invoice",
        "Quarterly report",
        // text written by the tests
        "ZEBRA draft subject",
        "OKAPI draft body",
        "ZEBRA sent subject",
        "LLAMA sent body",
        "ALPACA reply body",
        "TAPIR forward note",
        "QUOKKA window subject",
        "NARWHAL window body",
      ];
      const lunch = await msgRef(h, "Lunch on Friday?");
      const invoice = await msgRef(h, "Invoice 42");
      const d = await h.ok("compose_message", {
        to: ["a@example.org"],
        subject: "ZEBRA draft subject",
        body: "OKAPI draft body",
      });
      await h.ok("compose_message", {
        to: ["b@example.org"],
        subject: "ZEBRA sent subject",
        body: "LLAMA sent body",
        attachments: [join(dir, "zebra-attachment.txt")],
        action: "send",
      });
      await h.ok("reply_message", {
        message: lunch,
        body: "ALPACA reply body",
        action: "send",
      });
      await h.ok("reply_message", {
        message: lunch,
        body: "ALPACA reply body",
      });
      await h.ok("forward_message", {
        message: invoice,
        to: ["c@example.org"],
        body: "TAPIR forward note",
        action: "send",
      });
      await h.ok("send_draft", { message: d.draft });
      await h.ok("compose_message", {
        to: ["w@example.org"],
        subject: "x",
        body: "y",
        action: "open",
      });
      const { outgoing } = await h.ok("list_outgoing_messages", {});
      await h.ok("update_outgoing_message", {
        outgoing_id: outgoing[0].outgoing_id,
        subject: "QUOKKA window subject",
        body: "NARWHAL window body",
        then: "draft",
      });
      await h.ok("update_messages", {
        where: { subject: "Weekly newsletter" },
        read: true,
      });
      await h.ok("get_message", { message: lunch, mark_read: true });
      await h.ok("move_messages", {
        where: { subject: "Invoice 42" },
        to_account: "Personal",
        to_mailbox: "Archive",
      });
      await h.ok("delete_messages", { where: { subject: "Quarterly report" } });
      await h.fail("compose_message", {
        to: ["bad address"],
        subject: "ZEBRA draft subject",
        body: "OKAPI draft body",
      });
      const raw = readFileSync(h.auditPath, "utf8");
      assert.ok(lines(h).length >= 12, "the calls were logged");
      for (const s of secrets)
        assert.ok(!raw.includes(s), `audit log contains "${s}"`);
      assert.match(
        raw,
        /"b@example\.org"/,
        "recipient addresses of sends are logged",
      );
    },
  );
});

// ------------------------------------------------------------------ the file itself
test("APPLE_MAIL_AUDIT_LOG=off writes no file", () =>
  serve({ env: { ...ALL, APPLE_MAIL_AUDIT_LOG: "off" } }, async (h) => {
    assert.equal(h.auditPath, null);
    await h.ok("update_messages", {
      messages: [await msgRef(h, "Lunch on Friday?")],
      read: true,
    });
    await h.ok("compose_message", {
      to: ["a@example.org"],
      subject: "x",
      action: "send",
    });
    assert.deepEqual(
      readdirSync(h.dir),
      [],
      "nothing written to the harness folder",
    );
    const p = await h.ok("get_access_policy", {});
    assert.equal(p.audit_log, "off");
  }));

test("the log file is created with mode 0600 in a 0700 folder", async () => {
  const base = tmp();
  const path = join(base, "nested", "deeper", "audit.log");
  await serve({ env: { APPLE_MAIL_AUDIT_LOG: path } }, async (h) => {
    assert.equal(h.auditPath, path);
    assert.equal(
      statSync(path).mode & 0o777,
      0o600,
      "created empty at start, 0600",
    );
    await h.ok("create_mailbox", { account: "Personal", path: "Receipts" });
    assert.equal(
      statSync(path).mode & 0o777,
      0o600,
      "still 0600 after writing",
    );
    assert.equal(statSync(join(base, "nested", "deeper")).mode & 0o777, 0o700);
    assert.equal(lines(h).length, 1);
  });
});

test("records are appended across server restarts", async () => {
  const path = join(tmp(), "audit.log");
  await serve({ env: { APPLE_MAIL_AUDIT_LOG: path } }, (h) =>
    h.ok("create_mailbox", { account: "Personal", path: "One" }),
  );
  await serve({ env: { APPLE_MAIL_AUDIT_LOG: path } }, (h) =>
    h.ok("create_mailbox", { account: "Personal", path: "Two" }),
  );
  const recs = readFileSync(path, "utf8")
    .trimEnd()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(
    recs.map((r) => r.mailbox),
    ["One", "Two"],
  );
});

test("an unwritable audit path warns once and never breaks the tools", async () => {
  const blocker = join(tmp(), "a-file");
  writeFileSync(blocker, "not a folder");
  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a.join(" "));
  try {
    await serve(
      { env: { APPLE_MAIL_AUDIT_LOG: join(blocker, "audit.log") } },
      async (h) => {
        const r = await h.ok("create_mailbox", {
          account: "Personal",
          path: "Still works",
        });
        assert.equal(r.created, true);
        await h.ok("create_mailbox", { account: "Personal", path: "Again" });
      },
    );
  } finally {
    console.error = orig;
  }
  const warnings = errors.filter((e) => /audit log .* is not writable/.test(e));
  assert.equal(warnings.length, 1, errors.join("\n"));
});

// ------------------------------------------------------------------ rule summaries
test("rule changes are logged as a compact summary without condition values or texts", () =>
  serve(
    {
      env: { APPLE_MAIL_PERMISSIONS: "all", APPLE_MAIL_CONFIRM: "settings" },
      worldExtra: { rules: [{ name: "Shop news" }] },
    },
    async (h) => {
      await h.ok("update_rule", {
        name: "Shop news",
        new_name: "Shop (paused)",
        enabled: false,
        match: "any",
        conditions: [
          { field: "from", value: "COND-VALUE-ONE@shop.example" },
          {
            field: "header",
            header: "X-Secret-Header",
            qualifier: "equals",
            value: "COND-VALUE-TWO",
          },
        ],
        move_to: { account: "Personal", mailbox: "Archive" },
        flag: "orange",
        forward_to: "fwd@example.org",
        forward_text: "FORWARD-NOTE-TEXT",
        reply_text: "AUTO-REPLY-TEXT",
      });
      await h.ok("create_rule", {
        name: "Boss",
        conditions: [{ field: "subject", value: "COND-VALUE-THREE" }],
        delete: true,
      });
      assert.equal(h.popups.length, 2, "the popups showed the full change");
      assert.match(h.popups[0], /COND-VALUE-ONE/);
      assert.match(h.popups[1], /COND-VALUE-THREE/);
      const recs = lines(h);
      assert.deepEqual(
        recs.map((r) => [r.tool, r.capability, r.ok, r.rule, r.summary]),
        [
          [
            "update_rule",
            "settings",
            true,
            "Shop news",
            "renamed; disabled; 2 condition(s), match any; move to Personal › Archive; forward to fwd@example.org; auto-reply; flag orange",
          ],
          [
            "create_rule",
            "settings",
            true,
            "Boss",
            "1 condition(s), match all; delete",
          ],
        ],
      );
      assert.equal(
        recs[0].rebuilt,
        true,
        "replacing conditions rebuilds the rule",
      );
      const raw = readFileSync(h.auditPath, "utf8");
      for (const s of [
        "COND-VALUE",
        "X-Secret-Header",
        "FORWARD-NOTE-TEXT",
        "AUTO-REPLY-TEXT",
      ])
        assert.ok(!raw.includes(s), `audit log contains ${s}`);
    },
  ));

test("a refused empty_mailbox on Trash is logged as a failure (not a denial) without asking", () =>
  serve({ env: ALL }, async (h) => {
    await h.fail("empty_mailbox", { account: "Work", mailbox: "trash" });
    assert.deepEqual(h.popups, []);
    const recs = lines(h);
    assert.equal(recs.length, 1);
    assert.equal(recs[0].tool, "empty_mailbox");
    assert.equal(recs[0].capability, "delete");
    assert.equal(recs[0].ok, false);
    assert.ok(!("denied" in recs[0]));
    assert.match(
      recs[0].error,
      /^Mail can't erase messages already in Trash by script\./,
    );
  }));

test("account and preference changes log only the fields that were applied, under the caller's names", () =>
  serve({ env: ALL }, async (h) => {
    const work = await h.ok("update_account", {
      account: "Work",
      full_name: "P. Example",
      store_drafts_on_server: true,
      message_caching: "all messages and their attachments",
      delete_mail_on_server: true,
    });
    assert.deepEqual(work.updated, ["full_name"]);
    assert.deepEqual(work.errors, {
      store_drafts_on_server:
        "Only IMAP and iCloud accounts have this setting (this account is unknown).",
      message_caching:
        "Only IMAP and iCloud accounts have this setting (this account is unknown).",
      delete_mail_on_server:
        "Only POP accounts have this setting (this account is unknown).",
    });
    const personal = await h.ok("update_account", {
      account: "Personal",
      empty_trash_frequency: 7,
      smtp_server: "Personal",
      delete_mail_on_server: true,
    });
    assert.deepEqual([...personal.updated].sort(), [
      "empty_trash_frequency",
      "smtp_server",
    ]);
    assert.deepEqual(Object.keys(personal.errors), ["delete_mail_on_server"]);
    assert.match(
      personal.errors.delete_mail_on_server,
      /\(this account is iCloud\)\.$/,
    );
    const prefs = await h.ok("update_settings", {
      fetch_interval: 5,
      always_cc_myself: true,
    });
    assert.deepEqual([...prefs.updated].sort(), [
      "always_cc_myself",
      "fetch_interval",
    ]);
    const recs = lines(h);
    assert.deepEqual(
      recs.map((r) => [r.tool, r.ok, r.account, [...r.fields].sort()]),
      [
        ["update_account", true, "Work", ["full_name"]],
        [
          "update_account",
          true,
          "Personal",
          ["empty_trash_frequency", "smtp_server"],
        ],
        [
          "update_settings",
          true,
          undefined,
          ["always_cc_myself", "fetch_interval"],
        ],
      ],
    );
    // Refused fields are logged too (names only), and counted as failed.
    assert.deepEqual(
      recs.map((r) => [r.refused && [...r.refused].sort(), r.failed]),
      [
        [
          [
            "delete_mail_on_server",
            "message_caching",
            "store_drafts_on_server",
          ],
          3,
        ],
        [["delete_mail_on_server"], 1],
        [undefined, undefined],
      ],
    );
    const raw = readFileSync(h.auditPath, "utf8");
    assert.doesNotMatch(
      raw,
      /fullName|deliveryAccount|fetchInterval|emptyTrashFrequency/,
      "no Mail property names",
    );
    assert.equal(h.world.account("Work").fullName, "P. Example");
  }));
