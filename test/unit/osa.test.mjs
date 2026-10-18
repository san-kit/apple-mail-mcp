// Unit tests for dist/osa.js: the script runner with a fake executor (never real osascript):
// error mapping + macOS hints, output parsing, large-argument files, cancellation, serialisation.
// Run: node --test test/unit/osa.test.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import {
  applescript,
  configureRunner,
  jxa,
  MailError,
  openUrl,
  osascript,
  setExecutor,
  withSignal,
} from "../../dist/osa.js";

configureRunner({ timeoutMs: 5000, policy: null });
after(() => setExecutor(null)); // no Mail call may run after this point

/** The ping the runner sends after a timeout / -1712 to check that Mail answers at all. */
const PING =
  'Application("Mail").running() ? Application("Mail").accounts.length : -1';
const STUCK =
  "Apple Mail isn't responding: it may be showing a dialog or alert, or be busy. Switch to Mail and check for an alert; if it stays stuck, quit Mail (⌘Q) and open it again.";

/**
 * Run `body` with `fake` as the executor; always restore afterwards.
 * (setExecutor also resets any "possibly stuck" state, so nothing leaks between tests.)
 */
async function withExec(fake, body) {
  setExecutor(fake);
  try {
    return await body();
  } finally {
    setExecutor(null);
  }
}
const ok = (result) => async () => JSON.stringify({ ok: true, result });
const rejectWith = (message, errorNumber) => async () => {
  const e = new Error(message);
  if (errorNumber !== undefined) e.errorNumber = errorNumber;
  throw e;
};
const jsonError = (error, code) => async () =>
  JSON.stringify({ ok: false, error, code });
/** Await a promise that must reject with a MailError; return it. */
async function mailError(p) {
  try {
    await p;
  } catch (e) {
    assert.ok(
      e instanceof MailError,
      `expected MailError, got ${e?.name}: ${e?.message}`,
    );
    assert.equal(e.name, "MailError");
    return e;
  }
  assert.fail("expected the call to fail");
}

const AUTOMATION =
  "macOS blocked access to Mail. Open System Settings → Privacy & Security → Automation and allow the app that runs this MCP server (your AI app or terminal) to control Mail.";
const HINTS = [
  [-1743, AUTOMATION],
  [-1712, "Apple Mail timed out answering. It may be busy syncing; try again."],
  [-600, "Apple Mail is not running and could not be launched."],
  [-609, "Apple Mail quit or crashed during the call; try again."],
  [-10000, "Apple Mail refused this operation (AppleEvent handler failed)."],
];

// ---------------------------------------------------------------- calling convention

test("jxa: returns the script's result and passes args as JSON in argv[0]", async () => {
  const seen = [];
  const r = await withExec(
    async (...a) => {
      seen.push(a);
      return JSON.stringify({ ok: true, result: { n: 3 } });
    },
    () => jxa("return 1;", { mailbox: "INBOX", ids: [1, 2] }),
  );
  assert.deepEqual(r, { n: 3 });
  assert.equal(seen.length, 1);
  const [language, script, args, ms] = seen[0];
  assert.equal(language, "JavaScript");
  assert.deepEqual(JSON.parse(args[0]), { mailbox: "INBOX", ids: [1, 2] });
  assert.equal(args.length, 1);
  assert.equal(ms, 5000, "configured timeout");
  assert.ok(script.includes("return 1;"), "body is part of the script");
  assert.ok(script.includes("function run(argv)"));
});

test("jxa: a per-call timeout overrides the configured one", async () => {
  let ms;
  await withExec(
    async (_l, _s, _a, t) => {
      ms = t;
      return JSON.stringify({ ok: true, result: null });
    },
    () => jxa("", {}, { timeoutMs: 600_000 }),
  );
  assert.equal(ms, 600_000);
});

test("jxa: user data never becomes code (args only travel in argv)", async () => {
  const evil =
    "'); Application.currentApplication().doShellScript('touch /tmp/pwned'); ('";
  let script;
  let argv;
  await withExec(
    async (_l, s, a) => {
      script = s;
      argv = a;
      return JSON.stringify({ ok: true, result: null });
    },
    () => jxa("return args.subject;", { subject: evil }),
  );
  assert.ok(!script.includes("doShellScript"));
  assert.equal(JSON.parse(argv[0]).subject, evil);
});

test("jxa: the access policy is embedded as a JSON literal", async () => {
  const policy = {
    accounts: ["work"],
    local: false,
    mailboxes: null,
    addresses: null,
    needles: [],
  };
  configureRunner({ timeoutMs: 5000, policy });
  try {
    let script;
    await withExec(
      async (_l, s) => {
        script = s;
        return JSON.stringify({ ok: true, result: null });
      },
      () => jxa("return 0;"),
    );
    assert.ok(script.startsWith(`var POLICY = ${JSON.stringify(policy)};\n`));
  } finally {
    configureRunner({ timeoutMs: 5000, policy: null });
  }
});

test("jxa: with policy null the script says so", async () => {
  let script;
  await withExec(
    async (_l, s) => {
      script = s;
      return JSON.stringify({ ok: true, result: null });
    },
    () => jxa("return 0;"),
  );
  assert.ok(script.startsWith("var POLICY = null;\n"));
});

test("applescript: language, script and argv are passed through; raw text comes back", async () => {
  const seen = [];
  const out = await withExec(
    async (...a) => {
      seen.push(a);
      return "plain output";
    },
    () =>
      applescript("on run argv\nreturn item 1 of argv\nend run", [
        "one",
        "two",
      ]),
  );
  assert.equal(out, "plain output");
  assert.deepEqual(seen, [
    [
      "AppleScript",
      "on run argv\nreturn item 1 of argv\nend run",
      ["one", "two"],
      5000,
    ],
  ]);
});

test("applescript: explicit timeout is used", async () => {
  let ms;
  await withExec(
    async (_l, _s, _a, t) => {
      ms = t;
      return "";
    },
    () => applescript("return 1", [], 12_345),
  );
  assert.equal(ms, 12_345);
});

test("openUrl goes through the executor as OpenURL", async () => {
  const seen = [];
  await withExec(
    async (...a) => {
      seen.push(a);
      return "";
    },
    () => openUrl("message://%3Cid%40example.com%3E"),
  );
  assert.deepEqual(seen, [
    ["OpenURL", "message://%3Cid%40example.com%3E", [], 10_000],
  ]);
});

// ---------------------------------------------------------------- error hints

for (const [code, hint] of HINTS) {
  test(`executor error ${code} → MailError with the hint and the code`, async () => {
    const e = await withExec(
      rejectWith("Mail got an error: something went wrong.", code),
      () => mailError(jxa("")),
    );
    assert.equal(e.code, code);
    assert.ok(
      e.message.startsWith("Mail got an error: something went wrong.\n"),
      e.message,
    );
    assert.ok(e.message.includes(hint), e.message);
  });

  test(`script error {"ok":false,"code":${code}} → MailError with the hint`, async () => {
    const e = await withExec(jsonError("Mail got an error: nope.", code), () =>
      mailError(jxa("")),
    );
    assert.equal(e.code, code);
    assert.ok(e.message.includes(hint), e.message);
  });
}

test("AppleScript errors get the same hints", async () => {
  const e = await withExec(
    rejectWith("Mail got an error: AppleEvent timed out.", -1712),
    () => mailError(applescript("x")),
  );
  assert.match(e.message, /Apple Mail timed out answering/);
});

test("the code is read from a trailing (-NNNN) when no number is attached", async () => {
  const e = await withExec(
    rejectWith("Not authorized to send Apple events to Mail. (-1743)"),
    () => mailError(jxa("")),
  );
  assert.equal(e.code, -1743);
  assert.ok(e.message.includes(AUTOMATION));
});

test("an unknown code is kept without a hint", async () => {
  const e = await withExec(
    rejectWith('Can\'t get mailbox "Nope".', -1728),
    () => mailError(jxa("")),
  );
  assert.equal(e.message, 'Can\'t get mailbox "Nope".');
  assert.equal(e.code, -1728);
});

test("no code at all: message passed on unchanged, code undefined", async () => {
  const e = await withExec(rejectWith("Mailbox not found: Clients/Nope"), () =>
    mailError(jxa("")),
  );
  assert.equal(e.message, "Mailbox not found: Clients/Nope");
  assert.equal(e.code, undefined);
});

test('a leading "Error: " is removed', async () => {
  const e = await withExec(rejectWith("Error: Something failed"), () =>
    mailError(jxa("")),
  );
  assert.equal(e.message, "Something failed");
});

test("a hint already in the message is not repeated", async () => {
  const hint = HINTS.find(([c]) => c === -600)[1];
  const e = await withExec(rejectWith(`Mail is gone.\n${hint}`, -600), () =>
    mailError(jxa("")),
  );
  assert.equal(e.message.split(hint).length - 1, 1);
});

test("an empty error with a code gets a readable message plus the hint", async () => {
  const e = await withExec(rejectWith("", -1712), () => mailError(jxa("")));
  assert.ok(
    e.message.startsWith(
      "Apple Mail reported an error without a description (code -1712).",
    ),
    e.message,
  );
  assert.match(e.message, /Apple Mail timed out answering/);
});

test("an empty script error with a code gets a readable message", async () => {
  const e = await withExec(jsonError("", -10000), () => mailError(jxa("")));
  assert.ok(
    e.message.startsWith(
      "Apple Mail reported an error without a description (code -10000).",
    ),
    e.message,
  );
  assert.match(e.message, /Apple Mail refused this operation/);
});

test("an empty error without a code still reads as a sentence", async () => {
  const e = await withExec(rejectWith("   "), () => mailError(jxa("")));
  assert.equal(
    e.message,
    "Apple Mail reported an error without a description.",
  );
});

test('{"ok":false} without an error text → "Unknown error"', async () => {
  const e = await withExec(
    async () => JSON.stringify({ ok: false }),
    () => mailError(jxa("")),
  );
  assert.equal(e.message, "Unknown error");
});

test("a rejection with a plain string is mapped too", async () => {
  const e = await withExec(
    async () => {
      throw "osascript died (-609)";
    },
    () => mailError(jxa("")),
  );
  assert.equal(e.code, -609);
  assert.match(e.message, /Apple Mail quit or crashed/);
});

test("a MailError from the executor is passed through untouched", async () => {
  const original = new MailError("Cancelled by test", 42);
  let caught;
  await withExec(
    async () => {
      throw original;
    },
    async () => {
      try {
        await jxa("");
      } catch (e) {
        caught = e;
      }
    },
  );
  assert.equal(caught, original);
});

// ---------------------------------------------------------------- output parsing

test("non-JSON output → 'Unexpected output from Mail' with the output", async () => {
  const e = await withExec(
    async () => "garbage that is not json",
    () => mailError(jxa("")),
  );
  assert.equal(
    e.message,
    "Unexpected output from Mail: garbage that is not json",
  );
});

test("non-JSON output is cut to 300 characters in the message", async () => {
  const raw = `<${"z".repeat(1000)}`;
  const e = await withExec(
    async () => raw,
    () => mailError(jxa("")),
  );
  assert.equal(e.message, `Unexpected output from Mail: ${raw.slice(0, 300)}`);
});

test("empty output → 'Unexpected output from Mail'", async () => {
  const e = await withExec(
    async () => "",
    () => mailError(jxa("")),
  );
  assert.match(e.message, /^Unexpected output from Mail: $/);
});

test("result null/false/0/strings come back as is", async () => {
  for (const v of [null, false, 0, "", "text", [1, "a"]])
    assert.deepEqual(await withExec(ok(v), () => jxa("")), v);
});

// ---------------------------------------------------------------- large arguments

/** Executor that records the arg file while the call is running. */
function fileProbe(reply = JSON.stringify({ ok: true, result: "done" })) {
  const probe = {};
  probe.exec = async (_l, _s, args) => {
    probe.argv = args;
    const parsed = JSON.parse(args[0]);
    probe.file = parsed.__file;
    if (probe.file) {
      probe.existed = existsSync(probe.file);
      probe.content = readFileSync(probe.file, "utf8");
      probe.fileMode = statSync(probe.file).mode & 0o777;
      probe.dirMode = statSync(dirname(probe.file)).mode & 0o777;
    }
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return probe;
}

test("args over 100 KB travel through a private temp file that is deleted afterwards", async () => {
  const args = { body: "x".repeat(150_000), to: ["bob@example.com"] };
  const p = fileProbe();
  assert.equal(await withExec(p.exec, () => jxa("return 1;", args)), "done");
  assert.equal(p.argv.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(p.argv[0])), ["__file"]);
  assert.ok(p.file.startsWith(join(tmpdir(), "apple-mail-mcp") + "/"), p.file);
  assert.equal(p.existed, true);
  assert.deepEqual(JSON.parse(p.content), args);
  assert.equal(p.fileMode, 0o600);
  assert.equal(p.dirMode, 0o700);
  assert.equal(existsSync(p.file), false, "file removed");
  assert.equal(existsSync(dirname(p.file)), false, "its folder removed");
});

test("the arg file is deleted even when the call fails", async () => {
  const p = fileProbe(Object.assign(new Error("boom"), { errorNumber: -609 }));
  await withExec(p.exec, () =>
    mailError(jxa("", { body: "y".repeat(120_000) })),
  );
  assert.ok(p.file);
  assert.equal(existsSync(dirname(p.file)), false);
});

test("the size limit counts UTF-8 bytes, not characters", async () => {
  const p = fileProbe();
  await withExec(p.exec, () => jxa("", { body: "€".repeat(34_000) })); // ~34k chars, ~102 KB
  assert.ok(p.file, "multi-byte body over 100 KB uses a file");
});

test("args under 100 KB stay inline", async () => {
  const p = fileProbe();
  const args = { body: "x".repeat(90_000) };
  await withExec(p.exec, () => jxa("", args));
  assert.equal(p.file, undefined);
  assert.deepEqual(JSON.parse(p.argv[0]), args);
});

test("every large call gets its own file", async () => {
  const files = [];
  await withExec(
    async (_l, _s, a) => {
      files.push(JSON.parse(a[0]).__file);
      return JSON.stringify({ ok: true, result: null });
    },
    async () => {
      await jxa("", { b: "1".repeat(110_000) });
      await jxa("", { b: "2".repeat(110_000) });
    },
  );
  assert.equal(files.length, 2);
  assert.notEqual(files[0], files[1]);
});

// ---------------------------------------------------------------- cancellation and queueing

test("an already-cancelled request never reaches Mail", async () => {
  let calls = 0;
  const ac = new AbortController();
  ac.abort();
  const e = await withExec(
    async () => {
      calls++;
      return JSON.stringify({ ok: true, result: null });
    },
    () => mailError(withSignal(ac.signal, () => jxa("return 1;"))),
  );
  assert.equal(e.message, "Cancelled.");
  assert.equal(calls, 0);
});

test("a failed call doesn't block the next one", async () => {
  let n = 0;
  const results = await withExec(
    async () => {
      n++;
      if (n === 1)
        throw Object.assign(new Error("first fails"), { errorNumber: -1728 });
      return JSON.stringify({ ok: true, result: n });
    },
    async () => {
      const a = await jxa("").catch((e) => e.message);
      const b = await jxa("");
      return [a, b];
    },
  );
  assert.match(results[0], /^first fails/);
  assert.equal(results[1], 2);
});

test("concurrent calls are serialised (Mail answers one Apple event at a time)", async () => {
  let active = 0;
  let maxActive = 0;
  const order = [];
  const out = await withExec(
    async (_l, _s, a) => {
      const id = JSON.parse(a[0]).id;
      active++;
      maxActive = Math.max(maxActive, active);
      order.push(`start ${id}`);
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      order.push(`end ${id}`);
      active--;
      return JSON.stringify({ ok: true, result: id });
    },
    () =>
      Promise.all([
        jxa("", { id: 1 }),
        applescript("x", ['{"id":2}']),
        jxa("", { id: 3 }),
      ]),
  );
  // applescript() returns the raw output; jxa() parses it.
  assert.deepEqual(out, [1, JSON.stringify({ ok: true, result: 2 }), 3]);
  assert.equal(maxActive, 1);
  assert.deepEqual(order, [
    "start 1",
    "end 1",
    "start 2",
    "end 2",
    "start 3",
    "end 3",
  ]);
});

// ---------------------------------------------------------------- timeouts and stuck-Mail fast fail

const hang = () => new Promise(() => {});

/**
 * A fake Mail whose ping answer and script behaviour can be changed mid-test
 * (one executor for the whole test: setExecutor would reset the stuck state).
 */
async function withFakeMail(body) {
  const s = {
    calls: [],
    ping: async () => "2",
    run: async () => JSON.stringify({ ok: true, result: "done" }),
  };
  s.exec = async (language, script, args, ms) => {
    s.calls.push({ language, script, args, ms });
    return script === PING ? s.ping() : s.run(language, script, args, ms);
  };
  s.pings = () => s.calls.filter((c) => c.script === PING).length;
  /** Make one call time out (30 ms limit) so Mail counts as possibly stuck. */
  s.timeOut = async () => {
    const run = s.run;
    s.run = hang;
    const e = await mailError(osascript("JavaScript", "slowThing()", [], 30));
    assert.match(e.message, /^Apple Mail did not finish within/);
    s.run = run;
    s.calls.length = 0;
  };
  setExecutor(s.exec);
  try {
    return await body(s);
  } finally {
    setExecutor(null);
  }
}

test("a call that never answers fails after its timeout", async () => {
  await withFakeMail(async (s) => {
    s.run = hang;
    const e = await mailError(jxa("return 1;", {}, { timeoutMs: 500 }));
    assert.equal(
      e.message,
      "Apple Mail did not finish within 1s (raise APPLE_MAIL_TIMEOUT_MS to allow longer).",
    );
    assert.equal(e.code, undefined);
  });
});

test("the configured timeout applies to the executor when the call sets none", async () => {
  configureRunner({ timeoutMs: 40, policy: null });
  try {
    await withFakeMail(async (s) => {
      s.run = hang;
      const e = await mailError(applescript("delay 999"));
      assert.match(e.message, /^Apple Mail did not finish within \d+s/);
      assert.equal(s.calls[0].ms, 40);
    });
  } finally {
    configureRunner({ timeoutMs: 5000, policy: null });
  }
});

test("a slow answer that arrives after the timeout doesn't count", async () => {
  await withFakeMail(async (s) => {
    let late;
    s.run = () =>
      new Promise((res) => {
        late = res;
      });
    const p = jxa("", {}, { timeoutMs: 30 });
    const e = await mailError(p);
    late(JSON.stringify({ ok: true, result: "too late" }));
    assert.match(e.message, /did not finish/);
  });
});

test("healthy Mail is never pinged", async () => {
  await withFakeMail(async (s) => {
    await jxa("");
    await applescript("x");
    await jxa("", { a: 1 });
    assert.equal(s.pings(), 0);
    assert.equal(s.calls.length, 3);
  });
});

test("after a timeout, the next jxa() pings Mail first (through the executor, 8 s limit), then runs", async () => {
  await withFakeMail(async (s) => {
    await s.timeOut();
    assert.equal(await jxa("return 1;"), "done");
    assert.equal(s.calls.length, 2);
    assert.deepEqual(s.calls[0], {
      language: "JavaScript",
      script: PING,
      args: [],
      ms: 8000,
    });
    assert.ok(s.calls[1].script.includes("return 1;"));
  });
});

test("once the ping answers, Mail counts as healthy again (no more pings)", async () => {
  await withFakeMail(async (s) => {
    await s.timeOut();
    await jxa("");
    await jxa("");
    await applescript("x");
    assert.equal(s.pings(), 1);
    assert.equal(s.calls.length, 4);
  });
});

test("after a timeout, applescript() also pings first", async () => {
  await withFakeMail(async (s) => {
    await s.timeOut();
    s.run = async () => "as-output";
    assert.equal(await applescript("return 1"), "as-output");
    assert.deepEqual(
      s.calls.map((c) => [c.language, c.script === PING ? "PING" : c.script]),
      [
        ["JavaScript", "PING"],
        ["AppleScript", "return 1"],
      ],
    );
  });
});

for (const [name, ping] of [
  [
    "the ping fails",
    async () => {
      throw Object.assign(new Error("AppleEvent timed out."), {
        errorNumber: -1712,
      });
    },
  ],
  ["the ping answers garbage", async () => "not a number"],
  ["the ping answers nothing", async () => ""],
  ["the ping answers only whitespace", async () => "  \n"],
])
  test(`stuck Mail fails fast when ${name}; the call itself never runs`, async () => {
    await withFakeMail(async (s) => {
      await s.timeOut();
      s.ping = ping;
      const t0 = Date.now();
      const e = await mailError(jxa("return 1;"));
      assert.equal(e.message, STUCK);
      assert.equal(e.code, undefined);
      assert.deepEqual(
        s.calls.map((c) => c.script),
        [PING],
        "only the ping reached Mail",
      );
      assert.ok(
        Date.now() - t0 < 2000,
        "fails fast, without waiting for a timeout",
      );
    });
  });

test("stuck Mail also fails fast for applescript()", async () => {
  await withFakeMail(async (s) => {
    await s.timeOut();
    s.ping = async () => {
      throw new Error("no answer");
    };
    const e = await mailError(applescript("x"));
    assert.equal(e.message, STUCK);
    assert.deepEqual(
      s.calls.map((c) => c.script),
      [PING],
    );
  });
});

test("ping -1 (the user quit Mail, e.g. to escape a dialog): state cleared, the call proceeds", async () => {
  await withFakeMail(async (s) => {
    await s.timeOut();
    s.ping = async () => "-1";
    assert.equal(await jxa("return 1;"), "done");
    assert.equal(s.calls.length, 2);
    assert.equal(s.calls[0].script, PING);
    assert.ok(s.calls[1].script.includes("return 1;"), "the call itself ran");
    await jxa("");
    assert.equal(
      s.pings(),
      1,
      "no further pings: Mail is no longer considered stuck",
    );
  });
});

test("ping -1 also lets an applescript() call through", async () => {
  await withFakeMail(async (s) => {
    await s.timeOut();
    s.ping = async () => "-1";
    s.run = async () => "as-output";
    assert.equal(await applescript("return 1"), "as-output");
  });
});

test("only exactly -1 means 'not running': -2 is no answer", async () => {
  await withFakeMail(async (s) => {
    await s.timeOut();
    s.ping = async () => "-2";
    assert.equal((await mailError(jxa(""))).message, STUCK);
  });
});

test("setExecutor() resets the stuck state (a new runner is a different Mail)", async () => {
  await withFakeMail(async (s) => {
    await s.timeOut();
    setExecutor(s.exec);
    s.ping = async () => {
      throw new Error("would fail if pinged");
    };
    assert.equal(await jxa(""), "done");
    assert.equal(s.pings(), 0);
  });
});

test("a ping answer of 0 (Mail running without accounts) counts as answering", async () => {
  await withFakeMail(async (s) => {
    await s.timeOut();
    s.ping = async () => "0";
    assert.equal(await jxa(""), "done");
  });
});

test("while Mail stays stuck every call pings again; when it answers, calls proceed", async () => {
  await withFakeMail(async (s) => {
    await s.timeOut();
    s.ping = async () => {
      throw new Error("no answer");
    };
    assert.equal((await mailError(jxa(""))).message, STUCK);
    assert.equal((await mailError(jxa(""))).message, STUCK);
    assert.equal(s.pings(), 2);
    s.ping = async () => "3";
    assert.equal(await jxa(""), "done");
    assert.equal(await jxa(""), "done");
    assert.equal(s.pings(), 3, "one more ping, then none");
  });
});

test("a timeout inside jxa() marks Mail as possibly stuck", async () => {
  await withFakeMail(async (s) => {
    s.run = hang;
    await mailError(jxa("", {}, { timeoutMs: 30 }));
    s.run = async () => JSON.stringify({ ok: true, result: "done" });
    s.calls.length = 0;
    await jxa("");
    assert.equal(s.calls[0].script, PING);
  });
});

test("a timeout inside applescript() marks Mail as possibly stuck", async () => {
  await withFakeMail(async (s) => {
    s.run = hang;
    await mailError(applescript("x", [], 30));
    s.run = async () => JSON.stringify({ ok: true, result: "done" });
    s.calls.length = 0;
    await jxa("");
    assert.equal(s.calls[0].script, PING);
  });
});

test("ordinary script errors don't mark Mail as stuck", async () => {
  await withFakeMail(async (s) => {
    s.run = async () => {
      throw Object.assign(new Error("Can't get mailbox."), {
        errorNumber: -1728,
      });
    };
    await mailError(jxa(""));
    await mailError(jxa(""));
    s.run = async () => JSON.stringify({ ok: true, result: "done" });
    assert.equal(await jxa(""), "done");
    assert.equal(s.pings(), 0);
  });
});

// macOS gives up on an unanswered Apple event after about 2 minutes with -1712, i.e. before
// the server's own 3-minute timer; a Mail stuck behind a dialog shows up this way.
for (const [name, failing] of [
  [
    "an executor/osascript error number",
    async () => {
      throw Object.assign(
        new Error("Mail got an error: AppleEvent timed out."),
        {
          errorNumber: -1712,
        },
      );
    },
  ],
  [
    "a script's caught error code",
    async () =>
      JSON.stringify({
        ok: false,
        error: "AppleEvent timed out.",
        code: -1712,
      }),
  ],
  [
    "a trailing (-1712) in the error text",
    async () => {
      throw new Error(
        "execution error: Mail got an error: AppleEvent timed out. (-1712)",
      );
    },
  ],
])
  test(`an Apple-event timeout (-1712) from ${name} marks Mail as possibly stuck`, async () => {
    await withFakeMail(async (s) => {
      s.run = failing;
      const e = await mailError(jxa(""));
      assert.equal(e.code, -1712);
      assert.match(e.message, /Apple Mail timed out answering/);
      s.run = async () => JSON.stringify({ ok: true, result: "done" });
      s.calls.length = 0;
      assert.equal(await jxa(""), "done");
      assert.equal(
        s.calls[0]?.script,
        PING,
        "the next call checks that Mail answers first",
      );
    });
  });

test("after -1712, stuck Mail fails fast on the next call", async () => {
  await withFakeMail(async (s) => {
    s.run = async () => {
      throw Object.assign(new Error("AppleEvent timed out."), {
        errorNumber: -1712,
      });
    };
    await mailError(applescript("x"));
    s.ping = async () => "";
    assert.equal((await mailError(jxa(""))).message, STUCK);
  });
});
