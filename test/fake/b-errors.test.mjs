// Errors and limits: response truncation (APPLE_MAIL_MAX_RESPONSE_CHARS), the hints added
// to Mail's error codes, and that failures come back as isError tool results.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { osascript, setExecutor } from "../../dist/osa.js";
import { setMaxChars } from "../../dist/tools/util.js";
import { ref, standardWorld, start } from "../helpers/harness.mjs";

async function serve(opts, fn) {
  const { worldExtra, ...rest } = opts;
  const h = await start({ world: standardWorld(worldExtra ?? {}), ...rest });
  try {
    return await fn(h);
  } finally {
    await h.close();
  }
}

// ------------------------------------------------------------------ response size
const LONG_BODY = Array.from(
  { length: 400 },
  (_, i) => `Line ${i} of a long message.`,
).join("\n");
const longWorld = {
  local: {
    Projects: [
      {
        subject: "Long one",
        from: "Pat Example <pat@example.com>",
        to: ["pat@example.com"],
        body: LONG_BODY,
        date: new Date().toISOString(),
      },
    ],
    Trash: [],
  },
};
const MARKER =
  /\n…\[truncated (\d+) chars — narrow the request with limit\/offset\/max_chars\]$/;

test("long answers are cut at APPLE_MAIL_MAX_RESPONSE_CHARS with a paging hint", () =>
  serve(
    { worldExtra: longWorld, env: { APPLE_MAIL_MAX_RESPONSE_CHARS: "2000" } },
    async (h) => {
      const list = await h.ok("list_messages", { mailbox: "Projects" });
      const read = async () => {
        const r = await h.call("get_message", {
          message: ref(list.messages[0]),
        });
        assert.equal(r.error, false);
        return r.text;
      };
      const cut = await read();
      // The same message under the default limit (applied the way the harness applies the setting).
      setMaxChars(60_000);
      const full = await read();
      assert.ok(full.length > 10_000, "the untruncated answer is long");
      assert.doesNotMatch(full, MARKER);
      const m = cut.match(MARKER);
      assert.ok(m, cut.slice(-200));
      assert.equal(
        cut.slice(0, 2000),
        full.slice(0, 2000),
        "the kept part is the start of the answer",
      );
      assert.equal(cut.length, 2000 + m[0].length);
      assert.equal(
        Number(m[1]),
        full.length - 2000,
        "the marker says how much was cut",
      );
    },
  ));

test("answers under the limit are returned whole", () =>
  serve({ env: { APPLE_MAIL_MAX_RESPONSE_CHARS: "2000" } }, async (h) => {
    const r = await h.call("list_messages", { account: "Work", limit: 1 });
    assert.ok(r.text.length < 2000);
    assert.doesNotMatch(r.text, /truncated/);
    assert.equal(r.data.messages.length, 1, "still valid JSON");
  }));

test("max_chars paging keeps answers under the limit", () =>
  serve(
    { worldExtra: longWorld, env: { APPLE_MAIL_MAX_RESPONSE_CHARS: "2000" } },
    async (h) => {
      const list = await h.ok("list_messages", { mailbox: "Projects" });
      const r = await h.call("get_message", {
        message: ref(list.messages[0]),
        max_chars: 500,
      });
      assert.doesNotMatch(r.text, MARKER);
      assert.equal(r.data.body.length, 500);
      assert.equal(r.data.body_truncated.next_offset, 500);
    },
  ));

// ------------------------------------------------------------------ Mail error hints
const AUTOMATION =
  "macOS blocked access to Mail. Open System Settings → Privacy & Security → Automation and allow the app that runs this MCP server (your AI app or terminal) to control Mail.";
const HINT_CASES = [
  [
    "-1743 (Automation denied for Mail)",
    {
      message: "Not authorized to send Apple events to Mail.",
      errorNumber: -1743,
    },
    `Not authorized to send Apple events to Mail.\n${AUTOMATION}`,
  ],
  [
    "-1712 (timeout)",
    { message: "Mail got an error: AppleEvent timed out.", errorNumber: -1712 },
    "Mail got an error: AppleEvent timed out.\nApple Mail timed out answering. It may be busy syncing; try again.",
  ],
  [
    "-600 (not running)",
    { message: "Application isn't running.", errorNumber: -600 },
    "Application isn't running.\nApple Mail is not running and could not be launched.",
  ],
  [
    "-609 (connection invalid)",
    { message: "Connection is invalid.", errorNumber: -609 },
    "Connection is invalid.\nApple Mail quit or crashed during the call; try again.",
  ],
  [
    "-10000 (handler failed)",
    {
      message: "Mail got an error: AppleEvent handler failed.",
      errorNumber: -10000,
    },
    "Mail got an error: AppleEvent handler failed.\nApple Mail refused this operation (AppleEvent handler failed). Some actions are not supported by Mail's scripting interface on this version of macOS.",
  ],
  [
    "code only in the text",
    {
      message: "Mail got an error: AppleEvent timed out. (-1712)",
      errorNumber: null,
    },
    "Mail got an error: AppleEvent timed out. (-1712)\nApple Mail timed out answering. It may be busy syncing; try again.",
  ],
  [
    "unknown code passes through unchanged",
    { message: 'Can\'t get mailbox "X".', errorNumber: -1728 },
    'Can\'t get mailbox "X".',
  ],
  [
    "unknown error without a code passes through",
    { message: "Something unexpected happened", errorNumber: null },
    "Something unexpected happened",
  ],
  [
    '"Error: " prefix is dropped',
    { message: "Error: Mail is busy", errorNumber: 42 },
    "Mail is busy",
  ],
  [
    "empty message gets a description with the code",
    { message: "", errorNumber: -1708 },
    "Apple Mail reported an error without a description (code -1708).",
  ],
  [
    "a hint already in the text is not repeated",
    { message: `Blocked.\n${AUTOMATION}`, errorNumber: -1743 },
    `Blocked.\n${AUTOMATION}`,
  ],
];

test("Mail errors come back as isError results with the matching hint", (t) =>
  serve({ env: {} }, async (h) => {
    for (const [label, fail, expected] of HINT_CASES)
      await t.test(label, async () => {
        h.mail.failNext = fail;
        const r = await h.call("list_accounts", {});
        assert.equal(r.raw.isError, true);
        assert.equal(r.text, expected);
        // The failure is consumed; the next call works normally.
        const ok = await h.call("list_accounts", {});
        assert.equal(ok.error, false);
        assert.equal(ok.data.accounts.length, 3);
      });
  }));

test("hints also reach changing tools and AppleScript-based steps", () =>
  serve({ env: { APPLE_MAIL_PERMISSIONS: "all" } }, async (h) => {
    h.mail.failNext = {
      message: "Not authorized to send Apple events to Mail.",
      errorNumber: -1743,
    };
    const t1 = await h.fail("create_mailbox", {
      account: "Personal",
      path: "X",
    });
    assert.ok(t1.endsWith(AUTOMATION));
    assert.equal(h.world.mailbox("Personal", "X"), null, "nothing was created");
    // Fail the compose AppleScript itself (the sender check runs first as JXA).
    let n = 0;
    const run = h.mail.run;
    h.mail.run = async (lang, script, args) => {
      if (lang === "AppleScript" && n++ === 0)
        h.mail.failNext = {
          message: "Mail got an error: AppleEvent timed out.",
          errorNumber: -1712,
        };
      return run(lang, script, args);
    };
    setExecutor(h.mail.run);
    const t2 = await h.fail("compose_message", {
      to: ["a@example.org"],
      subject: "x",
      body: "y",
    });
    assert.match(t2, /AppleEvent timed out\.\nApple Mail timed out answering/);
    assert.deepEqual(h.world.sent, []);
  }));

test("failures inside a tool are tool results, never protocol errors", () =>
  serve({ env: { APPLE_MAIL_PERMISSIONS: "all" } }, async (h) => {
    const cases = [
      ["search_messages", {}, /Give at least one search criterion/],
      [
        "get_message",
        { message: { account: "Personal", mailbox: "INBOX", id: 424242 } },
        /Message id 424242 is not in Personal › INBOX/,
      ],
      ["list_messages", { account: "No Such Account" }, /No Such Account/],
      [
        "update_messages",
        { messages: [{ account: "Personal", mailbox: "INBOX", id: 1 }] },
        /Nothing to change/,
      ],
      [
        "move_messages",
        { to_mailbox: "Archive" },
        /Pass either messages or where/,
      ],
      [
        "compose_message",
        { to: ["not an address"] },
        /Not a valid email address: "not an address"/,
      ],
      [
        "compose_message",
        { to: ["a@example.org"], subject: "two\nlines" },
        /subject must be a single line/,
      ],
      [
        "list_messages",
        { since: "not a date", account: "Work" },
        /since is not a valid date: not a date/,
      ],
    ];
    for (const [tool, args, msg] of cases) {
      const r = await h.client.callTool({ name: tool, arguments: args });
      assert.equal(r.isError, true, tool);
      assert.equal(r.content[0].type, "text");
      assert.match(r.content[0].text, msg, tool);
    }
  }));

test("bulk limits: too many messages are refused before anything changes", () =>
  serve({ env: { APPLE_MAIL_MAX_BULK: "2" } }, async (h) => {
    const t = await h.fail("update_messages", {
      where: { account: "Personal", mailbox: "INBOX" },
      read: true,
    });
    assert.match(t, /6 messages match, more than the 2 this call may touch/);
    assert.match(t, /APPLE_MAIL_MAX_BULK/);
    const unread = h.world
      .messages("Personal")
      .filter((m) => m.mailbox.name === "INBOX" && !m.read);
    assert.equal(unread.length, 5, "no message was marked read");
    const t2 = await h.fail("update_messages", {
      where: { account: "Personal", mailbox: "INBOX" },
      read: true,
      expected_count: 5,
    });
    assert.match(
      t2,
      /Expected 5 messages but 6 match now; nothing was changed/,
    );
  }));

// ------------------------------------------------------------------ stuck Mail fails fast
const PING = 'Application("Mail").running() ? Application("Mail").accounts.length : -1';
const STUCK =
  "Apple Mail isn't responding: it may be showing a dialog or alert, or be busy. Switch to Mail and check for an alert; if it stays stuck, quit Mail (⌘Q) and open it again.";

/**
 * Put a switch in front of the simulation (installed once: setExecutor() resets the
 * runner's stuck state). mode "ok" = normal Mail, "hang" = every script hangs (a call
 * times out), "deaf" = Mail answers nothing (scripts hang, the ping fails).
 * ctl.ping, when set, decides what the ping returns. Always restore the harness's own
 * executor (h.mail.run) afterwards — never null.
 */
function stuckSwitch(h) {
  const ctl = { mode: "ok", pings: [], scripts: 0, ping: null };
  setExecutor(async (language, script, args, ms) => {
    const isPing = language === "JavaScript" && script === PING;
    if (isPing) ctl.pings.push(ms);
    else ctl.scripts++;
    if (ctl.mode === "hang") return new Promise(() => {});
    if (isPing && ctl.ping) return ctl.ping();
    if (ctl.mode === "deaf") {
      if (isPing) throw new Error("Connection is invalid.");
      return new Promise(() => {});
    }
    return h.mail.run(language, script, args, ms);
  });
  return ctl;
}
const restore = (h) => setExecutor(h.mail.run);

/** Trigger a timeout quickly (a direct 50 ms call), leaving Mail "deaf". */
async function makeStuck(ctl) {
  ctl.mode = "hang";
  await assert.rejects(osascript("JavaScript", "x", [], 50), /Apple Mail did not finish within 0s/);
  ctl.mode = "deaf";
}

test("stuck Mail end to end: one timeout, then fast failures until Mail answers again", () =>
  serve({ env: { APPLE_MAIL_TIMEOUT_MS: "5000" } }, async (h) => {
    const ctl = stuckSwitch(h);
    try {
      ctl.mode = "hang";
      let t0 = Date.now();
      const timedOut = await h.call("list_accounts", {});
      assert.equal(timedOut.raw.isError, true);
      assert.equal(timedOut.text, "Apple Mail did not finish within 5s (raise APPLE_MAIL_TIMEOUT_MS to allow longer).");
      assert.ok(Date.now() - t0 >= 4900, "waited the configured timeout");
      assert.deepEqual(ctl.pings, [], "no ping before the first timeout");

      // Mail still doesn't answer: the next calls fail at once instead of waiting 5 s again.
      ctl.mode = "deaf";
      const scripts = ctl.scripts;
      for (const [tool, args] of [
        ["list_messages", { account: "Work" }],
        ["get_inbox_overview", {}],
      ]) {
        t0 = Date.now();
        const r = await h.call(tool, args);
        assert.equal(r.raw.isError, true, tool);
        assert.equal(r.text, STUCK, tool);
        assert.ok(Date.now() - t0 < 1000, `${tool} failed fast`);
      }
      assert.equal(ctl.scripts, scripts, "the tools' own scripts never ran");
      assert.deepEqual(ctl.pings, [8000, 8000], "each call pinged first, with an 8 s budget");

      // Mail answers again: the ping succeeds once, then calls run normally without pinging.
      ctl.mode = "ok";
      const ok = await h.ok("list_messages", { account: "Work" });
      assert.deepEqual(ok.messages.map((m) => m.subject), ["Quarterly report", "Team update"]);
      assert.equal(ctl.pings.length, 3);
      assert.equal(ctl.scripts, scripts + 1);
      await h.ok("list_accounts", {});
      assert.equal(ctl.pings.length, 3, "no more pings once Mail answered");
    } finally {
      ctl.mode = "ok";
      restore(h);
    }
  }));

test("stuck Mail: a send fails before any popup, nothing is sent, and the failure is audited", () =>
  serve({ env: { APPLE_MAIL_PERMISSIONS: "send" } }, async (h) => {
    const ctl = stuckSwitch(h);
    try {
      await makeStuck(ctl);
      const t = await h.fail("compose_message", { to: ["a@example.org"], subject: "Stuck", body: "x", action: "send" });
      assert.equal(t, STUCK);
      assert.deepEqual(h.popups, []);
      assert.deepEqual(h.world.sent, []);
      const rec = JSON.parse(readFileSync(h.auditPath, "utf8").trim());
      assert.deepEqual([rec.tool, rec.ok, rec.error], ["compose_message", false, STUCK]);
      ctl.mode = "ok";
      assert.equal((await h.ok("compose_message", { to: ["a@example.org"], subject: "Later", body: "x", action: "send" })).status, "sent");
      assert.equal(h.popups.length, 1);
      assert.deepEqual(h.world.sent.map((m) => m.subject), ["Later"]);
    } finally {
      ctl.mode = "ok";
      restore(h);
    }
  }));

test("stuck Mail: once Mail has quit (the ping answers -1), calls are no longer reported as stuck", () =>
  serve({ env: {} }, async (h) => {
    // Typical sequence: a call times out because Mail hangs; the user force-quits Mail
    // (as the stuck message suggests) or Mail crashes. The ping then reports -1
    // ("Mail is not running"): nothing is stuck any more, so the server goes on (and
    // starts Mail again) instead of failing every call until Mail is opened by hand.
    const ctl = stuckSwitch(h);
    try {
      await makeStuck(ctl);
      ctl.mode = "ok";
      ctl.ping = async () => "-1"; // Application("Mail").running() is false
      const r = await h.call("list_accounts", {});
      assert.equal(ctl.pings.length, 1, "the stuck check ran");
      assert.notEqual(r.text, STUCK, "a Mail that isn't running is not 'not responding'");
      assert.equal(r.error, false, r.text);
      await h.ok("list_accounts", {});
      assert.equal(ctl.pings.length, 1, "the check was cleared");
    } finally {
      restore(h);
    }
  }));

test("the stuck check classifies the ping's answer", async (t) => {
  const cases = [
    ["an account count (Mail answers) → proceed", async () => "3", true],
    ["0 accounts still answers → proceed", async () => "0", true],
    ["empty output → not responding", async () => "", false],
    ["whitespace only → not responding", async () => "  \n", false],
    ["non-numeric output → not responding", async () => "missing value", false],
    [
      "an error → not responding",
      async () => {
        throw new Error("Connection is invalid. (-609)");
      },
      false,
    ],
  ];
  for (const [label, ping, proceeds] of cases)
    await t.test(label, () =>
      serve({ env: {} }, async (h) => {
        const ctl = stuckSwitch(h);
        try {
          await makeStuck(ctl);
          ctl.mode = "ok";
          ctl.ping = ping;
          const r = await h.call("list_accounts", {});
          assert.equal(ctl.pings.length, 1);
          if (proceeds) {
            assert.equal(r.error, false, r.text);
            assert.equal(r.data.accounts.length, 3);
            await h.ok("list_accounts", {});
            assert.equal(ctl.pings.length, 1, "cleared: no further pings");
          } else {
            assert.equal(r.text, STUCK);
            assert.equal(await h.fail("list_accounts", {}), STUCK);
            assert.equal(ctl.pings.length, 2, "still checking on the next call");
            ctl.ping = null; // Mail answers again (the simulation's ping)
            await h.ok("list_accounts", {});
            assert.equal(ctl.pings.length, 3);
          }
        } finally {
          restore(h);
        }
      }),
    );
});

test("a timeout reported by Mail itself (-1712) arms the stuck check", async (t) => {
  for (const [label, fail] of [
    ["error number", { message: "Mail got an error: AppleEvent timed out.", errorNumber: -1712 }],
    ["code only in the text", { message: "Mail got an error: AppleEvent timed out. (-1712)", errorNumber: null }],
  ])
    await t.test(label, () =>
      serve({ env: {} }, async (h) => {
        const ctl = stuckSwitch(h);
        try {
          h.mail.failNext = fail;
          assert.match(await h.fail("list_accounts", {}), /Apple Mail timed out answering/);
          ctl.mode = "deaf";
          assert.equal(await h.fail("get_inbox_overview", {}), STUCK, "fails fast while Mail doesn't answer");
          assert.equal(ctl.pings.length, 1);
          ctl.mode = "ok";
          await h.ok("get_inbox_overview", {});
          await h.ok("list_accounts", {});
          assert.equal(ctl.pings.length, 2, "cleared once Mail answered");
        } finally {
          ctl.mode = "ok";
          restore(h);
        }
      }),
    );
});

test("other Mail errors don't trigger the stuck check", (t) =>
  serve({ env: {} }, async (h) => {
    const ctl = stuckSwitch(h);
    try {
      for (const [label, fail] of [
        ["-1728 can't get object", { message: "Can't get object.", errorNumber: -1728 }],
        ["-10000 handler failed", { message: "AppleEvent handler failed.", errorNumber: -10000 }],
        ["-1743 not authorized", { message: "Not authorized to send Apple events to Mail.", errorNumber: -1743 }],
        ["-609 connection invalid", { message: "Connection is invalid.", errorNumber: -609 }],
        ["no code", { message: "Something odd", errorNumber: null }],
      ])
        await t.test(label, async () => {
          h.mail.failNext = fail;
          await h.fail("list_accounts", {});
          await h.ok("list_accounts", {});
          assert.deepEqual(ctl.pings, [], "an error Mail reports is not a hang");
        });
    } finally {
      restore(h);
    }
  }));

test("switching the runner (a different Mail) forgets a stuck state", () =>
  serve({ env: {} }, async (h) => {
    const ctl = stuckSwitch(h);
    try {
      await makeStuck(ctl);
    } finally {
      restore(h); // setExecutor: the stuck state belonged to the previous runner
    }
    const before = h.mail.scripts.length;
    await h.ok("list_accounts", {});
    assert.equal(h.mail.scripts.length, before + 1, "no ping, just the tool's script");
  }));
