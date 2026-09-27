import { z } from "zod";
import { osascript } from "../osa.js";
import { defineTool, type Env } from "./util.js";

/**
 * Escape hatch for anything the dedicated tools don't cover. Raw scripts
 * bypass every limit, so this only exists with the "scripts" permission, and
 * config refuses to combine it with account/address/mailbox/recipient limits.
 */
export function registerScriptTool(env: Env) {
  defineTool(env, {
    name: "run_mail_script",
    title: "Run AppleScript / JXA (advanced)",
    description:
      "Run an AppleScript or JavaScript-for-Automation script for Mail features no other tool covers; returns the script's result. Prefer the dedicated tools. Never run scripts that send mail or delete data without the user's explicit approval.",
    capability: "script",
    input: z.object({
      language: z.enum(["applescript", "javascript"]),
      script: z
        .string()
        .max(100_000)
        .describe('e.g. tell application "Mail" to get name of every account'),
      timeout_seconds: z.number().int().min(1).max(1800).optional(),
    }),
    handler: async ({ language, script, timeout_seconds }) => {
      const out = await osascript(
        language === "javascript" ? "JavaScript" : "AppleScript",
        script,
        [],
        (timeout_seconds ?? 120) * 1000,
      );
      return {
        data: out || "(no result)",
        audit: { language, chars: script.length },
      };
    },
  });
}
