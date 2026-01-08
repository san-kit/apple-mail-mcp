import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, resolve as resolvePath, sep } from "node:path";

/**
 * Server configuration from APPLE_MAIL_* environment variables and/or
 * command-line flags (--read-only, --addresses=me@x.com, ...). Flags win over
 * env. Unknown APPLE_MAIL_* variables and flags are rejected, so a typo can
 * never silently widen access.
 */

export type Capability =
  | "read" // list, search, read, export (always on)
  | "organize" // flags, read state, move, copy, archive, junk, create/rename mailboxes
  | "compose" // drafts and compose windows (never sends)  — permission name "draft"
  | "send" // anything that makes mail leave the Mac
  | "delete" // move to Trash, empty, delete mailboxes/rules/signatures
  | "settings" // app preferences, account settings, rules, signatures, import (affect all accounts)
  | "script"; // raw AppleScript/JXA escape hatch

export type ConfirmKind = "send" | "delete" | "organize" | "settings";

interface MailboxRule {
  /** Account entry (name, email or id), "On My Mac", or "*" for every allowed account. */
  account: string;
  /** Mailbox path or alias; `*` wildcards make it a glob. */
  pattern: string;
  glob: boolean;
}

interface AddressRule {
  /** Lower-cased pattern, e.g. "me@x.com", "*@x.com". */
  pattern: string;
  /** "!pattern" excludes. */
  exclude: boolean;
}

export interface Config {
  /** Human label: read-only, default or custom. */
  mode: string;
  /** APPLE_MAIL_READ_ONLY=true was set. */
  readOnly: boolean;
  allow: Record<Exclude<Capability, "read">, boolean>;
  accounts: string[] | null;
  addresses: AddressRule[] | null;
  mailboxes: MailboxRule[] | null;
  allowedRecipients: string[] | null;
  confirm: Set<ConfirmKind>;
  attachmentDirs: string[] | "*";
  outputDirs: string[];
  maxBulk: number;
  auditLog: string | null;
  disabledTools: Set<string>;
  timeoutMs: number;
  maxResponseChars: number;
  warnings: string[];
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const KEYS = [
  "READ_ONLY",
  "PERMISSIONS",
  "ACCOUNTS",
  "ADDRESSES",
  "MAILBOXES",
  "ALLOWED_RECIPIENTS",
  "CONFIRM",
  "ATTACHMENT_DIRS",
  "OUTPUT_DIRS",
  "MAX_BULK",
  "AUDIT_LOG",
  "DISABLED_TOOLS",
  "TIMEOUT_MS",
  "MAX_RESPONSE_CHARS",
] as const;
type Key = (typeof KEYS)[number];

/** Permission names users write → capabilities. */
const PERMISSION_NAMES: Record<string, Array<keyof Config["allow"]>> = {
  read: [],
  organize: ["organize"],
  draft: ["compose"],
  drafts: ["compose"],
  compose: ["compose"],
  send: ["send", "compose"],
  delete: ["delete"],
  settings: ["settings"],
  scripts: ["script"],
  all: ["organize", "compose", "send", "delete", "settings"],
};

export const DEFAULT_PERMISSIONS = "organize,draft";

export function parseBool(key: string, v: string): boolean {
  const s = v.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off", ""].includes(s)) return false;
  throw new ConfigError(`${key} must be true or false, got "${v}"`);
}

/** Split a comma/newline separated list; "\," keeps a literal comma. */
export function parseList(v: string): string[] {
  return v
    .split(/(?<!\\)[,\n]/)
    .map((s) => s.replace(/\\,/g, ",").trim())
    .filter(Boolean);
}

export function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return resolvePath(homedir(), p.slice(2));
  return resolvePath(p);
}

function realOrResolved(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** "Work:Clients/Acme", "Clients/*", "On My Mac:Projects", "me@x.com:INBOX". */
export function parseMailboxRule(entry: string): MailboxRule {
  const i = entry.indexOf(":");
  const account = i > 0 ? entry.slice(0, i).trim() : "*";
  const pattern = (i > 0 ? entry.slice(i + 1) : entry)
    .trim()
    .replace(/^\/+|\/+$/g, "");
  if (!pattern)
    throw new ConfigError(
      `Invalid mailbox rule "${entry}": empty mailbox path`,
    );
  return { account: account || "*", pattern, glob: pattern.includes("*") };
}

/** Recipient / address patterns: "bob@x.com", "*@acme.com", "@acme.com", "acme.com", "*.acme.com". */
export function normalizeRecipientPattern(p: string): string {
  let s = p.trim().toLowerCase();
  if (s.startsWith("@")) s = `*${s}`;
  if (!s.includes("@")) s = `*@${s}`; // bare domain
  return s;
}

/** Regex source for an address pattern ("*" never crosses "@"). */
export function addressPatternSource(pattern: string): string {
  return `^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^@]*")}$`;
}

export function recipientAllowed(
  address: string,
  patterns: string[] | null,
): boolean {
  if (!patterns) return true;
  const a = address.trim().toLowerCase();
  return patterns.some((p) => new RegExp(addressPatternSource(p)).test(a));
}

/** "me@x.com", "*@x.com", "x.com", "!other@x.com" (exclude). */
function parseAddressRule(entry: string): AddressRule {
  const exclude = entry.trim().startsWith("!");
  const pattern = normalizeRecipientPattern(entry.trim().replace(/^!\s*/, ""));
  if (!/^[^@\s]+@[^@\s]+$/.test(pattern) || pattern === "*@*")
    throw new ConfigError(
      `APPLE_MAIL_ADDRESSES: "${entry}" is not an address or address pattern (e.g. me@x.com, *@x.com, !other@x.com)`,
    );
  return { pattern, exclude };
}

/** Does this address match the rules? Exclusions win; at least one include must match. */
export function addressAllowed(
  address: string,
  rules: AddressRule[] | null,
): boolean {
  if (!rules) return true;
  const a = address.trim().toLowerCase();
  let ok = false;
  for (const r of rules) {
    if (!new RegExp(addressPatternSource(r.pattern)).test(a)) continue;
    if (r.exclude) return false;
    ok = true;
  }
  return ok;
}

function defaultProjectDir(): string | null {
  const cwd = realOrResolved(process.cwd());
  const home = realOrResolved(homedir());
  // Only treat the working directory as a project folder when it is inside home (not home itself or "/").
  return cwd !== home && cwd.startsWith(home + sep) ? cwd : null;
}

function dirList(
  key: string,
  v: string | undefined,
  defaults: string[],
): string[] {
  const list = v === undefined ? defaults : parseList(v);
  return list.map((d) => {
    // Checked before expanding: expandHome would turn "Documents" into <working folder>/Documents.
    if (!isAbsolute(d) && d !== "~" && !d.startsWith("~/"))
      throw new ConfigError(`${key}: "${d}" is not an absolute path (use /full/path or ~/path)`);
    return realOrResolved(expandHome(d));
  });
}

/** Turn "--read-only", "--addresses=me@x.com" into { READ_ONLY: "true", ADDRESSES: "me@x.com" }. */
export function parseArgs(argv: string[]): Partial<Record<Key, string>> {
  const out: Partial<Record<Key, string>> = {};
  for (const arg of argv) {
    const m = arg.match(/^--([a-z0-9-]+)(?:=(.*))?$/s);
    if (!m)
      throw new ConfigError(
        `Unknown argument "${arg}". Flags look like --read-only or --addresses=me@x.com.`,
      );
    const key = m[1].toUpperCase().replace(/-/g, "_");
    if (!KEYS.includes(key as Key))
      throw new ConfigError(
        `Unknown flag --${m[1]}. Valid flags: ${KEYS.map((k) => `--${k.toLowerCase().replace(/_/g, "-")}`).join(", ")}`,
      );
    out[key as Key] = m[2] ?? "true";
  }
  return out;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  argv: string[] = process.argv.slice(2),
): Config {
  const raw: Partial<Record<Key, string>> = {};
  const warnings: string[] = [];

  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || !k.startsWith("APPLE_MAIL_")) continue;
    const key = k.slice("APPLE_MAIL_".length);
    if (!KEYS.includes(key as Key))
      throw new ConfigError(
        `Unknown setting ${k}. Valid settings: ${KEYS.map((x) => `APPLE_MAIL_${x}`).join(", ")}`,
      );
    // An empty value means "not set": settings forms in AI apps send "" for blank fields,
    // and a blank field must never silently switch off a safety feature (e.g. CONFIRM).
    if (v.trim() !== "") raw[key as Key] = v;
  }
  for (const [k, v] of Object.entries(parseArgs(argv)))
    if (v !== undefined && v.trim() !== "") raw[k as Key] = v;

  // ---- permissions
  const allow: Config["allow"] = {
    organize: false,
    compose: false,
    send: false,
    delete: false,
    settings: false,
    script: false,
  };
  const permList = parseList(
    (raw.PERMISSIONS?.trim() ? raw.PERMISSIONS : DEFAULT_PERMISSIONS).toLowerCase(),
  );
  for (const name of permList) {
    if (name === "none") continue;
    const caps = PERMISSION_NAMES[name];
    if (!caps)
      throw new ConfigError(
        `APPLE_MAIL_PERMISSIONS: unknown permission "${name}" (use organize, draft, send, delete, settings, scripts, all or none)`,
      );
    for (const c of caps) allow[c] = true;
  }
  const readOnly =
    raw.READ_ONLY !== undefined &&
    parseBool("APPLE_MAIL_READ_ONLY", raw.READ_ONLY);
  if (readOnly) {
    if (raw.PERMISSIONS?.trim() && Object.values(allow).some(Boolean))
      warnings.push(
        "APPLE_MAIL_PERMISSIONS ignored: APPLE_MAIL_READ_ONLY=true allows reading only.",
      );
    for (const k of Object.keys(allow) as Array<keyof Config["allow"]>)
      allow[k] = false;
  }
  const mode =
    readOnly || !Object.values(allow).some(Boolean)
      ? "read-only"
      : !raw.PERMISSIONS?.trim()
        ? "default"
        : "custom";

  // ---- scope
  const accounts = raw.ACCOUNTS?.trim() ? parseList(raw.ACCOUNTS) : null;
  const addresses = raw.ADDRESSES?.trim()
    ? parseList(raw.ADDRESSES).map(parseAddressRule)
    : null;
  if (addresses && !addresses.some((r) => !r.exclude))
    throw new ConfigError(
      "APPLE_MAIL_ADDRESSES needs at least one address to include (only exclusions were given).",
    );
  const mailboxes = raw.MAILBOXES?.trim()
    ? parseList(raw.MAILBOXES).map(parseMailboxRule)
    : null;
  const allowedRecipients = raw.ALLOWED_RECIPIENTS?.trim()
    ? parseList(raw.ALLOWED_RECIPIENTS).map(normalizeRecipientPattern)
    : null;

  if (allow.script && (accounts || addresses || mailboxes || allowedRecipients))
    throw new ConfigError(
      "The scripts permission cannot be combined with account/address/mailbox/recipient limits: raw scripts would bypass them.",
    );

  // ---- confirmations
  const confirm = new Set<ConfirmKind>();
  // Nothing but separators (e.g. ",") counts as empty → default, never "no confirmations".
  const confirmList = raw.CONFIRM === undefined ? [] : parseList(raw.CONFIRM.toLowerCase());
  const confirmRaw = confirmList.length ? confirmList : ["send", "delete"];
  for (const c of confirmRaw) {
    if (c === "none") continue;
    if (c === "all") {
      ["send", "delete", "organize", "settings"].forEach((x) =>
        confirm.add(x as ConfirmKind),
      );
      continue;
    }
    if (!["send", "delete", "organize", "settings"].includes(c))
      throw new ConfigError(
        `APPLE_MAIL_CONFIRM: unknown value "${c}" (use send, delete, organize, settings, all or none)`,
      );
    confirm.add(c as ConfirmKind);
  }
  if (confirmRaw.includes("none") && confirmRaw.length > 1)
    throw new ConfigError(
      'APPLE_MAIL_CONFIRM: "none" cannot be combined with other values',
    );

  // ---- files
  const project = defaultProjectDir();
  const attachmentDirs: string[] | "*" =
    raw.ATTACHMENT_DIRS?.trim() === "*"
      ? "*"
      : dirList("APPLE_MAIL_ATTACHMENT_DIRS", raw.ATTACHMENT_DIRS, [
          "~/Downloads",
          "~/Documents",
          "~/Desktop",
          "~/Library/Mobile Documents/com~apple~CloudDocs",
          ...(project ? [project] : []),
        ]);
  const outputDirs = dirList("APPLE_MAIL_OUTPUT_DIRS", raw.OUTPUT_DIRS, [
    "~/Downloads",
    ...(project ? [project] : []),
    tmpdir(),
  ]);

  const num = (key: Key, def: number, min: number, max: number) => {
    const v = raw[key];
    if (v === undefined || v.trim() === "") return def;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max)
      throw new ConfigError(
        `APPLE_MAIL_${key} must be an integer between ${min} and ${max}, got "${v}"`,
      );
    return n;
  };

  let auditLog: string | null = expandHome(
    "~/Library/Logs/apple-mail-mcp/audit.log",
  );
  if (raw.AUDIT_LOG !== undefined) {
    const v = raw.AUDIT_LOG.trim();
    if (["off", "false", "0", "none"].includes(v.toLowerCase())) auditLog = null;
    else if (!isAbsolute(v) && !v.startsWith("~/"))
      throw new ConfigError(`APPLE_MAIL_AUDIT_LOG: "${v}" is not an absolute path (use /full/path, ~/path or off)`);
    else auditLog = expandHome(v);
  }

  return {
    mode,
    readOnly,
    allow,
    accounts,
    addresses,
    mailboxes,
    allowedRecipients,
    confirm,
    attachmentDirs,
    outputDirs,
    maxBulk: num("MAX_BULK", 100, 1, 5000),
    auditLog,
    disabledTools: new Set(
      raw.DISABLED_TOOLS ? parseList(raw.DISABLED_TOOLS) : [],
    ),
    timeoutMs: num("TIMEOUT_MS", 180_000, 5_000, 3_600_000),
    maxResponseChars: num("MAX_RESPONSE_CHARS", 60_000, 2_000, 2_000_000),
    warnings,
  };
}

/** Accounts, addresses or mailboxes are limited: global tools (rules, signatures, preferences…) are hidden. */
export function isScoped(cfg: Config): boolean {
  return !!(cfg.accounts || cfg.addresses || cfg.mailboxes);
}

