/**
 * Pure heuristics for the insight tools (no Mail access, unit-tested):
 * "is this automated mail?" and "does this email probably need a reply?".
 */

/** Sender addresses that are almost never a person waiting for an answer. */
const AUTOMATED_LOCAL =
  /^(?:no-?reply|do-?not-?reply|donotreply|noreply[\w.+-]*|notifications?|notify|mailer-daemon|postmaster|bounces?[\w.+-]*|newsletters?|news|marketing|updates?|alerts?|digest|hello|team|info|support|billing|receipts?|invoices?|orders?|shipping|accounts?|security|offers|deals|promo(?:tions)?)(?:[+.-][\w.+-]*)?@/i;

/** Bulk-mail sending domains, e.g. x@notify.example.com, x@e.shop.com, x@email.brand.com. */
const AUTOMATED_DOMAIN =
  /@(?:[\w-]+\.)*?(?:notify|notifications?|mailer|mailers|e|em|email|emails|mg|mta|news|newsletters?|marketing|promo|promotions|offers|updates?|alerts?|bounces?|campaigns?|communications?|mailing|lists?)\.[\w-]+\.[\w.-]+$|@(?:[\w-]+\.)*(?:mailchimpapp|mcsv|sendgrid|mandrillapp|mailgun|sparkpostmail|amazonses|hubspotemail|klaviyomail|substack)\.(?:com|net|org)$/i;

type HeaderValues = Partial<Record<string, string>>;

/** Lower-cased address from "Name <a@b.c>" or "a@b.c". */
export const addrOf = (s: string) =>
  (s.match(/<([^>]+)>/)?.[1] ?? s).trim().toLowerCase();

/**
 * iCloud Hide My Email delivers mail from a relay address that encodes the real sender:
 * support_at_shop_com_ab12cd34ef_56gh78@icloud.com → support@shop.com.
 */
export function unrelay(address: string): string {
  const m = address.match(/^(.+?)_at_([a-z0-9_-]+?)_[a-z0-9]{6,}_[a-z0-9]{4,}@(?:icloud\.com|privaterelay\.appleid\.com)$/i);
  return m ? `${m[1]}@${m[2].replace(/_/g, ".")}`.toLowerCase() : address;
}

/** Why a message looks automated (newsletter, notification, bulk), or null if it looks personal. */
export function automatedReason(
  from: string,
  headers: HeaderValues = {},
): string | null {
  const a = unrelay(addrOf(from));
  if (AUTOMATED_LOCAL.test(a)) return "sender address is automated";
  if (AUTOMATED_DOMAIN.test(a)) return "sent from a bulk-mail domain";
  const h = (k: string) => (headers[k] ?? "").trim();
  if (h("list-unsubscribe"))
    return "has an unsubscribe link (List-Unsubscribe)";
  if (h("list-id")) return "sent to a mailing list (List-Id)";
  if (/^(bulk|list|junk)$/i.test(h("precedence")))
    return `Precedence: ${h("precedence")}`;
  const auto = h("auto-submitted");
  if (auto && !/^no$/i.test(auto)) return `Auto-Submitted: ${auto}`;
  if (h("feedback-id")) return "bulk sender (Feedback-ID)";
  if (h("x-auto-response-suppress"))
    return "automatic message (X-Auto-Response-Suppress)";
  return null;
}

export const REQUEST_WORDS =
  /\b(please|could you|can you|would you|will you|let me know|need you|needs your|asap|urgent|deadline|by (?:monday|tuesday|wednesday|thursday|friday|tomorrow|eod|end of day|today)|confirm|approve|approval|review|feedback|thoughts\??|rsvp|action required|follow(?:ing)? up|reminder|waiting for|awaiting|respond|reply)\b/i;

interface Candidate {
  from: string;
  to: string[];
  cc: string[];
  subject?: string;
  body?: string;
  flagged?: boolean;
  read?: boolean;
  headers?: HeaderValues;
}

interface Score {
  score: number;
  reasons: string[];
}

/** Minimum score for get_needs_response to list a message. */
export const NEEDS_RESPONSE_THRESHOLD = 3;

/**
 * Score how likely the user owes a reply. null = never (from the user, or automated
 * mail the user hasn't flagged). Addresses in `mine` must be lower-case.
 */
export function scoreNeedsResponse(
  m: Candidate,
  mine: Set<string>,
): Score | null {
  const from = addrOf(m.from ?? "");
  if (!from || mine.has(from)) return null;
  const reasons: string[] = [];
  let score = 0;
  const automated = automatedReason(m.from ?? "", m.headers);
  if (automated) {
    if (!m.flagged) return null;
    reasons.push(`looks automated (${automated}), but you flagged it`);
  }
  const to = m.to.map((x) => x.toLowerCase());
  const cc = m.cc.map((x) => x.toLowerCase());
  if (to.some((x) => mine.has(x))) {
    score += 3;
    reasons.push("sent to you directly");
    if (to.length === 1 && !cc.length) {
      score += 1;
      reasons.push("you are the only recipient");
    }
  } else if (cc.some((x) => mine.has(x))) {
    score -= 1;
    reasons.push("you are only in Cc");
  }
  const text = `${m.subject ?? ""}\n${m.body ?? ""}`;
  if (/\?/.test(text.replace(/https?:\/\/\S+/g, ""))) {
    score += 2;
    reasons.push("contains a question");
  }
  const req = text.match(REQUEST_WORDS);
  if (req) {
    score += 2;
    reasons.push(`request wording ("${req[0]}")`);
  }
  if (m.flagged) {
    score += 1;
    reasons.push("flagged");
  }
  if (m.read === false) {
    score += 1;
    reasons.push("unread");
  }
  return { score, reasons };
}
