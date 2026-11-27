#!/usr/bin/env node
// Integration tests against the real Apple Mail (opt-in: npm run test:mail).
//
// By default this only READS mail and organizes copies inside one "On My Mac"
// test mailbox (APPLE_MAIL_TEST_MAILBOX, default "MCP Test"). It never writes
// to anyone, never creates compose windows, and declines every popup except
// deleting its own local copies.
//
// Optional (off unless set):
//   APPLE_MAIL_TEST_ADDRESS=me@x.com   check that an address limit only shows that address's mail
//   APPLE_MAIL_TEST_COMPOSE=1          also test drafts (no recipients) and declined sends to your own address
//   APPLE_MAIL_TEST_SETTINGS=1         also create + delete a disabled test rule and signature
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const T = process.env.APPLE_MAIL_TEST_MAILBOX ?? "MCP Test";
const TEST_ADDRESS = process.env.APPLE_MAIL_TEST_ADDRESS?.toLowerCase();
const COMPOSE = process.env.APPLE_MAIL_TEST_COMPOSE === "1";
const SETTINGS = process.env.APPLE_MAIL_TEST_SETTINGS === "1";
const SERVER = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const WORK = mkdtempSync(join(tmpdir(), "amm-it-"));
const AUDIT = join(WORK, "audit.log");
const BASE = {
  APPLE_MAIL_ATTACHMENT_DIRS: WORK,
  APPLE_MAIL_OUTPUT_DIRS: WORK,
  APPLE_MAIL_AUDIT_LOG: AUDIT,
};

let failures = 0;
const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(`PASS ${name}`);
  } catch (e) {
    failures++;
    results.push(`FAIL ${name}: ${e.message.split("\n")[0]}`);
  }
  console.log(results.at(-1));
}

async function session(env = {}, { legacy = false, popups = true } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR ?? "",
      ...BASE,
      ...env,
    },
    stderr: "pipe",
  });
  const client = new Client(
    { name: "integration", version: "1" },
    {
      capabilities: popups ? { elicitation: { form: {} } } : {},
      versionNegotiation: legacy
        ? { mode: "legacy" }
        : { mode: { pin: "2026-07-28" } },
    },
  );
  const s = { answer: "decline", popups: [] };
  if (popups)
    client.setRequestHandler("elicitation/create", async (req) => {
      s.popups.push(req.params.message);
      return s.answer === "accept"
        ? { action: "accept", content: { confirm: true } }
        : { action: "decline" };
    });
  await client.connect(transport);
  s.client = client;
  s.tools = async () => (await client.listTools()).tools.map((t) => t.name);
  s.call = async (name, args = {}) => {
    const r = await client.callTool(
      { name, arguments: args },
      { timeout: 600_000 },
    );
    const text = r.content?.map((c) => c.text ?? "").join("\n") ?? "";
    let data = text;
    try {
      data = JSON.parse(text.replace(/^[^{[]*\n\n(?=[{[])/s, ""));
    } catch {}
    return { error: !!r.isError, text, data };
  };
  s.ok = async (name, args) => {
    const r = await s.call(name, args);
    if (r.error) throw new Error(`${name}: ${r.text}`);
    return r.data;
  };
  s.close = () => client.close();
  return s;
}
const ref = (m) => ({ account: m.account, mailbox: m.mailbox, id: m.id });

// ------------------------------------------------------------------ default permissions
const def = await session();
let copy;
let myAddress;
await step("default: policy + tool surface", async () => {
  const p = await def.ok("get_access_policy");
  assert.equal(p.mode, "default");
  const tools = await def.tools();
  for (const t of [
    "list_messages",
    "move_messages",
    "compose_message",
    "export_messages",
    "get_statistics",
  ])
    assert.ok(tools.includes(t), t);
  for (const t of [
    "delete_messages",
    "create_rule",
    "update_settings",
    "run_mail_script",
    "empty_mailbox",
  ])
    assert.ok(!tools.includes(t), t);
  myAddress = (await def.ok("list_accounts")).accounts[0]?.email_addresses?.[0];
});
await step("default: test mailbox exists", async () => {
  const mbs = await def.ok("list_mailboxes", { counts: false });
  if (!mbs.on_my_mac?.some((m) => m.path === T))
    await def.ok("create_mailbox", { path: T });
});
await step(
  "default: read inbox, message by ref and by bare id, copy into test mailbox",
  async () => {
    const inbox = await def.ok("list_messages", { limit: 50 });
    assert.ok(inbox.messages.length > 0, "inbox has messages");
    const m = inbox.messages.at(-1);
    assert.equal(
      (await def.ok("get_message", { message: ref(m), max_chars: 200 })).id,
      m.id,
    );
    assert.equal(
      (await def.ok("get_message", { message: { id: m.id }, format: "none" }))
        .mailbox,
      m.mailbox,
    );
    await def.ok("list_attachments", { message: ref(m) });
    copy = (
      await def.ok("copy_messages", { messages: [ref(m)], to_mailbox: T })
    ).results[0].to;
    assert.ok(copy.id > 0 && copy.account === null && copy.mailbox === T);
  },
);
await step("default: flags + flag-color search on the copy", async () => {
  await def.ok("update_messages", { messages: [copy], flag_color: "purple" });
  assert.ok(
    (
      await def.ok("search_messages", { mailbox: T, flag_color: "purple" })
    ).messages.some((x) => x.id === copy.id),
  );
  await def.ok("update_messages", { messages: [copy], flagged: false });
});
await step("default: bulk where + dry run + expected_count", async () => {
  const dry = await def.ok("update_messages", {
    where: { mailbox: T },
    read: false,
    dry_run: true,
  });
  assert.ok(dry.dry_run && dry.would_affect >= 1);
  const bad = await def.call("update_messages", {
    where: { mailbox: T },
    read: false,
    expected_count: dry.would_affect + 5,
  });
  assert.ok(bad.error && /Expected/.test(bad.text));
  assert.equal(
    (
      await def.ok("update_messages", {
        where: { mailbox: T },
        read: true,
        expected_count: dry.would_affect,
      })
    ).updated,
    dry.would_affect,
  );
  const all = await def.call("update_messages", { where: {}, read: true });
  assert.ok(all.error && /refusing to select every message/.test(all.text));
});
await step(
  "default: sending is not offered (schema rejects it, nothing is created)",
  async () => {
    const r = await def.call("compose_message", {
      subject: "x",
      action: "send",
    });
    assert.ok(r.error);
  },
);
await step("default: export (eml, mbox, md, html with CSP)", async () => {
  for (const format of ["eml", "mbox", "md"]) {
    const e = await def.ok("export_messages", {
      messages: [copy],
      format,
      folder: WORK,
    });
    assert.ok(e.files.length === 1 && e.files.every(existsSync), format);
  }
  const html = readFileSync(
    (
      await def.ok("export_messages", {
        messages: [copy],
        format: "html",
        folder: WORK,
      })
    ).files[0],
    "utf8",
  );
  assert.match(html, /Content-Security-Policy/);
});
await step("default: output folder guard", async () => {
  const o = await def.call("save_attachments", {
    message: copy,
    folder: "/etc",
  });
  assert.ok(o.error && /Refusing/.test(o.text));
});
await step("default: insights", async () => {
  await def.ok("get_inbox_overview", { recent: 3 });
  await def.ok("get_top_senders", { days: 60, group_by: "domain" });
  assert.equal(
    typeof (await def.ok("get_statistics", { days: 60 })).received,
    "number",
  );
  await def.ok("get_needs_response", { days: 14 });
  await def.ok("get_awaiting_reply", { days: 30 });
});
await def.close();

// ------------------------------------------------------------------ delete permission + popups (local copy only)
const del = await session({ APPLE_MAIL_PERMISSIONS: "organize,delete" });
await step("delete: declined popup changes nothing", async () => {
  del.answer = "decline";
  assert.equal(
    (await del.ok("delete_messages", { messages: [copy] })).status,
    "cancelled_by_user",
  );
  assert.equal(del.popups.length, 1);
  await del.ok("get_message", { message: copy, format: "none" });
});
await step("delete: legacy-protocol client gets the same popup", async () => {
  const s = await session(
    { APPLE_MAIL_PERMISSIONS: "organize,delete" },
    { legacy: true },
  );
  assert.equal(s.client.getProtocolEra(), "legacy");
  assert.equal(
    (await s.ok("delete_messages", { messages: [copy] })).status,
    "cancelled_by_user",
  );
  assert.equal(s.popups.length, 1);
  await s.close();
});
await step("delete: client without popups is refused", async () => {
  const s = await session(
    { APPLE_MAIL_PERMISSIONS: "organize,delete" },
    { popups: false },
  );
  const d = await s.call("delete_messages", { messages: [copy] });
  assert.ok(d.error && /popup/.test(d.text));
  await s.close();
});
await step("delete: accepted popup moves the local copy to Trash", async () => {
  del.answer = "accept";
  assert.equal(
    (await del.ok("delete_messages", { messages: [copy] })).moved_to_trash,
    1,
  );
});
await del.close();

// ------------------------------------------------------------------ scoping
await step("scope: only On My Mac", async () => {
  const s = await session({ APPLE_MAIL_ACCOUNTS: "On My Mac" });
  assert.equal((await s.ok("list_accounts")).accounts.length, 0);
  const tools = await s.tools();
  assert.ok(
    !tools.includes("list_rules") &&
      !tools.includes("list_signatures") &&
      tools.includes("get_settings"),
  );
  assert.ok(
    (await s.ok("search_messages", { query: "a", limit: 50 })).messages.every(
      (m) => m.account === null,
    ),
  );
  await s.close();
});
await step("scope: one local mailbox tree", async () => {
  const s = await session({ APPLE_MAIL_MAILBOXES: `On My Mac:${T}` });
  const mbs = await s.ok("list_mailboxes");
  assert.equal(mbs.accounts.length, 0);
  assert.ok(
    mbs.on_my_mac.every((m) => m.path === T || m.path.startsWith(`${T}/`)),
  );
  const mk = await s.call("create_mailbox", { path: "MCP IT outside" });
  assert.ok(mk.error && /outside/.test(mk.text));
  await s.close();
});
await step("read-only: no changing tools", async () => {
  const s = await session({ APPLE_MAIL_READ_ONLY: "true" });
  const tools = await s.tools();
  assert.ok(
    !tools.some((t) =>
      /^(update|move|copy|archive|set|delete|compose|reply|forward|create|rename)_/.test(
        t,
      ),
    ),
    tools.join(","),
  );
  await assert.rejects(
    s.call("update_messages", { messages: [{ id: 1 }], read: true }),
    /not found/,
  );
  await s.close();
});

// ------------------------------------------------------------------ address limit (optional)
if (TEST_ADDRESS) {
  await step(
    `addresses: only mail to/from ${TEST_ADDRESS} is visible`,
    async () => {
      const open = await session({ APPLE_MAIL_READ_ONLY: "true" });
      const s = await session({
        APPLE_MAIL_READ_ONLY: "true",
        APPLE_MAIL_ADDRESSES: TEST_ADDRESS,
      });
      const acc = (await s.ok("list_accounts")).accounts;
      assert.ok(
        acc.length === 1 &&
          acc[0].email_addresses.every((e) => e.toLowerCase() === TEST_ADDRESS),
        "only the allowed address is listed",
      );
      const all = await open.ok("list_messages", {
        mailbox: "trash",
        limit: 200,
      });
      const seen = await s.ok("list_messages", {
        mailbox: "trash",
        limit: 200,
      });
      assert.ok(seen.messages.length <= all.messages.length);
      for (const m of seen.messages.slice(0, 25)) {
        const full = await s.ok("get_message", {
          message: ref(m),
          format: "none",
          include_headers: true,
        });
        const involved = [
          full.from,
          ...(full.to ?? []),
          ...(full.cc ?? []),
          full.headers,
        ]
          .join(" ")
          .toLowerCase();
        assert.ok(
          involved.includes(TEST_ADDRESS),
          `message ${m.id} does not involve the address`,
        );
      }
      const hidden = all.messages.find(
        (m) => !seen.messages.some((x) => x.id === m.id),
      );
      if (hidden) {
        const r = await s.call("get_message", {
          message: ref(hidden),
          format: "none",
        });
        assert.ok(
          r.error && /not available/.test(r.text),
          "message of another address is not readable",
        );
      }
      await open.close();
      await s.close();
    },
  );
}

// ------------------------------------------------------------------ compose (optional)
if (COMPOSE) {
  await step(
    "compose: Markdown draft without recipients → formatted HTML",
    async () => {
      const s = await session();
      const r = await s.ok("compose_message", {
        subject: `MCP IT markdown ${Date.now()}`,
        body: "# Heading\nHello **bold** and *italic*.\n- one",
        action: "draft",
      });
      assert.equal(r.status, "saved_to_drafts");
      let d = r.draft;
      for (let i = 0; !d && i < 10; i++) {
        d = (
          await s.ok("search_messages", {
            mailbox: "drafts",
            subject: "MCP IT markdown",
          })
        ).messages?.[0];
        if (!d) await new Promise((res) => setTimeout(res, 2000));
      }
      assert.ok(d, "draft found");
      const html = await s.ok("get_message", {
        message: ref(d),
        format: "html",
        max_chars: 50_000,
      });
      assert.match(html.html ?? "", /font-weight:\s*bold|<b>|<strong>/i);
      await s.ok("move_messages", { messages: [ref(d)], to_mailbox: T });
      await s.close();
    },
  );
  await step(
    "compose: declined send to your own address is not sent",
    async () => {
      assert.ok(myAddress, "your address");
      const s = await session({ APPLE_MAIL_PERMISSIONS: "draft,send" });
      const r = await s.ok("compose_message", {
        to: [myAddress],
        subject: "MCP IT not sent",
        body: "x",
        action: "send",
      });
      assert.equal(r.status, "not_sent");
      assert.equal(s.popups.length, 1);
      const blocked = await session({
        APPLE_MAIL_PERMISSIONS: "draft,send",
        APPLE_MAIL_ALLOWED_RECIPIENTS: "*@nowhere.example",
      });
      const b = await blocked.call("compose_message", {
        to: [myAddress],
        subject: "x",
        body: "x",
        action: "send",
      });
      assert.ok(
        b.error &&
          /outside the recipients/.test(b.text) &&
          blocked.popups.length === 0,
      );
      await blocked.close();
      await s.close();
    },
  );
}

// ------------------------------------------------------------------ settings (optional)
if (SETTINGS) {
  await step(
    "settings: disabled test rule + signature, created and deleted",
    async () => {
      const s = await session({ APPLE_MAIL_PERMISSIONS: "settings,delete" });
      s.answer = "accept";
      await s.ok("create_rule", {
        name: "MCP IT rule",
        enabled: false,
        conditions: [
          { field: "subject", qualifier: "begins_with", value: "zz-it" },
        ],
      });
      await s.ok("update_rule", {
        name: "MCP IT rule",
        conditions: [
          { field: "subject", qualifier: "ends_with", value: "zz-it" },
        ],
      });
      const r = (await s.ok("list_rules")).rules.find(
        (x) => x.name === "MCP IT rule",
      );
      assert.ok(r && r.conditions[0].qualifier === "ends_with");
      assert.equal(
        (await s.ok("delete_rule", { name: "MCP IT rule" })).deleted,
        true,
      );
      await s.ok("save_signature", { name: "MCP IT sig", content: "Cheers" });
      assert.equal(
        (await s.ok("delete_signature", { name: "MCP IT sig" })).deleted,
        true,
      );
      await s.close();
    },
  );
}

await step("audit log records changes, not content", async () => {
  const lines = readFileSync(AUDIT, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.ok(lines.some((l) => l.tool === "copy_messages" && l.ok));
  assert.ok(
    lines.some(
      (l) => l.tool === "delete_messages" && l.status === "cancelled_by_user",
    ),
  );
});

console.log(
  `\n${results.length - failures}/${results.length} passed. Work folder: ${WORK}`,
);
process.exit(failures ? 1 : 0);
