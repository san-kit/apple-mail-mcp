# Apple Mail MCP

An MCP server that lets AI apps read, search and organize Apple Mail on your Mac.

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

> `npx -y @san-kit/apple-mail-mcp` downloads the server the first time and then runs it from the npm cache. To pin a version, use `@san-kit/apple-mail-mcp@1.0.0`.
