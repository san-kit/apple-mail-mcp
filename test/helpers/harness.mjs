// In-process harness: the real server (config → policy → tools → MCP) over an in-memory
// transport, with Mail replaced by the simulation in fake-mail.mjs.
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Client,
  InMemoryTransport as ClientMemory,
} from "@modelcontextprotocol/client";
import {
  createRequestStateCodec,
  InMemoryTransport,
} from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Audit } from "../../dist/audit.js";
import { loadConfig } from "../../dist/config.js";
import { configureRunner, setExecutor, setPreludeLimits } from "../../dist/osa.js";
import { jxaPolicy, Policy } from "../../dist/policy.js";
import { buildServer } from "../../dist/server.js";
import { setMaxChars } from "../../dist/tools/util.js";
import { FakeMail } from "./fake-mail.mjs";

void ClientMemory;

// TEST_SCAN_LIMIT=0 runs every test with Mail filtering every mailbox (the fallback path).
// TEST_BIG_MAILBOX=1 runs every test as if every mailbox were too big for whole To/Cc lists.
if (process.env.TEST_SCAN_LIMIT !== undefined || process.env.TEST_BIG_MAILBOX)
  setPreludeLimits({
    ...(process.env.TEST_SCAN_LIMIT !== undefined ? { scanMax: Number(process.env.TEST_SCAN_LIMIT) } : {}),
    ...(process.env.TEST_BIG_MAILBOX ? { recipientListsMax: 0 } : {}),
  });

/** Tests never reach the real Mail: outside a running test server, every script fails. */
const noMail = async (language) => {
  throw new Error(`no simulated Mail running (${language} script)`);
};
setExecutor(noMail);

/** A private temp folder (also usable as attachment/output folder in settings). */
export const tmp = (prefix = "amm-t-") => mkdtempSync(join(tmpdir(), prefix));

/**
 * Start a server for `world` with APPLE_MAIL_* `env`.
 * popups: client advertises elicitation; answer: "accept" | "decline" | "cancel" | fn(message).
 */
export async function start({
  world = {},
  env = {},
  popups = true,
  legacy = false,
  answer = "accept",
} = {}) {
  const dir = tmp();
  const cfg = loadConfig(
    { APPLE_MAIL_AUDIT_LOG: join(dir, "audit.log"), ...env },
    [],
  );
  const policy = new Policy(cfg);
  const audit = Audit.from(cfg);
  configureRunner({ timeoutMs: cfg.timeoutMs, policy: jxaPolicy(cfg) });
  setMaxChars(cfg.maxResponseChars);
  const mail = new FakeMail(world);
  setExecutor(mail.run);
  const codec = createRequestStateCodec({
    key: randomBytes(32),
    ttlSeconds: 900,
    bind: (ctx) => ctx.mcpReq.method,
  });
  buildServer(policy, audit, codec); // like index.ts: tool-dependent settings fail at startup
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const handle = serveStdio(() => buildServer(policy, audit, codec), {
    transport: serverSide,
  });
  const client = new Client(
    { name: "test", version: "1" },
    {
      capabilities: popups ? { elicitation: { form: {} } } : {},
      versionNegotiation: legacy
        ? { mode: "legacy" }
        : { mode: { pin: "2026-07-28" } },
    },
  );
  const h = {
    cfg,
    mail,
    world: mail.world,
    dir,
    auditPath: cfg.auditLog,
    popups: [],
    answer,
  };
  if (popups)
    client.setRequestHandler("elicitation/create", async (req) => {
      h.popups.push(req.params.message);
      const a =
        typeof h.answer === "function"
          ? h.answer(req.params.message)
          : h.answer;
      if (a === "accept")
        return { action: "accept", content: { confirm: true } };
      if (a === "accept-no")
        return { action: "accept", content: { confirm: false } };
      return { action: a };
    });
  await client.connect(clientSide);
  h.client = client;
  h.tools = async () => (await client.listTools()).tools;
  h.toolNames = async () => (await h.tools()).map((t) => t.name);
  h.call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content?.map((c) => c.text ?? "").join("\n") ?? "";
    let data = text;
    try {
      data = JSON.parse(text.replace(/^[^{[]*\n\n(?=[{[])/s, ""));
    } catch {}
    return { error: !!r.isError, text, data, raw: r };
  };
  h.ok = async (name, args) => {
    const r = await h.call(name, args);
    if (r.error) throw new Error(`${name} failed: ${r.text}`);
    return r.data;
  };
  h.fail = async (name, args) => {
    const r = await h.call(name, args);
    if (!r.error)
      throw new Error(
        `${name} should have failed but returned: ${r.text.slice(0, 300)}`,
      );
    return r.text;
  };
  h.close = async () => {
    await client.close().catch(() => {});
    await handle.close().catch(() => {});
    setExecutor(noMail);
  };
  return h;
}

/** Message reference as tools return it. */
export const ref = (m) => ({
  account: m.account,
  mailbox: m.mailbox,
  id: m.id,
});

// ------------------------------------------------------------------ standard test world
/**
 * A realistic world: iCloud-style account with two addresses (one catch-all domain),
 * a Gmail-style account (labels, All Mail), an Exchange-style account, local folders.
 */
export function standardWorld(extra = {}) {
  const day = 86_400_000;
  const ago = (d) => new Date(Date.now() - d * day).toISOString();
  return {
    accounts: [
      {
        name: "Personal",
        type: "iCloud",
        style: "imap",
        fullName: "Pat Example",
        emails: ["pat@example.com", "pat@example.net"],
        mailboxes: {
          INBOX: [
            {
              subject: "Lunch on Friday?",
              from: "Alex Friend <alex@friends.example>",
              to: ["pat@example.com"],
              body: "Can you make lunch on Friday? Let me know.",
              date: ago(1),
            },
            {
              subject: "Weekly newsletter",
              from: "News <news@shop.example>",
              to: ["pat@example.com"],
              body: "Deals of the week",
              date: ago(2),
              headers: [["List-Unsubscribe", "<mailto:u@shop.example>"]],
            },
            {
              subject: "Invoice 42",
              from: "Billing <billing@vendor.example>",
              to: ["pat@example.net"],
              body: "Your invoice",
              date: ago(3),
              attachments: [
                {
                  name: "invoice-42.pdf",
                  mimeType: "application/pdf",
                  data: "%PDF fake",
                },
              ],
            },
            {
              subject: "Hello catch-all",
              from: "Stranger <s@else.example>",
              to: ["hello@example.net"],
              body: "Hi there",
              date: ago(4),
              headers: [["Original-Recipient", "rfc822;hello@example.net"]],
            },
            {
              subject: "Bcc copy",
              from: "Boss <boss@work.example>",
              to: ["team@work.example"],
              body: "FYI",
              date: ago(5),
              headers: [["Original-Recipient", "rfc822;pat@example.com"]],
            },
            {
              subject: "Flagged task",
              from: "Alex Friend <alex@friends.example>",
              to: ["pat@example.com"],
              body: "Please review",
              date: ago(6),
              flagIndex: 4,
              read: true,
            },
          ],
          "Sent Messages": [
            {
              subject: "Proposal",
              from: "Pat Example <pat@example.com>",
              to: ["client@clients.example"],
              body: "Here is the proposal. Thoughts?",
              date: ago(5),
              read: true,
            },
          ],
          Archive: [],
          "Clients/Acme": [
            {
              subject: "Acme kickoff",
              from: "Acme PM <pm@acme.example>",
              to: ["pat@example.com"],
              body: "Kickoff notes",
              date: ago(10),
            },
          ],
          "Clients/Globex": [
            {
              subject: "Globex contract",
              from: "Globex <legal@globex.example>",
              to: ["pat@example.com"],
              body: "Contract attached",
              date: ago(12),
            },
          ],
        },
      },
      {
        name: "Gmail",
        style: "gmail",
        fullName: "Pat Example",
        emails: ["pat.example@gmail.example"],
        mailboxes: {
          INBOX: [
            {
              subject: "Gmail hello",
              from: "Friend <friend@other.example>",
              to: ["pat.example@gmail.example"],
              body: "Hey, how are you?",
              date: ago(1),
            },
            {
              subject: "Shared doc",
              from: "Docs <comments-noreply@docs.example>",
              to: ["pat.example@gmail.example"],
              body: "A doc was shared",
              date: ago(2),
            },
          ],
          "[Gmail]/Important": [],
          "[Gmail]/Starred": [],
        },
      },
      {
        name: "Work",
        style: "exchange",
        type: "unknown",
        fullName: "Pat Example",
        emails: ["pat@work.example"],
        mailboxes: {
          Inbox: [
            {
              subject: "Quarterly report",
              from: "Boss <boss@work.example>",
              to: ["pat@work.example"],
              cc: ["team@work.example"],
              body: "Could you send the quarterly report by Friday?",
              date: ago(1),
            },
            {
              subject: "Team update",
              from: "HR <hr@work.example>",
              to: ["all@work.example"],
              cc: ["pat@work.example"],
              body: "Update",
              date: ago(2),
            },
          ],
        },
      },
    ],
    local: {
      Projects: [
        {
          subject: "Local note",
          from: "Pat Example <pat@example.com>",
          to: ["pat@example.com"],
          body: "A local note",
          date: ago(7),
        },
      ],
      Trash: [],
    },
    signatures: [{ name: "Work sig", content: "-- \nPat Example" }],
    ...extra,
  };
}
