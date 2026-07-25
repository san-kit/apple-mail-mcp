import { z } from "zod";
import { jxa } from "../osa.js";
import {
  addrOf,
  NEEDS_RESPONSE_THRESHOLD,
  scoreNeedsResponse,
} from "../heuristics.js";
import { accountArg, defineTool, type Env, mailboxArg } from "./util.js";

const DAY = 86_400_000;

const domainOf = (a: string) => a.split("@")[1] ?? a;

/** Shared JXA: messages of the chosen scope within a time window, as compact rows. */
const ROWS = `
function scopeTargets() {
  if (args.mailbox) return concreteMailboxes(resolveMailbox(args.account, args.mailbox));
  if (args.scope === 'all') return allMailboxes(args.account ? [args.account] : null, { skipSent: true, skipDrafts: true });
  var names = args.account ? [findAccount(args.account).name()] : allowedAccountNames(), out = [];
  for (var i = 0; i < names.length; i++) { var ib = specialMailbox('inbox', Mail.accounts.byName(names[i])); if (ib && mailboxPermitted(names[i], ib.path)) out.push(ib); }
  return out;
}
function rows(targets, since, extra) {
  var out = [], seen = {}, dedupe = targets.length > 1;
  for (var i = 0; i < targets.length; i++) {
    var t = targets[i], v = visibleSpec(t.mb, { dateReceived: { _greaterThanEquals: since } }), spec = v.spec, ids = v.ids;
    if (!ids.length) continue;
    var cap = Math.min(ids.length, args.cap || 20000);
    var cols = { d: safe(function () { return spec.dateReceived(); }, []), s: safe(function () { return spec.sender(); }, []), r: safe(function () { return spec.readStatus(); }, []), f: safe(function () { return spec.flaggedStatus(); }, []) };
    var mids = dedupe && hasLabels(t.account) ? safe(function () { return spec.messageId(); }, []) : [];
    if (extra) for (var k in extra) cols[k] = safe(function () { return spec[extra[k]](); }, []);
    var own = args.scope === 'all' && t.account ? (infoFor(t.account) || { emails: [] }).emails : [];
    for (var j = 0; j < cap; j++) {
      if (!v.mask[j]) continue;
      // All mailboxes: the user's own mail (e.g. Gmail's All Mail copies of sent mail and drafts) isn't "received".
      if (own.length && own.indexOf(addrOf(cols.s[j])) >= 0) continue;
      var row = { i: ids[j], b: i, d: cols.d[j] ? cols.d[j].getTime() : 0, s: cols.s[j] || '', r: !!cols.r[j], f: !!cols.f[j] };
      if (extra) for (var k2 in extra) row[k2] = cols[k2][j];
      // Gmail labels: one message appears in several folders; count it once (in its most real folder).
      if (mids[j]) {
        var key = (t.account || '') + '\u0000' + mids[j];
        if (key in seen) { var p = seen[key]; if (folderRank(t) < folderRank(targets[out[p].b])) out[p] = row; continue; }
        seen[key] = out.length;
      }
      out.push(row);
    }
  }
  return { rows: out, boxes: targets.map(function (t) { return { account: t.account, mailbox: t.path }; }) };
}`;

type Row = {
  i: number;
  b: number;
  d: number;
  s: string;
  r: boolean;
  f: boolean;
  [k: string]: unknown;
};
type Rows = {
  rows: Row[];
  boxes: Array<{ account: string | null; mailbox: string }>;
};

const scopeShape = {
  account: accountArg,
  mailbox: mailboxArg
    .optional()
    .describe("One mailbox (default: every permitted inbox)"),
  scope: z
    .enum(["inboxes", "all"])
    .optional()
    .describe(
      "Without mailbox: inboxes (default) or all mailboxes except Sent/Drafts/Trash/Junk",
    ),
  days: z
    .number()
    .int()
    .min(1)
    .max(3650)
    .optional()
    .describe("Look back this many days (default 30)"),
};

export function registerInsightTools(env: Env) {
  defineTool(env, {
    name: "get_top_senders",
    title: "Top senders",
    description:
      "Who emails the user most: counts per sender address or domain over the last N days, with unread counts.",
    capability: "read",
    input: z.object({
      ...scopeShape,
      group_by: z
        .enum(["address", "domain"])
        .optional()
        .describe("Default address"),
      limit: z.number().int().min(1).max(200).optional().describe("Default 20"),
    }),
    handler: async (a) => {
      const days = a.days ?? 30;
      const r = await jxa<Rows>(
        `${ROWS}\nreturn rows(scopeTargets(), new Date(Date.now() - args.days * 864e5));`,
        { ...a, days, account: a.account ?? null, mailbox: a.mailbox ?? null },
        { timeoutMs: 600_000 },
      );
      const by = new Map<
        string,
        {
          key: string;
          name?: string;
          count: number;
          unread: number;
          last: number;
        }
      >();
      for (const row of r.rows) {
        const addr = addrOf(row.s);
        const key = a.group_by === "domain" ? domainOf(addr) : addr;
        const e = by.get(key) ?? { key, count: 0, unread: 0, last: 0 };
        if (a.group_by !== "domain" && !e.name)
          e.name =
            row.s.replace(/\s*<[^>]+>\s*$/, "").replace(/^"|"$/g, "") ||
            undefined;
        e.count++;
        if (!row.r) e.unread++;
        e.last = Math.max(e.last, row.d);
        by.set(key, e);
      }
      const top = [...by.values()]
        .sort((x, y) => y.count - x.count)
        .slice(0, a.limit ?? 20);
      return {
        data: {
          days,
          messages: r.rows.length,
          senders: by.size,
          top: top.map((e) => ({
            [a.group_by === "domain" ? "domain" : "address"]: e.key,
            name: e.name,
            count: e.count,
            unread: e.unread,
            last: new Date(e.last).toISOString(),
          })),
        },
      };
    },
  });

  defineTool(env, {
    name: "get_statistics",
    title: "Mail statistics",
    description:
      "Email analytics over the last N days: received and sent volume, per day/weekday/hour, read ratio, unread, flagged, top senders and domains, per mailbox.",
    capability: "read",
    input: z.object(scopeShape),
    handler: async (a) => {
      const days = a.days ?? 30;
      const r = await jxa<Rows & { sent: number }>(
        `${ROWS}
var since = new Date(Date.now() - args.days * 864e5), res = rows(scopeTargets(), since), sent = 0;
var names = args.account ? [findAccount(args.account).name()] : allowedAccountNames();
for (var i = 0; i < names.length; i++) { var se = specialMailbox('sent', Mail.accounts.byName(names[i])); if (se && mailboxPermitted(names[i], se.path)) sent += visibleSpec(se.mb, { dateReceived: { _greaterThanEquals: since } }).mask.filter(Boolean).length; }
res.sent = sent;
return res;`,
        { ...a, days, account: a.account ?? null, mailbox: a.mailbox ?? null },
        { timeoutMs: 600_000 },
      );
      const rows = r.rows;
      const perDay: Record<string, number> = {};
      const weekday = [0, 0, 0, 0, 0, 0, 0];
      const hour = new Array(24).fill(0);
      const senders = new Map<string, number>();
      const domains = new Map<string, number>();
      const perBox = new Map<number, number>();
      let unread = 0;
      let flagged = 0;
      for (const row of rows) {
        const d = new Date(row.d);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        perDay[key] = (perDay[key] ?? 0) + 1;
        weekday[d.getDay()]++;
        hour[d.getHours()]++;
        const addr = addrOf(row.s);
        senders.set(addr, (senders.get(addr) ?? 0) + 1);
        domains.set(domainOf(addr), (domains.get(domainOf(addr)) ?? 0) + 1);
        perBox.set(row.b, (perBox.get(row.b) ?? 0) + 1);
        if (!row.r) unread++;
        if (row.f) flagged++;
      }
      const top = (m: Map<string, number>, n = 10) =>
        [...m.entries()]
          .sort((x, y) => y[1] - x[1])
          .slice(0, n)
          .map(([k, v]) => ({ key: k, count: v }));
      const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      return {
        data: {
          days,
          received: rows.length,
          sent: r.sent,
          per_day_average: Math.round((rows.length / days) * 10) / 10,
          unread,
          read_ratio: rows.length
            ? Math.round(((rows.length - unread) / rows.length) * 1000) / 1000
            : null,
          flagged,
          busiest_weekday: rows.length
            ? names[weekday.indexOf(Math.max(...weekday))]
            : null,
          busiest_hour: rows.length ? hour.indexOf(Math.max(...hour)) : null,
          by_weekday: Object.fromEntries(names.map((n, i) => [n, weekday[i]])),
          by_hour: hour,
          per_day: perDay,
          top_senders: top(senders),
          top_domains: top(domains),
          per_mailbox: [...perBox.entries()]
            .map(([b, n]) => ({ ...r.boxes[b], count: n }))
            .sort((x, y) => y.count - x.count),
        },
      };
    },
  });

}
