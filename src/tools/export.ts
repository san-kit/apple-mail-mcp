import { type AddressObject, simpleParser } from "mailparser";
import { z } from "zod";
import { jxa } from "../osa.js";
import { checkOutputDir, safeFileName, writeNewFile } from "../paths.js";
import { dryRunResult, resolveTargets, targetShape } from "./select.js";
import { defineTool, type Env } from "./util.js";

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
const addrText = (a?: AddressObject | AddressObject[]) =>
  Array.isArray(a) ? a.map((x) => x.text).join(", ") : (a?.text ?? "");
/** Exported HTML holds untrusted email HTML: block scripts, frames, forms and remote loads (tracking pixels). */
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: cid:; style-src 'unsafe-inline'; font-src data:">`;
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

/** mboxrd "From " line + escaping. */
function mboxEntry(source: string, from: string, date: Date) {
  const asctime = date
    .toUTCString()
    .replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, "$1 $3 $2 $5 $4");
  const body = source.replace(/\r\n/g, "\n").replace(/^(>*From )/gm, ">$1");
  return `From ${from || "MAILER-DAEMON"} ${asctime}\n${body}${body.endsWith("\n") ? "" : "\n"}\n`;
}

export function registerExportTools(env: Env) {
  defineTool(env, {
    name: "export_messages",
    title: "Export emails",
    description:
      "Export messages (refs or a filter) to files in an allowed folder: eml (one file each, exact copy), mbox (one file, importable anywhere), txt / md / html / json (readable; one combined file unless separate_files).",
    capability: "read",
    input: z.object({
      ...targetShape,
      format: z
        .enum(["eml", "mbox", "txt", "md", "html", "json"])
        .describe("Output format"),
      folder: z
        .string()
        .optional()
        .describe(
          "Output folder (default ~/Downloads; must be an allowed output folder)",
        ),
      separate_files: z
        .boolean()
        .optional()
        .describe("txt/md/html/json: one file per message (default false)"),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    },
    handler: async (a) => {
      const t = await resolveTargets(env, a);
      if (a.dry_run) return dryRunResult(t, `export as ${a.format}`);
      if (!t.refs.length)
        return { data: { exported: 0, note: "No messages matched." } };
      const dir = checkOutputDir(env.policy.cfg, a.folder);
      const files: string[] = [];
      const combined: string[] = [];
      const json: unknown[] = [];
      for (let i = 0; i < t.refs.length; i += 20) {
        const batch = t.refs.slice(i, i + 20);
        const sources = await jxa<string[]>(
          `return args.refs.map(function (r) { return getMsg(r).m.source(); });`,
          { refs: batch },
          { timeoutMs: 600_000 },
        );
        for (const src of sources) {
          const p = await simpleParser(src);
          const date = p.date ?? new Date();
          const subject = p.subject ?? "(no subject)";
          const base = safeFileName(
            `${date.toISOString().slice(0, 10)} ${subject}`.slice(0, 120),
            "message",
          );
          const head = {
            from: addrText(p.from),
            to: addrText(p.to),
            cc: addrText(p.cc),
            date: date.toISOString(),
            subject,
          };
          const textBody = p.text ?? "";
          if (a.format === "eml") {
            files.push(writeNewFile(dir, `${base}.eml`, src));
            continue;
          }
          if (a.format === "mbox") {
            combined.push(
              mboxEntry(src, p.from?.value?.[0]?.address ?? "", date),
            );
            continue;
          }
          let doc: string;
          if (a.format === "json") {
            const o = {
              ...head,
              text: textBody,
              attachments: p.attachments.map((x) => ({
                name: x.filename,
                type: x.contentType,
                size: x.size,
              })),
            };
            if (!a.separate_files) {
              json.push(o);
              continue;
            }
            doc = JSON.stringify(o, null, 2);
          } else if (a.format === "html") {
            const body =
              typeof p.html === "string" && p.html
                ? p.html
                : `<pre>${esc(textBody)}</pre>`;
            doc = `<article><header><h2>${esc(subject)}</h2><p><b>From:</b> ${esc(head.from)}<br><b>To:</b> ${esc(head.to)}${head.cc ? `<br><b>Cc:</b> ${esc(head.cc)}` : ""}<br><b>Date:</b> ${esc(head.date)}</p></header>${body}</article><hr>`;
          } else if (a.format === "md") {
            doc = `## ${subject}\n\n- **From:** ${head.from}\n- **To:** ${head.to}${head.cc ? `\n- **Cc:** ${head.cc}` : ""}\n- **Date:** ${head.date}\n\n${textBody.trim()}\n\n---\n`;
          } else {
            doc = `Subject: ${subject}\nFrom: ${head.from}\nTo: ${head.to}${head.cc ? `\nCc: ${head.cc}` : ""}\nDate: ${head.date}\n\n${textBody.trim()}\n\n${"=".repeat(72)}\n`;
          }
          if (a.separate_files) {
            const wrapped =
              a.format === "html"
                ? `<!doctype html><meta charset="utf-8">${CSP}<title>${esc(subject)}</title>${doc}`
                : doc;
            files.push(writeNewFile(dir, `${base}.${a.format}`, wrapped));
          } else combined.push(doc);
        }
      }
      if (a.format === "mbox")
        files.push(
          writeNewFile(dir, `mail-export-${stamp()}.mbox`, combined.join("")),
        );
      else if (a.format === "json" && !a.separate_files)
        files.push(
          writeNewFile(
            dir,
            `mail-export-${stamp()}.json`,
            JSON.stringify(json, null, 2),
          ),
        );
      else if (a.format !== "eml" && !a.separate_files) {
        const body = combined.join("\n");
        const doc =
          a.format === "html"
            ? `<!doctype html><meta charset="utf-8">${CSP}<title>Mail export</title><style>body{font:14px -apple-system,sans-serif;max-width:900px;margin:auto}</style>${body}`
            : body;
        files.push(
          writeNewFile(dir, `mail-export-${stamp()}.${a.format}`, doc),
        );
      }
      return { data: { exported: t.refs.length, format: a.format, files } };
    },
  });
}
