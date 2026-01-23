import { applescript, jxa, openUrl } from "./osa.js";

// Mail's viewer only accepts lists of mailboxes from AppleScript (JXA arrays
// fail with "Can't convert types"). Setting *selected messages* is broken on
// current macOS (it selects the neighbouring row), so messages are shown via
// message:// links and bulk actions select whole mailboxes instead.
const SELECT_MAILBOX = `on run argv
  set acctName to item 1 of argv
  set mbPath to item 2 of argv
  tell application "Mail"
    if acctName is "" then
      set mb to mailbox mbPath
    else
      set mb to mailbox mbPath of account acctName
    end if
    if (count of message viewers) is 0 then make new message viewer
    set selected mailboxes of message viewer 1 to {mb}
    delay 0.5
    activate
  end tell
end run`;

/** Select a mailbox in Mail's front viewer and verify that exactly it is selected. */
export async function selectInViewer(
  account: string | null | undefined,
  mailbox: string,
): Promise<{ account: string | null; path: string }> {
  const r = await jxa<{ account: string | null; path: string }>(
    `var r = resolveMailbox(args.account, args.mailbox);
if (r.unified) fail('Pick a concrete mailbox (with account), not a unified one.');
return { account: r.account, path: r.path };`,
    { account: account ?? null, mailbox },
  );
  await applescript(SELECT_MAILBOX, [r.account ?? "", r.path]);
  const sel = await jxa<Array<{ account: string | null; path: string }>>(
    `if (!Mail.messageViewers.length) return [];
return safe(function () { return Mail.messageViewers[0].selectedMailboxes(); }, []).map(function (mb) { var a = mbAccountName(mb); return { account: a, path: mailboxPath(mb, a !== null) }; });`,
  );
  if (
    sel.length !== 1 ||
    sel[0].path !== r.path ||
    sel[0].account !== r.account
  )
    throw new Error(
      `Mail did not select ${r.account ?? "On My Mac"} › ${r.path}; aborting for safety.`,
    );
  return r;
}

/** Open messages in their own Mail windows via message://<Message-ID> links. */
export async function openMessages(refs: unknown[]): Promise<number> {
  const ids = await jxa<string[]>(
    `return args.refs.map(function (ref) { return String(getMsg(ref).m.messageId() || ''); });`,
    { refs },
  );
  let opened = 0;
  for (const mid of ids) {
    if (!mid) continue;
    const url = `message://%3C${encodeURIComponent(mid.replace(/^<|>$/g, ""))}%3E`;
    await openUrl(url);
    opened++;
  }
  return opened;
}
