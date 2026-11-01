// Area C — list_messages and search_messages: mailbox resolution, every filter, paging,
// errors, Trash/Junk handling and Gmail label de-duplication.
import assert from "node:assert/strict";
import { test } from "node:test";
import { start } from "../helpers/harness.mjs";

// Bare dates mean local midnight: run in a fixed zone west of UTC so the difference shows.
process.env.TZ = "America/New_York";

const nov = (d, h = 12) => new Date(Date.UTC(2026, 10, d, h)).toISOString();
/** A local (America/New_York) wall-clock time. */
const local = (m, d, h, min = 0) =>
  new Date(2026, m - 1, d, h, min).toISOString();

async function withServer(opts, fn) {
  const h = await start(opts);
  try {
    return await fn(h);
  } finally {
    await h.close();
  }
}

function searchWorld() {
  return {
    accounts: [
      {
        name: "Box",
        emails: ["me@example.com"],
        fullName: "Me Example",
        mailboxes: {
          INBOX: [
            {
              subject: "Alpha report",
              from: "Ann Lee <ann@corp.example>",
              to: ["me@example.com"],
              body: "quarterly   numbers\n inside",
              date: nov(10),
              attachments: [{ name: "a.pdf", mimeType: "application/pdf" }],
            },
            {
              subject: "Beta plans",
              from: "Bob <bob@corp.example>",
              to: ["team@corp.example"],
              cc: ["me@example.com"],
              body: "see the plan",
              date: nov(9),
              read: true,
              flagIndex: 0,
              replied: true,
            },
            {
              subject: "Gamma",
              from: "Cy <cy@other.example>",
              to: ["me@example.com"],
              body: "an alpha mention in the body",
              date: nov(8),
              read: true,
              flagIndex: 5,
            },
            {
              subject: "Delta",
              from: "Ann Lee <ann@corp.example>",
              to: ["x@corp.example"],
              bcc: ["hidden@corp.example"],
              body: "d",
              date: nov(7),
            },
            {
              subject: "Early",
              from: "dee@night.example",
              to: ["me@example.com"],
              date: local(11, 6, 0, 30),
            },
            {
              subject: "Late night",
              from: "dee@night.example",
              to: ["me@example.com"],
              date: local(11, 5, 21),
            },
          ],
          "Sent Messages": [
            {
              subject: "Re: Alpha report",
              from: "Me Example <me@example.com>",
              to: ["ann@corp.example"],
              date: nov(11),
              read: true,
            },
          ],
          Drafts: [
            {
              subject: "Draft alpha idea",
              from: "me@example.com",
              date: nov(12),
              read: true,
            },
          ],
          "Deleted Messages": [
            { subject: "Old alpha", from: "ann@corp.example", date: nov(1) },
          ],
          Junk: [
            {
              subject: "Alpha deals!!!",
              from: "spam@spam.example",
              date: nov(2),
            },
          ],
          Archive: [
            {
              subject: "Archived alpha",
              from: "ann@corp.example",
              date: nov(3),
            },
          ],
          "Clients/Acme": [
            { subject: "Acme alpha", from: "pm@acme.example", date: nov(4) },
          ],
          Receipts: [
            { subject: "Box receipt", from: "shop@shop.example", date: nov(4) },
          ],
        },
      },
      {
        name: "Other",
        emails: ["me@other.example"],
        mailboxes: {
          INBOX: [
            {
              subject: "Alpha elsewhere",
              from: "ann@corp.example",
              to: ["me@other.example"],
              date: nov(13),
            },
          ],
          "Sent Messages": [
            {
              subject: "Other sent",
              from: "me@other.example",
              to: ["z@corp.example"],
              date: nov(5),
              read: true,
            },
          ],
          Receipts: [
            {
              subject: "Other receipt",
              from: "shop@shop.example",
              date: nov(4),
            },
          ],
        },
      },
    ],
    local: {
      Projects: [
        { subject: "Local alpha", from: "me@example.com", date: nov(6) },
      ],
      Trash: [
        {
          subject: "Local trashed alpha",
          from: "me@example.com",
          date: nov(6),
        },
      ],
    },
  };
}
const box = (fn, env = {}) => withServer({ world: searchWorld(), env }, fn);
const subjects = (r) => r.messages.map((m) => m.subject);
const BOX_INBOX = [
  "Alpha report",
  "Beta plans",
  "Gamma",
  "Delta",
  "Early",
  "Late night",
];

// ------------------------------------------------------------------ list_messages: mailboxes

test("list_messages: default lists every visible inbox, newest first", () =>
  box(async (h) => {
    const r = await h.ok("list_messages", {});
    assert.deepEqual(subjects(r), ["Alpha elsewhere", ...BOX_INBOX]);
    assert.equal(r.total, 7);
    assert.equal(r.has_more, false);
    assert.deepEqual(
      [...new Set(r.messages.map((m) => `${m.account}/${m.mailbox}`))],
      ["Other/INBOX", "Box/INBOX"],
    );
  }));

test("list_messages: summaries carry id, account, mailbox, date, sender, read and flag state", () =>
  box(async (h) => {
    const r = await h.ok("list_messages", { account: "Box", subject: "Beta" });
    const m = r.messages[0];
    assert.equal(typeof m.id, "number");
    assert.equal(m.account, "Box");
    assert.equal(m.mailbox, "INBOX");
    assert.equal(m.date, nov(9));
    assert.equal(m.from, "Bob <bob@corp.example>");
    assert.equal(m.read, true);
    assert.equal(m.flagged, true);
    assert.equal(m.flag_color, "red");
    assert.equal(m.preview, undefined);
  }));

const aliasCases = [
  ["inbox", "INBOX", "Alpha report"],
  ["INBOX", "INBOX", "Alpha report"],
  ["sent", "Sent Messages", "Re: Alpha report"],
  ["drafts", "Drafts", "Draft alpha idea"],
  ["trash", "Deleted Messages", "Old alpha"],
  ["junk", "Junk", "Alpha deals!!!"],
  ["spam", "Junk", "Alpha deals!!!"],
  ["archive", "Archive", "Archived alpha"],
  ["Clients/Acme", "Clients/Acme", "Acme alpha"],
  ["clients/acme", "Clients/Acme", "Acme alpha"],
  ["/Clients/Acme/", "Clients/Acme", "Acme alpha"],
];
test("list_messages: one mailbox by path or alias", (t) =>
  box(async (h) => {
    for (const [mailbox, path, first] of aliasCases)
      await t.test(`mailbox "${mailbox}" → ${path}`, async () => {
        const r = await h.ok("list_messages", { account: "Box", mailbox });
        assert.equal(r.messages[0].subject, first);
        assert.ok(
          r.messages.every((m) => m.account === "Box" && m.mailbox === path),
        );
      });
  }));

test("list_messages: alias without account covers every account's special mailbox", () =>
  box(async (h) => {
    const r = await h.ok("list_messages", { mailbox: "sent" });
    assert.deepEqual(
      r.messages.map((m) => [m.subject, m.account, m.mailbox]),
      [
        ["Re: Alpha report", "Box", "Sent Messages"],
        ["Other sent", "Other", "Sent Messages"],
      ],
    );
  }));

test("list_messages: a mailbox name unique across accounts works without account", () =>
  box(async (h) => {
    const r = await h.ok("list_messages", { mailbox: "Clients/Acme" });
    assert.deepEqual(subjects(r), ["Acme alpha"]);
    assert.equal(r.messages[0].account, "Box");
  }));

test("list_messages: an On My Mac mailbox without account", () =>
  box(async (h) => {
    const r = await h.ok("list_messages", { mailbox: "Projects" });
    assert.deepEqual(subjects(r), ["Local alpha"]);
    assert.equal(r.messages[0].account, null);
  }));

test("list_messages: a folder name in several accounts asks for the account", () =>
  box(async (h) => {
    const e = await h.fail("list_messages", { mailbox: "Receipts" });
    assert.match(
      e,
      /Mailbox "Receipts" exists in several accounts \(Box, Other\); pass account/,
    );
    const ok = await h.ok("list_messages", {
      account: "Other",
      mailbox: "Receipts",
    });
    assert.deepEqual(subjects(ok), ["Other receipt"]);
  }));

test("list_messages: unknown mailbox in an account lists the valid mailboxes", () =>
  box(async (h) => {
    const e = await h.fail("list_messages", {
      account: "Box",
      mailbox: "Nope",
    });
    assert.match(e, /Mailbox "Nope" is not available in account "Box"/);
    assert.match(
      e,
      /Mailboxes: INBOX, Sent Messages, Drafts, Deleted Messages, Junk, Archive, Clients, Clients\/Acme, Receipts/,
    );
  }));

test("list_messages: unknown mailbox without account points to list_mailboxes", () =>
  box(async (h) => {
    const e = await h.fail("list_messages", { mailbox: "Nope" });
    assert.match(e, /Mailbox "Nope" is not available/);
    assert.match(e, /list_mailboxes/);
  }));

// ------------------------------------------------------------------ list_messages: filters

const filterCases = [
  [
    "unread: true",
    { unread: true },
    ["Alpha report", "Delta", "Early", "Late night"],
  ],
  ["unread: false", { unread: false }, ["Beta plans", "Gamma"]],
  ["flagged: true", { flagged: true }, ["Beta plans", "Gamma"]],
  [
    "flagged: false",
    { flagged: false },
    ["Alpha report", "Delta", "Early", "Late night"],
  ],
  ["flag_color red", { flag_color: "red" }, ["Beta plans"]],
  ["flag_color purple", { flag_color: "purple" }, ["Gamma"]],
  ["flag_color green (none)", { flag_color: "green" }, []],
  [
    "from (name part, any case)",
    { from: "ANN LEE" },
    ["Alpha report", "Delta"],
  ],
  ["from (address part)", { from: "cy@other" }, ["Gamma"]],
  ["to matches To", { to: "x@corp.example" }, ["Delta"]],
  ["to matches Cc", { to: "team@corp" }, ["Beta plans"]],
  ["to matches Bcc", { to: "hidden@corp.example" }, ["Delta"]],
  [
    "to me (To or Cc)",
    { to: "me@example.com" },
    ["Alpha report", "Beta plans", "Gamma", "Early", "Late night"],
  ],
  ["subject", { subject: "alpha" }, ["Alpha report"]],
  ["body", { body: "ALPHA MENTION" }, ["Gamma"]],
  ["query (subject or sender)", { query: "alpha" }, ["Alpha report"]],
  ["query matches sender", { query: "bob@corp" }, ["Beta plans"]],
  [
    "query_in_body adds body matches",
    { query: "alpha", query_in_body: true },
    ["Alpha report", "Gamma"],
  ],
  ["has_attachments: true", { has_attachments: true }, ["Alpha report"]],
  [
    "has_attachments: false",
    { has_attachments: false },
    ["Beta plans", "Gamma", "Delta", "Early", "Late night"],
  ],
  ["replied: true", { replied: true }, ["Beta plans"]],
  [
    "replied: false",
    { replied: false },
    ["Alpha report", "Gamma", "Delta", "Early", "Late night"],
  ],
  [
    "since full date-time",
    { since: "2026-11-08T00:00:00Z" },
    ["Alpha report", "Beta plans", "Gamma"],
  ],
  [
    "before full date-time",
    { before: "2026-11-08T00:00:00Z" },
    ["Delta", "Early", "Late night"],
  ],
  [
    "bare since date = local midnight",
    { since: "2026-11-06" },
    ["Alpha report", "Beta plans", "Gamma", "Delta", "Early"],
  ],
  [
    "bare before date = local midnight",
    { before: "2026-11-06" },
    ["Late night"],
  ],
  [
    "since + before window",
    { since: "2026-11-07", before: "2026-11-09" },
    ["Gamma", "Delta"],
  ],
  [
    "combined filters AND",
    { unread: true, from: "ann" },
    ["Alpha report", "Delta"],
  ],
  [
    "combined with post filter",
    { from: "ann", has_attachments: false },
    ["Delta"],
  ],
];
test("list_messages: filters (Box inbox)", (t) =>
  box(async (h) => {
    for (const [name, f, want] of filterCases)
      await t.test(name, async () => {
        const r = await h.ok("list_messages", { account: "Box", ...f });
        assert.deepEqual(subjects(r), want);
      });
  }));

test("list_messages: an invalid date is rejected with the field name", () =>
  box(async (h) => {
    const e = await h.fail("list_messages", { since: "next tuesday-ish" });
    assert.match(e, /since is not a valid date/);
    const e2 = await h.fail("list_messages", { before: "2026-13-45" });
    assert.match(e2, /before is not a valid date/);
  }));

// ------------------------------------------------------------------ list_messages: paging

test("list_messages: limit/offset paging with total and has_more", () =>
  box(async (h) => {
    const p1 = await h.ok("list_messages", { account: "Box", limit: 4 });
    assert.deepEqual(subjects(p1), BOX_INBOX.slice(0, 4));
    assert.equal(p1.total, 6);
    assert.equal(p1.offset, 0);
    assert.equal(p1.has_more, true);
    const p2 = await h.ok("list_messages", {
      account: "Box",
      limit: 4,
      offset: 4,
    });
    assert.deepEqual(subjects(p2), BOX_INBOX.slice(4));
    assert.equal(p2.offset, 4);
    assert.equal(p2.has_more, false);
    const p3 = await h.ok("list_messages", { account: "Box", offset: 50 });
    assert.deepEqual(p3.messages, []);
    assert.equal(p3.has_more, false);
  }));

test("list_messages: paging with a post filter (to) has no total but pages correctly", () =>
  box(async (h) => {
    const p1 = await h.ok("list_messages", {
      account: "Box",
      to: "me@example.com",
      limit: 2,
    });
    assert.deepEqual(subjects(p1), ["Alpha report", "Beta plans"]);
    assert.equal(p1.total, undefined);
    assert.equal(p1.has_more, true);
    const p2 = await h.ok("list_messages", {
      account: "Box",
      to: "me@example.com",
      limit: 2,
      offset: 2,
    });
    assert.deepEqual(subjects(p2), ["Gamma", "Early"]);
    const p3 = await h.ok("list_messages", {
      account: "Box",
      to: "me@example.com",
      limit: 2,
      offset: 4,
    });
    assert.deepEqual(subjects(p3), ["Late night"]);
    assert.equal(p3.has_more, false);
  }));

test("list_messages: oldest_first reverses the order", () =>
  box(async (h) => {
    const r = await h.ok("list_messages", {
      account: "Box",
      oldest_first: true,
    });
    assert.deepEqual(subjects(r), [...BOX_INBOX].reverse());
  }));

test("list_messages: limit out of range is rejected", () =>
  box(async (h) => {
    assert.match(await h.fail("list_messages", { limit: 0 }), /limit/);
    assert.match(await h.fail("list_messages", { limit: 201 }), /limit/);
  }));

test("list_messages: preview_chars adds a whitespace-collapsed body preview of N chars", () =>
  box(async (h) => {
    const r = await h.ok("list_messages", {
      account: "Box",
      subject: "Alpha report",
      preview_chars: 16,
    });
    assert.equal(r.messages[0].preview, "quarterly number");
    const full = await h.ok("list_messages", {
      account: "Box",
      subject: "Alpha report",
      preview_chars: 200,
    });
    assert.equal(full.messages[0].preview, "quarterly numbers inside");
  }));

// ------------------------------------------------------------------ search_messages

test("search_messages: needs at least one criterion (oldest_first alone is not one)", () =>
  box(async (h) => {
    assert.match(
      await h.fail("search_messages", {}),
      /at least one search criterion/,
    );
    assert.match(
      await h.fail("search_messages", { oldest_first: true }),
      /at least one search criterion/,
    );
    assert.match(
      await h.fail("search_messages", { account: "Box" }),
      /at least one search criterion/,
    );
  }));

test("search_messages: searches every mailbox incl. Sent, Drafts, folders and On My Mac — but not Trash/Junk", () =>
  box(async (h) => {
    const r = await h.ok("search_messages", { query: "alpha" });
    assert.deepEqual(subjects(r), [
      "Alpha elsewhere",
      "Draft alpha idea",
      "Re: Alpha report",
      "Alpha report",
      "Local alpha",
      "Acme alpha",
      "Archived alpha",
    ]);
  }));

test("search_messages: include_trash / include_junk add those mailboxes (also local Trash)", () =>
  box(async (h) => {
    const t = await h.ok("search_messages", {
      query: "alpha",
      include_trash: true,
    });
    assert.ok(subjects(t).includes("Old alpha"));
    assert.ok(subjects(t).includes("Local trashed alpha"));
    assert.ok(!subjects(t).includes("Alpha deals!!!"));
    const j = await h.ok("search_messages", {
      query: "alpha",
      include_junk: true,
    });
    assert.ok(subjects(j).includes("Alpha deals!!!"));
    assert.ok(!subjects(j).includes("Old alpha"));
  }));

test("search_messages: searched_mailboxes counts what was searched", () =>
  box(async (h) => {
    // Box: INBOX, Sent, Drafts, Archive, Clients, Clients/Acme, Receipts (7) + Other: INBOX, Sent, Drafts, Archive, Receipts (5) + local Projects (1).
    const all = await h.ok("search_messages", { query: "zzz" });
    assert.equal(all.searched_mailboxes, 13);
    const withTrash = await h.ok("search_messages", {
      query: "zzz",
      include_trash: true,
      include_junk: true,
    });
    assert.equal(withTrash.searched_mailboxes, 13 + 2 + 2 + 1);
    const one = await h.ok("search_messages", { query: "zzz", account: "Box" });
    assert.equal(one.searched_mailboxes, 7);
    const mb = await h.ok("search_messages", {
      query: "alpha",
      account: "Box",
      mailbox: "Archive",
    });
    assert.equal(mb.searched_mailboxes, 1);
    assert.deepEqual(subjects(mb), ["Archived alpha"]);
  }));

test("search_messages: account filter excludes other accounts and On My Mac", () =>
  box(async (h) => {
    const r = await h.ok("search_messages", { query: "alpha", account: "Box" });
    assert.ok(r.messages.every((m) => m.account === "Box"));
    assert.ok(!subjects(r).includes("Local alpha"));
  }));

test("search_messages: an explicit Trash mailbox is searched without include_trash", () =>
  box(async (h) => {
    const r = await h.ok("search_messages", {
      query: "alpha",
      account: "Box",
      mailbox: "trash",
    });
    assert.deepEqual(subjects(r), ["Old alpha"]);
  }));

test("search_messages: filters combine with paging and oldest_first", () =>
  box(async (h) => {
    const r = await h.ok("search_messages", {
      from: "ann",
      oldest_first: true,
      limit: 2,
    });
    assert.deepEqual(subjects(r), ["Archived alpha", "Delta"]);
    assert.equal(r.total, 4);
    assert.equal(r.has_more, true);
    const r2 = await h.ok("search_messages", {
      from: "ann",
      oldest_first: true,
      limit: 2,
      offset: 2,
    });
    assert.deepEqual(subjects(r2), ["Alpha report", "Alpha elsewhere"]);
    assert.equal(r2.has_more, false);
  }));

test("search_messages: preview_chars works in search results", () =>
  box(async (h) => {
    const r = await h.ok("search_messages", {
      subject: "Gamma",
      preview_chars: 8,
    });
    assert.equal(r.messages[0].preview, "an alpha");
  }));

// ------------------------------------------------------------------ copies: Gmail labels vs real folders

function gmailWorld() {
  const ann = "Ann <ann@corp.example>";
  return {
    accounts: [
      {
        name: "G",
        style: "gmail",
        emails: ["g@gmail.example"],
        mailboxes: {
          INBOX: [
            {
              subject: "Labelled",
              from: ann,
              messageId: "lab-1@x.example",
              date: nov(5),
            },
          ],
          "[Gmail]/Important": [
            {
              subject: "Labelled",
              from: ann,
              messageId: "lab-1@x.example",
              date: nov(5),
            },
          ],
          "[Gmail]/Starred": [
            {
              subject: "Labelled",
              from: ann,
              messageId: "lab-1@x.example",
              date: nov(5),
            },
          ],
          "[Gmail]/Sent Mail": [
            {
              subject: "Sent one",
              from: "g@gmail.example",
              to: ["ann@corp.example"],
              messageId: "sent-1@x.example",
              date: nov(6),
              read: true,
            },
          ],
          "[Gmail]/Drafts": [
            {
              subject: "Draft one",
              from: "g@gmail.example",
              messageId: "draft-1@x.example",
              date: nov(7),
              read: true,
            },
          ],
          Receipts: [
            {
              subject: "Receipt",
              from: "shop@shop.example",
              messageId: "rcpt-1@x.example",
              date: nov(4),
            },
          ],
          "[Gmail]/All Mail": [
            {
              subject: "Only archived",
              from: ann,
              messageId: "arch-1@x.example",
              date: nov(3),
            },
          ],
        },
      },
      {
        name: "Plain",
        emails: ["p@example.com"],
        mailboxes: {
          INBOX: [
            {
              subject: "Twice",
              from: ann,
              messageId: "dup-1@x.example",
              date: nov(2),
            },
          ],
          Archive: [
            {
              subject: "Twice",
              from: ann,
              messageId: "dup-1@x.example",
              date: nov(2),
            },
          ],
        },
      },
    ],
  };
}
const WANT_GMAIL = [
  ["Draft one", "[Gmail]/Drafts"],
  ["Sent one", "[Gmail]/Sent Mail"],
  ["Labelled", "INBOX"],
  ["Receipt", "Receipts"],
  ["Only archived", "[Gmail]/All Mail"],
];
const orders = {
  "Mail's order": () => {},
  // Real Gmail lists folders alphabetically ("[Gmail]/All Mail" before Sent/Drafts);
  // also put [Gmail]/ before INBOX so the better copy is found after the All Mail one.
  "All Mail listed first": (w) => {
    const g = w.account("G");
    g.top.reverse();
    for (const t of g.top)
      t.children.sort((a, b) => a.name.localeCompare(b.name));
  },
};
test("search_messages: a Gmail email in INBOX + All Mail + Important + Starred counts once, best folder kept", async (t) => {
  for (const [name, reorder] of Object.entries(orders))
    await t.test(name, () =>
      withServer({ world: gmailWorld() }, async (h) => {
        reorder(h.world);
        const r = await h.ok("search_messages", {
          account: "G",
          since: "2026-01-01",
        });
        assert.deepEqual(
          r.messages.map((m) => [m.subject, m.mailbox]),
          WANT_GMAIL,
        );
        assert.equal(r.total, 5);
      }),
    );
});

test("search_messages: Gmail searched_mailboxes skips Bin and Spam", () =>
  withServer({ world: gmailWorld() }, async (h) => {
    const r = await h.ok("search_messages", { account: "G", query: "zzz" });
    // INBOX, Receipts, [Gmail], All Mail, Drafts, Important, Sent Mail, Starred
    assert.equal(r.searched_mailboxes, 8);
  }));

test("search_messages: a non-Gmail account keeps real copies in two folders as two results", () =>
  withServer({ world: gmailWorld() }, async (h) => {
    const r = await h.ok("search_messages", { subject: "Twice" });
    assert.deepEqual(
      r.messages.map((m) => [m.account, m.mailbox]),
      [
        ["Plain", "INBOX"],
        ["Plain", "Archive"],
      ],
    );
    assert.notEqual(r.messages[0].id, r.messages[1].id);
  }));

test("search_messages: the same Message-ID in two different Gmail accounts is two emails", () =>
  withServer(
    {
      world: {
        accounts: ["G1", "G2"].map((name) => ({
          name,
          style: "gmail",
          emails: [`${name.toLowerCase()}@gmail.example`],
          mailboxes: {
            INBOX: [
              {
                subject: "To both",
                from: "ann@corp.example",
                messageId: "both@x.example",
              },
            ],
          },
        })),
      },
    },
    async (h) => {
      const r = await h.ok("search_messages", { subject: "To both" });
      assert.deepEqual(r.messages.map((m) => [m.account, m.mailbox]).sort(), [
        ["G1", "INBOX"],
        ["G2", "INBOX"],
      ]);
    },
  ));

test("list_messages: listing Gmail's All Mail directly shows every email in it", () =>
  withServer({ world: gmailWorld() }, async (h) => {
    const r = await h.ok("list_messages", { account: "G", mailbox: "archive" });
    assert.deepEqual(subjects(r).sort(), [
      "Draft one",
      "Labelled",
      "Only archived",
      "Receipt",
      "Sent one",
    ]);
    assert.ok(r.messages.every((m) => m.mailbox === "[Gmail]/All Mail"));
  }));

test("list_messages: the 'archive' alias without account covers every account's archive (as the mailbox parameter documents)", () =>
  box(async (h) => {
    // mailboxArg: "Aliases: inbox, sent, drafts, trash, junk, archive, outbox (without account: all accounts)."
    const r = await h.ok("list_messages", { mailbox: "archive" });
    assert.deepEqual(r.messages.map((m) => [m.subject, m.account, m.mailbox]), [["Archived alpha", "Box", "Archive"]]);
  }));
