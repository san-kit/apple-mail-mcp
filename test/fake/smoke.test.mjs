// Smoke test for the simulated Mail: the core tools run end to end.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ref, standardWorld, start } from "../helpers/harness.mjs";

test("smoke: accounts, mailboxes, list, search, read, draft, send, delete", async () => {
  const h = await start({
    world: standardWorld(),
    env: { APPLE_MAIL_PERMISSIONS: "all" },
  });
  try {
    const la = await h.ok("list_accounts");
    assert.deepEqual(
      la.accounts.map((a) => a.name),
      ["Personal", "Gmail", "Work"],
    );
    const mbs = await h.ok("list_mailboxes", {});
    const gmail = mbs.accounts.find((a) => a.account === "Gmail");
    assert.equal(gmail.special.archive, "[Gmail]/All Mail");
    const inbox = await h.ok("list_messages", { account: "Personal" });
    assert.equal(inbox.messages[0].subject, "Lunch on Friday?");
    const s = await h.ok("search_messages", { query: "hello" });
    assert.ok(s.messages.some((m) => m.subject === "Gmail hello"));
    assert.equal(
      s.messages.filter((m) => m.subject === "Gmail hello").length,
      1,
      "Gmail copy counted once",
    );
    const m = await h.ok("get_message", { message: ref(inbox.messages[0]) });
    assert.match(m.body, /lunch on Friday/i);
    const d = await h.ok("compose_message", {
      to: ["alex@friends.example"],
      subject: "Hi",
      body: "**Hello**",
      from: "pat@example.com",
    });
    assert.equal(d.status, "saved_to_drafts");
    assert.ok(d.draft?.id, JSON.stringify(d));
    const sent = await h.ok("compose_message", {
      to: ["alex@friends.example"],
      subject: "Sent one",
      body: "x",
      action: "send",
      from: "pat@example.com",
    });
    assert.equal(sent.status, "sent");
    assert.equal(h.popups.length, 1);
    const del = await h.ok("delete_messages", {
      messages: [ref(inbox.messages[1])],
    });
    assert.equal(del.moved_to_trash, 1);
  } finally {
    await h.close();
  }
});
