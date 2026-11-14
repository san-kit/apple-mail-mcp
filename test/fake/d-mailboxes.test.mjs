// Folders: create_mailbox and rename_mailbox.
import assert from "node:assert/strict";
import { test } from "node:test";
import { standardWorld } from "../helpers/harness.mjs";
import { callsOf, placesOf, subjects, withMail } from "./d-util.mjs";

const FOLDER_NOTE =
  /Outlook\/Exchange accounts may not accept folders created or renamed by script/;

// ---------------------------------------------------------------- create_mailbox

test("create_mailbox creates a top-level folder in an account", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("create_mailbox", {
      account: "Personal",
      path: "Receipts",
    });
    assert.deepEqual(r, {
      created: true,
      account: "Personal",
      path: "Receipts",
    });
    const mb = h.world.mailbox("Personal", "Receipts");
    assert.ok(mb);
    assert.equal(mb.parent, null);
    const listed = await h.ok("list_mailboxes", { account: "Personal" });
    assert.ok(listed.accounts[0].mailboxes.some((m) => m.path === "Receipts"));
  });
});

test("create_mailbox 'Parent/Child' creates the missing parent too", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("create_mailbox", {
      account: "Personal",
      path: "Travel/2026",
    });
    assert.equal(r.created, true);
    assert.equal(r.path, "Travel/2026");
    const child = h.world.mailbox("Personal", "Travel/2026");
    assert.ok(child);
    assert.equal(child.parent.name, "Travel");
    assert.ok(h.world.mailbox("Personal", "Travel"));
  });
});

test("create_mailbox nests under an existing parent without touching its messages", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    await h.ok("create_mailbox", {
      account: "Personal",
      path: "Clients/Initech",
    });
    const clients = h.world.mailbox("Personal", "Clients");
    assert.deepEqual(
      clients.children.map((c) => c.name),
      ["Acme", "Globex", "Initech"],
    );
    assert.deepEqual(subjects(h, "Personal", "Clients/Acme"), ["Acme kickoff"]);
  });
});

test("create_mailbox without an account creates an On My Mac folder", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("create_mailbox", { path: "Archive 2025" });
    assert.deepEqual(r, { created: true, account: null, path: "Archive 2025" });
    assert.ok(h.world.mailbox(null, "Archive 2025"));
    assert.equal(h.world.mailbox("Personal", "Archive 2025"), null);
  });
});

test("create_mailbox trims leading and trailing slashes", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("create_mailbox", {
      account: "Personal",
      path: "/Taxes/",
    });
    assert.equal(r.path, "Taxes");
    assert.ok(h.world.mailbox("Personal", "Taxes"));
  });
});

test("create_mailbox refuses a folder that already exists", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const err = await h.fail("create_mailbox", {
      account: "Personal",
      path: "Clients/Acme",
    });
    assert.match(err, /Mailbox "Clients\/Acme" already exists/);
    assert.equal(callsOf(h, "make mailbox").length, 0);
  });
});

test("create_mailbox refuses control characters before asking Mail", async (t) => {
  await withMail({ world: standardWorld() }, async (h) => {
    for (const path of ["Bad\nName", "Tab\there", "Bell\u0007"])
      await t.test(JSON.stringify(path), async () => {
        const scripts = h.mail.scripts.length;
        const err = await h.fail("create_mailbox", {
          account: "Personal",
          path,
        });
        assert.match(err, /control characters/);
        assert.equal(h.mail.scripts.length, scripts);
      });
  });
});

test("create_mailbox in an unknown account fails and names the available accounts", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const err = await h.fail("create_mailbox", { account: "Nope", path: "X" });
    assert.match(err, /Account "Nope" is not available/);
    assert.match(err, /Personal, Gmail, Work/);
  });
});

test("create_mailbox outside APPLE_MAIL_MAILBOXES is refused; inside an allowed folder it works", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { APPLE_MAIL_MAILBOXES: "Personal:INBOX, Personal:Clients" },
    },
    async (h) => {
      const err = await h.fail("create_mailbox", {
        account: "Personal",
        path: "Private",
      });
      assert.match(err, /outside the mailboxes this server may access/);
      assert.equal(h.world.mailbox("Personal", "Private"), null);
      const ok = await h.ok("create_mailbox", {
        account: "Personal",
        path: "Clients/Initech",
      });
      assert.equal(ok.created, true);
      assert.ok(h.world.mailbox("Personal", "Clients/Initech"));
    },
  );
});

test("create_mailbox in a hidden account is refused", async () => {
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_ACCOUNTS: "Work" } },
    async (h) => {
      const err = await h.fail("create_mailbox", {
        account: "Personal",
        path: "Sneaky",
      });
      assert.match(err, /not available/);
      assert.equal(h.world.mailbox("Personal", "Sneaky"), null);
    },
  );
});

test("create_mailbox adds the Outlook/Exchange folder note for Exchange-type accounts", async (t) => {
  const w = standardWorld();
  w.accounts.push({
    name: "Corp",
    style: "exchange",
    type: "exchange",
    emails: ["pat@corp.example"],
    mailboxes: { Inbox: [] },
  });
  await withMail({ world: w }, async (h) => {
    for (const account of ["Work", "Corp"])
      await t.test(account, async () => {
        const r = await h.ok("create_mailbox", { account, path: "Projects" });
        assert.equal(r.created, true);
        assert.match(r.note, FOLDER_NOTE);
      });
    await t.test("iCloud gets no note", async () => {
      const r = await h.ok("create_mailbox", {
        account: "Personal",
        path: "Projects",
      });
      assert.equal(r.note, undefined);
    });
  });
});

// ---------------------------------------------------------------- rename_mailbox

test("rename_mailbox renames the last path component; messages stay in it", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("rename_mailbox", {
      account: "Personal",
      mailbox: "Clients/Acme",
      new_name: "Acme Corp",
    });
    assert.deepEqual(r, {
      account: "Personal",
      old_path: "Clients/Acme",
      new_path: "Clients/Acme Corp",
    });
    assert.equal(h.world.mailbox("Personal", "Clients/Acme"), null);
    assert.deepEqual(subjects(h, "Personal", "Clients/Acme Corp"), [
      "Acme kickoff",
    ]);
  });
});

test("rename_mailbox of a parent carries its sub-mailboxes along", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("rename_mailbox", {
      account: "Personal",
      mailbox: "Clients",
      new_name: "Customers",
    });
    assert.equal(r.new_path, "Customers");
    assert.deepEqual(placesOf(h, "Globex contract"), [
      "Personal › Customers/Globex",
    ]);
    assert.deepEqual(placesOf(h, "Acme kickoff"), [
      "Personal › Customers/Acme",
    ]);
  });
});

test("rename_mailbox of an On My Mac folder", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("rename_mailbox", {
      mailbox: "Projects",
      new_name: "Work Projects",
    });
    assert.deepEqual(r, {
      account: null,
      old_path: "Projects",
      new_path: "Work Projects",
    });
    assert.deepEqual(placesOf(h, "Local note"), ["On My Mac › Work Projects"]);
  });
});

test("rename_mailbox refuses '/' and control characters in the new name", async (t) => {
  await withMail({ world: standardWorld() }, async (h) => {
    for (const new_name of ["A/B", "Line\nbreak"])
      await t.test(JSON.stringify(new_name), async () => {
        const err = await h.fail("rename_mailbox", {
          account: "Personal",
          mailbox: "Archive",
          new_name,
        });
        assert.match(err, /must not contain '\/' or control characters/);
        assert.ok(h.world.mailbox("Personal", "Archive"));
      });
  });
});

test("rename_mailbox to a name that is taken gives a clear error and renames nothing", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const err = await h.fail("rename_mailbox", {
      account: "Personal",
      mailbox: "Clients/Acme",
      new_name: "Globex",
    });
    assert.match(
      err,
      /A mailbox named "Clients\/Globex" already exists in Personal; pick another name/,
    );
    assert.deepEqual(subjects(h, "Personal", "Clients/Acme"), ["Acme kickoff"]);
    assert.deepEqual(subjects(h, "Personal", "Clients/Globex"), [
      "Globex contract",
    ]);
  });
});

test("rename_mailbox refuses a unified mailbox", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const err = await h.fail("rename_mailbox", {
      mailbox: "inbox",
      new_name: "Incoming",
    });
    assert.match(err, /Cannot rename a unified mailbox/);
    assert.ok(h.world.mailbox("Personal", "INBOX"));
  });
});

test("rename_mailbox is not offered under an address limit", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { APPLE_MAIL_ADDRESSES: "pat@example.com" },
    },
    async (h) => {
      const names = await h.toolNames();
      assert.ok(!names.includes("rename_mailbox"));
      assert.ok(names.includes("create_mailbox"), "creating stays available");
    },
  );
});

test("rename_mailbox refuses a mailbox outside APPLE_MAIL_MAILBOXES", async () => {
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_MAILBOXES: "Personal:INBOX" } },
    async (h) => {
      const err = await h.fail("rename_mailbox", {
        account: "Personal",
        mailbox: "Clients/Acme",
        new_name: "X",
      });
      assert.match(err, /not available/);
      assert.ok(h.world.mailbox("Personal", "Clients/Acme"));
    },
  );
});

test("rename_mailbox refuses a new name that would leave the allowed mailboxes", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { APPLE_MAIL_MAILBOXES: "Personal:Clients/Acme" },
    },
    async (h) => {
      const err = await h.fail("rename_mailbox", {
        account: "Personal",
        mailbox: "Clients/Acme",
        new_name: "Elsewhere",
      });
      assert.match(err, /outside the mailboxes this server may access/);
      assert.ok(h.world.mailbox("Personal", "Clients/Acme"));
      assert.equal(h.world.mailbox("Personal", "Clients/Elsewhere"), null);
    },
  );
});

test("rename_mailbox reports when the Exchange server reverts the rename", async () => {
  await withMail(
    { world: { ...standardWorld(), undoRenames: true } },
    async (h) => {
      const err = await h.fail("rename_mailbox", {
        account: "Work",
        mailbox: "Archive",
        new_name: "Old Mail",
      });
      assert.match(
        err,
        /The server undid the rename: the mailbox is still called "Archive"/,
      );
      assert.ok(h.world.mailbox("Work", "Archive"));
      assert.equal(h.world.mailbox("Work", "Old Mail"), null);
    },
  );
});

test("rename_mailbox adds the Outlook/Exchange note for Exchange-type accounts", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("rename_mailbox", {
      account: "Work",
      mailbox: "Archive",
      new_name: "Old Mail",
    });
    assert.equal(r.new_path, "Old Mail");
    assert.match(r.note, FOLDER_NOTE);
    assert.ok(h.world.mailbox("Work", "Old Mail"));
  });
});
