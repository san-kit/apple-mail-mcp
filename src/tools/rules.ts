import { z } from "zod";
import { applescript, jxa } from "../osa.js";
import {
  confirmGate,
  defineTool,
  type Env,
  flagColor,
  highlightColor,
  parseAddress,
} from "./util.js";

const FIELDS = {
  from: "from header",
  to: "to header",
  cc: "cc header",
  to_or_cc: "to or cc header",
  any_recipient: "any recipient",
  subject: "subject header",
  body: "message content",
  header: "header key",
  account: "account",
  every_message: "matches every message",
  is_junk: "message is junk mail",
  attachment_type: "attachment type",
  sender_is_vip: "sender is VIP",
  sender_in_contacts: "sender is in my contacts",
  sender_not_in_contacts: "sender is not in my contacts",
  sender_in_previous_recipients: "sender is in my previous recipients",
  sender_not_in_previous_recipients: "sender is not in my previous recipients",
  sender_in_group: "sender is member of group",
  sender_not_in_group: "sender is not member of group",
} as const;

const QUALIFIERS = {
  contains: "does contain value",
  does_not_contain: "does not contain value",
  begins_with: "begins with value",
  ends_with: "ends with value",
  equals: "equal to value",
  less_than: "less than value",
  greater_than: "greater than value",
  none: "none",
} as const;

const invert = (o: Record<string, string>) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [v, k]));
const FIELD_NAMES = invert(FIELDS);
const QUAL_NAMES = invert(QUALIFIERS);

const condition = z.object({
  field: z
    .enum(Object.keys(FIELDS) as [keyof typeof FIELDS])
    .describe("What to test"),
  qualifier: z
    .enum(Object.keys(QUALIFIERS) as [keyof typeof QUALIFIERS])
    .optional()
    .describe("How to compare (default contains)"),
  value: z
    .string()
    .max(1000)
    .optional()
    .describe(
      "Text to compare with (group name for *_in_group, account name for account)",
    ),
  header: z
    .string()
    .max(200)
    .optional()
    .describe("Header name when field=header, e.g. List-Id"),
});

const destination = z.object({
  account: z.string().nullable().optional(),
  mailbox: z.string(),
});

const ruleActions = {
  move_to: destination
    .nullable()
    .optional()
    .describe("Move matching messages here (null = stop moving)"),
  copy_to: destination
    .nullable()
    .optional()
    .describe("Copy matching messages here (null = stop copying)"),
  mark_read: z.boolean().optional(),
  flag: flagColor
    .nullable()
    .optional()
    .describe("Flag with this color (null = don't flag)"),
  delete: z
    .boolean()
    .optional()
    .describe("Delete matching messages (needs delete permission)"),
  color: highlightColor
    .optional()
    .describe("Color the message ('none' = no color)"),
  color_text: z
    .boolean()
    .optional()
    .describe("Color the text instead of the background"),
  forward_to: z
    .string()
    .max(320)
    .optional()
    .describe("Auto-forward to this address ('' = off; needs send permission)"),
  forward_text: z.string().max(10_000).optional(),
  redirect_to: z
    .string()
    .max(320)
    .optional()
    .describe(
      "Auto-redirect to this address ('' = off; needs send permission)",
    ),
  reply_text: z
    .string()
    .max(10_000)
    .optional()
    .describe("Auto-reply text ('' = off; needs send permission)"),
  play_sound: z.string().max(100).optional().describe("Sound name ('' = off)"),
  stop_evaluating_rules: z.boolean().optional(),
};

const APPLY = `
function applyRule(r, a) {
  if (a.match) r.allConditionsMustBeMet = a.match === 'all';
  // Only ever called with conditions on a freshly created rule: deleting a rule
  // condition through scripting crashes Mail (infinite recursion in removeFromCriteriaAtIndex).
  if (a.conditions) {
    if (r.ruleConditions.length) fail('internal: conditions can only be added to a new rule');
    for (var j = 0; j < a.conditions.length; j++) {
      var c = a.conditions[j], props = { ruleType: c.field, qualifier: c.qualifier };
      if (c.value !== undefined && c.value !== null) props.expression = c.value;
      if (c.header) props.header = c.header;
      r.ruleConditions.push(Mail.RuleCondition(props));
      // Mail ignores some properties (e.g. qualifier) given at creation: set them again.
      var added = r.ruleConditions[r.ruleConditions.length - 1];
      try { added.ruleType = c.field; } catch (e1) {}
      try { added.qualifier = c.qualifier; } catch (e2) {}
      if (props.expression !== undefined) { try { added.expression = props.expression; } catch (e3) {} }
      if (c.header) { try { added.header = c.header; } catch (e4) {} }
    }
  }
  if (a.move_to === null) r.shouldMoveMessage = false;
  else if (a.move_to) { var mv = assertPermitted(resolveMailbox(a.move_to.account, a.move_to.mailbox)); r.moveMessage = mv.mb; r.shouldMoveMessage = true; }
  if (a.copy_to === null) r.shouldCopyMessage = false;
  else if (a.copy_to) { var cp = assertPermitted(resolveMailbox(a.copy_to.account, a.copy_to.mailbox)); r.copyMessage = cp.mb; r.shouldCopyMessage = true; }
  if (a.mark_read !== undefined) r.markRead = a.mark_read;
  if (a.flag === null) r.markFlagged = false;
  else if (a.flag) { r.markFlagIndex = FLAG_COLORS.indexOf(a.flag); r.markFlagged = true; }
  if (a.delete !== undefined) r.deleteMessage = a.delete;
  if (a.color !== undefined) r.colorMessage = a.color;
  if (a.color_text !== undefined) r.highlightTextUsingColor = a.color_text;
  if (a.forward_to !== undefined) r.forwardMessage = a.forward_to;
  if (a.forward_text !== undefined) r.forwardText = a.forward_text;
  if (a.redirect_to !== undefined) r.redirectMessage = a.redirect_to;
  if (a.reply_text !== undefined) r.replyText = a.reply_text;
  if (a.play_sound !== undefined) r.playSound = a.play_sound;
  if (a.stop_evaluating_rules !== undefined) r.stopEvaluatingRules = a.stop_evaluating_rules;
  if (a.enabled !== undefined) r.enabled = a.enabled;
}
function findRule(name) {
  var names = Mail.rules.name(), i = names.indexOf(name);
  if (i < 0) for (var k = 0; k < names.length; k++) if (lc(names[k]) === lc(name)) { i = k; break; }
  if (i < 0) fail('Rule "' + name + '" not found. Rules: ' + names.join(', '));
  return Mail.rules[i];
}`;

function toMailConditions(conds?: z.infer<typeof condition>[]) {
  return conds?.map((c) => ({
    field: FIELDS[c.field],
    qualifier: QUALIFIERS[c.qualifier ?? "contains"],
    value: c.value ?? "",
    header: c.header,
  }));
}

/** Rule actions that send mail or delete it need those permissions too. */
function checkRuleActions(env: Env, a: Record<string, any>) {
  const sends = ["forward_to", "redirect_to", "reply_text"].filter(
    (k) => typeof a[k] === "string" && a[k] !== "",
  );
  if (sends.length) {
    env.policy.require(
      "send",
      `rules that ${sends.map((k) => k.replace("_to", "").replace("_text", "")).join("/")} mail`,
    );
    for (const k of ["forward_to", "redirect_to"])
      if (a[k]) env.policy.checkRecipients([parseAddress(a[k]).address]);
  }
  if (a.delete === true)
    env.policy.require("delete", "rules that delete messages");
}

/** Compact, content-free summary for the audit log. */
function ruleShort(a: Record<string, any>) {
  const parts = [] as string[];
  if (a.new_name && a.new_name !== a.name) parts.push("renamed");
  if (a.enabled !== undefined) parts.push(a.enabled ? "enabled" : "disabled");
  if (a.conditions) parts.push(`${a.conditions.length} condition(s), match ${a.match ?? "all"}`);
  for (const k of ["move_to", "copy_to"])
    if (a[k]) parts.push(`${k.replace("_", " ")} ${a[k].account ? `${a[k].account} › ` : ""}${a[k].mailbox}`);
  for (const k of ["forward_to", "redirect_to"]) if (a[k]) parts.push(`${k.replace("_to", "")} to ${a[k]}`);
  if (a.reply_text) parts.push("auto-reply");
  if (a.delete) parts.push("delete");
  if (a.flag) parts.push(`flag ${a.flag}`);
  return parts.join("; ");
}

/** Everything a rule popup must show: the user approves exactly this (and the approval is bound to it). */
function ruleSummary(a: Record<string, any>): string {
  const lines: string[] = [];
  const dest = (d: any) => `${d.account ? `${d.account} › ` : ""}${d.mailbox}`;
  if (a.new_name && a.new_name !== a.name) lines.push(`Rename to "${a.new_name}"`);
  if (a.enabled !== undefined) lines.push(a.enabled ? "Enabled" : "Disabled");
  if (a.conditions?.length) {
    lines.push(`When ${a.match === "any" ? "any" : "all"} of these match:`);
    for (const c of a.conditions)
      lines.push(
        `  • ${c.field === "header" ? `header "${c.header ?? ""}"` : String(c.field).replace(/_/g, " ")}${c.value ? ` ${String(c.qualifier ?? "contains").replace(/_/g, " ")} "${c.value}"` : ""}`,
      );
  } else if (a.match) lines.push(`Match ${a.match} conditions`);
  if (a.move_to === null) lines.push("Stop moving messages");
  else if (a.move_to) lines.push(`Move to ${dest(a.move_to)}`);
  if (a.copy_to === null) lines.push("Stop copying messages");
  else if (a.copy_to) lines.push(`Copy to ${dest(a.copy_to)}`);
  if (a.mark_read !== undefined) lines.push(a.mark_read ? "Mark as read" : "Don't mark as read");
  if (a.flag === null) lines.push("Don't flag");
  else if (a.flag) lines.push(`Flag ${a.flag}`);
  if (a.color !== undefined) lines.push(`Color ${a.color}${a.color_text ? " (text)" : ""}`);
  if (a.delete !== undefined) lines.push(a.delete ? "DELETE matching messages" : "Don't delete");
  for (const [k, label] of [
    ["forward_to", "Forward to"],
    ["redirect_to", "Redirect to"],
  ] as const)
    if (a[k] !== undefined) lines.push(a[k] ? `${label} ${a[k]}` : `Stop: ${label.toLowerCase()}`);
  if (a.forward_text !== undefined) lines.push(`Forward note: ${String(a.forward_text).slice(0, 200)}`);
  if (a.reply_text !== undefined)
    lines.push(a.reply_text ? `Auto-reply: ${String(a.reply_text).slice(0, 300)}` : "Stop auto-replying");
  if (a.play_sound !== undefined) lines.push(a.play_sound ? `Play sound ${a.play_sound}` : "No sound");
  if (a.stop_evaluating_rules !== undefined)
    lines.push(a.stop_evaluating_rules ? "Stop evaluating other rules" : "Continue with other rules");
  return lines.join("\n");
}

export function registerRuleTools(env: Env) {
  defineTool(env, {
    name: "list_rules",
    title: "List Mail rules",
    description:
      "All Mail rules in order, with conditions, actions and enabled state.",
    capability: "read",
    global: true,
    input: z.object({}),
    handler: async () => {
      const rules = await jxa<any[]>(
        `
var rs = safe(function () { return Mail.rules(); }, []), out = [];
function dest(fn) { return safe(function () { var mb = fn(); if (!mb) return null; var a = mbAccountName(mb); return { account: a, mailbox: mailboxPath(mb, a !== null) }; }); }
for (var i = 0; i < rs.length; i++) {
  var r = rs[i], o = { name: safe(function () { return r.name(); }), enabled: safe(function () { return r.enabled(); }), match: safe(function () { return r.allConditionsMustBeMet(); }) ? 'all' : 'any' };
  o.conditions = safe(function () { return r.ruleConditions(); }, []).map(function (c) {
    var x = { field: safe(function () { return c.ruleType(); }), qualifier: safe(function () { return c.qualifier(); }), value: safe(function () { return c.expression(); }, '') };
    var h = safe(function () { return c.header(); }, ''); if (h) x.header = h;
    return x;
  });
  var act = {};
  if (safe(function () { return r.shouldMoveMessage(); })) act.move_to = dest(function () { return r.moveMessage(); });
  if (safe(function () { return r.shouldCopyMessage(); })) act.copy_to = dest(function () { return r.copyMessage(); });
  if (safe(function () { return r.markRead(); })) act.mark_read = true;
  if (safe(function () { return r.markFlagged(); })) act.flag = FLAG_COLORS[safe(function () { return r.markFlagIndex(); }, 0)] || 'red';
  if (safe(function () { return r.deleteMessage(); })) act.delete = true;
  var col = safe(function () { return r.colorMessage(); }); if (col && col !== 'none') { act.color = col; act.color_text = safe(function () { return r.highlightTextUsingColor(); }); }
  ['forwardMessage:forward_to', 'forwardText:forward_text', 'redirectMessage:redirect_to', 'replyText:reply_text', 'playSound:play_sound'].forEach(function (p) {
    var kv = p.split(':'), v = safe(function () { return r[kv[0]](); }, ''); if (v) act[kv[1]] = v;
  });
  var scr = safe(function () { return r.runScript(); }); if (scr) act.run_script = String(scr);
  if (safe(function () { return r.stopEvaluatingRules(); })) act.stop_evaluating_rules = true;
  o.actions = act;
  out.push(o);
}
return out;`,
      );
      for (const r of rules)
        for (const c of r.conditions) {
          c.field = FIELD_NAMES[c.field] ?? c.field;
          c.qualifier = QUAL_NAMES[c.qualifier] ?? c.qualifier;
        }
      return { data: { rules } };
    },
  });

}
