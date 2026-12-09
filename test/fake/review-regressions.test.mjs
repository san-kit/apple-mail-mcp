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
