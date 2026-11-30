---
type: Guide
title: MCP Server
description:
  How the kdb extension's MCP server lets AI agents in VS Code run q on the
  connections you allow.
tags: [kdb, vscode, mcp, ai, agents, copilot]
timestamp: 2026-11-27
---

# MCP Server

The extension includes a
[Model Context Protocol](https://modelcontextprotocol.io) server, so AI agents
in VS Code (GitHub Copilot, Codex, Claude Code) can query the q processes you
have connected to and allowed. An agent can run q on those connections, and the
q it runs can change data and files on that process.

## What an agent can use

The server only uses a connection that is both:

1. **allowed**: MCP access is turned on for that connection, and
2. **connected**: you have connected to it in the kdb explorer in this window.

It never opens, reopens or logs in to a connection itself, and both conditions
are checked on every call. Passwords never pass through MCP. Only kdb+/KDB-X
connections are supported; Insights connections aren't yet.

## Tools

| Tool               | What it does                                                          |
| :----------------- | :-------------------------------------------------------------------- |
| `list_connections` | The connections that are allowed and connected.                       |
| `run_q`            | Runs q on a connection and returns console-style text or the q error. |

- When no connection is both allowed and connected, `list_connections` returns
  an empty list with a hint, so the agent asks you to start the q process and
  connect to it.
- A call to an allowed connection that isn't connected, for example because its
  q process stopped, is refused with a message naming that connection.
- Output longer than `kdb.mcp.maxOutputChars` (default 20000) is cut short, and
  the agent is told to narrow the query.
- A query still running after `kdb.mcp.queryTimeoutSeconds` (default 60) is
  reported as timed out. The extension can't cancel it, so it may still be
  running in q, and later queries on that connection wait behind it.

Every call is logged to the **kdb** output channel.

## Query timeout on the q process

`kdb.mcp.queryTimeoutSeconds` (default 60) is the time q gets to run an agent
query. With `\T` set to the same value, q stops the query at that limit and
returns `'stop`. The extension waits 2 seconds longer than the setting, only so
that the error can reach it; that is not extra time for q. If q's `\T` is
shorter, q stops the query first.

The agent is told which of two things happened:

- **q confirmed the stop.** q returned `'stop` at its `\T` limit: "The q process
  stopped the query after its 60-second execution limit." The query is no longer
  running. q also returns `'stop` for an interrupt or from application code, so
  a `'stop` that doesn't arrive at about the `\T` limit is reported as stopped,
  not timed out.
- **q didn't answer.** The extra 2 seconds ran out with no response: "The query
  exceeded its configured 60-second execution budget, and q did not respond
  within the additional 2-second grace period. q did not confirm that execution
  stopped, so the query may still be running." Later queries on that connection
  wait behind it.

The grace period makes the second case rarer but can't rule it out: not every
native function, plugin or blocking system call responds to `\T` promptly, and
without `\T` nothing stops the query.

To have q itself stop agent queries that run too long, set a query timeout on
the process with `\T` (for example `\T 60`, or start q with `-T 60`). The first
time the MCP server serves a connection, the extension reads its `\T` and warns
when it is 0 (no timeout), or longer than `kdb.mcp.queryTimeoutSeconds`.

The extension never changes `\T`. It is process-wide: it stops every client's
long queries, not only the agent's, so setting it is left to whoever runs the
process. A locked-down process that refuses `system` calls is skipped.

### Agent tool timeout

The agent has its own deadline for an MCP tool call. If it gives up first, it
never sees the result or q's error.

> **The agent's MCP tool timeout must be greater than
> `kdb.mcp.queryTimeoutSeconds` + 2 seconds**.

- **Codex**: configs from **Generate MCP config** set `tool_timeout_sec` to the
  setting plus 12 (72 by default), since Codex's own default of 60 is too short.
  Regenerate the config after changing the setting.
- **Other agents** (Claude Code, Copilot): the generated config can't set a
  timeout for them, so set it in the agent. Claude Code reads it from the
  `MCP_TOOL_TIMEOUT` environment variable, in milliseconds, for example
  `MCP_TOOL_TIMEOUT=72000`. For Copilot, check its MCP settings.

## Allowing a connection

Right-click a kdb connection in the kdb explorer and choose **Allow MCP
access**. The first time, a confirmation explains what this means. Allowed
connections show **MCP** in the explorer. Access is saved across restarts, and
can be allowed whether or not the connection is open. Renaming a connection
keeps its access; changing its host or port, or removing it, clears access.

- **Remove MCP access** on the same menu takes effect immediately; the agent's
  next call is refused, and your own connection stays open.
- **KX: Remove MCP access from all connections** turns it off everywhere.
- Deleting a connection, renaming it or changing its host or port removes its
  access.

## Turning it on

- The `kdb.mcp.enabled` setting (on by default) is the master switch. Turning it
  off stops the server, blocks all agent access and hides the MCP commands; the
  connections you allowed stay allowed for when you turn it back on.
- The server listens on `127.0.0.1` only, and only in trusted workspaces. It
  runs while at least one connection has MCP access allowed, whether or not it
  is connected: it starts when the extension loads in a window or when you allow
  the first connection, and stops when the last connection loses its access, MCP
  is turned off, or the window closes. Disconnecting, or a q process stopping,
  leaves it running, so the agent is told which connection is unavailable.
  Agents show the server as unavailable while it's stopped.
- The extension loads when you open the kdb explorer, a q file or a kdb command,
  not as soon as VS Code opens. If an agent can't reach the server after VS Code
  restarts, open the kdb explorer. Agents that gave up while the server was down
  may need reconnecting; in Claude Code, use `/mcp`.
- Every request needs a bearer token, which is kept in VS Code's secret storage
  and shared by all windows. **KX: Regenerate MCP token** replaces it.

### Ports

Each workspace keeps its own port, so an agent config made for a workspace stays
valid across sessions. A second window on a workspace that already runs the
server doesn't take its port over: it leaves the server running and doesn't
start its own.

- The first time a workspace's server starts, it uses `kdb.mcp.port` (default
  `7464`). The port is then saved for the workspace, on this machine only; it
  never appears in `.vscode/settings.json`.
- When you allow access and the server starts, a notification says which port
  it's running on and offers **Generate MCP config**. Your token is the same in
  every workspace, so a config made for a port keeps working for whichever
  workspace's server uses it, for example one made with no folder open, before
  you added a folder. Generate one only for an agent that isn't set up yet.
- Starts you didn't ask for, such as VS Code opening or a folder being added,
  are quiet unless the server is on a port it hasn't used before.
- If the default is held by another workspace's saved port, or by another
  program, a notification says what holds it and offers **Use port N**, **Choose
  port…** or **Don't start**. Suggested ports start 10 above the taken one, to
  stay clear of the ports next to it. The port you pick is saved.
- If another window for the same workspace already serves on the port, this
  window says so once and doesn't start. AI agents in this window may still
  reach the other window's server, and then use its connections and access, not
  this window's. It tries again the next time it connects or is focused, so a
  window that dropped without closing (WSL or SSH) recovers once its port is
  free.
- **KX: Show MCP servers** lists each workspace and its saved port. You can copy
  a config for any of them, or forget a port. Forget the port for another
  workspace; a window can't forget the port it's using.
- Setting `kdb.mcp.port` in the workspace's settings overrides the saved port.
  If that port is taken, the server doesn't start, and you choose another in the
  setting.
- With no folder open, the port lasts for the session only.

Changing a saved port tells you the agent configs need generating again.

### Copilot

Copilot needs no setup: the extension registers the server with VS Code, which
gives Copilot the address and token. VS Code asks you to trust the server the
first time it's used.

### Claude Code

Claude Code reads its own config, so it needs the server's address and token.
Run **KX: Generate MCP config**, pick **Claude Code**, then one of:

- **Command to run in a terminal**: `claude mcp add --scope user`. Claude Code
  then sees the server in every project and window, like other MCP servers
  you've added for yourself.
- **This project only, command to run in a terminal**:
  `claude mcp add --scope local`, run in the project folder. Claude Code only
  sees the server in that project.

Both save the server and token in `~/.claude.json` in your home directory, never
in the project folder, so the token can't be committed by mistake. Each
workspace has its own entry (`kdb-<workspace>`), since each has its own port;
with no folder open it's `kdb`. After **KX: Regenerate MCP token**, run the
command again.

### Claude Desktop

Run **KX: Generate MCP config** and pick **Claude Desktop**. Add the copied
`kdb-<workspace>` entry to `mcpServers` in Claude Desktop's config file,
`claude_desktop_config.json`. If the file doesn't exist yet, create it and paste
the copied text as the whole file. Then quit Claude Desktop fully (on Windows,
from the system tray too) and reopen it.

Where the file is:

- Windows: `%APPDATA%\Claude\claude_desktop_config.json`. If Claude Desktop was
  installed from the Microsoft Store, it's in the app's own folder instead:
  `%LOCALAPPDATA%\Packages\Claude_<id>\LocalCache\Roaming\Claude\claude_desktop_config.json`.
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`.

Claude Desktop may also have a button that opens the file; where it sits in the
app changes between versions.

- Claude Desktop's config only starts local programs, so the entry runs
  [`mcp-remote`](https://github.com/geelen/mcp-remote) with `npx` to reach the
  server. It needs Node.js on the machine running Claude Desktop.
- The token is written into `claude_desktop_config.json`, in your user profile,
  so keep that file out of source control. After **KX: Regenerate MCP token**,
  generate it again and replace the entry.
- If VS Code runs in WSL, Claude Desktop on Windows reaches the server through
  WSL's localhost forwarding, which is on by default.
- Claude in a browser (claude.ai) can't use the server: its connectors run on
  Anthropic's servers, which can't reach your machine.

### Codex

Run **KX: Generate MCP config** and pick **Codex**. Paste the copied block into
`~/.codex/config.toml`, which Codex reads in every project, then restart Codex.
It contains the token, so keep that file out of source control. Each workspace
has its own entry (`kdb-<workspace>`). After **KX: Regenerate MCP token**,
generate it again and replace the old block.
