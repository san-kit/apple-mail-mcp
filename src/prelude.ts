/**
 * JXA helper library prepended to every script sent to Mail (after the
 * `var POLICY = {...}` line written by osa.ts). Runs inside osascript.
 *
 * Access limits are enforced HERE, at the point where accounts, mailboxes and
 * messages are looked up, so no tool can reach outside them:
 *   findAccount / allowedAccountNames  — only permitted accounts exist
 *   resolveMailbox / concreteMailboxes / allMailboxes / getMsg — only permitted mailboxes
 *
 * Must not contain backticks or "${" (it lives in a template literal).
 */
export const PRELUDE = String.raw`
var Mail = Application('Mail');

function fail(msg) { throw new Error(msg); }
/** Read a UTF-8 file (large arguments are passed this way). */
function readUtf8(p) { ObjC.import('Foundation'); return ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(p, $.NSUTF8StringEncoding, null)); }
function safe(f, d) {
  if (d === undefined) d = null;
  try { var v = f(); return v === undefined || v === null ? d : v; } catch (e) { return d; }
}
function iso(d) { if (!d) return null; try { return d.toISOString(); } catch (e) { return null; } }
function exists(spec) { try { spec.name(); return true; } catch (e) { return false; } }
function clip(s, n) { s = s === undefined || s === null ? '' : String(s); return n && s.length > n ? s.slice(0, n) : s; }
function lc(s) { return String(s === undefined || s === null ? '' : s).toLowerCase(); }
function addrOf(s) { var m = String(s || '').match(/<([^>]+)>/); return lc(m ? m[1] : s).trim(); }
/**
 * Addresses in a From/Reply-To header value, one per entry (entries split at commas
 * outside quotes): an entry's bracketed address if it has one, else its bare address.
 * An address that only appears inside a display name is never picked up.
 */
function headerAddresses(v) {
  var s = String(v || ''), parts = [], cur = '', quoted = false, out = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if (c === '"') quoted = !quoted;
    if (c === ',' && !quoted) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  for (var j = 0; j < parts.length; j++) {
    var br = parts[j].match(/<([^>]+)>/), bare = parts[j].match(/[^\s<>,;:"'()[\]]+@[^\s<>,;:"'()[\]]+\.[^\s<>,;:"'()[\]]+/);
    if (br) out.push(lc(br[1]).trim()); else if (bare) out.push(lc(bare[0]));
  }
  return uniq(out);
}

var FLAG_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'];
var SPECIAL_PROP = { inbox: 'inbox', drafts: 'draftsMailbox', sent: 'sentMailbox', trash: 'trashMailbox', junk: 'junkMailbox', outbox: 'outbox' };
var ALIASES = {
  'inbox': 'inbox', 'all inboxes': 'inbox',
  'drafts': 'drafts', 'draft': 'drafts', 'all drafts': 'drafts',
  'sent': 'sent', 'sent messages': 'sent', 'sent mail': 'sent', 'sent items': 'sent', 'all sent': 'sent',
  'trash': 'trash', 'deleted': 'trash', 'deleted messages': 'trash', 'deleted items': 'trash', 'bin': 'trash', 'all trash': 'trash',
  'junk': 'junk', 'spam': 'junk', 'junk email': 'junk', 'all junk': 'junk',
  'outbox': 'outbox',
  'archive': 'archive', 'archives': 'archive'
};
var ARCHIVE_NAMES = ['Archive', 'Archives', '[Gmail]/All Mail', '[Google Mail]/All Mail', 'All Mail', 'Archive Folder'];
var LOCAL_NAMES = { 'on my mac': 1, 'local': 1 };
var NOT_AVAILABLE = ' (not found, or outside the accounts/mailboxes this server may access)';
// Outlook / Microsoft accounts (shown by Mail as type unknown or exchange) may keep folders
// created or renamed by script only on this Mac: the server undoes moves into them and renames.
var FOLDER_SYNC_RISK = ['unknown', 'exchange'];
var FOLDER_NOTE = 'Outlook/Exchange accounts may not accept folders created or renamed by script: if a move into it is undone or the name reverts, create or rename the folder in Mail or on the web instead.';

// ---------------------------------------------------------------- access policy

var __acctInfo = null;
function acctInfo() {
  if (__acctInfo) return __acctInfo;
  var names = safe(function () { return Mail.accounts.name(); }, []), ids = safe(function () { return Mail.accounts.id(); }, []), out = [];
  for (var i = 0; i < names.length; i++) {
    var a = Mail.accounts.byName(names[i]);
    out.push({ name: names[i], id: lc(ids[i]), emails: safe(function () { return a.emailAddresses(); }, []).map(lc) });
  }
  __acctInfo = out;
  return out;
}
function infoFor(name) { var all = acctInfo(); for (var i = 0; i < all.length; i++) if (all[i].name === name) return all[i]; return null; }
function entryMatches(info, entry) { return lc(info.name) === entry || info.id === entry || info.emails.indexOf(entry) >= 0; }
function scoped() { return !!(POLICY && (POLICY.accounts || POLICY.mailboxes || POLICY.addresses)); }

// ---- address scope (APPLE_MAIL_ADDRESSES): only mail sent to/from these addresses is visible
var EMAIL_RE = /[^\s<>,;:"'()[\]]+@[^\s<>,;:"'()[\]]+\.[^\s<>,;:"'()[\]]+/g;
function addressScoped() { return !!(POLICY && POLICY.addresses); }
var __addrRules = null;
function addrPermitted(a) {
  if (!addressScoped()) return true;
  if (!__addrRules) __addrRules = POLICY.addresses.map(function (r) { return { re: new RegExp(r.re), exclude: r.exclude }; });
  var x = lc(a).trim(), ok = false;
  for (var i = 0; i < __addrRules.length; i++) if (__addrRules[i].re.test(x)) { if (__addrRules[i].exclude) return false; ok = true; }
  return ok;
}
function emailsIn(v) {
  var s = Array.isArray(v) ? v.join(' ') : String(v === undefined || v === null ? '' : v);
  return (s.match(EMAIL_RE) || []).map(lc);
}
/** True if any of the given sender/recipient/Original-Recipient values is a permitted address. */
function involvesAllowed(parts) {
  for (var i = 0; i < parts.length; i++) { var es = emailsIn(parts[i]); for (var j = 0; j < es.length; j++) if (addrPermitted(es[j])) return true; }
  return false;
}
/** Fast pre-filter Mail evaluates itself ("all headers contain …"); exact check follows. */
function identityWhose() {
  if (!addressScoped() || !POLICY.needles || !POLICY.needles.length) return null;
  var any = POLICY.needles.map(function (n) { return { allHeaders: { _contains: n } }; });
  return any.length === 1 ? any[0] : { _or: any };
}
function andWhose(a, b) { if (!a) return b; if (!b) return a; return { _and: [a, b] }; }
/** Per-message permission flags for a specifier, in its id order (bulk: 4 Apple events). */
function identityMask(spec, n) {
  var mask = [];
  if (!addressScoped()) { for (var k = 0; k < n; k++) mask.push(true); return mask; }
  var s = safe(function () { return spec.sender(); }, []), to = safe(function () { return spec.toRecipients.address(); }, []), cc = safe(function () { return spec.ccRecipients.address(); }, []);
  var orig = safe(function () { return spec.headers.whose({ name: 'original-recipient' }).content(); }, []);
  for (var i = 0; i < n; i++) mask.push(involvesAllowed([addrOf(s[i]), to[i], cc[i], firstOf(orig[i])]));
  return mask;
}
function msgPermitted(m) {
  if (!addressScoped()) return true;
  return involvesAllowed([
    addrOf(safe(function () { return m.sender(); }, '')),
    safe(function () { return m.toRecipients.address(); }, []),
    safe(function () { return m.ccRecipients.address(); }, []),
    firstOf(safe(function () { return m.headers.whose({ name: 'original-recipient' }).content(); }, []))
  ]);
}
/**
 * Only the sender's real address counts (never its display name: "pat@x.com" <evil@y.com>
 * isn't from pat@x.com), and only the topmost Original-Recipient: the receiving server
 * adds it last, so it sits above any header a sender may have forged.
 */
function firstOf(v) { return Array.isArray(v) ? (v.length ? v[0] : '') : (v || ''); }
/** Messages of a mailbox visible under the policy: { spec, ids, mask } (spec may be a whose-specifier). */
function visibleSpec(mb, cond) {
  var c = andWhose(cond || null, identityWhose()), spec = c ? mb.messages.whose(c) : mb.messages;
  var ids = safe(function () { return spec.id(); }, []);
  return { spec: spec, ids: ids, mask: identityMask(spec, ids.length) };
}
/** total / unread / flagged counting only visible messages. */
function mailboxCounts(mb) {
  if (!addressScoped()) return { total: safe(function () { return mb.messages.length; }, 0), unread: safe(function () { return mb.unreadCount(); }, 0) };
  var v = visibleSpec(mb, null), rd = safe(function () { return v.spec.readStatus(); }, []), fl = safe(function () { return v.spec.flaggedStatus(); }, []), o = { total: 0, unread: 0, flagged: 0 };
  for (var i = 0; i < v.ids.length; i++) if (v.mask[i]) { o.total++; if (!rd[i]) o.unread++; if (fl[i]) o.flagged++; }
  return o;
}

var __allowed = null;
function allowedAccountNames() {
  if (__allowed) return __allowed;
  if (!scoped()) { __allowed = safe(function () { return Mail.accounts.name(); }, []); return __allowed; }
  __allowed = acctInfo().filter(function (info) {
    if (POLICY.accounts && !POLICY.accounts.some(function (e) { return entryMatches(info, e); })) return false;
    if (POLICY.mailboxes && !POLICY.mailboxes.some(function (r) { return r.account === '*' || entryMatches(info, r.account); })) return false;
    if (POLICY.addresses && !info.emails.some(addrPermitted)) return false;
    return true;
  }).map(function (x) { return x.name; });
  return __allowed;
}
function localPermitted() { return !POLICY || POLICY.local !== false; }

function globRe(pat) { return new RegExp('^' + pat.replace(/[.+?^$()|[\]\\{}]/g, '\\$&').replace(/\*/g, '.*') + '$'); }
var __rulePath = {};
function rulePath(r, accountName) {
  var p = lc(r.pattern), kind = ALIASES[p];
  if (!kind || r.glob) return p;
  var key = kind + '\u0000' + accountName;
  if (!(key in __rulePath)) {
    var sp = accountName ? specialMailbox(kind, Mail.accounts.byName(accountName)) : null;
    __rulePath[key] = sp ? lc(sp.path) : (accountName ? null : p);
  }
  return __rulePath[key];
}
function ruleApplies(r, accountName) {
  if (r.account === '*') return true;
  if (accountName === null) return LOCAL_NAMES[r.account] === 1;
  var info = infoFor(accountName);
  return !!info && entryMatches(info, r.account);
}
function mailboxPermitted(accountName, path) {
  if (accountName === null || accountName === undefined) { if (!localPermitted()) return false; accountName = null; }
  else if (allowedAccountNames().indexOf(accountName) < 0) return false;
  if (!POLICY || !POLICY.mailboxes) return true;
  var p = lc(path);
  for (var i = 0; i < POLICY.mailboxes.length; i++) {
    var r = POLICY.mailboxes[i];
    if (!ruleApplies(r, accountName)) continue;
    var pat = rulePath(r, accountName);
    if (pat === null) continue;
    if (r.glob ? globRe(pat).test(p) : (p === pat || p.indexOf(pat + '/') === 0)) return true;
  }
  return false;
}
function assertPermitted(r) { if (!mailboxPermitted(r.account, r.path)) fail('Mailbox "' + r.path + '" is not available' + NOT_AVAILABLE + '.'); return r; }

/** Addresses the MCP may send from (null = any). */
function allowedSenderAddresses() {
  if (!scoped()) return null;
  var names = allowedAccountNames(), out = [];
  for (var i = 0; i < names.length; i++) out = out.concat(infoFor(names[i]).emails.filter(addrPermitted));
  return out;
}
function senderPermitted(sender) { var a = allowedSenderAddresses(); return !a || a.indexOf(addrOf(sender)) >= 0; }
function defaultSender() {
  if (!scoped()) return null;
  var names = allowedAccountNames();
  for (var i = 0; i < names.length; i++) {
    var a = Mail.accounts.byName(names[i]), em = safe(function () { return a.emailAddresses(); }, []).filter(addrPermitted);
    if (em.length) { var fn = safe(function () { return a.fullName(); }, ''); return fn ? fn + ' <' + em[0] + '>' : em[0]; }
  }
  return null;
}

// ---------------------------------------------------------------- accounts

function findAccount(name) {
  if (name === undefined || name === null || name === '') return null;
  var names = allowedAccountNames(), s = String(name), l = lc(s), i = names.indexOf(s), k;
  if (i < 0) for (k = 0; k < names.length; k++) if (lc(names[k]) === l) { i = k; break; }
  if (i < 0) for (k = 0; k < names.length; k++) if (entryMatches(infoFor(names[k]), l)) { i = k; break; }
  if (i < 0) fail('Account "' + s + '" is not available' + NOT_AVAILABLE + '. Accounts: ' + (names.join(', ') || '(none)') + (localPermitted() ? '; omit account for On My Mac mailboxes.' : '.'));
  return Mail.accounts.byName(names[i]);
}

// ---------------------------------------------------------------- mailboxes

function mbAccountName(mb) { return safe(function () { var a = mb.account(); return a ? a.name() : null; }, null); }

/** Full "Parent/Child" path. Account top-level mailboxes have the account as a pseudo-container. */
function mailboxPath(mb, inAccount) {
  var parts = [mb.name()], cur = mb;
  for (var d = 0; d < 30; d++) {
    var c;
    try { c = cur.container(); if (!c) break; c.name(); } catch (e) { break; }
    if (inAccount) { var up = true; try { c.container().name(); } catch (e2) { up = false; } if (!up) break; }
    parts.unshift(c.name());
    cur = c;
  }
  return parts.join('/');
}

/** Every mailbox path of an account (acct) or On My Mac (acct = null), unfiltered; cached per script run. */
var __allPaths = {};
function allPaths(acct) {
  var key = acct ? 'a\u0000' + acct.name() : 'local';
  if (!__allPaths[key]) {
    var mbs = safe(function () { return (acct || Mail).mailboxes(); }, []), out = [];
    for (var i = 0; i < mbs.length; i++) { var p = safe(function () { return mailboxPath(mbs[i], !!acct); }); if (p) out.push(p); }
    __allPaths[key] = out;
  }
  return __allPaths[key];
}

/** Paths of the permitted mailboxes in an account (acct) or On My Mac (acct = null). */
function scopePaths(acct) {
  var an = acct ? acct.name() : null;
  if (!acct && !localPermitted()) return [];
  return allPaths(acct).filter(function (p) { return mailboxPermitted(an, p); });
}

/** Gmail shows labels and its own virtual folders under "[Gmail]/" ("[Google Mail]/" in some countries). */
var GMAIL_PREFIX = /^\[(gmail|google mail)\]\//i;

/**
 * Gmail's "All Mail" (where Mail archives Gmail messages). Its name is localized
 * ("Alle Nachrichten", "Tous les messages"…), so it is found as the biggest
 * [Gmail]/ folder that isn't Sent, Drafts, Trash or Junk: All Mail holds every message.
 */
function gmailAllMail(acct, paths) {
  var g = paths.filter(function (p) { return GMAIL_PREFIX.test(p); });
  if (!g.length) return null;
  var skip = {};
  ['sent', 'drafts', 'trash', 'junk'].forEach(function (k) { var s = specialMailbox(k, acct); if (s) skip[s.path] = 1; });
  var best = null, most = -1;
  for (var i = 0; i < g.length; i++) {
    if (skip[g[i]]) continue;
    var n = safe(function () { return acct.mailboxes.byName(g[i]).messages.length; }, -1);
    if (n > most) { most = n; best = g[i]; }
  }
  return best ? { mb: acct.mailboxes.byName(best), account: acct.name(), path: best } : null;
}

/** Raw special-mailbox lookup (no permission check; callers check). */
function specialMailbox(kind, acct) {
  var i;
  if (kind === 'archive') {
    if (!acct) return null;
    // Only names that really are in the account's mailbox list: Mail also resolves a
    // hidden "Archive" alias for Gmail, which isn't a real folder (and breaks limits).
    var paths = allPaths(acct), lower = paths.map(lc);
    for (i = 0; i < ARCHIVE_NAMES.length; i++) {
      var k = lower.indexOf(lc(ARCHIVE_NAMES[i]));
      if (k >= 0) return { mb: acct.mailboxes.byName(paths[k]), account: acct.name(), path: paths[k] };
    }
    return gmailAllMail(acct, paths);
  }
  var unified = Mail[SPECIAL_PROP[kind]]();
  if (!acct) return { mb: unified, account: null, path: kind, unified: true };
  var an = acct.name(), subs = safe(function () { return unified.mailboxes(); }, []);
  for (i = 0; i < subs.length; i++) {
    if (mbAccountName(subs[i]) === an) {
      var path = mailboxPath(subs[i], true), direct = acct.mailboxes.byName(path);
      return { mb: exists(direct) ? direct : subs[i], account: an, path: path };
    }
  }
  return null;
}

var __mbCache = {};
function resolveMailbox(account, path) {
  var key = String(account === undefined || account === null ? '' : account) + '\u0000' + String(path === undefined || path === null ? '' : path);
  if (!__mbCache[key]) __mbCache[key] = resolveMailbox0(account, path);
  return __mbCache[key];
}
function resolveMailbox0(account, path) {
  var p = String(path === undefined || path === null ? '' : path).replace(/^\/+|\/+$/g, '');
  if (!p) fail('mailbox is required');
  var acct = findAccount(account), l = lc(p), kind = ALIASES[l] || null, i;
  if (acct) {
    var an = acct.name(), mb = acct.mailboxes.byName(p);
    if (exists(mb) && mailboxPermitted(an, p)) return { mb: mb, account: an, path: p };
    if (kind) { var sp = specialMailbox(kind, acct); if (sp && mailboxPermitted(an, sp.path)) return sp; }
    var paths = scopePaths(acct);
    for (i = 0; i < paths.length; i++) if (lc(paths[i]) === l) return { mb: acct.mailboxes.byName(paths[i]), account: an, path: paths[i] };
    fail('Mailbox "' + p + '" is not available in account "' + an + '"' + NOT_AVAILABLE + '. Mailboxes: ' + (paths.join(', ') || '(none)'));
  }
  if (localPermitted()) {
    var lm = Mail.mailboxes.byName(p);
    if (exists(lm) && mailboxPermitted(null, p)) return { mb: lm, account: null, path: p };
  }
  if (kind && kind !== 'archive') return specialMailbox(kind, null);
  var names = allowedAccountNames(), hits = [];
  for (i = 0; i < names.length; i++) {
    var a = Mail.accounts.byName(names[i]), m2 = a.mailboxes.byName(p);
    if (exists(m2) && mailboxPermitted(names[i], p)) hits.push({ mb: m2, account: names[i], path: p });
    else if (kind === 'archive') { var ar = specialMailbox('archive', a); if (ar && mailboxPermitted(names[i], ar.path)) hits.push(ar); }
  }
  if (hits.length === 1) return hits[0];
  // "archive" without an account: every visible account's archive (like the unified aliases).
  if (hits.length > 1 && kind === 'archive') return { unified: true, account: null, path: 'archive', parts: hits };
  if (hits.length > 1) fail('Mailbox "' + p + '" exists in several accounts (' + hits.map(function (h) { return h.account; }).join(', ') + '); pass account.');
  fail('Mailbox "' + p + '" is not available' + NOT_AVAILABLE + '. Call list_mailboxes for valid paths (nested: "Parent/Child"; aliases: inbox, sent, drafts, trash, junk, archive).');
}

/** Expand unified mailboxes ("All Inboxes"…) into permitted per-account mailboxes. */
function concreteMailboxes(r) {
  if (!r.unified) return [assertPermitted(r)];
  if (r.parts) return r.parts;
  var subs = safe(function () { return r.mb.mailboxes(); }, []), out = [];
  for (var i = 0; i < subs.length; i++) {
    var an = mbAccountName(subs[i]), path = mailboxPath(subs[i], an !== null);
    if (!mailboxPermitted(an, path)) continue;
    var direct = an ? Mail.accounts.byName(an).mailboxes.byName(path) : Mail.mailboxes.byName(path);
    out.push({ mb: exists(direct) ? direct : subs[i], account: an, path: path });
  }
  if (!out.length) fail('No permitted mailbox matches "' + r.path + '".');
  return out;
}

/** Every permitted mailbox of the given accounts (all permitted accounts + On My Mac when names is empty). */
function allMailboxes(accountNames, opts) {
  opts = opts || {};
  var acctList = accountNames && accountNames.length ? accountNames.map(function (n) { return findAccount(n).name(); }) : allowedAccountNames();
  var out = [], i, j;
  for (i = 0; i < acctList.length; i++) {
    var a = Mail.accounts.byName(acctList[i]), an = acctList[i], skip = {};
    if (!opts.includeDisabled && safe(function () { return a.enabled(); }, true) === false) continue;
    if (!opts.includeTrash) { var t = specialMailbox('trash', a); if (t) skip[t.path] = 1; }
    if (!opts.includeJunk) { var jk = specialMailbox('junk', a); if (jk) skip[jk.path] = 1; }
    if (opts.skipSent) { var se = specialMailbox('sent', a); if (se) skip[se.path] = 1; }
    if (opts.skipDrafts) { var dr = specialMailbox('drafts', a); if (dr) skip[dr.path] = 1; }
    var paths = scopePaths(a);
    for (j = 0; j < paths.length; j++) if (!skip[paths[j]]) out.push({ mb: a.mailboxes.byName(paths[j]), account: an, path: paths[j] });
  }
  if (!accountNames || !accountNames.length) {
    var lp = scopePaths(null);
    for (j = 0; j < lp.length; j++) {
      if (!opts.includeTrash && /^(Deleted Messages|Trash)$/i.test(lp[j])) continue;
      if (lp[j] === 'Outbox' || lp[j] === 'SendLater') continue;
      out.push({ mb: Mail.mailboxes.byName(lp[j]), account: null, path: lp[j] });
    }
  }
  return out;
}

function label(r) { return (r.account ? r.account : 'On My Mac') + ' › ' + r.path; }

// ---------------------------------------------------------------- messages

function findById(id, account) {
  var targets = allMailboxes(account ? [account] : null, { includeTrash: true, includeJunk: true }), hits = [];
  for (var i = 0; i < targets.length; i++) {
    var ids = safe(function () { return targets[i].mb.messages.whose({ id: id }).id(); }, []);
    if (ids.length && !msgPermitted(targets[i].mb.messages.byId(id))) ids = [];
    if (ids.length) hits.push(targets[i]);
  }
  if (!hits.length) fail('Message id ' + id + ' is not available' + NOT_AVAILABLE + '. Ids change when a message is moved; search again.');
  // Gmail shows one email under the same id in several label folders: prefer the most real one (inbox first).
  hits.sort(function (a, b) { return folderRank(a) - folderRank(b); });
  return hits[0];
}

function getMsg(ref) {
  if (!ref || ref.id === undefined || ref.id === null) fail('message reference {account, mailbox, id} is required');
  var id = Number(ref.id), r;
  if (ref.mailbox) {
    r = resolveMailbox(ref.account, ref.mailbox);
    if (r.unified) fail('Use the concrete mailbox (with account) returned by list/search tools, not the unified "' + ref.mailbox + '" mailbox.');
    assertPermitted(r);
  } else r = findById(id, ref.account);
  var m = r.mb.messages.byId(id);
  try { m.id(); } catch (e) { fail('Message id ' + id + ' is not in ' + label(r) + '. Ids change when a message is moved; search again.'); }
  if (!msgPermitted(m)) fail('Message id ' + id + ' is not available' + NOT_AVAILABLE + '.');
  return { m: m, account: r.account, mailbox: r.path, r: r };
}

function recips(spec) {
  var n = safe(function () { return spec.name(); }, []), a = safe(function () { return spec.address(); }, []), o = [];
  for (var i = 0; i < a.length; i++) o.push(n[i] ? n[i] + ' <' + a[i] + '>' : a[i]);
  return o;
}
function recipObjs(spec) {
  var n = safe(function () { return spec.name(); }, []), a = safe(function () { return spec.address(); }, []), o = [];
  for (var i = 0; i < a.length; i++) o.push(n[i] ? { name: n[i], address: a[i] } : { address: a[i] });
  return o;
}

function summarize(m, account, mailbox, o) {
  o = o || {};
  var s = { id: m.id(), account: account, mailbox: mailbox };
  s.date = iso(safe(function () { return m.dateReceived(); }));
  s.from = safe(function () { return m.sender(); }, '');
  s.subject = safe(function () { return m.subject(); }, '');
  s.read = safe(function () { return m.readStatus(); });
  s.flagged = safe(function () { return m.flaggedStatus(); }, false);
  if (s.flagged) s.flag_color = FLAG_COLORS[safe(function () { return m.flagIndex(); }, -1)] || null;
  if (o.recipients) { s.to = recips(m.toRecipients); var cc = recips(m.ccRecipients); if (cc.length) s.cc = cc; }
  if (o.attachments) s.attachments = safe(function () { return m.mailAttachments.length; }, 0);
  if (o.preview) s.preview = clip(String(safe(function () { return m.content(); }, '')).replace(/\s+/g, ' ').trim(), o.preview);
  return s;
}
/** summarize(), or null when the message is gone (a server sync removed or moved it meanwhile). */
function summarizeIfThere(m, account, mailbox, o) {
  try { return summarize(m, account, mailbox, o); } catch (e) { return null; }
}

/** Build a Mail "whose" clause from filters that Mail evaluates itself. */
function buildWhose(f) {
  var c = [];
  if (f.unread === true) c.push({ readStatus: false });
  if (f.unread === false) c.push({ readStatus: true });
  if (f.flag_color) c.push({ flagIndex: FLAG_COLORS.indexOf(f.flag_color) });
  else if (f.flagged === true || f.flagged === false) c.push({ flaggedStatus: f.flagged });
  if (f.junk === true || f.junk === false) c.push({ junkMailStatus: f.junk });
  if (f.replied === true || f.replied === false) c.push({ wasRepliedTo: f.replied });
  if (f.since) c.push({ dateReceived: { _greaterThanEquals: new Date(f.since) } });
  if (f.before) c.push({ dateReceived: { _lessThan: new Date(f.before) } });
  if (f.from) c.push({ sender: { _contains: f.from } });
  if (f.subject) c.push({ subject: { _contains: f.subject } });
  if (f.body) c.push({ content: { _contains: f.body } });
  if (f.message_id) c.push({ messageId: f.message_id.replace(/^<|>$/g, '') });
  if (f.query) {
    var any = [{ subject: { _contains: f.query } }, { sender: { _contains: f.query } }];
    if (f.query_in_body) any.push({ content: { _contains: f.query } });
    c.push({ _or: any });
  }
  if (!c.length) return null;
  return c.length === 1 ? c[0] : { _and: c };
}

function postMatch(m, f) {
  if (f.to) {
    var needle = lc(f.to);
    var all = lc(recips(m.toRecipients).concat(recips(m.ccRecipients), recips(m.bccRecipients)).join(' '));
    if (all.indexOf(needle) < 0) return false;
  }
  if (f.has_attachments === true || f.has_attachments === false) {
    var n = safe(function () { return m.mailAttachments.length; }, 0);
    if ((n > 0) !== f.has_attachments) return false;
  }
  return true;
}
function needsPost(f) { return !!f.to || f.has_attachments === true || f.has_attachments === false; }

/**
 * How "real" a mailbox is, for choosing between copies of one message: the inbox (0),
 * other folders (1), Gmail's virtual folders such as All Mail, Important, Starred (2).
 */
/** Gmail-style accounts (labels shown as folders), where one message can sit in several folders. */
var __labels = {};
function hasLabels(an) {
  if (!an) return false;
  if (!(an in __labels)) __labels[an] = allPaths(Mail.accounts.byName(an)).some(function (p) { return GMAIL_PREFIX.test(p); });
  return __labels[an];
}

/** path -> kind (inbox, sent, drafts, trash, junk) of an account's special mailboxes. */
var __special = {};
function specialPaths(an) {
  if (!(an in __special)) {
    var a = Mail.accounts.byName(an), o = {};
    ['inbox', 'sent', 'drafts', 'trash', 'junk'].forEach(function (k) { var s = specialMailbox(k, a); if (s) o[s.path] = k; });
    __special[an] = o;
  }
  return __special[an];
}
function folderRank(t) {
  if (!t.account) return 1;
  var kind = specialPaths(t.account)[t.path];
  if (kind === 'inbox') return 0;
  if (kind) return 1; // Gmail's Sent/Drafts/Spam/Bin live under [Gmail]/ but are real
  return GMAIL_PREFIX.test(t.path) ? 2 : 1;
}

/**
 * Gmail can hold separate server copies of one email with the same Message-ID (older
 * draft versions). Delete those in the account's non-Trash mailboxes so a deleted email
 * is really gone. skipIds: ids NOT to touch: the kept draft, and messages just deleted.
 * Mail gives a Gmail message the SAME id in every label folder; deleting it a second time
 * through another folder makes Mail upload extra copies to Bin while the original stays,
 * so each id is handled once. Returns how many were removed.
 */
function removeOtherCopies(accountName, mids, skipIds) {
  if (!accountName || !mids.length || !hasLabels(accountName)) return 0;
  var targets = allMailboxes([accountName], { includeJunk: true }), removed = 0, done = {};
  (skipIds || []).forEach(function (x) { done[x] = 1; });
  var cond = mids.length === 1 ? { messageId: mids[0] } : { _or: mids.map(function (m) { return { messageId: m }; }) };
  for (var i = 0; i < targets.length; i++) {
    var ids = safe(function () { return targets[i].mb.messages.whose(cond).id(); }, []);
    for (var j = 0; j < ids.length; j++) {
      if (done[ids[j]]) continue;
      done[ids[j]] = 1;
      try { Mail.delete(targets[i].mb.messages.byId(ids[j])); removed++; } catch (e) {}
    }
  }
  return removed;
}

/**
 * {id, date} of matching messages across mailboxes, newest first (or oldest first).
 * With several mailboxes of a Gmail-style account, copies of one message (same
 * Message-ID: INBOX + Important + All Mail are labels on one email) are counted once,
 * keeping the copy in the most real folder. Elsewhere copies are separate emails.
 */
function collect(targets, f) {
  var cond = buildWhose(f), out = [], seen = {}, dedupe = targets.length > 1;
  for (var i = 0; i < targets.length; i++) {
    var t = targets[i], v = visibleSpec(t.mb, cond);
    if (!v.ids.length) continue;
    var dates = safe(function () { return v.spec.dateReceived(); }, []);
    var mids = dedupe && hasLabels(t.account) ? safe(function () { return v.spec.messageId(); }, []) : [];
    for (var j = 0; j < v.ids.length; j++) {
      if (!v.mask[j]) continue;
      var e = { id: v.ids[j], t: t, d: dates[j] ? dates[j].getTime() : 0 };
      if (mids[j]) {
        var key = (t.account || '') + '\u0000' + mids[j];
        if (key in seen) { var k = seen[key]; if (folderRank(t) < folderRank(out[k].t)) out[k] = e; continue; }
        seen[key] = out.length;
      }
      out.push(e);
    }
  }
  out.sort(function (a, b) { return f.oldest_first ? a.d - b.d : b.d - a.d; });
  return out;
}

function pageOf(entries, f, offset, limit, sumOpts) {
  var post = needsPost(f), res = [], matched = 0, gone = 0, i = 0;
  for (; i < entries.length && res.length < limit; i++) {
    var e = entries[i], m = e.t.mb.messages.byId(e.id);
    if (post && !postMatch(m, f)) continue;
    if (matched++ < offset) continue;
    var row = summarizeIfThere(m, e.t.account, e.t.path, sumOpts);
    if (row) res.push(row); else { gone++; matched--; }
  }
  var out = { messages: res, offset: offset };
  if (post) out.has_more = i < entries.length;
  else { out.total = entries.length - gone; out.has_more = i < entries.length; }
  return out;
}

/** Targets for a "where" filter: one mailbox (alias/unified allowed) or all permitted mailboxes. */
function whereTargets(w) {
  if (w.mailbox) return concreteMailboxes(resolveMailbox(w.account, w.mailbox));
  return allMailboxes(w.account ? [w.account] : null, { includeTrash: !!w.include_trash, includeJunk: !!w.include_junk });
}

// ---------------------------------------------------------------- compose

function addRecipients(om, p) {
  var kinds = [['to', 'ToRecipient', 'toRecipients'], ['cc', 'CcRecipient', 'ccRecipients'], ['bcc', 'BccRecipient', 'bccRecipients']];
  for (var k = 0; k < kinds.length; k++) {
    var list = (p && p[kinds[k][0]]) || [];
    for (var i = 0; i < list.length; i++) {
      var props = { address: list[i].address };
      if (list[i].name) props.name = list[i].name;
      om[kinds[k][2]].push(Mail[kinds[k][1]](props));
    }
  }
}
function clearRecipients(om, kind) {
  var coll = om[kind + 'Recipients'];
  for (var n = coll.length - 1; n >= 0; n--) Mail.delete(coll[n]);
}
function attachFiles(om, paths) {
  for (var i = 0; i < (paths || []).length; i++) om.content.attachments.push(Mail.Attachment({ fileName: Path(paths[i]) }));
  if (paths && paths.length) delay(Math.min(5, 0.5 + paths.length * 0.5));
}
/** "me@x.com" -> "Account Full Name <me@x.com>" (as Mail itself sends), unless a name is given. */
function senderWithName(from) {
  if (!from || /</.test(from)) return from;
  var a = addrOf(from), all = acctInfo();
  for (var i = 0; i < all.length; i++) if (all[i].emails.indexOf(a) >= 0) {
    var fn = safe(function () { return Mail.accounts.byName(all[i].name).fullName(); }, '');
    return fn ? fn + ' <' + a + '>' : a;
  }
  return from;
}
/**
 * Which of the user's addresses to answer or forward a message from: the address it
 * was delivered to (Original-Recipient, To, Cc) if this server may use it, else the
 * first permitted address of the message's own account, else Mail's default.
 */
function ownSenderFor(g) {
  var m = g.m, info = g.account ? infoFor(g.account) : null, own = info ? info.emails : [];
  var addressed = emailsIn(firstOf(safe(function () { return m.headers.whose({ name: 'original-recipient' }).content(); }, [])))
    .concat(safe(function () { return m.toRecipients.address(); }, []).map(lc), safe(function () { return m.ccRecipients.address(); }, []).map(lc));
  for (var i = 0; i < addressed.length; i++) if (own.indexOf(addressed[i]) >= 0 && addrPermitted(addressed[i])) return senderWithName(addressed[i]);
  var usable = own.filter(addrPermitted);
  if (usable.length) return senderWithName(usable[0]);
  return scoped() ? defaultSender() : null;
}
function checkSender(from) {
  if (!from) return;
  var allowed = allowedSenderAddresses(), want = addrOf(from);
  var all = allowed || [].concat.apply([], acctInfo().map(function (x) { return x.emails; }));
  if (all.indexOf(want) < 0) fail('from must be one of your ' + (allowed ? 'permitted ' : '') + 'account addresses: ' + all.join(', '));
}
function outgoingInfo(om) {
  return {
    outgoing_id: safe(function () { return om.id(); }),
    subject: safe(function () { return om.subject(); }, ''),
    from: safe(function () { return om.sender(); }, ''),
    to: recips(om.toRecipients), cc: recips(om.ccRecipients), bcc: recips(om.bccRecipients),
    attachments: safe(function () { return om.content.attachments.length; }, 0),
    visible: safe(function () { return om.visible(); })
  };
}
/** An open compose window by id (invisible compose messages, e.g. left by other tools, are ignored). */
function outgoingById(id) {
  var om = Mail.outgoingMessages.byId(id);
  try { om.id(); } catch (e) { fail('No open compose message with outgoing_id ' + id + '; see list_outgoing_messages.'); }
  if (safe(function () { return om.visible(); }, true) === false) fail('No open compose message with outgoing_id ' + id + '; see list_outgoing_messages.');
  if (!senderPermitted(safe(function () { return om.sender(); }, ''))) fail('That compose message belongs to an account this server may not access.');
  return om;
}

/** Sorted, lower-cased To+Cc+Bcc addresses: identifies "the same email" among drafts. */
function recipientKey(m) {
  return addressKey(recipObjs(m.toRecipients).concat(recipObjs(m.ccRecipients), recipObjs(m.bccRecipients)).map(function (r) { return r.address; }));
}
/** Unique, lower-cased, sorted addresses joined: servers drop duplicate recipients. */
function addressKey(list) { return uniq(list.map(lc)).sort().join(','); }
function uniq(list) { var seen = {}, out = []; for (var i = 0; i < list.length; i++) if (!seen[list[i]]) { seen[list[i]] = 1; out.push(list[i]); } return out; }

/** Recent drafts (newest first) with this subject AND these recipients: copies of the email this call wrote. */
function recentCopies(subject, sinceMs, want) {
  var names = allowedAccountNames(), out = [];
  for (var i = 0; i < names.length; i++) {
    var d = specialMailbox('drafts', Mail.accounts.byName(names[i]));
    if (!d) continue;
    var spec = d.mb.messages.whose({ _and: [{ subject: subject }, { dateReceived: { _greaterThanEquals: new Date(sinceMs) } }] });
    var ids = safe(function () { return spec.id(); }, []), dates = safe(function () { return spec.dateReceived(); }, []);
    for (var j = 0; j < ids.length; j++) {
      var m = d.mb.messages.byId(ids[j]);
      // A same-subject draft to other people is a different email: never touch it.
      if (safe(function () { return recipientKey(m); }, null) === want) out.push({ m: m, id: ids[j], d: dates[j] ? dates[j].getTime() : 0, box: d });
    }
  }
  out.sort(function (a, b) { return b.d - a.d; });
  return out;
}

/** The draft saved by this call; Mail sometimes keeps an extra autosaved copy of it, which is removed. */
function settleDraft(subject, t0, want) {
  var found = [];
  for (var tries = 0; tries < 20 && !found.length; tries++) {
    if (tries) delay(0.75);
    found = recentCopies(subject, t0 - 10000, want);
  }
  if (!found.length) return { draft: null };
  var keep = found[0], removed = 0, handled = [keep.id];
  for (var k = 1; k < found.length; k++) { handled.push(found[k].id); try { Mail.delete(found[k].m); removed++; } catch (e) {} }
  // Gmail: older server versions of this draft (same Message-ID, other ids) can linger in All Mail.
  var mid = safe(function () { return keep.m.messageId(); });
  if (mid) removed += removeOtherCopies(keep.box.account, [mid], handled);
  return { draft: { account: keep.box.account, mailbox: keep.box.path, id: keep.id }, duplicates_removed: removed };
}

/** action: open (leave the window for the user), draft (save to Drafts and close), send (Mail closes it). */
function finish(om, action, t0) {
  var info = outgoingInfo(om);
  if (action === 'send') {
    var sent = Mail.send(om);
    info.status = sent === false ? 'send_failed' : 'sent';
    delete info.visible; delete info.outgoing_id;
    return info;
  }
  if (action === 'draft') {
    var subject = info.subject, want = recipientKey(om);
    Mail.save(om);
    // Close right away: an open compose message keeps re-saving itself (deleted drafts come back).
    Mail.close(om, { saving: 'no' });
    info.status = 'saved_to_drafts';
    delete info.outgoing_id; delete info.visible;
    var s = settleDraft(subject, t0 || Date.now(), want);
    if (s.draft) info.draft = s.draft;
    if (s.duplicates_removed) info.duplicates_removed = s.duplicates_removed;
    return info;
  }
  Mail.activate();
  info.status = 'open_in_compose_window';
  return info;
}
`;
