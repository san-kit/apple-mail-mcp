import { createHash, randomUUID } from "node:crypto";
import type {
  CallToolResult,
  McpServer,
  RequestStateCodec,
  ServerContext,
  ToolAnnotations,
} from "@modelcontextprotocol/server";
import {
  acceptedContent,
  inputRequired,
  inputResponse,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Audit } from "../audit.js";
import type { Capability, ConfirmKind } from "../config.js";
import { withSignal } from "../osa.js";
import { type Policy, PolicyError } from "../policy.js";

/** Everything a tool module needs. */
export interface Env {
  server: McpServer;
  policy: Policy;
  audit: Audit;
  /** Signs the multi-round-trip state that ties a popup answer to exactly what was shown. */
  stateCodec: RequestStateCodec<ConfirmState>;
}

export interface ConfirmState {
  /** Popup key. */
  k: string;
  /** Digest of exactly what was shown and is being approved. */
  d: string;
  /** One-time nonce: an approval can be used once. */
  n: string;
}

/** Every tool name the server knows (enabled or not); filled by defineTool. */
export const KNOWN_TOOLS = new Set<string>();

interface ToolDef<S extends z.ZodObject<any>> {
  name: string;
  title: string;
  description: string;
  capability: Capability;
  /** Affects every account (rules, signatures, preferences): hidden while accounts/mailboxes are limited. */
  global?: boolean;
  /** Changes something shared by every address of an account: hidden while APPLE_MAIL_ADDRESSES is set. */
  accountWide?: boolean;
  /** Extra capability needed (e.g. delete_rule needs settings + delete). */
  also?: Capability[];
  input: S;
  annotations?: ToolAnnotations;
  handler: (
    args: z.infer<S>,
    ctx: ServerContext,
  ) => Promise<CallToolResult | Result>;
}

/** A tool's plain return: data for the model plus optional audit details. */
interface Result {
  data: unknown;
  note?: string;
  audit?: Record<string, unknown>;
}

export function isResult(x: unknown): x is Result {
  return !!x && typeof x === "object" && "data" in x && !("content" in x);
}

let maxChars = 60_000;
export function setMaxChars(n: number) {
  maxChars = n;
}

export function text(data: unknown, note?: string): CallToolResult {
  let t = typeof data === "string" ? data : JSON.stringify(data, null, 1);
  if (t.length > maxChars)
    t =
      t.slice(0, maxChars) +
      `\n…[truncated ${t.length - maxChars} chars — narrow the request with limit/offset/max_chars]`;
  return { content: [{ type: "text", text: note ? `${note}\n\n${t}` : t }] };
}

export function errorResult(e: unknown): CallToolResult {
  const msg = (e as Error)?.message ?? String(e);
  return { content: [{ type: "text", text: msg }], isError: true };
}

/** Is this tool available under the current policy? */
export function toolEnabled(env: Env, def: { name: string; capability: Capability; global?: boolean; accountWide?: boolean; also?: Capability[] }) {
  const p = env.policy;
  if (p.cfg.disabledTools.has(def.name)) return false;
  if (!p.can(def.capability)) return false;
  if (def.also?.some((c) => !p.can(c))) return false;
  // Global tools affect every account; while access is limited only get_settings (harmless) stays.
  if (def.global && p.scoped && def.name !== "get_settings") return false;
  if (def.accountWide && p.cfg.addresses) return false;
  return true;
}

/** Register a tool if the policy allows it; wraps it with cancellation, runtime checks, errors and auditing. */
export function defineTool<S extends z.ZodObject<any>>(
  env: Env,
  def: ToolDef<S>,
) {
  KNOWN_TOOLS.add(def.name);
  if (!toolEnabled(env, def)) return;
  // Tools that also need the delete permission (delete_rule, delete_signature) are destructive.
  const annotations: ToolAnnotations =
    def.annotations ??
    annotationsFor(def.also?.includes("delete") ? "delete" : def.capability);
  env.server.registerTool(
    def.name,
    {
      title: def.title,
      description: def.description,
      inputSchema: def.input,
      annotations,
    },
    (async (args: z.infer<S>, ctx: ServerContext): Promise<CallToolResult> => {
      const t0 = Date.now();
      try {
        // Defence in depth: re-check at call time.
        env.policy.require(def.capability);
        def.also?.forEach((c) => env.policy.require(c));
        const res = await withSignal(ctx.mcpReq.signal, () =>
          def.handler(args, ctx),
        );
        if (!isResult(res)) return res; // input_required or a hand-built result
        if (def.capability !== "read" || res.audit) {
          const d = res.data as Record<string, any> | undefined;
          const failed = Array.isArray(d?.results)
            ? d.results.filter((r: any) => r?.error).length
            : Array.isArray(d?.errors)
              ? d.errors.length
              : d?.errors && typeof d.errors === "object"
                ? Object.keys(d.errors).length // per-field errors (update_settings / update_account)
                : 0;
          env.audit.record({
            tool: def.name,
            capability: def.capability,
            ok: true,
            ms: Date.now() - t0,
            status: typeof d?.status === "string" ? d.status : undefined,
            failed: failed || undefined,
            ...res.audit,
          });
        }
        return text(res.data, res.note);
      } catch (e) {
        if (def.capability !== "read")
          env.audit.record({
            tool: def.name,
            capability: def.capability,
            ok: false,
            ms: Date.now() - t0,
            error: String((e as Error)?.message ?? e).slice(0, 200),
            denied: e instanceof PolicyError || undefined,
          });
        return errorResult(e);
      }
    }) as any,
  );
}

export function annotationsFor(cap: Capability): ToolAnnotations {
  switch (cap) {
    case "read":
      return { readOnlyHint: true, openWorldHint: false };
    case "send":
      return {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      };
    case "delete":
    case "script":
      return {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
      };
    default:
      return {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      };
  }
}

// ---------------------------------------------------------------- confirmation popups

export type Gate =
  | { status: "ok" }
  | { status: "declined" }
  | { status: "unsupported" }
  | { status: "ask"; result: CallToolResult };

const confirmSchema = z.object({
  confirm: z.boolean().describe("Yes, go ahead").default(false),
});

function clientCaps(env: Env, ctx: ServerContext): any {
  const fromEnvelope = (ctx.mcpReq.envelope as any)?.[
    "io.modelcontextprotocol/clientCapabilities"
  ];
  return fromEnvelope ?? env.server.server.getClientCapabilities();
}

export function supportsPopups(env: Env, ctx: ServerContext): boolean {
  const el = clientCaps(env, ctx)?.elicitation;
  if (!el) return false;
  return Object.keys(el).length === 0 || !!el.form;
}

/** Nonces of approvals already used (kept a little longer than the 15-minute state lifetime). */
const usedNonces = new Map<string, number>();
function consumeNonce(n: string | undefined): boolean {
  if (!n) return false;
  const now = Date.now();
  for (const [k, t] of usedNonces) if (now - t > 16 * 60_000) usedNonces.delete(k);
  if (usedNonces.has(n)) return false;
  usedNonces.set(n, now);
  return true;
}

/**
 * Ask the user to confirm (MCP elicitation, multi-round-trip). The handler is
 * re-run with the answer, so everything before the gate must be side-effect free.
 */
export async function confirmGate(
  env: Env,
  ctx: ServerContext,
  kind: ConfirmKind,
  key: string,
  message: string,
  binding: unknown = message,
): Promise<Gate> {
  if (!env.policy.needsConfirm(kind)) return { status: "ok" };
  // The answer only counts for exactly what was shown: the signed requestState
  // carries a digest of the confirmed content, checked again on the retry.
  const digest = createHash("sha256")
    .update(key)
    .update("\u0000")
    .update(JSON.stringify(binding))
    .digest("base64url");
  const state = ctx.mcpReq.requestState<ConfirmState>() as
    ConfirmState | string | undefined;
  const bound =
    !!state &&
    typeof state === "object" &&
    state.k === key &&
    state.d === digest;
  const view = inputResponse(ctx.mcpReq.inputResponses, key) as {
    kind: string;
    action?: string;
  };
  if (view.kind === "elicit" && bound) {
    // One answer per popup, whatever it was: a replayed (or later re-answered) state gets a fresh popup.
    if (consumeNonce((state as ConfirmState).n)) {
      if (view.action !== "accept") return { status: "declined" };
      const c = acceptedContent(ctx.mcpReq.inputResponses, key, confirmSchema);
      return c?.confirm === true ? { status: "ok" } : { status: "declined" };
    }
  }
  if (!supportsPopups(env, ctx)) return { status: "unsupported" };
  return {
    status: "ask",
    result: inputRequired({
      inputRequests: {
        [key]: inputRequired.elicit({
          message,
          requestedSchema: confirmSchema,
        }),
      },
      requestState: await env.stateCodec.mint({ k: key, d: digest, n: randomUUID() }, ctx),
    }) as unknown as CallToolResult,
  };
}

// ---------------------------------------------------------------- shared schemas

export const accountArg = z
  .string()
  .optional()
  .describe(
    "Account name from list_accounts (its email address or id also works). Omit for 'On My Mac' mailboxes or when the mailbox name is unique.",
  );

export const mailboxArg = z
  .string()
  .describe(
    'Mailbox path as shown by list_mailboxes, e.g. "INBOX", "Archive", "Clients/Acme". Aliases: inbox, sent, drafts, trash, junk, archive, outbox (without account: all accounts).',
  );

export const messageRef = z
  .object({
    account: z
      .string()
      .nullable()
      .optional()
      .describe("Account from the listing (null = On My Mac)"),
    mailbox: z
      .string()
      .optional()
      .describe(
        "Mailbox path from the listing (omit to look the id up across mailboxes — slower)",
      ),
    id: z.number().int().describe("Message id from the listing"),
  })
  .describe(
    "A message as returned by list/search tools: {account, mailbox, id}",
  );

export const flagColor = z.enum([
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "gray",
]);
export const highlightColor = z.enum([
  "none",
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "gray",
]);

/** Search/list filters shared by list, search and bulk "where" selections. */
export const filterShape = {
  unread: z
    .boolean()
    .optional()
    .describe("true = only unread, false = only read"),
  flagged: z
    .boolean()
    .optional()
    .describe("true = only flagged, false = only unflagged"),
  flag_color: flagColor
    .optional()
    .describe("Only messages flagged with this color"),
  since: z
    .string()
    .optional()
    .describe(
      "Received on/after (ISO date or date-time; a date alone means local midnight)",
    ),
  before: z
    .string()
    .optional()
    .describe("Received before (ISO date or date-time)"),
  from: z.string().optional().describe("Sender name or address contains"),
  to: z
    .string()
    .optional()
    .describe("A To/Cc/Bcc recipient contains (checked per message; slower)"),
  subject: z.string().optional().describe("Subject contains"),
  body: z
    .string()
    .optional()
    .describe("Body contains (slow on large mailboxes)"),
  query: z.string().optional().describe("Subject or sender contains"),
  query_in_body: z
    .boolean()
    .optional()
    .describe("Also match `query` in bodies (slow)"),
  has_attachments: z
    .boolean()
    .optional()
    .describe("With (true) / without (false) attachments (slower)"),
  replied: z
    .boolean()
    .optional()
    .describe("You have (true) / have not (false) replied"),
};

const FILTER_KEYS = Object.keys(filterShape);

/** Pick and normalise filter fields (dates: a bare YYYY-MM-DD means local midnight). */
export function pickFilters(
  a: Record<string, unknown>,
): Record<string, unknown> {
  const f: Record<string, unknown> = {};
  for (const k of [...FILTER_KEYS, "oldest_first"])
    if (a[k] !== undefined) f[k] = a[k];
  for (const k of ["since", "before"])
    if (f[k] !== undefined) f[k] = normalizeDate(k, String(f[k]));
  return f;
}

export function normalizeDate(name: string, v: string): string {
  const t = v.trim();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(t) ? new Date(`${t}T00:00:00`) : new Date(t);
  if (Number.isNaN(d.getTime())) throw new Error(`${name} is not a valid date: ${v}`);
  // JavaScript rolls impossible dates over (Feb 30 → Mar 2): refuse them instead.
  const ymd = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) {
    const [y, m, day] = ymd.slice(1).map(Number);
    const probe = new Date(Date.UTC(y, m - 1, day));
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== day)
      throw new Error(`${name} is not a valid date: ${v}`);
  }
  return d.toISOString();
}

export function hasFilter(f: Record<string, unknown>): boolean {
  return Object.keys(f).some((k) => k !== "oldest_first");
}

export interface Recipient {
  name?: string;
  address: string;
}

/** Parse "Jane Doe <jane@x.com>", "jane@x.com" or "\"Doe, Jane\" <jane@x.com>". */
export function parseAddress(raw: string): Recipient {
  const s = raw.trim();
  const m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  const r: Recipient = m
    ? { name: m[1].trim() || undefined, address: m[2].trim() }
    : { address: s.replace(/^mailto:/i, "") };
  if (!/^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/.test(r.address))
    throw new Error(`Not a valid email address: "${raw}"`);
  if (/[\r\n]/.test(raw))
    throw new Error(`Invalid characters in address: "${raw}"`);
  return r;
}

export const addressList = z
  .array(z.string().max(320))
  .max(200)
  .optional()
  .describe(
    'Addresses like "jane@example.com" or "Jane Doe <jane@example.com>"',
  );

export function recipients(p: {
  to?: string[];
  cc?: string[];
  bcc?: string[];
}) {
  return {
    to: (p.to ?? []).map(parseAddress),
    cc: (p.cc ?? []).map(parseAddress),
    bcc: (p.bcc ?? []).map(parseAddress),
  };
}

export function allAddresses(r: {
  to: Recipient[];
  cc: Recipient[];
  bcc: Recipient[];
}): string[] {
  return [...r.to, ...r.cc, ...r.bcc].map((x) => x.address);
}
