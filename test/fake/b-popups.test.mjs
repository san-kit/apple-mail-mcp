// Confirmation popups (MCP elicitation through confirmGate): what each confirmed action
// asks, what happens on accept / decline / cancel / no popup support, and that an answer
// only counts for exactly the content that was shown.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ref, standardWorld, start, tmp } from "../helpers/harness.mjs";

// Every test runs against standardWorld(worldExtra); after closing, park a throwing
// executor so nothing can reach the real Mail.
async function serve(opts, fn) {
  const { worldExtra, ...rest } = opts;
  const h = await start({ world: standardWorld(worldExtra ?? {}), ...rest });
  try {
    return await fn(h);
  } finally {
    await h.close();
  }
}

const SEND = { APPLE_MAIL_PERMISSIONS: "send" };
const ALL = { APPLE_MAIL_PERMISSIONS: "all" };
const composeCmds = (w) => w.calls.filter((c) => /^compose /.test(c.cmd));
const drafts = (w) =>
  w.accounts.flatMap((a) => a.special.drafts?.messages ?? []);
const inboxMsg = async (h, subject, account = "Personal") => {
  const r = await h.ok("list_messages", { account });
  const m = r.messages.find((x) => x.subject === subject);
  assert.ok(m, `${subject} in ${account}`);
  return ref(m);
};

// ------------------------------------------------------------------ sending
test("send: accepting the popup sends exactly once", () =>
  serve({ env: SEND }, async (h) => {
    const r = await h.ok("compose_message", {
      to: ["Ann <ann@example.org>"],
      subject: "Quarterly numbers",
      body: "Here they are.",
      from: "pat@example.com",
      action: "send",
    });
    assert.equal(r.status, "sent");
    assert.equal(h.popups.length, 1);
    assert.equal(h.world.sent.length, 1);
    const s = h.world.sent[0];
    assert.equal(s.subject, "Quarterly numbers");
    assert.deepEqual(
      s.to.map((x) => x.address),
      ["ann@example.org"],
    );
    assert.match(s.sender, /pat@example\.com/);
    assert.deepEqual(drafts(h.world), [], "a sent message leaves no draft");
  }));

test("send: popup shows From, To, Cc, Bcc, Subject, attachment names and the text", () => {
  const dir = tmp();
  writeFileSync(join(dir, "report-q3.pdf"), "%PDF test");
  writeFileSync(join(dir, "data.csv"), "a,b");
  return serve(
    { env: { ...SEND, APPLE_MAIL_ATTACHMENT_DIRS: dir } },
    async (h) => {
      await h.ok("compose_message", {
        to: ["Ann <ann@example.org>", "bob@example.org"],
        cc: ["cc@example.org"],
        bcc: ["audit@example.org"],
        subject: "Q3 report",
        body: "**Hello** team,\n\nnumbers attached.",
        from: "pat@example.com",
        attachments: [join(dir, "report-q3.pdf"), join(dir, "data.csv")],
        action: "send",
      });
      assert.equal(
        h.popups[0],
        [
          "Send this email?",
          "From: Pat Example <pat@example.com>",
          "To: Ann <ann@example.org>, bob@example.org",
          "Cc: cc@example.org",
          "Bcc: audit@example.org",
          "Subject: Q3 report",
          "Attachments: report-q3.pdf, data.csv",
          "",
          "Hello team,\n\nnumbers attached.",
        ].join("\n"),
      );
      assert.doesNotMatch(
        h.popups[0],
        new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
        "only file names, not paths",
      );
      assert.equal(h.world.sent[0].attachments.length, 2);
    },
  );
});

test("send: popup without from names Mail's default account and omits empty lines", () =>
  serve({ env: SEND }, async (h) => {
    await h.ok("compose_message", {
      to: ["a@example.org"],
      subject: "S",
      body: "B",
      action: "send",
    });
    assert.equal(
      h.popups[0],
      "Send this email?\nFrom: (Mail's default account)\nTo: a@example.org\nSubject: S\n\nB",
    );
  }));

test("send: popup body preview is cut at 700 characters with an ellipsis", () =>
  serve({ env: SEND }, async (h) => {
    const long = `${"a".repeat(699)}BCDEF`;
    await h.ok("compose_message", {
      to: ["a@example.org"],
      subject: "Long",
      body: long,
      format: "plain",
      action: "send",
    });
    const body = h.popups[0].split("\n\n").slice(1).join("\n\n");
    assert.equal(body, `${"a".repeat(699)}B…`);
    assert.equal(
      h.world.sent[0].body.length,
      704,
      "the full text is still sent",
    );
    const exact = "b".repeat(700);
    await h.ok("compose_message", {
      to: ["a@example.org"],
      subject: "Exact",
      body: exact,
      format: "plain",
      action: "send",
    });
    assert.ok(
      h.popups[1].endsWith(`\n\n${exact}`),
      "exactly 700 characters: no ellipsis",
    );
  }));

for (const answer of ["decline", "cancel", "accept-no"])
  test(`send: answer "${answer}" → not sent, nothing written`, () =>
    serve({ env: SEND, answer }, async (h) => {
      const r = await h.ok("compose_message", {
        to: ["a@example.org"],
        subject: "Should not leave",
        body: "x",
        action: "send",
      });
      assert.deepEqual(r, {
        status: "not_sent",
        reason: "The user declined in the confirmation popup.",
      });
      assert.equal(h.popups.length, 1);
      assert.deepEqual(h.world.sent, []);
      assert.deepEqual(
        composeCmds(h.world),
        [],
        "no compose window was created",
      );
      assert.deepEqual(drafts(h.world), []);
    }));

for (const legacy of [false, true])
  test(`send: client without popup support saves to Drafts with a note (${legacy ? "legacy" : "modern"} era)`, () =>
    serve({ env: SEND, popups: false, legacy }, async (h) => {
      const r = await h.call("compose_message", {
        to: ["a@example.org"],
        subject: "Needs a popup",
        body: "x",
        action: "send",
      });
      assert.equal(r.error, false);
      assert.match(
        r.text,
        /^Not sent: this MCP client can't show the confirmation popup required before sending, so the message was saved to Drafts instead\.\n\n/,
      );
      assert.equal(r.data.status, "saved_to_drafts");
      assert.deepEqual(h.world.sent, []);
      assert.deepEqual(
        drafts(h.world).map((m) => m.subject),
        ["Needs a popup"],
      );
      assert.deepEqual(h.popups, []);
    }));

test("send: APPLE_MAIL_CONFIRM=none sends without a popup", () =>
  serve(
    { env: { ...SEND, APPLE_MAIL_CONFIRM: "none" }, popups: false },
    async (h) => {
      const r = await h.ok("compose_message", {
        to: ["a@example.org"],
        subject: "No popup",
        body: "x",
        action: "send",
      });
      assert.equal(r.status, "sent");
      assert.equal(h.world.sent.length, 1);
    },
  ));

test("send: APPLE_MAIL_CONFIRM=delete sends without asking but still asks before deleting", () =>
  serve({ env: { ...ALL, APPLE_MAIL_CONFIRM: "delete" } }, async (h) => {
    await h.ok("compose_message", {
      to: ["a@example.org"],
      subject: "Free",
      body: "x",
      action: "send",
    });
    assert.deepEqual(h.popups, []);
    await h.ok("delete_messages", {
      messages: [await inboxMsg(h, "Weekly newsletter")],
    });
    assert.equal(h.popups.length, 1);
    assert.match(h.popups[0], /^Move 1 message\(s\) to Trash\?/);
  }));

test("send: drafts never ask, even with every confirmation on", () =>
  serve({ env: { ...ALL, APPLE_MAIL_CONFIRM: "all" } }, async (h) => {
    const r = await h.ok("compose_message", {
      to: ["a@example.org"],
      subject: "Just a draft",
      body: "x",
    });
    assert.equal(r.status, "saved_to_drafts");
    assert.deepEqual(h.popups, []);
  }));

test("reply: popup names the reply, its recipient and subject; decline sends nothing", () =>
  serve({ env: SEND }, async (h) => {
    const msg = await inboxMsg(h, "Lunch on Friday?");
    h.answer = "decline";
    const no = await h.ok("reply_message", {
      message: msg,
      body: "Sure!",
      action: "send",
    });
    assert.equal(no.status, "not_sent");
    assert.equal(
      h.popups[0],
      "Send this reply?\nFrom: Pat Example <pat@example.com>\nTo: alex@friends.example\nSubject: Re: Lunch on Friday?\n\nSure!",
    );
    assert.deepEqual(h.world.sent, []);
    h.answer = "accept";
    const yes = await h.ok("reply_message", {
      message: msg,
      body: "Sure!",
      action: "send",
    });
    assert.equal(yes.status, "sent");
    assert.equal(h.world.sent[0].subject, "Re: Lunch on Friday?");
  }));

test("forward: popup lists the original's attachments unless they are dropped", () =>
  serve({ env: SEND }, async (h) => {
    const msg = await inboxMsg(h, "Invoice 42");
    await h.ok("forward_message", {
      message: msg,
      to: ["acct@example.org"],
      body: "FYI",
      action: "send",
    });
    assert.match(
      h.popups[0],
      /^Forward this email\?\nFrom: Pat Example <pat@example\.net>\nTo: acct@example\.org\nSubject: Fwd: Invoice 42\nAttachments: invoice-42\.pdf\n\nFYI$/,
    );
    await h.ok("forward_message", {
      message: msg,
      to: ["acct@example.org"],
      include_attachments: false,
      action: "send",
    });
    assert.doesNotMatch(h.popups[1], /Attachments:/);
    assert.match(h.popups[1], /\n\n\(forwarded message\)$/);
    assert.equal(h.world.sent.length, 2);
  }));

test("redirect: popup says the original goes unchanged; without popups it stays open", async () => {
  await serve({ env: SEND }, async (h) => {
    const msg = await inboxMsg(h, "Invoice 42");
    const r = await h.ok("redirect_message", {
      message: msg,
      to: ["acct@example.org"],
      action: "send",
    });
    assert.equal(r.status, "sent");
    assert.match(
      h.popups[0],
      /^Redirect this email\?\n.*\nTo: acct@example\.org\nSubject: Invoice 42\n\n\(the original message, unchanged\)$/s,
    );
  });
  await serve({ env: SEND, popups: false }, async (h) => {
    const msg = await inboxMsg(h, "Invoice 42");
    const r = await h.call("redirect_message", {
      message: msg,
      to: ["acct@example.org"],
      action: "send",
    });
    assert.match(r.text, /the redirect is open in Mail for the user to send/);
    assert.equal(r.data.status, "open_in_compose_window");
    assert.deepEqual(h.world.sent, []);
  });
});

test("send_draft: popup shows the draft; without popups the draft is kept", async () => {
  await serve({ env: SEND }, async (h) => {
    const d = await h.ok("compose_message", {
      to: ["draft@example.org"],
      subject: "Draft subj",
      body: "draft body",
      from: "pat@example.com",
    });
    assert.deepEqual(h.popups, [], "saving the draft asked nothing");
    const r = await h.ok("send_draft", { message: d.draft });
    assert.equal(r.status, "sent");
    assert.equal(
      h.popups[0],
      "Send this draft?\nFrom: Pat Example <pat@example.com>\nTo: draft@example.org\nSubject: Draft subj\n\ndraft body",
    );
  });
  await serve({ env: SEND, popups: false }, async (h) => {
    const d = await h.ok("compose_message", {
      to: ["draft@example.org"],
      subject: "Kept",
      body: "x",
    });
    const r = await h.call("send_draft", { message: d.draft });
    assert.equal(r.data.status, "kept_in_drafts");
    assert.match(r.text, /^Not sent: /);
    assert.deepEqual(h.world.sent, []);
    assert.deepEqual(
      drafts(h.world).map((m) => m.subject),
      ["Kept"],
    );
  });
});

test("update_outgoing_message then=send asks; declining leaves the window open and unsent", () =>
  serve({ env: SEND }, async (h) => {
    await h.ok("compose_message", {
      to: ["x@example.org"],
      subject: "Window",
      body: "typed",
      action: "open",
    });
    const { outgoing } = await h.ok("list_outgoing_messages", {});
    const id = outgoing[0].outgoing_id;
    h.answer = "decline";
    const no = await h.ok("update_outgoing_message", {
      outgoing_id: id,
      then: "send",
    });
    assert.equal(no.status, "not_sent");
    assert.match(
      h.popups[0],
      /^Send this email\?\n.*\nTo: x@example\.org\nSubject: Window\n\n\(body as currently written in the compose window\)$/s,
    );
    assert.equal((await h.ok("list_outgoing_messages", {})).outgoing.length, 1);
    h.answer = "accept";
    const yes = await h.ok("update_outgoing_message", {
      outgoing_id: id,
      subject: "Window v2",
      then: "send",
    });
    assert.equal(yes.status, "sent");
    assert.match(h.popups[1], /Subject: Window v2/);
    assert.equal(h.world.sent[0].subject, "Window v2");
  }));

test("every send asks again: an approval never carries over to the next call", () =>
  serve({ env: SEND }, async (h) => {
    const args = {
      to: ["a@example.org"],
      subject: "Same",
      body: "same",
      action: "send",
    };
    await h.ok("compose_message", args);
    await h.ok("compose_message", args);
    await h.ok("compose_message", { ...args, subject: "Other" });
    assert.equal(h.popups.length, 3);
    assert.equal(h.popups[0], h.popups[1]);
    assert.match(h.popups[2], /Subject: Other/);
    assert.equal(h.world.sent.length, 3);
  }));

test("the popup answer can depend on its content (per-message decision)", () =>
  serve({ env: SEND }, async (h) => {
    h.answer = (msg) =>
      /To: .*@example\.org/.test(msg) ? "accept" : "decline";
    assert.equal(
      (
        await h.ok("compose_message", {
          to: ["ok@example.org"],
          subject: "A",
          action: "send",
        })
      ).status,
      "sent",
    );
    assert.equal(
      (
        await h.ok("compose_message", {
          to: ["no@else.example"],
          subject: "B",
          action: "send",
        })
      ).status,
      "not_sent",
    );
    assert.deepEqual(
      h.world.sent.map((s) => s.subject),
      ["A"],
    );
  }));

test("recipient limits and missing recipients are refused before any popup", () =>
  serve(
    { env: { ...SEND, APPLE_MAIL_ALLOWED_RECIPIENTS: "*@example.org" } },
    async (h) => {
      const t = await h.fail("compose_message", {
        to: ["ok@example.org"],
        bcc: ["leak@elsewhere.example"],
        subject: "x",
        action: "send",
      });
      assert.match(
        t,
        /^Not allowed: leak@elsewhere\.example is outside the recipients this server may send to \(APPLE_MAIL_ALLOWED_RECIPIENTS: \*@example\.org\)\./,
      );
      const t2 = await h.fail("compose_message", {
        subject: "nobody",
        action: "send",
      });
      assert.match(t2, /Cannot send without recipients/);
      assert.deepEqual(h.popups, []);
      assert.deepEqual(h.world.sent, []);
      // A draft to the same outsider is fine: the limit only applies to sending.
      const d = await h.ok("compose_message", {
        to: ["leak@elsewhere.example"],
        subject: "draft only",
      });
      assert.equal(d.status, "saved_to_drafts");
    },
  ));

for (const legacy of [false, true])
  for (const answer of ["accept", "decline"])
    test(`both protocol eras show the send popup (${legacy ? "legacy" : "modern"}, ${answer})`, () =>
      serve({ env: SEND, legacy, answer }, async (h) => {
        const r = await h.ok("compose_message", {
          to: ["a@example.org"],
          subject: "Era",
          body: "x",
          action: "send",
        });
        assert.equal(h.popups.length, 1);
        assert.match(h.popups[0], /^Send this email\?/);
        assert.equal(r.status, answer === "accept" ? "sent" : "not_sent");
        assert.equal(h.world.sent.length, answer === "accept" ? 1 : 0);
      }));

// ------------------------------------------------------------------ deleting
test("delete_messages: popup names the count and a sample; accept moves to Trash", () =>
  serve({ env: ALL }, async (h) => {
    const msg = await inboxMsg(h, "Lunch on Friday?");
    const r = await h.ok("delete_messages", { messages: [msg] });
    assert.equal(r.moved_to_trash, 1);
    assert.equal(
      h.popups[0],
      "Move 1 message(s) to Trash?\n\n• Alex Friend <alex@friends.example> — Lunch on Friday?",
    );
    const copies = h.world.find("Lunch on Friday?");
    assert.equal(copies.length, 1);
    assert.equal(copies[0].mailbox, h.world.account("Personal").special.trash);
  }));

test("delete_messages: declined → cancelled_by_user and the message stays", () =>
  serve({ env: ALL, answer: "decline" }, async (h) => {
    const msg = await inboxMsg(h, "Lunch on Friday?");
    const r = await h.ok("delete_messages", { messages: [msg] });
    assert.deepEqual(r, { status: "cancelled_by_user", would_affect: 1 });
    assert.equal(h.world.find("Lunch on Friday?")[0].mailbox.name, "INBOX");
    assert.deepEqual(
      h.world.calls.filter((c) => c.cmd === "delete"),
      [],
    );
  }));

test("delete_messages: refused (not silently done) when the client can't show popups", () =>
  serve({ env: ALL, popups: false }, async (h) => {
    const msg = await inboxMsg(h, "Lunch on Friday?");
    const t = await h.fail("delete_messages", { messages: [msg] });
    assert.equal(
      t,
      "This needs a confirmation popup, but this MCP client can't show one. Set APPLE_MAIL_CONFIRM without 'delete' to allow it.",
    );
    assert.equal(h.world.find("Lunch on Friday?")[0].mailbox.name, "INBOX");
  }));

test("delete_messages: no popup when APPLE_MAIL_CONFIRM leaves out delete", () =>
  serve(
    { env: { ...ALL, APPLE_MAIL_CONFIRM: "send" }, popups: false },
    async (h) => {
      const r = await h.ok("delete_messages", {
        messages: [await inboxMsg(h, "Lunch on Friday?")],
      });
      assert.equal(r.moved_to_trash, 1);
    },
  ));

test("delete_messages: a filter selection shows five samples and the rest as a count; dry runs never ask", () =>
  serve({ env: ALL }, async (h) => {
    const where = { account: "Personal", mailbox: "INBOX" };
    const dry = await h.ok("delete_messages", { where, dry_run: true });
    assert.equal(dry.would_affect, 6);
    assert.deepEqual(h.popups, [], "dry run asks nothing");
    h.answer = "decline";
    await h.ok("delete_messages", { where, expected_count: 6 });
    const lines = h.popups[0].split("\n");
    assert.equal(lines[0], "Move 6 message(s) to Trash?");
    assert.equal(lines.filter((l) => l.startsWith("• ")).length, 5);
    assert.equal(lines.at(-1), "…and 1 more");
  }));

test("empty_mailbox: accept moves every message to Trash; no popups → refused", async () => {
  await serve({ env: ALL }, async (h) => {
    const r = await h.ok("empty_mailbox", {
      account: "Personal",
      mailbox: "Clients/Acme",
    });
    assert.deepEqual(r, {
      results: [
        {
          account: "Personal",
          mailbox: "Clients/Acme",
          moved_to_trash: 1,
          remaining: 0,
        },
      ],
    });
    assert.equal(
      h.popups[0],
      "Move all 1 messages in Personal › Clients/Acme to Trash?",
    );
    assert.equal(
      h.world.find("Acme kickoff")[0].mailbox,
      h.world.account("Personal").special.trash,
    );
    assert.ok(
      h.world.mailbox("Personal", "Clients/Acme"),
      "the mailbox itself stays",
    );
  });
  await serve({ env: ALL, popups: false }, async (h) => {
    const t = await h.fail("empty_mailbox", {
      account: "Personal",
      mailbox: "Clients/Acme",
    });
    assert.equal(
      t,
      "This needs a confirmation popup, but this MCP client can't show one. Set APPLE_MAIL_CONFIRM without 'delete' to allow it.",
    );
    assert.equal(
      h.world.mailbox("Personal", "Clients/Acme").messages.length,
      1,
    );
  });
  await serve(
    { env: { ...ALL, APPLE_MAIL_CONFIRM: "send" }, popups: false },
    async (h) => {
      const r = await h.ok("empty_mailbox", {
        account: "Personal",
        mailbox: "Clients/Acme",
      });
      assert.equal(
        r.results[0].moved_to_trash,
        1,
        "no popup needed without the delete confirmation",
      );
    },
  );
});

test("empty_mailbox on Junk, and on the unified junk alias across accounts", () =>
  serve({ env: ALL }, async (h) => {
    const p = await h.ok("list_messages", { account: "Personal" });
    const w = await h.ok("list_messages", { account: "Work" });
    await h.ok("set_junk", {
      messages: [
        ref(p.messages.find((m) => m.subject === "Weekly newsletter")),
      ],
      junk: true,
    });
    await h.ok("set_junk", {
      messages: [ref(w.messages.find((m) => m.subject === "Team update"))],
      junk: true,
    });
    assert.deepEqual(h.popups, [], "marking junk asks nothing by default");
    h.answer = "decline";
    assert.deepEqual(
      await h.ok("empty_mailbox", { account: "Work", mailbox: "junk" }),
      { status: "cancelled_by_user" },
    );
    assert.equal(
      h.popups[0],
      "Move all 1 messages in Work › Junk Email to Trash?",
    );
    h.answer = "accept";
    const r = await h.ok("empty_mailbox", { mailbox: "junk" });
    assert.equal(
      h.popups[1],
      "Move all 2 messages in Personal › Junk, Gmail › [Gmail]/Spam, Work › Junk Email to Trash?",
    );
    assert.deepEqual(
      r.results.map((x) => [
        x.account,
        x.mailbox,
        x.moved_to_trash,
        x.remaining,
      ]),
      [
        ["Personal", "Junk", 1, 0],
        ["Gmail", "[Gmail]/Spam", 0, 0],
        ["Work", "Junk Email", 1, 0],
      ],
    );
    assert.equal(
      h.world.find("Weekly newsletter")[0].mailbox.name,
      "Deleted Messages",
    );
    assert.equal(h.world.find("Team update")[0].mailbox.name, "Deleted Items");
  }));

test("empty_mailbox refuses Trash before any popup is shown", (t) =>
  serve({ env: ALL }, async (h) => {
    await h.ok("delete_messages", {
      messages: [
        ref((await h.ok("list_messages", { account: "Personal" })).messages[0]),
      ],
    });
    const n = h.popups.length;
    const inTrash = h.world.account("Personal").special.trash.messages.length;
    for (const [label, args] of [
      ["Personal trash alias", { account: "Personal", mailbox: "trash" }],
      [
        "Personal Trash by name",
        { account: "Personal", mailbox: "Deleted Messages" },
      ],
      ["unified trash", { mailbox: "trash" }],
      ["On My Mac Trash", { mailbox: "Trash" }],
    ])
      await t.test(label, async () => {
        const text = await h.fail("empty_mailbox", args);
        assert.match(
          text,
          /^Mail can't erase messages already in Trash by script\./,
        );
        assert.match(
          text,
          /Mailbox › Erase Deleted Items in Mail, or set the account's empty_trash_frequency \(update_account\)/,
        );
        assert.equal(h.popups.length, n, "no popup was shown");
      });
    assert.equal(
      h.world.account("Personal").special.trash.messages.length,
      inTrash,
    );
  }));

test("empty_mailbox: asks before moving everything to Trash; decline keeps the messages", () =>
  serve({ env: ALL, answer: "decline" }, async (h) => {
    const r = await h.ok("empty_mailbox", {
      account: "Personal",
      mailbox: "Clients/Acme",
    });
    assert.deepEqual(r, { status: "cancelled_by_user" });
    assert.equal(
      h.popups[0],
      "Move all 1 messages in Personal › Clients/Acme to Trash?",
    );
    assert.equal(
      h.world.mailbox("Personal", "Clients/Acme").messages.length,
      1,
    );
  }));

test("delete_rule and delete_signature ask; decline keeps them; no popups → refused", async () => {
  const worldExtra = { rules: [{ name: "Old rule" }] };
  const env = { APPLE_MAIL_PERMISSIONS: "settings,delete" };
  await serve({ env, worldExtra, answer: "decline" }, async (h) => {
    assert.deepEqual(await h.ok("delete_rule", { name: "Old rule" }), {
      status: "cancelled_by_user",
    });
    assert.deepEqual(await h.ok("delete_signature", { name: "Work sig" }), {
      status: "cancelled_by_user",
    });
    assert.deepEqual(h.popups, [
      'Delete the Mail rule "Old rule"?',
      'Delete the signature "Work sig"?',
    ]);
    assert.deepEqual(
      h.world.rules.map((r) => r.name),
      ["Old rule"],
    );
    assert.deepEqual(
      h.world.signatures.map((s) => s.name),
      ["Work sig"],
    );
  });
  await serve({ env, worldExtra, popups: false }, async (h) => {
    assert.match(
      await h.fail("delete_rule", { name: "Old rule" }),
      /Deleting needs a confirmation popup/,
    );
    assert.match(
      await h.fail("delete_signature", { name: "Work sig" }),
      /Deleting needs a confirmation popup/,
    );
    assert.equal(h.world.rules.length, 1);
    assert.equal(h.world.signatures.length, 1);
  });
  await serve({ env, worldExtra }, async (h) => {
    assert.equal(
      (await h.ok("delete_rule", { name: "Old rule" })).deleted,
      true,
    );
    assert.equal(
      (await h.ok("delete_signature", { name: "Work sig" })).deleted,
      true,
    );
    assert.deepEqual(h.world.rules, []);
    assert.deepEqual(h.world.signatures, []);
  });
});

// ------------------------------------------------------------------ organize / settings confirmations
test("APPLE_MAIL_CONFIRM=organize: move_messages asks; decline leaves the message", () =>
  serve(
    { env: { APPLE_MAIL_CONFIRM: "organize" }, answer: "decline" },
    async (h) => {
      const msg = await inboxMsg(h, "Lunch on Friday?");
      const r = await h.ok("move_messages", {
        messages: [msg],
        to_account: "Personal",
        to_mailbox: "Archive",
      });
      assert.deepEqual(r, { status: "cancelled_by_user", would_affect: 1 });
      assert.equal(
        h.popups[0],
        "Move 1 message(s) to Personal › Archive?\n\n• Alex Friend <alex@friends.example> — Lunch on Friday?",
      );
      assert.equal(h.world.find("Lunch on Friday?")[0].mailbox.name, "INBOX");
      h.answer = "accept";
      const ok = await h.ok("move_messages", {
        messages: [msg],
        to_account: "Personal",
        to_mailbox: "Archive",
      });
      assert.equal(ok.count, 1);
      assert.equal(h.world.find("Lunch on Friday?")[0].mailbox.name, "Archive");
    },
  ));

test("APPLE_MAIL_CONFIRM=organize applies to every bulk organize tool", (t) =>
  serve(
    { env: { APPLE_MAIL_CONFIRM: "organize" }, answer: "decline" },
    async (h) => {
      const msg = await inboxMsg(h, "Invoice 42");
      const cases = [
        [
          "update_messages",
          { messages: [msg], flagged: true },
          "Change 1 message(s)?",
        ],
        [
          "copy_messages",
          { messages: [msg], to_account: "Personal", to_mailbox: "Archive" },
          "Copy 1 message(s) to Personal › Archive?",
        ],
        ["archive_messages", { messages: [msg] }, "Archive 1 message(s)?"],
        [
          "set_junk",
          { messages: [msg], junk: true },
          "Mark 1 message(s) as junk?",
        ],
      ];
      for (const [tool, args, first] of cases)
        await t.test(tool, async () => {
          const n = h.popups.length;
          const r = await h.ok(tool, args);
          assert.equal(r.status, "cancelled_by_user");
          assert.equal(h.popups.length, n + 1);
          assert.equal(h.popups.at(-1).split("\n")[0], first);
        });
      const inv = h.world.find("Invoice 42");
      assert.equal(inv.length, 1, "nothing copied");
      assert.equal(inv[0].mailbox.name, "INBOX");
      assert.equal(inv[0].flagged, false);
    },
  ));

test("organize actions don't ask by default, and are refused without popups when confirmed", async () => {
  await serve({ env: {} }, async (h) => {
    await h.ok("move_messages", {
      messages: [await inboxMsg(h, "Lunch on Friday?")],
      to_account: "Personal",
      to_mailbox: "Archive",
    });
    assert.deepEqual(h.popups, []);
  });
  await serve(
    { env: { APPLE_MAIL_CONFIRM: "organize" }, popups: false },
    async (h) => {
      const t = await h.fail("move_messages", {
        messages: [await inboxMsg(h, "Lunch on Friday?")],
        to_account: "Personal",
        to_mailbox: "Archive",
      });
      assert.equal(
        t,
        "This needs a confirmation popup, but this MCP client can't show one. Set APPLE_MAIL_CONFIRM without 'organize' to allow it.",
      );
    },
  );
});

const RULE = {
  name: "Shop news",
  conditions: [{ field: "from", value: "news@shop.example" }],
  move_to: { account: "Personal", mailbox: "Archive" },
};

test("APPLE_MAIL_CONFIRM=settings: create_rule asks; decline creates nothing", () =>
  serve(
    {
      env: {
        APPLE_MAIL_PERMISSIONS: "organize,settings",
        APPLE_MAIL_CONFIRM: "settings",
      },
      answer: "decline",
    },
    async (h) => {
      assert.deepEqual(await h.ok("create_rule", RULE), {
        status: "cancelled_by_user",
      });
      assert.match(
        h.popups[0],
        /^Create the Mail rule "Shop news"\?\nEnabled\nWhen all of these match:\n  • .+\nMove to Personal › Archive/,
      );
      assert.deepEqual(h.world.rules, []);
      h.answer = "accept";
      assert.equal((await h.ok("create_rule", RULE)).created, "Shop news");
      assert.deepEqual(
        h.world.rules.map((r) => r.name),
        ["Shop news"],
      );
    },
  ));

test("create_rule popup shows what the rule matches (field and value)", () =>
  serve(
    {
      env: {
        APPLE_MAIL_PERMISSIONS: "organize,settings",
        APPLE_MAIL_CONFIRM: "settings",
      },
    },
    async (h) => {
      await h.ok("create_rule", RULE);
      assert.match(
        h.popups[0],
        /news@shop\.example/,
        `popup: ${JSON.stringify(h.popups[0])}`,
      );
    },
  ));

test("update_rule popup says what changes", () =>
  serve(
    {
      env: {
        APPLE_MAIL_PERMISSIONS: "organize,settings",
        APPLE_MAIL_CONFIRM: "settings",
      },
      worldExtra: { rules: [{ name: "Shop news" }] },
    },
    async (h) => {
      await h.ok("update_rule", {
        name: "Shop news",
        enabled: false,
        new_name: "Shop (paused)",
      });
      assert.match(h.popups[0], /^Change the Mail rule "Shop news"\?/);
      assert.match(
        h.popups[0],
        /disable|enabled/i,
        `popup: ${JSON.stringify(h.popups[0])}`,
      );
      assert.match(h.popups[0], /Shop \(paused\)/, "the new name is shown");
    },
  ));

test("settings confirmation: no popup support → create_rule refused; default → no popup", async () => {
  await serve(
    {
      env: {
        APPLE_MAIL_PERMISSIONS: "organize,settings",
        APPLE_MAIL_CONFIRM: "settings",
      },
      popups: false,
    },
    async (h) => {
      assert.match(
        await h.fail("create_rule", RULE),
        /APPLE_MAIL_CONFIRM includes settings/,
      );
      assert.deepEqual(h.world.rules, []);
    },
  );
  await serve(
    { env: { APPLE_MAIL_PERMISSIONS: "organize,settings" } },
    async (h) => {
      assert.equal((await h.ok("create_rule", RULE)).created, "Shop news");
      assert.deepEqual(h.popups, []);
    },
  );
});

test("update_rule asks under the settings confirmation; decline leaves the rule unchanged", () =>
  serve(
    {
      env: {
        APPLE_MAIL_PERMISSIONS: "organize,settings",
        APPLE_MAIL_CONFIRM: "settings",
      },
      worldExtra: { rules: [{ name: "Shop news" }] },
      answer: "decline",
    },
    async (h) => {
      assert.deepEqual(
        await h.ok("update_rule", { name: "Shop news", enabled: false }),
        { status: "cancelled_by_user" },
      );
      assert.equal(h.popups[0], 'Change the Mail rule "Shop news"?\nDisabled');
      assert.equal(h.world.rules[0].enabled, true);
    },
  ));

test("signatures, preferences, account settings and new mailboxes never ask (CONFIRM=all)", () =>
  serve(
    {
      env: { APPLE_MAIL_PERMISSIONS: "all", APPLE_MAIL_CONFIRM: "all" },
      popups: false,
    },
    async (h) => {
      assert.equal(
        (await h.ok("save_signature", { name: "New sig", content: "x" }))
          .created,
        true,
      );
      assert.deepEqual(
        (await h.ok("update_settings", { always_bcc_myself: true })).updated,
        ["always_bcc_myself"],
      );
      assert.ok(
        (
          await h.ok("update_account", {
            account: "Work",
            full_name: "P. Example",
          })
        ).updated.includes("full_name"),
      );
      assert.equal(
        (
          await h.ok("create_mailbox", {
            account: "Personal",
            path: "Receipts",
          })
        ).created,
        true,
      );
    },
  ));

// ------------------------------------------------------------------ binding the answer to the content
const YES = { action: "accept", content: { confirm: true } };
const manual = (h, name, args, extra = {}) =>
  h.client.callTool(
    { name, arguments: args, ...extra },
    { allowInputRequired: true },
  );
const BASE = {
  to: ["a@example.org"],
  subject: "Bound",
  body: "exactly this",
  action: "send",
};

test("manual round trip: the server asks with a signed requestState and sends on a matching answer", () =>
  serve({ env: SEND }, async (h) => {
    const ask = await manual(h, "compose_message", BASE);
    assert.equal(ask.resultType, "input_required");
    assert.deepEqual(Object.keys(ask.inputRequests), ["confirm_send"]);
    assert.equal(ask.inputRequests.confirm_send.method, "elicitation/create");
    assert.match(
      ask.inputRequests.confirm_send.params.message,
      /^Send this email\?/,
    );
    assert.equal(typeof ask.requestState, "string");
    assert.deepEqual(h.world.sent, [], "asking sends nothing");
    const done = await manual(h, "compose_message", BASE, {
      inputResponses: { confirm_send: YES },
      requestState: ask.requestState,
    });
    assert.match(done.content[0].text, /"status": "sent"/);
    assert.equal(h.world.sent.length, 1);
  }));

test("an approval does not apply to changed recipients or text (asks again, sends nothing)", (t) =>
  serve({ env: SEND }, async (h) => {
    const ask = await manual(h, "compose_message", BASE);
    for (const [label, changed] of [
      ["recipient", { ...BASE, to: ["attacker@else.example"] }],
      ["added bcc", { ...BASE, bcc: ["attacker@else.example"] }],
      ["body", { ...BASE, body: "something else" }],
      ["subject", { ...BASE, subject: "Changed" }],
    ])
      await t.test(label, async () => {
        const r = await manual(h, "compose_message", changed, {
          inputResponses: { confirm_send: YES },
          requestState: ask.requestState,
        });
        assert.equal(r.resultType, "input_required", "asked again");
        assert.notEqual(
          r.inputRequests.confirm_send.params.message,
          ask.inputRequests.confirm_send.params.message,
        );
        assert.deepEqual(h.world.sent, []);
      });
  }));

test("an answer without the requestState, or with another popup's state, is not accepted", () =>
  serve({ env: ALL }, async (h) => {
    const noState = await manual(h, "compose_message", BASE, {
      inputResponses: { confirm_send: YES },
    });
    assert.equal(noState.resultType, "input_required");
    const del = await manual(h, "delete_messages", {
      messages: [await inboxMsg(h, "Lunch on Friday?")],
    });
    assert.equal(del.resultType, "input_required");
    assert.deepEqual(Object.keys(del.inputRequests), ["confirm_delete"]);
    const cross = await manual(h, "compose_message", BASE, {
      inputResponses: { confirm_send: YES },
      requestState: del.requestState,
    });
    assert.equal(cross.resultType, "input_required");
    assert.deepEqual(h.world.sent, []);
    assert.equal(h.world.find("Lunch on Friday?")[0].mailbox.name, "INBOX");
  }));

test("a tampered requestState is rejected as a protocol error", () =>
  serve({ env: SEND }, async (h) => {
    const ask = await manual(h, "compose_message", BASE);
    const s = ask.requestState;
    const i = s.length - 5;
    const tampered =
      s.slice(0, i) + (s[i] === "A" ? "B" : "A") + s.slice(i + 1);
    await assert.rejects(
      manual(h, "compose_message", BASE, {
        inputResponses: { confirm_send: YES },
        requestState: tampered,
      }),
      /Invalid or expired requestState/,
    );
    assert.deepEqual(h.world.sent, []);
  }));

test("an answer older than 15 minutes is rejected", () =>
  serve({ env: SEND }, async (h) => {
    const ask = await manual(h, "compose_message", BASE);
    const realNow = Date.now;
    Date.now = () => realNow() + 16 * 60_000;
    try {
      await assert.rejects(
        manual(h, "compose_message", BASE, {
          inputResponses: { confirm_send: YES },
          requestState: ask.requestState,
        }),
        /Invalid or expired requestState/,
      );
    } finally {
      Date.now = realNow;
    }
    assert.deepEqual(h.world.sent, []);
  }));

test("a declined answer with a valid state does not send", () =>
  serve({ env: SEND }, async (h) => {
    for (const resp of [
      { action: "decline" },
      { action: "cancel" },
      { action: "accept", content: { confirm: false } },
      { action: "accept", content: { confirm: "yes" } },
    ]) {
      const ask = await manual(h, "compose_message", BASE); // one answer per popup
      const r = await manual(h, "compose_message", BASE, {
        inputResponses: { confirm_send: resp },
        requestState: ask.requestState,
      });
      assert.match(
        r.content[0].text,
        /"status": "not_sent"/,
        JSON.stringify(resp),
      );
    }
    assert.deepEqual(h.world.sent, []);
  }));

test("a create_rule approval is bound to the rule's conditions", () =>
  serve(
    {
      env: {
        APPLE_MAIL_PERMISSIONS: "organize,settings",
        APPLE_MAIL_CONFIRM: "settings",
      },
    },
    async (h) => {
      const ask = await manual(h, "create_rule", RULE);
      assert.equal(ask.resultType, "input_required");
      const other = {
        ...RULE,
        conditions: [{ field: "from", value: "boss@work.example" }],
      };
      const r = await manual(h, "create_rule", other, {
        inputResponses: { confirm_rule: YES },
        requestState: ask.requestState,
      });
      assert.equal(
        r.resultType,
        "input_required",
        "different conditions must be confirmed again",
      );
      assert.deepEqual(h.world.rules, []);
    },
  ));

// ------------------------------------------------------------------ replay protection
const answerWith = (state, key = "confirm_send", resp = YES) => ({
  inputResponses: { [key]: resp },
  requestState: state,
});

test("replay: an accepted approval sends once; re-sending it gets a fresh popup", () =>
  serve({ env: SEND }, async (h) => {
    const ask = await manual(h, "compose_message", BASE);
    const done = await manual(
      h,
      "compose_message",
      BASE,
      answerWith(ask.requestState),
    );
    assert.match(done.content[0].text, /"status": "sent"/);
    assert.equal(h.world.sent.length, 1);
    const replay = await manual(
      h,
      "compose_message",
      BASE,
      answerWith(ask.requestState),
    );
    assert.equal(
      replay.resultType,
      "input_required",
      "the replay is asked again",
    );
    assert.equal(
      replay.inputRequests.confirm_send.params.message,
      ask.inputRequests.confirm_send.params.message,
      "the user sees the same email again",
    );
    assert.notEqual(
      replay.requestState,
      ask.requestState,
      "with a new signed state",
    );
    assert.equal(h.world.sent.length, 1, "no second email");
    assert.equal(composeCmds(h.world).length, 1);
    // A genuine new answer to the fresh popup works — once.
    const again = await manual(
      h,
      "compose_message",
      BASE,
      answerWith(replay.requestState),
    );
    assert.match(again.content[0].text, /"status": "sent"/);
    assert.equal(h.world.sent.length, 2);
    const replay2 = await manual(
      h,
      "compose_message",
      BASE,
      answerWith(replay.requestState),
    );
    assert.equal(replay2.resultType, "input_required");
    assert.equal(h.world.sent.length, 2);
  }));

test("replay: each popup's approval counts once, independently of the others", () =>
  serve({ env: SEND }, async (h) => {
    const a = await manual(h, "compose_message", BASE);
    const b = await manual(h, "compose_message", BASE);
    assert.notEqual(a.requestState, b.requestState);
    // Answer them in reverse order: both count once.
    await manual(h, "compose_message", BASE, answerWith(b.requestState));
    await manual(h, "compose_message", BASE, answerWith(a.requestState));
    assert.equal(h.world.sent.length, 2);
    for (const s of [a.requestState, b.requestState]) {
      const r = await manual(h, "compose_message", BASE, answerWith(s));
      assert.equal(r.resultType, "input_required");
    }
    assert.equal(h.world.sent.length, 2);
  }));

test("replay: a reply approval cannot send the reply twice", () =>
  serve({ env: SEND }, async (h) => {
    const args = {
      message: await inboxMsg(h, "Lunch on Friday?"),
      body: "Yes!",
      action: "send",
    };
    const ask = await manual(h, "reply_message", args);
    await manual(h, "reply_message", args, answerWith(ask.requestState));
    const replay = await manual(
      h,
      "reply_message",
      args,
      answerWith(ask.requestState),
    );
    assert.equal(replay.resultType, "input_required");
    assert.match(
      replay.inputRequests.confirm_send.params.message,
      /^Send this reply\?/,
    );
    assert.deepEqual(
      h.world.sent.map((s) => s.subject),
      ["Re: Lunch on Friday?"],
    );
  }));

test("replay: a create_rule approval is not reused (asks again instead of acting)", () =>
  serve(
    {
      env: {
        APPLE_MAIL_PERMISSIONS: "organize,settings",
        APPLE_MAIL_CONFIRM: "settings",
      },
    },
    async (h) => {
      const ask = await manual(h, "create_rule", RULE);
      const ok = await manual(
        h,
        "create_rule",
        RULE,
        answerWith(ask.requestState, "confirm_rule"),
      );
      assert.match(ok.content[0].text, /"created": "Shop news"/);
      const replay = await manual(
        h,
        "create_rule",
        RULE,
        answerWith(ask.requestState, "confirm_rule"),
      );
      assert.equal(
        replay.resultType,
        "input_required",
        "a fresh popup, not a second creation attempt",
      );
      assert.deepEqual(
        h.world.rules.map((r) => r.name),
        ["Shop news"],
      );
    },
  ));

test("replay: the normal client flow is unaffected (every call asks and acts once)", () =>
  serve({ env: SEND }, async (h) => {
    for (let i = 0; i < 3; i++)
      assert.equal((await h.ok("compose_message", BASE)).status, "sent");
    assert.equal(h.popups.length, 3);
    assert.equal(h.world.sent.length, 3);
  }));

// ------------------------------------------------------------------ update_rule popups
const RULE_ENV = {
  APPLE_MAIL_PERMISSIONS: "all",
  APPLE_MAIL_CONFIRM: "settings",
};
const FULL_CHANGE = {
  name: "Shop news",
  new_name: "Shop (paused)",
  enabled: false,
  match: "any",
  conditions: [
    { field: "from", value: "news@shop.example" },
    { field: "subject", qualifier: "begins_with", value: "[Deals]" },
    {
      field: "header",
      header: "List-Id",
      qualifier: "equals",
      value: "deals.shop.example",
    },
  ],
  move_to: { account: "Personal", mailbox: "Archive" },
  copy_to: null,
  mark_read: true,
  flag: "orange",
  color: "blue",
  color_text: true,
  delete: false,
  forward_to: "fwd@example.org",
  redirect_to: "",
  forward_text: "FYI",
  reply_text: "Away until Monday",
  play_sound: "Ping",
  stop_evaluating_rules: true,
};

test("update_rule popup shows the full change: rename, state, every condition and action", () =>
  serve(
    { env: RULE_ENV, worldExtra: { rules: [{ name: "Shop news" }] } },
    async (h) => {
      await h.ok("update_rule", FULL_CHANGE);
      assert.equal(
        h.popups[0],
        [
          'Change the Mail rule "Shop news"?',
          'Rename to "Shop (paused)"',
          "Disabled",
          "When any of these match:",
          '  • from contains "news@shop.example"',
          '  • subject begins with "[Deals]"',
          '  • header "List-Id" equals "deals.shop.example"',
          "Move to Personal › Archive",
          "Stop copying messages",
          "Mark as read",
          "Flag orange",
          "Color blue (text)",
          "Don't delete",
          "Forward to fwd@example.org",
          "Stop: redirect to",
          "Forward note: FYI",
          "Auto-reply: Away until Monday",
          "Play sound Ping",
          "Stop evaluating other rules",
        ].join("\n"),
      );
      const r = h.world.rules[0];
      assert.equal(r.name, "Shop (paused)");
      assert.equal(r.enabled, false);
      assert.equal(r.forwardMessage, "fwd@example.org");
    },
  ));

test("update_rule popup spells out switching things off, and dangerous actions", () =>
  serve(
    { env: RULE_ENV, worldExtra: { rules: [{ name: "Old" }] } },
    async (h) => {
      await h.ok("update_rule", {
        name: "Old",
        enabled: true,
        match: "all",
        move_to: null,
        mark_read: false,
        flag: null,
        delete: true,
        forward_to: "",
        redirect_to: "boss@example.org",
        reply_text: "",
        play_sound: "",
        stop_evaluating_rules: false,
      });
      assert.equal(
        h.popups[0],
        [
          'Change the Mail rule "Old"?',
          "Enabled",
          "Match all conditions",
          "Stop moving messages",
          "Don't mark as read",
          "Don't flag",
          "DELETE matching messages",
          "Stop: forward to",
          "Redirect to boss@example.org",
          "Stop auto-replying",
          "No sound",
          "Continue with other rules",
        ].join("\n"),
      );
      await h.ok("update_rule", { name: "Old" });
      assert.equal(h.popups[1], 'Change the Mail rule "Old"?\n(no changes)');
    },
  ));

test("create_rule popup lists every condition and action", () =>
  serve({ env: RULE_ENV }, async (h) => {
    await h.ok("create_rule", {
      name: "Boss",
      match: "any",
      conditions: [
        { field: "from", value: "boss@work.example" },
        {
          field: "to_or_cc",
          qualifier: "does_not_contain",
          value: "all@work.example",
        },
      ],
      flag: "red",
      copy_to: { account: "Work", mailbox: "Archive" },
    });
    assert.equal(
      h.popups[0],
      [
        'Create the Mail rule "Boss"?',
        "Enabled",
        "When any of these match:",
        '  • from contains "boss@work.example"',
        '  • to or cc does not contain "all@work.example"',
        "Copy to Work › Archive",
        "Flag red",
      ].join("\n"),
    );
  }));

const RULE_ASK = {
  name: "Shop news",
  conditions: [{ field: "from", value: "aaa@shop.example" }],
  flag: "blue",
  reply_text: `${"x".repeat(300)}-ending one`,
};

test("an update_rule approval is bound to the full arguments, not the popup text", (t) =>
  serve(
    { env: RULE_ENV, worldExtra: { rules: [{ name: "Shop news" }] } },
    async (h) => {
      const ask = await manual(h, "update_rule", RULE_ASK);
      assert.equal(ask.resultType, "input_required");
      const shown = ask.inputRequests.confirm_rule.params.message;
      const variants = [
        [
          "another condition value of the same length",
          {
            ...RULE_ASK,
            conditions: [{ field: "from", value: "bbb@shop.example" }],
          },
          false,
        ],
        [
          "another qualifier",
          {
            ...RULE_ASK,
            conditions: [
              {
                field: "from",
                qualifier: "ends_with",
                value: "aaa@shop.example",
              },
            ],
          },
          false,
        ],
        [
          "another action of the same length",
          { ...RULE_ASK, flag: "gray" },
          false,
        ],
        ["an extra action", { ...RULE_ASK, delete: true }, false],
        // The popup only shows 300 characters of the auto-reply: identical text, different rule.
        [
          "a change hidden beyond the shown text",
          { ...RULE_ASK, reply_text: `${"x".repeat(300)}-ending two` },
          true,
        ],
      ];
      for (const [label, args, samePopup] of variants)
        await t.test(label, async () => {
          const r = await manual(
            h,
            "update_rule",
            args,
            answerWith(ask.requestState, "confirm_rule"),
          );
          assert.equal(r.resultType, "input_required", "asked again");
          assert.equal(
            r.inputRequests.confirm_rule.params.message === shown,
            samePopup,
          );
          assert.equal(h.world.rules[0].markFlagged, false, "rule unchanged");
          assert.equal(h.world.rules[0].replyText, "");
        });
      const ok = await manual(
        h,
        "update_rule",
        RULE_ASK,
        answerWith(ask.requestState, "confirm_rule"),
      );
      assert.match(ok.content[0].text, /"updated": "Shop news"/);
      assert.equal(h.world.rules[0].replyText, RULE_ASK.reply_text);
      assert.equal(
        h.world.rules[0].conditions[0].expression,
        "aaa@shop.example",
      );
    },
  ));

test("replay: a declined popup cannot be turned into an approval later", () =>
  serve({ env: SEND }, async (h) => {
    // One answer per popup: after "No", the same signed state must not be accepted as "Yes".
    const ask = await manual(h, "compose_message", BASE);
    const no = await manual(
      h,
      "compose_message",
      BASE,
      answerWith(ask.requestState, "confirm_send", { action: "decline" }),
    );
    assert.match(no.content[0].text, /"status": "not_sent"/);
    const yes = await manual(
      h,
      "compose_message",
      BASE,
      answerWith(ask.requestState),
    );
    assert.equal(
      yes.resultType,
      "input_required",
      "asked again instead of sending",
    );
    assert.deepEqual(h.world.sent, []);
  }));
