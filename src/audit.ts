import { appendFileSync, chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Config } from "./config.js";

/**
 * Append-only JSON-lines audit trail of every call that changes something
 * (never message bodies or subjects). One line per call, file mode 0600.
 */
export class Audit {
  private warned = false;
  constructor(private readonly path: string | null) {
    if (!path) return;
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      if (!existsSync(path)) {
        appendFileSync(path, "", { mode: 0o600 });
        chmodSync(path, 0o600);
      }
    } catch (e) {
      this.warn(e);
    }
  }

  static from(cfg: Config) {
    return new Audit(cfg.auditLog);
  }

  record(entry: Record<string, unknown>) {
    if (!this.path) return;
    try {
      appendFileSync(
        this.path,
        JSON.stringify({
          ts: new Date().toISOString(),
          pid: process.pid,
          ...entry,
        }) + "\n",
        {
          mode: 0o600,
        },
      );
    } catch (e) {
      this.warn(e);
    }
  }

  private warn(e: unknown) {
    if (this.warned) return;
    this.warned = true;
    console.error(
      `apple-mail-mcp: audit log ${this.path} is not writable (${(e as Error).message})`,
    );
  }
}
