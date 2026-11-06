// Area C — access limits (APPLE_MAIL_ACCOUNTS / ADDRESSES / MAILBOXES) enforced across
// many tools: listing, search, reading by ref and by bare id, threads, mailbox tree,
// overview, export, insights and the Mail selection.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { standardWorld, start, tmp } from "../helpers/harness.mjs";

const DAY = 86_400_000;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();

/** standardWorld + messages that separate To / Cc / Bcc / catch-all / look-alike addresses. */
function limitsWorld() {
  const w = standardWorld();
  const p = w.accounts[0].mailboxes;
  p.INBOX.push(
    {
      subject: "Cc to me",
      from: "Xavier <x@corp.example>",
      to: ["other@corp.example"],
      cc: ["pat@example.com"],
      body: "cc body",
      date: ago(7),
    },
    {
      subject: "Look-alike",
      from: "y@corp.example",
      to: ["notpat@example.com"],
      body: "not for pat",
      date: ago(8),
    },
    {
      subject: "To sales",
      from: "buyer@corp.example",
      to: ["sales@example.net"],
      body: "sales inquiry",
      date: ago(9),
      headers: [["Original-Recipient", "rfc822;sales@example.net"]],
    },
  );
  p["Sent Messages"].push({
    subject: "From net",
    from: "Pat Example <pat@example.net>",
    to: ["client@clients.example"],
    body: "sent from the .net address",
    date: ago(3.5),
    read: true,
  });
  p["Clients/Acme/2026"] = [
    {
      subject: "Acme deep",
      from: "pm@acme.example",
      to: ["pat@example.com"],
      date: ago(11),
    },
  ];
  w.local.Projects.push({
    subject: "Local other",
    from: "x@corp.example",
    to: ["y@corp.example"],
    body: "unrelated local",
    date: ago(8),
  });
  return w;
}

async function L(env, fn, world = limitsWorld()) {
  const h = await start({ world, env });
  try {
    return await fn(h);
  } finally {
    await h.close();
  }
}
const subjects = (r) => r.messages.map((m) => m.subject);
/** A message's reference straight from the simulation (works for hidden messages too). */
function wref(h, subject) {
  const m = h.world.find(subject)[0];
  assert.ok(m, `world has "${subject}"`);
  return {
    account: m.mailbox.account?.name ?? null,
    mailbox: m.mailbox.path(),
    id: m.id,
  };
}
const accountsOf = (r) => [...new Set(r.messages.map((m) => m.account))];
const ACC = (v) => ({ APPLE_MAIL_ACCOUNTS: v });
const ADDR = (v) => ({ APPLE_MAIL_ADDRESSES: v });
const MBX = (v) => ({ APPLE_MAIL_MAILBOXES: v });

// ================================================================== APPLE_MAIL_ACCOUNTS

const accountEntryCases = [
  ["by name", "Work", ["Work"]],
  ["by name, other case", "wORK", ["Work"]],
  ["by primary email", "pat@work.example", ["Work"]],
  ["by alias email, upper case", "PAT@EXAMPLE.NET", ["Personal"]],
  ["by internal id", "acct-gmail", ["Gmail"]],
  ["two entries", "Gmail, Work", ["Gmail", "Work"]],
];
test("ACCOUNTS: entries match account name, email address or id (case-insensitive)", async (t) => {
  for (const [name, value, want] of accountEntryCases)
    await t.test(name, () =>
      L(ACC(value), async (h) => {
        const r = await h.ok("list_accounts");
        assert.deepEqual(
          r.accounts.map((a) => a.name),
          want,
        );
      }),
    );
});

test("ACCOUNTS=Work: list_accounts shows only Work, its SMTP server, and hides On My Mac", () =>
  L(ACC("Work"), async (h) => {
    const r = await h.ok("list_accounts");
    assert.deepEqual(
      r.accounts.map((a) => a.name),
      ["Work"],
    );
    assert.deepEqual(
      r.smtp_servers.map((s) => s.name),
      ["Work"],
    );
    assert.equal(r.on_my_mac_mailboxes, undefined);
  }));

test("ACCOUNTS=Work: list_mailboxes has only Work and no On My Mac section", () =>
  L(ACC("Work"), async (h) => {
    const r = await h.ok("list_mailboxes", {});
    assert.deepEqual(
      r.accounts.map((a) => a.account),
      ["Work"],
    );
    assert.equal(r.on_my_mac, undefined);
  }));

test("ACCOUNTS=Work, On My Mac: local folders become visible too", () =>
  L(ACC("Work, On My Mac"), async (h) => {
    const la = await h.ok("list_accounts");
    assert.deepEqual(
      la.accounts.map((a) => a.name),
      ["Work"],
    );
    assert.deepEqual(la.on_my_mac_mailboxes, ["Projects", "Trash"]);
    const mb = await h.ok("list_mailboxes", {});
    assert.deepEqual(
      mb.on_my_mac.map((m) => m.path),
      ["Projects", "Trash"],
    );
    const s = await h.ok("search_messages", { subject: "Local note" });
    assert.deepEqual(subjects(s), ["Local note"]);
  }));

test("ACCOUNTS=local: only On My Mac is visible, no account", () =>
  L(ACC("local"), async (h) => {
    const la = await h.ok("list_accounts");
    assert.deepEqual(la.accounts, []);
    assert.deepEqual(la.on_my_mac_mailboxes, ["Projects", "Trash"]);
    const l = await h.ok("list_messages", { mailbox: "Projects" });
    assert.deepEqual(subjects(l), ["Local note", "Local other"]);
    const s = await h.ok("search_messages", { query: "e" });
    assert.ok(s.messages.every((m) => m.account === null));
  }));

test("ACCOUNTS with no match: nothing is visible and get_access_policy warns", () =>
  L(ACC("Nope"), async (h) => {
    const la = await h.ok("list_accounts");
    assert.deepEqual(la.accounts, []);
    assert.equal(la.on_my_mac_mailboxes, undefined);
    const mb = await h.ok("list_mailboxes", {});
    assert.deepEqual(mb, { accounts: [] });
    const s = await h.ok("search_messages", { query: "e" });
    assert.equal(s.total, 0);
    assert.equal(s.searched_mailboxes, 0);
    assert.match(
      await h.fail("list_messages", {}),
      /No permitted mailbox matches "inbox"/,
    );
    const p = await h.ok("get_access_policy");
    assert.deepEqual(p.visible_accounts, []);
    assert.ok(
      p.warnings.some((w) => /None of APPLE_MAIL_ACCOUNTS matched/.test(w)),
    );
  }));

test("ACCOUNTS=Work: list_messages default lists only Work's inbox", () =>
  L(ACC("Work"), async (h) => {
    const r = await h.ok("list_messages", {});
    assert.deepEqual(subjects(r), ["Quarterly report", "Team update"]);
    assert.deepEqual(accountsOf(r), ["Work"]);
  }));

test("ACCOUNTS=Work: naming a hidden account lists only the visible ones", () =>
  L(ACC("Work"), async (h) => {
    const e = await h.fail("list_messages", { account: "Personal" });
    assert.match(e, /Account "Personal" is not available/);
    assert.match(e, /Accounts: Work\./);
    assert.doesNotMatch(e, /Gmail/);
  }));

test("ACCOUNTS=Work: search_messages never returns other accounts or local mail", () =>
  L(ACC("Work"), async (h) => {
    const r = await h.ok("search_messages", { query: "e" });
    assert.ok(r.total > 0);
    assert.deepEqual(accountsOf(r), ["Work"]);
    assert.equal(r.searched_mailboxes, 4);
  }));

test("ACCOUNTS=Work: get_message refuses a Personal message by full ref and by bare id", () =>
  L(ACC("Work"), async (h) => {
    const r = wref(h, "Lunch on Friday?");
    assert.match(
      await h.fail("get_message", { message: r }),
      /Account "Personal" is not available/,
    );
    assert.match(
      await h.fail("get_message", { message: { id: r.id } }),
      new RegExp(`Message id ${r.id} is not available`),
    );
  }));

test("ACCOUNTS=Work: a local message is unreachable by ref and by id", () =>
  L(ACC("Work"), async (h) => {
    const r = wref(h, "Local note");
    assert.equal(r.account, null);
    assert.match(await h.fail("get_message", { message: r }), /not available/);
    assert.match(
      await h.fail("get_message", { message: { id: r.id } }),
      /not available/,
    );
  }));

test("ACCOUNTS=Work: get_thread works inside Work and refuses a hidden message", () =>
  L(ACC("Work"), async (h) => {
    const t = await h.ok("get_thread", {
      message: wref(h, "Quarterly report"),
    });
    assert.deepEqual(
      t.messages.map((m) => m.subject),
      ["Quarterly report"],
    );
    assert.match(
      await h.fail("get_thread", { message: wref(h, "Proposal") }),
      /not available/,
    );
  }));

test("ACCOUNTS=Work: get_inbox_overview covers only Work", () =>
  L(ACC("Work"), async (h) => {
    const r = await h.ok("get_inbox_overview", {});
    assert.deepEqual(
      r.accounts.map((a) => a.account),
      ["Work"],
    );
    assert.equal(r.total_unread_in_inboxes, 2);
    assert.ok(r.recent.every((m) => m.account === "Work"));
  }));

test("ACCOUNTS=Work: check_mail fetches only Work (per-account command)", () =>
  L(ACC("Work"), async (h) => {
    const r = await h.ok("check_mail", {});
    assert.deepEqual(r.checked, ["Work"]);
    assert.deepEqual(r.inbox_unread, { Work: 2 });
    assert.deepEqual(
      h.world.calls.filter((c) => c.cmd === "checkForNewMail"),
      [{ cmd: "checkForNewMail", account: "Work" }],
    );
  }));

test("ACCOUNTS=Work: export_messages exports only Work mail and refuses hidden refs", () =>
  L(ACC("Work"), async (h) => {
    const dry = await h.ok("export_messages", {
      where: { query: "e" },
      format: "json",
      dry_run: true,
    });
    assert.ok(dry.would_affect > 0);
    assert.ok(dry.sample.every((s) => s.account === "Work"));
    const e = await h.fail("export_messages", {
      messages: [wref(h, "Lunch on Friday?")],
      format: "eml",
      folder: tmp(),
    });
    assert.match(e, /not available/);
  }));

test("ACCOUNTS=Work: get_top_senders and get_statistics only count Work's inbox", () =>
  L(ACC("Work"), async (h) => {
    const top = await h.ok("get_top_senders", {});
    assert.deepEqual(top.top.map((x) => x.address).sort(), [
      "boss@work.example",
      "hr@work.example",
    ]);
    const st = await h.ok("get_statistics", {});
    assert.equal(st.received, 2);
    assert.deepEqual(
      st.per_mailbox.map((b) => b.account),
      ["Work"],
    );
  }));

test("ACCOUNTS=Work: get_selected_messages reports out-of-limit selections only as a count", () =>
  L(ACC("Work"), async (h) => {
    h.world.selection = [
      h.world.find("Lunch on Friday?")[0],
      h.world.find("Quarterly report")[0],
      h.world.find("Local note")[0],
    ];
    h.world.viewerSelection = [h.world.mailbox("Personal", "INBOX")];
    const { text, data } = await h.call("get_selected_messages", {});
    assert.deepEqual(
      data.selected.map((s) => s.subject),
      ["Quarterly report"],
    );
    assert.match(data.hidden, /^2 selected message\(s\) are outside/);
    assert.deepEqual(data.selected_mailboxes, []);
    assert.doesNotMatch(text, /Lunch|Local note|Personal/);
  }));

test("ACCOUNTS=Personal + MAILBOXES=inbox: both limits apply together", () =>
  L({ ...ACC("Personal"), ...MBX("inbox") }, async (h) => {
    const mb = await h.ok("list_mailboxes", {});
    assert.deepEqual(
      mb.accounts.map((a) => [a.account, a.mailboxes.map((m) => m.path)]),
      [["Personal", ["INBOX"]]],
    );
    const s = await h.ok("search_messages", { query: "e" });
    assert.ok(
      s.messages.every(
        (m) => m.account === "Personal" && m.mailbox === "INBOX",
      ),
    );
  }));

// ================================================================== APPLE_MAIL_ADDRESSES

const PAT_INBOX = [
  "Lunch on Friday?",
  "Weekly newsletter",
  "Bcc copy",
  "Flagged task",
  "Cc to me",
];

test("ADDRESSES=pat@example.com: inbox shows mail To / Cc / Bcc (Original-Recipient) it, nothing else", () =>
  L(ADDR("pat@example.com"), async (h) => {
    const r = await h.ok("list_messages", {});
    assert.deepEqual(subjects(r), PAT_INBOX);
    assert.deepEqual(accountsOf(r), ["Personal"]);
    assert.equal(r.total, 5);
  }));

const hiddenForPat = [
  ["catch-all mail to another address", "Hello catch-all"],
  ["mail to the account's other alias", "Invoice 42"],
  ["a look-alike address containing it", "Look-alike"],
  ["mail delivered to sales@", "To sales"],
];
test("ADDRESSES=pat@example.com: other addresses' mail is hidden everywhere", async (t) => {
  await L(ADDR("pat@example.com"), async (h) => {
    for (const [name, subject] of hiddenForPat)
      await t.test(name, async () => {
        const s = await h.ok("search_messages", {
          subject,
          include_trash: true,
          include_junk: true,
        });
        assert.deepEqual(subjects(s), []);
        const r = wref(h, subject);
        assert.match(
          await h.fail("get_message", { message: r }),
          new RegExp(`Message id ${r.id} is not available`),
        );
        assert.match(
          await h.fail("get_message", { message: { id: r.id } }),
          /not available/,
        );
      });
  });
});

test("ADDRESSES=pat@example.com: mail FROM it (Sent) is visible; mail from the other alias is not", () =>
  L(ADDR("pat@example.com"), async (h) => {
    const r = await h.ok("list_messages", {
      account: "Personal",
      mailbox: "sent",
    });
    assert.deepEqual(subjects(r), ["Proposal"]);
  }));

test("ADDRESSES=pat@example.com: the Bcc copy is readable", () =>
  L(ADDR("pat@example.com"), async (h) => {
    const m = await h.ok("get_message", { message: wref(h, "Bcc copy") });
    assert.equal(m.body, "FYI");
  }));

test("ADDRESSES=pat@example.com: list_accounts shows only that address, its SMTP server, no local folders", () =>
  L(ADDR("pat@example.com"), async (h) => {
    const r = await h.ok("list_accounts");
    assert.deepEqual(
      r.accounts.map((a) => [a.name, a.email_addresses]),
      [["Personal", ["pat@example.com"]]],
    );
    assert.equal(r.accounts[0].inbox_unread, 4);
    assert.deepEqual(
      r.smtp_servers.map((s) => s.name),
      ["Personal"],
    );
    assert.equal(r.on_my_mac_mailboxes, undefined);
  }));

test("ADDRESSES=pat@example.com: list_mailboxes counts only visible mail", () =>
  L(ADDR("pat@example.com"), async (h) => {
    const r = await h.ok("list_mailboxes", {});
    const boxes = Object.fromEntries(
      r.accounts[0].mailboxes.map((m) => [m.path, [m.unread, m.total]]),
    );
    assert.deepEqual(boxes.INBOX, [4, 5]);
    assert.deepEqual(boxes["Sent Messages"], [0, 1]);
    assert.equal(r.accounts[0].unread_total, 4 + 3);
    assert.equal(r.on_my_mac, undefined);
  }));

test("ADDRESSES=pat@example.com: get_inbox_overview counts and recent list exclude hidden mail", () =>
  L(ADDR("pat@example.com"), async (h) => {
    const r = await h.ok("get_inbox_overview", { recent: 20 });
    assert.equal(r.accounts.length, 1);
    const a = r.accounts[0];
    assert.deepEqual(
      [a.inbox_total, a.inbox_unread, a.inbox_flagged],
      [5, 4, 1],
    );
    assert.deepEqual(
      r.recent.map((m) => m.subject),
      PAT_INBOX,
    );
    assert.deepEqual(
      a.mailboxes_with_unread.find((m) => m.mailbox === "INBOX"),
      { mailbox: "INBOX", unread: 4 },
    );
  }));

test("ADDRESSES=pat@example.com: check_mail reports only visible unread", () =>
  L(ADDR("pat@example.com"), async (h) => {
    const r = await h.ok("check_mail", {});
    assert.deepEqual(r.checked, ["Personal"]);
    assert.deepEqual(r.inbox_unread, { Personal: 4 });
  }));

test("ADDRESSES=*@example.net: domain pattern includes catch-all and alias mail", () =>
  L(ADDR("*@example.net"), async (h) => {
    const r = await h.ok("search_messages", { since: "2000-01-01" });
    assert.deepEqual(subjects(r), [
      "Invoice 42",
      "From net",
      "Hello catch-all",
      "To sales",
    ]);
  }));

test("ADDRESSES=example.net (bare domain) behaves like *@example.net", () =>
  L(ADDR("example.net"), async (h) => {
    const r = await h.ok("search_messages", { since: "2000-01-01" });
    assert.deepEqual(subjects(r), [
      "Invoice 42",
      "From net",
      "Hello catch-all",
      "To sales",
    ]);
  }));

const exclusionCases = [
  [
    "!sales@ hides sales mail",
    "*@example.net, !sales@example.net",
    ["Invoice 42", "From net", "Hello catch-all"],
  ],
  [
    "!hello@ hides the catch-all mail",
    "*@example.net, !hello@example.net",
    ["Invoice 42", "From net", "To sales"],
  ],
  [
    "exclusion listed first still wins",
    "!sales@example.net, *@example.net",
    ["Invoice 42", "From net", "Hello catch-all"],
  ],
];
test("ADDRESSES: '!exclude' wins over a matching include", async (t) => {
  for (const [name, value, want] of exclusionCases)
    await t.test(name, () =>
      L(ADDR(value), async (h) => {
        const r = await h.ok("search_messages", { since: "2000-01-01" });
        assert.deepEqual(subjects(r), want);
      }),
    );
});

test("ADDRESSES=pat@work.example: To and Cc mail of the Work account", () =>
  L(ADDR("pat@work.example"), async (h) => {
    const r = await h.ok("list_messages", {});
    assert.deepEqual(subjects(r), ["Quarterly report", "Team update"]);
    const la = await h.ok("list_accounts");
    assert.deepEqual(
      la.accounts.map((a) => a.name),
      ["Work"],
    );
  }));

test("ADDRESSES with two addresses spans two accounts but keeps Gmail hidden", () =>
  L(ADDR("pat@example.com, pat@work.example"), async (h) => {
    const r = await h.ok("list_messages", {});
    assert.deepEqual(accountsOf(r).sort(), ["Personal", "Work"]);
    assert.equal(r.total, 5 + 2);
    const g = await h.fail("list_messages", { account: "Gmail" });
    assert.match(g, /Account "Gmail" is not available/);
  }));

test("ADDRESSES hides On My Mac unless ACCOUNTS lists it", () =>
  L(ADDR("pat@example.com"), async (h) => {
    const s = await h.ok("search_messages", { subject: "Local note" });
    assert.equal(s.total, 0);
    assert.match(
      await h.fail("list_messages", { mailbox: "Projects" }),
      /not available/,
    );
    assert.match(
      await h.fail("get_message", {
        message: { id: wref(h, "Local note").id },
      }),
      /not available/,
    );
  }));

test("ADDRESSES + ACCOUNTS=Personal, On My Mac: local mail is visible but still address-filtered", () =>
  L(
    { ...ADDR("pat@example.com"), ...ACC("Personal, On My Mac") },
    async (h) => {
      const l = await h.ok("list_messages", { mailbox: "Projects" });
      assert.deepEqual(subjects(l), ["Local note"]);
      const mb = await h.ok("list_mailboxes", {});
      assert.deepEqual(
        mb.on_my_mac.find((m) => m.path === "Projects"),
        { path: "Projects", unread: 1, total: 1 },
      );
      assert.match(
        await h.fail("get_message", { message: wref(h, "Local other") }),
        /not available/,
      );
    },
  ));

test("ADDRESSES: get_thread leaves out conversation messages addressed elsewhere", () => {
  const w = limitsWorld();
  w.accounts[0].mailboxes.INBOX.push(
    {
      subject: "Plan",
      from: "ann@corp.example",
      to: ["pat@example.com"],
      date: ago(3),
    },
    {
      subject: "Re: Plan",
      from: "bob@corp.example",
      to: ["hello@example.net"],
      date: ago(2),
    },
  );
  w.accounts[0].mailboxes["Sent Messages"].push({
    subject: "Re: Plan",
    from: "pat@example.com",
    to: ["ann@corp.example"],
    date: ago(1),
    read: true,
  });
  return L(
    ADDR("pat@example.com"),
    async (h) => {
      const t = await h.ok("get_thread", { message: wref(h, "Plan") });
      assert.deepEqual(
        t.messages.map((m) => [m.subject, m.from]),
        [
          ["Plan", "ann@corp.example"],
          ["Re: Plan", "pat@example.com"],
        ],
      );
    },
    w,
  );
});

test("ADDRESSES: export_messages with a filter only touches visible mail", () =>
  L(ADDR("pat@example.com"), async (h) => {
    const dry = await h.ok("export_messages", {
      where: { account: "Personal", mailbox: "INBOX" },
      format: "txt",
      dry_run: true,
    });
    assert.equal(dry.would_affect, 5);
    assert.deepEqual(
      dry.sample.map((s) => s.subject),
      PAT_INBOX,
    );
  }));

test("ADDRESSES: get_selected_messages hides selected mail addressed elsewhere", () =>
  L(ADDR("pat@example.com"), async (h) => {
    h.world.selection = [
      h.world.find("Hello catch-all")[0],
      h.world.find("Lunch on Friday?")[0],
    ];
    const { text, data } = await h.call("get_selected_messages", {});
    assert.deepEqual(
      data.selected.map((s) => s.subject),
      ["Lunch on Friday?"],
    );
    assert.match(data.hidden, /^1 selected message/);
    assert.doesNotMatch(text, /catch-all|Stranger/);
  }));

test("ADDRESSES: insights only see visible mail", () =>
  L(ADDR("pat@example.com"), async (h) => {
    const top = await h.ok("get_top_senders", { days: 60 });
    const addrs = top.top.map((x) => x.address);
    assert.ok(addrs.includes("alex@friends.example"));
    assert.ok(!addrs.includes("s@else.example"), "catch-all sender hidden");
    assert.ok(!addrs.includes("billing@vendor.example"), "alias mail hidden");
    assert.equal(top.messages, 5);
    const st = await h.ok("get_statistics", { days: 60 });
    assert.equal(st.received, 5);
    assert.equal(st.sent, 1);
    const nr = await h.ok("get_needs_response", { days: 30 });
    assert.equal(nr.checked, 5);
    assert.ok(nr.needs_response.every((m) => m.account === "Personal"));
  }));

test("ADDRESSES: a sender display name that merely contains the address does not make mail visible", () => {
  const w = limitsWorld();
  w.accounts[0].mailboxes.INBOX.push({
    subject: "Spoofed name",
    from: '"pat@example.com" <evil@bad.example>',
    to: ["hello@example.net"],
    body: "addressed to the catch-all, from a stranger",
    date: ago(1),
    headers: [["Original-Recipient", "rfc822;hello@example.net"]],
  });
  return L(
    ADDR("pat@example.com"),
    async (h) => {
      const s = await h.ok("search_messages", { subject: "Spoofed" });
      assert.deepEqual(
        subjects(s),
        [],
        "only the display name mentions pat@example.com",
      );
      assert.match(
        await h.fail("get_message", { message: wref(h, "Spoofed name") }),
        /not available/,
      );
    },
    w,
  );
});

// ================================================================== APPLE_MAIL_MAILBOXES

const pathsPer = (r) =>
  Object.fromEntries(
    r.accounts.map((a) => [a.account, a.mailboxes.map((m) => m.path)]),
  );

test("MAILBOXES=Clients: the folder and every sub-folder, in any account", () =>
  L(MBX("Clients"), async (h) => {
    const r = await h.ok("list_mailboxes", {});
    assert.deepEqual(pathsPer(r), {
      Personal: [
        "Clients",
        "Clients/Acme",
        "Clients/Acme/2026",
        "Clients/Globex",
      ],
      Gmail: [],
      Work: [],
    });
    const s = await h.ok("search_messages", { since: "2000-01-01" });
    assert.deepEqual(subjects(s).sort(), [
      "Acme deep",
      "Acme kickoff",
      "Globex contract",
    ]);
  }));

test("MAILBOXES=Personal:Clients/Acme: other accounts and On My Mac are hidden", () =>
  L(MBX("Personal:Clients/Acme"), async (h) => {
    const la = await h.ok("list_accounts");
    assert.deepEqual(
      la.accounts.map((a) => a.name),
      ["Personal"],
    );
    assert.equal(la.accounts[0].inbox, undefined, "inbox is outside the limit");
    assert.equal(la.on_my_mac_mailboxes, undefined);
    const r = await h.ok("list_mailboxes", {});
    assert.deepEqual(pathsPer(r), {
      Personal: ["Clients/Acme", "Clients/Acme/2026"],
    });
    assert.equal(r.on_my_mac, undefined);
    assert.deepEqual(
      r.accounts[0].special,
      {},
      "no special mailbox is inside the limit",
    );
  }));

test("MAILBOXES=Clients/* glob spans levels but excludes the parent itself", () =>
  L(MBX("Personal:Clients/*"), async (h) => {
    const r = await h.ok("list_mailboxes", {});
    assert.deepEqual(pathsPer(r), {
      Personal: ["Clients/Acme", "Clients/Acme/2026", "Clients/Globex"],
    });
  }));

test("MAILBOXES=Personal:*/Acme* glob can match in the middle", () =>
  L(MBX("Personal:*/Acme*"), async (h) => {
    const r = await h.ok("list_mailboxes", {});
    assert.deepEqual(pathsPer(r), {
      Personal: ["Clients/Acme", "Clients/Acme/2026"],
    });
  }));

const aliasRuleCases = [
  ["inbox", { Personal: ["INBOX"], Gmail: ["INBOX"], Work: ["Inbox"] }],
  [
    "sent",
    {
      Personal: ["Sent Messages"],
      Gmail: ["[Gmail]/Sent Mail"],
      Work: ["Sent Items"],
    },
  ],
  [
    "archive",
    { Personal: ["Archive"], Gmail: ["[Gmail]/All Mail"], Work: ["Archive"] },
  ],
  [
    "trash",
    {
      Personal: ["Deleted Messages"],
      Gmail: ["[Gmail]/Bin"],
      Work: ["Deleted Items"],
    },
  ],
];
test("MAILBOXES aliases resolve to each account's real special mailbox", async (t) => {
  for (const [alias, want] of aliasRuleCases)
    await t.test(alias, () =>
      L(MBX(alias), async (h) => {
        const r = await h.ok("list_mailboxes", {});
        assert.deepEqual(pathsPer(r), want);
      }),
    );
});

test("MAILBOXES=Work:INBOX matches Work's inbox although it is called 'Inbox'", () =>
  L(MBX("Work:INBOX"), async (h) => {
    const r = await h.ok("list_messages", {});
    assert.deepEqual(subjects(r), ["Quarterly report", "Team update"]);
    assert.deepEqual(pathsPer(await h.ok("list_mailboxes", {})), {
      Work: ["Inbox"],
    });
  }));

test("MAILBOXES account part may be an email address", () =>
  L(MBX("pat@work.example:Inbox"), async (h) => {
    assert.deepEqual(pathsPer(await h.ok("list_mailboxes", {})), {
      Work: ["Inbox"],
    });
  }));

test("MAILBOXES=inbox: list_messages default and search only cover inboxes", () =>
  L(MBX("inbox"), async (h) => {
    const l = await h.ok("list_messages", {});
    // Personal INBOX 6 + 3 added, Gmail INBOX 2, Work Inbox 2.
    assert.equal(l.total, 9 + 2 + 2);
    const s = await h.ok("search_messages", { query: "e" });
    assert.equal(s.searched_mailboxes, 3);
    assert.ok(s.messages.every((m) => /^(INBOX|Inbox)$/.test(m.mailbox)));
  }));

test("MAILBOXES=On My Mac:Projects: only that local folder, no accounts", () =>
  L(MBX("On My Mac:Projects"), async (h) => {
    const la = await h.ok("list_accounts");
    assert.deepEqual(la.accounts, []);
    assert.deepEqual(la.on_my_mac_mailboxes, ["Projects"]);
    const r = await h.ok("list_messages", { mailbox: "Projects" });
    assert.deepEqual(subjects(r), ["Local note", "Local other"]);
    assert.match(
      await h.fail("list_messages", { mailbox: "Trash" }),
      /not available|No permitted mailbox/,
    );
  }));

test("MAILBOXES=Personal:INBOX: local folders are hidden", () =>
  L(MBX("Personal:INBOX"), async (h) => {
    assert.match(
      await h.fail("list_messages", { mailbox: "Projects" }),
      /not available/,
    );
    assert.equal((await h.ok("list_mailboxes", {})).on_my_mac, undefined);
  }));

test("MAILBOXES=Clients: a message in a non-permitted folder is unreachable by ref and by id", () =>
  L(MBX("Clients"), async (h) => {
    const r = wref(h, "Lunch on Friday?");
    assert.match(
      await h.fail("get_message", { message: r }),
      /Mailbox "INBOX" is not available/,
    );
    assert.match(
      await h.fail("get_message", { message: { id: r.id } }),
      /not available/,
    );
    const ok = await h.ok("get_message", {
      message: { id: wref(h, "Acme kickoff").id },
    });
    assert.equal(ok.mailbox, "Clients/Acme");
  }));

test("MAILBOXES without any inbox: list_messages default explains there is no permitted inbox", () =>
  L(MBX("Clients"), async (h) => {
    assert.match(
      await h.fail("list_messages", {}),
      /No permitted mailbox matches "inbox"/,
    );
  }));

test("MAILBOXES=Clients: get_inbox_overview has no inbox fields, unread folders only from the limit", () =>
  L(MBX("Personal:Clients"), async (h) => {
    const r = await h.ok("get_inbox_overview", {});
    assert.equal(r.accounts.length, 1);
    const a = r.accounts[0];
    assert.equal(a.inbox, undefined);
    assert.equal(a.inbox_total, undefined);
    assert.deepEqual(a.mailboxes_with_unread.map((m) => m.mailbox).sort(), [
      "Clients/Acme",
      "Clients/Acme/2026",
      "Clients/Globex",
    ]);
    assert.deepEqual(r.recent, []);
    assert.equal(r.total_unread_in_inboxes, 0);
  }));

test("MAILBOXES=Personal:INBOX: get_thread leaves out the reply in Sent", () => {
  const w = limitsWorld();
  w.accounts[0].mailboxes["Sent Messages"].push({
    subject: "Re: Lunch on Friday?",
    from: "pat@example.com",
    to: ["alex@friends.example"],
    date: ago(0.5),
    read: true,
  });
  return L(
    MBX("Personal:INBOX"),
    async (h) => {
      const t = await h.ok("get_thread", {
        message: wref(h, "Lunch on Friday?"),
      });
      assert.deepEqual(
        t.messages.map((m) => m.mailbox),
        ["INBOX"],
      );
    },
    w,
  );
});

test("MAILBOXES: export_messages where-filter and refs respect the limit", () =>
  L(MBX("Personal:Clients"), async (h) => {
    const dry = await h.ok("export_messages", {
      where: { since: "2000-01-01" },
      format: "md",
      dry_run: true,
    });
    assert.equal(dry.would_affect, 3);
    const e = await h.fail("export_messages", {
      messages: [wref(h, "Proposal")],
      format: "md",
      folder: tmp(),
    });
    assert.match(e, /not available/);
  }));

test("MAILBOXES: get_selected_messages hides selections from other folders", () =>
  L(MBX("Personal:Clients"), async (h) => {
    h.world.selection = [
      h.world.find("Acme kickoff")[0],
      h.world.find("Lunch on Friday?")[0],
    ];
    h.world.viewerSelection = [
      h.world.mailbox("Personal", "INBOX"),
      h.world.mailbox("Personal", "Clients/Acme"),
    ];
    const r = await h.ok("get_selected_messages", {});
    assert.deepEqual(
      r.selected.map((s) => s.subject),
      ["Acme kickoff"],
    );
    assert.match(r.hidden, /^1 selected/);
    assert.deepEqual(r.selected_mailboxes, [
      { account: "Personal", mailbox: "Clients/Acme" },
    ]);
  }));

test("MAILBOXES: insights only read permitted folders", () =>
  L(MBX("Personal:Clients"), async (h) => {
    // The default scope is the inboxes, none of which is permitted.
    const none = await h.ok("get_top_senders", { days: 60 });
    assert.equal(none.messages, 0);
    const all = await h.ok("get_top_senders", { days: 60, scope: "all" });
    assert.deepEqual(all.top.map((x) => x.address).sort(), [
      "legal@globex.example",
      "pm@acme.example",
    ]);
    const st = await h.ok("get_statistics", { days: 60, scope: "all" });
    assert.equal(st.received, 3);
    assert.equal(st.sent, 0, "Sent Messages is outside the limit");
  }));

test("MAILBOXES: a hidden folder can't be listed by path", () =>
  L(MBX("Personal:Clients"), async (h) => {
    const e = await h.fail("list_messages", {
      account: "Personal",
      mailbox: "Archive",
    });
    assert.match(e, /Mailbox "Archive" is not available in account "Personal"/);
    assert.match(
      e,
      /Mailboxes: Clients, Clients\/Acme, Clients\/Acme\/2026, Clients\/Globex/,
    );
    assert.doesNotMatch(e, /INBOX|Sent/);
  }));

// ================================================================== more edges

test("ADDRESSES: matching ignores case in recipients", () => {
  const w = limitsWorld();
  w.accounts[0].mailboxes.INBOX.push({ subject: "Shouty", from: "z@corp.example", to: ["PAT@EXAMPLE.COM"], date: ago(0.5) });
  return L(
    ADDR("Pat@Example.com"),
    async (h) => {
      const s = await h.ok("search_messages", { subject: "Shouty" });
      assert.deepEqual(subjects(s), ["Shouty"]);
    },
    w,
  );
});

const addressListCases = [
  ["exact address", "pat@example.net", ["pat@example.net"]],
  ["two domains minus one address", "*@example.com, *@example.net, !pat@example.net", ["pat@example.com"]],
];
test("ADDRESSES: list_accounts shows only the permitted addresses of an account", async (t) => {
  for (const [name, value, want] of addressListCases)
    await t.test(name, () =>
      L(ADDR(value), async (h) => {
        const r = await h.ok("list_accounts");
        assert.deepEqual(r.accounts.map((a) => [a.name, a.email_addresses]), [["Personal", want]]);
      }),
    );
});

test("ADDRESSES: a hidden message is unreachable through source, attachment and thread tools", () =>
  L(ADDR("pat@example.com"), async (h) => {
    const r = wref(h, "Invoice 42");
    const out = tmp();
    for (const [tool, args] of [
      ["get_message_source", { message: r }],
      ["get_message_source", { message: r, save_to_folder: out }],
      ["list_attachments", { message: r }],
      ["save_attachments", { message: r, folder: out }],
      ["get_thread", { message: { id: r.id } }],
    ])
      assert.match(await h.fail(tool, args), /not available/, tool);
    assert.deepEqual(readdirSync(out), [], "nothing written");
  }));

test("ADDRESSES: mark_read on a hidden message fails and leaves it unread", () =>
  L(ADDR("pat@example.com"), async (h) => {
    const r = wref(h, "Hello catch-all");
    assert.match(await h.fail("get_message", { message: r, mark_read: true }), /not available/);
    assert.equal(h.world.find("Hello catch-all")[0].read, false);
  }));

test("MAILBOXES glob with Gmail brackets: Gmail:[Gmail]/* matches the label folders only", () =>
  L(MBX("Gmail:[Gmail]/*"), async (h) => {
    const r = await h.ok("list_mailboxes", {});
    assert.deepEqual(pathsPer(r), {
      Gmail: ["[Gmail]/All Mail", "[Gmail]/Bin", "[Gmail]/Drafts", "[Gmail]/Important", "[Gmail]/Sent Mail", "[Gmail]/Spam", "[Gmail]/Starred"],
    });
  }));

test("MAILBOXES plain [Gmail] entry covers the container and everything below", () =>
  L(MBX("Gmail:[Gmail]"), async (h) => {
    const r = await h.ok("list_mailboxes", {});
    assert.deepEqual(pathsPer(r).Gmail, ["[Gmail]", "[Gmail]/All Mail", "[Gmail]/Bin", "[Gmail]/Drafts", "[Gmail]/Important", "[Gmail]/Sent Mail", "[Gmail]/Spam", "[Gmail]/Starred"]);
    const s = await h.ok("search_messages", { subject: "Gmail hello" });
    assert.deepEqual(s.messages.map((m) => m.mailbox), ["[Gmail]/All Mail"], "the INBOX copy is outside the limit");
  }));

test("MAILBOXES=Gmail:archive: listing the alias reaches All Mail but not INBOX", () =>
  L(MBX("Gmail:archive"), async (h) => {
    const l = await h.ok("list_messages", { account: "Gmail", mailbox: "archive" });
    assert.deepEqual(l.messages.map((m) => m.subject).sort(), ["Gmail hello", "Shared doc"]);
    assert.match(await h.fail("list_messages", { account: "Gmail", mailbox: "INBOX" }), /not available/);
  }));
