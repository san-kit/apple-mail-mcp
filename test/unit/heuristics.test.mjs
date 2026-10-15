// Unit tests for dist/heuristics.js: automated-mail detection and "needs a reply" scoring.
// Run: node --test test/unit/heuristics.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addrOf,
  automatedReason,
  NEEDS_RESPONSE_THRESHOLD,
  REQUEST_WORDS,
  scoreNeedsResponse,
  unrelay,
} from "../../dist/heuristics.js";

const SENDER = "sender address is automated";
const BULK = "sent from a bulk-mail domain";

// ---------------------------------------------------------------- addrOf

for (const [input, expected] of [
  ["Jane Doe <Jane.Doe@Example.com>", "jane.doe@example.com"],
  ['"Doe, Jane" <jane@x.example>', "jane@x.example"],
  ["pat@example.com", "pat@example.com"],
  ["  PAT@EXAMPLE.COM  ", "pat@example.com"],
  ["<only@example.org>", "only@example.org"],
  ["", ""],
])
  test(`addrOf(${JSON.stringify(input)}) → ${JSON.stringify(expected)}`, () => {
    assert.equal(addrOf(input), expected);
  });

// ---------------------------------------------------------------- unrelay (iCloud Hide My Email)

for (const [input, expected] of [
  ["support_at_shop_com_ab12cd34ef_56gh78@icloud.com", "support@shop.com"],
  [
    "info_at_mail_shop_example_ab12cd34ef_56gh78@icloud.com",
    "info@mail.shop.example",
  ],
  [
    "alex_at_friends_example_ab12cd34ef_56gh78@icloud.com",
    "alex@friends.example",
  ],
  [
    "news_at_my-shop_example_ab12cd34ef_56gh78@icloud.com",
    "news@my-shop.example",
  ],
  [
    "first.last_at_example_org_0123456789_abcd@icloud.com",
    "first.last@example.org",
  ],
  ["SUPPORT_AT_SHOP_COM_AB12CD34EF_56GH78@ICLOUD.COM", "support@shop.com"],
  [
    "support_at_shop_com_ab12cd34ef_56gh78@privaterelay.appleid.com",
    "support@shop.com",
  ],
])
  test(`unrelay(${input}) → ${expected}`, () => {
    assert.equal(unrelay(input), expected);
  });

for (const input of [
  "pat@example.com",
  "Pat@Example.com",
  "support_at_shop_com_ab12cd34ef_56gh78@example.com",
  "support_at_shop_com_ab12_56gh78@icloud.com",
  "support_at_shop_com_ab12cd34ef_56g@icloud.com",
  "plain_name@icloud.com",
  "a_at_b@icloud.com",
])
  test(`unrelay leaves ${input} unchanged`, () => {
    assert.equal(unrelay(input), input);
  });

// ---------------------------------------------------------------- automatedReason: sender local parts

for (const local of [
  "noreply",
  "no-reply",
  "NoReply",
  "do-not-reply",
  "donotreply",
  "doNotReply",
  "noreply-billing",
  "noreply+abc",
  "notification",
  "notifications",
  "notify",
  "mailer-daemon",
  "MAILER-DAEMON",
  "postmaster",
  "bounce",
  "bounces",
  "bounces+12345-abc",
  "newsletter",
  "newsletters",
  "news",
  "marketing",
  "update",
  "updates",
  "alert",
  "alerts",
  "alerts-eu",
  "digest",
  "hello",
  "team",
  "info",
  "info.eu",
  "support",
  "billing",
  "receipt",
  "receipts",
  "invoice",
  "invoices",
  "order",
  "orders",
  "shipping",
  "account",
  "accounts",
  "security",
  "offers",
  "deals",
  "promo",
  "promotions",
])
  test(`automatedReason: ${local}@shop.example is an automated sender`, () => {
    assert.equal(automatedReason(`Shop <${local}@shop.example>`), SENDER);
  });

// ---------------------------------------------------------------- automatedReason: bulk-mail domains

for (const addr of [
  "x@notify.shop.example",
  "x@notifications.shop.example",
  "x@e.shop.example",
  "x@em.shop.example",
  "x@email.brand.example",
  "x@emails.brand.example",
  "x@mg.shop.example",
  "x@mta.shop.example",
  "x@mailer.shop.example",
  "x@news.paper.example",
  "x@newsletter.paper.example",
  "x@marketing.brand.example",
  "x@promo.brand.example",
  "x@offers.brand.example",
  "x@updates.app.example",
  "x@alerts.bank.example",
  "x@bounce.shop.example",
  "x@campaigns.brand.example",
  "x@communications.bank.example",
  "x@mailing.club.example",
  "x@lists.project.example",
  "x@deep.sub.e.shop.example",
  "x@E.SHOP.EXAMPLE",
])
  test(`automatedReason: ${addr} is a bulk-mail domain`, () => {
    assert.equal(automatedReason(addr), BULK);
  });

for (const addr of [
  "msg123@sendgrid.net",
  "msg123@bounce.sendgrid.net",
  "msg123@mcsv.net",
  "msg123@mailchimpapp.net",
  "msg123@mandrillapp.com",
  "msg123@mailgun.org",
  "msg123@sparkpostmail.com",
  "msg123@amazonses.com",
  "msg123@hubspotemail.net",
  "msg123@klaviyomail.com",
  "writer@substack.com",
])
  test(`automatedReason: ${addr} is an email-service-provider domain`, () => {
    assert.equal(automatedReason(addr), BULK);
  });

// ---------------------------------------------------------------- automatedReason: real people

for (const from of [
  "alex@friends.example",
  "firstname.lastname@company.example",
  "Jane Doe <jane.doe@example.com>",
  "bill@example.com",
  "newton@example.org",
  "teamlead@example.com",
  "helena@example.net",
  "dean@example.com",
  "maria@mail.example.com",
  "sam@email.example",
  "kim@e.example",
  "pat@example.net",
  "alex_at_friends_example_ab12cd34ef_56gh78@icloud.com",
])
  test(`automatedReason: ${from} (a person, no bulk headers) is not automated`, () => {
    assert.equal(automatedReason(from, {}), null);
  });

test("automatedReason: relayed (Hide My Email) automated sender is still detected", () => {
  assert.equal(
    automatedReason("noreply_at_shop_example_ab12cd34ef_56gh78@icloud.com"),
    SENDER,
  );
});

// ---------------------------------------------------------------- automatedReason: headers

const PERSON = "Alex <alex@friends.example>";
for (const [headers, reason] of [
  [
    { "list-unsubscribe": "<https://a.example/u>" },
    "has an unsubscribe link (List-Unsubscribe)",
  ],
  [{ "list-id": "<team.lists.example>" }, "sent to a mailing list (List-Id)"],
  [{ precedence: "bulk" }, "Precedence: bulk"],
  [{ precedence: "List" }, "Precedence: List"],
  [{ precedence: "junk" }, "Precedence: junk"],
  [{ precedence: "  bulk  " }, "Precedence: bulk"],
  [{ precedence: "normal" }, null],
  [{ precedence: "first-class" }, null],
  [{ precedence: "bulky" }, null],
  [{ "auto-submitted": "auto-generated" }, "Auto-Submitted: auto-generated"],
  [{ "auto-submitted": "auto-replied" }, "Auto-Submitted: auto-replied"],
  [{ "auto-submitted": "no" }, null],
  [{ "auto-submitted": "No" }, null],
  [{ "auto-submitted": " no " }, null],
  [{ "feedback-id": "123:campaign:esp" }, "bulk sender (Feedback-ID)"],
  [
    { "x-auto-response-suppress": "All" },
    "automatic message (X-Auto-Response-Suppress)",
  ],
  [{ "list-unsubscribe": "   " }, null],
  [{ "list-id": "" }, null],
  [{}, null],
])
  test(`automatedReason headers ${JSON.stringify(headers)} → ${reason ?? "personal"}`, () => {
    assert.equal(automatedReason(PERSON, headers), reason);
  });

test("automatedReason: header checks go in a fixed order (unsubscribe before list-id before precedence)", () => {
  assert.equal(
    automatedReason(PERSON, {
      precedence: "bulk",
      "list-id": "x",
      "list-unsubscribe": "y",
    }),
    "has an unsubscribe link (List-Unsubscribe)",
  );
  assert.equal(
    automatedReason(PERSON, { precedence: "bulk", "list-id": "x" }),
    "sent to a mailing list (List-Id)",
  );
});

test("automatedReason: the sender check wins over headers", () => {
  assert.equal(
    automatedReason("noreply@shop.example", { "list-id": "x" }),
    SENDER,
  );
});

test("automatedReason: headers default to none", () => {
  assert.equal(automatedReason(PERSON), null);
});

// ---------------------------------------------------------------- scoreNeedsResponse

const ME = "pat@example.com";
const mine = new Set([ME, "pat@example.net"]);
const msg = (o = {}) => ({
  from: "Alex <alex@friends.example>",
  to: [ME],
  cc: [],
  subject: "Hello",
  body: "Just saying hi.",
  ...o,
});

test("from yourself → null (never needs a reply)", () => {
  assert.equal(
    scoreNeedsResponse(msg({ from: "Pat <PAT@Example.com>" }), mine),
    null,
  );
  assert.equal(
    scoreNeedsResponse(msg({ from: "pat@example.net" }), mine),
    null,
  );
});

test("no sender → null", () => {
  assert.equal(scoreNeedsResponse(msg({ from: "" }), mine), null);
});

test("automated and not flagged → null", () => {
  assert.equal(
    scoreNeedsResponse(
      msg({ from: "noreply@shop.example", subject: "Can you confirm?" }),
      mine,
    ),
    null,
  );
  assert.equal(
    scoreNeedsResponse(msg({ headers: { "list-unsubscribe": "<x>" } }), mine),
    null,
  );
});

test("automated but flagged → scored, with the reason explained", () => {
  const s = scoreNeedsResponse(
    msg({ from: "billing@shop.example", flagged: true }),
    mine,
  );
  assert.ok(s);
  assert.equal(
    s.reasons[0],
    "looks automated (sender address is automated), but you flagged it",
  );
  assert.ok(s.reasons.includes("flagged"));
  assert.equal(s.score, 3 + 1 + 1, "direct + only recipient + flagged");
});

test("sent only to you: +3 direct, +1 only recipient", () => {
  assert.deepEqual(scoreNeedsResponse(msg(), mine), {
    score: 4,
    reasons: ["sent to you directly", "you are the only recipient"],
  });
});

test("sent to you and others: +3, no only-recipient bonus", () => {
  assert.deepEqual(
    scoreNeedsResponse(msg({ to: [ME, "bob@example.org"] }), mine),
    { score: 3, reasons: ["sent to you directly"] },
  );
});

test("sent to you with someone in Cc: no only-recipient bonus", () => {
  assert.equal(
    scoreNeedsResponse(msg({ cc: ["bob@example.org"] }), mine).score,
    3,
  );
});

test("recipient match is case-insensitive", () => {
  assert.equal(
    scoreNeedsResponse(msg({ to: ["PAT@EXAMPLE.COM"] }), mine).score,
    4,
  );
});

test("any of your addresses counts as you", () => {
  assert.equal(
    scoreNeedsResponse(msg({ to: ["pat@example.net"] }), mine).score,
    4,
  );
});

test("only in Cc: -1", () => {
  assert.deepEqual(
    scoreNeedsResponse(msg({ to: ["bob@example.org"], cc: [ME] }), mine),
    { score: -1, reasons: ["you are only in Cc"] },
  );
});

test("neither To nor Cc (e.g. Bcc): 0", () => {
  assert.deepEqual(
    scoreNeedsResponse(msg({ to: ["bob@example.org"], cc: [] }), mine),
    { score: 0, reasons: [] },
  );
});

test("a question mark in the subject: +2", () => {
  const s = scoreNeedsResponse(msg({ subject: "Lunch on Friday?" }), mine);
  assert.equal(s.score, 6);
  assert.ok(s.reasons.includes("contains a question"));
});

test("a question mark in the body: +2", () => {
  assert.equal(
    scoreNeedsResponse(msg({ body: "Are you around tomorrow?" }), mine).score,
    6,
  );
});

test("question marks inside URLs don't count", () => {
  const s = scoreNeedsResponse(
    msg({
      body: "Photos: https://photos.example/album?id=1&x=2 and http://a.example/?q",
    }),
    mine,
  );
  assert.equal(s.score, 4);
  assert.ok(!s.reasons.includes("contains a question"));
});

test("a real question next to a URL still counts", () => {
  assert.equal(
    scoreNeedsResponse(msg({ body: "Seen this? https://a.example/?q=1" }), mine)
      .score,
    6,
  );
});

test("several questions count once", () => {
  assert.equal(
    scoreNeedsResponse(msg({ subject: "Now?", body: "Why? How? When?" }), mine)
      .score,
    6,
  );
});

for (const phrase of [
  "please",
  "could you",
  "can you",
  "would you",
  "will you",
  "let me know",
  "need you",
  "needs your",
  "asap",
  "urgent",
  "deadline",
  "by monday",
  "by tuesday",
  "by wednesday",
  "by thursday",
  "by friday",
  "by tomorrow",
  "by eod",
  "by end of day",
  "by today",
  "confirm",
  "approve",
  "approval",
  "review",
  "feedback",
  "thoughts",
  "rsvp",
  "action required",
  "follow up",
  "following up",
  "reminder",
  "waiting for",
  "awaiting",
  "respond",
  "reply",
])
  test(`request wording "${phrase}" adds 2 and is quoted in the reason`, () => {
    const s = scoreNeedsResponse(
      msg({ subject: "Status", body: `Hi Pat, ${phrase} the draft. Thanks` }),
      mine,
    );
    assert.equal(s.score, 6);
    assert.ok(
      s.reasons.includes(`request wording ("${phrase}")`),
      JSON.stringify(s.reasons),
    );
  });

test("request wording is case-insensitive and found in the subject", () => {
  const s = scoreNeedsResponse(
    msg({ subject: "URGENT: contract", body: "" }),
    mine,
  );
  assert.ok(s.reasons.includes('request wording ("URGENT")'));
});

for (const word of [
  "pleased",
  "reviewed",
  "confirmed",
  "approved",
  "urgently",
  "replying",
  "reminders",
  "feedbacks",
])
  test(`"${word}" is not request wording (word boundaries)`, () => {
    assert.equal(REQUEST_WORDS.test(`We are ${word} with it`), false);
  });

test("several request words count once (first one quoted)", () => {
  const s = scoreNeedsResponse(
    msg({ subject: "Please review", body: "asap, approve, confirm" }),
    mine,
  );
  assert.equal(s.score, 6);
  assert.deepEqual(
    s.reasons.filter((r) => r.startsWith("request wording")),
    ['request wording ("Please")'],
  );
});

test("flagged: +1", () => {
  const s = scoreNeedsResponse(msg({ flagged: true }), mine);
  assert.equal(s.score, 5);
  assert.equal(s.reasons.at(-1), "flagged");
});

test("unread: +1; read or unknown: 0", () => {
  assert.equal(scoreNeedsResponse(msg({ read: false }), mine).score, 5);
  assert.equal(scoreNeedsResponse(msg({ read: true }), mine).score, 4);
  assert.equal(scoreNeedsResponse(msg({ read: undefined }), mine).score, 4);
});

test("all signals add up, reasons in order", () => {
  const s = scoreNeedsResponse(
    msg({
      subject: "Lunch?",
      body: "Can you make it?",
      flagged: true,
      read: false,
    }),
    mine,
  );
  assert.deepEqual(s, {
    score: 3 + 1 + 2 + 2 + 1 + 1,
    reasons: [
      "sent to you directly",
      "you are the only recipient",
      "contains a question",
      'request wording ("Can you")',
      "flagged",
      "unread",
    ],
  });
});

test("missing subject and body are fine", () => {
  assert.equal(
    scoreNeedsResponse({ from: "alex@friends.example", to: [ME], cc: [] }, mine)
      .score,
    4,
  );
});

test("NEEDS_RESPONSE_THRESHOLD is 3", () => {
  assert.equal(NEEDS_RESPONSE_THRESHOLD, 3);
});

test("threshold: a direct personal mail qualifies; Cc-only chatter with a question does not", () => {
  assert.ok(scoreNeedsResponse(msg(), mine).score >= NEEDS_RESPONSE_THRESHOLD);
  assert.ok(
    scoreNeedsResponse(
      msg({ to: ["bob@example.org"], cc: [ME], subject: "Lunch?" }),
      mine,
    ).score < NEEDS_RESPONSE_THRESHOLD,
  );
});
