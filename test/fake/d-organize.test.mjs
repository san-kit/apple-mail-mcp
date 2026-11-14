// Organizing: update_messages, move_messages, copy_messages, archive_messages, set_junk.
// Each test checks the tool result AND the simulated Mail afterwards.
import assert from "node:assert/strict";
import { test } from "node:test";
import { standardWorld } from "../helpers/harness.mjs";
import {
  callsOf,
  intercept,
  placesOf,
  refBy,
  subjects,
  withMail,
} from "./d-util.mjs";

const one = (h, subject) => {
  const all = h.world.find(subject);
  assert.equal(all.length, 1, `exactly one "${subject}" expected`);
  return all[0];
};

// ---------------------------------------------------------------- update_messages

test("update_messages read=true marks an unread message read", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    assert.equal(one(h, "Lunch on Friday?").read, false);
    const r = await h.ok("update_messages", {
      messages: [refBy(h, "Lunch on Friday?")],
      read: true,
    });
    assert.deepEqual(r, { updated: 1, errors: [] });
    assert.equal(one(h, "Lunch on Friday?").read, true);
  });
});

test("update_messages read=false marks a read message unread", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    assert.equal(one(h, "Flagged task").read, true);
    await h.ok("update_messages", {
      messages: [refBy(h, "Flagged task")],
      read: false,
    });
    assert.equal(one(h, "Flagged task").read, false);
  });
});

test("update_messages flagged=true without a color flags red (flag index 0)", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    await h.ok("update_messages", {
      messages: [refBy(h, "Lunch on Friday?")],
      flagged: true,
    });
    const m = one(h, "Lunch on Friday?");
    assert.equal(m.flagged, true);
    assert.equal(m.flagIndex, 0);
  });
});

test("update_messages flagged=true keeps the color of an already flagged message", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    assert.equal(one(h, "Flagged task").flagIndex, 4);
    await h.ok("update_messages", {
      messages: [refBy(h, "Flagged task")],
      flagged: true,
    });
    const m = one(h, "Flagged task");
    assert.equal(m.flagged, true);
    assert.equal(m.flagIndex, 4, "blue flag must not be reset to red");
  });
});

test("update_messages flagged=false removes the flag", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    await h.ok("update_messages", {
      messages: [refBy(h, "Flagged task")],
      flagged: false,
    });
    assert.equal(one(h, "Flagged task").flagged, false);
    const listed = await h.ok("list_messages", {
      account: "Personal",
      subject: "Flagged task",
    });
    assert.equal(listed.messages[0].flagged, false);
    assert.equal(listed.messages[0].flag_color, undefined);
  });
});

test("update_messages flag_color sets Mail's flag index for every color", async (t) => {
  await withMail({ world: standardWorld() }, async (h) => {
    const colors = [
      "red",
      "orange",
      "yellow",
      "green",
      "blue",
      "purple",
      "gray",
    ];
    for (const [i, color] of colors.entries())
      await t.test(`${color} → flag index ${i}`, async () => {
        await h.ok("update_messages", {
          messages: [refBy(h, "Lunch on Friday?")],
          flag_color: color,
        });
        const m = one(h, "Lunch on Friday?");
        assert.equal(m.flagged, true);
        assert.equal(m.flagIndex, i);
        const listed = await h.ok("list_messages", {
          account: "Personal",
          subject: "Lunch on Friday?",
        });
        assert.equal(listed.messages[0].flag_color, color);
      });
  });
});

test("update_messages background_color sets the row color and 'none' clears it", async (t) => {
  await withMail({ world: standardWorld() }, async (h) => {
    for (const color of ["yellow", "purple", "none"])
      await t.test(`background ${color}`, async () => {
        await h.ok("update_messages", {
          messages: [refBy(h, "Invoice 42")],
          background_color: color,
        });
        assert.equal(one(h, "Invoice 42").bg, color);
      });
  });
});

test("update_messages junk=true sets junk status without moving the message", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    await h.ok("update_messages", {
      messages: [refBy(h, "Weekly newsletter")],
      junk: true,
    });
    const m = one(h, "Weekly newsletter");
    assert.equal(m.junk, true);
    assert.deepEqual(placesOf(h, "Weekly newsletter"), ["Personal › INBOX"]);
    assert.equal(callsOf(h, "move").length, 0);
  });
});

test("update_messages junk=false clears junk status", async () => {
  const w = standardWorld();
  w.accounts[0].mailboxes.INBOX[1].junk = true;
  await withMail({ world: w }, async (h) => {
    assert.equal(one(h, "Weekly newsletter").junk, true);
    await h.ok("update_messages", {
      messages: [refBy(h, "Weekly newsletter")],
      junk: false,
    });
    assert.equal(one(h, "Weekly newsletter").junk, false);
  });
});

test("update_messages with nothing to change is refused and runs nothing in Mail", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const scripts = h.mail.scripts.length;
    const err = await h.fail("update_messages", {
      messages: [refBy(h, "Lunch on Friday?")],
    });
    assert.match(err, /Nothing to change/);
    assert.equal(h.mail.scripts.length, scripts, "no script was sent to Mail");
  });
});

test("update_messages applies read, flag color, background and junk in one call", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    await h.ok("update_messages", {
      messages: [refBy(h, "Lunch on Friday?")],
      read: true,
      flag_color: "green",
      background_color: "blue",
      junk: true,
    });
    const m = one(h, "Lunch on Friday?");
    assert.deepEqual(
      {
        read: m.read,
        flagged: m.flagged,
        idx: m.flagIndex,
        bg: m.bg,
        junk: m.junk,
      },
      { read: true, flagged: true, idx: 3, bg: "blue", junk: true },
    );
  });
});

test("update_messages changes only the given messages", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("update_messages", {
      messages: [
        refBy(h, "Lunch on Friday?"),
        refBy(h, "Invoice 42"),
        refBy(h, "Gmail hello"),
      ],
      read: true,
    });
    assert.equal(r.updated, 3);
    for (const s of ["Lunch on Friday?", "Invoice 42", "Gmail hello"])
      assert.equal(h.world.find(s)[0].read, true, s);
    for (const s of [
      "Weekly newsletter",
      "Hello catch-all",
      "Quarterly report",
    ])
      assert.equal(one(h, s).read, false, `${s} untouched`);
  });
});

test("update_messages: a message that vanished after selection is reported; the others are still updated", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const refs = ["Lunch on Friday?", "Weekly newsletter", "Invoice 42"].map(
      (s) => refBy(h, s),
    );
    // Between the selection and the change, a server sync removes the newsletter.
    intercept(h, (_lang, script) => {
      if (!script.includes("res.updated++")) return;
      const mb = h.world.mailbox("Personal", "INBOX");
      mb.messages = mb.messages.filter(
        (m) => m.subject !== "Weekly newsletter",
      );
    });
    const r = await h.ok("update_messages", { messages: refs, read: true });
    assert.equal(r.updated, 2);
    assert.equal(r.errors.length, 1);
    assert.deepEqual(r.errors[0].message, refs[1]);
    assert.match(r.errors[0].error, /not in Personal › INBOX/);
    assert.equal(one(h, "Lunch on Friday?").read, true);
    assert.equal(one(h, "Invoice 42").read, true);
  });
});

test("update_messages with an unknown id refuses the whole call before changing anything", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const err = await h.fail("update_messages", {
      messages: [
        refBy(h, "Lunch on Friday?"),
        { account: "Personal", mailbox: "INBOX", id: 987654 },
      ],
      read: true,
    });
    assert.match(err, /987654/);
    assert.equal(one(h, "Lunch on Friday?").read, false, "no partial change");
  });
});

test("update_messages via where changes every match (all inbox mail from one sender)", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("update_messages", {
      where: { from: "alex@friends.example" },
      flag_color: "orange",
    });
    assert.equal(r.updated, 2);
    assert.equal(one(h, "Lunch on Friday?").flagIndex, 1);
    assert.equal(one(h, "Flagged task").flagIndex, 1);
    assert.equal(one(h, "Invoice 42").flagged, false);
  });
});

// ---------------------------------------------------------------- move_messages

test("move_messages returns the NEW ref: the id changes and the old ref stops working", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const from = refBy(h, "Lunch on Friday?");
    const r = await h.ok("move_messages", {
      messages: [from],
      to_account: "Personal",
      to_mailbox: "Clients/Acme",
    });
    assert.equal(r.count, 1);
    const res = r.results[0];
    assert.deepEqual(res.from, from);
    assert.equal(res.to.account, "Personal");
    assert.equal(res.to.mailbox, "Clients/Acme");
    assert.notEqual(res.to.id, from.id, "Mail assigns a new id on move");
    const m = one(h, "Lunch on Friday?");
    assert.equal(m.id, res.to.id);
    assert.deepEqual(placesOf(h, "Lunch on Friday?"), [
      "Personal › Clients/Acme",
    ]);
    const got = await h.ok("get_message", { message: res.to });
    assert.equal(got.subject, "Lunch on Friday?");
    assert.match(await h.fail("get_message", { message: from }), /Ids change/);
  });
});

test("move_messages resolves an alias destination per account (archive → Archive)", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("move_messages", {
      messages: [refBy(h, "Invoice 42")],
      to_account: "Personal",
      to_mailbox: "archive",
    });
    assert.equal(r.results[0].to.mailbox, "Archive");
    assert.deepEqual(subjects(h, "Personal", "Archive"), ["Invoice 42"]);
  });
});

test("move_messages to the alias junk of an Exchange account lands in 'Junk Email'", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("move_messages", {
      messages: [refBy(h, "Team update")],
      to_account: "Work",
      to_mailbox: "junk",
    });
    assert.equal(r.results[0].to.mailbox, "Junk Email");
    assert.deepEqual(placesOf(h, "Team update"), ["Work › Junk Email"]);
  });
});

test("move_messages moves into another account", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("move_messages", {
      messages: [refBy(h, "Hello catch-all")],
      to_account: "Work",
      to_mailbox: "Archive",
    });
    assert.deepEqual(
      { account: r.results[0].to.account, mailbox: r.results[0].to.mailbox },
      { account: "Work", mailbox: "Archive" },
    );
    assert.deepEqual(placesOf(h, "Hello catch-all"), ["Work › Archive"]);
  });
});

test("move_messages moves into an On My Mac mailbox (account null)", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("move_messages", {
      messages: [refBy(h, "Quarterly report")],
      to_mailbox: "Projects",
    });
    assert.equal(r.results[0].to.account, null);
    assert.equal(r.results[0].to.mailbox, "Projects");
    assert.deepEqual(subjects(h, null, "Projects").sort(), [
      "Local note",
      "Quarterly report",
    ]);
  });
});

test("move_messages to the mailbox it is already in reports 'already there' and moves nothing", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const from = refBy(h, "Lunch on Friday?");
    const r = await h.ok("move_messages", {
      messages: [from],
      to_account: "Personal",
      to_mailbox: "INBOX",
    });
    assert.equal(r.results[0].note, "already there");
    assert.deepEqual(r.results[0].to, from);
    assert.equal(callsOf(h, "move").length, 0);
    assert.equal(one(h, "Lunch on Friday?").id, from.id);
  });
});

test("move_messages refuses a unified destination (alias without account) per message", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("move_messages", {
      messages: [refBy(h, "Acme kickoff")],
      to_mailbox: "inbox",
    });
    assert.equal(r.count, 0);
    assert.match(r.results[0].error, /concrete mailbox/);
    assert.deepEqual(placesOf(h, "Acme kickoff"), ["Personal › Clients/Acme"]);
    assert.equal(callsOf(h, "move").length, 0);
  });
});

test("move_messages with an ambiguous mailbox name asks for the account", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const err = await h.fail("move_messages", {
      messages: [refBy(h, "Invoice 42")],
      to_mailbox: "Archive",
    });
    assert.match(err, /several accounts/);
    assert.deepEqual(placesOf(h, "Invoice 42"), ["Personal › INBOX"]);
  });
});

test("move_messages to a mailbox that doesn't exist fails and lists the valid ones", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const err = await h.fail("move_messages", {
      messages: [refBy(h, "Invoice 42")],
      to_account: "Personal",
      to_mailbox: "Receipts",
    });
    assert.match(err, /Mailbox "Receipts" is not available/);
    assert.match(err, /Clients\/Acme/);
    assert.equal(callsOf(h, "move").length, 0);
  });
});

test("move_messages refuses a destination outside APPLE_MAIL_MAILBOXES", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { APPLE_MAIL_MAILBOXES: "Personal:INBOX, Personal:Archive" },
    },
    async (h) => {
      const err = await h.fail("move_messages", {
        messages: [refBy(h, "Lunch on Friday?")],
        to_account: "Personal",
        to_mailbox: "Clients/Acme",
      });
      assert.match(err, /not available/);
      assert.deepEqual(placesOf(h, "Lunch on Friday?"), ["Personal › INBOX"]);
      assert.equal(callsOf(h, "move").length, 0);
    },
  );
});

test("move_messages refuses a source message outside APPLE_MAIL_MAILBOXES", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { APPLE_MAIL_MAILBOXES: "Personal:INBOX, Personal:Archive" },
    },
    async (h) => {
      const err = await h.fail("move_messages", {
        messages: [refBy(h, "Acme kickoff")],
        to_account: "Personal",
        to_mailbox: "Archive",
      });
      assert.match(err, /not available/);
      assert.deepEqual(placesOf(h, "Acme kickoff"), [
        "Personal › Clients/Acme",
      ]);
    },
  );
});

test("move_messages within the allowed mailboxes works under APPLE_MAIL_MAILBOXES", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { APPLE_MAIL_MAILBOXES: "Personal:INBOX, Personal:Archive" },
    },
    async (h) => {
      const r = await h.ok("move_messages", {
        messages: [refBy(h, "Lunch on Friday?")],
        to_account: "Personal",
        to_mailbox: "Archive",
      });
      assert.equal(r.count, 1);
      assert.deepEqual(placesOf(h, "Lunch on Friday?"), ["Personal › Archive"]);
    },
  );
});

test("move_messages moves several messages and returns one new ref each", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const refs = ["Lunch on Friday?", "Invoice 42", "Bcc copy"].map((s) =>
      refBy(h, s),
    );
    const r = await h.ok("move_messages", {
      messages: refs,
      to_account: "Personal",
      to_mailbox: "Clients/Globex",
    });
    assert.equal(r.count, 3);
    const newIds = r.results.map((x) => x.to.id);
    assert.equal(new Set(newIds).size, 3);
    const inGlobex = h.world.mailbox("Personal", "Clients/Globex").messages;
    for (const id of newIds)
      assert.ok(
        inGlobex.some((m) => m.id === id),
        `id ${id} in Globex`,
      );
    assert.equal(inGlobex.length, 4);
  });
});

test("move_messages reports a move the Exchange server undid, with the message's current ref", async () => {
  const w = { ...standardWorld(), undoMovesInto: ["Work:Projects"] };
  w.accounts[2].mailboxes.Projects = [];
  await withMail({ world: w }, async (h) => {
    const from = refBy(h, "Quarterly report");
    const r = await h.ok("move_messages", {
      messages: [from],
      to_account: "Work",
      to_mailbox: "Projects",
    });
    assert.equal(r.count, 0);
    assert.match(r.results[0].error, /The server undid this move/);
    const now = one(h, "Quarterly report");
    assert.deepEqual(placesOf(h, "Quarterly report"), ["Work › Inbox"]);
    assert.deepEqual(r.results[0].current, {
      account: "Work",
      mailbox: "Inbox",
      id: now.id,
    });
    assert.notEqual(now.id, from.id);
  });
});

// ---------------------------------------------------------------- copy_messages

test("copy_messages keeps the original and returns the copy's new ref", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const from = refBy(h, "Invoice 42");
    const r = await h.ok("copy_messages", {
      messages: [from],
      to_account: "Personal",
      to_mailbox: "Clients/Acme",
    });
    assert.equal(r.count, 1);
    assert.equal(r.results[0].to.mailbox, "Clients/Acme");
    assert.notEqual(r.results[0].to.id, from.id);
    assert.deepEqual(placesOf(h, "Invoice 42"), [
      "Personal › Clients/Acme",
      "Personal › INBOX",
    ]);
    assert.equal(callsOf(h, "duplicate").length, 1);
    assert.equal(callsOf(h, "move").length, 0);
  });
});

test("copy_messages copies into another account", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("copy_messages", {
      messages: [refBy(h, "Quarterly report")],
      to_account: "Personal",
      to_mailbox: "Archive",
    });
    assert.equal(r.results[0].to.account, "Personal");
    assert.deepEqual(placesOf(h, "Quarterly report"), [
      "Personal › Archive",
      "Work › Inbox",
    ]);
  });
});

test("copy_messages into the same mailbox reports 'already there' and makes no copy", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("copy_messages", {
      messages: [refBy(h, "Invoice 42")],
      to_account: "Personal",
      to_mailbox: "INBOX",
    });
    assert.equal(r.results[0].note, "already there");
    assert.equal(h.world.find("Invoice 42").length, 1);
  });
});

// ---------------------------------------------------------------- archive_messages

test("archive_messages moves iCloud mail to the account's Archive", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("archive_messages", {
      messages: [refBy(h, "Weekly newsletter")],
    });
    assert.equal(r.count, 1);
    assert.deepEqual(r.results[0].to.mailbox, "Archive");
    assert.deepEqual(placesOf(h, "Weekly newsletter"), ["Personal › Archive"]);
  });
});

test("archive_messages moves Gmail mail to [Gmail]/All Mail and out of the inbox", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("archive_messages", {
      messages: [refBy(h, "Gmail hello")],
    });
    assert.equal(r.count, 1);
    assert.equal(r.results[0].to.account, "Gmail");
    assert.equal(r.results[0].to.mailbox, "[Gmail]/All Mail");
    assert.ok(!subjects(h, "Gmail", "INBOX").includes("Gmail hello"));
    assert.ok(subjects(h, "Gmail", "[Gmail]/All Mail").includes("Gmail hello"));
  });
});

test("archive_messages moves Exchange mail to its Archive folder", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("archive_messages", {
      messages: [refBy(h, "Quarterly report")],
    });
    assert.equal(r.results[0].to.mailbox, "Archive");
    assert.deepEqual(placesOf(h, "Quarterly report"), ["Work › Archive"]);
  });
});

test("archive_messages reports an account without Archive per message and moves nothing", async () => {
  const world = {
    accounts: [
      {
        name: "Plain",
        noArchive: true,
        emails: ["me@plain.example"],
        mailboxes: {
          INBOX: [
            {
              subject: "Keep me",
              from: "x@other.example",
              to: ["me@plain.example"],
            },
          ],
        },
      },
    ],
  };
  await withMail({ world }, async (h) => {
    const r = await h.ok("archive_messages", {
      messages: [refBy(h, "Keep me")],
    });
    assert.equal(r.count, 0);
    assert.match(r.results[0].error, /has no Archive mailbox/);
    assert.deepEqual(placesOf(h, "Keep me"), ["Plain › INBOX"]);
    assert.equal(callsOf(h, "move").length, 0);
  });
});

test("archive_messages refuses On My Mac messages but still archives the others in the batch", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("archive_messages", {
      messages: [refBy(h, "Local note"), refBy(h, "Invoice 42")],
    });
    assert.equal(r.count, 1);
    const local = r.results.find((x) => x.from.account === null);
    assert.match(local.error, /On My Mac messages have no Archive/);
    assert.deepEqual(placesOf(h, "Local note"), ["On My Mac › Projects"]);
    assert.deepEqual(placesOf(h, "Invoice 42"), ["Personal › Archive"]);
  });
});

// ---------------------------------------------------------------- set_junk

test("set_junk junk=true marks the message junk and moves it to the account's Junk", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("set_junk", {
      messages: [refBy(h, "Weekly newsletter")],
      junk: true,
    });
    assert.equal(r.count, 1);
    assert.equal(r.results[0].to.mailbox, "Junk");
    const m = one(h, "Weekly newsletter");
    assert.equal(m.junk, true);
    assert.deepEqual(placesOf(h, "Weekly newsletter"), ["Personal › Junk"]);
  });
});

test("set_junk junk=true on Gmail moves to [Gmail]/Spam", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("set_junk", {
      messages: [refBy(h, "Shared doc")],
      junk: true,
    });
    assert.equal(r.results[0].to.mailbox, "[Gmail]/Spam");
    assert.ok(subjects(h, "Gmail", "[Gmail]/Spam").includes("Shared doc"));
    assert.ok(!subjects(h, "Gmail", "INBOX").includes("Shared doc"));
  });
});

test("set_junk junk=false clears junk and moves the message back to the Inbox", async () => {
  const w = standardWorld();
  w.accounts[0].mailboxes.Junk = [
    {
      subject: "Real invite",
      from: "Host <host@party.example>",
      to: ["pat@example.com"],
      junk: true,
    },
  ];
  w.accounts[2].mailboxes["Junk Email"] = [
    {
      subject: "Work invite",
      from: "Host <host@party.example>",
      to: ["pat@work.example"],
      junk: true,
    },
  ];
  await withMail({ world: w }, async (h) => {
    const r = await h.ok("set_junk", {
      messages: [refBy(h, "Real invite"), refBy(h, "Work invite")],
      junk: false,
    });
    assert.equal(r.count, 2);
    assert.deepEqual(placesOf(h, "Real invite"), ["Personal › INBOX"]);
    assert.deepEqual(placesOf(h, "Work invite"), ["Work › Inbox"]);
    assert.equal(one(h, "Real invite").junk, false);
    assert.equal(one(h, "Work invite").junk, false);
  });
});

test("set_junk move=false only marks the message and leaves it where it is", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("set_junk", {
      messages: [refBy(h, "Weekly newsletter")],
      junk: true,
      move: false,
    });
    assert.deepEqual(r, { marked: 1, junk: true });
    assert.equal(one(h, "Weekly newsletter").junk, true);
    assert.deepEqual(placesOf(h, "Weekly newsletter"), ["Personal › INBOX"]);
    assert.equal(callsOf(h, "move").length, 0);
  });
});

test("set_junk on an On My Mac message reports that there is no Junk mailbox", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("set_junk", {
      messages: [refBy(h, "Local note")],
      junk: true,
    });
    assert.equal(r.count, 0);
    assert.match(r.results[0].error, /no Junk\/Inbox mailbox/);
    assert.deepEqual(placesOf(h, "Local note"), ["On My Mac › Projects"]);
  });
});

test("organize tools are hidden in read-only mode", async () => {
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_READ_ONLY: "true" } },
    async (h) => {
      const names = await h.toolNames();
      for (const t of [
        "update_messages",
        "move_messages",
        "copy_messages",
        "archive_messages",
        "set_junk",
      ])
        assert.ok(!names.includes(t), `${t} hidden`);
    },
  );
});
