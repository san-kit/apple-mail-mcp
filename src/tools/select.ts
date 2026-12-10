import { z } from "zod";
import { jxa } from "../osa.js";
import { candidateRows, scanBodies, splitBody, summariesOf } from "./text.js";
import {
  accountArg,
  type Env,
  filterShape,
  hasFilter,
  mailboxArg,
  messageRef,
  pickFilters,
} from "./util.js";

export interface Ref {
  account: string | null;
  mailbox: string;
  id: number;
}

const whereSchema = z
  .object({
    account: accountArg,
    mailbox: mailboxArg
      .optional()
      .describe(
        "Limit to one mailbox (path or alias); omit for all permitted mailboxes",
      ),
    include_trash: z.boolean().optional(),
    include_junk: z.boolean().optional(),
    ...filterShape,
  })
  .describe(
    "Select messages by filter instead of listing them (needs at least a mailbox or one filter)",
  );

export const targetShape = {
  messages: z
    .array(messageRef)
    .min(1)
    .max(5000)
    .optional()
    .describe("Messages as returned by list/search tools"),
  where: whereSchema.optional(),
  limit: z
    .number()
    .int()
    .min(1)
    .max(5000)
    .optional()
    .describe(
      "Most messages this call may touch (default and ceiling: the server's APPLE_MAIL_MAX_BULK)",
    ),
  dry_run: z
    .boolean()
    .optional()
    .describe("Only report what would be affected; change nothing"),
  expected_count: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "Abort unless exactly this many messages match (pass the count from a dry run)",
    ),
};

export interface Targets {
  refs: Ref[];
  total: number;
  sample: Array<Record<string, unknown>>;
}

/** Resolve `messages` or `where` into concrete refs, enforcing the bulk ceiling. */
export async function resolveTargets(
  env: Env,
  a: {
    messages?: Array<{ account?: string | null; mailbox?: string; id: number }>;
    where?: Record<string, any>;
    limit?: number;
    expected_count?: number;
    dry_run?: boolean;
  },
): Promise<Targets> {
  const max = Math.min(
    a.limit ?? env.policy.cfg.maxBulk,
    env.policy.cfg.maxBulk,
  );
  if (!!a.messages === !!a.where)
    throw new Error("Pass either messages or where (not both).");
  let res: Targets;
  if (a.messages) {
    if (a.messages.length > max)
      throw new Error(
        `${a.messages.length} messages given; this server allows at most ${max} per call (APPLE_MAIL_MAX_BULK).`,
      );
    res = await jxa<Targets>(
      `
var refs = [], sample = [];
for (var i = 0; i < args.messages.length; i++) {
  var g = getMsg(args.messages[i]);
  refs.push({ account: g.account, mailbox: g.mailbox, id: g.m.id() });
  if (sample.length < 20) sample.push(summarize(g.m, g.account, g.mailbox));
}
return { refs: refs, total: refs.length, sample: sample };`,
      { messages: a.messages },
    );
  } else {
    const w = a.where!;
    const f = pickFilters(w);
    if (!w.mailbox && !hasFilter(f))
      throw new Error(
        "where needs a mailbox or at least one filter (refusing to select every message).",
      );
    const { base, body } = splitBody(f);
    if (body) {
      // Body text is checked by the server, one short Mail request per email, and completely:
      // a bulk change has to see every match (dry runs and expected_count depend on it).
      const r = await scanBodies(await candidateRows(w, base), body, Infinity, Infinity);
      res = {
        refs: r.matches.slice(0, max + 1).map(({ account, mailbox, id }) => ({ account, mailbox, id })),
        total: r.matches.length,
        sample: await summariesOf(r.matches.slice(0, 20)),
      };
    } else {
      // A message is looked up only when a per-message filter or the sample needs it.
      res = await jxa<Targets>(
        `
var entries = collect(whereTargets(args.w), args.f), refs = [], sample = [], post = needsPost(args.f), total = 0;
for (var i = 0; i < entries.length; i++) {
  var e = entries[i];
  if (!entryVisible(e)) continue;
  var m = post || sample.length < 20 ? e.t.mb.messages.byId(e.id) : null;
  if (post && !postMatch(m, args.f)) continue;
  if (sample.length < 20) { var row = bulkRow(e) || summarizeIfThere(m, e.t.account, e.t.path); if (!row) continue; sample.push(row); }
  total++;
  if (refs.length <= args.max) refs.push({ account: e.t.account, mailbox: e.t.path, id: e.id });
}
return { refs: refs, total: total, sample: sample };`,
        { w, f, max },
        { timeoutMs: 600_000 },
      );
    }
  }
  if (a.expected_count !== undefined && res.total !== a.expected_count)
    throw new Error(
      `Expected ${a.expected_count} messages but ${res.total} match now; nothing was changed. Run a dry run again.`,
    );
  if (!a.dry_run && res.total > max)
    throw new Error(
      `${res.total} messages match, more than the ${max} this call may touch. Narrow the filter, page with smaller batches, or (if the user agrees) raise APPLE_MAIL_MAX_BULK.`,
    );
  res.refs = res.refs.slice(0, max);
  return res;
}

export function dryRunResult(t: Targets, action: string) {
  return {
    data: {
      dry_run: true,
      action,
      would_affect: t.total,
      sample: t.sample,
      next: `Call again without dry_run (and expected_count: ${t.total}) to ${action}.`,
    },
  };
}

/** Short human list for confirmation popups. */
export function describeSample(t: Targets, n = 5): string {
  const lines = t.sample
    .slice(0, n)
    .map(
      (s) =>
        `• ${String(s.from ?? "").slice(0, 40)} — ${String(s.subject ?? "").slice(0, 60)}`,
    );
  if (t.total > n) lines.push(`…and ${t.total - n} more`);
  return lines.join("\n");
}
