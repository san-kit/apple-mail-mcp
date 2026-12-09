// Unit tests for dist/paths.js: deny-list, attachment/output folder guards, file names, safe writes.
// Every file written here lives in a private temp folder.
// Run: node --test test/unit/paths.test.mjs
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadConfig } from "../../dist/config.js";
import {
  checkAttachment,
  checkOutputDir,
  PathError,
  safeFileName,
  sensitiveReason,
  writeNewFile,
} from "../../dist/paths.js";

const HOME = realpathSync(homedir());
const H = (...p) => join(HOME, ...p);
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "amm-paths-")));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
/** A fresh real temp folder. */
const fresh = () => {
  const d = join(ROOT, `t${++n}`);
  mkdirSync(d);
  return d;
};
const cfg = (env) => loadConfig({ APPLE_MAIL_AUDIT_LOG: "off", ...env }, []);

const LIB = "inside ~/Library (app data, keychains, mail store)";
const HIDDEN = "a hidden file or folder (dotfiles often hold credentials)";
const SECRET = "a key, certificate, credential or secrets file";
const OUTSIDE = "outside your home folder";

// ---------------------------------------------------------------- sensitiveReason

for (const [path, reason] of [
  ["/etc/passwd", OUTSIDE],
  ["/private/etc/hosts", OUTSIDE],
  ["/usr/local/bin/tool", OUTSIDE],
  ["/Volumes/USB/report.pdf", OUTSIDE],
  ["/var/log/system.log", OUTSIDE],
  ["/tmpfiles/report.pdf", OUTSIDE],
  [`${HOME}X/report.pdf`, OUTSIDE],
  ["/tmp/report.pdf", null],
  ["/private/tmp/a/b.txt", null],
  ["/var/folders/ab/cd/T/x.pdf", null],
  ["/private/var/folders/ab/cd/T/x.pdf", null],
  [H("Library"), LIB],
  [H("Library", "Keychains", "login.keychain-db"), LIB],
  [H("Library", "Mail", "V10", "msg.emlx"), LIB],
  [H("Library", "Application Support", "App", "data.db"), LIB],
  [H("Library", "Mobile Documents", "com~apple~CloudDocs", "report.pdf"), null],
  [
    H(
      "Library",
      "Mobile Documents",
      "iCloud~md~obsidian",
      "Documents",
      "note.md",
    ),
    null,
  ],
  [
    H("Library", "Mobile Documents", "com~apple~CloudDocs", ".ssh", "config"),
    HIDDEN,
  ],
  [
    H("Library", "Mobile Documents", "com~apple~CloudDocs", "server.pem"),
    SECRET,
  ],
  [H("LibraryBackup", "x.pdf"), null],
  [H("Documents", "Library", "x.pdf"), null],
  [H(".ssh", "id_rsa"), HIDDEN],
  [H(".config", "app", "settings.json"), HIDDEN],
  [H(".zshrc"), HIDDEN],
  [H("Documents", ".git", "config"), HIDDEN],
  [H("Documents", ".hidden-report.pdf"), HIDDEN],
  [H("Downloads", ".env"), HIDDEN],
  [H("Downloads", ".env.production"), HIDDEN],
  [H("Documents", ".netrc"), HIDDEN],
  [H("Documents", "report.pdf"), null],
  [H("Downloads", "invoice 2026.pdf"), null],
  [H("Desktop", "keynote.pdf"), null],
  [H("Documents", "pemberton.docx"), null],
  [H("Documents", "monkey.txt"), null],
])
  test(`sensitiveReason(${path.replace(HOME, "~")}) → ${reason ?? "ok"}`, () => {
    assert.equal(sensitiveReason(path), reason);
  });

for (const name of [
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "id_ed25519.pub",
  "ID_RSA",
  "server.pem",
  "SERVER.PEM",
  "private.key",
  "cert.p12",
  "cert.pfx",
  "login.keychain",
  "login.keychain-db",
  "vault.kdbx",
  "secret.gpg",
  "pubkey.asc",
  "office.ovpn",
  "app.mobileprovision",
  "credentials",
  "known_hosts",
  "authorized_keys",
  "Cookies",
  "Login Data",
  "Web Data",
])
  test(`sensitiveReason: ~/Documents/${name} is a secrets file`, () => {
    assert.equal(sensitiveReason(H("Documents", name)), SECRET);
  });

// ---------------------------------------------------------------- checkAttachment

test("checkAttachment: a file in an allowed folder returns its real path", () => {
  const d = fresh();
  writeFileSync(join(d, "ok.txt"), "x");
  // Use the /var/... spelling: the result must be the real /private/var/... path.
  const viaSymlink = join(
    tmpdir(),
    d.slice(realpathSync(tmpdir()).length),
    "ok.txt",
  );
  assert.equal(
    checkAttachment(cfg({ APPLE_MAIL_ATTACHMENT_DIRS: d }), viaSymlink),
    join(d, "ok.txt"),
  );
});

test("checkAttachment: missing file → 'Attachment not found' with the absolute path", () => {
  const d = fresh();
  assert.throws(
    () =>
      checkAttachment(
        cfg({ APPLE_MAIL_ATTACHMENT_DIRS: d }),
        join(d, "missing.pdf"),
      ),
    (e) =>
      e instanceof PathError &&
      e.message === `Attachment not found: ${join(d, "missing.pdf")}`,
  );
});

test("checkAttachment: ~ is expanded before checking", () => {
  assert.throws(
    () =>
      checkAttachment(
        cfg({ APPLE_MAIL_ATTACHMENT_DIRS: "*" }),
        "~/amm-test-definitely-missing-file.pdf",
      ),
    (e) =>
      e.message ===
      `Attachment not found: ${join(homedir(), "amm-test-definitely-missing-file.pdf")}`,
  );
});

test("checkAttachment: a folder is not a regular file", () => {
  const d = fresh();
  mkdirSync(join(d, "folder"));
  assert.throws(
    () =>
      checkAttachment(
        cfg({ APPLE_MAIL_ATTACHMENT_DIRS: d }),
        join(d, "folder"),
      ),
    /Attachment is not a regular file/,
  );
});

test("checkAttachment: exactly 100 MB is allowed", () => {
  const d = fresh();
  const f = join(d, "big.bin");
  writeFileSync(f, "");
  truncateSync(f, 100 * 1024 * 1024); // sparse: no real disk use
  assert.equal(checkAttachment(cfg({ APPLE_MAIL_ATTACHMENT_DIRS: d }), f), f);
});

test("checkAttachment: over 100 MB is refused", () => {
  const d = fresh();
  const f = join(d, "huge.bin");
  writeFileSync(f, "");
  truncateSync(f, 100 * 1024 * 1024 + 1);
  assert.throws(
    () => checkAttachment(cfg({ APPLE_MAIL_ATTACHMENT_DIRS: "*" }), f),
    /larger than 100 MB/,
  );
});

test("checkAttachment: a file outside the allowed folders is refused, naming the setting", () => {
  const allowed = fresh();
  const other = fresh();
  writeFileSync(join(other, "x.txt"), "x");
  assert.throws(
    () =>
      checkAttachment(
        cfg({ APPLE_MAIL_ATTACHMENT_DIRS: allowed }),
        join(other, "x.txt"),
      ),
    (e) =>
      e instanceof PathError &&
      e.message.includes(
        `files can only be attached from ${allowed} (APPLE_MAIL_ATTACHMENT_DIRS)`,
      ),
  );
});

test("checkAttachment: a sibling folder sharing the prefix is not inside", () => {
  const base = fresh();
  mkdirSync(join(base, "allowed"));
  mkdirSync(join(base, "allowed-evil"));
  writeFileSync(join(base, "allowed-evil", "x.txt"), "x");
  assert.throws(
    () =>
      checkAttachment(
        cfg({ APPLE_MAIL_ATTACHMENT_DIRS: join(base, "allowed") }),
        join(base, "allowed-evil", "x.txt"),
      ),
    /only be attached from/,
  );
});

test("checkAttachment: '..' in the path can't climb out of an allowed folder", () => {
  const base = fresh();
  mkdirSync(join(base, "allowed"));
  mkdirSync(join(base, "other"));
  writeFileSync(join(base, "other", "x.txt"), "x");
  assert.throws(
    () =>
      checkAttachment(
        cfg({ APPLE_MAIL_ATTACHMENT_DIRS: join(base, "allowed") }),
        `${join(base, "allowed")}/../other/x.txt`,
      ),
    /only be attached from/,
  );
});

test("checkAttachment: files in sub-folders of an allowed folder are fine", () => {
  const d = fresh();
  mkdirSync(join(d, "a", "b"), { recursive: true });
  writeFileSync(join(d, "a", "b", "deep.txt"), "x");
  assert.equal(
    checkAttachment(
      cfg({ APPLE_MAIL_ATTACHMENT_DIRS: d }),
      join(d, "a", "b", "deep.txt"),
    ),
    join(d, "a", "b", "deep.txt"),
  );
});

test("checkAttachment: a symlinked folder inside the allowed folder can't escape it", () => {
  const allowed = fresh();
  const other = fresh();
  writeFileSync(join(other, "secret.txt"), "x");
  symlinkSync(other, join(allowed, "linkdir"));
  assert.throws(
    () =>
      checkAttachment(
        cfg({ APPLE_MAIL_ATTACHMENT_DIRS: allowed }),
        join(allowed, "linkdir", "secret.txt"),
      ),
    /only be attached from/,
  );
});

test("checkAttachment: a symlink from elsewhere into the allowed folder resolves to the real file", () => {
  const allowed = fresh();
  const other = fresh();
  writeFileSync(join(allowed, "ok.txt"), "x");
  symlinkSync(join(allowed, "ok.txt"), join(other, "link.txt"));
  assert.equal(
    checkAttachment(
      cfg({ APPLE_MAIL_ATTACHMENT_DIRS: allowed }),
      join(other, "link.txt"),
    ),
    join(allowed, "ok.txt"),
  );
});

test('checkAttachment: "*" allows any ordinary file', () => {
  const d = fresh();
  writeFileSync(join(d, "a.pdf"), "x");
  assert.equal(
    checkAttachment(cfg({ APPLE_MAIL_ATTACHMENT_DIRS: "*" }), join(d, "a.pdf")),
    join(d, "a.pdf"),
  );
});

test('checkAttachment: "*" still refuses a symlink to a system file (outside home)', () => {
  const d = fresh();
  symlinkSync("/etc/hosts", join(d, "hosts.txt"));
  assert.throws(
    () =>
      checkAttachment(
        cfg({ APPLE_MAIL_ATTACHMENT_DIRS: "*" }),
        join(d, "hosts.txt"),
      ),
    (e) =>
      e.message ===
      `Refusing to attach ${join(d, "hosts.txt")}: it is ${OUTSIDE}.`,
  );
});

test('checkAttachment: "*" still refuses files in ~/Library', (t) => {
  const prefs = H("Library", "Preferences");
  let f;
  try {
    f = readdirSync(prefs)
      .map((x) => join(prefs, x))
      .find((p) => statSync(p).isFile());
  } catch {
    // unreadable (privacy settings) on this machine
  }
  if (!f) return t.skip("no readable file in ~/Library/Preferences");
  assert.throws(
    () => checkAttachment(cfg({ APPLE_MAIL_ATTACHMENT_DIRS: "*" }), f),
    (e) => e.message.endsWith(`it is ${LIB}.`),
  );
});

test('checkAttachment: "*" still refuses hidden files in home', (t) => {
  const f = readdirSync(HOME)
    .filter((x) => x.startsWith("."))
    .map((x) => join(HOME, x))
    .find((p) => {
      try {
        return statSync(p).isFile();
      } catch {
        return false;
      }
    });
  if (!f) return t.skip("no dotfile in the home folder");
  assert.throws(
    () => checkAttachment(cfg({ APPLE_MAIL_ATTACHMENT_DIRS: "*" }), f),
    (e) => e.message.endsWith(`it is ${HIDDEN}.`),
  );
});

// README: keys and hidden files are "always refused", whatever the folder.
for (const name of ["id_rsa", "server.pem", ".env"])
  test(`checkAttachment: a ${name} file in a temp folder is refused like anywhere else`, () => {
    const d = fresh();
    writeFileSync(join(d, name), "secret");
    assert.throws(
      () =>
        checkAttachment(
          cfg({ APPLE_MAIL_ATTACHMENT_DIRS: "*" }),
          join(d, name),
        ),
      /Refusing to attach/,
    );
  });

// ---------------------------------------------------------------- checkOutputDir

test("checkOutputDir: an existing allowed folder returns its real path", () => {
  const d = fresh();
  const viaSymlink = join(tmpdir(), d.slice(realpathSync(tmpdir()).length));
  assert.equal(
    checkOutputDir(cfg({ APPLE_MAIL_OUTPUT_DIRS: d }), viaSymlink),
    d,
  );
});

test("checkOutputDir: creates missing nested folders, private (0700)", () => {
  const d = fresh();
  const target = join(d, "a", "b", "c");
  assert.equal(
    checkOutputDir(cfg({ APPLE_MAIL_OUTPUT_DIRS: d }), target),
    target,
  );
  assert.ok(statSync(target).isDirectory());
  assert.equal(statSync(target).mode & 0o777, 0o700);
  assert.equal(statSync(join(d, "a")).mode & 0o777, 0o700);
});

test("checkOutputDir: refuses a folder outside the allowed ones and creates nothing", () => {
  const allowed = fresh();
  const other = fresh();
  assert.throws(
    () =>
      checkOutputDir(
        cfg({ APPLE_MAIL_OUTPUT_DIRS: allowed }),
        join(other, "new"),
      ),
    (e) =>
      e instanceof PathError &&
      e.message.includes(
        `files can only be saved under ${allowed} (APPLE_MAIL_OUTPUT_DIRS)`,
      ),
  );
  assert.equal(existsSync(join(other, "new")), false);
});

test("checkOutputDir: a sibling folder sharing the prefix is refused", () => {
  const base = fresh();
  mkdirSync(join(base, "out"));
  assert.throws(
    () =>
      checkOutputDir(
        cfg({ APPLE_MAIL_OUTPUT_DIRS: join(base, "out") }),
        join(base, "out-evil"),
      ),
    /only be saved under/,
  );
  assert.equal(existsSync(join(base, "out-evil")), false);
});

test("checkOutputDir: a not-yet-existing folder under an escaping symlink is refused and not created", () => {
  const allowed = fresh();
  const other = fresh();
  symlinkSync(other, join(allowed, "escape"));
  assert.throws(
    () =>
      checkOutputDir(
        cfg({ APPLE_MAIL_OUTPUT_DIRS: allowed }),
        join(allowed, "escape", "new", "deeper"),
      ),
    /only be saved under/,
  );
  assert.equal(existsSync(join(other, "new")), false);
});

test("checkOutputDir: a symlink pointing into the allowed folder is accepted as its real path", () => {
  const allowed = fresh();
  const other = fresh();
  mkdirSync(join(allowed, "real"));
  symlinkSync(join(allowed, "real"), join(other, "link"));
  assert.equal(
    checkOutputDir(
      cfg({ APPLE_MAIL_OUTPUT_DIRS: allowed }),
      join(other, "link"),
    ),
    join(allowed, "real"),
  );
});

test("checkOutputDir: an existing file is not a folder (error, file untouched)", () => {
  const d = fresh();
  writeFileSync(join(d, "file"), "keep");
  assert.throws(() =>
    checkOutputDir(cfg({ APPLE_MAIL_OUTPUT_DIRS: d }), join(d, "file")),
  );
  assert.equal(readFileSync(join(d, "file"), "utf8"), "keep");
});

test("checkOutputDir: no folder given means ~/Downloads (refused when not allowed)", () => {
  const d = fresh();
  assert.throws(
    () => checkOutputDir(cfg({ APPLE_MAIL_OUTPUT_DIRS: d }), undefined),
    (e) =>
      e.message.startsWith(
        `Refusing to write to ${join(homedir(), "Downloads")}:`,
      ),
  );
});

test("checkOutputDir: ~/Library is refused even when the whole home folder is allowed", () => {
  assert.throws(
    () =>
      checkOutputDir(cfg({ APPLE_MAIL_OUTPUT_DIRS: "~" }), "~/Library/Caches"),
    (e) => e.message.endsWith(`it is ${LIB}.`),
  );
});

test("checkOutputDir: hidden folders are refused even when the whole home folder is allowed", (t) => {
  // Only an already-existing folder is used, so nothing is ever created in home.
  const dot = readdirSync(HOME).find((x) => {
    if (!x.startsWith(".")) return false;
    try {
      return lstatSync(join(HOME, x)).isDirectory();
    } catch {
      return false;
    }
  });
  if (!dot) return t.skip("no hidden folder in the home folder");
  assert.throws(
    () => checkOutputDir(cfg({ APPLE_MAIL_OUTPUT_DIRS: "~" }), join(HOME, dot)),
    (e) => e.message.endsWith(`it is ${HIDDEN}.`),
  );
});

test("checkOutputDir: system folders are refused even if OUTPUT_DIRS is /", () => {
  assert.throws(
    () => checkOutputDir(cfg({ APPLE_MAIL_OUTPUT_DIRS: "/" }), "/etc"),
    (e) => e.message.endsWith(`it is ${OUTSIDE}.`),
  );
});

// ---------------------------------------------------------------- safeFileName

for (const [input, expected] of [
  ["report.pdf", "report.pdf"],
  ["a/b.txt", "a_b.txt"], // separators become "_" so no part of a subject is lost
  ["a\\b.txt", "a_b.txt"],
  ["Re: Invoice.pdf", "Re_ Invoice.pdf"],
  ["tab\there.txt", "tab_here.txt"],
  ["line\nbreak\r.txt", "line_break_.txt"],
  ["del\u007f.txt", "del_.txt"],
  ["\u001fstart.txt", "_start.txt"],
  [".hidden", "hidden"],
  ["...dots.txt", "dots.txt"],
  [" . .x.txt", "x.txt"],
  ["  name.txt  ", "name.txt"],
  ["été.txt", "été.txt"],
  ["😀 party.png", "😀 party.png"],
  ["Résumé – 2026.pdf", "Résumé – 2026.pdf"],
])
  test(`safeFileName(${JSON.stringify(input)}) → ${JSON.stringify(expected)}`, () => {
    assert.equal(safeFileName(input, "fallback"), expected);
  });

for (const input of ["", ".", "..", "...", "   ", "/", " . ", null, undefined])
  test(`safeFileName(${JSON.stringify(input)}) uses the fallback`, () => {
    assert.equal(safeFileName(input, "attachment-1"), "attachment-1");
  });

test("safeFileName: long names are capped at 200 bytes", () => {
  assert.equal(safeFileName("a".repeat(300), "f"), "a".repeat(200));
});

test("safeFileName: names within the cap are unchanged", () => {
  const name = `${"a".repeat(196)}.pdf`;
  assert.equal(safeFileName(name, "f"), name);
});

test("safeFileName: a capped name keeps its extension", () => {
  assert.equal(safeFileName(`${"a".repeat(300)}.pdf`, "f"), `${"a".repeat(196)}.pdf`);
});

test("safeFileName: a long \"extension\" is not kept on its own", () => {
  const out = safeFileName(`report.${"x".repeat(300)}`, "f");
  assert.equal(out, `report.${"x".repeat(193)}`);
});

test("safeFileName: multi-byte names are capped in bytes (fits 255-byte file systems)", () => {
  for (const unit of ["資料", "😀", "é"]) {
    const out = safeFileName(`${unit.repeat(200)}.pdf`, "f");
    assert.ok(Buffer.byteLength(out, "utf8") <= 200, `${unit}: ${Buffer.byteLength(out, "utf8")} bytes`);
    assert.ok(out.endsWith(".pdf"), out);
    assert.ok(out.isWellFormed());
  }
});

test("safeFileName: capping never splits an emoji into a lone surrogate", () => {
  const out = safeFileName(`a${"😀".repeat(100)}`, "f");
  assert.ok(
    out.isWellFormed(),
    "result must be valid Unicode (no lone surrogate)",
  );
});

test("safeFileName: a capped long non-ASCII name can be written and found under the returned path", () => {
  const out = safeFileName(`${"資料".repeat(100)}.pdf`, "f");
  assert.ok(out.endsWith(".pdf") && Buffer.byteLength(out, "utf8") <= 200);
  const d = fresh();
  const p = writeNewFile(d, out, "x");
  assert.deepEqual(readdirSync(d), [out]);
  assert.equal(readFileSync(p, "utf8"), "x");
});

test("safeFileName: the file written under a capped emoji name has exactly the returned name", () => {
  const out = safeFileName(`a${"😀".repeat(100)}`, "f");
  const d = fresh();
  writeNewFile(d, out, "x");
  assert.deepEqual(
    readdirSync(d),
    [out],
    "a split emoji turns into U+FFFD on disk",
  );
});

// ---------------------------------------------------------------- writeNewFile

test("writeNewFile: creates the file with the data, private (0600)", () => {
  const d = fresh();
  const p = writeNewFile(d, "a.txt", "hello");
  assert.equal(p, join(d, "a.txt"));
  assert.equal(readFileSync(p, "utf8"), "hello");
  assert.equal(statSync(p).mode & 0o777, 0o600);
});

test("writeNewFile: never clobbers — (2), (3)… and the original is untouched", () => {
  const d = fresh();
  writeNewFile(d, "x.txt", "1");
  const b = writeNewFile(d, "x.txt", "2");
  const c = writeNewFile(d, "x.txt", "3");
  assert.equal(b, join(d, "x (2).txt"));
  assert.equal(c, join(d, "x (3).txt"));
  assert.equal(readFileSync(join(d, "x.txt"), "utf8"), "1");
  assert.equal(readFileSync(c, "utf8"), "3");
});

test("writeNewFile: names without an extension get the counter at the end", () => {
  const d = fresh();
  writeNewFile(d, "README", "1");
  assert.equal(writeNewFile(d, "README", "2"), join(d, "README (2)"));
});

test("writeNewFile: only the last extension is kept after the counter", () => {
  const d = fresh();
  writeNewFile(d, "backup.tar.gz", "1");
  assert.equal(
    writeNewFile(d, "backup.tar.gz", "2"),
    join(d, "backup.tar (2).gz"),
  );
});

test("writeNewFile: binary Buffers are written byte for byte", () => {
  const d = fresh();
  const data = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  assert.deepEqual(readFileSync(writeNewFile(d, "bytes.bin", data)), data);
});

test("writeNewFile: large data is written completely", () => {
  const d = fresh();
  const data = Buffer.alloc(3 * 1024 * 1024, 7);
  assert.equal(statSync(writeNewFile(d, "big.bin", data)).size, data.length);
});

test("writeNewFile: UTF-8 strings are encoded correctly", () => {
  const d = fresh();
  assert.equal(
    readFileSync(writeNewFile(d, "u.txt", "Grüße 👋🏽"), "utf8"),
    "Grüße 👋🏽",
  );
});

test("writeNewFile(overwrite): replaces a regular file in place, truncating old content", () => {
  const d = fresh();
  writeFileSync(join(d, "r.txt"), "a much longer original text");
  const p = writeNewFile(d, "r.txt", "short", true);
  assert.equal(p, join(d, "r.txt"));
  assert.equal(readFileSync(p, "utf8"), "short");
  assert.deepEqual(readdirSync(d), ["r.txt"]);
});

test("writeNewFile(overwrite): creates the file when it doesn't exist", () => {
  const d = fresh();
  assert.equal(
    readFileSync(writeNewFile(d, "new.txt", "x", true), "utf8"),
    "x",
  );
});

test("writeNewFile(overwrite): refuses to replace a folder", () => {
  const d = fresh();
  mkdirSync(join(d, "dir.txt"));
  assert.throws(
    () => writeNewFile(d, "dir.txt", "x", true),
    (e) => e instanceof PathError && /not a regular file/.test(e.message),
  );
});

test("writeNewFile(overwrite): refuses a symlink and leaves its target untouched", () => {
  const d = fresh();
  const target = join(fresh(), "target.txt");
  writeFileSync(target, "original");
  symlinkSync(target, join(d, "link.txt"));
  assert.throws(
    () => writeNewFile(d, "link.txt", "evil", true),
    /not a regular file/,
  );
  assert.equal(readFileSync(target, "utf8"), "original");
});

test("writeNewFile: a symlink in the way is skipped, not followed", () => {
  const d = fresh();
  const target = join(fresh(), "target.txt");
  writeFileSync(target, "original");
  symlinkSync(target, join(d, "s.txt"));
  assert.equal(writeNewFile(d, "s.txt", "new"), join(d, "s (2).txt"));
  assert.equal(readFileSync(target, "utf8"), "original");
});

test("writeNewFile: a dangling symlink in the way doesn't create its target", () => {
  const d = fresh();
  const target = join(fresh(), "would-be-created.txt");
  symlinkSync(target, join(d, "dangling.txt"));
  assert.equal(
    writeNewFile(d, "dangling.txt", "x"),
    join(d, "dangling (2).txt"),
  );
  assert.equal(existsSync(target), false);
});

test("writeNewFile: a folder in the way is skipped", () => {
  const d = fresh();
  mkdirSync(join(d, "taken.txt"));
  assert.equal(writeNewFile(d, "taken.txt", "x"), join(d, "taken (2).txt"));
});

test("writeNewFile: gives up after 999 names with a clear error", () => {
  const d = fresh();
  writeFileSync(join(d, "f.txt"), "");
  for (let i = 2; i < 1000; i++) writeFileSync(join(d, `f (${i}).txt`), "");
  assert.throws(
    () => writeNewFile(d, "f.txt", "x"),
    (e) =>
      e instanceof PathError &&
      e.message === `Could not find a free file name for f.txt in ${d}`,
  );
});
