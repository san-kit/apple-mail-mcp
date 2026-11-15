// Writing new mail: compose_message (draft / send / open), sender, format, attachments,
// signatures, recipient checks, popups and address limits.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { standardWorld, tmp } from "../helpers/harness.mjs";
import { callsOf, iso, subjects, withMail } from "./d-util.mjs";

const SEND = { APPLE_MAIL_PERMISSIONS: "organize,draft,send" };

/** A temp folder with a few files, allowed as attachment folder. */
function files() {
  const dir = tmp("amm-d-att-");
  const f = (name, data = `content of ${name}`) => {
    const p = join(dir, name);
    writeFileSync(p, data);
    return p;
  };
  return { dir, f };
}

const draftsOf = (h, account) => {
  const acc = h.world.account(account);
  return acc.special.drafts.messages;
};

// ---------------------------------------------------------------- drafts

test("compose_message saves a draft in the sender account's Drafts and returns its ref", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("compose_message", {
      to: ["Alex Friend <alex@friends.example>"],
      cc: ["boss@work.example"],
      subject: "Lunch plan",
      body: "Friday at noon?",
      from: "pat@example.com",
      format: "plain",
    });
    assert.equal(r.status, "saved_to_drafts");
    assert.deepEqual(r.to, ["Alex Friend <alex@friends.example>"]);
    assert.deepEqual(r.cc, ["boss@work.example"]);
    const drafts = draftsOf(h, "Personal");
    assert.equal(drafts.length, 1);
    const d = drafts[0];
    assert.deepEqual(r.draft, {
      account: "Personal",
      mailbox: "Drafts",
      id: d.id,
    });
    assert.equal(d.subject, "Lunch plan");
    assert.equal(d.content, "Friday at noon?");
    assert.deepEqual(d.to, [
      { name: "Alex Friend", address: "alex@friends.example" },
    ]);
    assert.deepEqual(
      d.cc.map((x) => x.address),
      ["boss@work.example"],
    );
    assert.equal(h.world.outgoing.length, 0, "no compose window left open");
    const got = await h.ok("get_message", { message: r.draft });
    assert.equal(got.subject, "Lunch plan");
  });
});

test("compose_message: a bare from address gets the account's full name, as Mail sends it", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("compose_message", {
      to: ["a@x.example"],
      subject: "From net",
      body: "x",
      from: "pat@example.net",
    });
    assert.equal(r.from, "Pat Example <pat@example.net>");
    assert.equal(
      draftsOf(h, "Personal")[0].sender,
      "Pat Example <pat@example.net>",
    );
  });
});

test("compose_message keeps a from that already has a display name", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("compose_message", {
      to: ["a@x.example"],
      subject: "Named",
      body: "x",
      from: "Pat at Home <pat@example.com>",
    });
    assert.equal(r.from, "Pat at Home <pat@example.com>");
    assert.equal(
      draftsOf(h, "Personal")[0].sender,
      "Pat at Home <pat@example.com>",
    );
  });
});

test("compose_message without from uses Mail's default account", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("compose_message", {
      to: ["a@x.example"],
      subject: "Default",
      body: "x",
    });
    assert.equal(r.from, "(Mail's default account)");
    assert.equal(r.draft.account, "Personal");
    assert.equal(
      draftsOf(h, "Personal")[0].sender,
      "Pat Example <pat@example.com>",
    );
  });
});

test("compose_message from another account's address saves the draft in that account", async (t) => {
  await withMail({ world: standardWorld() }, async (h) => {
    for (const [from, account, mailbox] of [
      ["pat@work.example", "Work", "Drafts"],
      ["pat.example@gmail.example", "Gmail", "[Gmail]/Drafts"],
    ])
      await t.test(from, async () => {
        const r = await h.ok("compose_message", {
          to: ["a@x.example"],
          subject: `Via ${account}`,
          body: "x",
          from,
        });
        assert.deepEqual(
          { account: r.draft.account, mailbox: r.draft.mailbox },
          { account, mailbox },
        );
        assert.ok(subjects(h, account, mailbox).includes(`Via ${account}`));
      });
  });
});

test("compose_message: a second draft with the same subject but other recipients is kept", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const a = await h.ok("compose_message", {
      to: ["a@x.example"],
      subject: "Same subject",
      body: "one",
    });
    const b = await h.ok("compose_message", {
      to: ["b@x.example"],
      subject: "Same subject",
      body: "two",
    });
    assert.notEqual(a.draft.id, b.draft.id);
    assert.equal(b.duplicates_removed, undefined);
    const drafts = draftsOf(h, "Personal").filter(
      (m) => m.subject === "Same subject",
    );
    assert.deepEqual(drafts.map((m) => m.content).sort(), ["one", "two"]);
  });
});

test("compose_message removes Mail's autosaved copy of the same email (same subject and recipients)", async () => {
  const w = standardWorld();
  w.accounts[0].mailboxes.Drafts = [
    {
      subject: "Autosaved",
      from: "Pat Example <pat@example.com>",
      to: ["a@x.example"],
      body: "older autosave",
      date: iso(2000),
      isDraft: true,
    },
  ];
  await withMail({ world: w }, async (h) => {
    const r = await h.ok("compose_message", {
      to: ["a@x.example"],
      subject: "Autosaved",
      body: "final",
    });
    assert.equal(r.duplicates_removed, 1);
    const left = draftsOf(h, "Personal").filter(
      (m) => m.subject === "Autosaved",
    );
    assert.equal(left.length, 1);
    assert.equal(left[0].content, "final");
    assert.equal(left[0].id, r.draft.id);
  });
});

test("compose_message: a draft without recipients is fine", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("compose_message", {
      subject: "Notes to self",
      body: "todo",
    });
    assert.equal(r.status, "saved_to_drafts");
    assert.deepEqual(r.to, []);
    assert.equal(draftsOf(h, "Personal")[0].subject, "Notes to self");
  });
});

// ---------------------------------------------------------------- send / open

test("compose_message send: after the popup the email is sent with To, Cc and Bcc and filed in Sent", async () => {
  await withMail({ world: standardWorld(), env: SEND }, async (h) => {
    const r = await h.ok("compose_message", {
      to: ["alex@friends.example"],
      cc: ["Carol <carol@friends.example>"],
      bcc: ["boss@work.example"],
      subject: "Party on Saturday",
      body: "Come along!",
      action: "send",
      from: "pat@example.com",
    });
    assert.equal(r.status, "sent");
    assert.equal(h.world.sent.length, 1);
    const s = h.world.sent[0];
    assert.equal(s.subject, "Party on Saturday");
    assert.equal(s.sender, "Pat Example <pat@example.com>");
    assert.deepEqual(
      s.to.map((x) => x.address),
      ["alex@friends.example"],
    );
    assert.deepEqual(s.cc, [
      { name: "Carol", address: "carol@friends.example" },
    ]);
    assert.deepEqual(
      s.bcc.map((x) => x.address),
      ["boss@work.example"],
    );
    assert.ok(
      subjects(h, "Personal", "Sent Messages").includes("Party on Saturday"),
    );
    assert.equal(draftsOf(h, "Personal").length, 0, "nothing left in Drafts");
    assert.equal(h.world.outgoing.length, 0);
  });
});

test("compose_message send: the popup shows sender, recipients, subject and the text", async () => {
  await withMail({ world: standardWorld(), env: SEND }, async (h) => {
    await h.ok("compose_message", {
      to: ["alex@friends.example"],
      cc: ["carol@friends.example"],
      bcc: ["boss@work.example"],
      subject: "Popup check",
      body: "Body line",
      action: "send",
      from: "pat@example.net",
    });
    assert.equal(h.popups.length, 1);
    assert.equal(
      h.popups[0],
      [
        "Send this email?",
        "From: Pat Example <pat@example.net>",
        "To: alex@friends.example",
        "Cc: carol@friends.example",
        "Bcc: boss@work.example",
        "Subject: Popup check",
        "",
        "Body line",
      ].join("\n"),
    );
  });
});

test("compose_message send declined: nothing is sent or created", async () => {
  await withMail(
    { world: standardWorld(), env: SEND, answer: "decline" },
    async (h) => {
      const r = await h.ok("compose_message", {
        to: ["alex@friends.example"],
        subject: "Never",
        body: "x",
        action: "send",
      });
      assert.equal(r.status, "not_sent");
      assert.match(r.reason, /declined/);
      assert.equal(h.world.sent.length, 0);
      assert.equal(callsOf(h, "compose send").length, 0);
      assert.equal(draftsOf(h, "Personal").length, 0);
    },
  );
});

test("compose_message send in a client without popups saves to Drafts instead and says why", async () => {
  await withMail(
    { world: standardWorld(), env: SEND, popups: false },
    async (h) => {
      const r = await h.call("compose_message", {
        to: ["alex@friends.example"],
        subject: "No popup",
        body: "x",
        action: "send",
      });
      assert.equal(r.error, false);
      assert.match(
        r.text,
        /^Not sent: this MCP client can't show the confirmation popup/,
      );
      assert.equal(r.data.status, "saved_to_drafts");
      assert.equal(h.world.sent.length, 0);
      assert.deepEqual(subjects(h, "Personal", "Drafts"), ["No popup"]);
    },
  );
});

test("compose_message send without send confirmation sends without a popup", async () => {
  await withMail(
    { world: standardWorld(), env: { ...SEND, APPLE_MAIL_CONFIRM: "delete" } },
    async (h) => {
      const r = await h.ok("compose_message", {
        to: ["alex@friends.example"],
        subject: "Unconfirmed",
        body: "x",
        action: "send",
      });
      assert.equal(r.status, "sent");
      assert.equal(h.popups.length, 0);
      assert.equal(h.world.sent.length, 1);
    },
  );
});

test("compose_message send without recipients is refused", async () => {
  await withMail({ world: standardWorld(), env: SEND }, async (h) => {
    const err = await h.fail("compose_message", {
      subject: "Nobody",
      body: "x",
      action: "send",
    });
    assert.match(err, /Cannot send without recipients/);
    assert.equal(h.popups.length, 0);
    assert.equal(h.world.sent.length, 0);
  });
});

test("compose_message: without the send permission 'send' is not an accepted action", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const tool = (await h.tools()).find((t) => t.name === "compose_message");
    assert.deepEqual(tool.inputSchema.properties.action.enum, [
      "draft",
      "open",
    ]);
    const r = await h.call("compose_message", {
      to: ["a@x.example"],
      subject: "Try",
      body: "x",
      action: "send",
    });
    assert.equal(r.error, true);
    assert.equal(h.world.sent.length, 0);
  });
});

test("compose_message open leaves the compose window on screen and activates Mail", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("compose_message", {
      to: ["alex@friends.example"],
      subject: "Edit me",
      body: "draft text",
      action: "open",
    });
    assert.equal(r.status, "open_in_compose_window");
    assert.equal(h.world.outgoing.length, 1);
    const om = h.world.outgoing[0];
    assert.equal(om.visible, true);
    assert.equal(om.subject, "Edit me");
    assert.equal(callsOf(h, "activate").length, 1);
    assert.equal(draftsOf(h, "Personal").length, 0, "not saved");
    const listed = await h.ok("list_outgoing_messages", {});
    assert.deepEqual(
      listed.outgoing.map((o) => o.subject),
      ["Edit me"],
    );
  });
});

// ---------------------------------------------------------------- body format

test("compose_message markdown (default) removes the ** markers and styles the text", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    await h.ok("compose_message", {
      to: ["a@x.example"],
      subject: "Styled",
      body: "**Hello** world",
      action: "open",
    });
    const om = h.world.outgoing[0];
    assert.equal(om.content, "Hello world");
    assert.ok(om.styleRuns >= 1, "a bold run was applied");
  });
});

test("compose_message format=plain sends the text unchanged", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    await h.ok("compose_message", {
      to: ["a@x.example"],
      subject: "Plain",
      body: "**Hello** world # not a heading",
      format: "plain",
      action: "open",
    });
    const om = h.world.outgoing[0];
    assert.equal(om.content, "**Hello** world # not a heading");
    assert.equal(om.styleRuns, 0);
  });
});

test("compose_message with a body over 100 KB still works (passed to Mail through a file)", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const body = `${"Lorem ipsum dolor sit amet. ".repeat(4000)}END`;
    assert.ok(Buffer.byteLength(body) > 100_000);
    const r = await h.ok("compose_message", {
      to: ["a@x.example"],
      subject: "Long one",
      body,
      format: "plain",
    });
    assert.equal(r.status, "saved_to_drafts");
    const d = draftsOf(h, "Personal")[0];
    assert.equal(d.content.length, body.length);
    assert.ok(d.content.endsWith("END"));
  });
});

// ---------------------------------------------------------------- attachments

test("compose_message attaches files from an allowed folder", async () => {
  const { dir, f } = files();
  const pdf = f("report.pdf");
  const txt = f("notes.txt");
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_ATTACHMENT_DIRS: dir } },
    async (h) => {
      const r = await h.ok("compose_message", {
        to: ["a@x.example"],
        subject: "With files",
        body: "see attached",
        attachments: [pdf, txt],
      });
      assert.equal(r.attachments, 2);
      const d = draftsOf(h, "Personal")[0];
      assert.deepEqual(d.attachments.map((a) => a.name).sort(), [
        "notes.txt",
        "report.pdf",
      ]);
    },
  );
});

test("compose_message refuses an attachment outside the allowed folders before creating anything", async () => {
  const allowed = files();
  const other = files();
  const outside = other.f("secret-plan.pdf");
  await withMail(
    {
      world: standardWorld(),
      env: { ...SEND, APPLE_MAIL_ATTACHMENT_DIRS: allowed.dir },
    },
    async (h) => {
      const scripts = h.mail.scripts.length;
      const err = await h.fail("compose_message", {
        to: ["a@x.example"],
        subject: "Leak",
        body: "x",
        attachments: [outside],
        action: "send",
      });
      assert.match(err, /files can only be attached from/);
      assert.equal(h.mail.scripts.length, scripts, "Mail was never asked");
      assert.equal(h.popups.length, 0);
      assert.equal(h.world.sent.length, 0);
    },
  );
});

test("compose_message refuses hidden files and key/credential files even inside an allowed folder", async (t) => {
  const { dir, f } = files();
  const cases = [
    [".env", "SECRET=1"],
    ["id_rsa", "-----BEGIN OPENSSH PRIVATE KEY-----"],
    ["server.pem", "-----BEGIN CERTIFICATE-----"],
  ];
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_ATTACHMENT_DIRS: dir } },
    async (h) => {
      for (const [name, data] of cases)
        await t.test(name, async () => {
          const r = await h.call("compose_message", {
            to: ["a@x.example"],
            subject: `Attach ${name}`,
            body: "x",
            attachments: [f(name, data)],
          });
          assert.equal(
            r.error,
            true,
            `${name} must be refused (README: always refused)`,
          );
          assert.match(r.text, /Refusing to attach/);
          assert.ok(
            !subjects(h, "Personal", "Drafts").includes(`Attach ${name}`),
          );
        });
    },
  );
});

test("compose_message refuses ~/.ssh/id_rsa before anything is created", async () => {
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_ATTACHMENT_DIRS: "*" } },
    async (h) => {
      const scripts = h.mail.scripts.length;
      const err = await h.fail("compose_message", {
        to: ["a@x.example"],
        subject: "Keys",
        body: "x",
        attachments: ["~/.ssh/id_rsa"],
      });
      assert.match(err, /Refusing to attach|Attachment not found/);
      assert.equal(h.mail.scripts.length, scripts);
      assert.equal(draftsOf(h, "Personal").length, 0);
    },
  );
});

test("compose_message refuses a missing file and a folder as attachment", async (t) => {
  const { dir } = files();
  mkdirSync(join(dir, "folder"));
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_ATTACHMENT_DIRS: dir } },
    async (h) => {
      await t.test("missing", async () => {
        const err = await h.fail("compose_message", {
          to: ["a@x.example"],
          subject: "x",
          attachments: [join(dir, "nope.pdf")],
        });
        assert.match(err, /Attachment not found/);
      });
      await t.test("folder", async () => {
        const err = await h.fail("compose_message", {
          to: ["a@x.example"],
          subject: "x",
          attachments: [join(dir, "folder")],
        });
        assert.match(err, /not a regular file/);
      });
      assert.equal(draftsOf(h, "Personal").length, 0);
    },
  );
});

// ---------------------------------------------------------------- validation

test("compose_message refuses invalid recipient addresses", async (t) => {
  await withMail({ world: standardWorld() }, async (h) => {
    for (const bad of [
      "not-an-address",
      "a@b",
      "two words@x.example",
      "x@y.example, z@y.example",
    ])
      await t.test(bad, async () => {
        const err = await h.fail("compose_message", {
          to: [bad],
          subject: "x",
          body: "x",
        });
        assert.match(err, /Not a valid email address/);
      });
    assert.equal(draftsOf(h, "Personal").length, 0);
  });
});

test("compose_message refuses a recipient smuggling a header through CR/LF", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const err = await h.fail("compose_message", {
      to: ["Eve <eve@x.example>\r\nBcc: spy@x.example"],
      subject: "x",
    });
    assert.match(err, /Not a valid email address|Invalid characters/);
    assert.equal(draftsOf(h, "Personal").length, 0);
  });
});

test("compose_message refuses a subject with a line break", async (t) => {
  await withMail({ world: standardWorld() }, async (h) => {
    for (const subject of ["Hi\nBcc: spy@x.example", "Hi\rthere"])
      await t.test(JSON.stringify(subject), async () => {
        const err = await h.fail("compose_message", {
          to: ["a@x.example"],
          subject,
          body: "x",
        });
        assert.match(err, /subject must be a single line/);
      });
    assert.equal(draftsOf(h, "Personal").length, 0);
  });
});

test("compose_message refuses a from address that isn't one of the user's", async () => {
  await withMail({ world: standardWorld(), env: SEND }, async (h) => {
    const err = await h.fail("compose_message", {
      to: ["a@x.example"],
      subject: "Spoof",
      body: "x",
      from: "ceo@bigcorp.example",
      action: "send",
    });
    assert.match(err, /from must be one of your account addresses/);
    assert.match(err, /pat@example\.com/);
    assert.equal(h.popups.length, 0);
    assert.equal(h.world.sent.length, 0);
  });
});

// ---------------------------------------------------------------- signatures

test("compose_message with an unknown signature fails and leaves no compose window behind", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const err = await h.fail("compose_message", {
      to: ["a@x.example"],
      subject: "Signed",
      body: "x",
      signature: "Does not exist",
    });
    assert.match(err, /signature "Does not exist"/);
    assert.equal(h.world.outgoing.length, 0);
    assert.equal(draftsOf(h, "Personal").length, 0);
  });
});

test("compose_message applies a named signature", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    await h.ok("compose_message", {
      to: ["a@x.example"],
      subject: "Signed",
      body: "x",
      signature: "Work sig",
      action: "open",
    });
    assert.equal(h.world.outgoing[0].signature?.name, "Work sig");
  });
});

// ---------------------------------------------------------------- recipient allow-list

test("APPLE_MAIL_ALLOWED_RECIPIENTS blocks other recipients before any popup", async (t) => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...SEND, APPLE_MAIL_ALLOWED_RECIPIENTS: "*@friends.example" },
    },
    async (h) => {
      for (const field of ["to", "cc", "bcc"])
        await t.test(field, async () => {
          const args = {
            to: ["alex@friends.example"],
            subject: "x",
            body: "x",
            action: "send",
          };
          args[field] = [...(args[field] ?? []), "stranger@else.example"];
          const err = await h.fail("compose_message", args);
          assert.match(
            err,
            /stranger@else\.example is outside the recipients this server may send to/,
          );
        });
      assert.equal(h.popups.length, 0);
      assert.equal(h.world.sent.length, 0);
    },
  );
});

test("APPLE_MAIL_ALLOWED_RECIPIENTS lets allowed recipients through", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...SEND, APPLE_MAIL_ALLOWED_RECIPIENTS: "*@friends.example" },
    },
    async (h) => {
      const r = await h.ok("compose_message", {
        to: ["alex@friends.example"],
        cc: ["CAROL@FRIENDS.EXAMPLE"],
        subject: "Allowed",
        body: "x",
        action: "send",
      });
      assert.equal(r.status, "sent");
      assert.equal(h.world.sent.length, 1);
    },
  );
});

test("APPLE_MAIL_ALLOWED_RECIPIENTS doesn't restrict drafts (nothing leaves the Mac)", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...SEND, APPLE_MAIL_ALLOWED_RECIPIENTS: "*@friends.example" },
    },
    async (h) => {
      const r = await h.ok("compose_message", {
        to: ["stranger@else.example"],
        subject: "Just a draft",
        body: "x",
      });
      assert.equal(r.status, "saved_to_drafts");
    },
  );
});

// ---------------------------------------------------------------- address limits

test("under an address limit the default sender is the first allowed address", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...SEND, APPLE_MAIL_ADDRESSES: "pat@example.net" },
    },
    async (h) => {
      const r = await h.ok("compose_message", {
        to: ["a@x.example"],
        subject: "Scoped",
        body: "x",
      });
      assert.equal(r.from, "Pat Example <pat@example.net>");
      assert.equal(
        draftsOf(h, "Personal")[0].sender,
        "Pat Example <pat@example.net>",
      );
    },
  );
});

test("under an address limit mail can only be sent from the allowed addresses", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...SEND, APPLE_MAIL_ADDRESSES: "pat@example.net" },
    },
    async (h) => {
      const err = await h.fail("compose_message", {
        to: ["a@x.example"],
        subject: "Wrong sender",
        body: "x",
        from: "pat@example.com",
        action: "send",
      });
      assert.match(
        err,
        /from must be one of your permitted account addresses: pat@example\.net$/,
      );
      assert.equal(h.world.sent.length, 0);
      const ok = await h.ok("compose_message", {
        to: ["a@x.example"],
        subject: "Right sender",
        body: "x",
        from: "pat@example.net",
        action: "send",
      });
      assert.equal(ok.status, "sent");
      assert.equal(h.world.sent[0].sender, "Pat Example <pat@example.net>");
    },
  );
});
