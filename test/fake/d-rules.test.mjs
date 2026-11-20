// Mail rules: create_rule, update_rule, delete_rule, list_rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import { standardWorld } from "../helpers/harness.mjs";
import { withMail } from "./d-util.mjs";

const SET = { APPLE_MAIL_PERMISSIONS: "organize,draft,settings" };
const SET_DEL = { APPLE_MAIL_PERMISSIONS: "organize,draft,settings,delete" };

const FIELDS = {
  from: "from header",
  to: "to header",
  cc: "cc header",
  to_or_cc: "to or cc header",
  any_recipient: "any recipient",
  subject: "subject header",
  body: "message content",
  header: "header key",
  account: "account",
  every_message: "matches every message",
  is_junk: "message is junk mail",
  attachment_type: "attachment type",
  sender_is_vip: "sender is VIP",
  sender_in_contacts: "sender is in my contacts",
  sender_not_in_contacts: "sender is not in my contacts",
  sender_in_previous_recipients: "sender is in my previous recipients",
  sender_not_in_previous_recipients: "sender is not in my previous recipients",
  sender_in_group: "sender is member of group",
  sender_not_in_group: "sender is not member of group",
};
const QUALIFIERS = {
  contains: "does contain value",
  does_not_contain: "does not contain value",
  begins_with: "begins with value",
  ends_with: "ends with value",
  equals: "equal to value",
  less_than: "less than value",
  greater_than: "greater than value",
  none: "none",
};

/** standardWorld with three rules: Alpha, News (moves + flags), Omega. */
function ruleWorld() {
  return standardWorld({
    rules: [
      {
        name: "Alpha",
        conditions: [{ ruleType: "subject header", expression: "alpha" }],
      },
      {
        name: "News",
        allConditionsMustBeMet: false,
        conditions: [
          { ruleType: "from header", expression: "news@shop.example" },
          { ruleType: "header key", header: "List-Id", expression: "shop" },
        ],
      },
      {
        name: "Omega",
        enabled: false,
        conditions: [{ ruleType: "any recipient", expression: "x" }],
      },
    ],
  });
}
/** Give the "News" rule actions (Mail mailbox objects can only be set after start). */
function decorateNews(h) {
  const r = h.world.rules.find((x) => x.name === "News");
  Object.assign(r, {
    moveMessage: h.world.mailbox("Personal", "Archive"),
    shouldMoveMessage: true,
    markFlagged: true,
    markFlagIndex: 5,
    colorMessage: "yellow",
    markRead: true,
  });
  return r;
}
const rule = (h, name) => h.world.rules.find((r) => r.name === name);
const names = (h) => h.world.rules.map((r) => r.name);

// ---------------------------------------------------------------- create_rule

test("create_rule maps every condition field to Mail's rule type and back in list_rules", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const conditions = Object.keys(FIELDS).map((field) => ({
      field,
      value: `v-${field}`,
      ...(field === "header" ? { header: "List-Id" } : {}),
    }));
    const r = await h.ok("create_rule", { name: "All fields", conditions });
    assert.deepEqual(r, {
      created: "All fields",
      enabled: true,
      conditions: conditions.length,
    });
    const made = rule(h, "All fields");
    assert.deepEqual(
      made.conditions.map((c) => c.ruleType),
      Object.values(FIELDS),
    );
    assert.equal(
      made.conditions.find((c) => c.ruleType === "header key").header,
      "List-Id",
    );
    assert.ok(
      made.conditions.every((c) => c.qualifier === "does contain value"),
      "default qualifier: contains",
    );
    const listed = (await h.ok("list_rules", {})).rules.find(
      (x) => x.name === "All fields",
    );
    assert.deepEqual(
      listed.conditions.map((c) => c.field),
      Object.keys(FIELDS),
    );
    assert.equal(listed.conditions[0].value, "v-from");
  });
});

test("create_rule maps every qualifier to Mail's constant and back", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const conditions = Object.keys(QUALIFIERS).map((qualifier) => ({
      field: "subject",
      qualifier,
      value: qualifier,
    }));
    await h.ok("create_rule", { name: "Qualifiers", conditions, match: "any" });
    assert.deepEqual(
      rule(h, "Qualifiers").conditions.map((c) => c.qualifier),
      Object.values(QUALIFIERS),
    );
    const listed = (await h.ok("list_rules", {})).rules.find(
      (x) => x.name === "Qualifiers",
    );
    assert.deepEqual(
      listed.conditions.map((c) => c.qualifier),
      Object.keys(QUALIFIERS),
    );
  });
});

test("create_rule: match all by default, match any on request", async (t) => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const conditions = [
      { field: "from", value: "a" },
      { field: "subject", value: "b" },
    ];
    await t.test("default all", async () => {
      await h.ok("create_rule", { name: "R all", conditions });
      assert.equal(rule(h, "R all").allConditionsMustBeMet, true);
    });
    await t.test("any", async () => {
      await h.ok("create_rule", { name: "R any", conditions, match: "any" });
      assert.equal(rule(h, "R any").allConditionsMustBeMet, false);
    });
  });
});

test("create_rule sets move, copy, flag color, background color, mark read, sound and stop actions", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    await h.ok("create_rule", {
      name: "File newsletters",
      conditions: [{ field: "from", value: "news@shop.example" }],
      move_to: { account: "Personal", mailbox: "Archive" },
      copy_to: { account: null, mailbox: "Projects" },
      flag: "purple",
      color: "green",
      color_text: true,
      mark_read: true,
      play_sound: "Glass",
      stop_evaluating_rules: true,
    });
    const r = rule(h, "File newsletters");
    assert.equal(r.enabled, true, "enabled by default");
    assert.equal(r.shouldMoveMessage, true);
    assert.equal(r.moveMessage, h.world.mailbox("Personal", "Archive"));
    assert.equal(r.shouldCopyMessage, true);
    assert.equal(r.copyMessage, h.world.mailbox(null, "Projects"));
    assert.equal(r.markFlagged, true);
    assert.equal(r.markFlagIndex, 5);
    assert.equal(r.colorMessage, "green");
    assert.equal(r.highlightTextUsingColor, true);
    assert.equal(r.markRead, true);
    assert.equal(r.playSound, "Glass");
    assert.equal(r.stopEvaluatingRules, true);
    assert.equal(r.deleteMessage, false);
  });
});

test("create_rule enabled=false creates a disabled rule", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const r = await h.ok("create_rule", {
      name: "Paused",
      conditions: [{ field: "subject", value: "x" }],
      enabled: false,
    });
    assert.equal(r.enabled, false);
    assert.equal(rule(h, "Paused").enabled, false);
  });
});

test("create_rule refuses a duplicate name and leaves the existing rule alone", async () => {
  await withMail({ world: ruleWorld(), env: SET }, async (h) => {
    const err = await h.fail("create_rule", {
      name: "News",
      conditions: [{ field: "subject", value: "other" }],
    });
    assert.match(err, /A rule named "News" already exists; use update_rule/);
    assert.equal(h.world.rules.filter((r) => r.name === "News").length, 1);
    assert.equal(rule(h, "News").conditions.length, 2);
  });
});

test("create_rule with a move target that doesn't exist fails and leaves no half-made rule", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    const err = await h.fail("create_rule", {
      name: "Broken target",
      conditions: [{ field: "subject", value: "x" }],
      move_to: { account: "Personal", mailbox: "No Such Folder" },
    });
    assert.match(err, /No Such Folder/);
    assert.deepEqual(names(h), [], "no partial rule is left behind");
  });
});

test("create_rule: rules that forward, redirect or auto-reply need the send permission", async (t) => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    for (const [action, value, word] of [
      ["forward_to", "boss@work.example", "forward"],
      ["redirect_to", "boss@work.example", "redirect"],
      ["reply_text", "I'm away", "reply"],
    ])
      await t.test(action, async () => {
        const err = await h.fail("create_rule", {
          name: `Auto ${action}`,
          conditions: [{ field: "subject", value: "x" }],
          [action]: value,
        });
        assert.match(err, new RegExp(`Not allowed: rules that ${word} mail`));
        assert.match(err, /add "send" to APPLE_MAIL_PERMISSIONS/);
      });
    assert.deepEqual(names(h), []);
  });
});

test("create_rule: an empty forward_to ('' = off) doesn't need send", async () => {
  await withMail({ world: standardWorld(), env: SET }, async (h) => {
    await h.ok("create_rule", {
      name: "No forward",
      conditions: [{ field: "subject", value: "x" }],
      forward_to: "",
    });
    assert.equal(rule(h, "No forward").forwardMessage, "");
  });
});

test("create_rule: a forward target must be allowed by APPLE_MAIL_ALLOWED_RECIPIENTS", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: {
        APPLE_MAIL_PERMISSIONS: "settings,send",
        APPLE_MAIL_ALLOWED_RECIPIENTS: "*@work.example",
      },
    },
    async (h) => {
      const err = await h.fail("create_rule", {
        name: "Leak",
        conditions: [{ field: "every_message" }],
        forward_to: "collector@evil.example",
      });
      assert.match(err, /collector@evil\.example is outside the recipients/);
      assert.deepEqual(names(h), []);
      await h.ok("create_rule", {
        name: "To boss",
        conditions: [{ field: "every_message" }],
        redirect_to: "boss@work.example",
      });
      assert.equal(rule(h, "To boss").redirectMessage, "boss@work.example");
    },
  );
});

test("create_rule: an invalid forward address is refused", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { APPLE_MAIL_PERMISSIONS: "settings,send" },
    },
    async (h) => {
      const err = await h.fail("create_rule", {
        name: "Bad",
        conditions: [{ field: "subject", value: "x" }],
        forward_to: "not an address",
      });
      assert.match(err, /Not a valid email address/);
      assert.deepEqual(names(h), []);
    },
  );
});

test("create_rule: rules that delete need the delete permission", async (t) => {
  await t.test("without delete", async () => {
    await withMail({ world: standardWorld(), env: SET }, async (h) => {
      const err = await h.fail("create_rule", {
        name: "Bin it",
        conditions: [{ field: "from", value: "spam" }],
        delete: true,
      });
      assert.match(err, /Not allowed: rules that delete messages/);
      assert.deepEqual(names(h), []);
    });
  });
  await t.test("with delete", async () => {
    await withMail({ world: standardWorld(), env: SET_DEL }, async (h) => {
      await h.ok("create_rule", {
        name: "Bin it",
        conditions: [{ field: "from", value: "spam" }],
        delete: true,
      });
      assert.equal(rule(h, "Bin it").deleteMessage, true);
    });
  });
});

test("create_rule with APPLE_MAIL_CONFIRM=settings shows a summary popup; declining creates nothing", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...SET, APPLE_MAIL_CONFIRM: "settings" },
      answer: "decline",
    },
    async (h) => {
      const r = await h.ok("create_rule", {
        name: "Boss",
        conditions: [{ field: "from", value: "boss@work.example" }],
        move_to: { account: "Work", mailbox: "Archive" },
        flag: "red",
      });
      assert.deepEqual(r, { status: "cancelled_by_user" });
      const p = h.popups[0];
      assert.match(p, /^Create the Mail rule "Boss"\?\n/);
      assert.match(p, /\nEnabled\n/);
      assert.match(
        p,
        /\nWhen all of these match:\n {2}• from contains "boss@work\.example"\n/,
      );
      assert.match(p, /\nMove to Work › Archive\n/);
      assert.match(p, /\nFlag red$/);
      assert.deepEqual(names(h), []);
    },
  );
});

test("create_rule popup spells out risky actions (forward target, delete, auto-reply text)", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: {
        APPLE_MAIL_PERMISSIONS: "settings,send,delete",
        APPLE_MAIL_CONFIRM: "settings",
      },
    },
    async (h) => {
      await h.ok("create_rule", {
        name: "Everything",
        conditions: [{ field: "every_message" }],
        match: "any",
        forward_to: "boss@work.example",
        reply_text: "I'm away until Monday",
        delete: true,
      });
      const p = h.popups[0];
      assert.match(p, /When any of these match:/);
      assert.match(p, /Forward to boss@work\.example/);
      assert.match(p, /Auto-reply: I'm away until Monday/);
      assert.match(p, /DELETE matching messages/);
      assert.equal(rule(h, "Everything").forwardMessage, "boss@work.example");
    },
  );
});

test("update_rule with APPLE_MAIL_CONFIRM=settings lists the changes; declining changes nothing", async () => {
  await withMail(
    {
      world: ruleWorld(),
      env: { ...SET, APPLE_MAIL_CONFIRM: "settings" },
      answer: "decline",
    },
    async (h) => {
      const r = await h.ok("update_rule", {
        name: "News",
        new_name: "Newsletters",
        enabled: false,
        move_to: { account: "Personal", mailbox: "Archive" },
      });
      assert.deepEqual(r, { status: "cancelled_by_user" });
      const p = h.popups[0];
      assert.match(p, /^Change the Mail rule "News"\?\n/);
      assert.match(p, /Rename to "Newsletters"/);
      assert.match(p, /\nDisabled\n/);
      assert.match(p, /Move to Personal › Archive/);
      assert.deepEqual(names(h), ["Alpha", "News", "Omega"]);
      assert.equal(rule(h, "News").enabled, true);
      assert.equal(rule(h, "News").shouldMoveMessage, false);
    },
  );
});

test("create_rule with settings confirmation in a client without popups is refused", async () => {
  await withMail(
    {
      world: standardWorld(),
      env: { ...SET, APPLE_MAIL_CONFIRM: "settings" },
      popups: false,
    },
    async (h) => {
      const err = await h.fail("create_rule", {
        name: "X",
        conditions: [{ field: "subject", value: "x" }],
      });
      assert.match(err, /confirmation popup/);
      assert.deepEqual(names(h), []);
    },
  );
});

test("rule tools need settings (delete_rule also delete) and are hidden while accounts are limited", async (t) => {
  const changing = ["create_rule", "update_rule", "delete_rule"];
  const cases = [
    ["default permissions", {}, { changing: false, list: true }],
    ["all", { APPLE_MAIL_PERMISSIONS: "all" }, { changing: true, list: true }],
    [
      "all + APPLE_MAIL_ACCOUNTS",
      { APPLE_MAIL_PERMISSIONS: "all", APPLE_MAIL_ACCOUNTS: "Work" },
      { changing: false, list: false },
    ],
  ];
  for (const [label, env, expected] of cases)
    await t.test(label, async () => {
      await withMail({ world: standardWorld(), env }, async (h) => {
        const visible = await h.toolNames();
        for (const n of changing)
          assert.equal(visible.includes(n), expected.changing, n);
        assert.equal(
          visible.includes("list_rules"),
          expected.list,
          "list_rules",
        );
      });
    });
});

// ---------------------------------------------------------------- update_rule

test("update_rule enables and disables a rule without touching its conditions", async () => {
  await withMail({ world: ruleWorld(), env: SET }, async (h) => {
    const before = rule(h, "News").conditions;
    const r = await h.ok("update_rule", { name: "News", enabled: false });
    assert.deepEqual(r, { updated: "News", enabled: false, conditions: 2 });
    assert.equal(rule(h, "News").enabled, false);
    assert.equal(
      rule(h, "News").conditions,
      before,
      "same condition objects (no rebuild)",
    );
    await h.ok("update_rule", { name: "Omega", enabled: true });
    assert.equal(rule(h, "Omega").enabled, true);
    assert.deepEqual(names(h), ["Alpha", "News", "Omega"]);
  });
});

test("update_rule renames a rule", async () => {
  await withMail({ world: ruleWorld(), env: SET }, async (h) => {
    const r = await h.ok("update_rule", { name: "Alpha", new_name: "First" });
    assert.equal(r.updated, "First");
    assert.deepEqual(names(h), ["First", "News", "Omega"]);
  });
});

test("update_rule refuses to rename to a name that is taken", async () => {
  await withMail({ world: ruleWorld(), env: SET }, async (h) => {
    const err = await h.fail("update_rule", {
      name: "Alpha",
      new_name: "News",
      enabled: false,
    });
    assert.match(err, /A rule named "News" already exists; pick another name/);
    assert.deepEqual(names(h), ["Alpha", "News", "Omega"]);
    assert.equal(rule(h, "Alpha").enabled, true, "nothing else changed either");
  });
});

test("update_rule changes only the given actions", async () => {
  await withMail({ world: ruleWorld(), env: SET }, async (h) => {
    decorateNews(h);
    await h.ok("update_rule", {
      name: "News",
      flag: "green",
      move_to: null,
      color: "none",
    });
    const r = rule(h, "News");
    assert.equal(r.markFlagIndex, 3);
    assert.equal(r.markFlagged, true);
    assert.equal(r.shouldMoveMessage, false, "move_to null stops moving");
    assert.equal(r.colorMessage, "none");
    assert.equal(r.markRead, true, "unchanged action kept");
    assert.equal(r.conditions.length, 2);
  });
});

test("update_rule flag=null stops flagging", async () => {
  await withMail({ world: ruleWorld(), env: SET }, async (h) => {
    decorateNews(h);
    await h.ok("update_rule", { name: "News", flag: null });
    assert.equal(rule(h, "News").markFlagged, false);
  });
});

test("update_rule with new conditions rebuilds the rule at the same position and keeps its actions", async () => {
  await withMail({ world: ruleWorld(), env: SET }, async (h) => {
    decorateNews(h);
    const r = await h.ok("update_rule", {
      name: "News",
      conditions: [
        { field: "subject", qualifier: "begins_with", value: "Deal" },
      ],
    });
    assert.equal(r.updated, "News");
    assert.equal(r.conditions, 1);
    assert.equal(r.position, 2);
    assert.match(r.note, /same position/);
    assert.deepEqual(
      names(h),
      ["Alpha", "News", "Omega"],
      "no temporary rule left, same order",
    );
    const nw = rule(h, "News");
    assert.deepEqual(
      nw.conditions.map((c) => [c.ruleType, c.qualifier, c.expression]),
      [["subject header", "begins with value", "Deal"]],
    );
    assert.equal(nw.moveMessage, h.world.mailbox("Personal", "Archive"));
    assert.equal(nw.shouldMoveMessage, true);
    assert.equal(nw.markFlagIndex, 5);
    assert.equal(nw.colorMessage, "yellow");
    assert.equal(nw.markRead, true);
    assert.equal(nw.allConditionsMustBeMet, false, "match any kept");
    assert.equal(nw.enabled, true);
  });
});

test("update_rule with new conditions keeps a disabled rule disabled unless enabled is given", async (t) => {
  await withMail({ world: ruleWorld(), env: SET }, async (h) => {
    await t.test("stays disabled", async () => {
      await h.ok("update_rule", {
        name: "Omega",
        conditions: [{ field: "to", value: "y" }],
      });
      assert.equal(rule(h, "Omega").enabled, false);
      assert.equal(rule(h, "Omega").conditions[0].ruleType, "to header");
    });
    await t.test("enabled override", async () => {
      await h.ok("update_rule", {
        name: "Omega",
        enabled: true,
        match: "any",
        conditions: [{ field: "cc", value: "z" }],
      });
      const r = rule(h, "Omega");
      assert.equal(r.enabled, true);
      assert.equal(r.allConditionsMustBeMet, false);
      assert.equal(r.conditions[0].ruleType, "cc header");
    });
    assert.deepEqual(names(h), ["Alpha", "News", "Omega"]);
  });
});

test("update_rule with new conditions and a new name", async () => {
  await withMail({ world: ruleWorld(), env: SET }, async (h) => {
    const r = await h.ok("update_rule", {
      name: "Alpha",
      new_name: "Alpha v2",
      conditions: [
        { field: "body", qualifier: "does_not_contain", value: "unsubscribe" },
      ],
    });
    assert.equal(r.updated, "Alpha v2");
    assert.deepEqual(names(h), ["Alpha v2", "News", "Omega"]);
    assert.equal(
      rule(h, "Alpha v2").conditions[0].qualifier,
      "does not contain value",
    );
  });
});

test("update_rule finds the rule case-insensitively and reports unknown names with the list", async (t) => {
  await withMail({ world: ruleWorld(), env: SET }, async (h) => {
    await t.test("case-insensitive", async () => {
      await h.ok("update_rule", { name: "news", enabled: false });
      assert.equal(rule(h, "News").enabled, false);
    });
    await t.test("unknown", async () => {
      const err = await h.fail("update_rule", { name: "Nope", enabled: false });
      assert.match(err, /Rule "Nope" not found\. Rules: Alpha, News, Omega/);
    });
  });
});

test("update_rule adding an auto-reply needs the send permission", async () => {
  await withMail({ world: ruleWorld(), env: SET }, async (h) => {
    const err = await h.fail("update_rule", {
      name: "News",
      reply_text: "Thanks!",
    });
    assert.match(err, /Not allowed: rules that reply mail/);
    assert.equal(rule(h, "News").replyText, "");
  });
});

// ---------------------------------------------------------------- delete_rule

test("delete_rule needs settings AND delete", async (t) => {
  for (const [env, shown] of [
    [SET, false],
    [SET_DEL, true],
  ])
    await t.test(env.APPLE_MAIL_PERMISSIONS, async () => {
      await withMail({ world: ruleWorld(), env }, async (h) => {
        assert.equal((await h.toolNames()).includes("delete_rule"), shown);
      });
    });
});

test("delete_rule deletes after the popup", async () => {
  await withMail({ world: ruleWorld(), env: SET_DEL }, async (h) => {
    const r = await h.ok("delete_rule", { name: "News" });
    assert.deepEqual(r, { deleted: true, name: "News" });
    assert.equal(h.popups[0], 'Delete the Mail rule "News"?');
    assert.deepEqual(names(h), ["Alpha", "Omega"]);
  });
});

test("delete_rule declined keeps the rule", async () => {
  await withMail(
    { world: ruleWorld(), env: SET_DEL, answer: "decline" },
    async (h) => {
      const r = await h.ok("delete_rule", { name: "News" });
      assert.deepEqual(r, { status: "cancelled_by_user" });
      assert.deepEqual(names(h), ["Alpha", "News", "Omega"]);
    },
  );
});

test("delete_rule of an unknown rule fails", async () => {
  await withMail({ world: ruleWorld(), env: SET_DEL }, async (h) => {
    const err = await h.fail("delete_rule", { name: "Missing" });
    assert.match(err, /Rule "Missing" not found/);
    assert.equal(h.world.rules.length, 3);
  });
});

test("delete_rule with two rules of the same name deletes one and says the other remains", async () => {
  const w = ruleWorld();
  w.rules.push({
    name: "News",
    conditions: [{ ruleType: "subject header", expression: "dup" }],
  });
  await withMail({ world: w, env: SET_DEL }, async (h) => {
    const r = await h.ok("delete_rule", { name: "News" });
    assert.equal(r.deleted, true);
    assert.match(r.note, /1 other rule\(s\) named "News" still exist/);
    assert.deepEqual(names(h), ["Alpha", "Omega", "News"]);
  });
});

// ---------------------------------------------------------------- list_rules

test("list_rules reports name, state, match, conditions and every action", async () => {
  await withMail({ world: ruleWorld(), env: SET }, async (h) => {
    const r = decorateNews(h);
    Object.assign(r, {
      copyMessage: h.world.mailbox(null, "Projects"),
      shouldCopyMessage: true,
      highlightTextUsingColor: true,
      deleteMessage: true,
      forwardMessage: "boss@work.example",
      forwardText: "FYI",
      redirectMessage: "team@work.example",
      replyText: "Got it",
      playSound: "Ping",
      runScript:
        "/Users/x/Library/Application Scripts/com.apple.mail/sort.scpt",
      stopEvaluatingRules: true,
    });
    const { rules } = await h.ok("list_rules", {});
    assert.deepEqual(
      rules.map((x) => x.name),
      ["Alpha", "News", "Omega"],
    );
    const news = rules[1];
    assert.equal(news.enabled, true);
    assert.equal(news.match, "any");
    assert.deepEqual(news.conditions, [
      { field: "from", qualifier: "contains", value: "news@shop.example" },
      {
        field: "header",
        qualifier: "contains",
        value: "shop",
        header: "List-Id",
      },
    ]);
    assert.deepEqual(news.actions, {
      move_to: { account: "Personal", mailbox: "Archive" },
      copy_to: { account: null, mailbox: "Projects" },
      mark_read: true,
      flag: "purple",
      delete: true,
      color: "yellow",
      color_text: true,
      forward_to: "boss@work.example",
      forward_text: "FYI",
      redirect_to: "team@work.example",
      reply_text: "Got it",
      play_sound: "Ping",
      run_script:
        "/Users/x/Library/Application Scripts/com.apple.mail/sort.scpt",
      stop_evaluating_rules: true,
    });
    assert.equal(rules[2].enabled, false);
    assert.deepEqual(rules[0].actions, {}, "a rule without actions");
  });
});

test("list_rules passes rule types it doesn't know through unchanged", async () => {
  const w = standardWorld({
    rules: [
      {
        name: "Dated",
        conditions: [
          {
            ruleType: "date received",
            qualifier: "greater than value",
            expression: "7",
          },
        ],
      },
    ],
  });
  await withMail({ world: w, env: SET }, async (h) => {
    const { rules } = await h.ok("list_rules", {});
    assert.deepEqual(rules[0].conditions, [
      { field: "date received", qualifier: "greater_than", value: "7" },
    ]);
  });
});
