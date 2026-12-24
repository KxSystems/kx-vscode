---
type: Developer Note
title: MCP Server Internals
description:
  The full behaviour of the kdb extension's MCP server — access rules, timeouts,
  windows, ports, tokens and each agent's config.
tags: [kdb, vscode, mcp, ai, agents, copilot, developer]
timestamp: 2026-12-23
---

# MCP Server Internals

The detailed reference for the MCP server: every rule and edge case. For the
short user guide, see [MCP Server](../user/mcp-server.md).

The extension includes a
[Model Context Protocol](https://modelcontextprotocol.io) server, so AI agents
can query the q processes you have connected to and allowed. An agent can run q
on those connections, and the q it runs can change data and files on that
process.

## What an agent can use

The server only uses a connection that is both:

1. **allowed**: MCP access is turned on for that connection, and
2. **connected**: you have connected to it in the **Connections** view of the KX
   sidebar in this window.

It never opens, reopens or logs in to a connection itself, and both conditions
are checked on every call. Passwords never pass through MCP. Only kdb+/KDB-X
connections are supported; Insights and REPL connections aren't yet.

## Tools

| Tool                      | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_connections`        | Lists the connections that are allowed and connected.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `run_q`                   | Runs q on a connection and returns console-style text or the q error.                                                                                                                                                                                                                                                                                                                                                                                          |
| `show_in_data_explorer`   | Runs q on a connection and shows the result to you in the Data Explorer, keeping it in q: as a table, or with `plot: "heatmap"` as a heatmap (see [Data Explorer Internals](data-explorer.md#plots)). The agent gets the tab's id, how long the query took, the row count, the page, the columns and the plot's settings, not the values or the image.                                                                                                         |
| `get_data_explorer_state` | What a Data Explorer tab shows: query, connection, when it ran, drill path, sort, page, columns, and the cells you selected, with their values (up to 100). In place of the data, q expressions the agent can run with `run_q` for the whole value shown and for the page you see.                                                                                                                                                                             |
| `update_data_explorer`    | Changes what a Data Explorer tab shows: runs a new query in it, goes back up the drill path, drills into a cell, sorts by a column (descending, ascending or none), or shows another page. Agents are told to call it whenever you ask them to sort, rather than running the query again. The result is kept in q, so sorting, drilling and paging don't run the query again or change the data in q. A new query runs as `run_q` does, so it can change data. |
| `get_plot_image`          | The plot the Data Explorer shows, as a PNG image , for the agent to see. Refused when the tab shows a table.                                                                                                                                                                                                                                                                                                                                                   |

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
- The Data Explorer tools (see
  [Data Explorer Internals](data-explorer.md#agents-mcp)) act on the open Data
  Explorer tab, in the window that serves MCP. `get_data_explorer_state` and
  `update_data_explorer` refuse when the tab shows a query on a connection that
  isn't allowed for MCP. An agent's query runs once, through the same checks and
  timeout as `run_q`, and its result is kept in q, as one you run yourself is:
  sorting, paging and drilling into it don't run it again.
- On an allowed connection, agents can use the Data Explorer even when you
  opened it yourself with `ctrl`+`alt`+`d`. They can read the query text and the
  cells you selected with their values (up to 100), read the whole result kept
  in q, and run a new query in the tab, drill into it, sort it or change its
  page. Keep credentials out of queries you open there, as you would out of the
  agent's chat.

Every call is logged to the **kdb** output channel.

## Query timeout on the q process

`kdb.mcp.queryTimeoutSeconds` (default 60) is the time q gets to run an agent
query. With `\T` set to the same value, q stops the query at that limit and
returns `'stop`. The extension waits 2 seconds longer than the setting, only so
that the error can reach it; that is not extra time for q. If q's `\T` is
shorter, q stops the query first.

The agent is told which of two things happened:

- **q confirmed the stop.** q returned `'stop` at its `\T` limit: "The q process
  stopped the query after its 60-second timeout." The query is no longer
  running. q also returns `'stop` for an interrupt or from application code, so
  a `'stop` that doesn't arrive at about the `\T` limit is reported as stopped,
  not timed out.
- **q didn't answer.** The extra 2 seconds ran out with no response: "The query
  exceeded its configured 60-second timeout. q did not confirm that execution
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
  The 12 is the 2-second grace period above plus a 10-second margin
  (`AGENT_MARGIN_SECONDS` in `qTimeout.ts`), so that Codex is still waiting when
  q's `'stop` or the extension's timeout message arrives. Regenerate the config
  after changing the setting.
- **Other agents** (Claude Code, Copilot): the generated config can't set a
  timeout for them, so set it in the agent. Claude Code reads it from the
  `MCP_TOOL_TIMEOUT` environment variable, in milliseconds, for example
  `MCP_TOOL_TIMEOUT=72000`. For Copilot, check its MCP settings.

## Allowing a connection

Right-click a kdb connection in the **Connections** view of the KX sidebar and
choose **Allow MCP access**. The first time, a confirmation explains what this
means. Allowed connections show **MCP** in the explorer. Access is saved across
restarts, and can be allowed whether or not the connection is open. Renaming a
connection keeps its access; changing its host or port, or removing it, clears
access.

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
- The extension loads when you open the KX sidebar, a q file or a kdb command,
  not as soon as VS Code opens. If an agent can't reach the server after VS Code
  restarts, open the KX sidebar. Agents that gave up while the server was down
  may need reconnecting; in Claude Code, use `/mcp`.
- Every request needs a bearer token, which is kept in VS Code's secret storage
  and shared by all windows. **KX: Regenerate MCP token** replaces it.
- Keep the token secret: anything on your machine that has it can run q on your
  allowed connections. Only paste a generated config where it belongs, in a
  terminal or the agent's config file, never in an agent's chat, where it's sent
  with the conversation and saved in its history. **KX: Generate MCP config**
  shows the config in a notification, and its **Copy** button puts the token on
  the clipboard, where clipboard history tools can keep it: Windows clipboard
  history (Win+V) keeps it, and syncs it to your other devices if clipboard sync
  is on. Clear the clipboard history after pasting, or turn it off. Claude
  Code's setup has no token in it, so nothing secret goes on the clipboard, on a
  command line or into your shell history (see [Claude Code](#claude-code)). If
  the token may have leaked, run **KX: Regenerate MCP token**.

### One window at a time

Connections belong to the window they're opened in, so only one window serves
the MCP server at a time, on one port, and agents reach only that window's
connections. MCP access is saved for every window, like the connections
themselves.

- The first window to start the server serves it. Another window that tries says
  the server is already running in that window, and offers **Serve from this
  window**. It says so again whenever a different window is serving; while the
  same one is, later attempts are only logged. That asks the serving window to
  stop, and it says the server moved and offers the same button to move it back.
  Agent configs keep working, since the port and token stay the same.
- A window that isn't serving also tries again the next time it connects or is
  focused, so it takes over once the serving window closes.
- Every window starts the server when it opens, since access is saved for all of
  them, so the first to open serves even with nothing connected. A window
  serving no connected connection moves the server, without asking, to the
  window where you connect one with MCP access, and the window it leaves says
  so. Until then the other windows only log that it runs elsewhere.
- Copilot is told about the server in the window that serves it.

### Port

- The server listens on `kdb.mcp.port` (default `7464`), the same in every
  window. It's a user (machine) setting; a workspace can't set its own.
- If another program holds the port, a notification offers **Use port N**,
  **Choose port…** or **Don't start**. Suggested ports start 10 above the taken
  one, to stay clear of the ports next to it. The port you pick is saved in
  `kdb.mcp.port`, and agent configs need generating again for it.
- Every user on a machine shares `127.0.0.1`, so on a shared Linux server or SSH
  host another account's program could hold the port. A window only treats the
  port as served by another of your windows when that server proves it holds
  your MCP token (without sending it), or, on Linux, when it runs as your OS
  user (so a window still on an older kdb extension counts). If a program claims
  to be the kdb MCP server and can't prove it, the port notification says so:
  agents set up for that port may already have sent it the token. Stop them, and
  once the server is running run **KX: Regenerate MCP token** and generate their
  configs again.
- When you allow access and the server starts, a notification says which port
  it's running on and whether an agent is already set up for it. The extension
  reads the Claude Code (`~/.claude.json`), Codex (`~/.codex/config.toml`) and
  Claude Desktop config files in your home directory, only to look for an entry
  pointing at the port; it never changes them. If none is set up, the
  notification offers **Generate MCP config**.
- If an agent's config for the port has an old token, for example after **KX:
  Regenerate MCP token**, a warning offers **Regenerate config** whenever the
  server starts. It asks which agent to set up, marking the ones with the old
  token, so you can pick the agent you use now. To stop the warning for an agent
  you no longer use, remove the kdb-vscode entry from its config file.
- Starts you didn't ask for, such as VS Code opening, are otherwise quiet unless
  the server is on a port it hasn't used before.
- Under WSL or SSH remote, the extension reads the remote's home directory, so
  Claude Desktop running on your local machine isn't seen and is offered a
  config as if it weren't set up.

Agent configs are always named `kdb-vscode`, on any port, so an agent needs one
entry whichever folder is open. Generating a config replaces an existing
`kdb-vscode` entry, and any older entry for the port, such as one named `kdb` or
named after a folder or port by an earlier version. An entry named `kdb` for
another port is left alone, as it may be another kdb MCP server; remove it
yourself if it was set up by an earlier version.

### Copilot

Copilot needs no setup: the extension registers the server with VS Code, which
gives Copilot the address and token. VS Code asks you to trust the server the
first time it's used.

### Claude Code

Claude Code reads its own config, so it needs the server's address and token.
The CLI and the Claude Code VS Code extension share that config
(`~/.claude.json`), so one setup serves both. Run **KX: Generate MCP config**
and pick **Claude Code**, then:

- **Add to Claude Code** adds the server for you, for every project and window,
  like other MCP servers you've added for yourself. It runs
  `claude mcp add-json --scope user` itself, with the copy of `claude` the
  Claude Code extension bundles or, when that extension isn't installed, the
  `claude` on your PATH, including one installed with npm on Windows. Then start
  a new conversation, or run `/mcp`.
- **Copy** copies a `claude mcp add-json --scope user` command instead, to paste
  and run in a terminal where `claude` is installed. On Windows the command is
  for PowerShell, any version, not `cmd.exe`; elsewhere it's for bash, zsh or
  another POSIX shell. Copy is the only choice when no `claude` can be found,
  and is offered again if adding fails.

Both replace the `kdb-vscode` entry already in your Claude Code user
configuration (`~/.claude.json`), or one set up for the same port, and both say
so before you choose. When Claude Code already has such an entry, it's removed
first, as `claude mcp add-json` won't replace an entry with the same name. If
adding fails, the notification gives the reason Claude Code reported; any
existing entry has already been removed by then, so Claude Code has no kdb MCP
server until it is added. To check what Claude Code has, run
`claude mcp get kdb-vscode` or `claude mcp list`.

The entry doesn't hold your token. The extension saves the token in a file only
you can read, `mcp-headers.json` in VS Code's storage for the kdb extension, and
the entry's `headersHelper` command prints that file each time Claude Code
connects. So the token is never passed to `claude`, where other users on a
shared host could read it from the process list, and isn't kept in
`~/.claude.json`. The file is in your home directory, never in a project folder.
These are the default locations; VS Code Insiders, portable mode,
`--user-data-dir`, and Snap or Flatpak installs keep VS Code's storage
elsewhere, and the extension uses wherever VS Code's is:

| VS Code                  | `mcp-headers.json` is in                                              |
| ------------------------ | --------------------------------------------------------------------- |
| Linux                    | `~/.config/Code/User/globalStorage/kx.kdb/`                           |
| macOS                    | `~/Library/Application Support/Code/User/globalStorage/kx.kdb/`       |
| Windows                  | `%APPDATA%\Code\User\globalStorage\kx.kdb\`                           |
| Remote-SSH or WSL window | `~/.vscode-server/data/User/globalStorage/kx.kdb/` on the remote side |

After **KX: Regenerate MCP token**, the extension rewrites the file, and Claude
Code uses the new token from its next connection, with nothing to set up again.
If the file is removed, for example by reinstalling the extension or clearing VS
Code's storage, the extension makes it again the next time the server starts, as
long as Claude Code's `kdb-vscode` entry still reads it. Any version of Claude
Code that supports `headersHelper` works, so it needn't be updated first.

### Claude Desktop

Run **KX: Generate MCP config** and pick **Claude Desktop**, then click **Copy**
on the notification. Add the copied `kdb-vscode` entry to `mcpServers` in Claude
Desktop's config file, `claude_desktop_config.json`. If the file doesn't exist
yet, create it and paste the copied text as the whole file. Then quit Claude
Desktop fully (on Windows, from the system tray too) and reopen it.

Where the file is:

- Windows: `%APPDATA%\Claude\claude_desktop_config.json`. If Claude Desktop was
  installed from the Microsoft Store, it's in the app's own folder instead:
  `%LOCALAPPDATA%\Packages\Claude_<id>\LocalCache\Roaming\Claude\claude_desktop_config.json`.
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`.

Claude Desktop may also have a button that opens the file; where it sits in the
app changes between versions.

- Claude Desktop's config only starts local programs, so the entry runs
  [`mcp-remote`](https://github.com/geelen/mcp-remote) with `npx` to reach the
  server. It needs Node.js on the machine running Claude Desktop. The version is
  pinned (`mcp-remote@0.16.6`), so a new npm release isn't fetched and run with
  your token each time Claude Desktop starts.
- The token is written into `claude_desktop_config.json`, in your user profile,
  so keep that file out of source control. After **KX: Regenerate MCP token**,
  generate it again and replace the entry.
- If VS Code runs in WSL, Claude Desktop on Windows reaches the server through
  WSL's localhost forwarding, which is on by default.
- Claude in a browser (claude.ai) can't use the server: its connectors run on
  Anthropic's servers, which can't reach your machine.

### Codex

Run **KX: Generate MCP config** and pick **Codex**, then click **Copy** on the
notification, or **Copy and open config.toml** to also open the file in an
editor (as a new file, when it doesn't exist yet). Paste the copied block into
`~/.codex/config.toml`, which Codex reads in every project, then restart Codex.
The CLI, the Codex VS Code extension and the Codex app share that file, so one
entry serves all of them. It contains the token, so keep that file out of source
control. After **KX: Regenerate MCP token**, generate it again and replace the
old block.
