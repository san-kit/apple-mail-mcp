import { z } from "zod";
import { jxa } from "../osa.js";
import { accountArg, defineTool, type Env, supportsPopups } from "./util.js";

// snake_case field -> Mail scripting property. Passwords are never read or written.
const ACCOUNT_FIELDS: Record<string, string> = {
  enabled: "enabled",
  full_name: "fullName",
  email_addresses: "emailAddresses",
  include_when_getting_new_mail: "includeWhenGettingNewMail",
  move_deleted_messages_to_trash: "moveDeletedMessagesToTrash",
  empty_trash_frequency: "emptyTrashFrequency",
  empty_junk_messages_frequency: "emptyJunkMessagesFrequency",
  empty_sent_messages_frequency: "emptySentMessagesFrequency",
  empty_trash_on_quit: "emptyTrashOnQuit",
  empty_junk_messages_on_quit: "emptyJunkMessagesOnQuit",
  empty_sent_messages_on_quit: "emptySentMessagesOnQuit",
  store_drafts_on_server: "storeDraftsOnServer",
  store_sent_messages_on_server: "storeSentMessagesOnServer",
  store_junk_mail_on_server: "storeJunkMailOnServer",
  store_deleted_messages_on_server: "storeDeletedMessagesOnServer",
  message_caching: "messageCaching",
  compact_mailboxes_when_closing: "compactMailboxesWhenClosing",
  big_message_warning_size: "bigMessageWarningSize",
  delayed_message_deletion_interval: "delayedMessageDeletionInterval",
  delete_mail_on_server: "deleteMailOnServer",
  delete_messages_when_moved_from_inbox: "deleteMessagesWhenMovedFromInbox",
};

/** Settings that only exist for IMAP-type accounts (incl. iCloud) / POP accounts. */
const IMAP_ONLY = ["message_caching", "compact_mailboxes_when_closing", "store_drafts_on_server", "store_sent_messages_on_server", "store_junk_mail_on_server", "store_deleted_messages_on_server"];
const POP_ONLY = ["big_message_warning_size", "delayed_message_deletion_interval", "delete_mail_on_server", "delete_messages_when_moved_from_inbox"];

const READ_ONLY_ACCOUNT_FIELDS: Record<string, string> = {
  id: "id",
  account_type: "accountType",
  user_name: "userName",
  server_name: "serverName",
  port: "port",
  uses_ssl: "usesSsl",
  authentication: "authentication",
};

const SETTINGS: Record<string, string> = {
  always_bcc_myself: "alwaysBccMyself",
  always_cc_myself: "alwaysCcMyself",
  check_spelling_while_typing: "checkSpellingWhileTyping",
  choose_signature_when_composing: "chooseSignatureWhenComposing",
  color_quoted_text: "colorQuotedText",
  default_message_format: "defaultMessageFormat",
  download_html_attachments: "downloadHtmlAttachments",
  expand_group_addresses: "expandGroupAddresses",
  fetch_interval: "fetchInterval",
  fetches_automatically: "fetchesAutomatically",
  fixed_width_font: "fixedWidthFont",
  fixed_width_font_size: "fixedWidthFontSize",
  highlight_selected_conversation: "highlightSelectedConversation",
  include_all_original_message_text: "includeAllOriginalMessageText",
  level_one_quoting_color: "levelOneQuotingColor",
  level_two_quoting_color: "levelTwoQuotingColor",
  level_three_quoting_color: "levelThreeQuotingColor",
  message_font: "messageFont",
  message_font_size: "messageFontSize",
  message_list_font: "messageListFont",
  message_list_font_size: "messageListFontSize",
  new_mail_sound: "newMailSound",
  quote_original_message: "quoteOriginalMessage",
  same_reply_format: "sameReplyFormat",
  selected_signature: "selectedSignature",
  should_play_other_mail_sounds: "shouldPlayOtherMailSounds",
  use_address_completion: "useAddressCompletion",
  use_fixed_width_font: "useFixedWidthFont",
  header_detail: "headerDetail",
};

const quoting = z.enum([
  "blue",
  "green",
  "orange",
  "other",
  "purple",
  "red",
  "yellow",
]);

export function registerAccountTools(env: Env) {
  defineTool(env, {
    name: "get_access_policy",
    title: "What this server may do",
    description:
      "The access rules this Apple Mail server runs with: mode, allowed/blocked actions, visible accounts and mailboxes, allowed recipients, confirmation popups, file folders. Check it before promising the user an action, and to explain why something is blocked.",
    capability: "read",
    input: z.object({}),
    handler: async (_a, ctx) => {
      const d = env.policy.describe() as Record<string, unknown>;
      d.client_supports_popups = supportsPopups(env, ctx);
      const visible = await jxa<{ accounts: string[]; local: boolean }>(
        `return { accounts: allowedAccountNames(), local: localPermitted() };`,
      );
      d.visible_accounts = visible.accounts;
      d.on_my_mac_visible = visible.local;
      const entries = env.policy.cfg.accounts?.filter(
        (a) => !/^(on my mac|local)$/i.test(a),
      );
      if (entries?.length && !visible.accounts.length)
        d.warnings = [
          ...((d.warnings as string[] | undefined) ?? []),
          "None of APPLE_MAIL_ACCOUNTS matched an account in Mail.",
        ];
      return { data: d };
    },
  });

  defineTool(env, {
    name: "list_accounts",
    title: "List Mail accounts",
    description:
      "Accounts this server may access, with email addresses (aliases), type, enabled state, server settings (never passwords), outgoing SMTP server and inbox unread count. Call this first to learn account names.",
    capability: "read",
    input: z.object({}),
    handler: async () => ({
      data: await jxa(
        `
var names = allowedAccountNames(), out = [], smtpUsed = {};
for (var i = 0; i < names.length; i++) {
  var a = Mail.accounts.byName(names[i]), o = { name: names[i] }, k;
  for (k in args.ro) o[k] = safe(function () { return a[args.ro[k]](); });
  for (k in args.rw) {
    if (args.imapOnly.indexOf(k) >= 0 && o.account_type !== 'imap' && o.account_type !== 'iCloud') continue;
    if (args.popOnly.indexOf(k) >= 0 && o.account_type !== 'pop') continue;
    o[k] = safe(function () { return a[args.rw[k]](); });
  }
  if (addressScoped()) {
    o.email_addresses = (o.email_addresses || []).filter(addrPermitted);
    if (/@/.test(o.user_name || '') && !addrPermitted(o.user_name)) o.user_name = null; // don't reveal a hidden address
  }
  o.smtp_server = safe(function () { var d = a.deliveryAccount(); return d ? d.name() : null; });
  if (o.smtp_server) smtpUsed[o.smtp_server] = 1;
  var ib = specialMailbox('inbox', a);
  if (ib && mailboxPermitted(names[i], ib.path)) { o.inbox = ib.path; o.inbox_unread = mailboxCounts(ib.mb).unread; }
  out.push(o);
}
var smtp = safe(function () { return Mail.smtpServers(); }, []).filter(function (s) { return !scoped() || smtpUsed[safe(function () { return s.name(); })]; }).map(function (s) {
  var un = safe(function () { return s.userName(); });
  if (addressScoped() && /@/.test(un || '') && !addrPermitted(un)) un = null;
  return { name: safe(function () { return s.name(); }), server_name: safe(function () { return s.serverName(); }), port: safe(function () { return s.port(); }), uses_ssl: safe(function () { return s.usesSsl(); }), user_name: un, enabled: safe(function () { return s.enabled(); }) };
});
return { accounts: out, smtp_servers: smtp, on_my_mac_mailboxes: localPermitted() ? scopePaths(null) : undefined };`,
        { ro: READ_ONLY_ACCOUNT_FIELDS, rw: ACCOUNT_FIELDS, imapOnly: IMAP_ONLY, popOnly: POP_ONLY },
      ),
    }),
  });

  defineTool(env, {
    name: "check_mail",
    title: "Check for new mail",
    description:
      "Fetch new messages now (all permitted accounts, or one). synchronize=true also runs a full sync of that account. Mail downloads folders other than the inbox (e.g. Junk, where a server may file new mail) on its own schedule, so mail filed there can take minutes to appear.",
    capability: "read",
    input: z.object({
      account: accountArg,
      synchronize: z
        .boolean()
        .optional()
        .describe("Also run a full IMAP synchronization (requires account)"),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    handler: async ({ account, synchronize }) => ({
      data: await jxa(
        `
var a = findAccount(args.account), names = a ? [a.name()] : allowedAccountNames(), unread = {};
if (args.sync && !a) fail('synchronize needs an account');
if (!a && !scoped()) Mail.checkForNewMail();
else for (var i = 0; i < names.length; i++) Mail.checkForNewMail({ for: Mail.accounts.byName(names[i]) });
if (args.sync) { if (!a) fail('synchronize needs an account'); Mail.synchronize({ with: a }); }
delay(2);
for (var j = 0; j < names.length; j++) { var ib = specialMailbox('inbox', Mail.accounts.byName(names[j])); if (ib && mailboxPermitted(names[j], ib.path)) unread[names[j]] = mailboxCounts(ib.mb).unread; }
return { checked: names, synchronized: !!args.sync, inbox_unread: unread };`,
        { account: account ?? null, sync: !!synchronize },
      ),
    }),
  });

  defineTool(env, {
    name: "update_account",
    accountWide: true,
    title: "Change account settings",
    description:
      "Change settings of a Mail account: enable/disable, sender full name, email addresses (aliases), include in Get Mail, Trash/Junk/Sent cleanup schedule, IMAP server storage, caching and compacting, POP server options, outgoing SMTP server. Only pass the fields to change.",
    capability: "settings",
    input: z.object({
      account: z.string().describe("Account name, email or id"),
      enabled: z.boolean().optional(),
      full_name: z
        .string()
        .max(200)
        .optional()
        .describe("Name shown on sent mail"),
      email_addresses: z
        .array(z.string().max(320))
        .max(50)
        .optional()
        .describe("All addresses of the account (first = default)"),
      include_when_getting_new_mail: z.boolean().optional(),
      move_deleted_messages_to_trash: z.boolean().optional(),
      empty_trash_frequency: z
        .number()
        .int()
        .optional()
        .describe(
          "Days before deleted messages are erased: 0 = never, -1 = on quit, 1, 7, 30",
        ),
      empty_junk_messages_frequency: z.number().int().optional(),
      empty_sent_messages_frequency: z.number().int().optional(),
      empty_trash_on_quit: z.boolean().optional(),
      empty_junk_messages_on_quit: z.boolean().optional(),
      empty_sent_messages_on_quit: z.boolean().optional(),
      store_drafts_on_server: z.boolean().optional().describe("IMAP only"),
      store_sent_messages_on_server: z
        .boolean()
        .optional()
        .describe("IMAP only"),
      store_junk_mail_on_server: z.boolean().optional().describe("IMAP only"),
      store_deleted_messages_on_server: z
        .boolean()
        .optional()
        .describe("IMAP only"),
      message_caching: z
        .enum([
          "do not keep copies of any messages",
          "only messages I have read",
          "all messages but omit attachments",
          "all messages and their attachments",
        ])
        .optional(),
      compact_mailboxes_when_closing: z.boolean().optional().describe("IMAP only"),
      big_message_warning_size: z
        .number()
        .int()
        .min(-1)
        .optional()
        .describe("POP only: warn before downloading messages bigger than this many KB (-1 = never)"),
      delayed_message_deletion_interval: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("POP only: days before downloaded messages are removed from the server (0 = right away)"),
      delete_mail_on_server: z.boolean().optional().describe("POP only: remove messages from the server after downloading"),
      delete_messages_when_moved_from_inbox: z.boolean().optional().describe("POP only"),
      smtp_server: z
        .string()
        .optional()
        .describe("SMTP server name from list_accounts.smtp_servers"),
    }),
    handler: async (a) => {
      const { account, smtp_server, ...rest } = a as Record<string, any>;
      // Reported back under the names the caller used (e.g. "delete_mail_on_server").
      const changes: Array<{ name: string; prop: string; value: unknown }> = [];
      for (const [k, v] of Object.entries(rest))
        if (v !== undefined && ACCOUNT_FIELDS[k])
          changes.push({ name: k, prop: ACCOUNT_FIELDS[k], value: v });
      if (!changes.length && !smtp_server)
        throw new Error("Pass at least one setting to change.");
      const data = await jxa<{ account: string; updated: string[]; errors: Record<string, string> }>(
        `
var a = findAccount(args.account), done = [], errors = {};
var type = safe(function () { return a.accountType(); }, ''), imap = type === 'imap' || type === 'iCloud';
for (var i = 0; i < args.changes.length; i++) {
  var c = args.changes[i];
  if (args.imapOnly.indexOf(c.name) >= 0 && !imap) { errors[c.name] = 'Only IMAP and iCloud accounts have this setting (this account is ' + (type || 'another type') + ').'; continue; }
  if (args.popOnly.indexOf(c.name) >= 0 && type !== 'pop') { errors[c.name] = 'Only POP accounts have this setting (this account is ' + (type || 'another type') + ').'; continue; }
  try { a[c.prop] = c.value; done.push(c.name); } catch (e) { down(e); errors[c.name] = e.message; }
}
if (args.smtp) { try { a.deliveryAccount = Mail.smtpServers.byName(args.smtp); done.push('smtp_server'); } catch (e) { down(e); errors.smtp_server = e.message; } }
return { account: a.name(), updated: done, errors: errors };`,
        { account, changes, smtp: smtp_server ?? null, imapOnly: IMAP_ONLY, popOnly: POP_ONLY },
      );
      return {
        data,
        audit: { account: data.account, fields: data.updated, refused: Object.keys(data.errors).length ? Object.keys(data.errors) : undefined },
      };
    },
  });

  defineTool(env, {
    name: "get_settings",
    title: "Get Mail preferences",
    description:
      "Apple Mail's preferences: check interval, default message format, quoting, always Cc/Bcc myself, fonts, sounds, default signature, Mail version.",
    capability: "read",
    global: true,
    input: z.object({}),
    handler: async () => ({
      data: await jxa(
        `
var o = { application_version: safe(function () { return Mail.applicationVersion(); }) };
for (var k in args.map) o[k] = safe(function () { return Mail[args.map[k]](); });
return o;`,
        { map: SETTINGS },
      ),
    }),
  });

  defineTool(env, {
    name: "update_settings",
    title: "Change Mail preferences",
    description:
      "Change Apple Mail preferences (they apply to every account). Only pass the settings to change.",
    capability: "settings",
    global: true,
    input: z.object({
      always_bcc_myself: z.boolean().optional(),
      always_cc_myself: z.boolean().optional(),
      check_spelling_while_typing: z.boolean().optional(),
      choose_signature_when_composing: z.boolean().optional(),
      color_quoted_text: z.boolean().optional(),
      default_message_format: z
        .enum(["plain format", "rich format"])
        .optional(),
      download_html_attachments: z.boolean().optional(),
      expand_group_addresses: z.boolean().optional(),
      fetch_interval: z
        .number()
        .int()
        .optional()
        .describe("Minutes between checks; -1 = automatically, 0 = manually"),
      fetches_automatically: z.boolean().optional(),
      fixed_width_font: z.string().max(100).optional(),
      fixed_width_font_size: z.number().min(6).max(72).optional(),
      highlight_selected_conversation: z.boolean().optional(),
      include_all_original_message_text: z.boolean().optional(),
      level_one_quoting_color: quoting.optional(),
      level_two_quoting_color: quoting.optional(),
      level_three_quoting_color: quoting.optional(),
      message_font: z.string().max(100).optional(),
      message_font_size: z.number().min(6).max(72).optional(),
      message_list_font: z.string().max(100).optional(),
      message_list_font_size: z.number().min(6).max(72).optional(),
      new_mail_sound: z
        .string()
        .max(100)
        .optional()
        .describe('Sound name, or "None"'),
      quote_original_message: z.boolean().optional(),
      same_reply_format: z.boolean().optional(),
      selected_signature: z
        .string()
        .max(200)
        .optional()
        .describe("Default signature name"),
      should_play_other_mail_sounds: z.boolean().optional(),
      use_address_completion: z.boolean().optional(),
      use_fixed_width_font: z.boolean().optional(),
    }),
    handler: async (a) => {
      const changes: Array<{ name: string; prop: string; value: unknown }> = [];
      for (const [k, v] of Object.entries(a as Record<string, unknown>))
        if (v !== undefined && SETTINGS[k]) changes.push({ name: k, prop: SETTINGS[k], value: v });
      if (!changes.length)
        throw new Error("Pass at least one setting to change.");
      const data = await jxa<{ updated: string[]; errors: Record<string, string> }>(
        `
var done = [], errors = {};
for (var i = 0; i < args.changes.length; i++) { var c = args.changes[i]; try { Mail[c.prop] = c.value; done.push(c.name); } catch (e) { down(e); errors[c.name] = e.message; } }
return { updated: done, errors: errors };`,
        { changes },
      );
      return {
        data,
        audit: { fields: data.updated, refused: Object.keys(data.errors).length ? Object.keys(data.errors) : undefined },
      };
    },
  });
}
