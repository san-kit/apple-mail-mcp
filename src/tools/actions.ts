import { z } from "zod";
import { jxa } from "../osa.js";
import {
  describeSample,
  dryRunResult,
  resolveTargets,
  type Targets,
  targetShape,
} from "./select.js";
import {
  accountArg,
  confirmGate,
  defineTool,
  type Env,
  flagColor,
  highlightColor,
  mailboxArg,
} from "./util.js";

/**
 * Move/copy messages; finds each message's new id in the destination via its
 * Message-ID header (Mail assigns new ids when a message changes mailbox).
 *
 * Some servers refuse a move after Mail has done it locally (seen with Outlook
 * accounts and folders created by script): Mail then puts the message back in
 * its old mailbox under a NEW id. That is detected and reported as an error with
 * the message's current reference, instead of claiming success.
 */
const TRANSFER = `
var UNDONE_COPY = 'The server removed the copy a moment after Mail made it. This happens with some accounts (e.g. Outlook) for folders created by script; create the folder in Mail or on the web, or use a built-in folder.';
var UNDONE = 'The server undid this move: the message is back in its old mailbox. This happens with some accounts (e.g. Outlook) for folders created by script; create the folder in Mail or on the web, or move it to a built-in folder.';
function transfer(refs, destFor, copy) {
  var pending = [], results = [], handled = {};
  for (var i = 0; i < refs.length; i++) {
    try {
      var g = getMsg(refs[i]), dest = destFor(g);
      // Gmail: one email has the same id under every label; move/copy it only once.
      var hk = g.account && hasLabels(g.account) ? g.account + '\u0000' + g.m.id() : null;
      if (hk && handled[hk]) { results.push({ from: refs[i], note: 'same email as an earlier one in this call (Gmail label); handled once' }); continue; }
      if (hk) handled[hk] = 1;
      if (dest.unified) fail('Destination must be a concrete mailbox (give the account).');
      assertPermitted(dest);
      if (dest.account === g.account && dest.path === g.mailbox) { results.push({ from: refs[i], to: refs[i], note: 'already there' }); continue; }
      var mid = safe(function () { return g.m.messageId(); }), oldId = g.m.id();
      if (copy) Mail.duplicate(g.m, { to: dest.mb }); else Mail.move(g.m, { to: dest.mb });
      pending.push({ from: refs[i], mid: mid, dest: dest, src: g.r, oldId: oldId, verify: !!mid && riskyFolder(dest) });
    } catch (e) { down(e); results.push({ from: refs[i], error: e.message }); }
  }
  // Outlook/Exchange custom folders: the server may undo a move a few seconds later.
  function riskyFolder(d) {
    if (!d.account || FOLDER_SYNC_RISK.indexOf(String(safe(function () { return Mail.accounts.byName(d.account).accountType(); }, ''))) < 0) return false;
    var ar = specialMailbox('archive', Mail.accounts.byName(d.account));
    return !specialPaths(d.account)[d.path] && !(ar && ar.path === d.path);
  }
  function backInSource(p) {
    // Gmail-style accounts show one email under several ids (labels): no reliable signal there.
    if (copy || !p.mid || hasLabels(p.src.account)) return null;
    var ids = safe(function () { return p.src.mb.messages.whose({ messageId: p.mid }).id(); }, []);
    for (var n = 0; n < ids.length; n++) if (ids[n] !== p.oldId) return ids[n];
    return null;
  }
  function undone(p, id) { return { from: p.from, error: UNDONE, current: { account: p.src.account, mailbox: p.src.path, id: id } }; }
  function moved(p, ids) { return { from: p.from, to: { account: p.dest.account, mailbox: p.dest.path, id: ids.length ? Math.max.apply(null, ids) : null } }; }
  for (var tries = 0; tries < 14 && pending.length; tries++) {
    delay(tries === 0 ? 0.5 : 1);
    var still = [];
    for (var j = 0; j < pending.length; j++) {
      var p = pending[j];
      if (p.verify || tries >= 2) { var back = backInSource(p); if (back !== null) { results.push(undone(p, back)); continue; } }
      var ids = p.mid ? safe(function () { return p.dest.mb.messages.whose({ messageId: p.mid }).id(); }, []) : [];
      if (!ids.length && p.seen !== undefined) { results.push(copy ? { from: p.from, error: UNDONE_COPY } : undone(p, null)); continue; }
      if (ids.length || !p.mid) {
        if (p.verify) { if (p.seen === undefined) p.seen = tries; if (tries - p.seen < 6) { p.ids = ids; still.push(p); continue; } }
        results.push(moved(p, ids));
        continue;
      }
      still.push(p);
    }
    pending = still;
  }
  for (var k = 0; k < pending.length; k++) {
    var q = pending[k], b = backInSource(q);
    if (b !== null) results.push(undone(q, b));
    else if (q.seen !== undefined) results.push(moved(q, q.ids || []));
    else results.push({ from: q.from, to: { account: q.dest.account, mailbox: q.dest.path, id: null }, note: 'done; new id not visible yet (server still syncing)' });
  }
  return { count: results.filter(function (r) { return !r.error; }).length, results: results };
}`;

type Args = z.infer<z.ZodObject<typeof targetShape>>;

/** Shared flow: resolve targets → dry run → optional confirmation popup → act. */
async function bulk(
  env: Env,
  ctx: any,
  a: Args,
  opts: {
    action: string;
    kind: "organize" | "delete";
    popup: (t: Targets) => string;
    run: (t: Targets) => Promise<any>;
    audit?: (t: Targets) => Record<string, unknown>;
  },
) {
  const t = await resolveTargets(env, a);
  if (a.dry_run) return dryRunResult(t, opts.action);
  if (!t.refs.length)
    return { data: { count: 0, note: "No messages matched." } };
  const gate = await confirmGate(
    env,
    ctx,
    opts.kind,
    `confirm_${opts.kind}`,
    `${opts.popup(t)}\n\n${describeSample(t)}`,
    { action: opts.action, refs: t.refs },
  );
  if (gate.status === "ask") return gate.result;
  if (gate.status === "declined")
    return { data: { status: "cancelled_by_user", would_affect: t.total } };
  if (gate.status === "unsupported")
    throw new Error(
      `This needs a confirmation popup, but this MCP client can't show one. Set APPLE_MAIL_CONFIRM without '${opts.kind}' to allow it.`,
    );
  const data = await opts.run(t);
  return {
    data,
    audit: {
      action: opts.action,
      messages: t.refs.length,
      mailboxes: [
        ...new Set(
          t.refs.map((r) => `${r.account ?? "On My Mac"}:${r.mailbox}`),
        ),
      ],
      ...opts.audit?.(t),
    },
  };
}

export function registerActionTools(env: Env) {
  const bulkNote =
    " Select messages with `messages` (refs) or `where` (filter); use dry_run first for filters.";

  defineTool(env, {
    name: "update_messages",
    title: "Mark read/unread, flag, color, junk",
    description: `Change the state of messages: read/unread, flagged (with flag color), row background color, junk status. Only pass what should change.${bulkNote}`,
    capability: "organize",
    input: z.object({
      ...targetShape,
      read: z
        .boolean()
        .optional()
        .describe("true = mark read, false = mark unread"),
      flagged: z
        .boolean()
        .optional()
        .describe("true = flag (red unless flag_color), false = remove flag"),
      flag_color: flagColor
        .optional()
        .describe("Flag with this color (implies flagged)"),
      background_color: highlightColor
        .optional()
        .describe("Highlight the message row ('none' to clear)"),
      junk: z
        .boolean()
        .optional()
        .describe("Set junk status only (set_junk also moves it)"),
    }),
    handler: async (a, ctx) => {
      if (
        [a.read, a.flagged, a.flag_color, a.background_color, a.junk].every(
          (v) => v === undefined,
        )
      )
        throw new Error(
          "Nothing to change: pass read, flagged, flag_color, background_color or junk.",
        );
      const changes = {
        read: a.read ?? null,
        flagged: a.flagged ?? null,
        flag_color: a.flag_color ?? null,
        bg: a.background_color ?? null,
        junk: a.junk ?? null,
      };
      return bulk(env, ctx, a, {
        action: "update messages",
        kind: "organize",
        popup: (t) => `Change ${t.total} message(s)?`,
        audit: () => ({
          changes: Object.fromEntries(
            Object.entries(changes).filter(([, v]) => v !== null),
          ),
        }),
        run: (t) =>
          jxa(
            `
var res = { updated: 0, errors: [] }, c = args.c;
for (var i = 0; i < args.refs.length; i++) {
  try {
    var m = getMsg(args.refs[i]).m;
    if (c.read === true || c.read === false) m.readStatus = c.read;
    if (c.flag_color) m.flagIndex = FLAG_COLORS.indexOf(c.flag_color);
    else if (c.flagged === true && !m.flaggedStatus()) m.flaggedStatus = true;
    if (c.flagged === false) m.flaggedStatus = false;
    if (c.bg) m.backgroundColor = c.bg;
    if (c.junk === true || c.junk === false) m.junkMailStatus = c.junk;
    res.updated++;
  } catch (e) { down(e); res.errors.push({ message: args.refs[i], error: e.message }); }
}
return res;`,
            { refs: t.refs, c: changes },
            { timeoutMs: 600_000 },
          ),
      });
    },
  });

  const destShape = {
    to_account: accountArg.describe(
      "Destination account (omit for On My Mac or a unique mailbox name)",
    ),
    to_mailbox: mailboxArg.describe("Destination mailbox path or alias"),
  };

  defineTool(env, {
    name: "move_messages",
    title: "Move messages",
    description: `Move messages to another mailbox (same or different account). Returns each message's new {account, mailbox, id} (ids change on move).${bulkNote}`,
    capability: "organize",
    input: z.object({ ...targetShape, ...destShape }),
    handler: async (a, ctx) =>
      bulk(env, ctx, a, {
        action: `move to ${a.to_mailbox}`,
        kind: "organize",
        popup: (t) =>
          `Move ${t.total} message(s) to ${a.to_account ? `${a.to_account} › ` : ""}${a.to_mailbox}?`,
        audit: () => ({ to: `${a.to_account ?? ""}:${a.to_mailbox}` }),
        run: (t) =>
          jxa(
            `${TRANSFER}
var dest = resolveMailbox(args.to_account, args.to_mailbox);
if (dest.parts) fail('Mailbox "' + args.to_mailbox + '" exists in several accounts (' + dest.parts.map(function (h) { return h.account; }).join(', ') + '); pass to_account.');
return transfer(args.refs, function () { return dest; }, false);`,
            {
              refs: t.refs,
              to_account: a.to_account ?? null,
              to_mailbox: a.to_mailbox,
            },
            { timeoutMs: 600_000 },
          ),
      }),
  });

  defineTool(env, {
    name: "copy_messages",
    title: "Copy messages",
    description: `Copy messages into another mailbox, keeping the originals. Returns the copies' refs.${bulkNote}`,
    capability: "organize",
    input: z.object({ ...targetShape, ...destShape }),
    handler: async (a, ctx) =>
      bulk(env, ctx, a, {
        action: `copy to ${a.to_mailbox}`,
        kind: "organize",
        popup: (t) =>
          `Copy ${t.total} message(s) to ${a.to_account ? `${a.to_account} › ` : ""}${a.to_mailbox}?`,
        audit: () => ({ to: `${a.to_account ?? ""}:${a.to_mailbox}` }),
        run: (t) =>
          jxa(
            `${TRANSFER}
var dest = resolveMailbox(args.to_account, args.to_mailbox);
if (dest.parts) fail('Mailbox "' + args.to_mailbox + '" exists in several accounts (' + dest.parts.map(function (h) { return h.account; }).join(', ') + '); pass to_account.');
return transfer(args.refs, function () { return dest; }, true);`,
            {
              refs: t.refs,
              to_account: a.to_account ?? null,
              to_mailbox: a.to_mailbox,
            },
            { timeoutMs: 600_000 },
          ),
      }),
  });

  defineTool(env, {
    name: "archive_messages",
    title: "Archive messages",
    description: `Move messages to their account's Archive mailbox (Archive / Archives / [Gmail]/All Mail), like Mail's Archive button.${bulkNote}`,
    capability: "organize",
    input: z.object(targetShape),
    handler: async (a, ctx) =>
      bulk(env, ctx, a, {
        action: "archive",
        kind: "organize",
        popup: (t) => `Archive ${t.total} message(s)?`,
        run: (t) =>
          jxa(
            `${TRANSFER}
return transfer(args.refs, function (g) {
  if (!g.account) fail('On My Mac messages have no Archive mailbox; use move_messages.');
  var ar = specialMailbox('archive', findAccount(g.account));
  if (!ar) fail('Account "' + g.account + '" has no Archive mailbox; create one or use move_messages.');
  return ar;
}, false);`,
            { refs: t.refs },
            { timeoutMs: 600_000 },
          ),
      }),
  });

  defineTool(env, {
    name: "set_junk",
    title: "Mark as junk / not junk",
    description: `Mark messages as junk and move them to the account's Junk mailbox (trains Mail's junk filter), or mark as not junk and move them back to the inbox.${bulkNote}`,
    capability: "organize",
    input: z.object({
      ...targetShape,
      junk: z.boolean().describe("true = junk, false = not junk"),
      move: z
        .boolean()
        .optional()
        .describe("Also move to Junk / back to Inbox (default true)"),
    }),
    handler: async (a, ctx) =>
      bulk(env, ctx, a, {
        action: a.junk ? "mark as junk" : "mark as not junk",
        kind: "organize",
        popup: (t) =>
          `Mark ${t.total} message(s) as ${a.junk ? "junk" : "not junk"}?`,
        run: (t) =>
          jxa(
            `${TRANSFER}
for (var i = 0; i < args.refs.length; i++) { try { getMsg(args.refs[i]).m.junkMailStatus = args.junk; } catch (e) { down(e); } }
if (!args.move) return { marked: args.refs.length, junk: args.junk };
return transfer(args.refs, function (g) {
  if (!g.account) fail('On My Mac messages have no Junk/Inbox mailbox.');
  var d = specialMailbox(args.junk ? 'junk' : 'inbox', findAccount(g.account));
  if (!d) fail('No ' + (args.junk ? 'Junk' : 'Inbox') + ' mailbox for ' + g.account);
  return d;
}, false);`,
            { refs: t.refs, junk: a.junk, move: a.move !== false },
            { timeoutMs: 600_000 },
          ),
      }),
  });

  defineTool(env, {
    name: "delete_messages",
    title: "Delete messages",
    description: `Move messages to their account's Trash. Messages already in Trash are left alone (Mail can't erase them by script). The user confirms in a popup.${bulkNote}`,
    capability: "delete",
    input: z.object(targetShape),
    handler: async (a, ctx) =>
      bulk(env, ctx, a, {
        action: "move to Trash",
        kind: "delete",
        popup: (t) => `Move ${t.total} message(s) to Trash?`,
        run: (t) =>
          jxa(
            `
var res = { moved_to_trash: 0, already_in_trash: 0, errors: [] }, trashOf = {}, mids = {}, gone = {};
function inTrash(g) {
  if (!g.account) return /^(Deleted Messages|Trash)$/i.test(g.mailbox);
  if (!(g.account in trashOf)) { var t = specialMailbox('trash', Mail.accounts.byName(g.account)); trashOf[g.account] = t ? t.path : null; }
  return trashOf[g.account] === g.mailbox;
}
var doneRefs = {};
for (var i = 0; i < args.refs.length; i++) {
  // The same Gmail email passed twice (e.g. INBOX and All Mail, same id): handled once.
  var rk = (args.refs[i].account || '') + '\u0000' + args.refs[i].id;
  if (doneRefs[rk]) { res.moved_to_trash++; continue; }
  try {
    var g = getMsg(args.refs[i]);
    if (inTrash(g)) { res.already_in_trash++; continue; }
    var mid = safe(function () { return g.m.messageId(); }), gid = g.m.id();
    if (g.account && (gone[g.account] || []).indexOf(gid) >= 0) { res.moved_to_trash++; continue; } // same Gmail message via another label
    Mail.delete(g.m); res.moved_to_trash++; doneRefs[rk] = 1;
    if (g.account) (gone[g.account] = gone[g.account] || []).push(gid);
    if (mid && g.account) (mids[g.account] = mids[g.account] || []).push(mid);
  } catch (e) { down(e); res.errors.push({ message: args.refs[i], error: e.message }); }
}
// Gmail: also remove other server copies of the same emails (labels, old draft versions).
var extra = 0;
for (var an in mids) extra += removeOtherCopies(an, mids[an], gone[an]);
if (extra) res.other_copies_removed = extra;
if (res.already_in_trash) res.note = 'Messages already in Trash were not erased; empty_mailbox on the Trash mailbox can erase them.';
return res;`,
            { refs: t.refs },
            { timeoutMs: 600_000 },
          ),
      }),
  });
}
