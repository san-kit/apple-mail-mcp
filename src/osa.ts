import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRELUDE } from "./prelude.js";

/** Runs one script; the default spawns /usr/bin/osascript. Replaceable for tests only (never via settings). */
export type Executor = (
  language: "JavaScript" | "AppleScript" | "OpenURL",
  script: string,
  args: string[],
  timeoutMs: number,
) => Promise<string>;
let executor: Executor | null = null;

/** Test hook: run scripts through `e` instead of osascript (null restores osascript). */
export function setExecutor(e: Executor | null) {
  executor = e;
  // A different runner is a different Mail: forget what was learned about the old one.
  stuckSince = null;
  mailSeenAt = 0;
}

/** Arguments bigger than this go through a private temp file (argv has a ~1 MB limit). */
const ARG_FILE_THRESHOLD = 100_000;

/** Error raised by Apple Mail or by checks inside a script; the message is shown to the model. */
export class MailError extends Error {
  constructor(
    message: string,
    public code?: number,
  ) {
    super(message);
    this.name = "MailError";
  }
}

interface CallScope {
  signal?: AbortSignal;
}
const scope = new AsyncLocalStorage<CallScope>();

/** Run `fn` with a cancellation signal that every Mail call inside it honours. */
export function withSignal<T>(
  signal: AbortSignal | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  return scope.run({ signal }, fn);
}

let timeoutMs = 180_000;
let policyJson = "null";
let preludeLimits: Record<string, number> | null = null;

/** Test hook: override the script library's size limits (scanMax, recipientListsMax, messageIdListsMax, whoseFallbackMax, countCheckMax). */
export function setPreludeLimits(limits: Record<string, number> | null) {
  preludeLimits = limits;
}

/** Configure the runner once at startup. The policy is embedded in every script as a JSON literal. */
export function configureRunner(opts: { timeoutMs: number; policy: unknown }) {
  timeoutMs = opts.timeoutMs;
  policyJson = JSON.stringify(opts.policy);
}

// Mail answers Apple events one at a time; serialising keeps multi-step
// operations from interleaving and avoids piling up osascript processes.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const job = async () => {
    await ensureMailRunning();
    return fn();
  };
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

/** Run a command without blocking the event loop; resolves with exit code and stdout. */
function run(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
    const out: Buffer[] = [];
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (d) => out.push(d));
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ code: null, stdout: "" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out).toString("utf8").trim() });
    });
  });
}

const PING = 'Application("Mail").running() ? Application("Mail").accounts.length : -1';

/** Does Mail answer a trivial Apple event? (running() never launches it.) */
async function pingMail(timeoutMs: number): Promise<"answers" | "not_running" | "no_answer"> {
  let out = "";
  if (executor) out = await withTimeout(executor("JavaScript", PING, [], timeoutMs), timeoutMs).catch(() => "");
  else {
    const r = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", PING], timeoutMs);
    if (r.code === 0) out = r.stdout;
  }
  const n = out.trim() === "" ? NaN : Number(out);
  return n >= 0 ? "answers" : n === -1 ? "not_running" : "no_answer";
}

/** Reject with a timeout error after `ms` (and mark Mail as possibly stuck). */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      stuckSince = Date.now();
      reject(new MailError(`Apple Mail did not finish within ${Math.round(ms / 1000)}s (raise APPLE_MAIL_TIMEOUT_MS to allow longer).`));
    }, ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

let mailSeenAt = 0;
/** Set when a call timed out: Mail may be stuck behind a dialog. */
let stuckSince: number | null = null;
const STUCK =
  "Apple Mail isn't responding: it may be showing a dialog or alert, or be busy. Switch to Mail and check for an alert; if it stays stuck, quit Mail (⌘Q) and open it again.";

/**
 * Before each call: if Mail isn't running, start it hidden and in the background
 * (open -g -j) instead of letting the first Apple event launch it with a window.
 * After a timeout, check that Mail answers at all before waiting minutes again.
 */
async function ensureMailRunning() {
  if (stuckSince !== null) {
    const state = await pingMail(8_000);
    if (state === "no_answer") throw new MailError(STUCK);
    stuckSince = null;
    // The user quit Mail (e.g. to get out of a dialog): start it again below.
    if (state === "not_running") mailSeenAt = 0;
  }
  if (executor || Date.now() - mailSeenAt < 15_000) return;
  if ((await run("/usr/bin/pgrep", ["-xq", "Mail"], 5_000)).code !== 0) {
    await run("/usr/bin/open", ["-g", "-j", "-a", "Mail"], 10_000);
    for (let i = 0; i < 60 && (await pingMail(10_000)) !== "answers"; i++)
      await new Promise((res) => setTimeout(res, 500));
  }
  mailSeenAt = Date.now();
}

const HINTS: Record<number, string> = {
  [-1743]:
    "macOS blocked access to Mail. Open System Settings → Privacy & Security → Automation and allow the app that runs this MCP server (your AI app or terminal) to control Mail.",
  [-1712]: "Apple Mail timed out answering. It may be busy syncing; try again.",
  [-600]: "Apple Mail is not running and could not be launched.",
  [-609]: "Apple Mail quit or crashed during the call; try again.",
  [-10000]:
    "Apple Mail refused this operation (AppleEvent handler failed). Some actions are not supported by Mail's scripting interface on this version of macOS.",
};

function mapError(message: string, code?: number): MailError {
  let text = message.replace(/^Error: /, "").trim();
  if (!text)
    text = `Apple Mail reported an error without a description${code !== undefined ? ` (code ${code})` : ""}.`;
  const m = text.match(/\((-?\d+)\)\s*$/);
  const c = code ?? (m ? Number(m[1]) : undefined);
  // macOS gives up on an unanswered Apple event after ~2 minutes (-1712), before our own
  // timer: same sign that Mail may be stuck behind a dialog.
  if (c === -1712) stuckSince = Date.now();
  if (c !== undefined && HINTS[c] && !text.includes(HINTS[c]))
    text += `\n${HINTS[c]}`;
  return new MailError(text, c);
}

export function osascript(
  language: "JavaScript" | "AppleScript",
  script: string,
  args: string[] = [],
  ms = timeoutMs,
): Promise<string> {
  const signal = scope.getStore()?.signal;
  if (executor) {
    if (signal?.aborted) return Promise.reject(new MailError("Cancelled."));
    return withTimeout(executor(language, script, args, ms), ms).catch((e: any) => {
      throw e instanceof MailError ? e : mapError(String(e?.message ?? e), e?.errorNumber);
    });
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new MailError("Cancelled."));
    // Script on stdin, data as argv: user data is never spliced into code.
    const child = spawn("/usr/bin/osascript", ["-l", language, "-", ...args], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => {
      child.kill("SIGKILL");
      finish(() => reject(new MailError("Cancelled.")));
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      stuckSince = Date.now();
      finish(() =>
        reject(
          new MailError(
            `Apple Mail did not finish within ${Math.round(ms / 1000)}s (raise APPLE_MAIL_TIMEOUT_MS to allow longer).`,
          ),
        ),
      );
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    child.on("error", (e) => finish(() => reject(e)));
    child.on("close", (code) => {
      const stdout = Buffer.concat(out).toString("utf8");
      if (code === 0) return finish(() => resolve(stdout.replace(/\n$/, "")));
      const stderr = Buffer.concat(err).toString("utf8").trim();
      finish(() =>
        reject(
          mapError(
            stderr.replace(/^.*?execution error: /, "") ||
              `osascript exited with ${code}`,
          ),
        ),
      );
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(script);
  });
}

/**
 * Run a JXA function body against Mail. `args` arrives as the `args` variable;
 * the return value comes back as JSON. The PRELUDE helpers and the access
 * POLICY are in scope.
 */
export async function jxa<T = any>(
  body: string,
  args: Record<string, unknown> = {},
  opts: { timeoutMs?: number } = {},
): Promise<T> {
  // Large arguments (long email bodies) travel through a private file instead of argv.
  let json = JSON.stringify(args);
  let argFile: string | null = null;
  if (Buffer.byteLength(json) > ARG_FILE_THRESHOLD) {
    const dir = join(tmpdir(), "apple-mail-mcp", randomUUID());
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    argFile = join(dir, "args.json");
    writeFileSync(argFile, json, { mode: 0o600 });
    json = JSON.stringify({ __file: argFile });
  }
  const script = `var POLICY = ${policyJson};${preludeLimits === null ? "" : `\nvar PRELUDE_LIMITS = ${JSON.stringify(preludeLimits)};`}
${PRELUDE}
function run(argv) {
  var __args = JSON.parse(argv[0]);
  if (__args && __args.__file) __args = JSON.parse(readUtf8(__args.__file));
  try {
    var __res = (function (args) {
${body}
    })(__args);
    return JSON.stringify({ ok: true, result: __res === undefined ? null : __res });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String((e && e.message) || e), code: e && e.errorNumber });
  }
}`;
  let raw: string;
  try {
    raw = await serial(() =>
      osascript("JavaScript", script, [json], opts.timeoutMs),
    );
  } finally {
    if (argFile) rmSync(join(argFile, ".."), { recursive: true, force: true });
  }
  let parsed: { ok: boolean; result?: T; error?: string; code?: number };
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new MailError(`Unexpected output from Mail: ${raw.slice(0, 300)}`);
  }
  if (!parsed.ok) throw mapError(parsed.error ?? "Unknown error", parsed.code);
  return parsed.result as T;
}

/** Plain AppleScript; argv is passed to `on run argv`. */
export function applescript(script: string, args: string[] = [], ms?: number) {
  return serial(() => osascript("AppleScript", script, args, ms));
}

/** Open a URL (message://…) with /usr/bin/open, or through the test executor. */
export function openUrl(url: string): Promise<void> {
  if (executor) return executor("OpenURL", url, [], 10_000).then(() => undefined);
  return new Promise<void>((resolve, reject) => {
    const p = spawn("/usr/bin/open", [url], { stdio: "ignore" });
    p.on("error", reject);
    p.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`open exited with ${code}`)),
    );
  });
}
