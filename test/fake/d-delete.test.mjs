// Deleting: delete_messages (Trash, Gmail copies, popups) and empty_mailbox.
import assert from "node:assert/strict";
import { test } from "node:test";
import { standardWorld } from "../helpers/harness.mjs";
import { callsOf, placesOf, refBy, subjects, withMail } from "./d-util.mjs";

const DEL = { APPLE_MAIL_PERMISSIONS: "organize,draft,delete" };

/** Gmail world where one email has the SAME id in INBOX and All Mail (as Mail shows labels). */
function gmailLabelWorld() {
  const mail = {
    id: 900001,
    subject: "Label mail",
    from: "Friend <friend@other.example>",
    to: ["pat.example@gmail.example"],
    messageId: "label-1@other.example",
  };
  return {
    accounts: [
      {
        name: "Gmail",
        style: "gmail",
        fullName: "Pat Example",
        emails: ["pat.example@gmail.example"],
        mailboxes: { "[Gmail]/All Mail": [{ ...mail }], INBOX: [{ ...mail }] },
      },
    ],
  };
}

// ---------------------------------------------------------------- delete_messages

test("delete_messages moves a message to its account's Trash after the popup", async () => {
  await withMail({ world: standardWorld(), env: DEL }, async (h) => {
    const r = await h.ok("delete_messages", {
      messages: [refBy(h, "Weekly newsletter")],
    });
    assert.deepEqual(r, { moved_to_trash: 1, already_in_trash: 0, errors: [] });
    assert.deepEqual(placesOf(h, "Weekly newsletter"), [
      "Personal › Deleted Messages",
    ]);
    assert.equal(h.popups.length, 1);
    assert.match(h.popups[0], /^Move 1 message\(s\) to Trash\?/);
    assert.match(h.popups[0], /News <news@shop\.example> — Weekly newsletter/);
  });
});

test("delete_messages uses each account's own Trash (Exchange, Gmail, On My Mac)", async (t) => {
  await withMail({ world: standardWorld(), env: DEL }, async (h) => {
    const cases = [
      ["Quarterly report", "Work › Deleted Items"],
      ["Local note", "On My Mac › Trash"],
    ];
    for (const [subject, trash] of cases)
      await t.test(`${subject} → ${trash}`, async () => {
        const r = await h.ok("delete_messages", {
          messages: [refBy(h, subject)],
        });
        assert.equal(r.moved_to_trash, 1);
        assert.deepEqual(placesOf(h, subject), [trash]);
      });
    await t.test("Gmail hello → [Gmail]/Bin", async () => {
      const r = await h.ok("delete_messages", {
        messages: [refBy(h, "Gmail hello")],
      });
      assert.equal(r.moved_to_trash, 1);
      assert.ok(!subjects(h, "Gmail", "INBOX").includes("Gmail hello"));
      assert.ok(subjects(h, "Gmail", "[Gmail]/Bin").includes("Gmail hello"));
    });
  });
});

test("delete_messages leaves messages already in Trash alone and says how to erase them", async () => {
  const w = standardWorld();
  w.accounts[0].mailboxes["Deleted Messages"] = [
    { subject: "Old junk", from: "x@old.example", to: ["pat@example.com"] },
  ];
  await withMail({ world: w, env: DEL }, async (h) => {
    const r = await h.ok("delete_messages", {
      messages: [refBy(h, "Old junk"), refBy(h, "Invoice 42")],
    });
    assert.equal(r.moved_to_trash, 1);
    assert.equal(r.already_in_trash, 1);
    assert.match(r.note, /empty_mailbox/);
    assert.deepEqual(placesOf(h, "Old junk"), ["Personal › Deleted Messages"]);
    assert.equal(callsOf(h, "delete").length, 1, "only Invoice 42 was deleted");
  });
});

test("delete_messages: declining the popup changes nothing", async (t) => {
  for (const answer of ["decline", "cancel", "accept-no"])
    await t.test(answer, async () => {
      await withMail(
        { world: standardWorld(), env: DEL, answer },
        async (h) => {
          const r = await h.ok("delete_messages", {
            messages: [refBy(h, "Invoice 42"), refBy(h, "Bcc copy")],
          });
          assert.deepEqual(r, { status: "cancelled_by_user", would_affect: 2 });
          assert.deepEqual(placesOf(h, "Invoice 42"), ["Personal › INBOX"]);
          assert.equal(callsOf(h, "delete").length, 0);
        },
      );
    });
});

test("delete_messages in a client without popups is refused (nothing deleted)", async () => {
  await withMail(
    { world: standardWorld(), env: DEL, popups: false },
    async (h) => {
      const err = await h.fail("delete_messages", {
        messages: [refBy(h, "Invoice 42")],
      });
      assert.match(err, /can't show one/);
      assert.match(err, /APPLE_MAIL_CONFIRM without 'delete'/);
      assert.deepEqual(placesOf(h, "Invoice 42"), ["Personal › INBOX"]);
    },
  );
});

test("delete_messages without delete confirmation deletes without a popup", async () => {
  await withMail(
    { world: standardWorld(), env: { ...DEL, APPLE_MAIL_CONFIRM: "send" } },
    async (h) => {
      const r = await h.ok("delete_messages", {
        messages: [refBy(h, "Invoice 42")],
      });
      assert.equal(r.moved_to_trash, 1);
      assert.equal(h.popups.length, 0);
    },
  );
});

test("delete_messages with a dry run first and expected_count (the documented flow)", async () => {
  await withMail({ world: standardWorld(), env: DEL }, async (h) => {
    const where = {
      account: "Personal",
      mailbox: "INBOX",
      from: "alex@friends.example",
    };
    const dry = await h.ok("delete_messages", { where, dry_run: true });
    assert.equal(dry.would_affect, 2);
    assert.equal(h.popups.length, 0);
    const r = await h.ok("delete_messages", {
      where,
      expected_count: dry.would_affect,
    });
    assert.equal(r.moved_to_trash, 2);
    assert.deepEqual(subjects(h, "Personal", "Deleted Messages").sort(), [
      "Flagged task",
      "Lunch on Friday?",
    ]);
  });
});

test("delete_messages: a Gmail email listed under two labels (same id) is deleted once", async () => {
  await withMail({ world: gmailLabelWorld(), env: DEL }, async (h) => {
    const inbox = { account: "Gmail", mailbox: "INBOX", id: 900001 };
    const all = { account: "Gmail", mailbox: "[Gmail]/All Mail", id: 900001 };
    const r = await h.ok("delete_messages", { messages: [inbox, all] });
    assert.equal(r.errors.length, 0);
    assert.equal(
      callsOf(h, "delete").length,
      1,
      "no second delete through All Mail",
    );
    assert.equal(r.other_copies_removed, undefined);
    assert.deepEqual(subjects(h, "Gmail", "[Gmail]/Bin"), ["Label mail"]);
  });
});

test("delete_messages: separate Gmail copies with the same Message-ID (old draft version in All Mail) are removed too", async () => {
  const world = {
    accounts: [
      {
        name: "Gmail",
        style: "gmail",
        fullName: "Pat Example",
        emails: ["pat.example@gmail.example"],
        mailboxes: {
          "[Gmail]/Drafts": [
            {
              subject: "Plan draft",
              from: "Pat Example <pat.example@gmail.example>",
              to: ["team@team.example"],
              messageId: "plan-1@gmail.example",
              isDraft: true,
            },
          ],
          // An older server version of the same draft: same Message-ID, its own id (seen on real Gmail).
          "[Gmail]/All Mail": [
            {
              subject: "Plan draft",
              from: "Pat Example <pat.example@gmail.example>",
              to: ["team@team.example"],
              messageId: "plan-1@gmail.example",
              isDraft: true,
            },
          ],
        },
      },
    ],
  };
  await withMail({ world, env: DEL }, async (h) => {
    const ids = h.world.find("Plan draft").map((m) => m.id);
    assert.equal(
      new Set(ids).size,
      2,
      "world: the draft and a separate All Mail copy",
    );
    const r = await h.ok("delete_messages", {
      messages: [
        { account: "Gmail", mailbox: "[Gmail]/Drafts", id: Math.min(...ids) },
      ],
    });
    assert.equal(r.moved_to_trash, 1);
    assert.equal(r.other_copies_removed, 1);
    assert.deepEqual(placesOf(h, "Plan draft"), [
      "Gmail › [Gmail]/Bin",
      "Gmail › [Gmail]/Bin",
    ]);
  });
});

test("delete_messages: outside Gmail a copy with the same Message-ID in another folder is kept", async () => {
  const w = standardWorld();
  const copy = {
    subject: "Twice",
    from: "a@x.example",
    to: ["pat@example.com"],
    messageId: "same-2@x.example",
  };
  w.accounts[0].mailboxes.INBOX.push({ ...copy });
  w.accounts[0].mailboxes.Archive.push({ ...copy });
  await withMail({ world: w, env: DEL }, async (h) => {
    const inboxCopy = h.world
      .mailbox("Personal", "INBOX")
      .messages.find((m) => m.subject === "Twice");
    const r = await h.ok("delete_messages", {
      messages: [{ account: "Personal", mailbox: "INBOX", id: inboxCopy.id }],
    });
    assert.equal(r.other_copies_removed, undefined);
    assert.deepEqual(placesOf(h, "Twice"), [
      "Personal › Archive",
      "Personal › Deleted Messages",
    ]);
  });
});

test("delete_messages under an address limit can't reach mail of other addresses", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...DEL, APPLE_MAIL_ADDRESSES: "pat@example.net" },
    },
    async (h) => {
      const err = await h.fail("delete_messages", {
        messages: [refBy(h, "Lunch on Friday?")],
      });
      assert.match(err, /not available/);
      const ok = await h.ok("delete_messages", {
        messages: [refBy(h, "Invoice 42")],
      });
      assert.equal(ok.moved_to_trash, 1);
      assert.deepEqual(placesOf(h, "Lunch on Friday?"), ["Personal › INBOX"]);
    },
  );
});

test("delete tools are hidden without the delete permission", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const names = await h.toolNames();
    for (const t of ["delete_messages", "empty_mailbox"])
      assert.ok(!names.includes(t), `${t} hidden`);
  });
});

// ---------------------------------------------------------------- empty_mailbox

test("empty_mailbox takes only account and mailbox", async () => {
  await withMail({ world: standardWorld(), env: DEL }, async (h) => {
    const tool = (await h.tools()).find((x) => x.name === "empty_mailbox");
    assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), [
      "account",
      "mailbox",
    ]);
    assert.equal(tool.title, "Empty mailbox");
  });
});

test("empty_mailbox moves every message of a folder to Trash after the popup", async () => {
  const w = standardWorld();
  w.accounts[0].mailboxes["Clients/Globex"].push({
    subject: "Globex invoice",
    from: "Globex <legal@globex.example>",
    to: ["pat@example.com"],
  });
  await withMail({ world: w, env: DEL }, async (h) => {
    const r = await h.ok("empty_mailbox", {
      account: "Personal",
      mailbox: "Clients/Globex",
    });
    assert.deepEqual(r, {
      results: [
        {
          account: "Personal",
          mailbox: "Clients/Globex",
          moved_to_trash: 2,
          remaining: 0,
        },
      ],
    });
    assert.equal(
      h.popups[0],
      "Move all 2 messages in Personal › Clients/Globex to Trash?",
    );
    assert.deepEqual(subjects(h, "Personal", "Clients/Globex"), []);
    assert.deepEqual(subjects(h, "Personal", "Deleted Messages").sort(), [
      "Globex contract",
      "Globex invoice",
    ]);
  });
});

test("empty_mailbox empties only that mailbox, not its sub-mailboxes", async () => {
  const w = standardWorld();
  w.accounts[0].mailboxes.Clients = [
    {
      subject: "General client note",
      from: "x@clients.example",
      to: ["pat@example.com"],
    },
  ];
  await withMail({ world: w, env: DEL }, async (h) => {
    const r = await h.ok("empty_mailbox", {
      account: "Personal",
      mailbox: "Clients",
    });
    assert.equal(r.results.length, 1);
    assert.equal(r.results[0].moved_to_trash, 1);
    assert.deepEqual(subjects(h, "Personal", "Clients"), []);
    assert.deepEqual(subjects(h, "Personal", "Clients/Acme"), ["Acme kickoff"]);
    assert.deepEqual(subjects(h, "Personal", "Clients/Globex"), [
      "Globex contract",
    ]);
  });
});

test("empty_mailbox on Junk moves the junk to Trash", async () => {
  const w = standardWorld();
  w.accounts[2].mailboxes["Junk Email"] = [
    { subject: "Spam A", from: "s@spam.example", to: ["pat@work.example"] },
    { subject: "Spam B", from: "s@spam.example", to: ["pat@work.example"] },
  ];
  await withMail({ world: w, env: DEL }, async (h) => {
    const r = await h.ok("empty_mailbox", { account: "Work", mailbox: "junk" });
    assert.deepEqual(r.results, [
      {
        account: "Work",
        mailbox: "Junk Email",
        moved_to_trash: 2,
        remaining: 0,
      },
    ]);
    assert.equal(
      h.popups[0],
      "Move all 2 messages in Work › Junk Email to Trash?",
    );
    assert.deepEqual(subjects(h, "Work", "Deleted Items").sort(), [
      "Spam A",
      "Spam B",
    ]);
  });
});

test("empty_mailbox on the unified 'junk' alias empties every account's Junk into its own Trash", async () => {
  const w = standardWorld();
  w.accounts[0].mailboxes.Junk = [
    { subject: "P spam", from: "s@spam.example", to: ["pat@example.com"] },
  ];
  w.accounts[2].mailboxes["Junk Email"] = [
    { subject: "W spam", from: "s@spam.example", to: ["pat@work.example"] },
  ];
  await withMail({ world: w, env: DEL }, async (h) => {
    const r = await h.ok("empty_mailbox", { mailbox: "junk" });
    const byAccount = Object.fromEntries(r.results.map((x) => [x.account, x]));
    assert.deepEqual(Object.keys(byAccount).sort(), [
      "Gmail",
      "Personal",
      "Work",
    ]);
    assert.equal(byAccount.Personal.mailbox, "Junk");
    assert.equal(byAccount.Personal.moved_to_trash, 1);
    assert.equal(byAccount.Gmail.mailbox, "[Gmail]/Spam");
    assert.equal(byAccount.Gmail.moved_to_trash, 0);
    assert.equal(byAccount.Work.moved_to_trash, 1);
    assert.match(
      h.popups[0],
      /^Move all 2 messages in .*Personal › Junk.*Work › Junk Email.* to Trash\?$/,
    );
    assert.deepEqual(subjects(h, "Personal", "Deleted Messages"), ["P spam"]);
    assert.deepEqual(subjects(h, "Work", "Deleted Items"), ["W spam"]);
  });
});

test("empty_mailbox declined changes nothing", async () => {
  await withMail(
    { world: standardWorld(), env: DEL, answer: "decline" },
    async (h) => {
      const r = await h.ok("empty_mailbox", {
        account: "Personal",
        mailbox: "Clients/Acme",
      });
      assert.deepEqual(r, { status: "cancelled_by_user" });
      assert.deepEqual(subjects(h, "Personal", "Clients/Acme"), [
        "Acme kickoff",
      ]);
      assert.equal(callsOf(h, "delete").length, 0);
    },
  );
});

test("empty_mailbox in a client without popups is refused (nothing moved)", async () => {
  await withMail(
    { world: standardWorld(), env: DEL, popups: false },
    async (h) => {
      const err = await h.fail("empty_mailbox", {
        account: "Personal",
        mailbox: "Clients/Acme",
      });
      assert.match(err, /can't show one/);
      assert.match(err, /APPLE_MAIL_CONFIRM without 'delete'/);
      assert.deepEqual(subjects(h, "Personal", "Clients/Acme"), [
        "Acme kickoff",
      ]);
    },
  );
});

test("empty_mailbox without delete confirmation empties without a popup", async () => {
  await withMail(
    { world: standardWorld(), env: { ...DEL, APPLE_MAIL_CONFIRM: "send" } },
    async (h) => {
      const r = await h.ok("empty_mailbox", {
        account: "Personal",
        mailbox: "Clients/Acme",
      });
      assert.equal(r.results[0].moved_to_trash, 1);
      assert.equal(h.popups.length, 0);
    },
  );
});

const TRASH_REFUSAL =
  "Mail can't erase messages already in Trash by script. The user can choose Mailbox › Erase Deleted Items in Mail, or set the account's empty_trash_frequency (update_account).";

test("empty_mailbox on a Trash mailbox is refused before any popup, with the documented message", async (t) => {
  const w = standardWorld();
  w.accounts[0].mailboxes["Deleted Messages"] = [
    { subject: "Gone soon", from: "x@y.example", to: ["pat@example.com"] },
  ];
  w.local.Trash = [{ subject: "Local trash", from: "x@y.example" }];
  await withMail({ world: w, env: DEL }, async (h) => {
    const cases = [
      ["account alias", { account: "Personal", mailbox: "trash" }],
      ["account path", { account: "Personal", mailbox: "Deleted Messages" }],
      ["Gmail Bin", { account: "Gmail", mailbox: "[Gmail]/Bin" }],
      ["unified alias (includes every Trash)", { mailbox: "trash" }],
      ["On My Mac Trash", { mailbox: "Trash" }],
    ];
    for (const [label, args] of cases)
      await t.test(label, async () => {
        const err = await h.fail("empty_mailbox", args);
        assert.equal(err, TRASH_REFUSAL);
      });
    assert.equal(h.popups.length, 0, "never asked");
    assert.equal(callsOf(h, "delete").length, 0);
    assert.deepEqual(subjects(h, "Personal", "Deleted Messages"), [
      "Gone soon",
    ]);
    assert.deepEqual(subjects(h, null, "Trash"), ["Local trash"]);
  });
});

test("empty_mailbox on Trash is refused the same way under an address limit", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...DEL, APPLE_MAIL_ADDRESSES: "pat@example.com" },
    },
    async (h) => {
      const err = await h.fail("empty_mailbox", {
        account: "Personal",
        mailbox: "trash",
      });
      assert.equal(err, TRASH_REFUSAL);
      assert.equal(h.popups.length, 0);
    },
  );
});

test("empty_mailbox under an address limit only moves the visible messages", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...DEL, APPLE_MAIL_ADDRESSES: "pat@example.net" },
    },
    async (h) => {
      const r = await h.ok("empty_mailbox", {
        account: "Personal",
        mailbox: "INBOX",
      });
      assert.equal(r.results[0].moved_to_trash, 1);
      assert.equal(
        h.popups[0],
        "Move all 1 messages in Personal › INBOX to Trash?",
      );
      assert.deepEqual(subjects(h, "Personal", "Deleted Messages"), [
        "Invoice 42",
      ]);
      assert.equal(subjects(h, "Personal", "INBOX").length, 5);
      assert.ok(
        subjects(h, "Personal", "INBOX").includes("Lunch on Friday?"),
        "hidden mail stays",
      );
    },
  );
});

test("empty_mailbox refuses a mailbox outside APPLE_MAIL_MAILBOXES", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...DEL, APPLE_MAIL_MAILBOXES: "Personal:INBOX" },
    },
    async (h) => {
      const err = await h.fail("empty_mailbox", {
        account: "Personal",
        mailbox: "Clients/Acme",
      });
      assert.match(err, /not available/);
      assert.deepEqual(subjects(h, "Personal", "Clients/Acme"), [
        "Acme kickoff",
      ]);
      assert.equal(h.popups.length, 0);
    },
  );
});
