import { existsSync, statSync } from "node:fs";
import { z } from "zod";
import { expandHome } from "../config.js";
import { jxa } from "../osa.js";
import { sensitiveReason } from "../paths.js";
import {
  accountArg,
  confirmGate,
  defineTool,
  type Env,
  mailboxArg,
} from "./util.js";


export function registerMailboxTools(env: Env) {
  defineTool(env, {
    name: "list_mailboxes",
    title: "List mailboxes",
    description:
      "Mailbox tree of every permitted account (or one) and On My Mac, with unread/total counts and which mailbox is each account's inbox/sent/drafts/trash/junk/archive. Paths use '/' for nesting.",
    capability: "read",
    input: z.object({
      account: accountArg,
      counts: z
        .boolean()
        .optional()
        .describe(
          "Include total message counts (default true; slower with many mailboxes)",
        ),
      only_unread: z
        .boolean()
        .optional()
        .describe("Only mailboxes with unread messages"),
    }),
    handler: async ({ account, counts, only_unread }) => ({
      data: await jxa(
        `
function describe(acct) {
  var paths = scopePaths(acct), scope = acct || Mail, out = [];
  for (var i = 0; i < paths.length; i++) {
    var mb = scope.mailboxes.byName(paths[i]), o = { path: paths[i] };
    if (addressScoped()) { var c = mailboxCounts(mb); o.unread = c.unread; if (args.counts) o.total = c.total; }
    else { o.unread = safe(function () { return mb.unreadCount(); }, 0); if (args.counts) o.total = safe(function () { return mb.messages.length; }, null); }
    if (args.onlyUnread && !o.unread) continue;
    out.push(o);
  }
  out.sort(function (a, b) { return a.path < b.path ? -1 : a.path > b.path ? 1 : 0; });
  return out;
}
var names = args.account ? [findAccount(args.account).name()] : allowedAccountNames(), res = [];
for (var i = 0; i < names.length; i++) {
  var a = Mail.accounts.byName(names[i]), special = {};
  ['inbox', 'sent', 'drafts', 'trash', 'junk', 'archive'].forEach(function (k) { var s = specialMailbox(k, a); if (s && mailboxPermitted(names[i], s.path)) special[k] = s.path; });
  var mbs = describe(a);
  res.push({ account: names[i], enabled: safe(function () { return a.enabled(); }), special: special, unread_total: mbs.reduce(function (n, m) { return n + (m.unread || 0); }, 0), mailboxes: mbs });
}
var out = { accounts: res };
if (!args.account && localPermitted()) out.on_my_mac = describe(null);
return out;`,
        {
          account: account ?? null,
          counts: counts !== false,
          onlyUnread: !!only_unread,
        },
      ),
    }),
  });

}
