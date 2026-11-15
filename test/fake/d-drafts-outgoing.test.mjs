// Saved drafts and open compose windows: send_draft, list_outgoing_messages,
// update_outgoing_message.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { standardWorld, tmp } from "../helpers/harness.mjs";
import { callsOf, refBy, subjects, withMail } from "./d-util.mjs";

const SEND = { APPLE_MAIL_PERMISSIONS: "organize,draft,send" };
const addrs = (list) => list.map((r) => r.address);

/** standardWorld with saved drafts in Personal and Work. */
function draftWorld() {
  const w = standardWorld();
  w.accounts[0].mailboxes.Drafts = [
    {
      subject: "Ready to go",
      from: "Pat Example <pat@example.com>",
      to: ["Alex Friend <alex@friends.example>"],
      cc: ["carol@friends.example"],
      body: "See you on Friday.",
      isDraft: true,
      read: true,
      attachments: [
        { name: "map.pdf", mimeType: "application/pdf", data: "%PDF map" },
      ],
    },
    {
      subject: "No one yet",
      from: "Pat Example <pat@example.com>",
      body: "Idea",
      isDraft: true,
      read: true,
    },
  ];
  w.accounts[2].mailboxes.Drafts = [
    {
      subject: "Work draft",
      from: "Pat Example <pat@work.example>",
      to: ["boss@work.example"],
      body: "Report attached soon.",
      isDraft: true,
      read: true,
    },
  ];
  return w;
}

// ---------------------------------------------------------------- send_draft

test("send_draft sends the draft after the popup and removes the old draft", async () => {
  await withMail({ world: draftWorld(), env: SEND }, async (h) => {
    const ref = refBy(h, "Ready to go");
    const r = await h.ok("send_draft", { message: ref });
    assert.equal(r.status, "sent");
    assert.equal(r.draft_removed, true);
    assert.match(
      h.popups[0],
      /^Send this draft\?\nFrom: Pat Example <pat@example\.com>\nTo: Alex Friend <alex@friends\.example>\nCc: carol@friends\.example\nSubject: Ready to go\nAttachments: map\.pdf/,
    );
    assert.equal(h.world.sent.length, 1);
    const s = h.world.sent[0];
    assert.equal(s.subject, "Ready to go");
    assert.equal(s.body, "See you on Friday.");
    assert.equal(s.sender, "Pat Example <pat@example.com>");
    assert.deepEqual(addrs(s.to), ["alex@friends.example"]);
    assert.deepEqual(addrs(s.cc), ["carol@friends.example"]);
    assert.deepEqual(
      s.attachments.map((a) => a.name),
      ["map.pdf"],
    );
    assert.ok(!subjects(h, "Personal", "Drafts").includes("Ready to go"));
    assert.ok(subjects(h, "Personal", "Sent Messages").includes("Ready to go"));
  });
});

test("send_draft keep_draft=true sends but keeps the draft", async () => {
  await withMail({ world: draftWorld(), env: SEND }, async (h) => {
    const r = await h.ok("send_draft", {
      message: refBy(h, "Ready to go"),
      keep_draft: true,
    });
    assert.equal(r.status, "sent");
    assert.equal(r.draft_removed, undefined);
    assert.equal(h.world.sent.length, 1);
    assert.ok(subjects(h, "Personal", "Drafts").includes("Ready to go"));
  });
});

test("send_draft sends a Work draft from the Work account", async () => {
  await withMail({ world: draftWorld(), env: SEND }, async (h) => {
    const r = await h.ok("send_draft", { message: refBy(h, "Work draft") });
    assert.equal(r.status, "sent");
    assert.equal(h.world.sent[0].sender, "Pat Example <pat@work.example>");
    assert.ok(subjects(h, "Work", "Sent Items").includes("Work draft"));
    assert.ok(!subjects(h, "Work", "Drafts").includes("Work draft"));
  });
});

test("send_draft action=open reopens the draft in a compose window (no popup) and removes the old one", async () => {
  await withMail({ world: draftWorld(), env: SEND }, async (h) => {
    const r = await h.ok("send_draft", {
      message: refBy(h, "Ready to go"),
      action: "open",
    });
    assert.equal(r.status, "open_in_compose_window");
    assert.equal(r.draft_removed, true);
    assert.equal(h.popups.length, 0);
    assert.equal(h.world.sent.length, 0);
    const om = h.world.outgoing[0];
    assert.equal(om.subject, "Ready to go");
    assert.equal(om.content, "See you on Friday.");
    assert.deepEqual(addrs(om.to), ["alex@friends.example"]);
    assert.equal(om.attachments.length, 1);
    assert.ok(!subjects(h, "Personal", "Drafts").includes("Ready to go"));
  });
});

test("send_draft without the send permission defaults to open", async () => {
  await withMail({ world: draftWorld() }, async (h) => {
    const tool = (await h.tools()).find((t) => t.name === "send_draft");
    assert.deepEqual(tool.inputSchema.properties.action.enum, ["open"]);
    const r = await h.ok("send_draft", { message: refBy(h, "Ready to go") });
    assert.equal(r.status, "open_in_compose_window");
    assert.equal(h.world.sent.length, 0);
  });
});

test("send_draft declined: nothing sent and the draft stays", async () => {
  await withMail(
    { world: draftWorld(), env: SEND, answer: "decline" },
    async (h) => {
      const r = await h.ok("send_draft", { message: refBy(h, "Ready to go") });
      assert.equal(r.status, "not_sent");
      assert.equal(h.world.sent.length, 0);
      assert.ok(subjects(h, "Personal", "Drafts").includes("Ready to go"));
    },
  );
});

test("send_draft in a client without popups keeps the draft and says why", async () => {
  await withMail(
    { world: draftWorld(), env: SEND, popups: false },
    async (h) => {
      const ref = refBy(h, "Ready to go");
      const r = await h.call("send_draft", { message: ref });
      assert.equal(r.error, false);
      assert.match(
        r.text,
        /^Not sent: this MCP client can't show the confirmation popup/,
      );
      assert.deepEqual(r.data, { status: "kept_in_drafts", draft: ref });
      assert.equal(h.world.sent.length, 0);
      assert.equal(
        h.world.find("Ready to go").length,
        1,
        "no extra copy was made",
      );
    },
  );
});

test("send_draft of a draft without recipients is refused and the draft stays", async () => {
  await withMail({ world: draftWorld(), env: SEND }, async (h) => {
    const err = await h.fail("send_draft", { message: refBy(h, "No one yet") });
    assert.match(err, /Cannot send without recipients/);
    assert.ok(subjects(h, "Personal", "Drafts").includes("No one yet"));
    assert.equal(h.popups.length, 0);
  });
});

test("send_draft to a recipient outside APPLE_MAIL_ALLOWED_RECIPIENTS is refused", async () => {
  await withMail(
    {
      world: draftWorld(),
      env: { ...SEND, APPLE_MAIL_ALLOWED_RECIPIENTS: "*@work.example" },
    },
    async (h) => {
      const err = await h.fail("send_draft", {
        message: refBy(h, "Ready to go"),
      });
      assert.match(err, /outside the recipients/);
      assert.equal(h.popups.length, 0);
      assert.equal(h.world.sent.length, 0);
      const ok = await h.ok("send_draft", { message: refBy(h, "Work draft") });
      assert.equal(ok.status, "sent");
    },
  );
});

// ---------------------------------------------------------------- list_outgoing_messages

test("list_outgoing_messages lists only visible compose windows", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    for (const subject of ["Window A", "Window B"])
      await h.ok("compose_message", {
        to: ["a@x.example"],
        subject,
        body: "x",
        from: "pat@example.com",
        action: "open",
      });
    h.world.outgoing.find((o) => o.subject === "Window B").visible = false;
    const r = await h.ok("list_outgoing_messages", {});
    assert.equal(r.outgoing.length, 1);
    const o = r.outgoing[0];
    assert.equal(o.subject, "Window A");
    assert.equal(o.from, "Pat Example <pat@example.com>");
    assert.deepEqual(o.to, ["a@x.example"]);
    assert.equal(o.visible, true);
    assert.equal(o.outgoing_id, h.world.outgoing[0].id);
  });
});

test("list_outgoing_messages under an address limit hides windows of other senders", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { APPLE_MAIL_ADDRESSES: "pat@example.net" },
    },
    async (h) => {
      await h.ok("compose_message", {
        to: ["a@x.example"],
        subject: "Mine",
        body: "x",
        action: "open",
      });
      const mine = h.world.outgoing[0];
      h.world.outgoing.push({
        ...mine,
        id: 880001,
        subject: "Theirs",
        sender: "Pat Example <pat@example.com>",
        to: [],
        cc: [],
        bcc: [],
        attachments: [],
      });
      const r = await h.ok("list_outgoing_messages", {});
      assert.deepEqual(
        r.outgoing.map((o) => o.subject),
        ["Mine"],
      );
      const err = await h.fail("update_outgoing_message", {
        outgoing_id: 880001,
        subject: "Hijack",
      });
      assert.match(err, /belongs to an account this server may not access/);
      assert.equal(
        h.world.outgoing.find((o) => o.id === 880001).subject,
        "Theirs",
      );
    },
  );
});

// ---------------------------------------------------------------- update_outgoing_message

/** Open one compose window and return its outgoing id. */
async function openWindow(h, extra = {}) {
  const r = await h.ok("compose_message", {
    to: ["first@x.example"],
    cc: ["cc1@x.example"],
    subject: "Window",
    body: "original text",
    from: "pat@example.com",
    format: "plain",
    action: "open",
    ...extra,
  });
  return h.world.outgoing.find((o) => o.subject === (extra.subject ?? "Window"))
    .id;
}

test("update_outgoing_message replaces subject, body and To, and keeps the window open", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const id = await openWindow(h);
    const r = await h.ok("update_outgoing_message", {
      outgoing_id: id,
      subject: "New subject",
      body: "**New** text",
      to: ["second@x.example", "third@x.example"],
    });
    assert.equal(r.status, "updated");
    assert.equal(r.subject, "New subject");
    assert.deepEqual(r.to, ["second@x.example", "third@x.example"]);
    assert.deepEqual(r.cc, ["cc1@x.example"], "Cc untouched");
    const om = h.world.outgoing.find((o) => o.id === id);
    assert.equal(om.subject, "New subject");
    assert.equal(om.content, "New text", "markdown markers removed");
    assert.deepEqual(addrs(om.to), ["second@x.example", "third@x.example"]);
    assert.equal(callsOf(h, "style").length, 1, "bold applied to the window");
  });
});

test("update_outgoing_message with an empty list clears that recipient field", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const id = await openWindow(h);
    await h.ok("update_outgoing_message", { outgoing_id: id, cc: [] });
    const om = h.world.outgoing.find((o) => o.id === id);
    assert.deepEqual(om.cc, []);
    assert.deepEqual(addrs(om.to), ["first@x.example"]);
  });
});

test("update_outgoing_message changes the sender to another own address", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const id = await openWindow(h);
    await h.ok("update_outgoing_message", {
      outgoing_id: id,
      from: "pat@example.net",
    });
    assert.equal(
      h.world.outgoing.find((o) => o.id === id).sender,
      "Pat Example <pat@example.net>",
    );
    const err = await h.fail("update_outgoing_message", {
      outgoing_id: id,
      from: "x@else.example",
    });
    assert.match(err, /from must be one of your account addresses/);
  });
});

test("update_outgoing_message adds attachments from an allowed folder and refuses others", async () => {
  const dir = tmp("amm-d-upd-");
  const ok = join(dir, "agenda.txt");
  writeFileSync(ok, "agenda");
  const elsewhere = join(tmp("amm-d-upd2-"), "other.txt");
  writeFileSync(elsewhere, "other");
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_ATTACHMENT_DIRS: dir } },
    async (h) => {
      const id = await openWindow(h);
      const r = await h.ok("update_outgoing_message", {
        outgoing_id: id,
        add_attachments: [ok],
      });
      assert.equal(r.attachments, 1);
      const err = await h.fail("update_outgoing_message", {
        outgoing_id: id,
        add_attachments: [elsewhere],
      });
      assert.match(err, /files can only be attached from/);
      const om = h.world.outgoing.find((o) => o.id === id);
      assert.deepEqual(
        om.attachments.map((p) => String(p).split("/").pop()),
        ["agenda.txt"],
      );
    },
  );
});

test("update_outgoing_message then=draft saves it to Drafts and closes the window", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const id = await openWindow(h);
    const r = await h.ok("update_outgoing_message", {
      outgoing_id: id,
      subject: "Saved window",
      then: "draft",
    });
    assert.equal(r.status, "saved_to_drafts");
    assert.equal(h.world.outgoing.length, 0);
    const d = h.world.mailbox("Personal", "Drafts").messages;
    assert.deepEqual(
      d.map((m) => m.subject),
      ["Saved window"],
    );
    assert.deepEqual(r.draft, {
      account: "Personal",
      mailbox: "Drafts",
      id: d[0].id,
    });
  });
});

test("update_outgoing_message then=close discards the window without saving", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const id = await openWindow(h);
    const r = await h.ok("update_outgoing_message", {
      outgoing_id: id,
      then: "close",
    });
    assert.deepEqual(r, { outgoing_id: id, status: "closed" });
    assert.equal(h.world.outgoing.length, 0);
    assert.deepEqual(subjects(h, "Personal", "Drafts"), []);
  });
});

test("update_outgoing_message then=send asks, then sends with the final recipients", async () => {
  await withMail({ world: standardWorld(), env: SEND }, async (h) => {
    const id = await openWindow(h);
    const r = await h.ok("update_outgoing_message", {
      outgoing_id: id,
      to: ["final@x.example"],
      then: "send",
    });
    assert.equal(r.status, "sent");
    assert.match(
      h.popups[0],
      /^Send this email\?\nFrom: Pat Example <pat@example\.com>\nTo: final@x\.example\nCc: cc1@x\.example\nSubject: Window/,
    );
    assert.equal(h.world.sent.length, 1);
    assert.deepEqual(addrs(h.world.sent[0].to), ["final@x.example"]);
    assert.deepEqual(addrs(h.world.sent[0].cc), ["cc1@x.example"]);
    assert.equal(h.world.outgoing.length, 0);
  });
});

test("update_outgoing_message then=send declined changes nothing in the window", async () => {
  await withMail(
    { world: standardWorld(), env: SEND, answer: "decline" },
    async (h) => {
      const id = await openWindow(h);
      const r = await h.ok("update_outgoing_message", {
        outgoing_id: id,
        subject: "Changed?",
        then: "send",
      });
      assert.equal(r.status, "not_sent");
      const om = h.world.outgoing.find((o) => o.id === id);
      assert.equal(om.subject, "Window");
      assert.equal(h.world.sent.length, 0);
    },
  );
});

test("update_outgoing_message then=send refuses recipients outside the allow-list", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...SEND, APPLE_MAIL_ALLOWED_RECIPIENTS: "*@x.example" },
    },
    async (h) => {
      const id = await openWindow(h);
      const err = await h.fail("update_outgoing_message", {
        outgoing_id: id,
        bcc: ["spy@elsewhere.example"],
        then: "send",
      });
      assert.match(err, /spy@elsewhere\.example is outside the recipients/);
      assert.equal(h.popups.length, 0);
      assert.deepEqual(h.world.outgoing.find((o) => o.id === id).bcc, []);
    },
  );
});

test("update_outgoing_message: 'send' is only offered with the send permission", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const tool = (await h.tools()).find(
      (t) => t.name === "update_outgoing_message",
    );
    assert.deepEqual(tool.inputSchema.properties.then.enum, [
      "keep_open",
      "draft",
      "close",
    ]);
  });
});

test("update_outgoing_message refuses unknown and hidden compose messages", async (t) => {
  await withMail({ world: standardWorld() }, async (h) => {
    await t.test("unknown id", async () => {
      const err = await h.fail("update_outgoing_message", {
        outgoing_id: 424242,
        subject: "x",
      });
      assert.match(err, /No open compose message with outgoing_id 424242/);
    });
    await t.test("hidden compose message", async () => {
      const id = await openWindow(h);
      h.world.outgoing.find((o) => o.id === id).visible = false;
      const err = await h.fail("update_outgoing_message", {
        outgoing_id: id,
        subject: "x",
      });
      assert.match(err, /No open compose message/);
      assert.equal(h.world.outgoing.find((o) => o.id === id).subject, "Window");
    });
  });
});
