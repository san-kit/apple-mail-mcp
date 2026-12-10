import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { encodeRuns, markdownToRich, type RichText } from "../markdown.js";
import { applescript, jxa, MailError } from "../osa.js";
import { checkAttachment, safeFileName, writeNewFile } from "../paths.js";
import { extractAttachments } from "./attachments.js";
import { type MsgRef, textsOf } from "./text.js";
import {
  addressList,
  allAddresses,
  confirmGate,
  defineTool,
  type Env,
  messageRef,
  parseAddress,
  type Recipient,
  recipients,
} from "./util.js";

/*
 * Window policy: every email is built in a normal compose window that the server
 * closes right away: "draft" saves and closes it, "send" sends it (Mail closes it).
 * On screen this is the same brief flash Mail shows for any scripted email.
 *
 * Never create compose messages with visible:false: Mail keeps those alive until it
 * quits and they keep re-saving themselves into Drafts.
 *
 * Only action "open" leaves the window for the user (as does redirect, which Mail
 * can only do with a window). Mail's own reply/forward commands always leave a
 * window open, so replies and forwards are assembled by the server (recipients,
 * Re:/Fwd: subject, quote, attachments).
 */

const TMP_ROOT = join(tmpdir(), "apple-mail-mcp");

type Action = "open" | "draft" | "send";
type Rcpt = { to: Recipient[]; cc: Recipient[]; bcc: Recipient[] };

/** The real address of a "Name <addr>" / "addr" recipient string (never one inside the name). */
const realAddress = (s: string) => (s.match(/<([^>]+)>/)?.[1] ?? s).trim().toLowerCase();

/**
 * Write a message's attachments to a private temp folder so they can be re-attached.
 * The caller removes `dir` once Mail has its own copy (after save/send); folders left
 * behind by open compose windows are cleared after an hour.
 */
async function stageAttachments(message: unknown): Promise<{ files: string[]; dir: string | null }> {
  try {
    for (const d of readdirSync(TMP_ROOT)) {
      const p = join(TMP_ROOT, d);
      if (Date.now() - statSync(p).mtimeMs > 3_600_000)
        rmSync(p, { recursive: true, force: true });
    }
  } catch {
    /* first run */
  }
  const atts = await extractAttachments(message);
  // Mail may list attachments it hasn't put into the source yet (partly downloaded,
  // or just moved): ask Mail to save those itself so forwards never lose them.
  const listed = await jxa<string[]>(
    `return safe(function () { return getMsg(args.message).m.mailAttachments.name(); }, []);`,
    { message },
  );
  const parsed = new Set(atts.map((a) => (a.filename ?? "").toLowerCase()));
  const missing = listed.filter((n) => n && !parsed.has(n.toLowerCase()));
  if (!atts.length && !missing.length) return { files: [], dir: null };
  const dir = join(TMP_ROOT, randomUUID());
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const files = atts.map((att, i) =>
    writeNewFile(
      dir,
      safeFileName(att.filename ?? "", `attachment-${i + 1}`),
      att.content,
    ),
  );
  if (missing.length) {
    const targets = missing.map((n, i) => ({
      name: n,
      path: join(dir, safeFileName(n, `attachment-${atts.length + i + 1}`)),
    }));
    const saved = await jxa<Array<{ path: string; ok: boolean }>>(
      `var m = getMsg(args.message).m, atts = safe(function () { return m.mailAttachments(); }, []), out = [];
for (var i = 0; i < args.targets.length; i++) {
  var t = args.targets[i], ok = false;
  for (var j = 0; j < atts.length && !ok; j++) if (lc(atts[j].name()) === lc(t.name)) { try { Mail.save(atts[j], { in: Path(t.path) }); ok = true; } catch (e) { down(e); } }
  out.push({ path: t.path, ok: ok });
}
return out;`,
      { message, targets },
      { timeoutMs: 300_000 },
    );
    for (const s of saved) if (s.ok && existsSync(s.path)) files.push(s.path);
  }
  return { files, dir };
}

const STYLE = `on run argv
  set oid to (item 1 of argv) as integer
  set AppleScript's text item delimiters to "|"
  tell application "Mail"
    set m to outgoing message id oid
    repeat with i from 2 to count of argv
      set parts to text items of (item i of argv)
      set s to (item 1 of parts) as integer
      set e to (item 2 of parts) as integer
      if item 3 of parts is not "" then set font of characters s thru e of content of m to (item 3 of parts)
      if item 4 of parts is not "" then set size of characters s thru e of content of m to ((item 4 of parts) as integer)
      if item 5 of parts is not "" then set color of characters s thru e of content of m to {(item 5 of parts) as integer, (item 6 of parts) as integer, (item 7 of parts) as integer}
    end repeat
  end tell
  return "ok"
end run`;

function prepareBody(
  body: string | undefined,
  format: "markdown" | "plain" | undefined,
): RichText {
  const b = body ?? "";
  return format === "plain" ? { text: b, runs: [] } : markdownToRich(b);
}

async function applyStyles(
  outgoingId: number,
  rich: RichText,
): Promise<string | undefined> {
  if (!rich.runs.length) return undefined;
  try {
    for (let i = 0; i < rich.runs.length; i += 400)
      await applescript(STYLE, [
        String(outgoingId),
        ...encodeRuns(rich.runs.slice(i, i + 400)),
      ]);
    return undefined;
  } catch (e) {
    return `Formatting could not be fully applied (${(e as Error).message.slice(0, 120)}); the text is intact.`;
  }
}

/** Field / record separators for passing recipients and paths to AppleScript as plain text. */
const US = "\u001f";
const RS = "\u001e";

/**
 * Build, format and finish an email in ONE AppleScript run, so Mail's window exists
 * for as short a time as possible (it flashes briefly; that can't be avoided).
 * All data arrives as argv (never spliced into code); a large body via a private file.
 * argv: subject, body, bodyFile, sender, recipients, attachments, signature, action,
 * attachment wait (s), then style runs "start|end|font|size|r|g|b".
 */
const COMPOSE = `on split(t, d)
  set AppleScript's text item delimiters to d
  set parts to text items of t
  set AppleScript's text item delimiters to ""
  return parts
end split

on run argv
  set subj to item 1 of argv
  set body to item 2 of argv
  if item 3 of argv is not "" then set body to read (POSIX file (item 3 of argv)) as «class utf8»
  set snd to item 4 of argv
  set rcptText to item 5 of argv
  set attText to item 6 of argv
  set sig to item 7 of argv
  set act to item 8 of argv
  set waitSecs to (item 9 of argv) as real
  set RS to character id 30
  set US to character id 31
  set styleFails to 0
  -- File references must be made outside the Mail block (inside it, Mail tries to resolve them).
  set fileRefs to {}
  if attText is not "" then
    repeat with ap in my split(attText, RS)
      set end of fileRefs to (POSIX file (contents of ap))
    end repeat
  end if
  tell application "Mail"
    set m to make new outgoing message with properties {subject:subj, content:body, visible:true}
    try
      if snd is not "" then set sender of m to snd
      if rcptText is not "" then
        repeat with rec in my split(rcptText, RS)
          set f to my split(contents of rec, US)
          set k to item 1 of f
          set nm to item 2 of f
          set ad to item 3 of f
          if k is "to" then
            if nm is "" then
              make new to recipient at end of to recipients of m with properties {address:ad}
            else
              make new to recipient at end of to recipients of m with properties {name:nm, address:ad}
            end if
          else if k is "cc" then
            if nm is "" then
              make new cc recipient at end of cc recipients of m with properties {address:ad}
            else
              make new cc recipient at end of cc recipients of m with properties {name:nm, address:ad}
            end if
          else
            if nm is "" then
              make new bcc recipient at end of bcc recipients of m with properties {address:ad}
            else
              make new bcc recipient at end of bcc recipients of m with properties {name:nm, address:ad}
            end if
          end if
        end repeat
      end if
      repeat with i from 10 to count of argv
        try
          set p to my split(item i of argv, "|")
          set s to (item 1 of p) as integer
          set e to (item 2 of p) as integer
          if item 3 of p is not "" then set font of characters s thru e of content of m to (item 3 of p)
          if item 4 of p is not "" then set size of characters s thru e of content of m to ((item 4 of p) as integer)
          if item 5 of p is not "" then set color of characters s thru e of content of m to {(item 5 of p) as integer, (item 6 of p) as integer, (item 7 of p) as integer}
        on error
          set styleFails to styleFails + 1
        end try
      end repeat
      if sig is not "" then set message signature of m to signature sig
      if (count of fileRefs) > 0 then
        repeat with fileRef in fileRefs
          set fileRef to contents of fileRef
          try
            tell content of m to make new attachment with properties {file name:fileRef} at after last paragraph
          on error
            tell content of m to make new attachment with properties {file name:fileRef}
          end try
        end repeat
        delay waitSecs
      end if
      set oid to id of m
      if act is "draft" then
        save m
        close m saving no
        set outcome to "saved_to_drafts"
      else if act is "send" then
        if (send m) then
          set outcome to "sent"
        else
          set outcome to "send_failed"
        end if
      else
        activate
        set outcome to "open_in_compose_window"
      end if
      return (oid as text) & "|" & outcome & "|" & styleFails
    on error errMsg number errNum
      try
        close m saving no
      end try
      error errMsg number errNum
    end try
  end tell
end run`;

/** Recipients as "Name <addr>" / "addr", like Mail shows them. */
const show = (l: Recipient[]) =>
  l.map((r) => (r.name ? `${r.name} <${r.address}>` : r.address));

/** Unique, lower-cased, sorted addresses joined: how a saved draft is recognised. */
export const addressKey = (addrs: string[]) =>
  [...new Set(addrs.map((a) => a.toLowerCase()))].sort().join(",");

/** Create + format + attach + save/send/open in one go, then find the saved draft. */
async function composeAndFinish(
  p: {
    subject: string;
    rich: RichText;
    sender: string | null;
    rcpt: Rcpt;
    signature?: string | null;
    attachments: string[];
    /** Temp folder holding staged attachments: removed once Mail has saved or sent the email. */
    tempDir?: string | null;
  },
  action: Action,
  t0: number,
  extra: { note?: string; data?: Record<string, unknown> } = {},
) {
  const clean = (s: string) => s.replace(/[\u001e\u001f\r\n]/g, " ").trim();
  const rcptText = (["to", "cc", "bcc"] as const)
    .flatMap((k) =>
      p.rcpt[k].map((r) => [k, clean(r.name ?? ""), r.address].join(US)),
    )
    .join(RS);
  // Over ~100 KB the body goes through a private file (argv has a size limit).
  let bodyFile = "";
  if (Buffer.byteLength(p.rich.text) > 100_000) {
    const dir = join(TMP_ROOT, randomUUID());
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    bodyFile = writeNewFile(dir, "body.txt", p.rich.text);
  }
  const runs = encodeRuns(p.rich.runs.slice(0, 3000));
  let out: string;
  try {
    out = await applescript(
      COMPOSE,
      [
        p.subject,
        bodyFile ? "" : p.rich.text,
        bodyFile,
        p.sender ?? "",
        rcptText,
        p.attachments.join(RS),
        p.signature ?? "",
        action,
        String(
          p.attachments.length
            ? Math.min(5, 0.5 + p.attachments.length * 0.5)
            : 0,
        ),
        ...runs,
      ],
      180_000,
    );
  } finally {
    if (bodyFile) rmSync(dirname(bodyFile), { recursive: true, force: true });
    // An open window still uses the staged files; after save/send Mail has its own copy.
    if (p.tempDir && action !== "open") rmSync(p.tempDir, { recursive: true, force: true });
  }
  const [idText, status, failsText] = out.split("|");
  if (!["saved_to_drafts", "sent", "send_failed", "open_in_compose_window"].includes(status))
    throw new MailError(`Unexpected result from Mail while writing the email: ${out.slice(0, 200)}`);
  const fails = Number(failsText) || 0;
  const data: Record<string, any> = {
    subject: p.subject,
    from: p.sender ?? "(Mail's default account)",
    to: show(p.rcpt.to),
    cc: show(p.rcpt.cc),
    bcc: show(p.rcpt.bcc),
    attachments: p.attachments.length,
    status,
  };
  if (status === "open_in_compose_window") data.outgoing_id = Number(idText);
  if (status === "saved_to_drafts") {
    const s = await jxa<{ draft: unknown; duplicates_removed?: number }>(
      `return settleDraft(args.subject, args.t0, args.want);`,
      { subject: p.subject, t0, want: addressKey(allAddresses(p.rcpt)) },
      { timeoutMs: 120_000 },
    );
    if (s.draft) data.draft = s.draft;
    if (s.duplicates_removed) data.duplicates_removed = s.duplicates_removed;
  }
  Object.assign(data, extra.data);
  const styleNote =
    fails || p.rich.runs.length > 3000
      ? "Some formatting could not be applied; the text is intact."
      : undefined;
  return {
    data,
    note: [extra.note, styleNote].filter(Boolean).join(" ") || undefined,
    audit: {
      action,
      recipients:
        action === "send" ? allAddresses(p.rcpt) : allAddresses(p.rcpt).length,
      status,
    },
  };
}

async function finishOutgoing(id: number, action: Action, t0: number) {
  return jxa<Record<string, any>>(
    `return finish(outgoingById(args.id), args.action, args.t0);`,
    { id, action, t0 },
    { timeoutMs: 120_000 },
  );
}

function preview(
  p: {
    from?: string | null;
    rcpt: Rcpt;
    subject?: string;
    body?: string;
    attachments?: string[];
  },
  verb = "Send this email?",
) {
  const fmt = (l: Recipient[]) =>
    l.map((r) => (r.name ? `${r.name} <${r.address}>` : r.address)).join(", ");
  const lines = [
    verb,
    `From: ${p.from || "(Mail's default account)"}`,
    p.rcpt.to.length ? `To: ${fmt(p.rcpt.to)}` : "",
    p.rcpt.cc.length ? `Cc: ${fmt(p.rcpt.cc)}` : "",
    p.rcpt.bcc.length ? `Bcc: ${fmt(p.rcpt.bcc)}` : "",
    `Subject: ${p.subject ?? ""}`,
    p.attachments?.length
      ? `Attachments: ${p.attachments.map((x) => basename(x)).join(", ")}`
      : "",
    "",
    (p.body ?? "").slice(0, 700) + ((p.body ?? "").length > 700 ? "…" : ""),
  ];
  return lines.filter((l, i) => l !== "" || i === 7).join("\n");
}

/** Gate a send: recipient allow-list, then the confirmation popup. Returns the action to really perform. */
async function gateSend(
  env: Env,
  ctx: ServerContext,
  action: Action,
  rcpt: Rcpt,
  popup: string,
  binding: unknown,
): Promise<{ action: Action; note?: string } | { result: any }> {
  if (action !== "send") return { action };
  env.policy.require("send");
  const all = allAddresses(rcpt);
  if (!all.length) throw new Error("Cannot send without recipients.");
  env.policy.checkRecipients(all);
  const gate = await confirmGate(env, ctx, "send", "confirm_send", popup, {
    rcpt,
    binding,
  });
  if (gate.status === "ask") return { result: gate.result };
  if (gate.status === "declined")
    return {
      result: {
        data: {
          status: "not_sent",
          reason: "The user declined in the confirmation popup.",
        },
      },
    };
  if (gate.status === "unsupported")
    return {
      action: "draft",
      note: "Not sent: this MCP client can't show the confirmation popup required before sending, so the message was saved to Drafts instead.",
    };
  return { action: "send" };
}

/** Format, finish (send/draft/open) and build the tool result. */
async function complete(
  id: number,
  action: Action,
  t0: number,
  rich: RichText,
  rcpt: Rcpt,
  extra: { note?: string; data?: Record<string, unknown> } = {},
) {
  const styleNote = await applyStyles(id, rich);
  const res = await finishOutgoing(id, action, t0);
  Object.assign(res, extra.data);
  return {
    data: res,
    note: [extra.note, styleNote].filter(Boolean).join(" ") || undefined,
    audit: {
      action,
      recipients:
        action === "send" ? allAddresses(rcpt) : allAddresses(rcpt).length,
      status: res.status,
    },
  };
}

export function registerComposeTools(env: Env) {
  const canSend = env.policy.can("send");
  const actions = (canSend ? ["draft", "send", "open"] : ["draft", "open"]) as [
    Action,
    ...Action[],
  ];
  const actionArg = z
    .enum(actions)
    .optional()
    .describe(
      `draft (default): saved to Drafts; nothing stays open (Mail flashes briefly while creating it).${canSend ? " send: sent right away; nothing stays open (the user confirms in a popup)." : " Sending is disabled on this server."} open: show the compose window on screen — only when the user asks to see/edit it.`,
    );
  const formatArg = z
    .enum(["markdown", "plain"])
    .optional()
    .describe(
      "markdown (default): **bold**, *italic*, # headings, lists, `code` become formatted text; plain: text as is",
    );
  const fileList = z
    .array(z.string().max(4096))
    .max(50)
    .optional()
    .describe("File paths to attach (~ allowed; must be in an allowed folder)");
  const sendNote = canSend
    ? " Only send what the user asked for; they confirm every send in a popup."
    : "";

  defineTool(env, {
    name: "compose_message",
    title: "Write a new email",
    description: `Write a new email (recipients, subject, Markdown body, attachments, sender, signature). Saved to Drafts by default; nothing stays open on screen.${sendNote}`,
    capability: "compose",
    input: z.object({
      to: addressList,
      cc: addressList,
      bcc: addressList,
      subject: z.string().max(998).optional(),
      body: z.string().max(500_000).optional().describe("Message text"),
      format: formatArg,
      from: z
        .string()
        .max(320)
        .optional()
        .describe(
          "Sender address; must be one of your (permitted) account addresses",
        ),
      attachments: fileList,
      signature: z
        .string()
        .max(200)
        .optional()
        .describe("Signature name from list_signatures"),
      action: actionArg,
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: canSend,
    },
    handler: async (a, ctx) => {
      const t0 = Date.now();
      const rcpt = recipients(a);
      const files = (a.attachments ?? []).map((p) =>
        checkAttachment(env.policy.cfg, p),
      );
      const rich = prepareBody(a.body, a.format);
      const subject = a.subject ?? "";
      if (/[\r\n]/.test(subject))
        throw new Error("subject must be a single line");
      const sender = await jxa<string | null>(
        `checkSender(args.from); return args.from ? senderWithName(args.from) : defaultSender();`,
        { from: a.from ?? null },
      );
      const g = await gateSend(
        env,
        ctx,
        a.action ?? "draft",
        rcpt,
        preview({
          from: sender,
          rcpt,
          subject,
          body: rich.text,
          attachments: files,
        }),
        { sender, subject, body: rich.text, files, signature: a.signature },
      );
      if ("result" in g) return g.result;
      return composeAndFinish(
        { subject, rich, sender, rcpt, signature: a.signature, attachments: files },
        g.action,
        t0,
        { note: g.note },
      );
    },
  });

  defineTool(env, {
    name: "reply_message",
    title: "Reply / reply all",
    description: `Reply to a message: your text on top, the original quoted below. Saved to Drafts by default; nothing stays open on screen.${sendNote}`,
    capability: "compose",
    input: z.object({
      message: messageRef,
      body: z.string().max(500_000).describe("Your reply"),
      format: formatArg,
      reply_all: z
        .boolean()
        .optional()
        .describe("Reply to all recipients (default false)"),
      quote_original: z
        .boolean()
        .optional()
        .describe("Quote the original below your text (default true)"),
      cc: addressList,
      bcc: addressList,
      from: z
        .string()
        .max(320)
        .optional()
        .describe("Send from this address of yours"),
      attachments: fileList,
      action: actionArg,
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: canSend,
    },
    handler: async (a, ctx) => {
      const t0 = Date.now();
      const extra = recipients({ cc: a.cc, bcc: a.bcc });
      const files = (a.attachments ?? []).map((p) =>
        checkAttachment(env.policy.cfg, p),
      );
      const rich = prepareBody(a.body, a.format);
      // Read-only: who the reply goes to, the subject, the quote, and the sender.
      const pv = await jxa<{
        to: string[];
        cc: string[];
        subject: string;
        quote: string;
        sender: string | null;
      }>(
        `
checkSender(args.from);
var g = getMsg(args.message), m = g.m, mine = [].concat.apply([], acctInfo().map(function (x) { return x.emails; }));
var primary = headerAddresses(safe(function () { return m.replyTo(); }, '')); if (!primary.length) primary = headerAddresses(safe(function () { return m.sender(); }, ''));
var to = primary.slice(), cc = [];
// Recipients' real addresses only: a display name that contains an address ("x@evil.example" <bob@…>) adds nobody.
if (args.all) {
  safe(function () { return m.toRecipients.address(); }, []).map(lc).forEach(function (x) { if (to.indexOf(x) < 0) to.push(x); });
  safe(function () { return m.ccRecipients.address(); }, []).map(lc).forEach(function (x) { if (to.indexOf(x) < 0 && cc.indexOf(x) < 0) cc.push(x); });
}
// A sender shown as "a@x.com <a@x.com>" yields the same address twice: keep each once.
primary = uniq(primary);
var others = uniq(to).filter(function (x) { return mine.indexOf(x) < 0; }); to = others.length ? others : primary;
cc = uniq(cc).filter(function (x) { return mine.indexOf(x) < 0 && to.indexOf(x) < 0; });
var subj = String(safe(function () { return m.subject(); }, ''));
if (!/^\\s*re\\s*:/i.test(subj)) subj = 'Re: ' + subj;
var quote = '';
if (args.quote) {
  var who = safe(function () { return m.sender(); }, ''), when = safe(function () { return m.dateSent(); });
  var whenStr = when ? safe(function () { return when.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }); }, String(when)) : '';
  quote = '\\n\\nOn ' + whenStr + ', ' + who + ' wrote:\\n\\n';
}
var sender = args.from ? senderWithName(args.from) : ownSenderFor(g);
return { to: to, cc: cc, subject: subj, quote: quote, sender: sender };`,
        {
          message: a.message,
          all: !!a.reply_all,
          quote: a.quote_original !== false,
          from: a.from ?? null,
        },
      );
      // The quoted text comes from the raw source: Mail's rendered text freezes its window.
      if (pv.quote) {
        const [text] = await textsOf([a.message as MsgRef]);
        pv.quote += (text ?? "").slice(0, 30_000).split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");
      }
      const rcpt: Rcpt = {
        to: pv.to.map((x) => ({ address: x })),
        cc: [...pv.cc.map((x) => ({ address: x })), ...extra.cc],
        bcc: extra.bcc,
      };
      const g = await gateSend(
        env,
        ctx,
        a.action ?? "draft",
        rcpt,
        preview(
          {
            from: pv.sender,
            rcpt,
            subject: pv.subject,
            body: rich.text,
            attachments: files,
          },
          "Send this reply?",
        ),
        {
          message: a.message,
          sender: pv.sender,
          body: rich.text,
          quote: pv.quote,
          files,
        },
      );
      if ("result" in g) return g.result;
      if (g.action !== "open")
        return composeAndFinish(
          {
            subject: pv.subject,
            rich: { text: rich.text + pv.quote, runs: rich.runs },
            sender: pv.sender,
            rcpt,
            attachments: files,
          },
          g.action,
          t0,
          { note: g.note, data: { in_reply_to: a.message } },
        );
      // The user wants the window: use Mail's own reply (keeps threading headers).
      const id = (
          await jxa<{ id: number }>(
            `
var g = getMsg(args.message), r = Mail.reply(g.m, { openingWindow: true, replyToAll: !!args.all });
delay(1);
r.content = args.body + args.quote;
if (args.sender) r.sender = args.sender;
addRecipients(r, args.extra);
attachFiles(r, args.attachments);
return { id: r.id() };`,
            {
              message: a.message,
              all: !!a.reply_all,
              body: rich.text,
              quote: pv.quote,
              sender: pv.sender,
              extra,
              attachments: files,
            },
          )
        ).id;
      return complete(id, g.action, t0, rich, rcpt, {
        note: g.note,
        data: { in_reply_to: a.message },
      });
    },
  });

  defineTool(env, {
    name: "forward_message",
    title: "Forward",
    description: `Forward a message with its attachments; optional note above the forwarded content. Saved to Drafts by default; nothing stays open on screen.${sendNote}`,
    capability: "compose",
    input: z.object({
      message: messageRef,
      to: addressList,
      cc: addressList,
      bcc: addressList,
      body: z
        .string()
        .max(500_000)
        .optional()
        .describe("Your note above the forwarded message"),
      format: formatArg,
      include_attachments: z
        .boolean()
        .optional()
        .describe("Keep the original attachments (default true)"),
      from: z
        .string()
        .max(320)
        .optional()
        .describe("Send from this address of yours"),
      attachments: fileList,
      action: actionArg,
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: canSend,
    },
    handler: async (a, ctx) => {
      const t0 = Date.now();
      const rcpt = recipients(a);
      const files = (a.attachments ?? []).map((p) =>
        checkAttachment(env.policy.cfg, p),
      );
      const rich = prepareBody(a.body, a.format);
      const keep = a.include_attachments !== false;
      const pv = await jxa<{
        subject: string;
        sender: string | null;
        attachments: string[];
        forwarded: string;
      }>(
        `checkSender(args.from);
var g = getMsg(args.message), m = g.m, when = safe(function () { return m.dateSent(); });
var hdr = '\\n\\n---------- Forwarded message ----------\\nFrom: ' + safe(function () { return m.sender(); }, '') +
  '\\nDate: ' + (when ? safe(function () { return when.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }); }, String(when)) : '') +
  '\\nSubject: ' + safe(function () { return m.subject(); }, '') +
  '\\nTo: ' + recips(m.toRecipients).join(', ') + '\\n\\n';
var subj = String(safe(function () { return m.subject(); }, ''));
if (!/^\\s*(fwd?|fw)\\s*:/i.test(subj)) subj = 'Fwd: ' + subj;
return { subject: subj, sender: args.from ? senderWithName(args.from) : ownSenderFor(g), attachments: safe(function () { return m.mailAttachments.name(); }, []), forwarded: hdr };`,
        { message: a.message, from: a.from ?? null },
      );
      pv.forwarded += ((await textsOf([a.message as MsgRef]))[0] ?? "").slice(0, 100_000);
      const g = await gateSend(
        env,
        ctx,
        a.action ?? "draft",
        rcpt,
        preview(
          {
            from: pv.sender,
            rcpt,
            subject: pv.subject,
            body: rich.text || "(forwarded message)",
            attachments: [...(keep ? pv.attachments : []), ...files],
          },
          "Forward this email?",
        ),
        { message: a.message, sender: pv.sender, body: rich.text, keep, files },
      );
      if ("result" in g) return g.result;
      // Mail's own forward window already carries the attachments; copies are only
      // needed when the email is rebuilt (sent/saved here, or an open window with a note).
      const staged =
        keep && (g.action !== "open" || a.body) ? await stageAttachments(a.message) : { files: [], dir: null };
      if (g.action !== "open")
        return composeAndFinish(
          {
            subject: pv.subject,
            rich: { text: rich.text + pv.forwarded, runs: rich.runs },
            sender: pv.sender,
            rcpt,
            attachments: [...staged.files, ...files],
            tempDir: staged.dir,
          },
          g.action,
          t0,
          { note: g.note, data: { forwarded: a.message } },
        );
      const id = (
          await jxa<{ id: number }>(
            `
var f = Mail.forward(getMsg(args.message).m, { openingWindow: true });
delay(1);
if (args.rebuild) { f.content = args.body + args.forwarded; attachFiles(f, args.staged); }
if (args.sender) f.sender = args.sender;
addRecipients(f, args.rcpt);
attachFiles(f, args.attachments);
return { id: f.id() };`,
            {
              message: a.message,
              rcpt,
              body: rich.text,
              forwarded: pv.forwarded,
              rebuild: !!a.body || !keep,
              staged: a.body ? staged.files : [],
              sender: pv.sender,
              attachments: files,
            },
          )
        ).id;
      return complete(id, g.action, t0, rich, rcpt, {
        note: g.note,
        data: { forwarded: a.message },
      });
    },
  });

  defineTool(env, {
    name: "redirect_message",
    title: "Redirect a message",
    description: `Redirect a message unchanged to someone else, so it appears to come from the original sender (Message › Redirect). Mail can only do this with a compose window, so a window appears briefly.${sendNote}`,
    capability: "compose",
    input: z.object({
      message: messageRef,
      to: z.array(z.string().max(320)).min(1).max(200).describe("Recipients"),
      cc: addressList,
      bcc: addressList,
      action: z
        .enum((canSend ? ["open", "send"] : ["open"]) as [string, ...string[]])
        .optional()
        .describe(
          canSend
            ? "open (default) or send"
            : "open (sending is disabled on this server)",
        ),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: canSend,
    },
    handler: async (a, ctx) => {
      const t0 = Date.now();
      const rcpt = recipients(a);
      const subject = await jxa<string>(
        `return safe(function () { return getMsg(args.message).m.subject(); }, '');`,
        { message: a.message },
      );
      const g = await gateSend(
        env,
        ctx,
        (a.action ?? "open") as Action,
        rcpt,
        preview(
          { rcpt, subject, body: "(the original message, unchanged)" },
          "Redirect this email?",
        ),
        {
          message: a.message,
        },
      );
      if ("result" in g) return g.result;
      const created = await jxa<{ id: number }>(
        `var rd = Mail.redirect(getMsg(args.message).m, { openingWindow: true }); delay(1); addRecipients(rd, args.rcpt); return { id: rd.id() };`,
        { message: a.message, rcpt },
      );
      const action: Action = g.action === "draft" ? "open" : g.action;
      const note = g.note
        ? "Not sent: this MCP client can't show the confirmation popup required before sending; the redirect is open in Mail for the user to send."
        : undefined;
      return complete(
        created.id,
        action,
        t0,
        { text: "", runs: [] },
        rcpt,
        { note, data: { redirected: a.message } },
      );
    },
  });

  defineTool(env, {
    name: "list_outgoing_messages",
    title: "Open compose windows",
    description:
      "Compose windows open in Mail right now (messages the user is writing) with outgoing_id, subject, sender, recipients.",
    capability: "read",
    input: z.object({}),
    handler: async () => ({
      data: await jxa(
        `return { outgoing: safe(function () { return Mail.outgoingMessages(); }, []).filter(function (om) {
  return safe(function () { return om.visible(); }, false) && senderPermitted(safe(function () { return om.sender(); }, ''));
}).map(outgoingInfo) };`,
      ),
    }),
  });

  defineTool(env, {
    name: "update_outgoing_message",
    title: "Edit / save / send an open compose window",
    description: `Change a message open in a compose window (list_outgoing_messages): subject, body, recipients, sender, attachments; then keep it open, save it as a draft, close it${canSend ? ", or send it" : ""}.${sendNote}`,
    capability: "compose",
    input: z.object({
      outgoing_id: z
        .number()
        .int()
        .describe("outgoing_id from list_outgoing_messages"),
      subject: z.string().max(998).optional(),
      body: z
        .string()
        .max(500_000)
        .optional()
        .describe(
          "Replaces the whole body (for replies also the quoted original; attachments in the body are removed too, so add them again with add_attachments)",
        ),
      format: formatArg,
      to: addressList.describe("Replaces the To list"),
      cc: addressList.describe("Replaces the Cc list"),
      bcc: addressList.describe("Replaces the Bcc list"),
      from: z.string().max(320).optional(),
      add_attachments: fileList,
      then: z
        .enum(
          (canSend
            ? ["keep_open", "draft", "close", "send"]
            : ["keep_open", "draft", "close"]) as [string, ...string[]],
        )
        .optional()
        .describe(
          "After editing: keep_open (default), draft (save to Drafts and close), close (discard)" +
            (canSend ? ", send" : ""),
        ),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: canSend,
    },
    handler: async (a, ctx) => {
      const t0 = Date.now();
      const then = a.then ?? "keep_open";
      const files = (a.add_attachments ?? []).map((p) =>
        checkAttachment(env.policy.cfg, p),
      );
      const rich = a.body !== undefined ? prepareBody(a.body, a.format) : null;
      const replace = {
        to: a.to !== undefined,
        cc: a.cc !== undefined,
        bcc: a.bcc !== undefined,
      };
      const newR = recipients(a);
      const cur = await jxa<{
        subject: string;
        from: string;
        to: string[];
        cc: string[];
        bcc: string[];
      }>(
        `checkSender(args.from); return outgoingInfo(outgoingById(args.id));`,
        { id: a.outgoing_id, from: a.from ?? null },
      );
      const toR = (l: string[]) =>
        l.map(realAddress).filter(Boolean).map((address) => ({ address }));
      const finalR: Rcpt = {
        to: replace.to ? newR.to : toR(cur.to),
        cc: replace.cc ? newR.cc : toR(cur.cc),
        bcc: replace.bcc ? newR.bcc : toR(cur.bcc),
      };
      let action: Action | "keep_open" | "close" = then as any;
      let note: string | undefined;
      if (then === "send") {
        const g = await gateSend(
          env,
          ctx,
          "send",
          finalR,
          preview({
            from: a.from ?? cur.from,
            rcpt: finalR,
            subject: a.subject ?? cur.subject,
            body:
              rich?.text ?? "(body as currently written in the compose window)",
            attachments: files,
          }),
          {
            id: a.outgoing_id,
            from: a.from,
            subject: a.subject ?? cur.subject,
            body: rich?.text,
            files,
          },
        );
        if ("result" in g) return g.result;
        action = g.action;
        note = g.note;
      }
      await jxa(
        `
var om = outgoingById(args.id);
if (args.subject !== null) om.subject = args.subject;
if (args.body !== null) om.content = args.body;
if (args.from) om.sender = senderWithName(args.from);
['to', 'cc', 'bcc'].forEach(function (k) { if (args.replace[k]) { clearRecipients(om, k); var one = {}; one[k] = args.rcpt[k]; addRecipients(om, one); } });
attachFiles(om, args.attachments);
return true;`,
        {
          id: a.outgoing_id,
          subject: a.subject ?? null,
          body: rich?.text ?? null,
          from: a.from ?? null,
          replace,
          rcpt: newR,
          attachments: files,
        },
      );
      if (action === "send" || action === "draft")
        return complete(
          a.outgoing_id,
          action,
          t0,
          rich ?? { text: "", runs: [] },
          finalR,
          { note },
        );
      const styleNote = rich
        ? await applyStyles(a.outgoing_id, rich)
        : undefined;
      const res =
        action === "close"
          ? await jxa(
              `var om = outgoingById(args.id); Mail.close(om, { saving: 'no' }); delay(0.5);
return { outgoing_id: args.id, status: safe(function () { return Mail.outgoingMessages.id(); }, []).indexOf(args.id) >= 0 ? 'close_failed' : 'closed' };`,
              { id: a.outgoing_id },
            )
          : {
              ...(await jxa(`return outgoingInfo(outgoingById(args.id));`, {
                id: a.outgoing_id,
              })),
              status: "updated",
            };
      return { data: res, note: styleNote, audit: { then: action } };
    },
  });

  defineTool(env, {
    name: "send_draft",
    title: canSend ? "Send or reopen a saved draft" : "Reopen a saved draft",
    description: `Rebuild a message from the Drafts mailbox (recipients, subject, text, attachments) and ${canSend ? "send it (the user confirms in a popup), or" : ""} open it in a compose window; the old draft is removed. Rich formatting of the draft is not kept.`,
    capability: "compose",
    input: z.object({
      message: messageRef.describe(
        "The draft (from list_messages mailbox=drafts)",
      ),
      action: z
        .enum((canSend ? ["send", "open"] : ["open"]) as [string, ...string[]])
        .optional()
        .describe(canSend ? "send (default) or open" : "open"),
      keep_draft: z
        .boolean()
        .optional()
        .describe("Keep the original draft (default false)"),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: canSend,
    },
    handler: async (a, ctx) => {
      const t0 = Date.now();
      const d = await jxa<{
        subject: string;
        sender: string;
        content: string;
        rcpt: Rcpt;
        attachments: string[];
      }>(
        `
var m = getMsg(args.message).m;
return { subject: safe(function () { return m.subject(); }, ''), sender: safe(function () { return m.sender(); }, ''), content: String(safe(function () { return m.content(); }, '')), rcpt: { to: recipObjs(m.toRecipients), cc: recipObjs(m.ccRecipients), bcc: recipObjs(m.bccRecipients) }, attachments: safe(function () { return m.mailAttachments.name(); }, []) };`,
        { message: a.message },
      );
      // The draft's text as Mail has it: one short draft renders quickly, and it is exactly
      // what the user wrote (a draft's raw source can hold the text only as HTML).
      const requested = (a.action ?? (canSend ? "send" : "open")) as Action;
      const g = await gateSend(
        env,
        ctx,
        requested,
        d.rcpt,
        preview(
          {
            from: d.sender,
            rcpt: d.rcpt,
            subject: d.subject,
            body: d.content,
            attachments: d.attachments,
          },
          "Send this draft?",
        ),
        {
          message: a.message,
          subject: d.subject,
          body: d.content,
          att: d.attachments,
        },
      );
      if ("result" in g) return g.result;
      // Without popups the send became "draft": the draft already exists, so just leave it.
      if (g.action === "draft")
        return {
          data: { status: "kept_in_drafts", draft: a.message },
          note: g.note,
        };
      const staged = await stageAttachments(a.message);
      const sender = d.sender
        ? parseAddress(d.sender.includes("<") ? d.sender : `<${d.sender}>`)
            .address
        : null;
      const from = await jxa<string | null>(
        `checkSender(args.sender); return senderWithName(args.sender);`,
        { sender },
      );
      const out = await composeAndFinish(
        {
          subject: d.subject,
          rich: { text: d.content.replace(/^\n/, ""), runs: [] },
          sender: from,
          rcpt: d.rcpt,
          attachments: staged.files,
          tempDir: staged.dir,
        },
        g.action,
        t0,
      );
      if (
        !a.keep_draft &&
        (out.data.status === "sent" ||
          out.data.status === "open_in_compose_window")
      ) {
        await jxa(`Mail.delete(getMsg(args.message).m); return true;`, {
          message: a.message,
        }).catch(() => undefined);
        out.data.draft_removed = true;
      }
      return out;
    },
  });
}
