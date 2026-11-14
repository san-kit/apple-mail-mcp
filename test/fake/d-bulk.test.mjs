// Bulk selection shared by the organize/delete tools: `messages` vs `where`, dry runs,
// expected_count, APPLE_MAIL_MAX_BULK / limit, Gmail label copies, organize popups.
import assert from "node:assert/strict";
import { test } from "node:test";
import { standardWorld } from "../helpers/harness.mjs";
import { callsOf, placesOf, refBy, subjects, withMail } from "./d-util.mjs";

/** A world whose Personal Archive holds n messages "Note 1".."Note n". */
function bigWorld(n) {
  const w = standardWorld();
  w.accounts[0].mailboxes.Archive = Array.from({ length: n }, (_, i) => ({
    subject: `Note ${i + 1}`,
    from: "Notes <notes@notes.example>",
    to: ["pat@example.com"],
    date: new Date(Date.now() - (i + 1) * 60_000).toISOString(),
  }));
  return w;
}

const snapshot = (h) =>
  h.world
    .messages()
    .map(
      (m) => `${m.mailbox.path()}|${m.id}|${m.read}|${m.flagIndex}|${m.junk}`,
    )
    .sort()
    .join("\n");

// ---------------------------------------------------------------- messages vs where

test("bulk: passing neither messages nor where is refused", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const err = await h.fail("update_messages", { read: true });
    assert.match(err, /Pass either messages or where/);
  });
});

test("bulk: passing both messages and where is refused", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const err = await h.fail("update_messages", {
      messages: [refBy(h, "Invoice 42")],
      where: { mailbox: "INBOX", account: "Personal" },
      read: true,
    });
    assert.match(err, /not both/);
    assert.equal(h.world.find("Invoice 42")[0].read, false);
  });
});

test("bulk: where without a mailbox or filter is refused (no select-everything)", async (t) => {
  await withMail({ world: standardWorld() }, async (h) => {
    for (const where of [{}, { account: "Personal" }, { include_trash: true }])
      await t.test(JSON.stringify(where), async () => {
        const before = snapshot(h);
        const err = await h.fail("update_messages", { where, read: true });
        assert.match(err, /needs a mailbox or at least one filter/);
        assert.equal(snapshot(h), before);
      });
  });
});

test("bulk: where with only a mailbox selects every message in it", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("update_messages", {
      where: { account: "Personal", mailbox: "Clients/Acme" },
      read: true,
      dry_run: true,
    });
    assert.equal(r.would_affect, 1);
    assert.equal(r.sample[0].subject, "Acme kickoff");
  });
});

test("bulk: where with an alias and no account spans every account's inbox", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("update_messages", {
      where: { mailbox: "inbox", from: "boss@work.example" },
      flag_color: "red",
    });
    assert.equal(r.updated, 2);
    assert.equal(h.world.find("Bcc copy")[0].flagged, true);
    assert.equal(h.world.find("Quarterly report")[0].flagged, true);
  });
});

test("bulk: where filters (attachments, recipient, read state, flag color) select exactly the matches", async (t) => {
  await withMail({ world: standardWorld() }, async (h) => {
    const cases = [
      [
        { account: "Personal", mailbox: "INBOX", has_attachments: true },
        ["Invoice 42"],
      ],
      [{ account: "Personal", to: "pat@example.net" }, ["Invoice 42"]],
      [
        { account: "Personal", mailbox: "INBOX", unread: false },
        ["Flagged task"],
      ],
      [{ flag_color: "blue" }, ["Flagged task"]],
    ];
    for (const [where, expected] of cases)
      await t.test(JSON.stringify(where), async () => {
        const r = await h.ok("move_messages", {
          where,
          to_account: "Personal",
          to_mailbox: "Archive",
          dry_run: true,
        });
        assert.equal(r.would_affect, expected.length);
        assert.deepEqual(
          r.sample.map((s) => s.subject),
          expected,
        );
      });
  });
});

test("bulk: where without a mailbox skips Junk unless include_junk", async () => {
  const w = standardWorld();
  w.accounts[0].mailboxes.Junk = [
    {
      subject: "Prize offer",
      from: "Prize <win@prize.example>",
      to: ["pat@example.com"],
    },
  ];
  w.accounts[0].mailboxes.INBOX.push({
    subject: "Prize results",
    from: "Prize <win@prize.example>",
    to: ["pat@example.com"],
  });
  await withMail({ world: w }, async (h) => {
    const plain = await h.ok("update_messages", {
      where: { from: "win@prize.example" },
      read: true,
      dry_run: true,
    });
    assert.deepEqual(
      plain.sample.map((s) => s.subject),
      ["Prize results"],
    );
    const withJunk = await h.ok("update_messages", {
      where: { from: "win@prize.example", include_junk: true },
      read: true,
      dry_run: true,
    });
    assert.deepEqual(withJunk.sample.map((s) => s.subject).sort(), [
      "Prize offer",
      "Prize results",
    ]);
  });
});

// ---------------------------------------------------------------- dry runs

test("bulk dry_run reports would_affect, a sample and the next step, and changes nothing", async () => {
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_CONFIRM: "organize" } },
    async (h) => {
      const before = snapshot(h);
      const r = await h.ok("move_messages", {
        where: {
          account: "Personal",
          mailbox: "INBOX",
          from: "alex@friends.example",
        },
        to_account: "Personal",
        to_mailbox: "Archive",
        dry_run: true,
      });
      assert.equal(r.dry_run, true);
      assert.equal(r.action, "move to Archive");
      assert.equal(r.would_affect, 2);
      assert.deepEqual(
        r.sample.map((s) => s.subject),
        ["Lunch on Friday?", "Flagged task"],
      );
      assert.equal(r.sample[0].account, "Personal");
      assert.equal(r.sample[0].mailbox, "INBOX");
      assert.match(r.next, /without dry_run \(and expected_count: 2\)/);
      assert.equal(snapshot(h), before);
      assert.equal(callsOf(h, "move").length, 0);
      assert.equal(h.popups.length, 0, "a dry run never asks");
    },
  );
});

test("bulk dry_run with a messages list reports those messages", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("archive_messages", {
      messages: [refBy(h, "Invoice 42"), refBy(h, "Gmail hello")],
      dry_run: true,
    });
    assert.equal(r.would_affect, 2);
    assert.deepEqual(r.sample.map((s) => s.subject).sort(), [
      "Gmail hello",
      "Invoice 42",
    ]);
    assert.deepEqual(placesOf(h, "Invoice 42"), ["Personal › INBOX"]);
  });
});

test("bulk dry_run samples at most 20 messages but counts all of them", async () => {
  await withMail({ world: bigWorld(25) }, async (h) => {
    const r = await h.ok("update_messages", {
      where: { account: "Personal", mailbox: "Archive" },
      read: true,
      dry_run: true,
    });
    assert.equal(r.would_affect, 25);
    assert.equal(r.sample.length, 20);
    assert.equal(r.sample[0].subject, "Note 1", "newest first");
  });
});

// ---------------------------------------------------------------- expected_count

test("bulk expected_count that no longer matches aborts without changing anything", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const before = snapshot(h);
    const err = await h.fail("move_messages", {
      where: { account: "Personal", from: "alex@friends.example" },
      to_account: "Personal",
      to_mailbox: "Archive",
      expected_count: 3,
    });
    assert.match(
      err,
      /Expected 3 messages but 2 match now; nothing was changed/,
    );
    assert.equal(snapshot(h), before);
    assert.equal(callsOf(h, "move").length, 0);
  });
});

test("bulk expected_count that matches lets the change go ahead", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("move_messages", {
      where: { account: "Personal", from: "alex@friends.example" },
      to_account: "Personal",
      to_mailbox: "Archive",
      expected_count: 2,
    });
    assert.equal(r.count, 2);
    assert.deepEqual(subjects(h, "Personal", "Archive").sort(), [
      "Flagged task",
      "Lunch on Friday?",
    ]);
  });
});

test("bulk expected_count also checks a messages list", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const err = await h.fail("update_messages", {
      messages: [refBy(h, "Invoice 42")],
      read: true,
      expected_count: 2,
    });
    assert.match(err, /Expected 2 messages but 1 match/);
    assert.equal(h.world.find("Invoice 42")[0].read, false);
  });
});

// ---------------------------------------------------------------- MAX_BULK and limit

test("bulk: more refs than APPLE_MAIL_MAX_BULK are refused before anything changes", async () => {
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_MAX_BULK: "2" } },
    async (h) => {
      const err = await h.fail("update_messages", {
        messages: ["Lunch on Friday?", "Invoice 42", "Bcc copy"].map((s) =>
          refBy(h, s),
        ),
        read: true,
      });
      assert.match(err, /3 messages given; this server allows at most 2/);
      assert.equal(h.world.find("Lunch on Friday?")[0].read, false);
    },
  );
});

test("bulk: a where selection matching more than APPLE_MAIL_MAX_BULK is refused", async () => {
  await withMail(
    { world: bigWorld(5), env: { APPLE_MAIL_MAX_BULK: "3" } },
    async (h) => {
      const before = snapshot(h);
      const err = await h.fail("update_messages", {
        where: { account: "Personal", mailbox: "Archive" },
        read: true,
      });
      assert.match(
        err,
        /5 messages match, more than the 3 this call may touch/,
      );
      assert.equal(snapshot(h), before);
    },
  );
});

test("bulk: a dry run over the cap still reports the full count", async () => {
  await withMail(
    { world: bigWorld(5), env: { APPLE_MAIL_MAX_BULK: "3" } },
    async (h) => {
      const r = await h.ok("update_messages", {
        where: { account: "Personal", mailbox: "Archive" },
        read: true,
        dry_run: true,
      });
      assert.equal(r.would_affect, 5);
    },
  );
});

test("bulk: limit lowers the cap for one call", async () => {
  await withMail({ world: bigWorld(4) }, async (h) => {
    const err = await h.fail("update_messages", {
      where: { account: "Personal", mailbox: "Archive" },
      read: true,
      limit: 3,
    });
    assert.match(err, /4 messages match, more than the 3/);
    const ok = await h.ok("update_messages", {
      where: { account: "Personal", mailbox: "Archive" },
      read: true,
      limit: 4,
    });
    assert.equal(ok.updated, 4);
  });
});

test("bulk: limit cannot raise the cap above APPLE_MAIL_MAX_BULK", async () => {
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_MAX_BULK: "2" } },
    async (h) => {
      const err = await h.fail("update_messages", {
        messages: ["Lunch on Friday?", "Invoice 42", "Bcc copy"].map((s) =>
          refBy(h, s),
        ),
        read: true,
        limit: 50,
      });
      assert.match(err, /at most 2/);
    },
  );
});

test("bulk: limit outside 1..5000 is rejected by the input schema", async (t) => {
  await withMail({ world: standardWorld() }, async (h) => {
    for (const limit of [0, 5001])
      await t.test(`limit ${limit}`, async () => {
        const r = await h.call("update_messages", {
          messages: [refBy(h, "Invoice 42")],
          read: true,
          limit,
        });
        assert.equal(r.error, true);
        assert.equal(h.world.find("Invoice 42")[0].read, false);
      });
  });
});

// ---------------------------------------------------------------- Gmail label copies

test("bulk: a Gmail email in INBOX and All Mail counts once in a where selection (the inbox copy)", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    assert.equal(
      h.world.find("Gmail hello").length,
      2,
      "world: INBOX + All Mail",
    );
    const r = await h.ok("archive_messages", {
      where: { account: "Gmail", subject: "Gmail hello" },
      dry_run: true,
    });
    assert.equal(r.would_affect, 1);
    assert.equal(r.sample[0].mailbox, "INBOX");
  });
});

test("bulk: acting on a Gmail where selection touches the email once", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("set_junk", {
      where: { account: "Gmail", subject: "Shared doc" },
      junk: true,
    });
    assert.equal(r.count, 1);
    assert.equal(callsOf(h, "move").length, 1);
    assert.ok(subjects(h, "Gmail", "[Gmail]/Spam").includes("Shared doc"));
  });
});

test("bulk: outside Gmail, two copies with the same Message-ID are separate emails", async () => {
  const w = standardWorld();
  const copy = {
    subject: "Twice",
    from: "a@x.example",
    to: ["pat@example.com"],
    messageId: "same-1@x.example",
  };
  w.accounts[0].mailboxes.INBOX.push({ ...copy });
  w.accounts[0].mailboxes.Archive.push({ ...copy });
  await withMail({ world: w }, async (h) => {
    const r = await h.ok("update_messages", {
      where: { account: "Personal", subject: "Twice" },
      read: true,
    });
    assert.equal(r.updated, 2);
    assert.deepEqual(
      h.world.find("Twice").map((m) => m.read),
      [true, true],
    );
  });
});

// ---------------------------------------------------------------- organize popups

test("bulk with APPLE_MAIL_CONFIRM=organize: the popup names the count, target and sample; accept moves", async () => {
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_CONFIRM: "organize" } },
    async (h) => {
      const r = await h.ok("move_messages", {
        messages: [refBy(h, "Lunch on Friday?"), refBy(h, "Invoice 42")],
        to_account: "Personal",
        to_mailbox: "Archive",
      });
      assert.equal(r.count, 2);
      assert.equal(h.popups.length, 1);
      assert.match(h.popups[0], /^Move 2 message\(s\) to Personal › Archive\?/);
      assert.match(
        h.popups[0],
        /Alex Friend <alex@friends\.example> — Lunch on Friday\?/,
      );
      assert.match(
        h.popups[0],
        /Billing <billing@vendor\.example> — Invoice 42/,
      );
      assert.deepEqual(subjects(h, "Personal", "Archive").sort(), [
        "Invoice 42",
        "Lunch on Friday?",
      ]);
    },
  );
});

test("bulk with APPLE_MAIL_CONFIRM=organize: declining changes nothing", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { APPLE_MAIL_CONFIRM: "organize" },
      answer: "decline",
    },
    async (h) => {
      const before = snapshot(h);
      const r = await h.ok("update_messages", {
        where: { account: "Personal", from: "alex@friends.example" },
        read: true,
      });
      assert.deepEqual(r, { status: "cancelled_by_user", would_affect: 2 });
      assert.match(h.popups[0], /^Change 2 message\(s\)\?/);
      assert.equal(snapshot(h), before);
    },
  );
});

test("bulk with APPLE_MAIL_CONFIRM=organize in a client without popups is refused with the setting to change", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { APPLE_MAIL_CONFIRM: "organize" },
      popups: false,
    },
    async (h) => {
      const err = await h.fail("archive_messages", {
        messages: [refBy(h, "Invoice 42")],
      });
      assert.match(err, /can't show one/);
      assert.match(err, /APPLE_MAIL_CONFIRM without 'organize'/);
      assert.deepEqual(placesOf(h, "Invoice 42"), ["Personal › INBOX"]);
    },
  );
});

test("bulk: without organize confirmation no popup is shown", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    await h.ok("archive_messages", { messages: [refBy(h, "Invoice 42")] });
    assert.equal(h.popups.length, 0);
    assert.deepEqual(placesOf(h, "Invoice 42"), ["Personal › Archive"]);
  });
});

test("bulk: a where selection with no match changes nothing and asks nothing", async () => {
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_CONFIRM: "organize" } },
    async (h) => {
      const r = await h.ok("move_messages", {
        where: { subject: "no such subject anywhere" },
        to_account: "Personal",
        to_mailbox: "Archive",
      });
      assert.deepEqual(r, { count: 0, note: "No messages matched." });
      assert.equal(h.popups.length, 0);
    },
  );
});
