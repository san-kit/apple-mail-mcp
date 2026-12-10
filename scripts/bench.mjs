#!/usr/bin/env node
// Real-world responsiveness benchmark against the real Apple Mail.
//
// Runs typical AI requests through the built server (dist/index.js) and measures,
// for each one, how long it took and how long Mail's main thread was blocked: a
// probe asks Mail a trivial question every 250 ms; while Mail is busy with a
// request its window can't redraw either (the spinning wheel appears after ~2 s).
//
// Reads mail only, unless BENCH_WRITE=1 (one draft without recipients, then deleted).
//
//   npm run build && node scripts/bench.mjs                 # all profiles
//   BENCH_PROFILES=default node scripts/bench.mjs           # one profile
//   BENCH_ADDRESSES="*@example.com" ...                     # address-limit profile
//   BENCH_ONLY=search,thread ...                            # scenarios whose name contains any of these
//   BENCH_OUT=/tmp/bench.json ...                           # also write the results as JSON
//   BENCH_MAILBOX="Import/Big" BENCH_ACCOUNT="" ...         # requests aimed at one (big) mailbox
//   BENCH_ACCOUNTS="On My Mac" ...                          # APPLE_MAIL_ACCOUNTS for every profile
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { session, sleep } from "../test/helpers/session.mjs";

const PROBE = `function run(argv) {
  var app = Application("Mail"), end = Date.now() + Number(argv[0]);
  while (Date.now() < end) {
    var t = Date.now();
    try { app.windows.length; } catch (e) {}
    console.log(t + " " + (Date.now() - t));
    delay(0.25);
  }
}`;

/** Continuous probe of Mail's main thread: [{ t, ms }] (ms = how long Mail took to answer). */
function startProbe() {
  const samples = [];
  const p = spawn("osascript", [
    "-l",
    "JavaScript",
    "-e",
    PROBE,
    String(6 * 3600_000),
  ]);
  p.stderr.on("data", (d) => {
    for (const line of d.toString().trim().split("\n")) {
      const [t, ms] = line.split(" ").map(Number);
      if (Number.isFinite(t) && Number.isFinite(ms)) samples.push({ t, ms });
    }
  });
  return {
    samples,
    stop: () => p.kill(),
    /** Blocking seen between start and end: longest block and total time over 2 s. */
    window(start, end) {
      const w = samples.filter((s) => s.t + s.ms >= start && s.t <= end);
      const max = w.reduce((m, s) => Math.max(m, s.ms), 0);
      const frozen = w
        .filter((s) => s.ms >= 2000)
        .reduce((n, s) => n + s.ms, 0);
      return { max, frozen };
    },
    /** Wait until Mail has answered quickly for a second (it may still be busy from before). */
    async idle(maxWait = 600_000) {
      const t0 = Date.now();
      while (Date.now() - t0 < maxWait) {
        const recent = samples.filter((s) => s.t > Date.now() - 1200);
        if (recent.length >= 3 && recent.every((s) => s.ms < 150))
          return Date.now() - t0;
        await sleep(250);
      }
      return Date.now() - t0;
    },
  };
}

const n = (x) => (x?.messages ?? []).length;
const total = (x) => x?.total ?? (x?.messages ? `${x.messages.length}+` : "?");

/** Scenarios: realistic requests an AI makes. ctx is filled in from the first calls. */
const SCENARIOS = [
  ["accounts: list_accounts", (s) => s.ok("list_accounts")],
  ["overview: get_inbox_overview", (s) => s.ok("get_inbox_overview")],
  ["mailboxes: list_mailboxes (default)", (s) => s.ok("list_mailboxes")],
  [
    "mailboxes: list_mailboxes counts=false",
    (s) => s.ok("list_mailboxes", { counts: false }),
  ],
  [
    "list: unified inbox, 25",
    (s) => s.ok("list_messages", { mailbox: "inbox", limit: 25 }),
  ],
  [
    "list: biggest inbox, 200",
    (s, c) =>
      s.ok("list_messages", { account: c.big, mailbox: "inbox", limit: 200 }),
  ],
  [
    "search: 'invoice' everywhere",
    (s) => s.ok("search_messages", { query: "invoice" }),
  ],
  [
    "search: 're' everywhere, 25",
    (s) => s.ok("search_messages", { query: "re" }),
  ],
  [
    "search: 're' everywhere, 200",
    (s) => s.ok("search_messages", { query: "re", limit: 200 }),
  ],
  [
    "search: unread, last 7 days",
    (s) => s.ok("search_messages", { unread: true, since: c7() }),
  ],
  [
    "search: to filter (per message)",
    (s, c) => s.ok("search_messages", { to: c.me, limit: 25 }),
  ],
  [
    "search: body, smallest account",
    (s, c) =>
      s.ok("search_messages", {
        query: "thanks",
        query_in_body: true,
        account: c.small,
        limit: 25,
      }),
  ],
  [
    "search: body, biggest inbox only",
    (s, c) =>
      s.ok("search_messages", {
        query: "thanks",
        query_in_body: true,
        account: c.big,
        mailbox: "inbox",
        limit: 25,
      }),
  ],
  [
    "thread: get_thread (biggest inbox)",
    (s, c) => s.ok("get_thread", { message: c.msg, include_body: false }),
  ],
  [
    "read: get_message text",
    (s, c) => s.ok("get_message", { message: c.msg, format: "text" }),
  ],
  [
    "read: get_message_source",
    (s, c) => s.ok("get_message_source", { message: c.msg }),
  ],
  [
    "insights: get_top_senders 30d",
    (s) => s.ok("get_top_senders", { days: 30 }),
  ],
  ["insights: get_statistics 30d", (s) => s.ok("get_statistics", { days: 30 })],
  ["insights: get_needs_response", (s) => s.ok("get_needs_response")],
  ["insights: get_awaiting_reply", (s) => s.ok("get_awaiting_reply")],
  [
    "ai-batch: 4 calls at once (accounts, counts, rules, signatures)",
    (s) =>
      Promise.all([
        s.ok("list_accounts"),
        s.ok("list_mailboxes", { counts: true }),
        s.call("list_rules"),
        s.call("list_signatures", { include_content: false }),
      ]),
  ],
  [
    "ai-sweep: 5 searches at once, 200 each",
    (s) =>
      Promise.all(
        ["MCP", "test", "update", "your", "new"].map((q) =>
          s.ok("search_messages", { query: q, limit: 200 }),
        ),
      ),
  ],
  ["sync: check_mail (no full sync)", (s) => s.ok("check_mail")],
];
const c7 = () => new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
const daysAgo = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);

/** Requests aimed at one mailbox (BENCH_MAILBOX), e.g. a very large one. */
const T = (c, more = {}) => ({ account: c.target.account, mailbox: c.target.mailbox, ...more });
const TARGET_SCENARIOS = [
  ["list: 25", (s, c) => s.ok("list_messages", T(c, { limit: 25 }))],
  ["list: 200", (s, c) => s.ok("list_messages", T(c, { limit: 200 }))],
  ["list: unread, 25", (s, c) => s.ok("list_messages", T(c, { unread: true, limit: 25 }))],
  ["search: subject word (rare)", (s, c) => s.ok("search_messages", T(c, { subject: "Quarterly" }))],
  ["search: query (common), 25", (s, c) => s.ok("search_messages", T(c, { query: "update" }))],
  ["search: query (common), 200", (s, c) => s.ok("search_messages", T(c, { query: "update", limit: 200 }))],
  ["search: last 30 days", (s, c) => s.ok("search_messages", T(c, { since: daysAgo(30) }))],
  ["search: from", (s, c) => s.ok("search_messages", T(c, { from: "shop3" }))],
  ["search: to (per message)", (s, c) => s.ok("search_messages", T(c, { to: "me@example.com" }))],
  ["search: body (time-limited)", (s, c) => s.ok("search_messages", T(c, { body: "pineapple" }))],
  ["search: body + last 60 days", (s, c) => s.ok("search_messages", T(c, { body: "pineapple", since: daysAgo(60) }))],
  ["thread: get_thread", (s, c) => s.ok("get_thread", { message: c.msg })],
  ["read: get_message text", (s, c) => s.ok("get_message", { message: c.msg })],
  [
    "read: email with an attachment",
    async (s, c) => {
      const a = (await s.ok("search_messages", T(c, { has_attachments: true, limit: 1 }))).messages[0];
      return a ? s.ok("get_message", { message: { account: a.account, mailbox: a.mailbox, id: a.id } }) : "none";
    },
  ],
  ["mailboxes: list_mailboxes with counts", (s) => s.ok("list_mailboxes", { counts: true })],
  ["bulk: where subject, dry run", (s, c) => s.ok("update_messages", { where: T(c, { subject: "Quarterly" }), read: true, dry_run: true })],
  [
    "bulk: where body + last 60 days, dry run",
    (s, c) => s.ok("update_messages", { where: T(c, { body: "pineapple", since: daysAgo(60) }), read: true, dry_run: true }),
  ],
];

if (process.env.BENCH_WRITE === "1")
  SCENARIOS.push([
    "write: draft without recipients, then delete it",
    async (s) => {
      const d = await s.ok("compose_message", {
        subject: `Bench draft ${Date.now().toString(36)}`,
        body: "**bench**",
      });
      if (d.draft) await s.ok("delete_messages", { messages: [d.draft] });
      return d;
    },
  ]);

const ACCOUNTS = process.env.BENCH_ACCOUNTS ? { APPLE_MAIL_ACCOUNTS: process.env.BENCH_ACCOUNTS } : {};
const PROFILES = {
  default: {
    APPLE_MAIL_PERMISSIONS:
      process.env.BENCH_WRITE === "1" ? "organize,draft,delete" : "organize",
    APPLE_MAIL_AUDIT_LOG: "off",
    ...ACCOUNTS,
  },
  ...(process.env.BENCH_ADDRESSES
    ? {
        addresses: {
          APPLE_MAIL_PERMISSIONS: "organize",
          APPLE_MAIL_AUDIT_LOG: "off",
          APPLE_MAIL_ADDRESSES: process.env.BENCH_ADDRESSES,
          ...ACCOUNTS,
        },
      }
    : {}),
};

async function context(s) {
  if (process.env.BENCH_MAILBOX) {
    // No account = On My Mac.
    const target = { account: process.env.BENCH_ACCOUNT || undefined, mailbox: process.env.BENCH_MAILBOX };
    const r = await s.ok("list_messages", { ...target, limit: 1 });
    const m = r.messages[0];
    return { target, size: { [target.mailbox]: r.total ?? 0 }, msg: { account: m.account, mailbox: m.mailbox, id: m.id } };
  }
  const boxes = await s.ok("list_mailboxes", { counts: false });
  const accts = boxes.accounts.filter((a) => a.account && a.enabled !== false);
  const size = {};
  for (const a of accts) {
    const r = await s.ok("list_messages", {
      account: a.account,
      mailbox: "inbox",
      limit: 1,
    });
    size[a.account] = r.total ?? 0;
  }
  const byInbox = Object.keys(size).sort((x, y) => size[y] - size[x]);
  const big = byInbox[0];
  const small = byInbox.at(-1);
  const first = (
    await s.ok("list_messages", { account: big, mailbox: "inbox", limit: 1 })
  ).messages[0];
  const me =
    (await s.ok("list_accounts")).accounts.find((a) => a.name === big)
      ?.email_addresses?.[0] ?? "a";
  return {
    big,
    small,
    me,
    msg: { account: first.account, mailbox: first.mailbox, id: first.id },
    size,
  };
}

async function main() {
  const only = process.env.BENCH_ONLY?.split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const profiles = (
    process.env.BENCH_PROFILES ?? Object.keys(PROFILES).join(",")
  ).split(",");
  const probe = startProbe();
  await sleep(800);
  const results = [];
  try {
    for (const name of profiles) {
      const env = PROFILES[name];
      if (!env) throw new Error(`unknown profile ${name}`);
      const s = await session(env, { popups: false });
      try {
        const ctx = await context(s);
        console.log(
          `\n=== profile ${name}  (inbox sizes: ${Object.values(ctx.size).join(", ")})`,
        );
        console.log(
          "scenario".padEnd(66),
          "took".padStart(8),
          "max freeze".padStart(11),
          " result",
        );
        for (const [label, fn] of process.env.BENCH_MAILBOX ? TARGET_SCENARIOS : SCENARIOS) {
          if (only && !only.some((o) => label.includes(o))) continue;
          const waited = await probe.idle();
          const start = Date.now();
          let out, err;
          try {
            out = await fn(s, ctx);
          } catch (e) {
            err = String(e.message ?? e)
              .split("\n")[0]
              .slice(0, 90);
          }
          const end = Date.now();
          await sleep(400); // let the probe report a block that ended with the call
          const b = probe.window(start, end);
          const summary =
            err ??
            (Array.isArray(out)
              ? `${out.length} results`
              : out?.messages
                ? `${n(out)} of ${total(out)}`
                : "ok");
          results.push({
            profile: name,
            scenario: label,
            ms: end - start,
            max_freeze_ms: b.max,
            frozen_ms: b.frozen,
            waited_idle_ms: waited,
            result: summary,
          });
          const flag =
            b.max >= 2000
              ? "  ◀ beachball"
              : b.max >= 1000
                ? "  ◀ sluggish"
                : "";
          console.log(
            label.padEnd(66),
            `${end - start}ms`.padStart(8),
            `${b.max}ms`.padStart(11),
            "",
            summary + flag,
          );
        }
      } finally {
        await s.close();
      }
    }
  } finally {
    probe.stop();
  }
  if (process.env.BENCH_OUT)
    writeFileSync(process.env.BENCH_OUT, JSON.stringify(results, null, 2));
}

await main();
