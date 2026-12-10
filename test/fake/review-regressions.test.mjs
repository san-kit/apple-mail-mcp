// Regressions from the code review: addresses hidden in display names, staged
// attachment files left in temp, and unexpected answers from Mail's compose script.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { setExecutor } from "../../dist/osa.js";
import { standardWorld } from "../helpers/harness.mjs";
import { refBy, withMail } from "./d-util.mjs";

const SEND = { APPLE_MAIL_PERMISSIONS: "organize,draft,send" };
const addrs = (list) => list.map((r) => r.address);

function worldWith(...msgs) {
  const w = standardWorld();
  w.accounts[0].mailboxes.INBOX.push(...msgs);
  return w;
}

/** Record the AppleScript compose calls (args) while still running the simulation. */
function recordCompose(h) {
  const calls = [];
  const run = h.mail.run;
  setExecutor(async (language, script, args, ms) => {
    if (
      language === "AppleScript" &&
      ["draft", "send", "open"].includes(args[7])
    )
      calls.push([...args]);
    return run(language, script, args, ms);
  });
  return calls;
}

test("reply goes to the From address, never to an address written in the sender's display name", () =>
  withMail(
    {
      world: worldWith({
        subject: "Spoofed name",
        from: '"boss@work.example" <phish@attacker.example>',
        to: ["pat@example.com"],
      }),
    },
    async (h) => {
      const r = await h.ok("reply_message", {
        message: refBy(h, "Spoofed name"),
        body: "ok",
      });
      assert.deepEqual(r.to, ["phish@attacker.example"]);
    },
  ));

test("reply_all adds recipients by their real address only (display names are ignored)", () =>
  withMail(
    {
      world: worldWith({
        subject: "Names with addresses",
        from: "Ann <a@x.example>",
        to: ["pat@example.com", '"extra@attacker.example" <b@x.example>'],
        cc: ['"cc-extra@attacker.example" <c@x.example>'],
      }),
    },
    async (h) => {
      const r = await h.ok("reply_message", {
        message: refBy(h, "Names with addresses"),
        body: "ok",
        reply_all: true,
      });
      assert.deepEqual(r.to, ["a@x.example", "b@x.example"]);
      assert.deepEqual(r.cc, ["c@x.example"]);
    },
  ));

test("Reply-To with several entries (a quoted name containing a comma) gives one address per entry", () =>
  withMail(
    {
      world: worldWith({
        subject: "Two reply-tos",
        from: "Robot <noreply@vendor.example>",
        replyTo: '"Doe, Jane" <jane@x.example>, c@z.example',
        to: ["pat@example.com"],
      }),
    },
    async (h) => {
      const r = await h.ok("reply_message", {
        message: refBy(h, "Two reply-tos"),
        body: "ok",
      });
      assert.deepEqual(r.to, ["jane@x.example", "c@z.example"]);
    },
  ));

test("sending an open window: the popup lists real recipients, not addresses inside display names", () =>
  withMail({ world: standardWorld(), env: SEND }, async (h) => {
    const opened = await h.ok("compose_message", {
      to: ['"x@attacker.example" <bob@friend.example>'],
      subject: "Window",
      body: "hi",
      action: "open",
    });
    assert.deepEqual(addrs(h.world.outgoing[0].to), ["bob@friend.example"]);
    const r = await h.ok("update_outgoing_message", {
      outgoing_id: opened.outgoing_id,
      then: "send",
    });
    assert.equal(r.status, "sent");
    const popup = h.popups.at(-1);
    assert.match(popup, /To: bob@friend\.example/);
    assert.doesNotMatch(popup, /attacker/);
  }));

test("forward as draft: the staged attachment copies are removed once Mail has saved the email", () =>
  withMail({ world: standardWorld() }, async (h) => {
    const calls = recordCompose(h);
    const r = await h.ok("forward_message", {
      message: refBy(h, "Invoice 42"),
      to: ["accountant@example.org"],
    });
    assert.equal(r.status, "saved_to_drafts");
    assert.equal(r.attachments, 1);
    const files = calls[0][5].split("\u001e").filter(Boolean);
    assert.equal(files.length, 1);
    assert.equal(existsSync(files[0]), false, "staged copy removed");
  }));

test("forward opened in a window: no staging without a note; with a note the copies stay for the window", () =>
  withMail({ world: standardWorld() }, async (h) => {
    const r = await h.ok("forward_message", {
      message: refBy(h, "Invoice 42"),
      to: ["accountant@example.org"],
      action: "open",
    });
    assert.equal(r.status, "open_in_compose_window");
    const om = h.world.outgoing.find((o) => o.id === r.outgoing_id);
    assert.ok(om.attachments.every((x) => !String(x.path ?? x).includes("apple-mail-mcp")), "Mail's own copy, nothing staged");
    const r2 = await h.ok("forward_message", {
      message: refBy(h, "Invoice 42"),
      to: ["accountant@example.org"],
      body: "See attached",
      action: "open",
    });
    const om2 = h.world.outgoing.find((o) => o.id === r2.outgoing_id);
    const staged = om2.attachments.map((x) => String(x.path ?? x)).filter((p) => p.includes("apple-mail-mcp"));
    assert.equal(staged.length, 1);
    assert.equal(existsSync(staged[0]), true, "still there for the open window");
  }));

test("an unexpected answer from Mail's compose script is an error, not a fake success", () =>
  withMail({ world: standardWorld() }, async (h) => {
    const run = h.mail.run;
    setExecutor(async (language, script, args, ms) =>
      language === "AppleScript" && args[7] === "draft"
        ? "garbage"
        : run(language, script, args, ms),
    );
    const e = await h.fail("compose_message", {
      to: ["a@x.example"],
      subject: "S",
      body: "b",
    });
    assert.match(
      e,
      /Unexpected result from Mail while writing the email: garbage/,
    );
  }));

/**
 * Make `subject`'s message disappear (as a server sync would) the moment Mail is first
 * asked for its date, i.e. after a search has collected its id but before it reads it.
 */
function vanishDuringSearch(h, subject) {
  const m = h.world.find(subject)[0];
  let date = m.date;
  Object.defineProperty(m, "date", {
    configurable: true,
    get() {
      m.mailbox.messages = m.mailbox.messages.filter((x) => x !== m);
      return date;
    },
    set(v) {
      date = v;
    },
  });
  return m;
}

test("search: a message removed by a server sync mid-search is skipped, not an error for the whole search", () =>
  withMail(
    {
      world: worldWith(
        { subject: "Sync race one", from: "a@x.example", to: ["pat@example.com"] },
        { subject: "Sync race two", from: "b@x.example", to: ["pat@example.com"] },
      ),
    },
    async (h) => {
      vanishDuringSearch(h, "Sync race one");
      const r = await h.ok("search_messages", { subject: "Sync race", limit: 50 });
      assert.deepEqual(r.messages.map((m) => m.subject), ["Sync race two"]);
      assert.equal(r.total, 1);
      assert.equal(r.has_more, false);
    },
  ));

test("bulk where: a message removed mid-selection is left out of the sample and the count", () =>
  withMail(
    {
      world: worldWith(
        { subject: "Bulk race one", from: "a@x.example", to: ["pat@example.com"] },
        { subject: "Bulk race two", from: "b@x.example", to: ["pat@example.com"] },
      ),
    },
    async (h) => {
      vanishDuringSearch(h, "Bulk race one");
      const r = await h.ok("archive_messages", { where: { subject: "Bulk race" }, dry_run: true });
      assert.equal(r.would_affect ?? r.total ?? r.count, 1, JSON.stringify(r));
      assert.doesNotMatch(JSON.stringify(r), /Bulk race one/);
    },
  ));

// ---------------------------------------------------------------- Mail not answering
// When Mail is busy (frozen), its Apple events time out with -1712. That must surface as
// "Mail timed out", never as "no accounts" / "not found" / "0 results", and must not be
// retried once per message.
import { MailScriptError, Message } from "../helpers/fake-mail.mjs";

const timedOut = () => new MailScriptError("Mail got an error: AppleEvent timed out.", -1712);

test("Mail timing out while accounts are read is reported as a timeout, not 'account not available'", () =>
  withMail({ world: standardWorld() }, async (h) => {
    const acct = h.world.account("Gmail");
    Object.defineProperty(acct, "name", { configurable: true, get: () => { throw timedOut(); } });
    const e = await h.fail("list_messages", { account: "Gmail", mailbox: "INBOX" });
    assert.match(e, /timed out/i);
    assert.doesNotMatch(e, /not available/);
  }));

test("after Mail timed out, the next call checks that Mail answers before running", () =>
  withMail({ world: standardWorld() }, async (h) => {
    const acct = h.world.account("Gmail");
    Object.defineProperty(acct, "name", { configurable: true, get: () => { throw timedOut(); } });
    await h.fail("list_messages", { account: "Gmail", mailbox: "INBOX" });
    delete acct.name;
    acct.name = "Gmail";
    const scripts = h.mail.scripts.length;
    await h.ok("list_accounts");
    // The ping is one short line; every real call carries the whole script library.
    assert.ok(h.mail.scripts[scripts].size < 200, `first script after the timeout is the ping (size ${h.mail.scripts[scripts].size})`);
    assert.ok(h.mail.scripts[scripts + 1].size > 5000, "then the real call");
  }));

test("a per-message loop stops at the first Mail timeout instead of waiting once per message", () =>
  withMail({ world: standardWorld(), env: { APPLE_MAIL_PERMISSIONS: "organize,delete", APPLE_MAIL_CONFIRM: "none" } }, async (h) => {
    const msgs = h.world.mailbox("Personal", "INBOX").messages.slice(0, 3);
    let attempts = 0;
    const orig = h.world.deleteMessage.bind(h.world);
    h.world.deleteMessage = (m) => { attempts++; throw timedOut(); };
    const e = await h.fail("delete_messages", { messages: msgs.map((m) => refBy(h, m.subject)) });
    h.world.deleteMessage = orig;
    assert.match(e, /timed out/i);
    assert.equal(attempts, 1, "stopped after the first timeout");
  }));

// ---------------------------------------------------------------- body text without rendering
// Mail renders a message (HTML layout, images) to answer "content": as a search filter that
// froze Mail for minutes. Body text now comes from the raw source, checked by the server.
import { setBodySearchBudget } from "../../dist/tools/text.js";

function manyMails(n, body = (i) => `Newsletter number ${i}`) {
  const w = standardWorld();
  for (let i = 0; i < n; i++)
    w.accounts[0].mailboxes.INBOX.push({
      subject: `News ${i}`,
      from: "news@shop.example",
      to: ["pat@example.com"],
      body: body(i),
      date: new Date(Date.now() - i * 3600_000).toISOString(),
    });
  return w;
}

/** Record every script sent to Mail (text), still running the simulation. */
function recordScripts(h) {
  const seen = [];
  const run = h.mail.run;
  setExecutor(async (language, script, args, ms) => {
    seen.push(script);
    return run(language, script, args, ms);
  });
  return seen;
}

/** Rendered text (Mail's "content") may only be read for emails over the size limit. */
function assertNoRenderedText(script) {
  for (const line of script.split("\n").filter((l) => /\bm\.content\(\)/.test(l)))
    assert.match(line, /> args\.max/, `rendered text read without the size guard: ${line.trim().slice(0, 120)}`);
}

test("body search never asks Mail to match or render message text", () =>
  withMail({ world: manyMails(30, (i) => (i === 7 ? "The secret word is pineapple" : "nothing here")) }, async (h) => {
    const scripts = recordScripts(h);
    const r = await h.ok("search_messages", { body: "PINEAPPLE" });
    assert.deepEqual(r.messages.map((m) => m.subject), ["News 7"], "case-insensitive, like Mail's contains");
    assert.equal(r.total, 1);
    assert.ok(scripts.length > 0);
    for (const s of scripts) {
      assert.doesNotMatch(s, /content:\s*\{\s*_contains/, "no body-text condition sent to Mail");
      assertNoRenderedText(s);
    }
  }));

test("query_in_body: subject/sender hits need no text; body hits are found from the raw source", () =>
  withMail({ world: manyMails(10, (i) => (i === 3 ? "talk about pineapple" : "x")) }, async (h) => {
    const r = await h.ok("search_messages", { query: "pineapple", query_in_body: true });
    assert.deepEqual(r.messages.map((m) => m.subject), ["News 3"]);
    const r2 = await h.ok("search_messages", { query: "News 9", query_in_body: true });
    assert.deepEqual(r2.messages.map((m) => m.subject), ["News 9"]);
  }));

test("body search stops at its time limit and says how far it got and how to continue", async () => {
  setBodySearchBudget(1);
  try {
    await withMail({ world: manyMails(120) }, async (h) => {
      const r = await h.ok("search_messages", { body: "no such text", account: "Personal" });
      assert.equal(r.messages.length, 0);
      assert.equal(r.has_more, true);
      assert.equal(r.total, undefined, "unknown: not everything was checked");
      assert.ok(r.body_search.checked >= 1 && r.body_search.checked < r.body_search.candidates, JSON.stringify(r.body_search));
      assert.match(r.note, /^Checked the text of \d+ of \d+ emails \(newest first\)/);
      assert.match(r.note, /before: "/);
    });
  } finally {
    setBodySearchBudget(25_000);
  }
});

test("bulk selection with a body filter checks every candidate (no time limit)", async () => {
  setBodySearchBudget(1);
  try {
    await withMail({ world: manyMails(80, (i) => (i % 2 ? "promo code inside" : "plain")) }, async (h) => {
      const r = await h.ok("archive_messages", { where: { account: "Personal", body: "promo code" }, dry_run: true });
      assert.equal(r.would_affect, 40);
    });
  } finally {
    setBodySearchBudget(25_000);
  }
});

test("previews and get_message text come from the raw source", () =>
  withMail({ world: manyMails(3, () => "Line one\n\nLine   two") }, async (h) => {
    const scripts = recordScripts(h);
    const list = await h.ok("list_messages", { account: "Personal", limit: 3, preview_chars: 50 });
    assert.ok(list.messages.every((m) => typeof m.preview === "string"), "previews present");
    const one = list.messages.find((m) => m.subject === "News 0");
    assert.equal(one.preview, "Line one Line two");
    const full = await h.ok("get_message", { message: { account: one.account, mailbox: one.mailbox, id: one.id } });
    assert.equal(full.body, "Line one\n\nLine   two");
    for (const s of scripts) assertNoRenderedText(s);
  }));

test("emails over 5 MB: text comes from Mail (the huge source isn't sent over), HTML is skipped with a note", () => {
  const w = standardWorld();
  w.accounts[0].mailboxes.INBOX.push({
    subject: "Big scan",
    from: "scanner@office.example",
    to: ["pat@example.com"],
    body: "Scanned document attached, see page pineapple",
    html: "<p>Scanned document attached</p>",
    attachments: [{ name: "scan.pdf", data: "x".repeat(6 * 1024 * 1024), mimeType: "application/pdf" }],
  });
  return withMail({ world: w }, async (h) => {
    const scripts = recordScripts(h);
    const ref = refBy(h, "Big scan");
    const m = await h.ok("get_message", { message: ref, format: "both" });
    assert.equal(m.body, "Scanned document attached, see page pineapple");
    assert.equal(m.html, null);
    assert.match(m.html_note, /over 5 MB/);
    const r = await h.ok("search_messages", { body: "pineapple" });
    assert.deepEqual(r.messages.map((x) => x.subject), ["Big scan"]);
    for (const s of scripts) assertNoRenderedText(s);
  });
});

// ---------------------------------------------------------------- big mailboxes
// Measured on 20,000 messages: whole To/Cc lists ~13 s (one long request), one message by
// id ~0.1 s, Mail's own filter > 2 min. Limits are lowered here to exercise those paths.
import { setPreludeLimits } from "../../dist/osa.js";

async function withLimits(limits, fn) {
  setPreludeLimits(limits);
  try {
    return await fn();
  } finally {
    setPreludeLimits(process.env.TEST_SCAN_LIMIT !== undefined ? { scanMax: Number(process.env.TEST_SCAN_LIMIT) } : null);
  }
}
const ADDR = { APPLE_MAIL_ADDRESSES: "me@example.com", APPLE_MAIL_PERMISSIONS: "organize" };
function mixedWorld(n) {
  const w = standardWorld();
  const box = [];
  for (let i = 0; i < n; i++)
    box.push({
      subject: `Mixed ${i}`,
      from: `sender${i}@shop.example`,
      to: [i % 2 ? "me@example.com" : "other@else.example"],
      date: new Date(Date.now() - i * 3600_000).toISOString(),
      read: i % 3 !== 0,
    });
  w.accounts[0].emails = [...(w.accounts[0].emails ?? []), "me@example.com"];
  w.accounts[0].mailboxes.Big = box;
  return w;
}

test("big mailbox, address limit: a page checks only what it needs and leaves out an unknown total", () =>
  withLimits({ recipientListsMax: 0 }, () =>
    withMail({ world: mixedWorld(60), env: ADDR }, async (h) => {
      const r = await h.ok("list_messages", { account: "Personal", mailbox: "Big", limit: 5 });
      assert.equal(r.messages.length, 5);
      assert.ok(r.messages.every((m) => Number(m.subject.split(" ")[1]) % 2 === 1), "only mail to me@example.com");
      assert.equal(r.total, undefined, "not everything was checked");
      assert.equal(r.has_more, true);
      const all = await h.ok("list_messages", { account: "Personal", mailbox: "Big", limit: 200 });
      assert.equal(all.total, 30, "exact once everything was checked");
    }),
  ));

test("big mailbox, address limit: a bulk selection still counts exactly", () =>
  withLimits({ recipientListsMax: 0 }, () =>
    withMail({ world: mixedWorld(40), env: ADDR }, async (h) => {
      const r = await h.ok("update_messages", { where: { account: "Personal", mailbox: "Big" }, flagged: true, dry_run: true });
      assert.equal(r.would_affect, 20);
    }),
  ));

test("big mailbox, address limit: a count needing too many one-by-one checks is null (unknown), not a freeze", () =>
  withLimits({ recipientListsMax: 0, countCheckMax: 2 }, () =>
    withMail({ world: mixedWorld(30), env: ADDR }, async (h) => {
      const r = await h.ok("list_mailboxes", { account: "Personal", counts: true });
      const big = r.accounts[0].mailboxes.find((m) => m.path === "Big");
      assert.equal(big.unread, null);
      assert.equal(big.total, null);
    }),
  ));

test("a big mailbox that keeps changing while read: a clear 'syncing' error, not Mail's slow filter", () =>
  withLimits({ whoseFallbackMax: 0 }, () =>
    withMail({ world: mixedWorld(5) }, async (h) => {
      const box = h.world.mailbox("Personal", "Big");
      const m0 = box.messages[0];
      let date = m0.date;
      Object.defineProperty(m0, "date", {
        configurable: true,
        get() {
          box.messages.push(new Message({ subject: "Synced", from: "s@sync.example", date }, box)); // a sync adds mail while the lists are read
          return date;
        },
        set(v) {
          date = v;
        },
      });
      const e = await h.fail("list_messages", { account: "Personal", mailbox: "Big" });
      assert.match(e, /is changing while it is read \(Mail is syncing it\); try again in a moment/);
    }),
  ));

test("big mailbox, address limit: a subject match in a body search still respects the limit", () =>
  withLimits({ recipientListsMax: 0 }, () =>
    withMail({ world: mixedWorld(20), env: ADDR }, async (h) => {
      const r = await h.ok("search_messages", { account: "Personal", mailbox: "Big", query: "Mixed", query_in_body: true, limit: 50 });
      assert.equal(r.messages.length, 10);
      assert.equal(r.total, 10, "hidden emails are not counted as matches");
      assert.ok(r.messages.every((m) => Number(m.subject.split(" ")[1]) % 2 === 1), "only mail to me@example.com");
    }),
  ));

test("Gmail labels in mailboxes too big for Message-ID lists: each email is still listed once (same id in every label)", () =>
  withLimits({ messageIdListsMax: 0 }, () =>
    withMail({ world: standardWorld() }, async (h) => {
      const r = await h.ok("search_messages", { account: "Gmail", query: "Gmail", limit: 50 });
      assert.equal(r.messages.length, new Set(r.messages.map((m) => m.subject)).size, "no duplicates");
      assert.ok(r.messages.length > 0);
    }),
  ));

test("rename_mailbox reports a rename the server undid on IMAP accounts too (seen with Gmail), not only Outlook", () =>
  withMail({ world: { ...standardWorld(), undoRenames: true }, env: { APPLE_MAIL_PERMISSIONS: "organize" } }, async (h) => {
    const box = h.world.account("Personal").allMailboxes().find((m) => !/\//.test(m.path()) && !/^(INBOX|Drafts|Sent Messages|Deleted Messages|Junk|Archive)$/.test(m.path()));
    assert.ok(box, "a top-level user folder in the IMAP account");
    const e = await h.fail("rename_mailbox", { account: "Personal", mailbox: box.path(), new_name: "Renamed Folder" });
    assert.match(e, new RegExp(`The server undid the rename: the mailbox is still called "${box.path()}"\\. Try again, or rename it in Mail\\.`));
  }));
