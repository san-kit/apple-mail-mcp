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

}
