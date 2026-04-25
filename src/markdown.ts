/**
 * Minimal Markdown → Mail rich text. Mail's scripting can't take HTML, but it
 * can style character ranges of a message body (font, size, colour), and Mail
 * then sends the message as formatted HTML. Supported: # headings, **bold**,
 * *italic*, ***both***, `code`, ``` code blocks ```, > quotes, - / 1. lists,
 * [links](url) (rendered as "text (url)"), --- rules, \escapes.
 *
 * Offsets are 1-based, inclusive, in UTF-16 code units — the same units Mail
 * uses for `characters a thru b` (verified with emoji).
 */

interface StyleRun {
  start: number;
  end: number;
  font?: string;
  size?: number;
  /** 0–65535 per channel, as AppleScript RGB. */
  color?: [number, number, number];
}

export interface RichText {
  text: string;
  runs: StyleRun[];
}

interface Seg {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

const HEADING_SIZE = [0, 22, 18, 15, 13, 13, 13];
const GRAY: [number, number, number] = [26214, 26214, 26214];

function fontFor(s: {
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}): string | undefined {
  if (s.code) return s.bold ? "Menlo-Bold" : "Menlo-Regular";
  if (s.bold && s.italic) return "Helvetica-BoldOblique";
  if (s.bold) return "Helvetica-Bold";
  if (s.italic) return "Helvetica-Oblique";
  return undefined;
}

/** Parse inline markup into styled segments. */
export function parseInline(src: string): Seg[] {
  const out: Seg[] = [];
  let buf = "";
  const st = { bold: false, italic: false };
  const flush = () => {
    if (buf) out.push({ text: buf, bold: st.bold, italic: st.italic });
    buf = "";
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const rest = src.slice(i);
    if (
      c === "\\" &&
      i + 1 < src.length &&
      /[\\`*_{}[\]()#+\-.!>~|]/.test(src[i + 1])
    ) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (c === "`") {
      const j = src.indexOf("`", i + 1);
      if (j > i) {
        flush();
        out.push({
          text: src.slice(i + 1, j),
          bold: st.bold,
          italic: st.italic,
          code: true,
        });
        i = j + 1;
        continue;
      }
    }
    const link = rest.match(/^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/);
    if (link) {
      flush();
      const [, label, url] = link;
      out.push({ text: label, bold: st.bold, italic: st.italic });
      if (label !== url)
        out.push({ text: ` (${url})`, bold: st.bold, italic: st.italic });
      i += link[0].length;
      continue;
    }
    const auto = rest.match(/^<(https?:\/\/[^>\s]+|mailto:[^>\s]+)>/);
    if (auto) {
      buf += auto[1];
      i += auto[0].length;
      continue;
    }
    if (rest.startsWith("~~")) {
      i += 2; // strikethrough isn't available in Mail's scripting: keep the text, drop the marks
      continue;
    }
    const m = rest.match(/^(\*\*\*|___|\*\*|__|\*|_)/);
    if (m) {
      const mark = m[1];
      const prev = i > 0 ? src[i - 1] : " ";
      const next = src[i + mark.length] ?? " ";
      // "_" only counts at word boundaries (snake_case stays as is).
      const underscore = mark[0] === "_";
      const canOpen =
        !/\s/.test(next) && (!underscore || !/[\p{L}\p{N}]/u.test(prev));
      const canClose =
        !/\s/.test(prev) && (!underscore || !/[\p{L}\p{N}]/u.test(next));
      const len = mark.length;
      const toggles =
        len === 3 ? ["bold", "italic"] : len === 2 ? ["bold"] : ["italic"];
      const isOpen = toggles.every((t) => st[t as "bold" | "italic"]);
      if (
        (isOpen && canClose) ||
        (!isOpen && canOpen && src.indexOf(mark, i + len) > i + len)
      ) {
        flush();
        for (const t of toggles) st[t as "bold" | "italic"] = !isOpen;
        i += len;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

export function markdownToRich(md: string): RichText {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  let text = "";
  const runs: StyleRun[] = [];
  let inFence = false;

  const emit = (
    segs: Seg[],
    extra: {
      size?: number;
      color?: [number, number, number];
      bold?: boolean;
    } = {},
  ) => {
    for (const s of segs) {
      if (!s.text) continue;
      const start = text.length + 1;
      text += s.text;
      const end = text.length;
      const font = fontFor({
        bold: s.bold || extra.bold,
        italic: s.italic,
        code: s.code,
      });
      if (font || extra.size || extra.color)
        runs.push({ start, end, font, size: extra.size, color: extra.color });
    }
  };

  lines.forEach((line, idx) => {
    const nl = idx < lines.length - 1;
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      return; // fence markers themselves are not output
    }
    if (inFence) {
      emit([{ text: line, code: true }]);
      if (nl) text += "\n";
      return;
    }
    const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      emit(parseInline(h[2]), { size: HEADING_SIZE[h[1].length], bold: true });
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      emit([{ text: "────────────────────" }], { color: GRAY });
    } else if (/^\s*>/.test(line)) {
      emit(parseInline(line.replace(/^\s*>\s?/, "")), { color: GRAY });
    } else {
      const li = line.match(/^(\s*)([-*+])\s+(.*)$/);
      if (li) {
        const indent = " ".repeat(Math.min(li[1].length, 8));
        text += `${indent}• `;
        emit(parseInline(li[3]));
      } else {
        emit(parseInline(line));
      }
    }
    if (nl) text += "\n";
  });

  // Merge adjacent runs with identical style to keep the number of Apple events low.
  const merged: StyleRun[] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (
      last &&
      last.end + 1 === r.start &&
      last.font === r.font &&
      last.size === r.size &&
      String(last.color) === String(r.color)
    )
      last.end = r.end;
    else merged.push({ ...r });
  }
  return { text, runs: merged };
}

/** Encode runs as argv strings for the AppleScript styler: "start|end|font|size|r|g|b". */
export function encodeRuns(runs: StyleRun[], offset = 0): string[] {
  return runs.map((r) =>
    [
      r.start + offset,
      r.end + offset,
      r.font ?? "",
      r.size ?? "",
      ...(r.color ?? ["", "", ""]),
    ].join("|"),
  );
}

