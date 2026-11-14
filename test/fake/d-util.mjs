// Shared helpers for the d-*.test.mjs files (changing things in the simulated Mail).
import { setExecutor } from "../../dist/osa.js";
import { start } from "../helpers/harness.mjs";

/** Start a server, run fn(h), always close it. */
export async function withMail(opts, fn) {
  const h = await start(opts);
  try {
    return await fn(h);
  } finally {
    await h.close();
  }
}

/**
 * Wrap the simulated Mail's runner: before(language, script, args, h) runs before each
 * script (to change the world between two scripts of one tool call, as a server sync would).
 */
export function intercept(h, before) {
  const run = h.mail.run;
  setExecutor(async (language, script, args, ms) => {
    await before(language, script, args, h);
    return run(language, script, args, ms);
  });
}

/** A world message → the ref list/search tools would return for it. */
export function refOf(m) {
  return {
    account: m.mailbox.account ? m.mailbox.account.name : null,
    mailbox: m.mailbox.path(),
    id: m.id,
  };
}

/** Ref of the (first) message with this subject in the world. */
export function refBy(h, subject, i = 0) {
  const m = h.world.find(subject)[i];
  if (!m) throw new Error(`no message "${subject}" in the world`);
  return refOf(m);
}

/** Subjects in a mailbox of the world (account null = On My Mac). */
export function subjects(h, account, path) {
  const mb = h.world.mailbox(account, path);
  if (!mb) throw new Error(`no mailbox ${account ?? "On My Mac"} › ${path}`);
  return mb.messages.map((m) => m.subject);
}

/** Where (account › path) the messages with this subject are now. */
export function placesOf(h, subject) {
  return h.world
    .find(subject)
    .map(
      (m) =>
        `${m.mailbox.account ? m.mailbox.account.name : "On My Mac"} › ${m.mailbox.path()}`,
    )
    .sort();
}

/** Mail commands received with this name. */
export function callsOf(h, cmd) {
  return h.world.calls.filter((c) => c.cmd === cmd);
}

export const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
