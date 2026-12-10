// A simulated Apple Mail for automated tests (no real Mail needed, runs on any OS).
//
// The server's real JXA scripts (prelude + each tool's script) run unchanged inside a
// node:vm sandbox against this in-memory model, which imitates the parts of Mail's
// scripting interface the server uses: element collections (byName, byId, whose, push,
// bulk property reads), specifiers that fail when the object is missing, Mail's
// commands (move, duplicate, delete, save, send, close, make…) and known quirks
// (new ids on move, mailbox deletion refused). AppleScript scripts are recognised and
// emulated (compose, styling, viewer selection, rule insertion); any other AppleScript
// (run_mail_script) is recorded as "raw applescript" and answers world.scriptResult.
import { existsSync, readFileSync } from "node:fs";
import vm from "node:vm";
import { writeFileSync as writeSavedAttachment } from "node:fs";

const RESOLVE = Symbol("resolve");
const KIND = Symbol("kind");

export class MailScriptError extends Error {
  constructor(message, errorNumber = -1728) {
    super(message);
    this.errorNumber = errorNumber;
  }
}
const missing = (what) => {
  throw new MailScriptError(`Can't get ${what}.`, -1728);
};

// ------------------------------------------------------------------ model
let nextId = 1000;
const newId = () => ++nextId;
let midSeq = 0;
const newMid = () => `fake-${++midSeq}-${Date.now().toString(36)}@example.test`;

/**
 * Account settings that only exist for some account types: like Mail, reading or setting
 * an IMAP-only one on a POP/Exchange account (or a POP-only one elsewhere) fails.
 */
const IMAP_PROPS = [
  "storeDraftsOnServer",
  "storeSentMessagesOnServer",
  "storeJunkMailOnServer",
  "storeDeletedMessagesOnServer",
  "messageCaching",
  "compactMailboxesWhenClosing",
];
const POP_PROPS = [
  "bigMessageWarningSize",
  "delayedMessageDeletionInterval",
  "deleteMailOnServer",
  "deleteMessagesWhenMovedFromInbox",
];
function typedProp(a, k) {
  const ok = IMAP_PROPS.includes(k)
    ? a.type === "imap" || a.type === "iCloud"
    : a.type === "pop";
  if (!ok) throw new MailScriptError("Can't get object.", -1728);
  return a.props[k];
}

function parseRecipient(r) {
  if (typeof r !== "string") return { name: r.name ?? "", address: r.address };
  const m = r.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  return m
    ? { name: m[1].trim(), address: m[2].trim() }
    : { name: "", address: r.trim() };
}
const fmtRecipient = (r) => (r.name ? `${r.name} <${r.address}>` : r.address);

export class Message {
  constructor(p, mailbox) {
    this.id = p.id ?? newId();
    this.subject = p.subject ?? "";
    this.sender = p.from ?? p.sender ?? "Someone <someone@example.org>";
    this.to = (p.to ?? []).map(parseRecipient);
    this.cc = (p.cc ?? []).map(parseRecipient);
    this.bcc = (p.bcc ?? []).map(parseRecipient);
    this.replyTo = p.replyTo ?? this.sender;
    this.date = p.date ? new Date(p.date) : new Date();
    this.dateSent = p.dateSent ? new Date(p.dateSent) : this.date;
    this.read = p.read ?? false;
    this.flagged = p.flagged ?? (p.flagIndex !== undefined && p.flagIndex >= 0);
    this.flagIndex = p.flagIndex ?? (this.flagged ? 0 : -1);
    this.junk = p.junk ?? false;
    this.replied = p.replied ?? false;
    this.forwarded = p.forwarded ?? false;
    this.redirected = p.redirected ?? false;
    this.bg = p.background ?? "none";
    this.messageId = p.messageId ?? newMid();
    this.content = p.body ?? p.content ?? "";
    this.html = p.html ?? null;
    this.extraHeaders = (p.headers ?? []).map(([name, content]) => ({
      name,
      content,
    }));
    this.attachments = (p.attachments ?? []).map((a) => ({
      name: a.name,
      mimeType: a.mimeType ?? "application/octet-stream",
      data: a.data ?? `data of ${a.name}`,
      downloaded: a.downloaded ?? true,
      inSource: a.inSource ?? true,
      inline: a.inline ?? false, // image embedded in the HTML (multipart/related, Content-ID)
    }));
    this.mailbox = mailbox;
    this.isDraft = p.isDraft ?? false;
  }
  headerList() {
    const h = [
      { name: "From", content: this.sender },
      { name: "To", content: this.to.map(fmtRecipient).join(", ") },
    ];
    if (this.cc.length)
      h.push({ name: "Cc", content: this.cc.map(fmtRecipient).join(", ") });
    h.push({ name: "Subject", content: this.subject });
    h.push({ name: "Date", content: this.date.toUTCString() });
    h.push({ name: "Message-ID", content: `<${this.messageId}>` });
    if (this.replyTo !== this.sender)
      h.push({ name: "Reply-To", content: this.replyTo });
    return h.concat(this.extraHeaders);
  }
  allHeaders() {
    return (
      this.headerList()
        .map((x) => `${x.name}: ${x.content}`)
        .join("\n") + "\n"
    );
  }
  source() {
    const b1 = `b1-${this.id}`;
    const lines = this.headerList().map((x) => `${x.name}: ${x.content}`);
    lines.push("MIME-Version: 1.0");
    const parts = [];
    const textPart = `Content-Type: text/plain; charset=utf-8\r\n\r\n${this.content}`;
    let htmlPart = null;
    const inl = this.attachments.filter((x) => x.inSource && x.inline);
    if (this.html && inl.length) {
      // Embedded images: multipart/related { html, inline parts with Content-ID }, as Mail writes them.
      const b2 = `b2-${this.id}`;
      const rel = [
        `Content-Type: text/html; charset=utf-8\r\n\r\n${this.html}`,
      ].concat(
        inl.map(
          (a) =>
            `Content-Type: ${a.mimeType}; name="${a.name}"\r\nContent-Disposition: inline; filename="${a.name}"\r\nContent-ID: <${a.name}>\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(a.data).toString("base64")}`,
        ),
      );
      htmlPart = `Content-Type: multipart/related; boundary="${b2}"\r\n\r\n${rel.map((p) => `--${b2}\r\n${p}\r\n`).join("")}--${b2}--`;
    } else if (this.html) htmlPart = `Content-Type: text/html; charset=utf-8\r\n\r\n${this.html}`;
    // Text and HTML versions of one body are alternatives (multipart/alternative), as in real mail.
    if (htmlPart) {
      const b3 = `b3-${this.id}`;
      parts.push(`Content-Type: multipart/alternative; boundary="${b3}"\r\n\r\n--${b3}\r\n${textPart}\r\n--${b3}\r\n${htmlPart}\r\n--${b3}--`);
    } else parts.push(textPart);
    for (const a of this.attachments.filter(
      (x) => x.inSource && !(x.inline && this.html),
    ))
      parts.push(
        `Content-Type: ${a.mimeType}; name="${a.name}"\r\nContent-Disposition: attachment; filename="${a.name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(a.data).toString("base64")}`,
      );
    lines.push(`Content-Type: multipart/mixed; boundary="${b1}"`);
    return `${lines.join("\r\n")}\r\n\r\n${parts.map((p) => `--${b1}\r\n${p}\r\n`).join("")}--${b1}--\r\n`;
  }
  clone(mailbox, keepId = false) {
    const c = Object.assign(Object.create(Message.prototype), this);
    c.to = this.to.map((x) => ({ ...x }));
    c.cc = this.cc.map((x) => ({ ...x }));
    c.bcc = this.bcc.map((x) => ({ ...x }));
    c.attachments = this.attachments.map((x) => ({ ...x }));
    c.extraHeaders = this.extraHeaders.map((x) => ({ ...x }));
    c.id = keepId ? this.id : newId();
    c.mailbox = mailbox;
    return c;
  }
}

export class Mailbox {
  constructor(name, parent, account) {
    this.name = name;
    this.parent = parent;
    this.account = account;
    this.children = [];
    this.messages = [];
  }
  path() {
    return this.parent ? `${this.parent.path()}/${this.name}` : this.name;
  }
  all() {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
}

export class Account {
  constructor(p) {
    this.name = p.name;
    this.id = p.id ?? `ACCT-${p.name.toUpperCase().replace(/\W+/g, "-")}`;
    this.type = p.type ?? "imap";
    this.emails = p.emails ?? [];
    this.fullName = p.fullName ?? "";
    this.enabled = p.enabled ?? true;
    this.props = {
      includeWhenGettingNewMail: true,
      moveDeletedMessagesToTrash: true,
      emptyTrashFrequency: 0,
      emptyJunkMessagesFrequency: 0,
      emptySentMessagesFrequency: 0,
      emptyTrashOnQuit: false,
      emptyJunkMessagesOnQuit: false,
      emptySentMessagesOnQuit: false,
      storeDraftsOnServer: true,
      storeSentMessagesOnServer: true,
      storeJunkMailOnServer: true,
      storeDeletedMessagesOnServer: true,
      messageCaching: "all messages and their attachments",
      compactMailboxesWhenClosing: true,
      bigMessageWarningSize: -1,
      delayedMessageDeletionInterval: 7,
      deleteMailOnServer: true,
      deleteMessagesWhenMovedFromInbox: false,
      userName: p.emails?.[0] ?? p.name,
      serverName:
        p.serverName ??
        `imap.${(p.emails?.[0] ?? "x@example.org").split("@")[1]}`,
      port: 993,
      usesSsl: true,
      authentication: "password",
    };
    this.top = [];
    this.special = {};
    this.smtp = null;
  }
  mailboxByPath(path) {
    for (const t of this.top)
      for (const mb of t.all()) if (mb.path() === path) return mb;
    return null;
  }
  allMailboxes() {
    return this.top.flatMap((t) => t.all());
  }
}

/** Build a mailbox path (creating parents) under an account or the local root list. */
function ensurePath(rootList, account, path) {
  const parts = path.split("/");
  let list = rootList;
  let parent = null;
  let mb = null;
  // Gmail-style "[Gmail]/X" is a real nested path.
  for (const name of parts) {
    mb = list.find((x) => x.name === name);
    if (!mb) {
      mb = new Mailbox(name, parent, account);
      list.push(mb);
    }
    parent = mb;
    list = mb.children;
  }
  return mb;
}

export const DEFAULT_SPECIAL = {
  imap: {
    inbox: "INBOX",
    sent: "Sent Messages",
    drafts: "Drafts",
    trash: "Deleted Messages",
    junk: "Junk",
    archive: "Archive",
  },
  gmail: {
    inbox: "INBOX",
    sent: "[Gmail]/Sent Mail",
    drafts: "[Gmail]/Drafts",
    trash: "[Gmail]/Bin",
    junk: "[Gmail]/Spam",
    allMail: "[Gmail]/All Mail",
  },
  exchange: {
    inbox: "Inbox",
    sent: "Sent Items",
    drafts: "Drafts",
    trash: "Deleted Items",
    junk: "Junk Email",
    archive: "Archive",
  },
};

/**
 * The world: accounts, local mailboxes, compose messages, rules, signatures, settings.
 * spec = { accounts: [{ name, emails, fullName, type, style: 'imap'|'gmail'|'exchange',
 *          mailboxes: { "INBOX": [messages…], "Clients/Acme": [] } }],
 *          local: { "Projects": [messages] }, rules: [], signatures: [], selection: [refs] }
 */
export class World {
  constructor(spec = {}) {
    this.accounts = [];
    this.local = [];
    this.outgoing = [];
    this.rules = [];
    this.signatures = (spec.signatures ?? []).map((s) => ({
      name: s.name,
      content: s.content ?? "",
    }));
    this.selectedSignature = spec.selectedSignature ?? "None";
    this.settings = {
      alwaysBccMyself: false,
      alwaysCcMyself: false,
      checkSpellingWhileTyping: true,
      chooseSignatureWhenComposing: false,
      colorQuotedText: true,
      defaultMessageFormat: "rich format",
      downloadHtmlAttachments: true,
      expandGroupAddresses: true,
      fetchInterval: -1,
      fetchesAutomatically: true,
      fixedWidthFont: "Menlo",
      fixedWidthFontSize: 12,
      highlightSelectedConversation: true,
      includeAllOriginalMessageText: true,
      levelOneQuotingColor: "blue",
      levelTwoQuotingColor: "green",
      levelThreeQuotingColor: "red",
      messageFont: "Helvetica",
      messageFontSize: 13,
      messageListFont: "Helvetica",
      messageListFontSize: 12,
      newMailSound: "New Mail",
      quoteOriginalMessage: true,
      sameReplyFormat: true,
      shouldPlayOtherMailSounds: true,
      useAddressCompletion: true,
      useFixedWidthFont: false,
      headerDetail: "default",
      ...(spec.settings ?? {}),
    };
    this.smtp = [];
    this.calls = []; // commands Mail received: { cmd, ... }
    this.sent = []; // messages that left via send
    this.viewerSelection = [];
    this.selection = [];
    // Server quirks: moves into these "Account:path" folders are undone; renames revert.
    this.undoMovesInto = spec.undoMovesInto ?? [];
    this.undoRenames = spec.undoRenames ?? false;
    this.scriptResult = spec.scriptResult ?? "ok";
    for (const a of spec.accounts ?? []) this.addAccount(a);
    for (const [path, msgs] of Object.entries(spec.local ?? {})) {
      const mb = ensurePath(this.local, null, path);
      for (const m of msgs) mb.messages.push(new Message(m, mb));
    }
    for (const r of spec.rules ?? []) this.rules.push(newRule(r));
  }
  addAccount(a) {
    const acc = new Account(a);
    const style = a.style ?? (a.type === "iCloud" ? "imap" : "imap");
    const special = { ...DEFAULT_SPECIAL[style], ...(a.special ?? {}) };
    if (a.noArchive) delete special.archive;
    acc.style = style;
    for (const [kind, path] of Object.entries(special)) {
      const mb = ensurePath(acc.top, acc, path);
      if (kind !== "allMail") acc.special[kind] = mb;
      else acc.allMail = mb;
    }
    for (const [path, msgs] of Object.entries(a.mailboxes ?? {})) {
      const mb = ensurePath(acc.top, acc, path);
      for (const m of msgs) {
        const msg = new Message(m, mb);
        mb.messages.push(msg);
        // Gmail: every message also appears in All Mail (same Message-ID; Mail lists it there too).
        if (
          style === "gmail" &&
          special.allMail &&
          !/^\[Gmail\]\/(Bin|Spam)$/.test(path) &&
          path !== special.allMail
        ) {
          const all = acc.mailboxByPath(special.allMail);
          if (!all.messages.some((x) => x.messageId === msg.messageId))
            all.messages.push(msg.clone(all, true)); // Gmail: same id in every label folder
        }
      }
    }
    const smtp = {
      name: a.name,
      serverName: `smtp.${(acc.emails[0] ?? "x@example.org").split("@")[1]}`,
      port: 587,
      usesSsl: true,
      userName: acc.emails[0] ?? "",
      enabled: true,
    };
    this.smtp.push(smtp);
    acc.smtp = a.noSmtp ? null : smtp;
    this.accounts.push(acc);
    return acc;
  }
  account(name) {
    return this.accounts.find((a) => a.name === name);
  }
  /** Find a mailbox by "Account" + "Path" (account null = local). */
  mailbox(account, path) {
    if (!account) {
      for (const t of this.local)
        for (const mb of t.all()) if (mb.path() === path) return mb;
      return null;
    }
    return this.account(account)?.mailboxByPath(path) ?? null;
  }
  /** All messages (optionally of one account), for assertions. */
  messages(account) {
    const accs =
      account === undefined ? this.accounts : [this.account(account)];
    const out = [];
    for (const a of accs)
      for (const mb of a.allMailboxes()) out.push(...mb.messages);
    if (account === undefined)
      for (const t of this.local)
        for (const mb of t.all()) out.push(...mb.messages);
    return out;
  }
  find(subject) {
    return this.messages().filter((m) => m.subject === subject);
  }
  accountOfAddress(addr) {
    const a = parseRecipient(addr).address.toLowerCase();
    return (
      this.accounts.find((x) =>
        x.emails.map((e) => e.toLowerCase()).includes(a),
      ) ?? null
    );
  }
  trashOf(mb) {
    if (mb.account) return mb.account.special.trash ?? null;
    return (
      this.local.find((x) => /^(Trash|Deleted Messages)$/i.test(x.name)) ?? null
    );
  }
  // --- commands
  moveMessage(m, dest, copy) {
    const acc = m.mailbox.account;
    if (acc?.style === "gmail" && dest.account === acc)
      return this.gmailMove(acc, m, dest, copy);
    const c = m.clone(dest);
    dest.messages.push(c);
    if (!copy) m.mailbox.messages = m.mailbox.messages.filter((x) => x !== m);
    return c;
  }
  /**
   * Gmail labels, as observed through Mail: one email shows under the SAME id in every
   * label folder (INBOX, labels, All Mail). Bin/Spam remove it from every label (new id
   * there); archiving (move to All Mail) only drops the source label; moving between
   * labels moves the label; copying adds a label.
   */
  gmailMove(acc, m, dest, copy) {
    const all = acc.allMail;
    const outside = [acc.special.trash, acc.special.junk];
    // "The same email" = the same id; other server copies with the same Message-ID (old draft versions) are separate emails.
    const everywhere = () =>
      acc
        .allMailboxes()
        .flatMap((mb) => mb.messages.filter((x) => x.id === m.id));
    if (outside.includes(dest)) {
      for (const x of everywhere())
        x.mailbox.messages = x.mailbox.messages.filter((y) => y !== x);
      const c = m.clone(dest);
      dest.messages.push(c);
      return c;
    }
    const fromOutside = outside.includes(m.mailbox);
    const keep = !fromOutside; // leaving Bin/Spam gives a new id, as Gmail re-files it
    if (!copy && m.mailbox !== all)
      m.mailbox.messages = m.mailbox.messages.filter((x) => x !== m);
    let c = dest.messages.find((x) => x.id === m.id && !fromOutside);
    if (!c) {
      c = m.clone(dest, keep);
      dest.messages.push(c);
    }
    if (all && dest !== all && !all.messages.some((x) => x.id === c.id))
      all.messages.push(c.clone(all, true));
    return c;
  }
  deleteMessage(m) {
    const trash = this.trashOf(m.mailbox);
    if (!trash || trash === m.mailbox) {
      m.mailbox.messages = m.mailbox.messages.filter((x) => x !== m);
      return;
    }
    this.moveMessage(m, trash, false);
  }
  saveDraft(om) {
    const acc =
      (om.sender && this.accountOfAddress(om.sender)) || this.accounts[0];
    const drafts = acc.special.drafts;
    if (om.draft)
      drafts.messages = drafts.messages.filter((x) => x !== om.draft);
    const msg = new Message(
      {
        subject: om.subject,
        from:
          om.sender ||
          fmtRecipient({ name: acc.fullName, address: acc.emails[0] }),
        to: om.to,
        cc: om.cc,
        bcc: om.bcc,
        body: om.content,
        attachments: om.attachments.map((p) => ({
          name: String(p).split("/").pop(),
        })),
        messageId: om.messageId,
        isDraft: true,
        read: true,
      },
      drafts,
    );
    drafts.messages.push(msg);
    if (acc.style === "gmail" && acc.allMail) {
      if (om.draft)
        acc.allMail.messages = acc.allMail.messages.filter(
          (x) => x.id !== om.draft.id,
        );
      acc.allMail.messages.push(msg.clone(acc.allMail, true));
    }
    om.draft = msg;
    return msg;
  }
  sendOutgoing(om) {
    if (!om.to.length && !om.cc.length && !om.bcc.length) return false;
    const acc =
      (om.sender && this.accountOfAddress(om.sender)) || this.accounts[0];
    const from =
      om.sender || fmtRecipient({ name: acc.fullName, address: acc.emails[0] });
    const base = {
      subject: om.subject,
      from,
      to: om.to,
      cc: om.cc,
      body: om.content,
      messageId: om.messageId,
      read: true,
      attachments: om.attachments.map((p) => ({
        name: String(p).split("/").pop(),
      })),
    };
    if (om.draft)
      om.draft.mailbox.messages = om.draft.mailbox.messages.filter(
        (x) => x !== om.draft,
      );
    const sent = new Message(base, acc.special.sent);
    acc.special.sent.messages.push(sent);
    if (acc.style === "gmail" && acc.allMail)
      acc.allMail.messages.push(sent.clone(acc.allMail, true));
    this.sent.push({ ...base, bcc: om.bcc, sender: from });
    // Local delivery between the world's accounts (so replies/threads can be tested).
    for (const r of [...om.to, ...om.cc, ...om.bcc]) {
      const target = this.accountOfAddress(r.address);
      if (target && target !== acc) {
        const inbox = target.special.inbox;
        inbox.messages.push(
          new Message(
            {
              ...base,
              read: false,
              headers: [["Original-Recipient", `rfc822;${r.address}`]],
            },
            inbox,
          ),
        );
      }
    }
    return true;
  }
}

function newRule(p) {
  return {
    name: p.name ?? "Rule",
    enabled: p.enabled ?? true,
    allConditionsMustBeMet: p.allConditionsMustBeMet ?? true,
    conditions: (p.conditions ?? []).map((c) => ({
      ruleType: c.ruleType,
      qualifier: c.qualifier ?? "does contain value",
      expression: c.expression ?? "",
      header: c.header ?? "",
    })),
    moveMessage: p.moveMessage ?? null,
    shouldMoveMessage: p.shouldMoveMessage ?? false,
    copyMessage: null,
    shouldCopyMessage: false,
    markRead: false,
    markFlagged: false,
    markFlagIndex: 0,
    deleteMessage: false,
    colorMessage: "none",
    highlightTextUsingColor: false,
    forwardMessage: "",
    forwardText: "",
    redirectMessage: "",
    replyText: "",
    playSound: "",
    runScript: null,
    stopEvaluatingRules: false,
  };
}

// ------------------------------------------------------------------ specifier proxies
/** whose() evaluation, Mail-style: string comparisons ignore case. */
function test(value, cond) {
  if (
    cond &&
    typeof cond === "object" &&
    !(cond instanceof Date) &&
    !Array.isArray(cond)
  ) {
    const s = (x) =>
      x instanceof Date
        ? x.getTime()
        : typeof x === "string"
          ? x.toLowerCase()
          : x;
    for (const [op, v] of Object.entries(cond)) {
      const a = s(value);
      const b = s(v);
      switch (op) {
        case "_contains":
          if (!String(a ?? "").includes(String(b))) return false;
          break;
        case "_beginsWith":
          if (!String(a ?? "").startsWith(String(b))) return false;
          break;
        case "_endsWith":
          if (!String(a ?? "").endsWith(String(b))) return false;
          break;
        case "_equals":
          if (a !== b) return false;
          break;
        case "_greaterThan":
          if (!(a > b)) return false;
          break;
        case "_greaterThanEquals":
          if (!(a >= b)) return false;
          break;
        case "_lessThan":
          if (!(a < b)) return false;
          break;
        case "_lessThanEquals":
          if (!(a <= b)) return false;
          break;
        default:
          throw new MailScriptError(
            `fake whose: unsupported operator ${op}`,
            -1700,
          );
      }
    }
    return true;
  }
  const norm = (x) =>
    x instanceof Date
      ? x.getTime()
      : typeof x === "string"
        ? x.toLowerCase()
        : x;
  return norm(value) === norm(cond);
}
function matches(item, kind, cond) {
  if (cond._and) return cond._and.every((c) => matches(item, kind, c));
  if (cond._or) return cond._or.some((c) => matches(item, kind, c));
  if (cond._not) return !matches(item, kind, cond._not);
  for (const [k, v] of Object.entries(cond)) {
    const get = KINDS[kind].props[k];
    if (!get)
      throw new MailScriptError(
        `fake whose: ${kind} has no property ${k}`,
        -1700,
      );
    if (!test(get(item), v)) return false;
  }
  return true;
}

/** An element specifier: resolves lazily; property calls fail when the object is gone. */
function elem(kind, resolve, label) {
  const target = function () {
    return proxyOf(kind, resolve, label);
  };
  const p = new Proxy(target, {
    get(_t, prop) {
      if (prop === RESOLVE) return resolve;
      if (prop === KIND) return kind;
      if (typeof prop === "symbol") return undefined;
      const k = KINDS[kind];
      if (k.colls?.[prop])
        return coll(
          k.colls[prop].kind,
          () => k.colls[prop].list(res(resolve, label)),
          { ...k.colls[prop], owner: () => res(resolve, label) },
        );
      if (k.rel?.[prop]) return () => k.rel[prop](res(resolve, label));
      if (k.props[prop]) return () => k.props[prop](res(resolve, label));
      if (k.special?.[prop]) return k.special[prop](resolve, label);
      if (prop === "then") return undefined;
      return () => {
        throw new MailScriptError(
          `fake: ${kind} has no property ${String(prop)}`,
          -1728,
        );
      };
    },
    set(_t, prop, value) {
      const k = KINDS[kind];
      const setter = k.set?.[prop];
      if (!setter)
        throw new MailScriptError(
          `fake: can't set ${kind}.${String(prop)}`,
          -10006,
        );
      const v = unwrap(value);
      // Mail resolves an object reference given as a value: a missing one is an error.
      if ((v === null || v === undefined) && value && value[RESOLVE])
        missing(`the object given for ${kind}.${String(prop)}`);
      setter(res(resolve, label), v);
      return true;
    },
    apply() {
      return p;
    },
  });
  return p;
}
const proxyOf = (kind, resolve, label) => elem(kind, resolve, label);
function res(resolve, label) {
  const o = resolve();
  if (o === null || o === undefined) missing(label);
  return o;
}
function unwrap(v) {
  if (v && (typeof v === "function" || typeof v === "object") && v[RESOLVE])
    return v[RESOLVE]();
  return v;
}

/** An element collection: call → elements; .prop() → values of every element; byName/byId/whose/push/[i]. */
function coll(kind, list, opts = {}) {
  const target = function () {};
  const items = () => list() ?? [];
  const self = new Proxy(target, {
    get(_t, prop) {
      if (typeof prop === "symbol") return prop === KIND ? kind : undefined;
      if (prop === "length") return items().length;
      if (/^\d+$/.test(prop)) {
        const i = Number(prop);
        return elem(kind, () => items()[i], `${kind} ${i + 1}`);
      }
      if (prop === "byName")
        return (n) =>
          elem(
            kind,
            () => findByName(kind, items(), n, opts),
            `${kind} "${n}"`,
          );
      if (prop === "byId")
        return (id) =>
          elem(
            kind,
            () => items().find((x) => KINDS[kind].props.id(x) === id),
            `${kind} id ${id}`,
          );
      if (prop === "whose")
        return (cond) =>
          coll(kind, () => items().filter((x) => matches(x, kind, cond)), opts);
      if (prop === "push") return (obj) => opts.push(opts.owner(), unwrap(obj));
      if (prop === "then") return undefined;
      const k = KINDS[kind];
      if (k.colls?.[prop])
        return mapped(k.colls[prop].kind, () =>
          items().map((x) => k.colls[prop].list(x)),
        );
      if (k.props[prop]) return () => items().map((x) => k.props[prop](x));
      if (k.rel?.[prop]) return () => items().map((x) => k.rel[prop](x));
      return () => {
        throw new MailScriptError(
          `fake: ${kind} collection has no property ${prop}`,
          -1728,
        );
      };
    },
    apply() {
      return items().map((x) =>
        elem(kind, () => (items().includes(x) ? x : null), kind),
      );
    },
  });
  return self;
}
/** Per-element sub-collections of a collection (spec.toRecipients.address() → array of arrays). */
function mapped(kind, lists) {
  return new Proxy(function () {}, {
    get(_t, prop) {
      if (typeof prop === "symbol" || prop === "then") return undefined;
      if (prop === "whose")
        return (cond) =>
          mapped(kind, () =>
            lists().map((l) => l.filter((x) => matches(x, kind, cond))),
          );
      const k = KINDS[kind];
      if (k.props[prop])
        return () => lists().map((l) => l.map((x) => k.props[prop](x)));
      return () => {
        throw new MailScriptError(
          `fake: mapped ${kind} has no property ${prop}`,
          -1728,
        );
      };
    },
    apply() {
      return lists().map((l) => l.map((x) => elem(kind, () => x, kind)));
    },
  });
}
function findByName(kind, list, name, opts) {
  if (opts.byPath) return opts.byPath(opts.owner?.(), name);
  return list.find((x) => KINDS[kind].props.name(x) === name);
}

// ------------------------------------------------------------------ kinds (Mail's classes)
let W; // the world of the script being run
const acctElem = (a) =>
  a
    ? elem(
        "account",
        () => (W.accounts.includes(a) ? a : null),
        `account "${a.name}"`,
      )
    : null;
const mbElem = (m) =>
  m ? elem("mailbox", () => m, `mailbox "${m.name}"`) : null;
const msgElem = (m) =>
  m
    ? elem(
        "message",
        () => (m.mailbox?.messages.includes(m) ? m : null),
        `message id ${m.id}`,
      )
    : null;

const KINDS = {
  account: {
    props: {
      name: (a) => a.name,
      id: (a) => a.id,
      emailAddresses: (a) => a.emails.slice(),
      fullName: (a) => a.fullName,
      enabled: (a) => a.enabled,
      accountType: (a) => a.type,
      userName: (a) => a.props.userName,
      serverName: (a) => a.props.serverName,
      port: (a) => a.props.port,
      usesSsl: (a) => a.props.usesSsl,
      authentication: (a) => a.props.authentication,
      includeWhenGettingNewMail: (a) => a.props.includeWhenGettingNewMail,
      moveDeletedMessagesToTrash: (a) => a.props.moveDeletedMessagesToTrash,
      emptyTrashFrequency: (a) => a.props.emptyTrashFrequency,
      emptyJunkMessagesFrequency: (a) => a.props.emptyJunkMessagesFrequency,
      emptySentMessagesFrequency: (a) => a.props.emptySentMessagesFrequency,
      emptyTrashOnQuit: (a) => a.props.emptyTrashOnQuit,
      emptyJunkMessagesOnQuit: (a) => a.props.emptyJunkMessagesOnQuit,
      emptySentMessagesOnQuit: (a) => a.props.emptySentMessagesOnQuit,
      storeDraftsOnServer: (a) => typedProp(a, "storeDraftsOnServer"),
      storeSentMessagesOnServer: (a) =>
        typedProp(a, "storeSentMessagesOnServer"),
      storeJunkMailOnServer: (a) => typedProp(a, "storeJunkMailOnServer"),
      storeDeletedMessagesOnServer: (a) =>
        typedProp(a, "storeDeletedMessagesOnServer"),
      messageCaching: (a) => typedProp(a, "messageCaching"),
      compactMailboxesWhenClosing: (a) =>
        typedProp(a, "compactMailboxesWhenClosing"),
      bigMessageWarningSize: (a) => typedProp(a, "bigMessageWarningSize"),
      delayedMessageDeletionInterval: (a) =>
        typedProp(a, "delayedMessageDeletionInterval"),
      deleteMailOnServer: (a) => typedProp(a, "deleteMailOnServer"),
      deleteMessagesWhenMovedFromInbox: (a) =>
        typedProp(a, "deleteMessagesWhenMovedFromInbox"),
    },
    rel: {
      deliveryAccount: (a) =>
        a.smtp ? elem("smtp", () => a.smtp, "smtp server") : null,
      container: () => missing("container of account"),
    },
    colls: {
      mailboxes: {
        kind: "mailbox",
        list: (a) => a.allMailboxes(),
        byPath: (a, n) => a.mailboxByPath(n),
      },
    },
    set: Object.fromEntries([
      ["enabled", (a, v) => (a.enabled = v)],
      ["fullName", (a, v) => (a.fullName = v)],
      ["emailAddresses", (a, v) => (a.emails = v)],
      ["deliveryAccount", (a, v) => (a.smtp = v)],
      ...[
        "includeWhenGettingNewMail",
        "moveDeletedMessagesToTrash",
        "emptyTrashFrequency",
        "emptyJunkMessagesFrequency",
        "emptySentMessagesFrequency",
        "emptyTrashOnQuit",
        "emptyJunkMessagesOnQuit",
        "emptySentMessagesOnQuit",
      ].map((k) => [k, (a, v) => (a.props[k] = v)]),
      ...[...IMAP_PROPS, ...POP_PROPS].map((k) => [
        k,
        (a, v) => {
          typedProp(a, k);
          a.props[k] = v;
        },
      ]),
    ]),
  },
  smtp: {
    props: {
      name: (s) => s.name,
      serverName: (s) => s.serverName,
      port: (s) => s.port,
      usesSsl: (s) => s.usesSsl,
      userName: (s) => s.userName,
      enabled: (s) => s.enabled,
    },
  },
  mailbox: {
    props: {
      name: (m) => m.name,
      unreadCount: (m) => m.messages.filter((x) => !x.read).length,
    },
    rel: {
      account: (m) => acctElem(m.account),
      container: (m) =>
        m.parent ? mbElem(m.parent) : m.account ? acctElem(m.account) : null,
    },
    colls: {
      messages: { kind: "message", list: (m) => m.messages },
      mailboxes: { kind: "mailbox", list: (m) => m.children },
    },
    set: {
      // undoRenames: the server reverts a rename made by script (seen with Outlook).
      name: (m, v) => {
        if (!(W.undoRenames && m.account)) m.name = v;
      },
    },
  },
  unified: {
    props: { name: (u) => u.name },
    colls: { mailboxes: { kind: "mailbox", list: (u) => u.list() } },
  },
  message: {
    props: {
      id: (m) => m.id,
      subject: (m) => m.subject,
      sender: (m) => m.sender,
      replyTo: (m) => m.replyTo,
      dateReceived: (m) => m.date,
      dateSent: (m) => m.dateSent,
      readStatus: (m) => m.read,
      flaggedStatus: (m) => m.flagged,
      flagIndex: (m) => (m.flagged ? m.flagIndex : -1),
      junkMailStatus: (m) => m.junk,
      wasRepliedTo: (m) => m.replied,
      wasForwarded: (m) => m.forwarded,
      wasRedirected: (m) => m.redirected,
      backgroundColor: (m) => m.bg,
      messageId: (m) => m.messageId,
      messageSize: (m) => m.source().length,
      content: (m) => m.content,
      source: (m) => m.source(),
      allHeaders: (m) => m.allHeaders(),
    },
    rel: { mailbox: (m) => mbElem(m.mailbox) },
    colls: {
      toRecipients: { kind: "recipient", list: (m) => m.to },
      ccRecipients: { kind: "recipient", list: (m) => m.cc },
      bccRecipients: { kind: "recipient", list: (m) => m.bcc },
      headers: { kind: "header", list: (m) => m.headerList() },
      mailAttachments: { kind: "attachment", list: (m) => m.attachments },
    },
    set: {
      readStatus: (m, v) => (m.read = !!v),
      flaggedStatus: (m, v) => {
        m.flagged = !!v;
        if (v && m.flagIndex < 0) m.flagIndex = 0;
      },
      flagIndex: (m, v) => {
        m.flagIndex = v;
        m.flagged = v >= 0;
      },
      junkMailStatus: (m, v) => (m.junk = !!v),
      backgroundColor: (m, v) => (m.bg = v),
      deletedStatus: () => {
        throw new MailScriptError("Mail crashed (setting deletedStatus)", -609);
      },
    },
  },
  recipient: {
    props: { name: (r) => r.name || null, address: (r) => r.address },
  },
  header: {
    props: { name: (h) => h.name.toLowerCase(), content: (h) => h.content },
  },
  attachment: {
    props: {
      name: (a) => a.name,
      mimeType: (a) => a.mimeType,
      fileSize: (a) => a.data.length,
      downloaded: (a) => a.downloaded,
      id: (a) => a.name,
    },
  },
  outgoing: {
    props: {
      id: (o) => o.id,
      subject: (o) => o.subject,
      sender: (o) => o.sender ?? "",
      visible: (o) => o.visible,
    },
    colls: {
      toRecipients: {
        kind: "recipient",
        list: (o) => o.to,
        push: (o, r) => o.to.push(r),
      },
      ccRecipients: {
        kind: "recipient",
        list: (o) => o.cc,
        push: (o, r) => o.cc.push(r),
      },
      bccRecipients: {
        kind: "recipient",
        list: (o) => o.bcc,
        push: (o, r) => o.bcc.push(r),
      },
    },
    special: {
      content: (resolve) => richText(resolve),
    },
    set: {
      subject: (o, v) => (o.subject = v),
      sender: (o, v) => (o.sender = v),
      // Setting content replaces the whole rich text, attachments included (as in Mail).
      content: (o, v) => {
        o.content = String(v);
        o.attachments = [];
      },
      visible: (o, v) => (o.visible = !!v),
      messageSignature: (o, v) => (o.signature = v),
    },
  },
  rule: {
    props: Object.fromEntries(
      [
        "name",
        "enabled",
        "allConditionsMustBeMet",
        "shouldMoveMessage",
        "shouldCopyMessage",
        "markRead",
        "markFlagged",
        "markFlagIndex",
        "deleteMessage",
        "colorMessage",
        "highlightTextUsingColor",
        "forwardMessage",
        "forwardText",
        "redirectMessage",
        "replyText",
        "playSound",
        "runScript",
        "stopEvaluatingRules",
      ].map((k) => [k, (r) => r[k]]),
    ),
    rel: {
      moveMessage: (r) => mbElem(r.moveMessage),
      copyMessage: (r) => mbElem(r.copyMessage),
    },
    colls: {
      ruleConditions: {
        kind: "condition",
        list: (r) => r.conditions,
        push: (r, c) => r.conditions.push(c),
      },
    },
    set: Object.fromEntries(
      [
        "name",
        "enabled",
        "allConditionsMustBeMet",
        "shouldMoveMessage",
        "shouldCopyMessage",
        "markRead",
        "markFlagged",
        "markFlagIndex",
        "deleteMessage",
        "colorMessage",
        "highlightTextUsingColor",
        "forwardMessage",
        "forwardText",
        "redirectMessage",
        "replyText",
        "playSound",
        "runScript",
        "stopEvaluatingRules",
        "moveMessage",
        "copyMessage",
      ].map((k) => [k, (r, v) => (r[k] = v)]),
    ),
  },
  condition: {
    props: {
      ruleType: (c) => c.ruleType,
      qualifier: (c) => c.qualifier,
      expression: (c) => c.expression,
      header: (c) => c.header,
    },
    set: {
      ruleType: (c, v) => (c.ruleType = v),
      qualifier: (c, v) => (c.qualifier = v),
      expression: (c, v) => (c.expression = v),
      header: (c, v) => (c.header = v),
    },
  },
  signature: {
    props: { name: (s) => s.name, content: (s) => s.content },
    set: { content: (s, v) => (s.content = v), name: (s, v) => (s.name = v) },
  },
  viewer: {
    props: {},
    rel: {},
    special: {
      selectedMailboxes: () => () => W.viewerSelection.map((m) => mbElem(m)),
    },
  },
};

/** om.content: callable (text) with an attachments collection. */
function richText(resolveOm) {
  const o = () => res(resolveOm, "outgoing message");
  return new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "attachments")
        return coll(
          "attachmentFile",
          () => o().attachments.map((p) => ({ path: p })),
          { push: (_owner, a) => o().attachments.push(a.path), owner: o },
        );
      if (typeof prop === "symbol" || prop === "then") return undefined;
      return undefined;
    },
    apply() {
      return o().content;
    },
  });
}
KINDS.attachmentFile = {
  props: { name: (a) => String(a.path).split("/").pop() },
};

// ------------------------------------------------------------------ the Mail application object
function unifiedElem(kind) {
  const names = {
    inbox: "Inbox",
    drafts: "Drafts",
    sent: "Sent",
    trash: "Trash",
    junk: "Junk",
    outbox: "Outbox",
  };
  return elem(
    "unified",
    () => ({
      name: names[kind],
      list: () => W.accounts.map((a) => a.special[kind]).filter(Boolean),
    }),
    kind,
  );
}
function outgoingFrom(props) {
  return {
    id: null,
    subject: props.subject ?? "",
    sender: props.sender ?? null,
    content: props.content ?? "",
    visible: props.visible ?? true,
    to: [],
    cc: [],
    bcc: [],
    attachments: [],
    signature: null,
    messageId: newMid(),
    unattached: true,
  };
}
function mailApp() {
  const outgoingColl = coll("outgoing", () => W.outgoing, {
    owner: () => W,
    push: (_w, om) => {
      om.id = newId();
      om.unattached = false;
      W.outgoing.push(om);
    },
  });
  const app = {
    accounts: coll("account", () => W.accounts, {}),
    mailboxes: coll("mailbox", () => W.local.flatMap((t) => t.all()), {
      owner: () => W,
      byPath: (_w, n) => W.mailbox(null, n),
    }),
    outgoingMessages: outgoingColl,
    rules: coll("rule", () => W.rules, {
      owner: () => W,
      push: (_w, r) => W.rules.push(r),
    }),
    signatures: coll("signature", () => W.signatures, {
      owner: () => W,
      push: (_w, s) => W.signatures.push(s),
    }),
    smtpServers: coll("smtp", () => W.smtp, {}),
    messageViewers: coll("viewer", () => [{}], {}),
    inbox: () => unifiedElem("inbox"),
    draftsMailbox: () => unifiedElem("drafts"),
    sentMailbox: () => unifiedElem("sent"),
    trashMailbox: () => unifiedElem("trash"),
    junkMailbox: () => unifiedElem("junk"),
    outbox: () => unifiedElem("outbox"),
    selection: () => W.selection.map((m) => msgElem(m)),
    running: () => true,
    applicationVersion: () => "16.0",
    selectedSignature: () => W.selectedSignature,
    activate: () => W.calls.push({ cmd: "activate" }),
    checkForNewMail: (o) =>
      W.calls.push({
        cmd: "checkForNewMail",
        account: o?.for ? unwrap(o.for).name : null,
      }),
    synchronize: (o) =>
      W.calls.push({ cmd: "synchronize", account: unwrap(o.with).name }),
    importMailMailbox: (o) =>
      W.calls.push({ cmd: "import", path: String(o.at) }),
    delete: (spec) => {
      const kind = spec[KIND];
      const o = unwrap(spec);
      if (!o) missing(kind);
      W.calls.push({ cmd: "delete", kind });
      if (kind === "message") return W.deleteMessage(o);
      if (kind === "rule") return void W.rules.splice(W.rules.indexOf(o), 1);
      if (kind === "signature")
        return void W.signatures.splice(W.signatures.indexOf(o), 1);
      if (kind === "recipient") {
        for (const om of W.outgoing)
          for (const k of ["to", "cc", "bcc"])
            om[k] = om[k].filter((x) => x !== o);
        return;
      }
      if (kind === "condition")
        throw new MailScriptError(
          "Mail crashed (deleting a rule condition)",
          -609,
        );
      if (kind === "outgoing") return; // Mail ignores deleting compose messages
      throw new MailScriptError(`fake: can't delete ${kind}`, -10000);
    },
    move: (spec, o) => {
      W.calls.push({ cmd: "move" });
      const m = unwrap(spec) ?? missing("message");
      const dest = unwrap(o.to);
      const moved = W.moveMessage(m, dest, false);
      // Outlook-style server refusing a folder made by script: the message comes back, new id.
      if (
        W.undoMovesInto.includes(`${dest.account?.name ?? ""}:${dest.path()}`)
      )
        W.moveMessage(moved, m.mailbox, false);
    },
    duplicate: (spec, o) => {
      W.calls.push({ cmd: "duplicate" });
      W.moveMessage(unwrap(spec) ?? missing("message"), unwrap(o.to), true);
    },
    make: (o) => {
      if (o.new !== "mailbox")
        throw new MailScriptError(`fake: can't make ${o.new}`, -10000);
      const at = o.at ? unwrap(o.at) : null;
      ensurePath(at ? at.top : W.local, at, o.withProperties.name);
      W.calls.push({ cmd: "make mailbox", name: o.withProperties.name });
    },
    save: (spec, saveOpts) => {
      const kind = spec[KIND];
      const o = unwrap(spec);
      if (kind === "outgoing") {
        W.calls.push({ cmd: "save outgoing", id: o.id });
        return W.saveDraft(o);
      }
      if (kind === "attachment") {
        // Mail writes the file (downloading it first if needed) to `in`.
        const to = saveOpts?.in ? String(saveOpts.in) : null;
        W.calls.push({ cmd: "save attachment", name: o.name, path: to });
        if (to) writeSavedAttachment(to, o.data);
        return;
      }
      throw new MailScriptError(`fake: can't save ${kind}`, -10000);
    },
    send: (spec) => {
      const om = unwrap(spec);
      W.calls.push({ cmd: "send", id: om.id });
      const ok = W.sendOutgoing(om);
      if (ok && om.visible) W.outgoing = W.outgoing.filter((x) => x !== om);
      return ok;
    },
    close: (spec) => {
      const om = unwrap(spec);
      W.calls.push({ cmd: "close", id: om?.id });
      if (om && om.visible) W.outgoing = W.outgoing.filter((x) => x !== om); // hidden ones can't be closed
    },
    reply: (spec, o) => composeFrom(unwrap(spec), "reply", o),
    forward: (spec, o) => composeFrom(unwrap(spec), "forward", o),
    redirect: (spec, o) => composeFrom(unwrap(spec), "redirect", o),
    OutgoingMessage: (props) =>
      elem("outgoing", () => holder(props), "outgoing message"),
    ToRecipient: (p) => ({
      [RESOLVE]: () => ({ name: p.name ?? "", address: p.address }),
    }),
    CcRecipient: (p) => ({
      [RESOLVE]: () => ({ name: p.name ?? "", address: p.address }),
    }),
    BccRecipient: (p) => ({
      [RESOLVE]: () => ({ name: p.name ?? "", address: p.address }),
    }),
    Attachment: (p) => {
      const path = String(p.fileName);
      if (!existsSync(path))
        throw new MailScriptError(`Can't get file "${path}".`, -43);
      return { [RESOLVE]: () => ({ path }) };
    },
    Rule: (p) => ({ [RESOLVE]: () => newRule(p) }),
    RuleCondition: (p) => ({
      [RESOLVE]: () => ({
        ruleType: p.ruleType,
        qualifier: p.qualifier ?? "does contain value",
        expression: p.expression ?? "",
        header: p.header ?? "",
      }),
    }),
    Signature: (p) => ({
      [RESOLVE]: () => ({ name: p.name, content: p.content ?? "" }),
    }),
  };
  for (const k of Object.keys(W.settings)) app[k] = () => W.settings[k];
  // Unattached OutgoingMessage holders: the same object is pushed later.
  const holders = new WeakMap();
  function holder(props) {
    if (!holders.has(props)) holders.set(props, outgoingFrom(props));
    return holders.get(props);
  }
  return new Proxy(app, {
    set(_t, prop, value) {
      if (prop === "selectedSignature") W.selectedSignature = value;
      else if (prop in W.settings) W.settings[prop] = unwrap(value);
      else
        throw new MailScriptError(
          `fake: can't set Mail.${String(prop)}`,
          -10006,
        );
      return true;
    },
  });
}
function composeFrom(m, how, o) {
  // Mail doesn't stack prefixes: replying to "Re: x" gives "Re: x".
  const prefix = how === "reply" ? "Re: " : how === "forward" ? "Fwd: " : "";
  const has = how === "reply" ? /^\s*re\s*:/i : /^\s*(fwd?|fw)\s*:/i;
  const om = outgoingFrom({
    subject: prefix && !has.test(m.subject) ? prefix + m.subject : m.subject,
    visible: o?.openingWindow !== false,
  });
  om.id = newId();
  om.unattached = false;
  if (how === "reply") om.to.push(parseRecipient(m.replyTo));
  // Mail's Forward keeps the original attachments.
  if (how === "forward") om.attachments = m.attachments.map((a) => a.name);
  om.content = how === "redirect" ? m.content : `\n\n> ${m.content}`;
  W.outgoing.push(om);
  W.calls.push({ cmd: how, id: om.id });
  return elem("outgoing", () => om, "outgoing message");
}

// ------------------------------------------------------------------ AppleScript emulation
function runAppleScript(world, script, args) {
  if (
    script.includes("make new outgoing message with properties {subject:subj")
  )
    return composeScript(world, args);
  if (script.includes("set oid to (item 1 of argv) as integer")) {
    const om = world.outgoing.find((x) => x.id === Number(args[0]));
    if (!om)
      throw new MailScriptError(
        `Can't get outgoing message id ${args[0]}.`,
        -1728,
      );
    world.calls.push({ cmd: "style", runs: args.length - 1 });
    return "ok";
  }
  if (script.includes("set selected mailboxes of message viewer 1")) {
    const mb = world.mailbox(args[0] || null, args[1]);
    if (!mb)
      throw new MailScriptError(`Can't get mailbox "${args[1]}".`, -1728);
    world.viewerSelection = [mb];
    world.calls.push({ cmd: "select mailbox", path: args[1] });
    return "";
  }
  if (script.includes("make new rule at before rule")) {
    const idx = Number(args[0]) - 1;
    world.rules.splice(idx, 0, newRule({ name: args[1], enabled: false }));
    return "";
  }
  world.calls.push({ cmd: "raw applescript", script });
  return world.scriptResult;
}

function composeScript(world, args) {
  const [subj, body0, bodyFile, snd, rcptText, attText, sig, act, , ...runs] =
    args;
  // Large bodies arrive as a file: `read (POSIX file …) as «class utf8»`.
  if (bodyFile && !existsSync(bodyFile))
    throw new MailScriptError(`Can't get POSIX file "${bodyFile}".`, -43);
  const om = outgoingFrom({
    subject: subj,
    content: bodyFile ? readFileSync(bodyFile, "utf8") : body0,
    visible: true,
    sender: snd || null,
  });
  om.id = newId();
  om.unattached = false;
  world.outgoing.push(om);
  try {
    if (rcptText)
      for (const rec of rcptText.split("\u001e")) {
        const [k, name, address] = rec.split("\u001f");
        om[k].push({ name, address });
      }
    let fails = 0;
    for (const r of runs) {
      const [s, e] = r.split("|").map(Number);
      if (!(s >= 1 && e >= s && e <= om.content.length)) fails++;
    }
    om.styleRuns = runs.length - fails;
    if (sig) {
      const s = world.signatures.find((x) => x.name === sig);
      if (!s) throw new MailScriptError(`Can't get signature "${sig}".`, -1728);
      om.signature = s;
    }
    if (attText)
      for (const p of attText.split("\u001e")) {
        if (!existsSync(p))
          throw new MailScriptError(`Can't get POSIX file "${p}".`, -1728);
        om.attachments.push(p);
      }
    let status;
    if (act === "draft") {
      world.saveDraft(om);
      world.outgoing = world.outgoing.filter((x) => x !== om);
      status = "saved_to_drafts";
    } else if (act === "send") {
      status = world.sendOutgoing(om) ? "sent" : "send_failed";
      world.outgoing = world.outgoing.filter((x) => x !== om);
    } else {
      world.calls.push({ cmd: "activate" });
      status = "open_in_compose_window";
    }
    world.calls.push({ cmd: `compose ${act}`, id: om.id });
    return `${om.id}|${status}|${fails}`;
  } catch (e) {
    world.outgoing = world.outgoing.filter((x) => x !== om);
    throw e;
  }
}

// ------------------------------------------------------------------ public runner
export class FakeMail {
  constructor(spec) {
    this.world = spec instanceof World ? spec : new World(spec);
    this.scripts = []; // every script run: { language, length }
    this.failNext = null; // { error, errorNumber } to make the next script fail
  }
  /** Executor for setExecutor(): runs JXA in a sandbox, emulates AppleScript. */
  run = async (language, script, args) => {
    this.scripts.push({ language, size: script.length });
    if (this.failNext) {
      const f = this.failNext;
      this.failNext = null;
      throw new MailScriptError(f.message, f.errorNumber);
    }
    if (language === "AppleScript")
      return runAppleScript(this.world, script, args);
    return runJxa(this.world, script, args);
  };
}

function runJxa(world, script, args) {
  W = world;
  const app = mailApp();
  const ctx = vm.createContext({
    Application: (name) => {
      if (name !== "Mail")
        throw new MailScriptError(`fake: unknown application ${name}`, -1728);
      return app;
    },
    Path: (p) => ({ toString: () => p, path: p }),
    delay: () => {},
    ObjC: { import: () => {}, unwrap: (x) => x },
    // Enough of the ObjC bridge for readUtf8() (large arguments arrive as a file).
    $: {
      NSUTF8StringEncoding: 4,
      NSString: {
        stringWithContentsOfFileEncodingError: (p) =>
          readFileSync(String(p), "utf8"),
      },
    },
    console,
  });
  const value = vm.runInContext(script, ctx, { timeout: 10_000 });
  // Raw scripts (run_mail_script) have no run(): osascript prints the last value.
  if (typeof ctx.run !== "function")
    return value === undefined || value === null
      ? ""
      : typeof value === "string"
        ? value
        : JSON.stringify(value);
  const out = ctx.run(args);
  return out === undefined || out === null ? "" : String(out);
}
