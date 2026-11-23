// Regressions found by the live tests on a real Gmail account (see test/accounts.mjs).
// The simulation models Gmail as Mail shows it: one email has the same id in every
// label folder; Bin/Spam take it out of every label.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ref, standardWorld, start } from "../helpers/harness.mjs";

const SEND = { APPLE_MAIL_PERMISSIONS: "all" };

async function withH(opts, fn) {
  const h = await start(opts);
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

test("Gmail: archive resolves to the real [Gmail]/All Mail folder, not Mail's hidden 'Archive' alias", () =>
  withH({ world: standardWorld() }, async (h) => {
    const mb = (
      await h.ok("list_mailboxes", { account: "Gmail", counts: false })
    ).accounts[0];
    assert.equal(mb.special.archive, "[Gmail]/All Mail");
    assert.ok(
      mb.mailboxes.some((m) => m.path === mb.special.archive),
      "archive is a listed folder",
    );
  }));

test("Gmail: get_message by bare id lands on the INBOX copy, not All Mail (same id in both)", () =>
  withH({ world: standardWorld() }, async (h) => {
    const m = h.world
      .mailbox("Gmail", "INBOX")
      .messages.find((x) => x.subject === "Gmail hello");
    assert.ok(
      h.world
        .mailbox("Gmail", "[Gmail]/All Mail")
        .messages.some((x) => x.id === m.id),
      "world: shared id",
    );
    const r = await h.ok("get_message", {
      message: { id: m.id },
      format: "none",
    });
    assert.equal(r.mailbox, "INBOX");
  }));

test("Gmail: search returns each email once and prefers Sent/Drafts/INBOX over All Mail", () =>
  withH({ world: standardWorld(), env: SEND }, async (h) => {
    await h.ok("compose_message", {
      from: "pat.example@gmail.example",
      to: ["friend@other.example"],
      subject: "Gmail sent one",
      body: "x",
      action: "send",
    });
    await h.ok("compose_message", {
      from: "pat.example@gmail.example",
      to: ["friend@other.example"],
      subject: "Gmail draft one",
      body: "x",
    });
    const r = await h.ok("search_messages", {
      account: "Gmail",
      query: "Gmail",
      limit: 50,
    });
    const by = Object.fromEntries(
      r.messages.map((m) => [m.subject, m.mailbox]),
    );
    assert.equal(
      r.messages.length,
      new Set(r.messages.map((m) => m.subject)).size,
      "no duplicates",
    );
    assert.equal(by["Gmail hello"], "INBOX");
    assert.equal(by["Gmail sent one"], "[Gmail]/Sent Mail");
    assert.equal(by["Gmail draft one"], "[Gmail]/Drafts");
  }));

test("Gmail: deleting from INBOX takes the email out of All Mail too, with exactly one delete", () =>
  withH({ world: standardWorld(), env: SEND }, async (h) => {
    const list = await h.ok("list_messages", { account: "Gmail" });
    const m = list.messages.find((x) => x.subject === "Gmail hello");
    const before = h.world.calls.filter((c) => c.cmd === "delete").length;
    const r = await h.ok("delete_messages", { messages: [ref(m)] });
    assert.equal(r.moved_to_trash, 1);
    assert.equal(
      h.world.calls.filter((c) => c.cmd === "delete").length - before,
      1,
      "no second delete through another label",
    );
    const places = h.world.find("Gmail hello").map((x) => x.mailbox.path());
    assert.deepEqual(places, ["[Gmail]/Bin"]);
  }));

test("Gmail: the same email passed twice (INBOX + All Mail refs) is deleted once without errors", () =>
  withH({ world: standardWorld(), env: SEND }, async (h) => {
    const m = h.world
      .mailbox("Gmail", "INBOX")
      .messages.find((x) => x.subject === "Gmail hello");
    const r = await h.ok("delete_messages", {
      messages: [
        { account: "Gmail", mailbox: "INBOX", id: m.id },
        { account: "Gmail", mailbox: "[Gmail]/All Mail", id: m.id },
      ],
    });
    assert.deepEqual(r.errors, []);
    assert.equal(h.world.calls.filter((c) => c.cmd === "delete").length, 1);
  }));

test("Gmail: archive drops the INBOX label and keeps the email in All Mail", () =>
  withH({ world: standardWorld() }, async (h) => {
    const m = (await h.ok("list_messages", { account: "Gmail" })).messages.find(
      (x) => x.subject === "Gmail hello",
    );
    const r = (await h.ok("archive_messages", { messages: [ref(m)] }))
      .results[0];
    assert.equal(r.to.mailbox, "[Gmail]/All Mail");
    assert.deepEqual(
      h.world.find("Gmail hello").map((x) => x.mailbox.path()),
      ["[Gmail]/All Mail"],
    );
  }));

test("Gmail: statistics over all mailboxes don't count the user's own sent mail and drafts as received", () =>
  withH({ world: standardWorld(), env: SEND }, async (h) => {
    await h.ok("compose_message", {
      from: "pat.example@gmail.example",
      to: ["friend@other.example"],
      subject: "Mine",
      body: "x",
      action: "send",
    });
    const all = await h.ok("get_statistics", {
      account: "Gmail",
      scope: "all",
      days: 30,
    });
    const inbox = await h.ok("get_statistics", { account: "Gmail", days: 30 });
    assert.equal(all.received, inbox.received);
    assert.ok(
      !all.top_senders.some((s) => s.key === "pat.example@gmail.example"),
    );
  }));

test("moving to 'Archive' without an account is refused as ambiguous (several accounts have one)", () =>
  withH({ world: standardWorld() }, async (h) => {
    const m = (await h.ok("list_messages", { account: "Personal" }))
      .messages[0];
    const err = await h.fail("move_messages", {
      messages: [ref(m)],
      to_mailbox: "archive",
    });
    assert.match(err, /several accounts/);
  }));

test("'archive' without an account lists every visible account's archive", () =>
  withH({ world: standardWorld() }, async (h) => {
    const r = await h.ok("list_messages", { mailbox: "archive", limit: 50 });
    const boxes = new Set(r.messages.map((m) => `${m.account}:${m.mailbox}`));
    for (const b of boxes)
      assert.match(
        b,
        /^(Personal:Archive|Gmail:\[Gmail\]\/All Mail|Work:Archive)$/,
      );
    assert.ok(
      r.messages.some((m) => m.account === "Gmail"),
      "Gmail's All Mail included",
    );
  }));
