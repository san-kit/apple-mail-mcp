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

  defineTool(env, {
    name: "create_mailbox",
    title: "Create mailbox",
    description:
      "Create a mailbox (folder) in an account, or under On My Mac when account is omitted. 'Parent/Child' creates a nested mailbox (the parent is created if missing).",
    capability: "organize",
    input: z.object({
      account: accountArg,
      path: z
        .string()
        .min(1)
        .max(500)
        .describe('New mailbox path, e.g. "Receipts" or "Clients/Acme"'),
    }),
    handler: async ({ account, path }) => {
      if (/[\u0000-\u001f]/.test(path))
        throw new Error("Mailbox names cannot contain control characters.");
      const data = await jxa<{
        created: boolean;
        account: string | null;
        path: string;
      }>(
        `
var a = findAccount(args.account), p = args.path.replace(/^\\/+|\\/+$/g, ''), an = a ? a.name() : null;
if (!mailboxPermitted(an, p)) fail('Creating "' + p + '" is outside the mailboxes this server may access.');
var scope = a || Mail;
if (exists(scope.mailboxes.byName(p))) fail('Mailbox "' + p + '" already exists.');
if (a) Mail.make({ new: 'mailbox', withProperties: { name: p }, at: a });
else Mail.make({ new: 'mailbox', withProperties: { name: p } });
for (var i = 0; i < 20 && !exists(scope.mailboxes.byName(p)); i++) delay(0.3);
var out = { created: exists(scope.mailboxes.byName(p)), account: an, path: p };
if (a && FOLDER_SYNC_RISK.indexOf(String(safe(function () { return a.accountType(); }, ''))) >= 0) out.note = FOLDER_NOTE;
return out;`,
        { account: account ?? null, path },
      );
      return { data, audit: { account: data.account, mailbox: data.path } };
    },
  });

  defineTool(env, {
    name: "rename_mailbox",
    accountWide: true,
    title: "Rename mailbox",
    description:
      "Rename a mailbox (its last path component). Messages stay in it.",
    capability: "organize",
    input: z.object({
      account: accountArg,
      mailbox: mailboxArg,
      new_name: z.string().min(1).max(200).describe("New name (no '/')"),
    }),
    handler: async ({ account, mailbox, new_name }) => {
      if (/[/\u0000-\u001f]/.test(new_name))
        throw new Error("new_name must not contain '/' or control characters.");
      const data = await jxa<{
        account: string | null;
        old_path: string;
        new_path: string;
      }>(
        `
var r = resolveMailbox(args.account, args.mailbox);
if (r.unified) fail('Cannot rename a unified mailbox.');
if (addressScoped()) fail('Mailboxes are shared by all addresses of the account; renaming is not available while access is limited to certain addresses.');
assertPermitted(r);
var np = r.path.split('/').slice(0, -1).concat([args.name]).join('/');
if (!mailboxPermitted(r.account, np)) fail('The new name would move it outside the mailboxes this server may access.');
if (exists((r.account ? Mail.accounts.byName(r.account) : Mail).mailboxes.byName(np))) fail('A mailbox named "' + np + '" already exists' + (r.account ? ' in ' + r.account : '') + '; pick another name.');
r.mb.name = args.name;
var out = { account: r.account, old_path: r.path, new_path: np };
if (r.account && FOLDER_SYNC_RISK.indexOf(String(safe(function () { return Mail.accounts.byName(r.account).accountType(); }, ''))) >= 0) {
  // Outlook can undo a scripted rename a few seconds later: watch for it.
  var acct = Mail.accounts.byName(r.account);
  for (var i = 0; i < 6; i++) {
    delay(1);
    if (!exists(acct.mailboxes.byName(np)) && exists(acct.mailboxes.byName(r.path))) fail('The server undid the rename: the mailbox is still called "' + r.path + '". Outlook/Exchange accounts may not accept renames by script; rename it in Mail or on the web.');
  }
  out.note = FOLDER_NOTE;
}
return out;`,
        { account: account ?? null, mailbox, name: new_name },
      );
      return {
        data,
        audit: {
          account: data.account,
          mailbox: data.old_path,
          new_path: data.new_path,
        },
      };
    },
  });

  defineTool(env, {
    name: "import_mailbox",
    title: "Import mailbox",
    description:
      "Import an Apple Mail .mbox folder or standard mbox file into On My Mac › Import.",
    capability: "settings",
    global: true,
    input: z.object({
      path: z.string().describe("Path to the .mbox file/folder (~ allowed)"),
    }),
    handler: async ({ path }) => {
      const p = expandHome(path);
      if (!existsSync(p)) throw new Error(`File not found: ${p}`);
      const why = sensitiveReason(p);
      if (why) throw new Error(`Refusing to import ${p}: it is ${why}.`);
      if (!statSync(p).isDirectory() && !statSync(p).isFile())
        throw new Error(`${p} is not a file or folder`);
      await jxa(`Mail.importMailMailbox({ at: Path(args.p) }); return true;`, {
        p,
      });
      return {
        data: {
          imported: p,
          note: "Mail imports in the background into On My Mac › Import; check list_mailboxes shortly.",
        },
        audit: { path: p },
      };
    },
  });
}
