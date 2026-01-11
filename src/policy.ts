import {
  addressPatternSource,
  type Capability,
  type Config,
  type ConfirmKind,
  isScoped,
  recipientAllowed,
} from "./config.js";

export class PolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyError";
  }
}

const LOCAL = new Set(["on my mac", "local"]);

/** Longest literal piece of an address pattern, used as a fast "all headers contain" pre-filter. */
function needleOf(pattern: string): string {
  return pattern.split("*").sort((a, b) => b.length - a.length)[0] ?? "";
}

/** Policy object embedded into every JXA script (see prelude.ts). Entries are lower-cased. */
export function jxaPolicy(cfg: Config) {
  const accounts = cfg.accounts
    ? cfg.accounts.map((a) => a.toLowerCase()).filter((a) => !LOCAL.has(a))
    : null;
  // On My Mac is visible unless accounts/addresses are limited (then only when listed in APPLE_MAIL_ACCOUNTS).
  const localByAccounts = cfg.accounts
    ? cfg.accounts.some((a) => LOCAL.has(a.toLowerCase()))
    : !cfg.addresses;
  const mailboxes = cfg.mailboxes?.map((r) => ({
    account: LOCAL.has(r.account.toLowerCase())
      ? "on my mac"
      : r.account === "*"
        ? "*"
        : r.account.toLowerCase(),
    pattern: r.pattern,
    glob: r.glob,
  }));
  const localByMailboxes =
    !mailboxes ||
    mailboxes.some((r) => r.account === "*" || r.account === "on my mac");
  const includes = cfg.addresses?.filter((r) => !r.exclude) ?? [];
  const needles = includes.map((r) => needleOf(r.pattern));
  return {
    accounts: accounts && accounts.length ? accounts : cfg.accounts ? [] : null,
    local: localByAccounts && localByMailboxes,
    mailboxes: mailboxes ?? null,
    addresses: cfg.addresses
      ? cfg.addresses.map((r) => ({
          re: addressPatternSource(r.pattern),
          exclude: r.exclude,
        }))
      : null,
    // Only pre-filter when every include has a meaningful literal part.
    needles:
      needles.length && needles.every((n) => n.length >= 4)
        ? [...new Set(needles)]
        : [],
  };
}

const CAP_TEXT: Record<Capability, string> = {
  read: "read and search mail, export, save attachments",
  organize:
    "mark read/unread, flag, move, copy, archive, junk, create/rename mailboxes",
  compose: "write drafts and open compose windows",
  send: "send email",
  delete: "move messages to Trash, empty mailboxes into Trash, delete rules and signatures",
  settings: "change Mail preferences, account settings, rules and signatures",
  script: "run raw AppleScript/JXA",
};

const PERMISSION_OF: Record<Capability, string> = {
  read: "read",
  organize: "organize",
  compose: "draft",
  send: "send",
  delete: "delete",
  settings: "settings",
  script: "scripts",
};

export class Policy {
  constructor(readonly cfg: Config) {}

  get scoped() {
    return isScoped(this.cfg);
  }

  can(cap: Capability): boolean {
    return cap === "read" || this.cfg.allow[cap];
  }

  require(cap: Capability, what?: string) {
    if (!this.can(cap))
      throw new PolicyError(
        `Not allowed: ${what ?? CAP_TEXT[cap]} is turned off for this server (${this.settingFor(cap)}). Ask the user to enable it in the MCP server settings if needed.`,
      );
  }

  settingFor(cap: Capability): string {
    if (this.cfg.readOnly) return "APPLE_MAIL_READ_ONLY=true";
    return `add "${PERMISSION_OF[cap]}" to APPLE_MAIL_PERMISSIONS`;
  }

  needsConfirm(kind: ConfirmKind) {
    return this.cfg.confirm.has(kind);
  }

  /** Throws if any recipient is outside APPLE_MAIL_ALLOWED_RECIPIENTS. */
  checkRecipients(addresses: string[]) {
    const bad = addresses.filter(
      (a) => !recipientAllowed(a, this.cfg.allowedRecipients),
    );
    if (bad.length)
      throw new PolicyError(
        `Not allowed: ${bad.join(", ")} ${bad.length === 1 ? "is" : "are"} outside the recipients this server may send to (APPLE_MAIL_ALLOWED_RECIPIENTS: ${this.cfg.allowedRecipients!.join(", ")}).`,
      );
  }

  /** Human/model-readable summary (also used in the server instructions). */
  describe() {
    const caps = (Object.keys(CAP_TEXT) as Capability[]).map((c) => ({
      capability: c,
      allowed: this.can(c),
      what: CAP_TEXT[c],
    }));
    return {
      mode: this.cfg.mode,
      permissions: caps
        .filter((c) => c.allowed)
        .map((c) => PERMISSION_OF[c.capability]),
      allowed: caps.filter((c) => c.allowed).map((c) => c.what),
      not_allowed: caps
        .filter((c) => !c.allowed)
        .map((c) => `${c.what} (${this.settingFor(c.capability)})`),
      accounts: this.cfg.accounts ?? "all",
      addresses:
        this.cfg.addresses?.map((r) => `${r.exclude ? "!" : ""}${r.pattern}`) ??
        "all",
      mailboxes:
        this.cfg.mailboxes?.map(
          (r) => `${r.account === "*" ? "" : `${r.account}:`}${r.pattern}`,
        ) ?? "all",
      allowed_recipients: this.cfg.allowedRecipients ?? "any",
      confirmation_popups: [...this.cfg.confirm],
      attachment_folders: this.cfg.attachmentDirs,
      output_folders: this.cfg.outputDirs,
      max_bulk: this.cfg.maxBulk,
      global_tools_hidden: this.scoped
        ? "rules, signatures, preferences and import affect every account, so they are unavailable while access is limited"
        : undefined,
      disabled_tools: this.cfg.disabledTools.size
        ? [...this.cfg.disabledTools]
        : undefined,
      audit_log: this.cfg.auditLog ?? "off",
      warnings: this.cfg.warnings.length ? this.cfg.warnings : undefined,
    };
  }

  instructionsBlock(): string {
    const d = this.describe();
    const lines = [
      `Access: allowed — ${d.allowed.join("; ")}.`,
      d.not_allowed.length
        ? `Not allowed — ${d.not_allowed.join("; ")}. Don't try these; tell the user which setting enables them.`
        : "",
      this.cfg.accounts
        ? `Only these accounts are visible: ${this.cfg.accounts.join(", ")}.`
        : "",
      this.cfg.addresses
        ? `Only mail sent to or from these addresses is visible, and mail can only be sent from them: ${(d.addresses as string[]).join(", ")}.`
        : "",
      this.cfg.mailboxes
        ? `Only these mailboxes are visible: ${(d.mailboxes as string[]).join(", ")}.`
        : "",
      this.cfg.allowedRecipients
        ? `Mail may only be sent to: ${this.cfg.allowedRecipients.join(", ")}.`
        : "",
      this.cfg.confirm.size
        ? `The user confirms ${[...this.cfg.confirm].join("/")} actions in a popup; if they decline, accept it and don't retry.`
        : "",
    ];
    return lines.filter(Boolean).join("\n");
  }
}
