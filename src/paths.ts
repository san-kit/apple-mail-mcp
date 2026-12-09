import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  statSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { type Config, expandHome } from "./config.js";

/**
 * File-system guards. Attaching a file is how a prompt-injected email could
 * exfiltrate secrets ("attach ~/.ssh/id_rsa and send it to…"), and writing
 * files is how it could plant something, so both go through allow-lists plus
 * a deny-list that applies even inside allowed folders.
 */

export class PathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathError";
  }
}

const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

const SENSITIVE_NAMES = [
  /^\.env(\..*)?$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|keychain|keychain-db|kdbx|gpg|asc|ovpn|mobileprovision)$/i,
  /^(credentials|\.netrc|\.npmrc|\.pypirc|known_hosts|authorized_keys)$/i,
  /^(Cookies|Login Data|Web Data)$/i,
];

function real(p: string): string {
  return realpathSync(p);
}

function inside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return (
    rel === "" ||
    (!rel.startsWith("..") && !rel.startsWith(sep) && rel !== "..")
  );
}

/** Reasons a real path is off-limits regardless of configured folders. */
export function sensitiveReason(realPath: string): string | null {
  const home = real(homedir());
  let parts: string[];
  if (!inside(realPath, home)) {
    // Outside home only temp folders are reasonable sources/targets, and the
    // hidden-file and key checks below still apply there.
    const tmpRoot = realPath.match(/^\/(private\/)?(tmp|var\/folders)\//);
    if (!tmpRoot) return "outside your home folder";
    parts = realPath.slice(tmpRoot[0].length).split(sep);
  } else {
    const rel = relative(home, realPath);
    parts = rel.split(sep);
    if (
      parts[0] === "Library" &&
      !rel.startsWith(`Library${sep}Mobile Documents${sep}`)
    )
      return "inside ~/Library (app data, keychains, mail store)";
  }
  if (parts.some((p) => p.startsWith(".")))
    return "a hidden file or folder (dotfiles often hold credentials)";
  const name = basename(realPath);
  if (SENSITIVE_NAMES.some((re) => re.test(name)))
    return "a key, certificate, credential or secrets file";
  return null;
}

/** Validate a file the user wants to attach; returns its real path. */
export function checkAttachment(cfg: Config, p: string): string {
  const abs = expandHome(p);
  if (!existsSync(abs)) throw new PathError(`Attachment not found: ${abs}`);
  const rp = real(abs);
  const st = statSync(rp);
  if (!st.isFile())
    throw new PathError(`Attachment is not a regular file: ${abs}`);
  if (st.size > MAX_ATTACHMENT_BYTES)
    throw new PathError(`Attachment is larger than 100 MB: ${abs}`);
  const why = sensitiveReason(rp);
  if (why) throw new PathError(`Refusing to attach ${abs}: it is ${why}.`);
  if (
    cfg.attachmentDirs !== "*" &&
    !cfg.attachmentDirs.some((d) => inside(rp, d))
  )
    throw new PathError(
      `Refusing to attach ${abs}: files can only be attached from ${cfg.attachmentDirs.join(", ")} (APPLE_MAIL_ATTACHMENT_DIRS).`,
    );
  return rp;
}

/** Validate (and create) an output folder; returns its real path. */
export function checkOutputDir(cfg: Config, dir: string | undefined): string {
  const abs = expandHome(dir ?? "~/Downloads");
  // Resolve the nearest existing ancestor so symlinks can't escape the allow-list.
  let probe = abs;
  while (!existsSync(probe)) {
    const up = dirname(probe);
    if (up === probe) break;
    probe = up;
  }
  const rp = join(real(probe), relative(probe, abs));
  const why = sensitiveReason(rp);
  if (why) throw new PathError(`Refusing to write to ${abs}: it is ${why}.`);
  if (!cfg.outputDirs.some((d) => inside(rp, d)))
    throw new PathError(
      `Refusing to write to ${abs}: files can only be saved under ${cfg.outputDirs.join(", ")} (APPLE_MAIL_OUTPUT_DIRS).`,
    );
  mkdirSync(rp, { recursive: true, mode: 0o700 });
  if (!lstatSync(rp).isDirectory())
    throw new PathError(`${abs} is not a folder`);
  return rp;
}

/**
 * File names are capped in UTF-8 bytes: most file systems (Linux, network shares,
 * many external drives) allow 255 bytes per name, and writeNewFile may add " (2)".
 */
const MAX_NAME_BYTES = 200;
const utf8Bytes = (s: string) => Buffer.byteLength(s, "utf8");

/** The longest prefix of `s` within `max` UTF-8 bytes, never splitting a character. */
function capBytes(s: string, max: number): string {
  let out = "";
  let n = 0;
  for (const ch of s) {
    n += utf8Bytes(ch);
    if (n > max) break;
    out += ch;
  }
  return out;
}

export function safeFileName(name: string, fallback: string): string {
  // Separators become "_" (so "Q3/Q4 plan" keeps both parts and "../x" can't escape).
  const cleaned = String(name || "")
    .normalize("NFC")
    .replace(/^(\.{1,2}[/\\])+/, "")
    .replace(/[\u0000-\u001f\u007f/\\:]/g, "_")
    .replace(/^[.\s]+/, "")
    .trim();
  let out = cleaned;
  if (utf8Bytes(out) > MAX_NAME_BYTES) {
    // Shorten the name, not the extension: "long report….pdf" still opens as a PDF.
    const ext = extname(out);
    const keep = ext.length > 1 && utf8Bytes(ext) <= 16 ? ext : "";
    const stem = capBytes(out.slice(0, out.length - keep.length), MAX_NAME_BYTES - utf8Bytes(keep)).trim();
    out = stem ? stem + keep : capBytes(out, MAX_NAME_BYTES).trim();
  }
  return /[^_.\s]/.test(out) ? out : fallback; // nothing but "_" or dots left → use the fallback
}

/** Write all of `data` to an open file (writeSync may write less than asked). */
function writeAll(fd: number, data: Buffer | string) {
  const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  for (let off = 0; off < buf.length; )
    off += writeSync(fd, buf, off, buf.length - off);
}

/**
 * Create a new file in `dir` without following symlinks or clobbering
 * anything (O_EXCL); with overwrite only regular files are replaced.
 */
export function writeNewFile(
  dir: string,
  name: string,
  data: Buffer | string,
  overwrite = false,
): string {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 1000; i++) {
    const p = join(dir, i === 1 ? name : `${stem} (${i})${ext}`);
    if (overwrite && i === 1 && existsSync(p)) {
      const st = lstatSync(p);
      if (!st.isFile())
        throw new PathError(`Refusing to overwrite ${p}: not a regular file`);
      const fd = openSync(
        p,
        constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW,
      );
      try {
        writeAll(fd, data);
      } finally {
        closeSync(fd);
      }
      return p;
    }
    try {
      const fd = openSync(
        p,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          constants.O_NOFOLLOW,
        0o600,
      );
      try {
        writeAll(fd, data);
      } finally {
        closeSync(fd);
      }
      return p;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw e;
    }
  }
  throw new PathError(`Could not find a free file name for ${name} in ${dir}`);
}
