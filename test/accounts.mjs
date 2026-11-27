#!/usr/bin/env node
// Live end-to-end tests against real Mail accounts (Gmail, Outlook/Exchange, iCloud, IMAP…).
// Opt-in and explicit: nothing runs unless APPLE_MAIL_TEST_ACCOUNTS is set.
//
//   APPLE_MAIL_TEST_ACCOUNTS="Gmail,Outlook,iCloud"   accounts to test (names as in Mail; at least 2 to send)
//   APPLE_MAIL_TEST_SEND=1                            also send test emails between THOSE accounts
//
// Everything it creates has "MCP Test <run id>" in the subject or name, is addressed only to
// the tested accounts' own addresses, and is moved to Trash at the end. Each email it writes
// makes Mail flash a window briefly (Mail's behaviour).
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ref, session, sleep, stepper } from "./helpers/session.mjs";

const NAMES = (process.env.APPLE_MAIL_TEST_ACCOUNTS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
if (!NAMES.length) {
  console.log(
    'Set APPLE_MAIL_TEST_ACCOUNTS="Account A,Account B" to run the live account tests.',
  );
  process.exit(0);
}
const SEND = process.env.APPLE_MAIL_TEST_SEND === "1";
const RUN = `MCP Test ${Date.now().toString(36)}`;
const WORK = mkdtempSync(join(tmpdir(), "amm-acct-"));
const ATT = join(WORK, "mcp-test-attachment.txt");
const ATT_TEXT = `attachment for ${RUN}\n`;
writeFileSync(ATT, ATT_TEXT);
const BASE = {
  APPLE_MAIL_PERMISSIONS: "all",
  APPLE_MAIL_ATTACHMENT_DIRS: WORK,
  APPLE_MAIL_OUTPUT_DIRS: WORK,
  APPLE_MAIL_AUDIT_LOG: join(WORK, "audit.log"),
  APPLE_MAIL_MAX_BULK: "500",
};
const { step, results, failures } = stepper();
const s = await session({}, { base: BASE });
s.answer = "accept";
console.log(`Run: ${RUN}  (work folder ${WORK})`);

/** Poll until fn() returns a truthy value (mail delivery, server sync). */
async function until(what, fn, ms = 480_000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(8000);
  }
}
const find = async (account, subject, mailbox = "inbox") =>
  (await s.ok("search_messages", { account, mailbox, subject, limit: 20 }))
    .messages;

// ------------------------------------------------------------------ discovery
const acct = {}; // name -> { address, special, mailboxes }
await step("accounts exist, special mailboxes are real folders", async () => {
  const la = await s.ok("list_accounts");
  for (const n of NAMES) {
    const a = la.accounts.find((x) => x.name === n);
    assert.ok(
      a,
      `account "${n}" not found (have: ${la.accounts.map((x) => x.name).join(", ")})`,
    );
    const mb = (await s.ok("list_mailboxes", { account: n, counts: false }))
      .accounts[0];
    const paths = mb.mailboxes.map((m) => m.path);
    for (const k of ["inbox", "sent", "drafts", "trash"])
      assert.ok(mb.special[k], `${n}: no ${k} mailbox`);
    // Every special mailbox must be a folder that really exists (Gmail's hidden "Archive" alias isn't).
    for (const [k, p] of Object.entries(mb.special))
      assert.ok(
        paths.includes(p),
        `${n}: ${k} → "${p}" is not in the mailbox list`,
      );
    acct[n] = { address: a.email_addresses[0], special: mb.special, paths };
  }
});
const next = (i) => NAMES[(i + 1) % NAMES.length];

// ------------------------------------------------------------------ drafts (nothing is sent)
await step(
  "drafts: saved in each account's Drafts with recipients and attachment",
  async () => {
    for (const [i, n] of NAMES.entries()) {
      const to = acct[next(i)].address;
      const r = await s.ok("compose_message", {
        from: acct[n].address,
        to: [to],
        subject: `${RUN} draft`,
        body: `# Draft\n\n**${RUN}** from ${n}.`,
        attachments: [ATT],
      });
      assert.equal(r.status, "saved_to_drafts", `${n}: ${JSON.stringify(r)}`);
      assert.ok(r.draft, `${n}: draft not found after saving`);
      assert.equal(
        r.draft.mailbox,
        acct[n].special.drafts,
        `${n}: saved to ${r.draft.mailbox}`,
      );
      const m = await s.ok("get_message", { message: r.draft, format: "none" });
      assert.ok(
        m.to.some((x) => x.includes(to)),
        `${n}: draft recipients ${m.to}`,
      );
      assert.equal(
        m.attachments.length,
        1,
        `${n}: draft attachments ${m.attachments.length}`,
      );
    }
  },
);
await step(
  "drafts: same subject to different people keeps both drafts",
  async () => {
    const n = NAMES[0];
    const subject = `${RUN} same-subject`;
    for (const to of [acct[next(0)].address, acct[n].address])
      await s.ok("compose_message", {
        from: acct[n].address,
        to: [to],
        subject,
        body: "x",
        format: "plain",
      });
    const drafts = await find(n, subject, "drafts");
    assert.equal(drafts.length, 2, `expected 2 drafts, found ${drafts.length}`);
  },
);

// ------------------------------------------------------------------ sending between the accounts
const got = {}; // receiving account -> message summary
if (SEND && NAMES.length >= 2) {
  await step(
    "send: each account sends to the next (popup accepted)",
    async () => {
      for (const [i, n] of NAMES.entries()) {
        const before = s.popups.length;
        const r = await s.ok("compose_message", {
          from: acct[n].address,
          to: [acct[next(i)].address],
          subject: `${RUN} send from ${n}`,
          body: `Hello from **${n}**.\n\n- one\n- two\n\nCan you reply? ${RUN}`,
          attachments: [ATT],
          action: "send",
        });
        assert.equal(r.status, "sent", `${n}: ${JSON.stringify(r)}`);
        assert.equal(
          s.popups.length,
          before + 1,
          "one confirmation popup per send",
        );
      }
    },
  );
  // One step per account: a late delivery (e.g. filed in Junk by the server, which Mail
  // downloads on its own schedule) only affects that account's steps.
  for (const [i, n] of NAMES.entries()) {
    const to = next(i);
    await step(`send: ${to} receives the email from ${n}`, async () => {
      let polls = 0;
      got[to] = await until(`mail in ${to}`, async () => {
        await s.call("check_mail", { account: to, synchronize: polls++ % 2 === 1 });
        return (await find(to, `${RUN} send from ${n}`))[0];
      });
    });
  }
  for (const n of Object.keys(got)) {
    const m = got[n];
    let moved;
    let inboxCopy;
    let latest;
    const folder = "MCP Test"; // reused across runs: iCloud and Outlook don't let scripts delete folders
    await step(`${n}: read text, HTML, attachment, source`, async () => {
      const full = await s.ok("get_message", {
        message: ref(m),
        format: "both",
      });
      assert.match(full.body, new RegExp(RUN));
      assert.ok(
        full.html && /<(b|strong)[ >]/i.test(full.html),
        "Markdown arrived as formatted HTML",
      );
      assert.ok(
        full.attachments.some((a) => a.name === "mcp-test-attachment.txt"),
        "attachment listed",
      );
      const saved = await s.ok("save_attachments", {
        message: ref(m),
        folder: WORK,
        names: ["mcp-test-attachment.txt"],
      });
      // Exchange rewrites text attachments with CRLF line endings on its servers.
      assert.equal(
        readFileSync(saved.saved[0].path, "utf8").replace(/\r\n/g, "\n"),
        ATT_TEXT,
        "attachment content intact",
      );
      const src = await s.ok("get_message_source", {
        message: ref(m),
        save_to_folder: WORK,
      });
      assert.ok(existsSync(src.saved));
    });
    await step(`${n}: flags, colors, read state`, async () => {
      await s.ok("update_messages", {
        messages: [ref(m)],
        flag_color: "orange",
        read: true,
        background_color: "blue",
      });
      const hit = (
        await s.ok("search_messages", {
          account: n,
          mailbox: "inbox",
          flag_color: "orange",
          subject: RUN,
        })
      ).messages;
      assert.ok(
        hit.some((x) => x.id === m.id),
        "orange flag searchable",
      );
      await s.ok("update_messages", {
        messages: [ref(m)],
        flagged: false,
        read: false,
        background_color: "none",
      });
      const back = await s.ok("get_message", {
        message: ref(m),
        format: "none",
      });
      assert.equal(back.flagged, false);
      assert.equal(back.read, false);
    });
    await step(`${n}: folder, move into it (or a clear "undone" from the server), copy to inbox`, async () => {
      if (!acct[n].paths.includes(folder))
        assert.ok((await s.ok("create_mailbox", { account: n, path: folder })).created, "folder created");
      const r = (await s.ok("move_messages", { messages: [ref(m)], to_account: n, to_mailbox: folder })).results[0];
      if (r.error) {
        // Outlook undoes moves into folders created by script; the tool must say so and give the current ref.
        assert.match(r.error, /server undid this move/);
        assert.ok(r.current?.id, "current ref after an undone move");
        console.log(`  note: ${n}: server undid the move into "${folder}" (reported correctly)`);
        moved = r.current;
      } else {
        moved = r.to;
        assert.equal(moved.mailbox, folder);
        assert.ok(moved.id, `new id after move: ${JSON.stringify(moved)}`);
      }
      assert.equal((await s.ok("get_message", { message: moved, format: "none" })).id, moved.id);
      inboxCopy =
        moved.mailbox === acct[n].special.inbox
          ? moved
          : (await s.ok("copy_messages", { messages: [moved], to_account: n, to_mailbox: "inbox" })).results[0].to;
      assert.equal(inboxCopy?.mailbox, acct[n].special.inbox, JSON.stringify(inboxCopy));
    });
    await step(`${n}: archive, junk, not junk`, async () => {
      assert.ok(inboxCopy?.id, "needs the inbox copy");
      const ar = (await s.ok("archive_messages", { messages: [inboxCopy] }))
        .results[0];
      assert.ok(!ar.error, ar.error);
      assert.equal(ar.to.mailbox, acct[n].special.archive);
      const j0 = await s.ok("set_junk", { messages: [ar.to], junk: true });
      assert.ok(!j0.results?.[0]?.error, j0.results?.[0]?.error);
      const j = j0
        .results[0];
      assert.equal(j.to.mailbox, acct[n].special.junk);
      const nj = (await s.ok("set_junk", { messages: [j.to], junk: false }))
        .results[0];
      assert.equal(nj.to.mailbox, acct[n].special.inbox);
      latest = nj.to; // where the email is now (on Gmail the copy and the original are one email)
    });
    await step(
      `${n}: reply draft goes to the sender, from this account; then send it`,
      async () => {
        const sender =
          NAMES[(NAMES.indexOf(n) - 1 + NAMES.length) % NAMES.length];
        const r = await s.ok("reply_message", {
          message: latest ?? moved ?? ref(m),
          body: `Reply from **${n}**`,
        });
        assert.equal(r.status, "saved_to_drafts");
        assert.ok(
          r.to.some((x) => x.includes(acct[sender].address)),
          `reply to ${r.to}`,
        );
        assert.ok(r.from.includes(acct[n].address), `reply from ${r.from}`);
        assert.match(r.subject, /^Re: /);
        const sent = await s.ok("send_draft", {
          message: r.draft,
          action: "send",
        });
        assert.equal(sent.status, "sent");
        assert.equal(sent.draft_removed, true);
      },
    );
    await step(`${n}: forward draft keeps the attachment`, async () => {
      const f = await s.ok("forward_message", {
        message: latest ?? moved ?? ref(m),
        to: [acct[n].address],
        body: "FYI",
      });
      assert.equal(f.status, "saved_to_drafts");
      assert.match(f.subject, /^Fwd: /);
      assert.ok(f.attachments >= 1, `forward attachments: ${f.attachments}`);
      // The staged copies are deleted right after the save: the draft must still have its own.
      assert.ok(f.draft, "forward draft found");
      const d = await until(`${n}: forward draft attachment`, async () => {
        const full = await s.ok("get_message", { message: f.draft, format: "none" });
        return full.attachments?.some((a) => a.name === "mcp-test-attachment.txt") ? full : null;
      }, 60_000);
      assert.ok(d, "forward draft keeps the attachment");
    });
    await step(`${n}: rename folder and back (or a clear "undone" from the server)`, async () => {
      const r = await s.call("rename_mailbox", { account: n, mailbox: folder, new_name: `${folder} ${RUN.slice(-8)}` });
      if (r.error) {
        assert.match(r.text, /server undid the rename/);
        console.log(`  note: ${n}: server undid the rename (reported correctly)`);
        return;
      }
      assert.equal(r.data.new_path, `${folder} ${RUN.slice(-8)}`);
      await sleep(2000);
      const back = await s.ok("rename_mailbox", { account: n, mailbox: `${folder} ${RUN.slice(-8)}`, new_name: folder });
      assert.equal(back.new_path, folder);
    });
  }
  for (const n of NAMES) {
    const replier = next(NAMES.indexOf(n));
    if (!got[replier]) continue; // that account never got the email, so it couldn't reply
    await step(`${n}: the reply arrives and get_thread shows the conversation`, async () => {
      const reply = await until(`reply in ${n}`, async () => {
        await s.call("check_mail", { account: n, synchronize: true });
        return (await find(n, `Re: ${RUN} send from ${n}`))[0];
      });
      const t = await s.ok("get_thread", { message: ref(reply) });
      assert.ok(t.count >= 2, `${n}: thread has ${t.count} message(s)`);
    });
  }
}

// ------------------------------------------------------------------ search, bulk, export, limits
await step(
  "search: one result per email (no Gmail label duplicates)",
  async () => {
    const r = await s.ok("search_messages", { subject: RUN, limit: 200 });
    const labels = NAMES.filter((n) => acct[n].paths.some((p) => /^\[(gmail|google mail)\]\//i.test(p)));
  const keys = r.messages.filter((x) => labels.includes(x.account)).map((x) => `${x.account}|${x.date}|${x.subject}`);
    assert.equal(new Set(keys).size, keys.length, "duplicate results");
  },
);
await step("export: mbox of the run's messages", async () => {
  const e = await s.ok("export_messages", {
    where: { subject: RUN },
    format: "mbox",
    folder: WORK,
  });
  assert.ok(e.exported > 0 && existsSync(e.files[0]));
});
await step(
  "address limit: only that account's address is visible",
  async () => {
    const n = NAMES[0];
    const lim = await session(
      { APPLE_MAIL_ADDRESSES: acct[n].address },
      { base: BASE },
    );
    try {
      const la = await lim.ok("list_accounts");
      assert.deepEqual(
        la.accounts.map((a) => a.name),
        [n],
      );
      const r = await lim.ok("search_messages", {
        subject: RUN,
        include_junk: true,
        limit: 200,
      });
      for (const x of r.messages) assert.equal(x.account, n);
    } finally {
      await lim.close();
    }
  },
);

// ------------------------------------------------------------------ cleanup
await step("cleanup: every test message moved to Trash", async () => {
  let left = [];
  for (let round = 0; round < 4; round++) {
    for (const n of NAMES) {
      const where = { account: n, subject: RUN, include_junk: true };
      const dry = await s.ok("delete_messages", { where, dry_run: true });
      // A count can change between the dry run and the delete (servers settle); the next round retries.
      if (dry.would_affect) await s.call("delete_messages", { where, expected_count: dry.would_affect });
    }
    // Servers settle later (Gmail drafts, Exchange): sync and look again.
    for (const n of NAMES) await s.call("check_mail", { account: n, synchronize: true });
    await sleep(15000);
    left = (await s.ok("search_messages", { subject: RUN, include_junk: true, limit: 200 })).messages;
    if (!left.length) break;
  }
  assert.equal(left.length, 0, `left: ${left.map((x) => `${x.account}:${x.mailbox}`).join(", ")}`);
});

await s.close();
console.log(
  `\n${results.length - failures()}/${results.length} passed. Work folder: ${WORK}`,
);
console.log(readdirSync(WORK).length ? "" : "");
process.exit(failures() ? 1 : 0);
