# Changelog

## 1.0.2

Mail stays responsive: no more spinning wheel while the AI reads, searches or organizes mail.

- Email text (reading, previews, body search, replies, forwards, insights) comes from the raw message instead of Mail's rendered text. Rendering laid out every HTML email and its images on Mail's main thread: one Gmail inbox froze Mail for minutes.
- Body searches run in the server, newest first, and stop after 25 seconds with a note on how far they got and how to continue. Bulk changes with a body filter still check every email.
- Address limits (`APPLE_MAIL_ADDRESSES`) no longer freeze Mail: senders and recipients are checked first, the delivery header only for the few emails left, one at a time. Listing accounts went from 17 s to about 1 s with an address limit.
- Lists and searches read each mailbox's fields in one request each instead of several requests per email: 200 messages in about half a second instead of 10 s.
- Filters (unread, flags, dates, sender, subject…) are applied by the server to those lists. Mail's own filter re-runs on every read and takes minutes on a 20,000-message mailbox; it is now only a fallback for small mailboxes that change while being read.
- Big mailboxes (over 2,000 messages) under an address limit: emails are checked one by one, only as far as a page needs. Totals that would need checking thousands of emails are left out, and such counts are `null` (unknown), instead of freezing Mail.
- Gmail labels: each email is listed once by its id (the same in every label), so big label mailboxes don't need the slow Message-ID list.
- Emails over 5 MB (big attachments) aren't sent over whole to read their text: Mail gives the text; `get_message` returns no HTML for them, with a note.
- `list_messages` sorts mailboxes over 3,000 messages newest first too, like smaller ones.
- Bulk selections (`where`) look messages up only when a per-message filter or the sample needs them.
- A rename the server undoes a few seconds later is reported on every account (seen with Gmail), not only Outlook.
- When Mail doesn't answer, the error says so instead of reporting "no results" or "account not available", and work stops instead of being retried per email.
- `scripts/bench.mjs` measures, against the real Mail, how long typical requests take and how long Mail's window freezes.

## 1.0.1

- Saved attachments and exports get file names of at most 200 bytes, so very long non-English or emoji names also save on network shares and external drives, and a shortened name keeps its extension.
- The test suite runs on Node 20, 22 and 24, on macOS and Linux.

## 1.0.0

First public release.

- 47 tools for Apple Mail: reading, searching, insights, export, organizing, folders, writing (Markdown → formatted mail), replies, forwards, drafts, sending, deleting, rules, signatures, Mail settings and account settings (including IMAP and POP options). Plus 5 prompts.
- Built only on Mail's scripting interface. What Mail doesn't offer to scripts (deleting folders, erasing Trash, applying rules to existing mail, Send Later) is listed under Known limitations in the README.
- Safe by default: read, organize and draft. Sending, deleting, settings and raw scripts are opt-in.
- Per-project limits by account, email address (including Bcc and catch-all mail), folder and recipient. Fail-closed configuration: typos stop the server, and empty values mean the default.
- Confirmation popups (MCP elicitation) before sends and deletes. Each answer is signed and only valid for exactly what was shown. Apps without popups get drafts instead of sends.
- Tested end to end on real Gmail, Outlook.com and iCloud accounts:
  - Gmail labels are counted once, archive goes to All Mail, and deletes remove every copy.
  - When Outlook's servers undo a move or rename, the server reports it instead of claiming success.
  - iCloud Hide My Email senders are decoded.
- Every email is written in a compose window that closes as soon as it's saved or sent; nothing stays open on screen.
- Audit log of every change (never message content), file allow-lists and a secret deny-list for attachments and exports.
- Replies, reply-all and recipient checks use each person's real address. An address written inside a display name (`"boss@example.com" <someone@else.example>`) never becomes a recipient.
- Account settings are checked against the account type: IMAP-only and POP-only settings are refused with a clear reason, and the result names the fields exactly as they were passed.
- MCP protocol 2026-07-28 via the official v2 SDK; older clients are served automatically.
- If Mail gets stuck (for example behind a dialog), the server notices after one timeout and answers within seconds with a clear message, instead of waiting minutes per call.
- Packaging: npm (`npx -y @san-kit/apple-mail-mcp`), a Claude Desktop extension (`.mcpb`, needs nothing installed) and a Claude Code plugin.
