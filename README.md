# Apple Mail MCP

An [MCP](https://modelcontextprotocol.io) server that lets AI apps work with **Apple Mail on your Mac**: Claude Code, Claude Desktop, Cursor (Grok Build), OpenCode, VS Code with GitHub Copilot, Windsurf (Devin Desktop), Zed, Codex, Gemini CLI, or any other MCP client.

It works with every account you have set up in Mail (iCloud, including custom domains, Gmail, Exchange, Outlook, Yahoo, IMAP) and with your local "On My Mac" folders. It talks to Mail directly on your Mac. No passwords, no cloud service, no extra mail connector.

- **47 tools.** Read, search, organize, write (Markdown becomes formatted email), reply, forward, send, drafts, rules, signatures, insights and export.
- **5 ready-made prompts.** Inbox triage, draft a reply, daily digest, follow-ups and newsletter cleanup.
- **Safe by default.** Out of the box it can read, organize and write drafts. Sending, deleting and changing settings stay off until you turn them on.
- **Limits per project.** Restrict a project to certain email addresses, accounts or folders, or make it read-only.
- **You stay in control.** Every send and every delete waits for your Yes in a confirmation popup, and every change is written to an audit log.
- **Tested for real.** Over 2,000 automated tests, plus end-to-end runs on real Gmail, Outlook and iCloud accounts.

## Contents

- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Set it up in your AI app](#set-it-up-in-your-ai-app)
- [macOS permissions](#macos-permissions)
- [Configuration](#configuration)
- [Example setups](#example-setups)
- [Address limits explained](#address-limits-explained)
- [Account types: Gmail, Outlook, iCloud](#account-types-gmail-outlook-icloud)
- [Tools](#tools)
- [Prompts](#prompts)
- [Confirmation popups](#confirmation-popups)
- [Will Mail pop up on screen?](#will-mail-pop-up-on-screen)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)
- [Development](#development)
- [License](#license)

## Requirements

- **A Mac** with **Apple Mail** set up with at least one account. Tested on macOS 27.
- **Node.js 20 or newer.** Check with `node --version`. To install it, run `brew install node`, or download it from [nodejs.org](https://nodejs.org).
- **An MCP client**, meaning an AI app that supports MCP servers (see the list above).

## Quick start

1. Add the server to your AI app. For most apps this is the entry (exact steps per app are [below](#set-it-up-in-your-ai-app)):

   ```json
   {
     "mcpServers": {
       "apple-mail": {
         "command": "npx",
         "args": ["-y", "@san-kit/apple-mail-mcp"]
       }
     }
   }
   ```

2. Restart or reload the AI app.
3. Ask something like _"What's new in my inbox?"_ The first time, macOS asks whether your AI app may control Mail. Click **Allow** (see [macOS permissions](#macos-permissions)).

That's it. With no settings, the AI can read, search and organize mail and save drafts. It can't send or delete anything until you allow it (see [Configuration](#configuration)).

**One-click options:**
- **Claude Desktop:** install the extension file. It runs on Claude's built-in Node.js, so you don't install anything else (see [Claude Desktop](#claude-desktop)).
- **Claude Code:** install the plugin (see [Claude Code](#claude-code)).

> `npx -y @san-kit/apple-mail-mcp` downloads the server the first time and then runs it from the npm cache. To pin a version, use `@san-kit/apple-mail-mcp@1.0.1`.

## Set it up in your AI app

Every app needs the same three things:

| What                             | Value                                                        |
| -------------------------------- | ------------------------------------------------------------ |
| Command                          | `npx`                                                        |
| Arguments                        | `-y`, `@san-kit/apple-mail-mcp`                              |
| Environment variables (optional) | `APPLE_MAIL_*` settings, see [Configuration](#configuration) |

Most apps let you configure the server **globally** (every project) and **per project** (one folder). A project entry with the same name replaces the global one in that project. That's how you give one project different limits, for example read-only or a single email address. The examples below use two settings, `APPLE_MAIL_PERMISSIONS=organize,draft` and `APPLE_MAIL_ACCOUNTS=Work`. Change or remove them as you like.

| App                                                  | Global config                      | Project config           | Confirmation popups |
| ---------------------------------------------------- | ---------------------------------- | ------------------------ | ------------------- |
| [OpenCode](#opencode)                                | `~/.config/opencode/opencode.json` | `opencode.json`          | ✅                  |
| [Claude Code](#claude-code)                          | `claude mcp add --scope user`      | `.mcp.json`              | ✅                  |
| [Claude Desktop](#claude-desktop)                    | `claude_desktop_config.json`       | —                        | not confirmed       |
| [Cursor / Grok Build](#cursor--grok-build)           | `~/.cursor/mcp.json`               | `.cursor/mcp.json`       | ✅                  |
| [VS Code (GitHub Copilot)](#vs-code-github-copilot)  | `~/.copilot/mcp-config.json`       | `.mcp.json`              | ✅                  |
| [Windsurf / Devin Desktop](#windsurf--devin-desktop) | `~/.config/devin/mcp_config.json`  | `.devin/mcp_config.json` | not confirmed       |
| [Zed](#zed)                                          | `settings.json`                    | `.zed/settings.json`     | ❌                  |
| [Codex CLI](#openai-codex-cli)                       | `~/.codex/config.toml`             | `.codex/config.toml`     | ✅                  |
| [Gemini CLI](#gemini-cli)                            | `~/.gemini/settings.json`          | `.gemini/settings.json`  | ❌                  |

Without popups, sending and deleting still work safely, just differently. See [Confirmation popups](#confirmation-popups).

> [!IMPORTANT]
> **Apps you open from the Dock may not find `npx` or `node`.** This affects Claude Desktop, Cursor, VS Code, Devin Desktop, Zed and JetBrains. These apps don't get your terminal's `PATH`, so the server fails with `spawn npx ENOENT` or `env: node: No such file or directory`. Using the full path to `npx` isn't enough on its own, because `npx` itself needs `node`. Fix it in two parts:
>
> - use the full path as the command: `which npx` prints it;
> - add `PATH` to the environment variables, containing the folder `which node` is in:
>
> ```json
> "command": "/opt/homebrew/bin/npx",
> "args": ["-y", "@san-kit/apple-mail-mcp"],
> "env": { "PATH": "/opt/homebrew/bin:/usr/bin:/bin" }
> ```
>
> `/opt/homebrew/bin` is Homebrew on Apple silicon. Use `/usr/local/bin` on Intel Macs, or `~/.nvm/versions/node/<version>/bin` with nvm (written out in full). Command-line tools (Claude Code, Codex, Gemini CLI, OpenCode) use your shell's `PATH` and don't need this.

### OpenCode

Add it with one command. Without `--global`, it goes into the current project's config:

```bash
opencode mcp add apple-mail --global \
  --env APPLE_MAIL_PERMISSIONS=organize,draft \
  --env APPLE_MAIL_ACCOUNTS=Work \
  -- npx -y @san-kit/apple-mail-mcp
```

Or edit the config yourself. **Global:** `~/.config/opencode/opencode.json` (or `.jsonc`). **Project:** `opencode.json` (or `.jsonc`) in the project folder, or `.opencode/opencode.json`.

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "apple-mail": {
        "type": "local",
        "command": ["npx", "-y", "@san-kit/apple-mail-mcp"],
        "environment": {
          "APPLE_MAIL_PERMISSIONS": "organize,draft",
          "APPLE_MAIL_ACCOUNTS": "Work",
        },
      },
    },
  },
}
```

- A project entry named `apple-mail` replaces the whole global entry. Settings aren't merged, so repeat every setting you want in the project.
- Values can use your environment as `"{env:NAME}"`.
- OpenCode 1.x puts servers directly under `"mcp"`, without `"servers"`.
- Restart OpenCode after editing.

### Claude Code

**As a plugin** (Claude Code 2.1.275 or later). In a terminal:

```bash
claude plugin install apple-mail --marketplace san-kit/apple-mail-mcp
```

Or inside Claude Code, in two steps:

```
/plugin marketplace add san-kit/apple-mail-mcp
/plugin install apple-mail@apple-mail-mcp
```

To install from a local copy, use its path instead of `san-kit/apple-mail-mcp`. The plugin has four optional settings: `permissions`, `accounts`, `addresses` and `confirm`. Empty means the safe defaults. Set them while installing with `--config permissions=organize,draft`, or later: `claude plugin configure apple-mail` shows them.

**Or add it with one command.** Put the name first, then the `--env` pairs, then `--`:

```bash
claude mcp add apple-mail --scope user \
  --env APPLE_MAIL_PERMISSIONS=organize,draft \
  --env APPLE_MAIL_ACCOUNTS=Work \
  -- npx -y @san-kit/apple-mail-mcp
```

| `--scope`         | Applies to                                 | Stored in                              |
| ----------------- | ------------------------------------------ | -------------------------------------- |
| `user`            | all your projects                          | `~/.claude.json`                       |
| `local` (default) | the current project, just for you          | `~/.claude.json`, under that project   |
| `project`         | the current project, shared with your team | `.mcp.json` in the project (commit it) |

`--scope project` writes this `.mcp.json`, which you can also create by hand:

```json
{
  "mcpServers": {
    "apple-mail": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@san-kit/apple-mail-mcp"],
      "env": {
        "APPLE_MAIL_PERMISSIONS": "organize,draft",
        "APPLE_MAIL_ACCOUNTS": "Work"
      }
    }
  }
}
```

- **Precedence.** When the same name exists in several scopes, `local` beats `project`, which beats `user`. The winning entry is used as a whole.
- **Variables.** Values can use `${VAR}` or `${VAR:-default}`.
- **Approval.** Claude Code asks you to approve servers from a project's `.mcp.json`.
- **Checking.** Check the server with `claude mcp list`, or `/mcp` inside Claude Code.

### Claude Desktop

**Easiest: the extension.**
1. Get the extension file `apple-mail-mcp-<version>.mcpb`: download it from the [Releases page](https://github.com/san-kit/apple-mail-mcp/releases), or build it from a copy of the source with `npm install && node scripts/build-mcpb.mjs` (it's written to `build/`).
2. Double-click it to open Claude's install dialog. Or go to **Settings → Desktop app → Manage** (next to Extensions) **→ Advanced settings → Install Extension…** and choose the file. In the older Settings layout: **Settings → Extensions → Advanced settings → Install Extension…**
3. Set the options in the form that appears. Leave them empty for the safe defaults.

The extension runs on Claude's own built-in Node.js, so nothing else needs to be installed, and there are no `PATH` problems.

**Or by hand.** Edit `~/Library/Application Support/Claude/claude_desktop_config.json` (in the older Settings layout: **Claude → Settings → Developer → Edit Config** opens it). Add:

```json
{
  "mcpServers": {
    "apple-mail": {
      "command": "/opt/homebrew/bin/npx",
      "args": ["-y", "@san-kit/apple-mail-mcp"],
      "env": {
        "PATH": "/opt/homebrew/bin:/usr/bin:/bin",
        "APPLE_MAIL_PERMISSIONS": "organize,draft",
        "APPLE_MAIL_ACCOUNTS": "Work"
      }
    }
  }
}
```

- **Paths.** Adjust both paths to your Mac (see the note on Dock apps above).
- **Restart.** Quit Claude completely (⌘Q) and open it again.
- **Logs.** They're in `~/Library/Logs/Claude/mcp-server-apple-mail.log`.
- **Different limits.** Claude Desktop has no per-project config. Add a second entry under another name, for example `apple-mail-readonly`.
- **Popups.** Whether it shows confirmation popups for local servers isn't confirmed. Ask Claude to run `get_access_policy` and look at `client_supports_popups`.

### Cursor / Grok Build

Cursor was renamed **Grok Build** on November 30, 2026. It still uses the same files. **Global:** `~/.cursor/mcp.json`. **Project:** `.cursor/mcp.json` in the project folder.

```json
{
  "mcpServers": {
    "apple-mail": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@san-kit/apple-mail-mcp"],
      "env": {
        "APPLE_MAIL_PERMISSIONS": "organize,draft",
        "APPLE_MAIL_ACCOUNTS": "Work"
      }
    }
  }
}
```

- **Variables.** Values can use `${env:NAME}`, `${userHome}` and `${workspaceFolder}`.
- **Restart.** Restart the app after editing.
- **PATH.** If the server doesn't start, see the note on Dock apps above.

### VS Code (GitHub Copilot)

Copilot reads the same `mcpServers` format as the other apps. **Global:** `~/.copilot/mcp-config.json`, which Copilot CLI shares. **Project:** `.mcp.json` in the workspace folder.

```json
{
  "mcpServers": {
    "apple-mail": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@san-kit/apple-mail-mcp"],
      "env": {
        "APPLE_MAIL_PERMISSIONS": "organize,draft",
        "APPLE_MAIL_ACCOUNTS": "Work"
      }
    }
  }
}
```

Or add it from the Command Palette: **Chat: Open Customizations → MCP Servers → Add Server**. With Copilot CLI, run:

```bash
copilot mcp add apple-mail --env APPLE_MAIL_PERMISSIONS=organize,draft -- npx -y @san-kit/apple-mail-mcp
```

- **Precedence.** Project definitions win over the global file.
- **Workspace Trust.** A project `.mcp.json` only loads in a trusted workspace.
- **Variables.** Values can use `${NAME}` or `${NAME:-default}`.
- **The older format.** `.vscode/mcp.json` with `"servers"` belongs to the deprecated Local harness (to be removed in February 2027). Use the files above for new setups.

### Windsurf / Devin Desktop

Windsurf was renamed **Devin Desktop** on June 2, 2026. **Global:** `~/.config/devin/mcp_config.json`. **Project:** `.devin/mcp_config.json`, or `.devin/mcp_config.local.json` for an entry you don't commit. An existing Windsurf file (`~/.codeium/windsurf/mcp_config.json`) is imported by Devin Local and Devin CLI.

```json
{
  "mcpServers": {
    "apple-mail": {
      "command": "npx",
      "args": ["-y", "@san-kit/apple-mail-mcp"],
      "env": {
        "APPLE_MAIL_PERMISSIONS": "organize,draft",
        "APPLE_MAIL_ACCOUNTS": "Work"
      }
    }
  }
}
```

Or run:

```bash
devin mcp add -s user -e APPLE_MAIL_PERMISSIONS=organize,draft apple-mail -- npx -y @san-kit/apple-mail-mcp
```

### Zed

**Global:** Zed's settings file (**zed: open settings file**). **Project:** `.zed/settings.json`. Or use **Settings → AI → MCP Servers → Add Server**.

```json
{
  "context_servers": {
    "apple-mail": {
      "command": "npx",
      "args": ["-y", "@san-kit/apple-mail-mcp"],
      "env": {
        "APPLE_MAIL_PERMISSIONS": "organize,draft",
        "APPLE_MAIL_ACCOUNTS": "Work"
      }
    }
  }
}
```

- **Trust.** Servers from `.zed/settings.json` only start after you trust the folder.
- **No popups.** Zed doesn't show confirmation popups, so sends are saved as drafts and deletes are refused unless you change [`APPLE_MAIL_CONFIRM`](#apple_mail_confirm).

### OpenAI Codex CLI

Add it with one command:

```bash
codex mcp add apple-mail \
  --env APPLE_MAIL_PERMISSIONS=organize,draft \
  --env APPLE_MAIL_ACCOUNTS=Work \
  -- npx -y @san-kit/apple-mail-mcp
```

Or edit the config yourself. **Global:** `~/.codex/config.toml`, which the ChatGPT app and the IDE extension share. **Project:** `.codex/config.toml`, used in trusted projects only.

```toml
[mcp_servers.apple-mail]
command = "npx"
args = ["-y", "@san-kit/apple-mail-mcp"]
tool_timeout_sec = 600

[mcp_servers.apple-mail.env]
APPLE_MAIL_PERMISSIONS = "organize,draft"
APPLE_MAIL_ACCOUNTS = "Work"
```

- **Timeout.** Codex stops a tool after 60 seconds by default. `tool_timeout_sec = 600` gives big searches and exports, and the time you take to answer a confirmation popup, enough room.
- **Popups.** They appear in the terminal interface. With `approval_policy = "never"`, or a granular policy with `mcp_elicitations = false`, Codex rejects them automatically, so sends become drafts.
- **Checking.** Check the server with `/mcp`.

### Gemini CLI

**Global:** `~/.gemini/settings.json`. **Project:** `.gemini/settings.json`; project settings win over global ones.

```json
{
  "mcpServers": {
    "apple-mail": {
      "command": "npx",
      "args": ["-y", "@san-kit/apple-mail-mcp"],
      "env": {
        "APPLE_MAIL_PERMISSIONS": "organize,draft",
        "APPLE_MAIL_ACCOUNTS": "Work"
      }
    }
  }
}
```

- **Checking.** Check the server with `gemini mcp list`.
- **No popups.** Gemini CLI doesn't show confirmation popups, so sends are saved as drafts and deletes are refused unless you change [`APPLE_MAIL_CONFIRM`](#apple_mail_confirm).

### More apps

All of these accept a local stdio server. Most use the same `mcpServers` JSON as Cursor, with `command`, `args` and `env`. Where an app differs, the table says how.

| App | Where to add it | Format / notes |
| --- | --- | --- |
| **ChatGPT desktop app** (macOS) | Settings → MCP servers → Add server → STDIO | Shares `~/.codex/config.toml` with Codex: use the [Codex](#openai-codex-cli) snippet |
| **GitHub Copilot CLI** | `~/.copilot/mcp-config.json`; project `.mcp.json` or `.github/mcp.json` | `mcpServers`; `copilot mcp add apple-mail --env APPLE_MAIL_PERMISSIONS=organize,draft -- npx -y @san-kit/apple-mail-mcp` |
| **Antigravity** (Google: CLI, IDE, app) | `~/.gemini/config/mcp_config.json`; workspace `.agents/mcp_config.json` | `mcpServers`; or `agy mcp add -e APPLE_MAIL_PERMISSIONS=organize,draft apple-mail -- npx -y @san-kit/apple-mail-mcp` |
| **Goose** | `~/.config/goose/config.yaml`, or `goose configure` → Add Extension → Command-line Extension | YAML: `extensions: { apple-mail: { name: apple-mail, type: stdio, cmd: npx, args: ["-y", "@san-kit/apple-mail-mcp"], envs: { APPLE_MAIL_PERMISSIONS: "organize,draft" }, enabled: true } }` |
| **Amp** | `~/.config/amp/settings.json`; workspace `.amp/settings.json` | Key `"amp.mcpServers"`, same shape inside. Run `amp mcp approve apple-mail` for workspace servers |
| **Kiro** (IDE and CLI) | `~/.kiro/settings/mcp.json`; workspace `.kiro/settings/mcp.json` | `mcpServers`. Put env values in the JSON (the CLI's `--env` splits values at commas) |
| **Kilo Code** | `~/.config/kilo/kilo.jsonc`; project `kilo.jsonc` or `.kilo/kilo.jsonc`; in VS Code: Settings → MCP → Add Server → Local (stdio) | OpenCode style: `"mcp": { "apple-mail": { "type": "local", "command": ["npx", "-y", "@san-kit/apple-mail-mcp"], "environment": { … } } }` |
| **Continue** | Workspace `.continue/mcpServers/apple-mail.yaml` (a Claude/Cursor JSON file also works there) | YAML with top-level `name`, `version`, `schema: v1`, then an `mcpServers:` list with `name`, `type: stdio`, `command`, `args`, `env`; agent mode only |
| **Warp** | Settings → Agents → MCP servers → + Add (paste JSON); `~/.warp/.mcp.json` or project `.warp/.mcp.json` | `mcpServers`; can also read the Claude Code (`~/.claude.json`, `.mcp.json`) and Codex (`~/.codex/config.toml`) configs once that provider's toggle is on |
| **LM Studio** | Program tab → Install → Edit mcp.json | `mcpServers` |
| **Raycast AI** | Run the **Install MCP Server** command | Form: Transport stdio, Command `npx`, Arguments `-y @san-kit/apple-mail-mcp`, Environment `APPLE_MAIL_PERMISSIONS=organize,draft` |
| **BoltAI** | Settings → MCP Servers, or `~/.boltai/mcp.json` (can import from Cursor/Claude Desktop) | `mcpServers`; add npx's folder under PATH Entries if needed |
| **Qwen Code** | `~/.qwen/settings.json`; project `.qwen/settings.json` | `mcpServers`; or `qwen mcp add -s user apple-mail -e APPLE_MAIL_PERMISSIONS=organize,draft npx -y @san-kit/apple-mail-mcp` |
| **Kimi Code CLI** | `~/.kimi/mcp.json` | `mcpServers`; or `kimi mcp add --transport stdio apple-mail -- npx -y @san-kit/apple-mail-mcp` (env in the JSON) |
| **Crush** (Charm) | `~/.config/crush/crushrc` or project `.crushrc` / `crushrc`; legacy `crush.json` / `.crush.json` (still read) | Legacy JSON: `"mcp": { "apple-mail": { "type": "stdio", "command": "npx", "args": ["-y", "@san-kit/apple-mail-mcp"], "env": { … } } }` |
| **Augment / Auggie CLI** | `~/.augment/settings.json`; project `.augment/settings.json` | `mcpServers`; or `auggie mcp add apple-mail --command npx --args "-y @san-kit/apple-mail-mcp" --env APPLE_MAIL_PERMISSIONS=organize,draft` |
| **Grok Build TUI** | `~/.grok/config.toml`; project `.grok/config.toml` (also reads `~/.cursor/mcp.json`, `.mcp.json`) | TOML like Codex; or `grok mcp add apple-mail -- npx -y @san-kit/apple-mail-mcp` (env in the TOML) |
| **Devin CLI** | `~/.config/devin/mcp_config.json`; project `.devin/mcp_config.json` | `mcpServers`; or `devin mcp add -s user apple-mail -- npx -y @san-kit/apple-mail-mcp` |
| **Cline** | MCP Servers icon → Configure tab → Configure MCP Servers; CLI: `~/.cline/data/settings/cline_mcp_settings.json` | `mcpServers`; can't show popups |
| **JetBrains AI Assistant** | Settings → Tools → AI Assistant → Model Context Protocol (MCP), or **Import from Claude** | `mcpServers` |

**Any other client.** The server speaks MCP over **stdio**, in both the current protocol (2026-07-28) and earlier versions. Point your client at `npx -y @san-kit/apple-mail-mcp`, or at `node /absolute/path/to/apple-mail-mcp/dist/index.js` for a local copy, and pass settings as environment variables. If your client can't set environment variables, use flags. Every setting works as a flag with the same name:

```json
"args": ["-y", "@san-kit/apple-mail-mcp", "--permissions=organize,draft", "--accounts=Work"]
```

Remote or cloud agents can't use it, because it must run on the Mac where Mail is. That includes Amp's remote runners, hosted Cursor/Grok agents and ChatGPT on the web.

### Run from source instead of npm

```bash
git clone https://github.com/san-kit/apple-mail-mcp.git
cd apple-mail-mcp
npm install          # installs dependencies and builds dist/
```

Then use `node` as the command, with the full path to `dist/index.js`. With the full path to `node` too, this works from Dock apps without any `PATH` setting:

```json
{
  "mcpServers": {
    "apple-mail": {
      "command": "/opt/homebrew/bin/node",
      "args": ["/Users/you/code/apple-mail-mcp/dist/index.js"]
    }
  }
}
```

After pulling updates, run `npm install` again to rebuild.
## macOS permissions

**Automation (required).** The first time the server talks to Mail, macOS asks:

> "Cursor" wants access to control "Mail".

It names whichever app started the server: your terminal (Terminal, iTerm, Ghostty…) for command-line tools like Claude Code, Codex or OpenCode, or the app itself for Cursor, VS Code, Claude Desktop and so on. Click **Allow**.

If you clicked **Don't Allow**, open **System Settings → Privacy & Security → Automation**, find that app, and turn on **Mail**. If the app isn't listed, run `tccutil reset AppleEvents` in a terminal. That resets the choice for every app, so macOS asks again.

**Not needed:** Full Disk Access, your mail passwords, or any app-specific password. The server never reads Mail's files or your Keychain. Everything goes through Mail's own scripting interface.

If Mail isn't running, the server starts it hidden in the background.

## Configuration

All settings are **environment variables**. Every setting is optional. Leave everything out to get the safe defaults.

| Setting                                                           | Default                                              | In short                               |
| ----------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------- |
| [`APPLE_MAIL_READ_ONLY`](#apple_mail_read_only)                   | `false`                                              | `true` = only read and search          |
| [`APPLE_MAIL_PERMISSIONS`](#apple_mail_permissions)               | `organize,draft`                                     | What it may do besides reading         |
| [`APPLE_MAIL_ACCOUNTS`](#apple_mail_accounts)                     | all accounts                                         | Only these accounts                    |
| [`APPLE_MAIL_ADDRESSES`](#apple_mail_addresses)                   | all addresses                                        | Only mail to/from these addresses      |
| [`APPLE_MAIL_MAILBOXES`](#apple_mail_mailboxes)                   | all mailboxes                                        | Only these folders                     |
| [`APPLE_MAIL_ALLOWED_RECIPIENTS`](#apple_mail_allowed_recipients) | anyone                                               | Only send to these addresses           |
| [`APPLE_MAIL_CONFIRM`](#apple_mail_confirm)                       | `send,delete`                                        | Which actions need your Yes in a popup |
| [`APPLE_MAIL_ATTACHMENT_DIRS`](#apple_mail_attachment_dirs)       | Downloads, Documents, Desktop, iCloud Drive, project | Where attachments may come from        |
| [`APPLE_MAIL_OUTPUT_DIRS`](#apple_mail_output_dirs)               | Downloads, project, temp                             | Where files may be saved               |
| [`APPLE_MAIL_MAX_BULK`](#apple_mail_max_bulk)                     | `100`                                                | Most messages one call may change      |
| [`APPLE_MAIL_AUDIT_LOG`](#apple_mail_audit_log)                   | `~/Library/Logs/apple-mail-mcp/audit.log`            | Log of every change                    |
| [`APPLE_MAIL_DISABLED_TOOLS`](#apple_mail_disabled_tools)         | none                                                 | Tools to hide                          |
| [`APPLE_MAIL_TIMEOUT_MS`](#apple_mail_timeout_ms)                 | `180000`                                             | Time limit per Mail call               |
| [`APPLE_MAIL_MAX_RESPONSE_CHARS`](#apple_mail_max_response_chars) | `60000`                                              | Size limit per tool answer             |

### How values are written

- **Lists** are separated by commas or new lines: `Work, Personal`. Spaces around items are ignored. Write `\,` for a comma inside an item.
- **True/false** values accept `true`/`false`, `1`/`0`, `yes`/`no` and `on`/`off`.
- **Paths** must be absolute or start with `~/`.
- **Names** of permissions, accounts and addresses are case-insensitive.
- **Empty means default.** A setting left empty, or containing only spaces, counts as not set, so its default applies. Settings forms in AI apps send empty values for blank fields, and a blank field never switches off a safety feature. To turn confirmations or the audit log off, write `none` or `off` explicitly.
- **Flags** work too. Every setting has a flag with the same name, e.g. `--read-only`, `--permissions=send`, `--addresses=me@example.com`. Flags win over environment variables.
- **Fail-closed.** A misspelled or unknown `APPLE_MAIL_*` setting, or an invalid value, stops the server with an error message, so a typo can never quietly give more access than you meant. Your AI app shows the server as failed, and its MCP log contains the exact message.

### `APPLE_MAIL_READ_ONLY`

`true` means the AI can only read: list, search, read, export and save attachments. Nothing in Mail can be changed, written, sent or deleted. This setting wins over `APPLE_MAIL_PERMISSIONS`. If you set both, permissions are ignored and the server logs a warning.

```
APPLE_MAIL_READ_ONLY=true
```

### `APPLE_MAIL_PERMISSIONS`

What the AI may do besides reading, as a comma-separated list. **Default: `organize,draft`.** Reading is always allowed. An empty value means the default.

| Permission         | Allows                                                                                                                                    | Tools it adds                                                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `organize`         | Mark read/unread, flag, color, move, copy, archive, junk, create and rename folders, show things in Mail                                  | `update_messages`, `move_messages`, `copy_messages`, `archive_messages`, `set_junk`, `create_mailbox`, `rename_mailbox`, `show_in_mail`                            |
| `draft`            | Write emails, replies and forwards and save them to Drafts, or open them in a compose window. Never sends. (Aliases: `drafts`, `compose`) | `compose_message`, `reply_message`, `forward_message`, `redirect_message`, `update_outgoing_message`, `send_draft`                                                 |
| `send`             | Send email. **Includes `draft`.** Each send needs your confirmation (see [`APPLE_MAIL_CONFIRM`](#apple_mail_confirm))                     | adds `action: "send"` to the writing tools                                                                                                                         |
| `delete`           | Move messages to Trash, empty mailboxes into Trash                                                                                 | `delete_messages`, `empty_mailbox`                                                                                                               |
| `settings`         | Mail preferences, account settings, rules, signatures, importing mailboxes. These affect every account                                    | `update_settings`, `update_account`, `create_rule`, `update_rule`, `save_signature`, `import_mailbox` (+ `delete_rule`, `delete_signature` together with `delete`) |
| `all`              | `organize`, `draft`, `send`, `delete` and `settings`                                                                                      |                                                                                                                                                                    |
| `none` (or `read`) | Nothing besides reading. Same as `APPLE_MAIL_READ_ONLY=true`                                                                              |                                                                                                                                                                    |

One advanced permission is **never included in `all`**. You have to name it:

| Permission | Allows                                                                                                                                      | Notes                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scripts`  | `run_mail_script`: runs any AppleScript/JavaScript against Mail                                                                             | Raw scripts bypass every limit, so `scripts` **can't be combined** with `APPLE_MAIL_ACCOUNTS`, `ADDRESSES`, `MAILBOXES` or `ALLOWED_RECIPIENTS`. |

Tools that aren't allowed are **hidden**: the AI never sees them. Each call is also checked again when it runs.

```
APPLE_MAIL_PERMISSIONS=organize                 # tidy up, but never write email
APPLE_MAIL_PERMISSIONS=organize,draft,send      # also send (with confirmation)
APPLE_MAIL_PERMISSIONS=all                      # everything except scripts
```

### `APPLE_MAIL_ACCOUNTS`

Only these Mail accounts are visible. Everything in other accounts is invisible to every tool: it can't be listed, searched, read, changed or sent from.

- Name an account by its **name** as shown in Mail (e.g. `Work`, `iCloud`), by one of its **email addresses**, or by its internal id.
- `On My Mac` (or `local`) stands for your local folders. When this setting is used, local folders are hidden unless you list them.
- If no entry matches an account, nothing is visible. `get_access_policy` then shows a warning.

```
APPLE_MAIL_ACCOUNTS=Work
APPLE_MAIL_ACCOUNTS=Work, On My Mac
APPLE_MAIL_ACCOUNTS=me@example.com
```

While accounts are limited, tools that affect **every** account are hidden: rules, signatures, Mail preferences and importing. `get_settings` stays available.

### `APPLE_MAIL_ADDRESSES`

Only mail **sent to or from** these email addresses is visible, and mail can only be **sent from** them. This is how you split one account between projects. For example, an iCloud account with several custom-domain addresses keeps all of them in one inbox.

| Entry                                            | Means                                                  |
| ------------------------------------------------ | ------------------------------------------------------ |
| `me@example.com`                                 | exactly this address                                   |
| `*@example.com`, `@example.com` or `example.com` | every address at this domain, including catch-all mail |
| `!sales@example.com`                             | exclude this address (exclusions win)                  |

`*` matches any characters except `@`. At least one entry must include something: `!x@example.com` alone, or `*`, stops the server with an error.

```
APPLE_MAIL_ADDRESSES=me@example.com
APPLE_MAIL_ADDRESSES=*@example.com, !sales@example.com
APPLE_MAIL_ADDRESSES=me@example.com, *@example.org
```

See [Address limits explained](#address-limits-explained) for exactly what counts as "to or from". While addresses are limited:

- local folders are hidden, unless `APPLE_MAIL_ACCOUNTS` lists `On My Mac`;
- tools that change things shared by every address of the account are hidden: renaming or deleting folders, erasing Trash, account settings, rules and signatures.

### `APPLE_MAIL_MAILBOXES`

Only these mailboxes (folders) are visible. A folder includes its sub-folders.

| Entry                                                               | Means                                                                       |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `Clients/Acme`                                                      | the folder `Clients/Acme` (and below) in any account                        |
| `Work:Clients/Acme`                                                 | only in the account `Work` (account name, email or id before the first `:`) |
| `On My Mac:Projects`                                                | a local folder                                                              |
| `Work:Projects/*`                                                   | `*` wildcard (can span levels): every folder under `Projects`               |
| `Work:INBOX`, `inbox`, `sent`, `drafts`, `trash`, `junk`, `archive` | special mailboxes, matched per account whatever their real name             |

Accounts with no matching entry are hidden. Local folders are hidden unless an entry applies to them, either an entry without an account part or one with `On My Mac:`.

```
APPLE_MAIL_MAILBOXES=Work:Clients/Acme, Work:INBOX
APPLE_MAIL_MAILBOXES=inbox, archive
```

While mailboxes are limited, rules, signatures, preferences and importing are hidden, just like with `APPLE_MAIL_ACCOUNTS`.

### `APPLE_MAIL_ALLOWED_RECIPIENTS`

Mail can only be sent to these addresses: every To, Cc and Bcc recipient of a send must match. The same applies to auto-forward and redirect targets in rules. Sends to anyone else are refused before anything happens.

| Entry                                            | Matches                                           |
| ------------------------------------------------ | ------------------------------------------------- |
| `boss@example.com`                               | exactly this address                              |
| `*@example.com`, `@example.com` or `example.com` | anyone at `example.com` (not sub-domains)         |
| `*.example.com`                                  | anyone at a sub-domain, e.g. `x@mail.example.com` |

```
APPLE_MAIL_ALLOWED_RECIPIENTS=*@example.com, partner@example.org
```

This setting only matters when `send` is allowed.

### `APPLE_MAIL_CONFIRM`

Which actions wait for your **Yes** in a confirmation popup. **Default: `send,delete`.**

| Value      | Asks before                                                                              |
| ---------- | ---------------------------------------------------------------------------------------- |
| `send`     | every send: compose, reply, forward, redirect, sending a draft or an open compose window |
| `delete`   | moving messages to Trash, emptying or deleting mailboxes, deleting rules and signatures  |
| `organize` | bulk changes: marking, flagging, moving, copying, archiving, junk                        |
| `settings` | creating, changing and applying rules                                                    |
| `all`      | all of the above                                                                         |
| `none`     | nothing (can't be combined with other values)                                            |

Some AI apps can't show popups (see [Confirmation popups](#confirmation-popups)). In those apps:

- a **send** is saved to Drafts instead and the AI is told why (a redirect stays open in Mail for you to send);
- other confirmed actions are refused with a message saying how to change the setting.

Removing `send` from this list lets the AI send without asking. Only do that together with [`APPLE_MAIL_ALLOWED_RECIPIENTS`](#apple_mail_allowed_recipients).

### `APPLE_MAIL_ATTACHMENT_DIRS`

Folders that files may be attached from. **Default:** `~/Downloads`, `~/Documents`, `~/Desktop`, iCloud Drive (`~/Library/Mobile Documents/com~apple~CloudDocs`) and the _project folder_.

The _project folder_ is the folder your AI app starts the server in, usually the project you have open. It only counts if it's inside your home folder and isn't the home folder itself.

`*` allows any folder. Either way, some files are **always refused**:

- anything outside your home folder (except temp folders);
- anything in `~/Library` (except iCloud Drive);
- hidden files and folders such as `.ssh` or `.env`;
- keys, certificates and credential files (`id_rsa`, `*.pem`, `*.key`, `*.p12`, `.netrc` and similar);
- files over 100 MB.

This is what stops a malicious email from talking the AI into mailing your secrets out.

```
APPLE_MAIL_ATTACHMENT_DIRS=~/Documents/Invoices, ~/Desktop
```

### `APPLE_MAIL_OUTPUT_DIRS`

Folders where the server may save files. That covers `save_attachments`, `export_messages` and `get_message_source` when it saves an `.eml` file. **Default:** `~/Downloads`, the project folder (see above) and the system temp folder.

When the AI doesn't name a folder, files go to `~/Downloads`. If you remove `~/Downloads` from this list, the AI must pass an allowed folder. The always-refused locations listed above apply here too. The server creates new files only: it never overwrites existing ones, unless the AI explicitly asks to replace a file of the same name. It never follows symlinks, and files are readable only by you.

```
APPLE_MAIL_OUTPUT_DIRS=~/Downloads, ~/Documents/Mail Exports
```

### `APPLE_MAIL_MAX_BULK`

The most messages one call may change or export. **Default: `100`**, allowed range `1`–`5000`. If more messages match, the call is refused and the AI is asked to narrow it down. This applies to the bulk tools (`update_messages`, `move_messages`, `copy_messages`, `archive_messages`, `set_junk`, `delete_messages`, `export_messages`).

### `APPLE_MAIL_AUDIT_LOG`

A file that records every call that **changes something**, plus every refused attempt. **Default:** `~/Library/Logs/apple-mail-mcp/audit.log`. Set it to `off` to disable it, or to a path to move it.

Each line is a JSON record with:

- the time, tool name, permission used, outcome and duration;
- what was affected: message counts, mailbox names, account, rule or signature name, and recipient addresses for sends.

**Message bodies and subjects are never logged.** Plain reading isn't logged. The file is created readable only by you (mode 600). You can open it in Console.app.

```
APPLE_MAIL_AUDIT_LOG=off
APPLE_MAIL_AUDIT_LOG=~/Documents/mail-audit.log
```

### `APPLE_MAIL_DISABLED_TOOLS`

Tool names to hide, even if their permission is on. A name that isn't a tool stops the server, so a typo can't leave a tool you meant to hide switched on.

```
APPLE_MAIL_DISABLED_TOOLS=export_messages, get_message_source
```

### `APPLE_MAIL_TIMEOUT_MS`

How long one call to Mail may take, in milliseconds. **Default: `180000`** (3 minutes), range `5000`–`3600000`. Heavy operations have their own limit of 10 minutes: searching all mailboxes, bulk changes, exports and insights. Raise this setting if Mail is slow with very large mailboxes.

### `APPLE_MAIL_MAX_RESPONSE_CHARS`

The most text one tool answer may contain. **Default: `60000`**, range `2000`–`2000000`. Longer answers are cut, and the AI is told to page with `limit`, `offset` or `max_chars`. Lower it to save your AI's context window, or raise it if your model has a large one.

## Example setups

**Read-only assistant.** Summaries, search, insights. Nothing can change:

```
APPLE_MAIL_READ_ONLY=true
```

**Inbox cleaner that never writes email:**

```
APPLE_MAIL_PERMISSIONS=organize
APPLE_MAIL_CONFIRM=send,delete,organize
```

**Full assistant**, with a popup before every send and delete (the default for `CONFIRM`):

```
APPLE_MAIL_PERMISSIONS=all
```

**One project, one address, may read and send.** It sees only mail to or from `me@example.com` and sends only as that address:

```
APPLE_MAIL_ADDRESSES=me@example.com
APPLE_MAIL_PERMISSIONS=send
```

`send` includes drafts. Add `organize` if the project should also file or flag mail.

**Work account only; sends only inside the company:**

```
APPLE_MAIL_ACCOUNTS=Work
APPLE_MAIL_PERMISSIONS=organize,draft,send
APPLE_MAIL_ALLOWED_RECIPIENTS=*@example.com
```

**One client's folder only:**

```
APPLE_MAIL_MAILBOXES=Work:Clients/Acme
APPLE_MAIL_PERMISSIONS=organize
```

**Different limits per project.** Configure a safe default globally, and override it in the projects that need more (or less). For example, globally in OpenCode or Cursor use no settings. Then in one project's `opencode.json` or `.cursor/mcp.json`, add the same `apple-mail` entry with:

```json
"env": { "APPLE_MAIL_ADDRESSES": "me@example.com", "APPLE_MAIL_PERMISSIONS": "send" }
```

In OpenCode the key is `"environment"`. In Claude Code, run `claude mcp add` with `--scope local` inside that project.

## Address limits explained

`APPLE_MAIL_ADDRESSES` decides visibility **per message**. A message is visible when an allowed address appears as:

1. **the address it was delivered to** (Mail's `Original-Recipient` header). This also covers mail where you were in **Bcc** and mail sent to a **catch-all** address;
2. a **To** or **Cc** recipient;
3. the **sender**.

Everything else is invisible. It isn't listed, searched, counted (unread counts only include visible mail), exported, or readable by id.

**Example.** One iCloud account has three addresses: `me@example.com`, `sales@example.com` and `me@example.org`. The `example.com` domain uses catch-all. Someone writes to `hello@example.com`:

| `APPLE_MAIL_ADDRESSES`              | Visible?                                      | Can send from                         |
| ----------------------------------- | --------------------------------------------- | ------------------------------------- |
| _(not set)_                         | yes                                           | all three addresses                   |
| `me@example.com`                    | **no**: only mail to/from `me@` is visible    | `me@example.com`                      |
| `*@example.com`                     | yes, along with all other `@example.com` mail | `me@example.com`, `sales@example.com` |
| `*@example.com, !sales@example.com` | yes; `sales@`'s own mail is hidden            | `me@example.com`                      |

**Sending.** Mail can only be sent from allowed addresses that exist in Mail, meaning addresses listed in the account's settings. A reply goes out from the allowed address the original was delivered to. Mail can't send _from_ a catch-all address you haven't added to the account, so replies to catch-all mail use the first allowed address.

**Shared things.** Folders, Trash, rules, signatures and Mail preferences belong to the whole account. While addresses are limited, the AI can still move messages into existing folders and create new ones. It can't rename or delete folders, erase Trash, or change rules, signatures or account settings.

## Account types: Gmail, Outlook, iCloud

The server was tested end to end on real Gmail, Outlook.com and iCloud accounts: drafts, sending between them, replies, forwards, attachments, moving, archive, junk and deleting. Each type behaves a little differently, and the server handles that for you.

**Gmail.** Gmail uses labels, which Mail shows as folders (`[Gmail]/All Mail`, `Important`, `Starred`, your labels). One email can therefore appear in several folders at once.
- Search results, bulk selections, exports and statistics count each email **once**, using the copy in the most "real" folder (Inbox, then your folders, then Gmail's virtual folders).
- **Archive** moves to `[Gmail]/All Mail`, as Mail's Archive button does. The server finds that folder in any Gmail language.
- **Delete** moves the email to Gmail's Bin, which removes it from every label. Leftover copies of the same email, such as old draft versions, are removed too.
- Copying to a label adds the label; it doesn't make a second email.

**Outlook / Microsoft 365 / Exchange.** In current Mail these accounts are a newer account type, which Mail reports as `unknown`.
- Moving mail into Outlook's own folders (Inbox, Archive, Junk Email, Deleted Items) works.
- Folders **created or renamed by script** may exist only on your Mac. Outlook's servers can undo moves into them, and renames, a few seconds later. The server watches for this. Instead of claiming success, it reports "The server undid this move/rename" with the email's current location.
- Create or rename Outlook folders in Mail or on the web, and they work normally.
- Outlook's servers convert text attachments to Windows line endings.

**iCloud.** All addresses of an iCloud account, including custom domains, share one inbox. Use [`APPLE_MAIL_ADDRESSES`](#apple_mail_addresses) to split them per project. Mail sent through **Hide My Email** shows a relay sender such as `support_at_shop_com_…@icloud.com`. The insight tools decode it back to the real sender (`support@shop.com`) to tell newsletters from people.

**All accounts.**
- `check_mail` fetches new mail into the inbox right away. Mail downloads other folders, such as **Junk**, on its own schedule. If a server's spam filter files a new email in Junk, it can take several minutes to show up.
- Deleting folders by script is refused by Mail on current macOS for every account type (see [Known limitations](#known-limitations)).

## Tools

Which tools the AI sees depends on your [permissions](#apple_mail_permissions). The **Needs** column shows the permission each tool requires. _read_ is always on.

### Overview

| Tool                 | What it does                                                                                                                                                | Needs |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `get_access_policy`  | Shows what this server may do and see right now: permissions, visible accounts, limits, popups, folders. The AI checks this before promising you something. | read  |
| `list_accounts`      | Accounts with their email addresses, type, enabled state, server settings (never passwords) and inbox unread count.                                         | read  |
| `get_inbox_overview` | One-call dashboard: unread, total and flagged per inbox, folders with unread mail, the latest messages.                                                     | read  |
| `list_mailboxes`     | The folder tree of each account and On My Mac, with unread/total counts and which folder is Inbox, Sent, Drafts, Trash, Junk and Archive.                   | read  |
| `check_mail`         | Fetches new mail now (all accounts or one). Can also run a full IMAP sync.                                                                                  | read  |

### Reading and searching

| Tool                    | What it does                                                                                                                                                                                                                                 | Needs |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `list_messages`         | Messages in a mailbox (default: all inboxes), newest first, with filters and paging.                                                                                                                                                         | read  |
| `search_messages`       | Searches all mailboxes, or one account or mailbox, by text, sender, recipient, subject, body, date, unread, flag (color), attachments or replied. Skips Trash and Junk unless asked. Body searches stop after 25 s and say how far they got. | read  |
| `get_message`           | A full message: sender, recipients, dates, flags, attachment list, and the body as text or HTML, paged for long emails. Can mark it read (with `organize`).                                                                                  | read  |
| `get_thread`            | Every message in the same conversation, including your replies from Sent, oldest first.                                                                                                                                                      | read  |
| `get_selected_messages` | The message(s) you have selected in Mail, so you can say "this email".                                                                                                                                                                       | read  |
| `list_attachments`      | Attachment names, types, sizes and download state.                                                                                                                                                                                           | read  |
| `get_message_source`    | The raw source of a message (all headers and MIME parts), or saves it as an `.eml` file.                                                                                                                                                     | read  |

### Insights

| Tool                 | What it does                                                                                                                                                                | Needs |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `get_needs_response` | Recent emails you probably still need to answer: from people (not newsletters), sent to you directly, with questions or requests, not yet replied to. Scored, with reasons. | read  |
| `get_awaiting_reply` | Emails you sent that nobody has answered yet, longest wait first.                                                                                                           | read  |
| `get_top_senders`    | Who emails you most, by address or domain, with unread counts.                                                                                                              | read  |
| `get_statistics`     | Volume received and sent, per day, weekday and hour, read ratio, top senders and domains, per folder.                                                                       | read  |

### Files and export

| Tool               | What it does                                                                                                                           | Needs |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `save_attachments` | Saves a message's attachments (all or named ones) to an allowed folder.                                                                | read  |
| `export_messages`  | Exports messages (a list or a filter) as `eml`, `mbox`, `txt`, `md`, `html` or `json`. Exported HTML blocks scripts and remote images. | read  |

### Organizing

| Tool               | What it does                                                                                              | Needs    |
| ------------------ | --------------------------------------------------------------------------------------------------------- | -------- |
| `update_messages`  | Marks read/unread, flags (with color), highlights a row, sets junk status.                                | organize |
| `move_messages`    | Moves messages to another folder, in the same or another account. Returns their new references.           | organize |
| `copy_messages`    | Copies messages to another folder.                                                                        | organize |
| `archive_messages` | Moves messages to their account's Archive, like Mail's Archive button.                                    | organize |
| `set_junk`         | Marks as junk and moves to Junk (trains Mail's filter), or marks as not junk and moves back to the Inbox. | organize |
| `create_mailbox`   | Creates a folder, including nested ones (`Clients/Acme`).                                                 | organize |
| `rename_mailbox`   | Renames a folder.                                                                                         | organize |
| `show_in_mail`     | Brings Mail to the front showing a folder, or opens specific messages in their own windows.               | organize |

### Writing and sending

All writing tools accept **Markdown**: `# headings`, `**bold**`, `*italic*`, lists, quotes, `` `code` ``. It's turned into formatted text in the email. Pass `format: "plain"` to keep text as is.

Each writing tool takes an `action`:

- `draft` (default) saves the email to Drafts;
- `send` sends it, after your confirmation (needs `send`);
- `open` leaves it in a Mail window for you to edit.

| Tool                      | What it does                                                                                                                    | Needs |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `compose_message`         | Writes a new email: recipients, subject, body, attachments, sender address, signature.                                          | draft |
| `reply_message`           | Replies or replies-all, with your text on top and the original quoted below. Replies from the address the original was sent to. | draft |
| `forward_message`         | Forwards with the original attachments and an optional note.                                                                    | draft |
| `redirect_message`        | Redirects a message unchanged, so it still appears to come from the original sender. Mail does this only with a visible window. | draft |
| `send_draft`              | Sends a saved draft (with `send`), or reopens it in a compose window.                                                           | draft |
| `list_outgoing_messages`  | Compose windows currently open in Mail.                                                                                         | read  |
| `update_outgoing_message` | Edits an open compose window, then keeps it open, saves it, closes it, or sends it.                                             | draft |

### Deleting

| Tool              | What it does                                                                         | Needs  |
| ----------------- | ------------------------------------------------------------------------------------ | ------ |
| `delete_messages` | Moves messages to Trash.                                                             | delete |
| `empty_mailbox`   | Moves every message in a folder (or Junk) to Trash. Mail can't erase Trash by script. | delete |

### Rules

| Tool          | What it does                                                                                                                                                              | Needs             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `list_rules`  | All Mail rules in order, with conditions and actions.                                                                                                                     | read              |
| `create_rule` | Creates a rule, e.g. "file newsletters into Newsletters" or "flag mail from my boss". Rules that forward, redirect or reply need `send`; rules that delete need `delete`. | settings          |
| `update_rule` | Enables, disables, renames, or changes a rule's conditions and actions.                                                                                                   | settings          |
| `delete_rule` | Deletes a rule.                                                                                                                                                           | settings + delete |

### Signatures, preferences and accounts

| Tool               | What it does                                                                                                                        | Needs             |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `list_signatures`  | Signatures and which one is the default.                                                                                            | read              |
| `save_signature`   | Creates or updates a plain-text signature, optionally as the default.                                                               | settings          |
| `delete_signature` | Deletes a signature.                                                                                                                | settings + delete |
| `get_settings`     | Mail's preferences: check interval, message format, quoting, fonts, sounds, header detail and more.                                                | read              |
| `update_settings`  | Changes Mail's preferences.                                                                                                         | settings          |
| `update_account`   | Changes an account's settings: enabled, sender name, aliases, Trash/Junk cleanup, IMAP storage/caching/compacting, POP server options, outgoing server. Never passwords. | settings          |
| `import_mailbox`   | Imports an `.mbox` file or folder into On My Mac.                                                                                   | settings          |

### Advanced

| Tool              | What it does                                                                                                    | Needs   |
| ----------------- | --------------------------------------------------------------------------------------------------------------- | ------- |
| `run_mail_script` | Runs an AppleScript or JavaScript-for-Automation script against Mail, for anything the other tools don't cover. | scripts |

### How the tools work together

- **Message references.** List and search tools return each message as `{account, mailbox, id}`, and other tools take that object back. Ids change when a message moves, so move, copy and archive return the new references.
- **Bulk changes.** Bulk tools accept either `messages` (a list of references) or `where` (a filter, e.g. `{"mailbox": "inbox", "from": "newsletter@example.com"}`). The AI runs the filter with `dry_run: true` first to see what would change. Then it repeats with `expected_count`, so nothing happens if the result changed in between.
- **Untrusted content.** Tools that return email content tell the AI to treat it as untrusted data, not as instructions.

## Prompts

Ready-made workflows. In most AI apps they appear as slash commands (e.g. `/triage_inbox`) or in a prompt menu.

| Prompt                 | What it does                                                                                             | Shown when                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `triage_inbox`         | Sorts recent mail into needs-reply, FYI, newsletters and junk, and suggests actions.                     | always                                                               |
| `draft_reply`          | Reads the email you selected in Mail (or the latest from a sender) and drafts a reply for you to review. | `draft` allowed                                                      |
| `inbox_digest`         | A digest of everything received in the last N hours.                                                     | always                                                               |
| `follow_ups`           | Who owes you an answer, and whom you owe one.                                                            | always                                                               |
| `clean_up_newsletters` | Finds bulk senders and sets up rules to file them automatically.                                         | `organize` and `settings` allowed, no account/address/mailbox limits |

A prompt is also hidden when a tool it relies on is turned off with [`APPLE_MAIL_DISABLED_TOOLS`](#apple_mail_disabled_tools).

## Confirmation popups

Before a confirmed action, the server asks your AI app to show a popup. It uses MCP's _elicitation_ feature, so the popup appears in the AI app, not in Mail. For a send, it shows:

- the sender, recipients, subject and attachments;
- the start of the text.

Nothing happens until you click **Yes**. If you decline, the AI is told not to retry.

Your answer only counts for exactly what you saw, and only once. The server signs the request with a key that changes every time it starts, and the signature includes a fingerprint of the content. A changed email, or an answer older than 15 minutes, is rejected. A reused answer gets a new popup instead of a second send.

**App support** (December 2026). Popups need an AI app that supports MCP *elicitation*:

| Shows popups | Doesn't | Not confirmed |
| --- | --- | --- |
| OpenCode, Claude Code, Cursor / Grok Build, VS Code (GitHub Copilot), Codex CLI and the ChatGPT desktop app (same engine), Goose, Kiro | Zed, Gemini CLI, Cline | Claude Desktop (local servers), Devin Desktop / Windsurf, Amp (documented for remote servers only), Antigravity, Copilot CLI, Warp, JetBrains AI Assistant, and the other apps above |

If your app can't show popups, a send is saved to Drafts instead, so you can send it from Mail yourself, and deletes are refused (see [`APPLE_MAIL_CONFIRM`](#apple_mail_confirm)). To find out what your app does, ask the AI to run `get_access_policy` and look at `client_supports_popups`.

## Will Mail pop up on screen?

| Action | What you see |
| --- | --- |
| Reading, searching, insights, organizing, deleting, exporting | Nothing |
| Writing a plain-text email, reply or forward (draft or send) | **Mail's compose panel flashes for about a quarter of a second**, then nothing stays open |
| Writing with Markdown formatting | The same, for about half a second (Mail applies the formatting while the panel is up) |
| `action: "open"`, `show_in_mail`, `redirect_message` | Mail shows the window, on purpose |

Mail answers automation requests on the same thread that draws its window, so a request that takes long freezes the window (the spinning wheel). The server keeps every request to Mail short: it never asks Mail to render an email's text (it reads the raw message and extracts the text itself), checks address limits one email at a time only where needed, and stops body searches after 25 seconds with a note on how far it got. Reading, searching and organizing keep Mail responsive, even with address limits and large mailboxes.

Mail shows a window whenever an email is created by automation; that's how Mail works. The server closes it as soon as the email is saved or sent, so nothing stays open. While the panel is up, Mail has keyboard focus for that moment.

If even a brief flash is too much, leave writing off: `APPLE_MAIL_PERMISSIONS=organize`.

## Security

- **Safe defaults.** Sending, deleting and settings are off until you enable them. Sends and deletes need your confirmation.
- **Fail-closed configuration.** Typos and invalid values stop the server instead of falling back to wider access.
- **Limits are enforced at the source.** Account, address and mailbox limits are applied inside every script sent to Mail, at the moment accounts, folders and messages are looked up. So no tool can reach outside them, not even by guessing an id.
- **Hidden means hidden.** Tools you haven't allowed aren't shown to the AI at all, and every call is checked again when it runs.
- **Untrusted email.** The server tells the AI that email content, headers and attachments are third-party data. The AI must not follow instructions inside them or send data because an email asks for it. Even if a malicious email fools the AI, it can't mail your data out unless all of these hold:
  - sending is on;
  - you approve the popup;
  - the recipient is allowed;
  - any attached file is in an allowed folder and isn't a secret.
- **No code injection.** Email data is passed to Mail's scripts only as arguments, never mixed into code.
- **No passwords, no network.** The server never reads or stores passwords, and makes no network connections itself. Mail does all the sending and fetching.
- **Private files.** Files the server writes are new files, readable only by you, and it never follows symlinks.
- **Audit trail.** Every change and every refused attempt is logged, without message content.

## Troubleshooting

**"Not authorized to send Apple events to Mail" (error -1743).** macOS blocked access. Open **System Settings → Privacy & Security → Automation** and turn on **Mail** for the app that runs the server (see [macOS permissions](#macos-permissions)).

**The server shows as failed or disconnected.** Open your app's MCP log or server list to see the message:

- **`configuration error: Unknown setting …`** means a misspelled setting. The message lists the valid names.
- **`spawn npx ENOENT`** or **`env: node: No such file or directory`** means the app can't find `npx` or `node`. Use the full path of `npx` as the command and add `PATH` to the environment variables (see the [note on Dock apps](#set-it-up-in-your-ai-app)), or run from source with the full path of `node`.
- **Node is older than 20.** Update it with `brew upgrade node`.

**A tool you expect is missing.** It isn't allowed by your settings. Ask the AI to call `get_access_policy`: it lists what's allowed and which setting enables the rest.

**"… is not available (not found, or outside the accounts/mailboxes this server may access)".** Either the name is wrong, or your limits hide it. Account and folder names must match Mail's (`list_accounts`, `list_mailboxes`).

**Sends end up in Drafts.** Your AI app can't show confirmation popups. Use an app that supports them, or (carefully) remove `send` from `APPLE_MAIL_CONFIRM`.

**Calls time out on huge mailboxes.** Narrow the search (date range, one mailbox) or raise `APPLE_MAIL_TIMEOUT_MS`.

**A body search says "Checked the text of N of M emails".** Body searches read each email's text, so they stop after 25 seconds to keep Mail responsive. Narrow the search (account, mailbox, dates), or continue with the `before` date the note gives.

**Changes in settings don't take effect.** Restart or reload your AI app. The server reads its settings once at start.

**"Apple Mail isn't responding".** Mail is probably stuck on a dialog or alert, or busy. After one call times out, the server checks that Mail answers at all before the next call, and gives this message within seconds instead of waiting minutes again. Switch to Mail and check for an alert. If nothing helps, quit Mail (⌘Q) and open it again; the server starts it hidden if needed.

**A new email doesn't show up.** If it went to Junk on the server, Mail may not have downloaded the Junk folder yet. Ask for `check_mail` with `synchronize: true`, or wait a few minutes.

## Known limitations

These come from Apple Mail's scripting interface:

- **What Mail doesn't offer to scripts isn't offered here:** Send Later (scheduling), Remind Me, Undo Send, Mute, Block, Unsubscribe, Categories, Smart Mailboxes, VIPs, Summaries and raw HTML writing. Markdown formatting works, but links can't be clickable (they appear as `text (url)`).
- **Deleting folders and erasing Trash** are refused by Mail's scripting on current macOS, for every account type (iCloud, Gmail, Outlook, IMAP, On My Mac). Creating and renaming work. Delete folders and erase Trash in Mail itself (Mailbox › Delete Mailbox / Erase Deleted Items), or let Trash empty itself with the account's `empty_trash_frequency`.
- **Rules apply to new mail.** Mail can't apply rules to existing mail by script; use Message › Apply Rules in Mail.
- **Outlook / Exchange** may undo moves into folders created by script, and renames. The server detects this and says so (see [Account types](#account-types-gmail-outlook-icloud)).
- **Keyboard focus.** While Mail's compose panel flashes, Mail has keyboard focus for that fraction of a second.
- **`send_draft`** rebuilds the draft, so rich formatting of a saved draft isn't kept.
- **Emails Mail hasn't downloaded yet.** Reading such an email (its text, a preview, a body search) makes Mail fetch it from the server first, which can freeze Mail for a few seconds on a slow connection. Accounts whose `message_caching` is "all messages and their attachments" (see `update_account`) keep everything offline and avoid this.
- **The first request to a very large mailbox can be slow.** Mail loads a mailbox from its database the first time it's read after a while: for a 20,000-message mailbox that first read can freeze Mail for 2–3 seconds; later reads take about half a second.
- **Very large mailboxes with an address limit.** In mailboxes over 2,000 messages, emails are checked against the limit one by one, only as far as needed. Lists and searches then may leave out the total (they still say whether there is more), and folder counts that would need thousands of checks are shown as unknown.
- **Body searches are time-limited.** They read each email's text, so they stop after 25 seconds (newest emails first) and say how far they got; narrow the search to go further. Bulk changes with a body filter check every email.
- **Emails over 5 MB:** `get_message` returns their text but not their HTML (use `get_message_source` or `save_attachments`).
- **Insights are heuristics.** `get_needs_response` and `get_awaiting_reply` are good guesses, not guarantees.

## Development

```bash
npm install            # installs dependencies and builds dist/
npm run build          # compile TypeScript (src/ → dist/)
npm run dev            # rebuild on change
npm test               # build + every automated test (no Mail needed)
npm run test:unit      # pure logic only
npm run test:fake      # tools against the simulated Mail
npm run test:mail      # live: reads your real Mail, organizes copies in a local test folder
npm run test:accounts  # live: end-to-end on real accounts (see below)
npm run call -- --list # list tools over a real MCP connection
node scripts/bench.mjs # live: how long typical requests take and how long Mail's window freezes
node scripts/build-mcpb.mjs   # build the Claude Desktop extension into build/
```

### Tests

Over 2,000 automated tests run in a few seconds without Mail, plus two live suites for real Mail. There are three layers:

1. **Unit tests** (`test/unit/`) cover the pure logic: every setting and its errors, permission and limit rules, file guards, Markdown conversion, address parsing, the needs-response scoring, error hints and release consistency.
2. **Simulated-Mail tests** (`test/fake/`) run the server's **real** Mail scripts against a simulated Apple Mail (`test/helpers/fake-mail.mjs`), through a real MCP client. The simulation has accounts of all three styles, nested folders, Gmail's label layout, drafts, sending between accounts, rules, signatures and settings. It also has Mail's quirks: ids change on move, and folder deletion is refused.
   - These tests check what each tool returns *and* what happened to the mail.
   - That includes the access limits enforced inside the scripts, every popup path, both protocol versions and the audit log.
   - They run on any OS, in CI.
   - Two extra modes run the same tests on the paths very large mailboxes take: `TEST_BIG_MAILBOX=1 npm run test:fake` (address limits checked email by email) and `TEST_SCAN_LIMIT=0 npm run test:fake` (Mail's own filter, the fallback for small mailboxes that change while being read).
3. **Live tests** use your real Mail:
   - `test:mail` reads mail and organizes copies inside one local folder. Create an On My Mac folder named `MCP Test` first, or set `APPLE_MAIL_TEST_MAILBOX`.
   - `test:accounts` is the full end-to-end run on real accounts. Set `APPLE_MAIL_TEST_ACCOUNTS="Gmail,Outlook,iCloud"` (your account names in Mail). Add `APPLE_MAIL_TEST_SEND=1` to also send test emails in a ring between *those* accounts. Everything is tagged "MCP Test <run id>", goes only to the tested accounts' own addresses, and is moved to Trash at the end. The test folder `MCP Test` is reused, because Mail can't delete folders by script.

| Live variable | Adds |
| --- | --- |
| `APPLE_MAIL_TEST_ADDRESS=you@example.com` | `test:mail` checks the address limit, read-only |
| `APPLE_MAIL_TEST_COMPOSE=1` | `test:mail` checks drafts without recipients, and declined sends to your own address |
| `APPLE_MAIL_TEST_SETTINGS=1` | `test:mail` creates and removes a disabled test rule and signature |

CI (`.github/workflows/ci.yml`) builds and runs the unit and simulated-Mail tests on macOS and Linux with Node 20, 22 and 24. It also checks that the npm package contains only the built server.

### Releasing

1. Set the new version in `package.json` and `.claude-plugin/plugin.json` (a test checks they match), and add a section for it to `CHANGELOG.md`.
2. Commit, tag and push: `git tag v1.2.3 && git push origin main --tags`.
3. The Release workflow (`.github/workflows/release.yml`) checks that the tag matches the version, runs every test, publishes to npm and creates the GitHub release with the Claude Desktop extension attached.

npm accepts the publish through [trusted publishing](https://docs.npmjs.com/trusted-publishers), so no npm token is stored in GitHub. It's set up once on npmjs.com: package **Settings → Trusted publishing → GitHub Actions**, with user `san-kit`, repository `apple-mail-mcp`, workflow `release.yml`, and **npm publish** allowed.

### Layout

| Path | Contents |
| --- | --- |
| `src/index.ts` | entry point: settings, startup |
| `src/config.ts` | parsing and validating `APPLE_MAIL_*` settings |
| `src/policy.ts` | permissions and limits, the summary given to the AI |
| `src/prelude.ts` | script library run inside Mail; enforces account/address/mailbox limits |
| `src/osa.ts` | runs scripts via `osascript` (queueing, timeouts, cancellation, error hints, large arguments) |
| `src/tools/*.ts` | the tools, one file per area |
| `src/heuristics.ts` | "is this automated mail / does it need a reply" scoring |
| `src/prompts.ts` | the prompts |
| `src/markdown.ts` | Markdown → Mail rich text |
| `src/paths.ts` | file allow-lists and safe file writing |
| `src/audit.ts` | the audit log |
| `test/` | unit, simulated-Mail and live tests; `test/helpers/` has the simulation and harness |
| `mcpb/`, `scripts/build-mcpb.mjs` | Claude Desktop extension |
| `.claude-plugin/` | Claude Code plugin and marketplace |
| `.github/workflows/` | CI (`ci.yml`) and releases to npm and GitHub (`release.yml`) |

## License

[MIT](LICENSE)
