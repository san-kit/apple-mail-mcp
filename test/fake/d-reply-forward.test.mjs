// Replies, forwards and redirects: recipients, sender address, subjects, quoting,
// attachments, send popups and open (compose window) mode.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { standardWorld, tmp } from "../helpers/harness.mjs";
import { callsOf, refBy, withMail } from "./d-util.mjs";

const SEND = { APPLE_MAIL_PERMISSIONS: "organize,draft,send" };

/** standardWorld plus extra Personal INBOX messages. */
function worldWith(...msgs) {
  const w = standardWorld();
  w.accounts[0].mailboxes.INBOX.push(...msgs);
  return w;
}

/** The single draft (in any account) with this subject. */
function draft(h, subject) {
  // Drafts folder only: on Gmail a draft also shows in All Mail (same id, same email).
  const d = h.world.find(subject).filter((m) => m.isDraft && m.mailbox === m.mailbox.account?.special.drafts);
  assert.equal(d.length, 1, `one draft "${subject}"`);
  return d[0];
}
const addrs = (list) => list.map((r) => r.address);

// ---------------------------------------------------------------- reply_message

test("reply_message replies to the sender with 'Re:', quoting the original, as a draft", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const msg = refBy(h, "Invoice 42");
    const r = await h.ok("reply_message", {
      message: msg,
      body: "Paid, thanks.",
    });
    assert.equal(r.status, "saved_to_drafts");
    assert.equal(r.subject, "Re: Invoice 42");
    assert.deepEqual(r.to, ["billing@vendor.example"]);
    assert.deepEqual(r.in_reply_to, msg);
    const d = draft(h, "Re: Invoice 42");
    assert.equal(d.mailbox.path(), "Drafts");
    assert.deepEqual(addrs(d.to), ["billing@vendor.example"]);
    assert.match(
      d.content,
      /^Paid, thanks\.\n\nOn .+, Billing <billing@vendor\.example> wrote:\n\n> Your invoice$/,
    );
  });
});

test("reply_message goes out from the address the original was delivered to", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("reply_message", {
      message: refBy(h, "Invoice 42"),
      body: "ok",
    });
    assert.equal(r.from, "Pat Example <pat@example.net>");
    assert.equal(
      draft(h, "Re: Invoice 42").sender,
      "Pat Example <pat@example.net>",
    );
  });
});

test("reply_message uses Original-Recipient (Bcc delivery) to pick the sender address", async () => {
  const w = worldWith({
    subject: "Blind copy",
    from: "Boss <boss@work.example>",
    to: ["team@work.example"],
    headers: [["Original-Recipient", "rfc822;pat@example.net"]],
  });
  await withMail({ world: w }, async (h) => {
    const r = await h.ok("reply_message", {
      message: refBy(h, "Blind copy"),
      body: "ok",
    });
    assert.equal(r.from, "Pat Example <pat@example.net>");
    assert.deepEqual(r.to, ["boss@work.example"]);
  });
});

test("reply_message to catch-all mail (an address that isn't in Mail) uses the account's first address", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("reply_message", {
      message: refBy(h, "Hello catch-all"),
      body: "hi",
    });
    assert.equal(r.from, "Pat Example <pat@example.com>");
  });
});

test("reply_message from the message's own account (Exchange, Gmail)", async (t) => {
  await withMail({ world: standardWorld() }, async (h) => {
    for (const [subject, from, account] of [
      ["Quarterly report", "Pat Example <pat@work.example>", "Work"],
      ["Gmail hello", "Pat Example <pat.example@gmail.example>", "Gmail"],
    ])
      await t.test(subject, async () => {
        const r = await h.ok("reply_message", {
          message: refBy(h, subject),
          body: "ok",
        });
        assert.equal(r.from, from);
        assert.equal(r.draft.account, account);
      });
  });
});

test("reply_message honours a Reply-To header", async () => {
  const w = worldWith({
    subject: "Support ticket",
    from: "Robot <noreply@vendor.example>",
    replyTo: "Support <support@vendor.example>",
    to: ["pat@example.com"],
  });
  await withMail({ world: w }, async (h) => {
    const r = await h.ok("reply_message", {
      message: refBy(h, "Support ticket"),
      body: "ok",
    });
    assert.deepEqual(r.to, ["support@vendor.example"]);
  });
});

test("reply_message reply_all adds To and Cc but never the user's own addresses", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("reply_message", {
      message: refBy(h, "Quarterly report"),
      body: "On it",
      reply_all: true,
    });
    assert.deepEqual(r.to, ["boss@work.example"]);
    assert.deepEqual(r.cc, ["team@work.example"]);
    const d = draft(h, "Re: Quarterly report");
    assert.deepEqual(addrs(d.to), ["boss@work.example"]);
    assert.deepEqual(addrs(d.cc), ["team@work.example"]);
  });
});

test("reply_message reply_all lists everyone once and drops every address of the user", async () => {
  const w = worldWith({
    subject: "Big thread",
    from: "Ann <a@x.example>",
    to: ["pat@example.com", "a@x.example", "Bob <b@x.example>"],
    cc: ["b@x.example", "c@x.example", "pat@example.net", "pat@work.example"],
  });
  await withMail({ world: w }, async (h) => {
    const r = await h.ok("reply_message", {
      message: refBy(h, "Big thread"),
      body: "ok",
      reply_all: true,
    });
    assert.deepEqual(r.to, ["a@x.example", "b@x.example"]);
    assert.deepEqual(r.cc, ["c@x.example"]);
  });
});

test("reply_message reply_all when the user was the only other recipient goes to the sender", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("reply_message", {
      message: refBy(h, "Lunch on Friday?"),
      body: "Yes!",
      reply_all: true,
    });
    assert.deepEqual(r.to, ["alex@friends.example"]);
    assert.deepEqual(r.cc, []);
  });
});

test("reply_message: a sender shown as 'a@x.example <a@x.example>' yields one recipient", async () => {
  const w = worldWith({
    subject: "Bare sender",
    from: "a@x.example <a@x.example>",
    to: ["pat@example.com"],
  });
  await withMail({ world: w }, async (h) => {
    const r = await h.ok("reply_message", {
      message: refBy(h, "Bare sender"),
      body: "ok",
    });
    assert.deepEqual(r.to, ["a@x.example"]);
    assert.deepEqual(addrs(draft(h, "Re: Bare sender").to), ["a@x.example"]);
  });
});

test("reply_message adds 'Re: ' only once", async (t) => {
  const subjects = ["Re: Plans", "RE: Plans", "re:Plans", "  Re : Plans"];
  const w = worldWith(
    ...subjects.map((subject) => ({
      subject,
      from: "x@x.example",
      to: ["pat@example.com"],
    })),
  );
  await withMail({ world: w }, async (h) => {
    for (const subject of subjects)
      await t.test(JSON.stringify(subject), async () => {
        const r = await h.ok("reply_message", {
          message: refBy(h, subject),
          body: "ok",
        });
        assert.equal(r.subject, subject, "already a reply subject: unchanged");
        assert.equal(
          h.world.mailbox("Personal", "Drafts").messages.at(-1).subject,
          subject,
        );
      });
  });
});

test("reply_message quote_original=false sends only the user's text", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    await h.ok("reply_message", {
      message: refBy(h, "Invoice 42"),
      body: "Just this",
      quote_original: false,
    });
    assert.equal(draft(h, "Re: Invoice 42").content, "Just this");
  });
});

test("reply_message adds extra cc and bcc recipients", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("reply_message", {
      message: refBy(h, "Invoice 42"),
      body: "cc'ing accounting",
      cc: ["Accounting <acct@example.org>"],
      bcc: ["archive@example.org"],
    });
    assert.deepEqual(r.cc, ["Accounting <acct@example.org>"]);
    assert.deepEqual(r.bcc, ["archive@example.org"]);
    const d = draft(h, "Re: Invoice 42");
    assert.deepEqual(addrs(d.cc), ["acct@example.org"]);
    assert.deepEqual(addrs(d.bcc), ["archive@example.org"]);
  });
});

test("reply_message with from = another own address uses it; a foreign from is refused", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("reply_message", {
      message: refBy(h, "Invoice 42"),
      body: "ok",
      from: "pat@example.com",
    });
    assert.equal(r.from, "Pat Example <pat@example.com>");
    const err = await h.fail("reply_message", {
      message: refBy(h, "Invoice 42"),
      body: "ok",
      from: "someone@else.example",
    });
    assert.match(err, /from must be one of your account addresses/);
  });
});

test("reply_message send: popup 'Send this reply?', then sent from the delivered-to address", async () => {
  await withMail({ world: standardWorld(), env: SEND }, async (h) => {
    const r = await h.ok("reply_message", {
      message: refBy(h, "Invoice 42"),
      body: "Paid.",
      action: "send",
    });
    assert.equal(r.status, "sent");
    assert.match(
      h.popups[0],
      /^Send this reply\?\nFrom: Pat Example <pat@example\.net>\nTo: billing@vendor\.example\nSubject: Re: Invoice 42/,
    );
    assert.equal(h.world.sent.length, 1);
    assert.equal(h.world.sent[0].subject, "Re: Invoice 42");
    assert.deepEqual(addrs(h.world.sent[0].to), ["billing@vendor.example"]);
    assert.equal(h.world.sent[0].sender, "Pat Example <pat@example.net>");
    assert.equal(
      h.world.find("Re: Invoice 42").filter((m) => m.isDraft).length,
      0,
    );
  });
});

test("reply_message send to someone outside APPLE_MAIL_ALLOWED_RECIPIENTS is refused before the popup", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...SEND, APPLE_MAIL_ALLOWED_RECIPIENTS: "*@work.example" },
    },
    async (h) => {
      const err = await h.fail("reply_message", {
        message: refBy(h, "Invoice 42"),
        body: "x",
        action: "send",
      });
      assert.match(err, /billing@vendor\.example is outside the recipients/);
      assert.equal(h.popups.length, 0);
      assert.equal(h.world.sent.length, 0);
    },
  );
});

test("reply_message open uses Mail's own reply and leaves the window with text, sender and extra cc", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("reply_message", {
      message: refBy(h, "Invoice 42"),
      body: "Will check",
      cc: ["acct@example.org"],
      action: "open",
      format: "plain",
    });
    assert.equal(r.status, "open_in_compose_window");
    assert.equal(callsOf(h, "reply").length, 1);
    assert.equal(h.world.outgoing.length, 1);
    const om = h.world.outgoing[0];
    assert.equal(om.id, r.outgoing_id);
    assert.equal(om.subject, "Re: Invoice 42");
    assert.equal(om.sender, "Pat Example <pat@example.net>");
    assert.match(om.content, /^Will check\n\nOn .+ wrote:\n\n> Your invoice$/);
    assert.deepEqual(addrs(om.to), ["billing@vendor.example"]);
    assert.deepEqual(addrs(om.cc), ["acct@example.org"]);
    assert.equal(callsOf(h, "activate").length, 1);
  });
});

test("reply_message under an address limit can only reply to visible mail, from the allowed address", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { APPLE_MAIL_ADDRESSES: "pat@example.net" },
    },
    async (h) => {
      const err = await h.fail("reply_message", {
        message: refBy(h, "Lunch on Friday?"),
        body: "x",
      });
      assert.match(err, /not available/);
      const r = await h.ok("reply_message", {
        message: refBy(h, "Invoice 42"),
        body: "x",
      });
      assert.equal(r.from, "Pat Example <pat@example.net>");
    },
  );
});

// ---------------------------------------------------------------- forward_message

test("forward_message: 'Fwd:' subject, note above the forwarded header, from the delivered-to address", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const msg = refBy(h, "Invoice 42");
    const r = await h.ok("forward_message", {
      message: msg,
      to: ["accountant@example.org"],
      body: "Please pay this.",
      format: "plain",
    });
    assert.equal(r.status, "saved_to_drafts");
    assert.equal(r.subject, "Fwd: Invoice 42");
    assert.equal(r.from, "Pat Example <pat@example.net>");
    assert.deepEqual(r.forwarded, msg);
    const d = draft(h, "Fwd: Invoice 42");
    assert.deepEqual(addrs(d.to), ["accountant@example.org"]);
    assert.match(
      d.content,
      /^Please pay this\.\n\n---------- Forwarded message ----------\nFrom: Billing <billing@vendor\.example>\nDate: .+\nSubject: Invoice 42\nTo: pat@example\.net\n\nYour invoice$/,
    );
  });
});

test("forward_message adds 'Fwd: ' only once", async (t) => {
  const subjects = ["Fwd: Report", "FW: Report", "fwd:Report", "Fw: Report"];
  const w = worldWith(
    ...subjects.map((subject) => ({
      subject,
      from: "x@x.example",
      to: ["pat@example.com"],
    })),
  );
  await withMail({ world: w }, async (h) => {
    for (const subject of subjects)
      await t.test(JSON.stringify(subject), async () => {
        const r = await h.ok("forward_message", {
          message: refBy(h, subject),
          to: ["a@x.example"],
        });
        assert.equal(r.subject, subject);
        assert.equal(
          h.world.mailbox("Personal", "Drafts").messages.at(-1).subject,
          subject,
        );
      });
  });
});

test("forward_message keeps the original attachments", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("forward_message", {
      message: refBy(h, "Invoice 42"),
      to: ["accountant@example.org"],
    });
    assert.equal(r.attachments, 1);
    assert.deepEqual(
      draft(h, "Fwd: Invoice 42").attachments.map((a) => a.name),
      ["invoice-42.pdf"],
    );
  });
});

test("forward_message asks Mail to save attachments that are listed but not in the source yet", async () => {
  const w = worldWith({
    subject: "Big files",
    from: "Designer <d@studio.example>",
    to: ["pat@example.com"],
    attachments: [
      { name: "small.txt", data: "hello" },
      {
        name: "huge.zip",
        data: "PK zip data",
        inSource: false,
        downloaded: false,
      },
    ],
  });
  await withMail({ world: w }, async (h) => {
    const r = await h.ok("forward_message", {
      message: refBy(h, "Big files"),
      to: ["client@clients.example"],
    });
    assert.equal(r.attachments, 2);
    const saves = callsOf(h, "save attachment");
    assert.equal(saves.length, 1);
    assert.equal(saves[0].name, "huge.zip");
    assert.deepEqual(
      draft(h, "Fwd: Big files")
        .attachments.map((a) => a.name)
        .sort(),
      ["huge.zip", "small.txt"],
    );
  });
});

test("forward_message include_attachments=false drops them", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("forward_message", {
      message: refBy(h, "Invoice 42"),
      to: ["accountant@example.org"],
      include_attachments: false,
    });
    assert.equal(r.attachments, 0);
    assert.deepEqual(draft(h, "Fwd: Invoice 42").attachments, []);
    assert.equal(callsOf(h, "save attachment").length, 0);
  });
});

test("forward_message adds extra files from an allowed folder to the original attachments", async () => {
  const dir = tmp("amm-d-fwd-");
  const extra = join(dir, "notes.txt");
  writeFileSync(extra, "my notes");
  await withMail(
    { world: standardWorld(), env: { APPLE_MAIL_ATTACHMENT_DIRS: dir } },
    async (h) => {
      const r = await h.ok("forward_message", {
        message: refBy(h, "Invoice 42"),
        to: ["accountant@example.org"],
        attachments: [extra],
      });
      assert.equal(r.attachments, 2);
      assert.deepEqual(
        draft(h, "Fwd: Invoice 42")
          .attachments.map((a) => a.name)
          .sort(),
        ["invoice-42.pdf", "notes.txt"],
      );
    },
  );
});

test("forward_message without from sends from the account the message belongs to", async (t) => {
  await withMail({ world: standardWorld() }, async (h) => {
    for (const [subject, from] of [
      ["Team update", "Pat Example <pat@work.example>"],
      ["Shared doc", "Pat Example <pat.example@gmail.example>"],
      ["Hello catch-all", "Pat Example <pat@example.com>"],
    ])
      await t.test(subject, async () => {
        const r = await h.ok("forward_message", {
          message: refBy(h, subject),
          to: ["a@x.example"],
        });
        assert.equal(r.from, from);
        assert.equal(draft(h, `Fwd: ${subject}`).sender, from);
      });
  });
});

test("forward_message send: popup lists the attachments; the sent email carries them", async () => {
  await withMail({ world: standardWorld(), env: SEND }, async (h) => {
    const r = await h.ok("forward_message", {
      message: refBy(h, "Invoice 42"),
      to: ["accountant@example.org"],
      action: "send",
    });
    assert.equal(r.status, "sent");
    assert.match(h.popups[0], /^Forward this email\?/);
    assert.match(h.popups[0], /\nAttachments: invoice-42\.pdf\n/);
    assert.match(h.popups[0], /\(forwarded message\)/);
    assert.deepEqual(
      h.world.sent[0].attachments.map((a) => a.name),
      ["invoice-42.pdf"],
    );
  });
});

test("forward_message open without a note uses Mail's forward, which keeps the attachments", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("forward_message", {
      message: refBy(h, "Invoice 42"),
      to: ["accountant@example.org"],
      action: "open",
    });
    assert.equal(r.status, "open_in_compose_window");
    assert.equal(callsOf(h, "forward").length, 1);
    assert.equal(r.attachments, 1);
    const om = h.world.outgoing[0];
    assert.equal(om.subject, "Fwd: Invoice 42");
    assert.equal(om.sender, "Pat Example <pat@example.net>");
    assert.deepEqual(addrs(om.to), ["accountant@example.org"]);
  });
});

test("forward_message open with a note rebuilds the text and re-attaches the originals once", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("forward_message", {
      message: refBy(h, "Invoice 42"),
      to: ["accountant@example.org"],
      body: "FYI",
      format: "plain",
      action: "open",
    });
    assert.equal(r.attachments, 1, "not duplicated");
    const om = h.world.outgoing[0];
    assert.match(
      om.content,
      /^FYI\n\n---------- Forwarded message ----------\n/,
    );
    assert.deepEqual(
      om.attachments.map((p) => String(p).split("/").pop()),
      ["invoice-42.pdf"],
    );
  });
});

test("forward_message open with include_attachments=false leaves no attachments in the window", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("forward_message", {
      message: refBy(h, "Invoice 42"),
      to: ["accountant@example.org"],
      include_attachments: false,
      action: "open",
    });
    assert.equal(r.attachments, 0);
    assert.deepEqual(h.world.outgoing[0].attachments, []);
  });
});

// ---------------------------------------------------------------- redirect_message

test("redirect_message opens a window by default (no popup), addressed to the new recipients", async () => {
  await withMail({ world: standardWorld(), env: SEND }, async (h) => {
    const msg = refBy(h, "Invoice 42");
    const r = await h.ok("redirect_message", {
      message: msg,
      to: ["accountant@example.org"],
      cc: ["boss@work.example"],
    });
    assert.equal(r.status, "open_in_compose_window");
    assert.deepEqual(r.redirected, msg);
    assert.equal(r.subject, "Invoice 42", "subject unchanged");
    assert.equal(h.popups.length, 0);
    assert.equal(callsOf(h, "redirect").length, 1);
    const om = h.world.outgoing[0];
    assert.deepEqual(addrs(om.to), ["accountant@example.org"]);
    assert.deepEqual(addrs(om.cc), ["boss@work.example"]);
    assert.equal(h.world.sent.length, 0);
  });
});

test("redirect_message send: popup 'Redirect this email?', then sent unchanged", async () => {
  await withMail({ world: standardWorld(), env: SEND }, async (h) => {
    const r = await h.ok("redirect_message", {
      message: refBy(h, "Invoice 42"),
      to: ["accountant@example.org"],
      action: "send",
    });
    assert.equal(r.status, "sent");
    assert.match(h.popups[0], /^Redirect this email\?/);
    assert.match(h.popups[0], /To: accountant@example\.org/);
    assert.equal(h.world.sent.length, 1);
    assert.equal(h.world.sent[0].subject, "Invoice 42");
    assert.equal(h.world.sent[0].body, "Your invoice");
    assert.deepEqual(addrs(h.world.sent[0].to), ["accountant@example.org"]);
    assert.equal(h.world.outgoing.length, 0);
  });
});

test("redirect_message send declined: nothing sent, no window", async () => {
  await withMail(
    { world: standardWorld(), env: SEND, answer: "decline" },
    async (h) => {
      const r = await h.ok("redirect_message", {
        message: refBy(h, "Invoice 42"),
        to: ["accountant@example.org"],
        action: "send",
      });
      assert.equal(r.status, "not_sent");
      assert.equal(h.world.sent.length, 0);
      assert.equal(callsOf(h, "redirect").length, 0);
    },
  );
});

test("redirect_message send in a client without popups stays open for the user to send", async () => {
  await withMail(
    { world: standardWorld(), env: SEND, popups: false },
    async (h) => {
      const r = await h.call("redirect_message", {
        message: refBy(h, "Invoice 42"),
        to: ["accountant@example.org"],
        action: "send",
      });
      assert.equal(r.error, false);
      assert.match(
        r.text,
        /^Not sent: .*the redirect is open in Mail for the user to send/,
      );
      assert.equal(r.data.status, "open_in_compose_window");
      assert.equal(h.world.sent.length, 0);
      assert.equal(h.world.outgoing.length, 1);
    },
  );
});

test("redirect_message without the send permission only offers open", async () => {
  await withMail({ world: standardWorld() }, async (h) => {
    const tool = (await h.tools()).find((t) => t.name === "redirect_message");
    assert.deepEqual(tool.inputSchema.properties.action.enum, ["open"]);
  });
});

test("redirect_message refuses an invalid recipient and needs at least one", async (t) => {
  await withMail({ world: standardWorld(), env: SEND }, async (h) => {
    await t.test("invalid", async () => {
      const err = await h.fail("redirect_message", {
        message: refBy(h, "Invoice 42"),
        to: ["not an address"],
      });
      assert.match(err, /Not a valid email address/);
    });
    await t.test("empty", async () => {
      const r = await h.call("redirect_message", {
        message: refBy(h, "Invoice 42"),
        to: [],
      });
      assert.equal(r.error, true);
    });
    assert.equal(callsOf(h, "redirect").length, 0);
  });
});
