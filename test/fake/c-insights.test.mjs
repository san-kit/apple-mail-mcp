// Area C — insight tools: get_top_senders, get_statistics, get_needs_response,
// get_awaiting_reply, run against controlled worlds.
import assert from "node:assert/strict";
import { test } from "node:test";
import { start } from "../helpers/harness.mjs";

// Weekday/hour buckets use local time: pin the zone so the expected shape is fixed.
process.env.TZ = "UTC";

const DAY = 86_400_000;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
/** daysAgo days back from today, at hour:min local time (always in the past for daysAgo ≥ 1). */
const at = (daysAgo, hour, min = 0) => {
  const n = new Date();
  return new Date(
    n.getFullYear(),
    n.getMonth(),
    n.getDate() - daysAgo,
    hour,
    min,
  ).toISOString();
};
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

async function withServer(world, fn, env = {}) {
  const h = await start({ world, env });
  try {
    return await fn(h);
  } finally {
    await h.close();
  }
}

// ------------------------------------------------------------------ volume world

function volumeWorld() {
  const me = "Me Example <me@example.com>";
  return {
    accounts: [
      {
        name: "Me",
        emails: ["me@example.com"],
        fullName: "Me Example",
        mailboxes: {
          INBOX: [
            {
              subject: "a1",
              from: "Ann <ann@corp.example>",
              to: ["me@example.com"],
              date: at(2, 9),
            },
            {
              subject: "a2",
              from: "Ann <ann@corp.example>",
              to: ["me@example.com"],
              date: at(2, 9, 30),
            },
            {
              subject: "a3",
              from: "Ann <ann@corp.example>",
              to: ["me@example.com"],
              date: at(2, 14),
              read: true,
              flagIndex: 0,
            },
            {
              subject: "b1",
              from: "Bob <bob@corp.example>",
              to: ["me@example.com"],
              date: at(3, 11),
              read: true,
            },
            {
              subject: "b2",
              from: "bob@corp.example",
              to: ["me@example.com"],
              date: at(4, 16),
              read: true,
            },
            {
              subject: "c1",
              from: "Cy <cy@other.example>",
              to: ["me@example.com"],
              date: at(5, 20),
            },
            {
              subject: "old",
              from: "Old <old@corp.example>",
              to: ["me@example.com"],
              date: ago(40),
            },
          ],
          Clients: [
            {
              subject: "d1",
              from: "Dee <dee@clients.example>",
              to: ["me@example.com"],
              date: ago(2),
            },
          ],
          "Sent Messages": [
            {
              subject: "s1",
              from: me,
              to: ["ann@corp.example"],
              date: ago(1.5),
              read: true,
            },
            {
              subject: "s2",
              from: me,
              to: ["bob@corp.example"],
              date: ago(3),
              read: true,
            },
            {
              subject: "s-old",
              from: me,
              to: ["bob@corp.example"],
              date: ago(45),
              read: true,
            },
          ],
          Drafts: [{ subject: "draft", from: me, date: ago(1), read: true }],
          "Deleted Messages": [
            { subject: "trashed", from: "eve@corp.example", date: ago(1) },
          ],
        },
      },
    ],
  };
}
const vol = (fn, env) => withServer(volumeWorld(), fn, env);

// ------------------------------------------------------------------ get_top_senders

test("get_top_senders: counts per address with unread, newest date and display name", () =>
  vol(async (h) => {
    const r = await h.ok("get_top_senders", {});
    assert.equal(r.days, 30);
    assert.equal(r.messages, 6);
    assert.equal(r.senders, 3);
    assert.deepEqual(
      r.top.map((x) => [x.address, x.name, x.count, x.unread]),
      [
        ["ann@corp.example", "Ann", 3, 2],
        ["bob@corp.example", "Bob", 2, 0],
        ["cy@other.example", "Cy", 1, 1],
      ],
    );
    assert.equal(r.top[0].last, at(2, 14));
  }));

test("get_top_senders: group_by domain", () =>
  vol(async (h) => {
    const r = await h.ok("get_top_senders", { group_by: "domain" });
    assert.deepEqual(
      r.top.map((x) => [x.domain, x.count, x.unread]),
      [
        ["corp.example", 5, 2],
        ["other.example", 1, 1],
      ],
    );
    assert.equal(r.top[0].name, undefined);
    assert.equal(r.top[0].address, undefined);
  }));

test("get_top_senders: days widens the window", () =>
  vol(async (h) => {
    const r = await h.ok("get_top_senders", { days: 60 });
    assert.equal(r.messages, 7);
    assert.ok(r.top.some((x) => x.address === "old@corp.example"));
    // Ann's three mails are 34–63 h old, Cy's 100–124 h, whatever the time of day.
    const short = await h.ok("get_top_senders", { days: 3 });
    assert.equal(short.top[0].address, "ann@corp.example");
    assert.equal(short.top[0].count, 3);
    assert.ok(!short.top.some((x) => x.address === "cy@other.example"));
    assert.ok(!short.top.some((x) => x.address === "old@corp.example"));
  }));

test("get_top_senders: limit keeps the biggest senders", () =>
  vol(async (h) => {
    const r = await h.ok("get_top_senders", { limit: 1 });
    assert.deepEqual(
      r.top.map((x) => x.address),
      ["ann@corp.example"],
    );
    assert.equal(r.senders, 3, "senders counts all, not just the shown ones");
  }));

test("get_top_senders: scope all adds folders but skips Sent, Drafts and Trash", () =>
  vol(async (h) => {
    const r = await h.ok("get_top_senders", { scope: "all" });
    const addrs = r.top.map((x) => x.address);
    assert.ok(addrs.includes("dee@clients.example"));
    assert.ok(!addrs.includes("me@example.com"), "Sent/Drafts not counted");
    assert.ok(!addrs.includes("eve@corp.example"), "Trash not counted");
    assert.equal(r.messages, 7);
  }));

test("get_top_senders: one mailbox", () =>
  vol(async (h) => {
    const r = await h.ok("get_top_senders", {
      account: "Me",
      mailbox: "Clients",
    });
    assert.deepEqual(
      r.top.map((x) => [x.address, x.count]),
      [["dee@clients.example", 1]],
    );
  }));

// ------------------------------------------------------------------ get_statistics

test("get_statistics: received, sent, unread, flagged and read ratio", () =>
  vol(async (h) => {
    const r = await h.ok("get_statistics", {});
    assert.equal(r.received, 6);
    assert.equal(r.sent, 2, "only sent mail inside the window");
    assert.equal(r.unread, 3);
    assert.equal(r.flagged, 1);
    assert.equal(r.read_ratio, 0.5);
    assert.equal(r.per_day_average, 0.2);
  }));

test("get_statistics: weekday / hour shape and busiest slots", () =>
  vol(async (h) => {
    const r = await h.ok("get_statistics", {});
    assert.deepEqual(Object.keys(r.by_weekday), WEEKDAYS);
    assert.equal(
      Object.values(r.by_weekday).reduce((a, b) => a + b, 0),
      6,
    );
    assert.equal(r.by_hour.length, 24);
    assert.equal(
      r.by_hour.reduce((a, b) => a + b, 0),
      6,
    );
    assert.equal(r.by_hour[9], 2);
    assert.equal(r.by_hour[20], 1);
    assert.equal(r.busiest_hour, 9);
    const day2 = new Date(at(2, 9));
    assert.equal(r.busiest_weekday, WEEKDAYS[day2.getDay()]);
    assert.equal(r.by_weekday[WEEKDAYS[day2.getDay()]], 3);
    const key = day2.toISOString().slice(0, 10);
    assert.equal(r.per_day[key], 3);
  }));

test("get_statistics: top senders/domains and per mailbox", () =>
  vol(async (h) => {
    const r = await h.ok("get_statistics", {});
    assert.deepEqual(r.top_senders[0], { key: "ann@corp.example", count: 3 });
    assert.deepEqual(r.top_domains, [
      { key: "corp.example", count: 5 },
      { key: "other.example", count: 1 },
    ]);
    assert.deepEqual(r.per_mailbox, [
      { account: "Me", mailbox: "INBOX", count: 6 },
    ]);
  }));

test("get_statistics: scope all reports per mailbox without Sent/Drafts/Trash", () =>
  vol(async (h) => {
    const r = await h.ok("get_statistics", { scope: "all" });
    assert.equal(r.received, 7);
    assert.deepEqual(r.per_mailbox, [
      { account: "Me", mailbox: "INBOX", count: 6 },
      { account: "Me", mailbox: "Clients", count: 1 },
    ]);
  }));

test("get_statistics: an empty window gives zero counts and null ratios", () =>
  vol(async (h) => {
    const r = await h.ok("get_statistics", { days: 1 });
    assert.equal(r.received, 0);
    assert.equal(r.read_ratio, null);
    assert.equal(r.busiest_weekday, null);
    assert.equal(r.busiest_hour, null);
    assert.deepEqual(r.per_mailbox, []);
  }));

test("get_statistics: scope all counts a Gmail email once although it is in several label folders", () =>
  withServer(
    {
      accounts: [
        {
          name: "G",
          style: "gmail",
          emails: ["g@gmail.example"],
          mailboxes: {
            INBOX: [
              {
                subject: "one",
                from: "ann@corp.example",
                messageId: "g1@x.example",
                date: ago(1),
              },
              {
                subject: "two",
                from: "bob@corp.example",
                messageId: "g2@x.example",
                date: ago(2),
                read: true,
              },
            ],
            "[Gmail]/Important": [
              {
                subject: "one",
                from: "ann@corp.example",
                messageId: "g1@x.example",
                date: ago(1),
              },
            ],
            Receipts: [
              {
                subject: "receipt",
                from: "shop@shop.example",
                messageId: "g3@x.example",
                date: ago(3),
              },
            ],
            "[Gmail]/Sent Mail": [
              {
                subject: "sent",
                from: "g@gmail.example",
                to: ["ann@corp.example"],
                messageId: "g4@x.example",
                date: ago(1),
                read: true,
              },
            ],
          },
        },
      ],
    },
    async (h) => {
      const r = await h.ok("get_statistics", { scope: "all" });
      const box = Object.fromEntries(
        r.per_mailbox.map((b) => [b.mailbox, b.count]),
      );
      assert.equal(box.INBOX, 2, "INBOX copies win");
      assert.equal(box.Receipts, 1, "a label folder beats All Mail");
      assert.equal(box["[Gmail]/Important"], undefined);
      assert.equal(r.sent, 1);
      const top = await h.ok("get_top_senders", { scope: "all" });
      assert.equal(
        top.top.find((x) => x.address === "ann@corp.example").count,
        1,
      );
    },
  ));

test("get_statistics / get_top_senders scope all: Gmail's All Mail copies of your sent mail are not 'received'", () =>
  withServer(
    {
      accounts: [
        {
          name: "G",
          style: "gmail",
          emails: ["g@gmail.example"],
          mailboxes: {
            INBOX: [
              {
                subject: "one",
                from: "ann@corp.example",
                to: ["g@gmail.example"],
                messageId: "h1@x.example",
                date: ago(1),
              },
            ],
            // Gmail keeps a copy of every sent message (and draft) in All Mail.
            "[Gmail]/Sent Mail": [
              {
                subject: "sent",
                from: "Pat <g@gmail.example>",
                to: ["ann@corp.example"],
                messageId: "h2@x.example",
                date: ago(1),
                read: true,
              },
            ],
            "[Gmail]/Drafts": [
              {
                subject: "draft",
                from: "Pat <g@gmail.example>",
                messageId: "h3@x.example",
                date: ago(1),
                read: true,
              },
            ],
          },
        },
      ],
    },
    async (h) => {
      const r = await h.ok("get_statistics", { scope: "all" });
      assert.equal(r.received, 1, "only ann's mail was received");
      assert.equal(r.sent, 1);
      assert.deepEqual(
        r.per_mailbox.map((b) => b.mailbox),
        ["INBOX"],
      );
      const top = await h.ok("get_top_senders", { scope: "all" });
      assert.deepEqual(
        top.top.map((x) => x.address),
        ["ann@corp.example"],
      );
    },
  ));

// ------------------------------------------------------------------ get_needs_response

function needsWorld() {
  const me = "me@example.com";
  return {
    accounts: [
      {
        name: "Me",
        emails: [me],
        fullName: "Me Example",
        mailboxes: {
          INBOX: [
            {
              subject: "Can you review the deck?",
              from: "Ann <ann@corp.example>",
              to: [me],
              body: "Please send feedback by Friday.",
              date: ago(0.5),
            },
            {
              subject: "Weekly digest",
              from: "Jane <jane@shop.example>",
              to: [me],
              body: "Can you believe these deals?",
              date: ago(1),
              headers: [["List-Unsubscribe", "<mailto:u@shop.example>"]],
            },
            {
              subject: "Your order?",
              from: "Shop <no-reply@shop.example>",
              to: [me],
              body: "Can you rate us?",
              date: ago(1),
            },
            {
              subject: "Quick question?",
              from: "Jane <jane@email.brand.example>",
              to: [me],
              body: "Could you answer?",
              date: ago(1),
            },
            {
              subject: "Note to self?",
              from: `Me Example <${me}>`,
              to: [me],
              body: "Can you remember?",
              date: ago(1),
            },
            {
              subject: "FYI question?",
              from: "Bob <bob@corp.example>",
              to: ["team@corp.example"],
              cc: [me],
              body: "Could you check this?",
              date: ago(1.2),
            },
            {
              subject: "Answered?",
              from: "Cy <cy@corp.example>",
              to: [me],
              body: "Can you?",
              date: ago(1),
              replied: true,
            },
            {
              subject: "Security alert?",
              from: "Bank <no-reply@bank.example>",
              to: [me],
              body: "New sign-in detected.",
              date: ago(3),
              flagIndex: 0,
            },
            {
              subject: "Numbers",
              from: "Dee <dee@corp.example>",
              to: ["team@corp.example"],
              cc: [me],
              body: "Could you send the numbers?",
              date: ago(2.5),
            },
            {
              subject: "Old question?",
              from: "Old <old@corp.example>",
              to: [me],
              body: "Can you?",
              date: ago(10),
            },
            {
              subject: "Thanks",
              from: "Fay <fay@corp.example>",
              to: ["x@corp.example"],
              cc: [me],
              body: "Thanks for yesterday.",
              date: ago(1),
              read: true,
            },
            {
              subject: "Win now?",
              from: "Lucky <lucky@prize.example>",
              to: [me],
              body: "Can you claim?",
              date: ago(1),
              junk: true,
            },
          ],
        },
      },
    ],
  };
}
const needs = (fn, env) => withServer(needsWorld(), fn, env);

test("get_needs_response: direct personal questions rank first, with reasons", () =>
  needs(async (h) => {
    const r = await h.ok("get_needs_response", {});
    assert.deepEqual(
      r.needs_response.map((m) => [m.subject, m.score]),
      [
        ["Can you review the deck?", 9],
        ["Security alert?", 8],
        ["FYI question?", 4],
        ["Numbers", 4],
      ],
    );
    assert.deepEqual(r.needs_response[0].reasons, [
      "sent to you directly",
      "you are the only recipient",
      "contains a question",
      'request wording ("Can you")',
      "unread",
    ]);
    assert.equal(r.needs_response[0].account, "Me");
    assert.equal(r.needs_response[0].mailbox, "INBOX");
    assert.equal(r.needs_response[0].days_old, 0);
    assert.match(r.note, /Heuristic/);
  }));

test("get_needs_response: newsletters, no-reply, bulk domains and your own mail are left out before scoring", () =>
  needs(async (h) => {
    const r = await h.ok("get_needs_response", {});
    const listed = r.needs_response.map((m) => m.subject);
    for (const s of [
      "Weekly digest",
      "Your order?",
      "Quick question?",
      "Note to self?",
    ])
      assert.ok(!listed.includes(s), s);
    assert.equal(r.left_out_as_automated_or_yours, 4);
  }));

test("get_needs_response: replied, junk and out-of-window mail is not even checked", () =>
  needs(async (h) => {
    const r = await h.ok("get_needs_response", {});
    // 12 inbox messages − Answered? (replied) − Win now? (junk) − Old question? (10 days).
    assert.equal(r.checked, 9);
    const listed = r.needs_response.map((m) => m.subject);
    assert.ok(!listed.includes("Answered?"));
    assert.ok(!listed.includes("Win now?"));
    assert.ok(!listed.includes("Old question?"));
    const wide = await h.ok("get_needs_response", { days: 30 });
    assert.equal(wide.checked, 10);
    assert.ok(wide.needs_response.some((m) => m.subject === "Old question?"));
  }));

test("get_needs_response: being only in Cc lowers the score", () =>
  needs(async (h) => {
    const r = await h.ok("get_needs_response", {});
    const fyi = r.needs_response.find((m) => m.subject === "FYI question?");
    assert.ok(fyi.reasons.includes("you are only in Cc"));
    assert.ok(!fyi.reasons.includes("sent to you directly"));
    assert.ok(fyi.score < r.needs_response[0].score);
    assert.ok(
      !r.needs_response.some((m) => m.subject === "Thanks"),
      "Cc-only thank-you stays below the threshold",
    );
  }));

test("get_needs_response: flagged automated mail is included and says why", () =>
  needs(async (h) => {
    const r = await h.ok("get_needs_response", {});
    const sec = r.needs_response.find((m) => m.subject === "Security alert?");
    assert.ok(sec, "flagged no-reply mail listed");
    assert.match(
      sec.reasons[0],
      /looks automated \(sender address is automated\), but you flagged it/,
    );
    assert.ok(sec.reasons.includes("flagged"));
  }));

test("get_needs_response: analyze_body false skips bodies (questions only in the body then don't count)", () =>
  needs(async (h) => {
    const on = await h.ok("get_needs_response", {});
    assert.equal(on.bodies_read, 5);
    const off = await h.ok("get_needs_response", { analyze_body: false });
    assert.equal(off.bodies_read, 0);
    assert.deepEqual(
      off.needs_response.map((m) => m.subject),
      ["Can you review the deck?", "Security alert?"],
    );
  }));

test("get_needs_response: limit and account", () =>
  needs(async (h) => {
    const r = await h.ok("get_needs_response", { limit: 2 });
    assert.deepEqual(
      r.needs_response.map((m) => m.subject),
      ["Can you review the deck?", "Security alert?"],
    );
    assert.match(
      await h.fail("get_needs_response", { account: "Nope" }),
      /Account "Nope" is not available/,
    );
  }));

// ------------------------------------------------------------------ get_awaiting_reply

function awaitingWorld() {
  const me = "Me Example <me@example.com>";
  const sent = (subject, to, d) => ({
    subject,
    from: me,
    to: [to],
    body: "x",
    date: ago(d),
    read: true,
  });
  return {
    accounts: [
      {
        name: "Me",
        emails: ["me@example.com"],
        fullName: "Me Example",
        mailboxes: {
          INBOX: [
            {
              subject: "Re: Contract",
              from: "Legal <legal@corp.example>",
              to: ["me@example.com"],
              date: ago(4),
            },
            {
              subject: "Re: Invite",
              from: "Zed <zed@corp.example>",
              to: ["me@example.com"],
              date: ago(2),
            },
            {
              subject: "Re: Earlier",
              from: "eve@corp.example",
              to: ["me@example.com"],
              date: ago(5),
            },
          ],
          Archive: [
            {
              subject: "RE: Archived reply",
              from: "cy@corp.example",
              to: ["me@example.com"],
              date: ago(6),
            },
          ],
          Clients: [
            {
              subject: "Re: Foldered",
              from: "dee@corp.example",
              to: ["me@example.com"],
              date: ago(8),
            },
          ],
          "Sent Messages": [
            sent("Proposal", "client@clients.example", 5),
            sent("Contract", "legal@corp.example", 6),
            sent("Pricing", "buyer@corp.example", 8),
            sent("Re: Pricing", "buyer@corp.example", 1),
            sent("Fresh", "fresh@corp.example", 1),
            sent("Invite", "ann@corp.example", 3),
            sent("Archived reply", "cy@corp.example", 7),
            sent("Foldered", "dee@corp.example", 9),
            sent("Ancient", "old@corp.example", 20),
            sent("Note to self", "me@example.com", 4),
            sent("Earlier", "eve@corp.example", 4),
          ],
        },
      },
    ],
  };
}
const awaiting = (fn, env) => withServer(awaitingWorld(), fn, env);

test("get_awaiting_reply: unanswered sent mail is listed, longest wait first", () =>
  awaiting(async (h) => {
    const r = await h.ok("get_awaiting_reply", {});
    assert.deepEqual(
      r.awaiting_reply.map((m) => [m.subject, m.days_waiting]),
      [
        ["Foldered", 9],
        ["Proposal", 5],
        ["Earlier", 4],
        ["Invite", 3],
      ],
    );
    const p = r.awaiting_reply.find((m) => m.subject === "Proposal");
    assert.deepEqual(p.to, ["client@clients.example"]);
    assert.equal(p.account, "Me");
    assert.equal(p.mailbox, "Sent Messages");
    assert.equal(r.days, 14);
  }));

const awaitingCases = [
  ["a later reply from the recipient in the inbox removes it", "Contract"],
  ["a reply in the archive removes it", "Archived reply"],
  ["a later follow-up from you removes it", "Pricing"],
  ["mail sent less than min_days_waiting ago is not listed", "Fresh"],
  ["mail older than the window is not listed", "Ancient"],
  ["mail only to yourself is not listed", "Note to self"],
];
test("get_awaiting_reply: what removes a conversation", async (t) => {
  await awaiting(async (h) => {
    const r = await h.ok("get_awaiting_reply", {});
    const listed = r.awaiting_reply.map((m) => m.subject);
    for (const [name, subject] of awaitingCases)
      await t.test(name, () =>
        assert.ok(!listed.includes(subject), `${subject} listed: ${listed}`),
      );
  });
});

test("get_awaiting_reply: a reply from someone who wasn't a recipient, or an older reply, doesn't count", () =>
  awaiting(async (h) => {
    const listed = (await h.ok("get_awaiting_reply", {})).awaiting_reply.map(
      (m) => m.subject,
    );
    assert.ok(listed.includes("Invite"), "reply came from zed@, not ann@");
    assert.ok(
      listed.includes("Earlier"),
      "eve@'s message predates the sent mail",
    );
  }));

test("get_awaiting_reply: conversations_checked counts conversations with outside recipients in the window", () =>
  awaiting(async (h) => {
    const r = await h.ok("get_awaiting_reply", {});
    // Proposal, Contract, Pricing, Invite, Archived reply, Foldered, Earlier.
    assert.equal(r.conversations_checked, 7);
  }));

test("get_awaiting_reply: min_days_waiting and days change the window", () =>
  awaiting(async (h) => {
    const strict = await h.ok("get_awaiting_reply", { min_days_waiting: 5.5 });
    assert.deepEqual(
      strict.awaiting_reply.map((m) => m.subject),
      ["Foldered"],
    );
    const zero = await h.ok("get_awaiting_reply", { min_days_waiting: 0 });
    assert.ok(zero.awaiting_reply.some((m) => m.subject === "Fresh"));
    const wide = await h.ok("get_awaiting_reply", { days: 30 });
    assert.equal(wide.awaiting_reply[0].subject, "Ancient");
    assert.equal(wide.awaiting_reply[0].days_waiting, 20);
  }));

test("get_awaiting_reply: search_all_mailboxes finds replies filed in other folders", () =>
  awaiting(async (h) => {
    const r = await h.ok("get_awaiting_reply", { search_all_mailboxes: true });
    assert.deepEqual(
      r.awaiting_reply.map((m) => m.subject),
      ["Proposal", "Earlier", "Invite"],
    );
  }));

test("get_awaiting_reply: limit", () =>
  awaiting(async (h) => {
    const r = await h.ok("get_awaiting_reply", { limit: 2 });
    assert.equal(r.awaiting_reply.length, 2);
  }));

/** A one-sent-mail world for conversation-matching edge cases. */
const hiWorld = (inbox = [], extraSent = []) => ({
  accounts: [
    {
      name: "Me",
      emails: ["me@example.com"],
      mailboxes: {
        INBOX: inbox,
        "Sent Messages": [
          {
            subject: "Hi",
            from: "me@example.com",
            to: ["bob@corp.example"],
            date: ago(5),
            read: true,
          },
          ...extraSent,
        ],
      },
    },
  ],
});

test("get_awaiting_reply: a later mail from the recipient about something else is not a reply", () =>
  withServer(
    hiWorld([
      {
        subject: "This week",
        from: "bob@corp.example",
        to: ["me@example.com"],
        date: ago(3),
      },
    ]),
    async (h) => {
      const r = await h.ok("get_awaiting_reply", {});
      // "This week" only contains the letters "hi"; it is not in the "Hi" conversation.
      assert.deepEqual(
        r.awaiting_reply.map((m) => m.subject),
        ["Hi"],
      );
    },
  ));

test("get_awaiting_reply: a later sent mail to someone else on another subject is not a follow-up", () =>
  withServer(
    hiWorld(
      [],
      [
        {
          subject: "Thinking of you",
          from: "me@example.com",
          to: ["carol@corp.example"],
          date: ago(1),
          read: true,
        },
      ],
    ),
    async (h) => {
      const r = await h.ok("get_awaiting_reply", {});
      assert.deepEqual(
        r.awaiting_reply.map((m) => m.subject),
        ["Hi"],
      );
    },
  ));

test("get_awaiting_reply: a real 'Re: Hi' from the recipient does remove it", () =>
  withServer(
    hiWorld([
      {
        subject: "Re: Hi",
        from: "Bob <bob@corp.example>",
        to: ["me@example.com"],
        date: ago(3),
      },
    ]),
    async (h) => {
      const r = await h.ok("get_awaiting_reply", {});
      assert.deepEqual(r.awaiting_reply, []);
      assert.equal(r.conversations_checked, 1);
    },
  ));

test("get_awaiting_reply: under an address limit, mail sent from another address is invisible", () =>
  withServer(
    {
      accounts: [
        {
          name: "Me",
          emails: ["me@example.com", "me@example.net"],
          mailboxes: {
            "Sent Messages": [
              {
                subject: "From com",
                from: "me@example.com",
                to: ["a@corp.example"],
                date: ago(4),
                read: true,
              },
              {
                subject: "From net",
                from: "me@example.net",
                to: ["b@corp.example"],
                date: ago(4),
                read: true,
              },
            ],
          },
        },
      ],
    },
    async (h) => {
      const r = await h.ok("get_awaiting_reply", {});
      assert.deepEqual(
        r.awaiting_reply.map((m) => m.subject),
        ["From com"],
      );
    },
    { APPLE_MAIL_ADDRESSES: "me@example.com" },
  ));
