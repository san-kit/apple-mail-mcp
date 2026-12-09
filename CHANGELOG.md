# Changelog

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
