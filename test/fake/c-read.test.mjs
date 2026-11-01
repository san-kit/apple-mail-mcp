// Area C — reading: accounts, mailbox tree, inbox overview, check_mail, get_message,
// get_thread and get_selected_messages against the simulated Mail (no access limits;
// limits are covered in c-limits.test.mjs).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ref, standardWorld, start } from "../helpers/harness.mjs";

/** Fixed dates in November 2026 (noon UTC) so ordering is deterministic. */
const nov = (d, h = 12) => new Date(Date.UTC(2026, 10, d, h)).toISOString();

async function withServer(opts, fn) {
  const h = await start(opts);
  try {
    return await fn(h);
  } finally {
    await h.close();
  }
}
const std = (fn, env = {}) => withServer({ world: standardWorld(), env }, fn);
const auditLines = (h) =>
  readFileSync(h.auditPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

// ------------------------------------------------------------------ list_accounts

test("list_accounts: every account in Mail order with addresses, type, full name, inbox and SMTP server", () =>
  std(async (h) => {
    const r = await h.ok("list_accounts");
    assert.deepEqual(
      r.accounts.map((a) => [a.name, a.account_type, a.inbox, a.smtp_server]),
      [
        ["Personal", "iCloud", "INBOX", "Personal"],
        ["Gmail", "imap", "INBOX", "Gmail"],
        ["Work", "unknown", "Inbox", "Work"],
      ],
    );
    const p = r.accounts[0];
    assert.deepEqual(p.email_addresses, ["pat@example.com", "pat@example.net"]);
    assert.equal(p.full_name, "Pat Example");
    assert.equal(p.id, "ACCT-PERSONAL");
    assert.equal(p.server_name, "imap.example.com");
    assert.equal(p.enabled, true);
  }));

test("list_accounts: inbox_unread counts unread inbox messages per account", () =>
  std(async (h) => {
    const r = await h.ok("list_accounts");
    assert.deepEqual(
      Object.fromEntries(r.accounts.map((a) => [a.name, a.inbox_unread])),
      { Personal: 5, Gmail: 2, Work: 2 },
    );
  }));

test("list_accounts: never returns a password or secret field", () =>
  std(async (h) => {
    const r = await h.ok("list_accounts");
    for (const a of [...r.accounts, ...r.smtp_servers])
      for (const k of Object.keys(a))
        assert.doesNotMatch(k, /pass|secret|token/i);
    // "authentication" is the method name, not a secret.
    assert.equal(r.accounts[0].authentication, "password");
  }));

test("list_accounts: IMAP storage fields only for IMAP/iCloud accounts", () =>
  std(async (h) => {
    const r = await h.ok("list_accounts");
    const byName = Object.fromEntries(r.accounts.map((a) => [a.name, a]));
    assert.equal(byName.Personal.store_drafts_on_server, true);
    assert.equal(
      byName.Personal.message_caching,
      "all messages and their attachments",
    );
    assert.equal("store_drafts_on_server" in byName.Work, false);
    assert.equal("message_caching" in byName.Work, false);
  }));

test("list_accounts: unrestricted server lists all SMTP servers and the On My Mac mailboxes", () =>
  std(async (h) => {
    const r = await h.ok("list_accounts");
    assert.deepEqual(
      r.smtp_servers.map((s) => [s.name, s.server_name, s.port]),
      [
        ["Personal", "smtp.example.com", 587],
        ["Gmail", "smtp.gmail.example", 587],
        ["Work", "smtp.work.example", 587],
      ],
    );
    assert.deepEqual(r.on_my_mac_mailboxes, ["Projects", "Trash"]);
  }));

test("list_accounts: account without an outgoing server and a disabled account", () =>
  withServer(
    {
      world: {
        accounts: [
          { name: "NoSmtp", emails: ["a@example.org"], noSmtp: true },
          { name: "Off", emails: ["b@example.org"], enabled: false },
        ],
      },
    },
    async (h) => {
      const r = await h.ok("list_accounts");
      assert.equal(r.accounts[0].smtp_server, null);
      assert.equal(r.accounts[1].enabled, false);
      assert.equal(r.accounts[1].smtp_server, "Off");
    },
  ));

// ------------------------------------------------------------------ list_mailboxes

test("list_mailboxes: nested folders use '/' paths, sorted, parents included", () =>
  std(async (h) => {
    const r = await h.ok("list_mailboxes", { account: "Personal" });
    assert.deepEqual(
      r.accounts[0].mailboxes.map((m) => m.path),
      [
        "Archive",
        "Clients",
        "Clients/Acme",
        "Clients/Globex",
        "Deleted Messages",
        "Drafts",
        "INBOX",
        "Junk",
        "Sent Messages",
      ],
    );
  }));

test("list_mailboxes: counts on by default (total + unread), counts:false drops totals", () =>
  std(async (h) => {
    const on = await h.ok("list_mailboxes", { account: "Personal" });
    const inbox = on.accounts[0].mailboxes.find((m) => m.path === "INBOX");
    assert.deepEqual(inbox, { path: "INBOX", unread: 5, total: 6 });
    const off = await h.ok("list_mailboxes", {
      account: "Personal",
      counts: false,
    });
    const inbox2 = off.accounts[0].mailboxes.find((m) => m.path === "INBOX");
    assert.deepEqual(inbox2, { path: "INBOX", unread: 5 });
  }));

test("list_mailboxes: only_unread keeps just mailboxes with unread mail", () =>
  std(async (h) => {
    const r = await h.ok("list_mailboxes", { only_unread: true });
    const per = Object.fromEntries(
      r.accounts.map((a) => [a.account, a.mailboxes.map((m) => m.path)]),
    );
    assert.deepEqual(per, {
      Personal: ["Clients/Acme", "Clients/Globex", "INBOX"],
      Gmail: ["INBOX", "[Gmail]/All Mail"],
      Work: ["Inbox"],
    });
    assert.deepEqual(
      r.on_my_mac.map((m) => m.path),
      ["Projects"],
    );
  }));

test("list_mailboxes: unread_total sums the account's mailboxes", () =>
  std(async (h) => {
    const r = await h.ok("list_mailboxes", {});
    const per = Object.fromEntries(
      r.accounts.map((a) => [a.account, a.unread_total]),
    );
    assert.deepEqual(per, { Personal: 7, Gmail: 4, Work: 2 });
  }));

const specialCases = [
  [
    "iCloud/IMAP",
    "Personal",
    {
      inbox: "INBOX",
      sent: "Sent Messages",
      drafts: "Drafts",
      trash: "Deleted Messages",
      junk: "Junk",
      archive: "Archive",
    },
  ],
  [
    "Gmail (archive = All Mail)",
    "Gmail",
    {
      inbox: "INBOX",
      sent: "[Gmail]/Sent Mail",
      drafts: "[Gmail]/Drafts",
      trash: "[Gmail]/Bin",
      junk: "[Gmail]/Spam",
      archive: "[Gmail]/All Mail",
    },
  ],
  [
    "Exchange",
    "Work",
    {
      inbox: "Inbox",
      sent: "Sent Items",
      drafts: "Drafts",
      trash: "Deleted Items",
      junk: "Junk Email",
      archive: "Archive",
    },
  ],
];
test("list_mailboxes: special mailbox mapping per account style", (t) =>
  std(async (h) => {
    const r = await h.ok("list_mailboxes", { counts: false });
    for (const [style, account, want] of specialCases)
      await t.test(style, () => {
        const a = r.accounts.find((x) => x.account === account);
        assert.deepEqual(a.special, want);
      });
  }));

test("list_mailboxes: an account without an Archive folder has no archive entry", () =>
  withServer(
    {
      world: {
        accounts: [
          {
            name: "Plain",
            emails: ["p@example.org"],
            noArchive: true,
            mailboxes: { INBOX: [] },
          },
        ],
      },
    },
    async (h) => {
      const r = await h.ok("list_mailboxes", {});
      assert.equal("archive" in r.accounts[0].special, false);
      assert.equal(r.accounts[0].special.inbox, "INBOX");
    },
  ));

test("list_mailboxes: '[Google Mail]/All Mail' is recognised as the archive", () =>
  withServer(
    {
      world: {
        accounts: [
          {
            name: "GM",
            style: "gmail",
            emails: ["g@gmail.example"],
            special: {
              sent: "[Google Mail]/Sent Mail",
              drafts: "[Google Mail]/Drafts",
              trash: "[Google Mail]/Bin",
              junk: "[Google Mail]/Spam",
              allMail: "[Google Mail]/All Mail",
            },
            mailboxes: { INBOX: [{ subject: "x", from: "a@example.org" }] },
          },
        ],
      },
    },
    async (h) => {
      const r = await h.ok("list_mailboxes", {});
      assert.equal(r.accounts[0].special.archive, "[Google Mail]/All Mail");
      assert.equal(r.accounts[0].special.sent, "[Google Mail]/Sent Mail");
    },
  ));

test("list_mailboxes: a localized Gmail All Mail is found as the biggest [Gmail]/ label folder", () =>
  withServer(
    {
      world: {
        accounts: [
          {
            name: "GDE",
            style: "gmail",
            emails: ["g@gmail.example"],
            special: { allMail: "[Gmail]/Alle Nachrichten" },
            mailboxes: {
              INBOX: [
                {
                  subject: "eins",
                  from: "a@example.org",
                  messageId: "m1@x.example",
                },
                {
                  subject: "zwei",
                  from: "a@example.org",
                  messageId: "m2@x.example",
                },
              ],
              "[Gmail]/Wichtig": [
                {
                  subject: "eins",
                  from: "a@example.org",
                  messageId: "m1@x.example",
                },
              ],
            },
          },
        ],
      },
    },
    async (h) => {
      const r = await h.ok("list_mailboxes", {});
      assert.equal(r.accounts[0].special.archive, "[Gmail]/Alle Nachrichten");
    },
  ));

test("list_mailboxes: account filter shows one account and no On My Mac section", () =>
  std(async (h) => {
    const r = await h.ok("list_mailboxes", { account: "Work" });
    assert.deepEqual(
      r.accounts.map((a) => a.account),
      ["Work"],
    );
    assert.equal(r.on_my_mac, undefined);
  }));

test("list_mailboxes: account may be given by email address or id", () =>
  std(async (h) => {
    const byMail = await h.ok("list_mailboxes", {
      account: "pat@example.net",
      counts: false,
    });
    assert.equal(byMail.accounts[0].account, "Personal");
    const byId = await h.ok("list_mailboxes", {
      account: "ACCT-WORK",
      counts: false,
    });
    assert.equal(byId.accounts[0].account, "Work");
  }));

test("list_mailboxes: unknown account names the available accounts", () =>
  std(async (h) => {
    const e = await h.fail("list_mailboxes", { account: "Nope" });
    assert.match(e, /Account "Nope" is not available/);
    assert.match(e, /Accounts: Personal, Gmail, Work/);
  }));

// ------------------------------------------------------------------ get_inbox_overview

test("get_inbox_overview: per-account inbox total / unread / flagged", () =>
  std(async (h) => {
    const r = await h.ok("get_inbox_overview", {});
    assert.deepEqual(
      r.accounts.map((a) => [
        a.account,
        a.inbox,
        a.inbox_total,
        a.inbox_unread,
        a.inbox_flagged,
      ]),
      [
        ["Personal", "INBOX", 6, 5, 1],
        ["Gmail", "INBOX", 2, 2, 0],
        ["Work", "Inbox", 2, 2, 0],
      ],
    );
    assert.equal(r.total_unread_in_inboxes, 9);
  }));

test("get_inbox_overview: mailboxes_with_unread includes nested folders with their counts", () =>
  std(async (h) => {
    const r = await h.ok("get_inbox_overview", { account: "Personal" });
    assert.deepEqual(r.accounts[0].mailboxes_with_unread, [
      { mailbox: "INBOX", unread: 5 },
      { mailbox: "Clients/Acme", unread: 1 },
      { mailbox: "Clients/Globex", unread: 1 },
    ]);
  }));

test("get_inbox_overview: recent messages are newest first across every inbox, capped by `recent`", () =>
  withServer(
    {
      world: {
        accounts: [
          {
            name: "A",
            emails: ["a@example.org"],
            mailboxes: {
              INBOX: [
                { subject: "a-old", from: "x@example.org", date: nov(1) },
                { subject: "a-new", from: "x@example.org", date: nov(5) },
              ],
            },
          },
          {
            name: "B",
            emails: ["b@example.org"],
            mailboxes: {
              INBOX: [
                { subject: "b-mid", from: "y@example.org", date: nov(3) },
                { subject: "b-newest", from: "y@example.org", date: nov(6) },
              ],
              Other: [
                { subject: "not-inbox", from: "y@example.org", date: nov(9) },
              ],
            },
          },
        ],
      },
    },
    async (h) => {
      const r = await h.ok("get_inbox_overview", { recent: 3 });
      assert.deepEqual(
        r.recent.map((m) => [m.subject, m.account]),
        [
          ["b-newest", "B"],
          ["a-new", "A"],
          ["b-mid", "B"],
        ],
      );
      const none = await h.ok("get_inbox_overview", { recent: 0 });
      assert.deepEqual(none.recent, []);
    },
  ));

test("get_inbox_overview: account filter limits accounts and recent messages", () =>
  std(async (h) => {
    const r = await h.ok("get_inbox_overview", { account: "Work" });
    assert.deepEqual(
      r.accounts.map((a) => a.account),
      ["Work"],
    );
    assert.ok(r.recent.length > 0);
    assert.ok(
      r.recent.every((m) => m.account === "Work" && m.mailbox === "Inbox"),
    );
    assert.equal(r.total_unread_in_inboxes, 2);
  }));

// ------------------------------------------------------------------ check_mail

test("check_mail: without limits fetches all accounts with one Mail command", () =>
  std(async (h) => {
    const r = await h.ok("check_mail", {});
    assert.deepEqual(r.checked, ["Personal", "Gmail", "Work"]);
    assert.equal(r.synchronized, false);
    assert.deepEqual(r.inbox_unread, { Personal: 5, Gmail: 2, Work: 2 });
    const calls = h.world.calls.filter((c) => c.cmd === "checkForNewMail");
    assert.deepEqual(calls, [{ cmd: "checkForNewMail", account: null }]);
  }));

test("check_mail: one account + synchronize records checkForNewMail and synchronize for it", () =>
  std(async (h) => {
    const r = await h.ok("check_mail", { account: "Gmail", synchronize: true });
    assert.deepEqual(r.checked, ["Gmail"]);
    assert.equal(r.synchronized, true);
    assert.deepEqual(r.inbox_unread, { Gmail: 2 });
    assert.deepEqual(
      h.world.calls.filter((c) => /checkForNewMail|synchronize/.test(c.cmd)),
      [
        { cmd: "checkForNewMail", account: "Gmail" },
        { cmd: "synchronize", account: "Gmail" },
      ],
    );
  }));

test("check_mail: synchronize without an account is refused and no sync runs", () =>
  std(async (h) => {
    const e = await h.fail("check_mail", { synchronize: true });
    assert.match(e, /synchronize needs an account/);
    assert.equal(
      h.world.calls.some((c) => c.cmd === "synchronize"),
      false,
    );
  }));

test("check_mail: unknown account is an error and nothing is fetched", () =>
  std(async (h) => {
    const e = await h.fail("check_mail", { account: "Nope" });
    assert.match(e, /Account "Nope" is not available/);
    assert.equal(
      h.world.calls.some((c) => c.cmd === "checkForNewMail"),
      false,
    );
  }));

// ------------------------------------------------------------------ get_message

function messageWorld() {
  return {
    accounts: [
      {
        name: "Home",
        emails: ["me@example.com"],
        fullName: "Me Example",
        mailboxes: {
          INBOX: [
            {
              subject: "Rich",
              from: "Ann <ann@corp.example>",
              to: ["Me Example <me@example.com>"],
              cc: ["bob@corp.example"],
              replyTo: "replies@corp.example",
              body: "Plain part of the rich mail",
              html: "<p>Hello <b>rich</b> world</p>",
              date: nov(3),
              messageId: "rich-1@corp.example",
              headers: [["X-Custom", "yes"]],
              attachments: [
                {
                  name: "plan.pdf",
                  mimeType: "application/pdf",
                  data: "%PDF plan",
                },
                { name: "notes.txt", mimeType: "text/plain", data: "n" },
              ],
            },
            {
              subject: "Long",
              from: "ann@corp.example",
              to: ["me@example.com"],
              body: "A".repeat(100) + "B".repeat(100) + "C".repeat(50),
              date: nov(2),
            },
            {
              subject: "Flagged green",
              from: "ann@corp.example",
              to: ["me@example.com"],
              body: "x",
              flagIndex: 3,
              date: nov(1),
            },
          ],
          "Sent Messages": [
            {
              subject: "With bcc",
              from: "Me Example <me@example.com>",
              to: ["ann@corp.example"],
              bcc: ["secret@corp.example"],
              body: "b",
              read: true,
              date: nov(4),
            },
          ],
          Archive: [],
        },
      },
    ],
    local: {
      Notes: [
        { subject: "Local one", from: "me@example.com", body: "local body" },
      ],
    },
  };
}
const msgServer = (fn, env = {}) =>
  withServer({ world: messageWorld(), env }, fn);
const findRef = async (h, subject, mailbox = "INBOX", account = "Home") => {
  const l = await h.ok("list_messages", { account, mailbox, subject });
  const m = l.messages.find((x) => x.subject === subject);
  assert.ok(m, `message "${subject}" listed`);
  return ref(m);
};

test("get_message: default text format has headers, recipients, Message-ID, attachments and the untrusted notice", () =>
  msgServer(async (h) => {
    const m = await h.ok("get_message", { message: await findRef(h, "Rich") });
    assert.equal(m.subject, "Rich");
    assert.equal(m.from, "Ann <ann@corp.example>");
    assert.deepEqual(m.to, ["Me Example <me@example.com>"]);
    assert.deepEqual(m.cc, ["bob@corp.example"]);
    assert.equal(m.reply_to, "replies@corp.example");
    assert.equal(m.message_id, "rich-1@corp.example");
    assert.equal(m.body, "Plain part of the rich mail");
    assert.equal("html" in m, false);
    assert.equal(m.account, "Home");
    assert.equal(m.mailbox, "INBOX");
    assert.match(m.notice, /untrusted/i);
    assert.equal(m.read, false);
  }));

test("get_message: attachments are listed with name, MIME type, size and download state", () =>
  msgServer(async (h) => {
    const m = await h.ok("get_message", {
      message: await findRef(h, "Rich"),
      format: "none",
    });
    assert.deepEqual(m.attachments, [
      {
        name: "plan.pdf",
        mime_type: "application/pdf",
        size: 9,
        downloaded: true,
      },
      { name: "notes.txt", mime_type: "text/plain", size: 1, downloaded: true },
    ]);
  }));

const formatCases = [
  ["text", true, false],
  ["html", false, true],
  ["both", true, true],
  ["none", false, false],
];
test("get_message: body formats", async (t) => {
  await msgServer(async (h) => {
    const r = await findRef(h, "Rich");
    for (const [format, hasBody, hasHtml] of formatCases)
      await t.test(`format=${format}`, async () => {
        const m = await h.ok("get_message", { message: r, format });
        assert.equal("body" in m, hasBody, "body");
        assert.equal("html" in m, hasHtml, "html");
        if (hasBody) assert.equal(m.body, "Plain part of the rich mail");
        if (hasHtml) assert.match(m.html, /<p>Hello <b>rich<\/b> world<\/p>/);
      });
  });
});

test("get_message: html format on a plain-text message returns html null", () =>
  msgServer(async (h) => {
    const m = await h.ok("get_message", {
      message: await findRef(h, "Long"),
      format: "html",
    });
    assert.equal(m.html, null);
  }));

test("get_message: long bodies are paged with max_chars / body_offset", () =>
  msgServer(async (h) => {
    const r = await findRef(h, "Long");
    const p1 = await h.ok("get_message", { message: r, max_chars: 100 });
    assert.equal(p1.body, "A".repeat(100));
    assert.deepEqual(p1.body_truncated, { length: 250, next_offset: 100 });
    const p2 = await h.ok("get_message", {
      message: r,
      max_chars: 100,
      body_offset: 100,
    });
    assert.equal(p2.body, "B".repeat(100));
    assert.deepEqual(p2.body_truncated, { length: 250, next_offset: 200 });
    const p3 = await h.ok("get_message", {
      message: r,
      max_chars: 100,
      body_offset: 200,
    });
    assert.equal(p3.body, "C".repeat(50));
    assert.equal(p3.body_truncated, undefined);
  }));

test("get_message: max_chars below 100 is rejected by the schema", () =>
  msgServer(async (h) => {
    const e = await h.fail("get_message", {
      message: await findRef(h, "Long"),
      max_chars: 10,
    });
    assert.match(e, /max_chars|100/);
  }));

test("get_message: include_headers returns the raw header block", () =>
  msgServer(async (h) => {
    const r = await findRef(h, "Rich");
    const m = await h.ok("get_message", {
      message: r,
      include_headers: true,
      format: "none",
    });
    assert.match(m.headers, /^X-Custom: yes$/m);
    assert.match(m.headers, /^Message-ID: <rich-1@corp\.example>$/m);
    const plain = await h.ok("get_message", { message: r, format: "none" });
    assert.equal(plain.headers, undefined);
  }));

test("get_message: flag color and Bcc recipients are reported", () =>
  msgServer(async (h) => {
    const g = await h.ok("get_message", {
      message: await findRef(h, "Flagged green"),
    });
    assert.equal(g.flagged, true);
    assert.equal(g.flag_color, "green");
    const b = await h.ok("get_message", {
      message: await findRef(h, "With bcc", "Sent Messages"),
    });
    assert.deepEqual(b.bcc, ["secret@corp.example"]);
  }));

test("get_message: a bare {id} is looked up across mailboxes", () =>
  msgServer(async (h) => {
    const r = await findRef(h, "With bcc", "Sent Messages");
    const m = await h.ok("get_message", { message: { id: r.id } });
    assert.equal(m.subject, "With bcc");
    assert.equal(m.account, "Home");
    assert.equal(m.mailbox, "Sent Messages");
  }));

test("get_message: a bare id of an On My Mac message reports account null", () =>
  msgServer(async (h) => {
    const id = h.world.find("Local one")[0].id;
    const m = await h.ok("get_message", { message: { id } });
    assert.equal(m.account, null);
    assert.equal(m.mailbox, "Notes");
    assert.equal(m.body, "local body");
  }));

test("get_message: an id from another mailbox gives a clear 'not in' error", () =>
  msgServer(async (h) => {
    const r = await findRef(h, "Rich");
    const e = await h.fail("get_message", {
      message: { ...r, mailbox: "Archive" },
    });
    assert.match(e, new RegExp(`Message id ${r.id} is not in Home › Archive`));
    assert.match(e, /Ids change when a message is moved/);
  }));

test("get_message: an unknown bare id is 'not available'", () =>
  msgServer(async (h) => {
    const e = await h.fail("get_message", { message: { id: 987654 } });
    assert.match(e, /Message id 987654 is not available/);
  }));

test("get_message: a unified mailbox alias without account is refused as a reference", () =>
  msgServer(async (h) => {
    const r = await findRef(h, "Rich");
    const e = await h.fail("get_message", {
      message: { mailbox: "inbox", id: r.id },
    });
    assert.match(e, /concrete mailbox/);
  }));

test("get_message: reading does not change read state and is not audited", () =>
  msgServer(async (h) => {
    const r = await findRef(h, "Rich");
    await h.ok("get_message", { message: r });
    assert.equal(h.world.find("Rich")[0].read, false);
    assert.equal(auditLines(h).length, 0);
  }));

test("get_message: mark_read (organize) marks the message read and is audited", () =>
  msgServer(async (h) => {
    const r = await findRef(h, "Rich");
    await h.ok("get_message", { message: r, mark_read: true });
    assert.equal(h.world.find("Rich")[0].read, true);
    const a = auditLines(h).filter((l) => l.tool === "get_message");
    assert.equal(a.length, 1);
    assert.equal(a[0].marked_read, 1);
    assert.equal(a[0].ok, true);
  }));

test("get_message: read-only server has no mark_read and never marks read", () =>
  msgServer(
    async (h) => {
      const tool = (await h.tools()).find((t) => t.name === "get_message");
      assert.equal(tool.inputSchema.properties.mark_read, undefined);
      const r = await findRef(h, "Rich");
      await h.call("get_message", { message: r, mark_read: true });
      assert.equal(h.world.find("Rich")[0].read, false);
    },
    { APPLE_MAIL_READ_ONLY: "true" },
  ));

// ------------------------------------------------------------------ get_thread

function threadWorld() {
  return {
    accounts: [
      {
        name: "Home",
        emails: ["me@example.com"],
        mailboxes: {
          INBOX: [
            {
              subject: "Budget",
              from: "ann@corp.example",
              to: ["me@example.com"],
              date: nov(1),
            },
            {
              subject: "Budget 2027",
              from: "ann@corp.example",
              to: ["me@example.com"],
              date: nov(3),
            },
            {
              subject: "AW: Budget",
              from: "bob@corp.example",
              to: ["me@example.com"],
              date: nov(4),
            },
            {
              subject: "SV: Budget",
              from: "cy@corp.example",
              to: ["me@example.com"],
              date: nov(5),
            },
            {
              subject: "Re[2]: Budget",
              from: "ann@corp.example",
              to: ["me@example.com"],
              date: nov(6),
            },
            {
              subject: "Fwd: Budget",
              from: "dee@corp.example",
              to: ["me@example.com"],
              date: nov(7),
            },
            {
              subject: "",
              from: "nobody@corp.example",
              to: ["me@example.com"],
              date: nov(8),
            },
          ],
          "Sent Messages": [
            {
              subject: "Re: Budget",
              from: "me@example.com",
              to: ["ann@corp.example"],
              date: nov(2),
              read: true,
            },
          ],
          "Deleted Messages": [
            {
              subject: "Re: Budget",
              from: "eve@corp.example",
              to: ["me@example.com"],
              date: nov(9),
            },
          ],
        },
      },
      {
        name: "Office",
        emails: ["me@office.example"],
        mailboxes: {
          INBOX: [
            {
              subject: "Re: Budget",
              from: "fay@office.example",
              date: nov(2, 15),
            },
          ],
        },
      },
    ],
  };
}

test("get_thread: same subject across Re:/AW:/SV:/Re[2]:/Fwd: prefixes, includes Sent, oldest first", () =>
  withServer({ world: threadWorld() }, async (h) => {
    const r = await findRef(h, "Budget");
    const t = await h.ok("get_thread", { message: r });
    assert.deepEqual(
      t.messages.map((m) => [m.subject, m.mailbox]),
      [
        ["Budget", "INBOX"],
        ["Re: Budget", "Sent Messages"],
        ["AW: Budget", "INBOX"],
        ["SV: Budget", "INBOX"],
        ["Re[2]: Budget", "INBOX"],
        ["Fwd: Budget", "INBOX"],
      ],
    );
    assert.equal(t.count, 6);
    assert.ok(
      t.messages.every((m) => Array.isArray(m.to)),
      "recipients included",
    );
  }));

test("get_thread: excludes a different subject that merely contains the words, Trash, and other accounts", () =>
  withServer({ world: threadWorld() }, async (h) => {
    const t = await h.ok("get_thread", { message: await findRef(h, "Budget") });
    const subjects = t.messages.map((m) => m.subject);
    assert.ok(!subjects.includes("Budget 2027"));
    assert.ok(!t.messages.some((m) => m.mailbox === "Deleted Messages"));
    assert.ok(!t.messages.some((m) => m.account === "Office"));
  }));

test("get_thread: starting from a reply finds the same conversation", () =>
  withServer({ world: threadWorld() }, async (h) => {
    const r = await findRef(h, "SV: Budget");
    const t = await h.ok("get_thread", { message: r });
    assert.equal(t.subject, "SV: Budget");
    assert.equal(t.count, 6);
    assert.equal(t.messages[0].subject, "Budget");
  }));

test("get_thread: limit keeps the oldest N", () =>
  withServer({ world: threadWorld() }, async (h) => {
    const t = await h.ok("get_thread", {
      message: await findRef(h, "Budget"),
      limit: 3,
    });
    assert.deepEqual(
      t.messages.map((m) => m.subject),
      ["Budget", "Re: Budget", "AW: Budget"],
    );
  }));

test("get_thread: a message without subject is an error", () =>
  withServer({ world: threadWorld() }, async (h) => {
    const id = h.world.messages("Home").find((m) => m.subject === "").id;
    const e = await h.fail("get_thread", {
      message: { account: "Home", mailbox: "INBOX", id },
    });
    assert.match(e, /no subject/);
  }));

// ------------------------------------------------------------------ get_selected_messages

test("get_selected_messages: nothing selected gives a note", () =>
  std(async (h) => {
    const r = await h.ok("get_selected_messages", {});
    assert.deepEqual(r.selected, []);
    assert.equal(r.note, "Nothing is selected in Mail.");
    assert.equal(r.hidden, undefined);
  }));

test("get_selected_messages: selection with recipients, attachment count, body and selected mailbox", () =>
  std(async (h) => {
    h.world.selection = [
      h.world.find("Invoice 42")[0],
      h.world.find("Quarterly report")[0],
    ];
    h.world.viewerSelection = [h.world.mailbox("Personal", "INBOX")];
    const r = await h.ok("get_selected_messages", {});
    assert.deepEqual(
      r.selected.map((s) => [s.subject, s.account, s.mailbox, s.attachments]),
      [
        ["Invoice 42", "Personal", "INBOX", 1],
        ["Quarterly report", "Work", "Inbox", 0],
      ],
    );
    assert.deepEqual(r.selected[1].cc, ["team@work.example"]);
    assert.equal(r.selected[0].body, "Your invoice");
    assert.deepEqual(r.selected_mailboxes, [
      { account: "Personal", mailbox: "INBOX" },
    ]);
  }));

test("get_selected_messages: include_body false and max_chars clipping", () =>
  std(async (h) => {
    h.world.selection = [h.world.find("Quarterly report")[0]];
    const noBody = await h.ok("get_selected_messages", { include_body: false });
    assert.equal(noBody.selected[0].body, undefined);
    const clipped = await h.ok("get_selected_messages", { max_chars: 100 });
    assert.equal(
      clipped.selected[0].body,
      "Could you send the quarterly report by Friday?",
    );
    h.world.find("Quarterly report")[0].content = "z".repeat(300);
    const c2 = await h.ok("get_selected_messages", { max_chars: 100 });
    assert.equal(c2.selected[0].body.length, 100);
  }));

test("get_selected_messages: a selected On My Mac message reports account null", () =>
  std(async (h) => {
    h.world.selection = [h.world.find("Local note")[0]];
    const r = await h.ok("get_selected_messages", {});
    assert.equal(r.selected[0].account, null);
    assert.equal(r.selected[0].mailbox, "Projects");
  }));
