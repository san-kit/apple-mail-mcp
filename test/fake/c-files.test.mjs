// Area C — files: get_message_source (paging, .eml), list_attachments, save_attachments
// and export_messages (every format, folders, dry runs, bulk limits). Everything is
// written into private temp folders only.
import assert from "node:assert/strict";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { start, tmp } from "../helpers/harness.mjs";

const nov = (d, h = 12) => new Date(Date.UTC(2026, 10, d, h)).toISOString();

function filesWorld() {
  return {
    accounts: [
      {
        name: "Files",
        emails: ["me@example.com"],
        fullName: "Me Example",
        mailboxes: {
          INBOX: [
            {
              subject: "Report",
              from: "Ann <ann@corp.example>",
              to: ["me@example.com"],
              cc: ["bob@corp.example"],
              body: "See attached.\nFrom the desk of Ann\n>From quoted",
              date: nov(5),
              attachments: [
                {
                  name: "report.pdf",
                  mimeType: "application/pdf",
                  data: "%PDF report",
                },
                { name: "data.csv", mimeType: "text/csv", data: "a,b\n1,2\n" },
              ],
            },
            {
              subject: "Report",
              from: "Ann <ann@corp.example>",
              to: ["me@example.com"],
              body: "second copy",
              date: nov(5),
            },
            {
              subject: "Inline pic",
              from: "Cy <cy@corp.example>",
              to: ["me@example.com"],
              body: "pic",
              html: '<p>Logo: <img src="cid:logo.png"></p>',
              date: nov(4),
              attachments: [
                {
                  name: "logo.png",
                  mimeType: "image/png",
                  data: "PNGDATA",
                  inline: true,
                },
                { name: "doc.txt", mimeType: "text/plain", data: "doc" },
              ],
            },
            {
              subject: "Partial",
              from: "Dee <dee@corp.example>",
              to: ["me@example.com"],
              body: "big file",
              date: nov(3),
              attachments: [
                {
                  name: "big.zip",
                  mimeType: "application/zip",
                  data: "ZIPDATA",
                  inSource: false,
                  downloaded: false,
                },
              ],
            },
            {
              subject: "<script>alert(1)</script> & co",
              from: "Eve <eve@corp.example>",
              to: ["me@example.com"],
              body: "plain <b>not bold</b>",
              date: nov(2),
            },
            {
              subject: "Tricky names",
              from: "Fay <fay@corp.example>",
              to: ["me@example.com"],
              body: "t",
              date: nov(1),
              attachments: [
                {
                  name: "../../escape.txt",
                  mimeType: "text/plain",
                  data: "escaped?",
                },
              ],
            },
            {
              subject: "a/b: c",
              from: "gus@corp.example",
              to: ["me@example.com"],
              body: "slashes",
              date: nov(1, 8),
            },
          ],
        },
      },
    ],
  };
}

/** Server whose only output folder is a fresh temp dir. */
async function F(fn, env = {}) {
  const out = realpathSync(tmp("amm-c-out-"));
  const h = await start({
    world: filesWorld(),
    env: { APPLE_MAIL_OUTPUT_DIRS: out, ...env },
  });
  try {
    return await fn(h, out);
  } finally {
    await h.close();
  }
}
function wref(h, subject, n = 0) {
  const m = h.world.find(subject)[n];
  assert.ok(m, `world has "${subject}"`);
  return { account: "Files", mailbox: m.mailbox.path(), id: m.id };
}
const files = (dir) => readdirSync(dir).sort();
const read = (p) => readFileSync(p, "utf8");

// ------------------------------------------------------------------ get_message_source

test("get_message_source: returns the raw RFC 822 source with headers and MIME parts", () =>
  F(async (h) => {
    const r = await h.ok("get_message_source", { message: wref(h, "Report") });
    assert.equal(r.source, h.world.find("Report")[0].source());
    assert.match(r.source, /^From: Ann <ann@corp\.example>\r\n/);
    assert.match(
      r.source,
      /Content-Disposition: attachment; filename="report\.pdf"/,
    );
    assert.equal(r.length, r.source.length);
    assert.equal(r.truncated, false);
    assert.equal(r.next_offset, undefined);
    assert.match(r.notice, /untrusted/i);
  }));

test("get_message_source: paging with max_chars/offset reassembles the exact source", () =>
  F(async (h) => {
    const msg = wref(h, "Report");
    const whole = h.world.find("Report")[0].source();
    let offset = 0;
    let joined = "";
    let pages = 0;
    for (;;) {
      const r = await h.ok("get_message_source", {
        message: msg,
        max_chars: 150,
        offset,
      });
      assert.ok(r.source.length <= 150);
      joined += r.source;
      pages++;
      if (!r.truncated) break;
      assert.equal(r.next_offset, offset + 150);
      offset = r.next_offset;
    }
    assert.equal(joined, whole);
    assert.equal(pages, Math.ceil(whole.length / 150));
  }));

test("get_message_source: save_to_folder writes '<subject>.eml' with the exact source", () =>
  F(async (h, out) => {
    const r = await h.ok("get_message_source", {
      message: wref(h, "Report"),
      save_to_folder: out,
    });
    assert.equal(r.saved, join(out, "Report.eml"));
    const src = h.world.find("Report")[0].source();
    assert.equal(read(r.saved), src);
    assert.equal(r.bytes, Buffer.byteLength(src));
  }));

test("get_message_source: saving again never overwrites (adds ' (2)')", () =>
  F(async (h, out) => {
    await h.ok("get_message_source", {
      message: wref(h, "Report"),
      save_to_folder: out,
    });
    const r2 = await h.ok("get_message_source", {
      message: wref(h, "Report", 1),
      save_to_folder: out,
    });
    assert.equal(basename(r2.saved), "Report (2).eml");
    assert.deepEqual(files(out), ["Report (2).eml", "Report.eml"]);
    assert.match(read(join(out, "Report (2).eml")), /second copy/);
  }));

test("get_message_source: '/' and ':' in the subject can't create paths", () =>
  F(async (h, out) => {
    const r = await h.ok("get_message_source", {
      message: wref(h, "a/b: c"),
      save_to_folder: out,
    });
    assert.equal(dirname(r.saved), out);
    assert.doesNotMatch(basename(r.saved), /[/:]/);
    assert.match(basename(r.saved), /c\.eml$/);
    assert.deepEqual(files(out), [basename(r.saved)]);
  }));

test("get_message_source: a sub-folder of an allowed folder is created", () =>
  F(async (h, out) => {
    const r = await h.ok("get_message_source", {
      message: wref(h, "Report"),
      save_to_folder: join(out, "eml", "2026"),
    });
    assert.equal(r.saved, join(out, "eml", "2026", "Report.eml"));
  }));

test("get_message_source: refuses folders outside APPLE_MAIL_OUTPUT_DIRS and writes nothing", () =>
  F(async (h) => {
    const other = tmp("amm-c-other-");
    const e = await h.fail("get_message_source", {
      message: wref(h, "Report"),
      save_to_folder: other,
    });
    assert.match(e, /Refusing to write to .*APPLE_MAIL_OUTPUT_DIRS/s);
    assert.deepEqual(files(other), []);
  }));

test("get_message_source: refuses ~/Library even when everything under home were allowed", () =>
  F(
    async (h) => {
      const target = join(homedir(), "Library", "amm-c-should-not-exist");
      const e = await h.fail("get_message_source", {
        message: wref(h, "Report"),
        save_to_folder: target,
      });
      assert.match(e, /inside ~\/Library/);
      assert.equal(existsSync(target), false);
    },
    { APPLE_MAIL_OUTPUT_DIRS: homedir() },
  ));

// ------------------------------------------------------------------ list_attachments

test("list_attachments: names, MIME types, sizes, download state and the message ref", () =>
  F(async (h) => {
    const r = await h.ok("list_attachments", { message: wref(h, "Report") });
    assert.deepEqual(r.message, wref(h, "Report"));
    assert.deepEqual(r.attachments, [
      {
        name: "report.pdf",
        mime_type: "application/pdf",
        size: 11,
        downloaded: true,
      },
      { name: "data.csv", mime_type: "text/csv", size: 8, downloaded: true },
    ]);
  }));

test("list_attachments: a not-yet-downloaded attachment and a message without any", () =>
  F(async (h) => {
    const p = await h.ok("list_attachments", { message: wref(h, "Partial") });
    assert.deepEqual(
      p.attachments.map((a) => [a.name, a.downloaded]),
      [["big.zip", false]],
    );
    const none = await h.ok("list_attachments", {
      message: wref(h, "<script>alert(1)</script> & co"),
    });
    assert.deepEqual(none.attachments, []);
  }));

test("list_attachments: works with a bare id", () =>
  F(async (h) => {
    const r = await h.ok("list_attachments", {
      message: { id: wref(h, "Report").id },
    });
    assert.equal(r.message.mailbox, "INBOX");
    assert.equal(r.attachments.length, 2);
  }));

// ------------------------------------------------------------------ save_attachments

test("save_attachments: saves every attachment with its exact content", () =>
  F(async (h, out) => {
    const r = await h.ok("save_attachments", {
      message: wref(h, "Report"),
      folder: out,
    });
    assert.equal(r.folder, out);
    assert.deepEqual(
      r.saved.map((s) => [basename(s.path), s.name, s.mime_type, s.size]),
      [
        ["report.pdf", "report.pdf", "application/pdf", 11],
        ["data.csv", "data.csv", "text/csv", 8],
      ],
    );
    assert.equal(read(join(out, "report.pdf")), "%PDF report");
    assert.equal(read(join(out, "data.csv")), "a,b\n1,2\n");
    assert.equal(r.errors, undefined);
  }));

test("save_attachments: only the named ones (case-insensitive)", () =>
  F(async (h, out) => {
    const r = await h.ok("save_attachments", {
      message: wref(h, "Report"),
      folder: out,
      names: ["DATA.CSV"],
    });
    assert.deepEqual(
      r.saved.map((s) => s.name),
      ["data.csv"],
    );
    assert.deepEqual(files(out), ["data.csv"]);
  }));

test("save_attachments: an unknown name is reported as an error, the rest is saved", () =>
  F(async (h, out) => {
    const r = await h.ok("save_attachments", {
      message: wref(h, "Report"),
      folder: out,
      names: ["report.pdf", "nope.pdf"],
    });
    assert.deepEqual(
      r.saved.map((s) => s.name),
      ["report.pdf"],
    );
    assert.deepEqual(r.errors, [
      { name: "nope.pdf", error: "no attachment with this name" },
    ]);
    assert.deepEqual(files(out), ["report.pdf"]);
  }));

test("save_attachments: a named attachment missing from the downloaded source falls back to Mail's save", () =>
  F(async (h, out) => {
    const r = await h.ok("save_attachments", {
      message: wref(h, "Partial"),
      folder: out,
      names: ["big.zip"],
    });
    assert.deepEqual(r.saved, [
      { path: join(out, "big.zip"), name: "big.zip", via: "mail" },
    ]);
    assert.equal(read(join(out, "big.zip")), "ZIPDATA");
    assert.deepEqual(
      h.world.calls.filter((c) => c.cmd === "save attachment"),
      [{ cmd: "save attachment", name: "big.zip", path: join(out, "big.zip") }],
    );
  }));

test("save_attachments: without names, attachments only Mail knows about are saved through Mail", () =>
  F(async (h, out) => {
    const r = await h.ok("save_attachments", {
      message: wref(h, "Partial"),
      folder: out,
    });
    assert.deepEqual(
      r.saved.map((s) => [s.name, s.via]),
      [["big.zip", "mail"]],
    );
    assert.deepEqual(files(out), ["big.zip"]);
  }));

test("save_attachments: Mail's fallback save also avoids existing names", () =>
  F(async (h, out) => {
    writeFileSync(join(out, "big.zip"), "already here");
    const r = await h.ok("save_attachments", {
      message: wref(h, "Partial"),
      folder: out,
      names: ["big.zip"],
    });
    assert.equal(r.saved[0].path, join(out, "big (2).zip"));
    assert.equal(read(join(out, "big.zip")), "already here");
  }));

test("save_attachments: existing files get ' (2)' unless overwrite is true", () =>
  F(async (h, out) => {
    writeFileSync(join(out, "report.pdf"), "old");
    const r = await h.ok("save_attachments", {
      message: wref(h, "Report"),
      folder: out,
      names: ["report.pdf"],
    });
    assert.equal(basename(r.saved[0].path), "report (2).pdf");
    assert.equal(read(join(out, "report.pdf")), "old");
    const o = await h.ok("save_attachments", {
      message: wref(h, "Report"),
      folder: out,
      names: ["report.pdf"],
      overwrite: true,
    });
    assert.equal(o.saved[0].path, join(out, "report.pdf"));
    assert.equal(read(join(out, "report.pdf")), "%PDF report");
  }));

test("save_attachments: embedded images are skipped by default", () =>
  F(async (h, out) => {
    const r = await h.ok("save_attachments", { message: wref(h, "Inline pic"), folder: out });
    assert.deepEqual(r.saved.map((s) => s.name), ["doc.txt"]);
    assert.deepEqual(files(out), ["doc.txt"]);
  }));

test("save_attachments: include_inline also saves embedded images", () =>
  F(async (h, out) => {
    const r = await h.ok("save_attachments", { message: wref(h, "Inline pic"), folder: out, include_inline: true });
    assert.deepEqual(r.saved.map((s) => s.name).sort(), ["doc.txt", "logo.png"]);
    assert.equal(read(join(out, "logo.png")), "PNGDATA");
  }));

test("save_attachments: an attachment name with ../ stays inside the target folder", () =>
  F(async (h, out) => {
    const r = await h.ok("save_attachments", {
      message: wref(h, "Tricky names"),
      folder: join(out, "inner"),
    });
    assert.equal(r.saved[0].path, join(out, "inner", "escape.txt"));
    assert.equal(existsSync(join(out, "escape.txt")), false);
    assert.equal(existsSync(join(dirname(out), "escape.txt")), false);
  }));

test("save_attachments: refused outside APPLE_MAIL_OUTPUT_DIRS, nothing written", () =>
  F(async (h) => {
    const other = tmp("amm-c-other-");
    const e = await h.fail("save_attachments", {
      message: wref(h, "Report"),
      folder: other,
    });
    assert.match(e, /Refusing to write to/);
    assert.deepEqual(files(other), []);
  }));

test("save_attachments: without folder the default ~/Downloads must be allowed", () =>
  F(async (h) => {
    const e = await h.fail("save_attachments", { message: wref(h, "Report") });
    assert.match(
      e,
      /Refusing to write to .*Downloads.*APPLE_MAIL_OUTPUT_DIRS/s,
    );
  }));

// ------------------------------------------------------------------ export_messages

const reportRefs = (h) => [wref(h, "Report"), wref(h, "Report", 1)];

test("export_messages eml: one exact .eml per message, same-name files get ' (2)'", () =>
  F(async (h, out) => {
    const r = await h.ok("export_messages", {
      messages: reportRefs(h),
      format: "eml",
      folder: out,
    });
    assert.equal(r.exported, 2);
    assert.equal(r.format, "eml");
    assert.deepEqual(files(out), [
      "2026-11-05 Report (2).eml",
      "2026-11-05 Report.eml",
    ]);
    assert.equal(
      read(join(out, "2026-11-05 Report.eml")),
      h.world.find("Report")[0].source(),
    );
    assert.deepEqual(
      r.files.sort(),
      files(out)
        .map((f) => join(out, f))
        .sort(),
    );
  }));

test("export_messages mbox: one file, mboxrd 'From ' separators and escaping", () =>
  F(async (h, out) => {
    const r = await h.ok("export_messages", {
      messages: [wref(h, "Report"), wref(h, "Inline pic")],
      format: "mbox",
      folder: out,
    });
    assert.equal(r.files.length, 1);
    assert.match(basename(r.files[0]), /^mail-export-.*\.mbox$/);
    const mbox = read(r.files[0]);
    const seps = mbox.split("\n").filter((l) => /^From \S+ /.test(l));
    assert.deepEqual(seps, [
      "From ann@corp.example Thu Nov 05 12:00:00 2026",
      "From cy@corp.example Wed Nov 04 12:00:00 2026",
    ]);
    assert.match(mbox, /^>From the desk of Ann$/m);
    assert.match(mbox, /^>>From quoted$/m);
    assert.doesNotMatch(mbox, /^From the desk/m);
    assert.doesNotMatch(mbox, /\r\n/, "line endings normalised to LF");
  }));

test("export_messages txt (combined): header block and body per message in one file", () =>
  F(async (h, out) => {
    const r = await h.ok("export_messages", {
      messages: reportRefs(h),
      format: "txt",
      folder: out,
    });
    assert.equal(r.files.length, 1);
    const t = read(r.files[0]);
    assert.match(
      t,
      /^Subject: Report\nFrom: "?Ann"? <ann@corp\.example>\nTo: me@example\.com\nCc: bob@corp\.example\nDate: 2026-11-05T12:00:00\.000Z\n\nSee attached\./,
    );
    assert.equal(t.split("=".repeat(72)).length - 1, 2);
    assert.match(t, /second copy/);
  }));

test("export_messages md (combined): markdown sections", () =>
  F(async (h, out) => {
    const r = await h.ok("export_messages", {
      messages: [wref(h, "Report")],
      format: "md",
      folder: out,
    });
    const md = read(r.files[0]);
    assert.match(
      md,
      /^## Report\n\n- \*\*From:\*\* "?Ann"? <ann@corp\.example>\n- \*\*To:\*\* me@example\.com\n- \*\*Cc:\*\* bob@corp\.example\n- \*\*Date:\*\* 2026-11-05T12:00:00\.000Z\n\nSee attached\./,
    );
    assert.match(md, /\n---\n$/);
  }));

test("export_messages html (combined): CSP meta tag, escaped subjects, untrusted HTML kept inside the page", () =>
  F(async (h, out) => {
    const r = await h.ok("export_messages", {
      messages: [
        wref(h, "<script>alert(1)</script> & co"),
        wref(h, "Inline pic"),
      ],
      format: "html",
      folder: out,
    });
    const html = read(r.files[0]);
    assert.match(
      html,
      /^<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: cid:; style-src 'unsafe-inline'; font-src data:">/,
    );
    assert.match(html, /<title>Mail export<\/title>/);
    assert.match(
      html,
      /<h2>&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; co<\/h2>/,
    );
    assert.doesNotMatch(html, /<script>alert\(1\)/);
    assert.match(
      html,
      /<pre>plain &lt;b&gt;not bold&lt;\/b&gt;<\/pre>/,
      "plain bodies are escaped",
    );
    assert.match(
      html,
      /<p>Logo: <img src="data:image\/png;base64,[^"]+"><\/p>/,
      "HTML bodies are kept, embedded images inlined as data: (allowed by the CSP)",
    );
    assert.match(
      html,
      /<b>From:<\/b> (&quot;)?Eve(&quot;)? &lt;eve@corp\.example&gt;/,
    );
  }));

test("export_messages html (separate files): each page has its own CSP and escaped title", () =>
  F(async (h, out) => {
    const r = await h.ok("export_messages", {
      messages: [wref(h, "<script>alert(1)</script> & co"), wref(h, "Report")],
      format: "html",
      folder: out,
      separate_files: true,
    });
    assert.equal(r.files.length, 2);
    for (const f of r.files) assert.match(read(f), /Content-Security-Policy/);
    const evil = r.files.find((f) => read(f).includes("alert"));
    assert.match(
      read(evil),
      /<title>&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; co<\/title>/,
    );
    assert.ok(
      r.files.every((f) => dirname(f) === out),
      "file names can't escape the folder",
    );
  }));

test("export_messages json (combined): one array with headers, text and attachment metadata", () =>
  F(async (h, out) => {
    const r = await h.ok("export_messages", {
      messages: [wref(h, "Report"), wref(h, "Partial")],
      format: "json",
      folder: out,
    });
    assert.equal(r.files.length, 1);
    assert.match(basename(r.files[0]), /^mail-export-.*\.json$/);
    const arr = JSON.parse(read(r.files[0]));
    assert.equal(arr.length, 2);
    assert.match(arr[0].from, /^"?Ann"? <ann@corp\.example>$/);
    assert.deepEqual(
      { ...arr[0], text: arr[0].text.trim() },
      {
        from: arr[0].from,
        to: "me@example.com",
        cc: "bob@corp.example",
        date: "2026-11-05T12:00:00.000Z",
        subject: "Report",
        text: "See attached.\nFrom the desk of Ann\n>From quoted",
        attachments: [
          { name: "report.pdf", type: "application/pdf", size: 11 },
          { name: "data.csv", type: "text/csv", size: 8 },
        ],
      },
    );
    assert.deepEqual(
      arr[1].attachments,
      [],
      "big.zip isn't in the downloaded source",
    );
  }));

test("export_messages json/txt with separate_files: one file per message", async (t) => {
  for (const format of ["json", "txt", "md"])
    await t.test(format, () =>
      F(async (h, out) => {
        const r = await h.ok("export_messages", {
          messages: [wref(h, "Report"), wref(h, "Inline pic")],
          format,
          folder: out,
          separate_files: true,
        });
        assert.deepEqual(files(out), [
          `2026-11-04 Inline pic.${format}`,
          `2026-11-05 Report.${format}`,
        ]);
        assert.equal(r.files.length, 2);
        if (format === "json")
          assert.equal(
            JSON.parse(read(join(out, "2026-11-05 Report.json"))).subject,
            "Report",
          );
      }),
    );
});

test("export_messages: where filter selects the messages", () =>
  F(async (h, out) => {
    const r = await h.ok("export_messages", {
      where: { subject: "Report" },
      format: "eml",
      folder: out,
    });
    assert.equal(r.exported, 2);
    assert.equal(files(out).length, 2);
  }));

test("export_messages: dry_run reports what would be exported and writes nothing", () =>
  F(async (h, out) => {
    const r = await h.ok("export_messages", {
      where: { from: "ann@corp" },
      format: "mbox",
      folder: out,
      dry_run: true,
    });
    assert.equal(r.dry_run, true);
    assert.equal(r.would_affect, 2);
    assert.equal(r.action, "export as mbox");
    assert.deepEqual(
      r.sample.map((s) => s.subject),
      ["Report", "Report"],
    );
    assert.match(r.next, /expected_count: 2/);
    assert.deepEqual(files(out), []);
  }));

test("export_messages: no match exports nothing", () =>
  F(async (h, out) => {
    const r = await h.ok("export_messages", {
      where: { subject: "zzz-none" },
      format: "json",
      folder: out,
    });
    assert.deepEqual(r, { exported: 0, note: "No messages matched." });
    assert.deepEqual(files(out), []);
  }));

test("export_messages: selection errors (both/neither messages and where, empty where)", () =>
  F(async (h, out) => {
    assert.match(
      await h.fail("export_messages", { format: "eml", folder: out }),
      /Pass either messages or where/,
    );
    assert.match(
      await h.fail("export_messages", {
        messages: [wref(h, "Report")],
        where: { subject: "Report" },
        format: "eml",
        folder: out,
      }),
      /Pass either messages or where/,
    );
    assert.match(
      await h.fail("export_messages", {
        where: {},
        format: "eml",
        folder: out,
      }),
      /where needs a mailbox or at least one filter/,
    );
    assert.deepEqual(files(out), []);
  }));

test("export_messages: refused folder writes nothing", () =>
  F(async (h) => {
    const other = tmp("amm-c-other-");
    const e = await h.fail("export_messages", {
      messages: [wref(h, "Report")],
      format: "eml",
      folder: other,
    });
    assert.match(e, /Refusing to write to/);
    assert.deepEqual(files(other), []);
  }));

test("export_messages: APPLE_MAIL_MAX_BULK caps filters and lists (dry runs still count)", () =>
  F(
    async (h, out) => {
      const w = await h.fail("export_messages", {
        where: { to: "me@example.com" },
        format: "eml",
        folder: out,
      });
      assert.match(w, /7 messages match, more than the 2 this call may touch/);
      const m = await h.fail("export_messages", {
        messages: [wref(h, "Report"), wref(h, "Report", 1), wref(h, "Partial")],
        format: "eml",
        folder: out,
      });
      assert.match(
        m,
        /3 messages given; this server allows at most 2 per call \(APPLE_MAIL_MAX_BULK\)/,
      );
      const dry = await h.ok("export_messages", {
        where: { to: "me@example.com" },
        format: "eml",
        dry_run: true,
      });
      assert.equal(dry.would_affect, 7);
      assert.deepEqual(files(out), []);
      const ok = await h.ok("export_messages", {
        where: { subject: "Report" },
        format: "eml",
        folder: out,
      });
      assert.equal(ok.exported, 2);
    },
    { APPLE_MAIL_MAX_BULK: "2" },
  ));

test("export_messages: a smaller per-call limit applies too", () =>
  F(async (h, out) => {
    const e = await h.fail("export_messages", {
      where: { subject: "Report" },
      format: "eml",
      folder: out,
      limit: 1,
    });
    assert.match(e, /2 messages match, more than the 1/);
  }));

test("export_messages: expected_count guards against a changed selection", () =>
  F(async (h, out) => {
    const e = await h.fail("export_messages", {
      where: { subject: "Report" },
      format: "eml",
      folder: out,
      expected_count: 3,
    });
    assert.match(e, /Expected 3 messages but 2 match now; nothing was changed/);
    assert.deepEqual(files(out), []);
    const ok = await h.ok("export_messages", {
      where: { subject: "Report" },
      format: "eml",
      folder: out,
      expected_count: 2,
    });
    assert.equal(ok.exported, 2);
  }));

test("export_messages: a stale ref fails clearly", () =>
  F(async (h, out) => {
    const e = await h.fail("export_messages", {
      messages: [{ account: "Files", mailbox: "INBOX", id: 999999 }],
      format: "eml",
      folder: out,
    });
    assert.match(e, /Message id 999999 is not in Files › INBOX/);
  }));
