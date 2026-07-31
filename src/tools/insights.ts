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

  defineTool(env, {
    name: "get_needs_response",
    title: "Emails that need a response",
    description:
      "Recent inbox emails the user probably needs to answer: not replied to, from people (newsletters, notifications and bulk mail are left out unless flagged), addressed to them directly, containing questions or requests. Scored, with reasons.",
    capability: "read",
    input: z.object({
      account: accountArg,
      days: z
        .number()
        .int()
        .min(1)
        .max(90)
        .optional()
        .describe("Look back this many days (default 7)"),
      limit: z.number().int().min(1).max(100).optional().describe("Default 20"),
      analyze_body: z
        .boolean()
        .optional()
        .describe(
          "Read the start of each likely candidate's body for questions/requests (default true; slower)",
        ),
    }),
    handler: async (a) => {
      const days = a.days ?? 7;
      // Pass 1 (cheap, batched per inbox): headers that identify bulk mail, recipients, flags.
      const r = await jxa<{ rows: any[]; mine: string[] }>(
        `
var names = args.account ? [findAccount(args.account).name()] : allowedAccountNames(), out = [], since = new Date(Date.now() - args.days * 864e5);
var mine = [].concat.apply([], names.map(function (n) { return infoFor(n).emails; }));
for (var i = 0; i < names.length; i++) {
  var ib = specialMailbox('inbox', Mail.accounts.byName(names[i]));
  if (!ib || !mailboxPermitted(names[i], ib.path)) continue;
  var vis = visibleSpec(ib.mb, { _and: [{ dateReceived: { _greaterThanEquals: since } }, { wasRepliedTo: false }, { junkMailStatus: false }] }), spec = vis.spec, ids = vis.ids;
  if (!ids.length) continue;
  var d = safe(function () { return spec.dateReceived(); }, []), s = safe(function () { return spec.sender(); }, []), subj = safe(function () { return spec.subject(); }, []), rd = safe(function () { return spec.readStatus(); }, []), fl = safe(function () { return spec.flaggedStatus(); }, []);
  var to = safe(function () { return spec.toRecipients.address(); }, []), cc = safe(function () { return spec.ccRecipients.address(); }, []), hv = {};
  args.headers.forEach(function (h) { hv[h] = safe(function () { return spec.headers.whose({ name: h }).content(); }, []); });
  for (var j = 0; j < ids.length; j++) {
    if (!vis.mask[j]) continue;
    var h = {};
    args.headers.forEach(function (k) { var v = hv[k][j]; if (v && v.length) h[k] = String(Array.isArray(v) ? v[0] : v).slice(0, 200); });
    out.push({ account: names[i], mailbox: ib.path, id: ids[j], date: d[j] ? d[j].getTime() : 0, from: s[j] || '', subject: subj[j] || '', read: !!rd[j], flagged: !!fl[j], to: (to[j] || []).map(lc), cc: (cc[j] || []).map(lc), headers: h });
  }
}
out.sort(function (x, y) { return y.date - x.date; });
return { rows: out.slice(0, 300), mine: mine.map(lc) };`,
        {
          account: a.account ?? null,
          days,
          headers: [
            "list-unsubscribe",
            "list-id",
            "precedence",
            "auto-submitted",
            "feedback-id",
            "x-auto-response-suppress",
          ],
        },
        { timeoutMs: 600_000 },
      );
      const mine = new Set(r.mine);
      // Automated mail and the user's own mail are out before any body is read.
      const candidates = r.rows.filter(
        (m) => scoreNeedsResponse(m, mine) !== null,
      );
      // Pass 2: bodies of the newest candidates only, within a time budget.
      let bodiesRead = 0;
      if (a.analyze_body !== false && candidates.length) {
        const wanted = candidates.slice(0, 40);
        const bodies = await jxa<Array<string | null>>(
          `
var t0 = Date.now(), out = [];
for (var i = 0; i < args.refs.length; i++) {
  if (Date.now() - t0 > 25000) { out.push(null); continue; }
  var r = args.refs[i];
  out.push(clip(safe(function () { return Mail.accounts.byName(r.account).mailboxes.byName(r.mailbox).messages.byId(r.id).content(); }, ''), 3000));
}
return out;`,
          {
            refs: wanted.map((m) => ({
              account: m.account,
              mailbox: m.mailbox,
              id: m.id,
            })),
          },
          { timeoutMs: 120_000 },
        );
        bodies.forEach((b, i) => {
          if (b !== null) {
            wanted[i].body = b;
            bodiesRead++;
          }
        });
      }
      const now = Date.now();
      const scored = candidates
        .map((m) => {
          const s = scoreNeedsResponse(m, mine)!;
          return {
            account: m.account,
            mailbox: m.mailbox,
            id: m.id,
            date: new Date(m.date).toISOString(),
            from: m.from,
            subject: m.subject,
            read: m.read,
            days_old: Math.floor((now - m.date) / DAY),
            score: s.score,
            reasons: s.reasons,
          };
        })
        .filter((x) => x.score >= NEEDS_RESPONSE_THRESHOLD)
        .sort((x, y) => y.score - x.score || x.days_old - y.days_old)
        .slice(0, a.limit ?? 20);
      return {
        data: {
          days,
          checked: r.rows.length,
          left_out_as_automated_or_yours: r.rows.length - candidates.length,
          bodies_read: bodiesRead,
          needs_response: scored,
          note: "Heuristic: verify with get_message before acting.",
        },
      };
    },
  });
  defineTool(env, {
    name: "get_awaiting_reply",
    title: "Sent emails awaiting a reply",
    description:
      "Emails the user sent that nobody has answered yet (no later message from a recipient in the same conversation), oldest waits first.",
    capability: "read",
    input: z.object({
      account: accountArg,
      days: z
        .number()
        .int()
        .min(1)
        .max(180)
        .optional()
        .describe("Look at mail sent in the last N days (default 14)"),
      min_days_waiting: z
        .number()
        .min(0)
        .max(60)
        .optional()
        .describe("Only list emails waiting at least this long (default 2)"),
      limit: z.number().int().min(1).max(100).optional().describe("Default 25"),
      search_all_mailboxes: z
        .boolean()
        .optional()
        .describe(
          "Look for replies in every mailbox, not just inbox and archive (slower)",
        ),
    }),
    handler: async (a) => {
      const days = a.days ?? 14;
      const data = await jxa(
        `
var now = Date.now(), since = new Date(now - args.days * 864e5), until = new Date(now - args.wait * 864e5);
var names = args.account ? [findAccount(args.account).name()] : allowedAccountNames(), out = [], checked = 0;
var RE = /^\\s*((re|fw|fwd|aw|wg|sv|vs|antw|tr|rif|ref|res)(\\[\\d+\\])?\\s*:\\s*)+/i;
for (var i = 0; i < names.length; i++) {
  var acct = Mail.accounts.byName(names[i]), se = specialMailbox('sent', acct);
  if (!se || !mailboxPermitted(names[i], se.path)) continue;
  var mine = infoFor(names[i]).emails;
  var vis = visibleSpec(se.mb, { _and: [{ dateReceived: { _greaterThanEquals: since } }, { dateReceived: { _lessThanEquals: until } }] }), spec = vis.spec;
  var ids = vis.ids, subj = safe(function () { return spec.subject(); }, []), dates = safe(function () { return spec.dateReceived(); }, []);
  // Latest sent message per conversation.
  var latest = {};
  for (var j = 0; j < ids.length; j++) {
    if (!vis.mask[j]) continue;
    var key = String(subj[j] || '').replace(RE, '').trim().toLowerCase();
    if (!key) continue;
    var t = dates[j] ? dates[j].getTime() : 0;
    if (!latest[key] || latest[key].t < t) latest[key] = { id: ids[j], t: t, subject: subj[j], key: key };
  }
  // A later sent message in the same thread (outside the window) means the user followed up.
  var targets = args.all ? allMailboxes([names[i]], { skipSent: true, skipDrafts: true }) : [specialMailbox('inbox', acct), specialMailbox('archive', acct)].filter(function (x) { return x && mailboxPermitted(names[i], x.path); });
  var threads = Object.keys(latest).map(function (k) { return latest[k]; }).sort(function (x, y) { return x.t - y.t; });
  for (var n = 0; n < threads.length && out.length < args.limit; n++) {
    var th = threads[n], m = se.mb.messages.byId(th.id);
    var to = recips(m.toRecipients).concat(recips(m.ccRecipients)).map(addrOf).filter(function (x) { return mine.indexOf(x) < 0; });
    if (!to.length) continue;
    checked++;
    var replied = false, later = new Date(th.t), near = { _and: [{ subject: { _contains: th.key.slice(0, 120) } }, { dateReceived: { _greaterThan: later } }] };
    // "contains" only pre-filters: the cleaned-up subject must be the same conversation.
    var sameThread = function (s) { return String(s || '').replace(RE, '').trim().toLowerCase() === th.key; };
    for (var q = 0; q < targets.length && !replied; q++) {
      var cs = safe(function () { return targets[q].mb.messages.whose(near).subject(); }, []), cf = safe(function () { return targets[q].mb.messages.whose(near).sender(); }, []);
      for (var c = 0; c < cf.length; c++) if (sameThread(cs[c]) && to.indexOf(addrOf(cf[c])) >= 0) { replied = true; break; }
    }
    if (!replied) {
      // A later message from the user in the same conversation to the same people = they followed up.
      var ls = safe(function () { return se.mb.messages.whose(near).subject(); }, []), lt = safe(function () { return se.mb.messages.whose(near).toRecipients.address(); }, []), followed = false;
      for (var f = 0; f < ls.length && !followed; f++) if (sameThread(ls[f]) && (lt[f] || []).some(function (x) { return to.indexOf(lc(x)) >= 0; })) followed = true;
      if (followed) continue;
      out.push({ account: names[i], mailbox: se.path, id: th.id, subject: th.subject, to: recips(m.toRecipients), sent: new Date(th.t).toISOString(), days_waiting: Math.floor((now - th.t) / 864e5) });
    }
  }
}
out.sort(function (x, y) { return y.days_waiting - x.days_waiting; });
return { days: args.days, conversations_checked: checked, awaiting_reply: out };`,
        {
          account: a.account ?? null,
          days,
          wait: a.min_days_waiting ?? 2,
          limit: a.limit ?? 25,
          all: !!a.search_all_mailboxes,
        },
        { timeoutMs: 600_000 },
      );
      return { data };
    },
  });
}
