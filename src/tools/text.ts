import { simpleParser } from "mailparser";
import { jxa } from "../osa.js";

/*
 * Email text without asking Mail to render it.
 *
 * Mail's `content` property renders the message (HTML layout, images) on Mail's main
 * thread: ~0.75 s per email on average and up to several seconds, during which Mail's
 * window is frozen; as a search filter it renders a whole mailbox in one request. The raw
 * source costs Mail ~10 ms per email, so the server reads that and extracts the text here.
 */

/** Emails bigger than this (almost always attachments): their text comes from Mail, not from the source. */
export const MAX_SOURCE_BYTES = 5 * 1024 * 1024;
/** Emails per Mail call: each is a short request, the batch keeps the output small. */
const BATCH = 25;

export type MsgRef = { account: string | null; mailbox: string; id: number };

/**
 * Readable text of a raw message: its text part, or (when that is missing or blank, as in
 * drafts Mail saves) its HTML part converted to text.
 */
export async function textOfSource(source: string): Promise<string> {
  const parsed = await simpleParser(source, { skipImageLinks: true, skipTextToHtml: true });
  let text = typeof parsed.text === "string" ? parsed.text : "";
  if (!text.trim() && typeof parsed.html === "string" && parsed.html.trim()) {
    const html = await simpleParser(`Content-Type: text/html; charset=utf-8\r\n\r\n${parsed.html}`, {
      skipImageLinks: true,
    });
    text = typeof html.text === "string" ? html.text : "";
  }
  return unwrapWholeQuote(text.replace(/\r\n?/g, "\n"))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Mail saves drafts with the whole body inside one quote block: drop that single outer level. */
function unwrapWholeQuote(text: string): string {
  const lines = text.split("\n");
  const content = lines.filter((l) => l.trim());
  if (!content.length || !content.every((l) => l.startsWith(">"))) return text;
  return lines.map((l) => l.replace(/^> ?/, "")).join("\n");
}

/**
 * Text of each message (null when it couldn't be read), in order: extracted here from the raw
 * source, except for emails over MAX_SOURCE_BYTES (almost always big attachments), whose text
 * Mail gives directly rather than sending the whole source.
 */
export async function textsOf(refs: MsgRef[]): Promise<Array<string | null>> {
  const out: Array<string | null> = [];
  for (let i = 0; i < refs.length; i += BATCH) {
    const part = await jxa<Array<{ source?: string; text?: string } | null>>(
      `
var out = [];
for (var i = 0; i < args.refs.length; i++) {
  try {
    var m = getMsg(args.refs[i]).m;
    if (safe(function () { return m.messageSize(); }, 0) > args.max) out.push({ text: String(safe(function () { return m.content(); }, '')) });
    else out.push({ source: String(m.source()) });
  } catch (e) { down(e); out.push(null); }
}
return out;`,
      { refs: refs.slice(i, i + BATCH), max: MAX_SOURCE_BYTES },
      { timeoutMs: 120_000 },
    );
    for (const r of part)
      out.push(
        r === null
          ? null
          : r.text !== undefined
            ? r.text.replace(/\r\n?/g, "\n").trim()
            : await textOfSource(r.source ?? "").catch(() => null),
      );
  }
  return out;
}

/** Add `preview` (first n characters of the text, whitespace collapsed) to message summaries. */
export async function addPreviews(
  messages: Array<MsgRef & { preview?: string }> | undefined,
  n: number,
) {
  if (!n || !messages?.length) return;
  const texts = await textsOf(messages);
  messages.forEach((m, i) => {
    const t = texts[i];
    if (t !== null) m.preview = t.replace(/\s+/g, " ").trim().slice(0, n);
  });
}

// ---------------------------------------------------------------- body search

type BodyFilter = { body?: string; query?: string };

/** How long a body search may run (Mail stays responsive throughout; one short request per email). */
let bodyBudgetMs = 25_000;
export const bodySearchBudget = () => bodyBudgetMs;
/** Test hook: change the body-search time limit. */
export function setBodySearchBudget(ms: number) {
  bodyBudgetMs = ms;
}
/** A body-search candidate; unchecked: not yet checked against the address limit (reading its text does). */
export type Row = MsgRef & { date: number; subject: string; sender: string; unchecked?: boolean };

/**
 * Split the body-text part off a filter: the rest is matched on whole-mailbox lists, the
 * text by reading each candidate. `query` with query_in_body matches subject, sender or text.
 */
export function splitBody(f: Record<string, unknown>): { base: Record<string, unknown>; body: BodyFilter | null } {
  const base = { ...f };
  const body: BodyFilter = {};
  if (typeof f.body === "string" && f.body) body.body = f.body;
  if (f.query_in_body && typeof f.query === "string" && f.query) {
    body.query = f.query;
    delete base.query;
  }
  delete base.body;
  delete base.query_in_body;
  return { base, body: body.body || body.query ? body : null };
}

/** Candidates (newest first) for a body search: everything matching the rest of the filter. */
export function candidateRows(targets: Record<string, unknown>, f: Record<string, unknown>): Promise<Row[]> {
  return jxa<Row[]>(`return candidateRows(whereTargets(args.w), args.f);`, { w: targets, f }, { timeoutMs: 600_000 });
}

/**
 * Check rows (in order) against a body filter until `want` match or `budgetMs` has passed.
 * Rows whose subject or sender already match a query need no text. Matching ignores case,
 * like Mail's "contains".
 */
export async function scanBodies(rows: Row[], bf: BodyFilter, want: number, budgetMs: number) {
  const t0 = Date.now();
  const lc = (s: string) => s.toLocaleLowerCase();
  const needle = bf.body ? lc(bf.body) : null;
  const q = bf.query ? lc(bf.query) : null;
  const header = (r: Row) => !!q && (lc(r.subject).includes(q) || lc(r.sender).includes(q));
  const matches: Row[] = [];
  let checked = 0;
  for (let i = 0; i < rows.length && matches.length < want && Date.now() - t0 < budgetMs; i += 25) {
    const win = rows.slice(i, i + 25);
    // Unchecked rows always have their text read: that read enforces the address limit.
    const needText = win.map((r) => !!needle || !!r.unchecked || !header(r));
    const texts = await textsOf(win.filter((_, k) => needText[k]));
    let ti = 0;
    for (let k = 0; k < win.length && matches.length < want; k++) {
      const r = win[k];
      let ok = true;
      if (needText[k]) {
        const text = texts[ti++];
        const t = text === null ? null : lc(text);
        ok = t !== null && (!needle || t.includes(needle)) && (!q || header(r) || t.includes(q));
      }
      checked = i + k + 1;
      if (ok) matches.push(r);
    }
  }
  return { matches, checked, complete: checked >= rows.length };
}

/** Message summaries for refs (as list/search tools return them), skipping vanished ones. */
export function summariesOf(refs: MsgRef[]): Promise<any[]> {
  return jxa<any[]>(
    `var out = [];
for (var i = 0; i < args.refs.length; i++) {
  try { var g = getMsg(args.refs[i]), s = summarizeIfThere(g.m, g.account, g.mailbox); if (s) out.push(s); } catch (e) { down(e); }
}
return out;`,
    { refs },
  );
}
