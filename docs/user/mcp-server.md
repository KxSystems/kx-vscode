---
type: Guide
title: MCP Server
description:
  Let AI agents such as GitHub Copilot, Claude Code and Codex run q on the kdb
  connections you choose.
tags: [kdb, vscode, mcp, ai, agents, copilot]
timestamp: 2026-12-23
---

# MCP Server

Ask an AI agent about your data in plain English, and it answers by running q on
your own kdb processes.

For example, with a connection to your tick process open, you could ask:

> Which five symbols traded the most volume today, and how does that compare
> with their average over the last week?

The agent looks at the tables on that connection, writes the q, runs it, and
explains the result. If the query fails, it reads the q error and tries again.

This works with GitHub Copilot, Claude Code, Claude Desktop and Codex, through
the [Model Context Protocol](https://modelcontextprotocol.io) (MCP). Agents can
only use connections you have chosen, and only while you are connected to them.

> **Agents run real q.** A query can change data or files on the process, just
> as it could from your own session. Only allow connections where you are happy
> for that to happen, such as a development or read-only process.

## Get started

1. **Connect** to a kdb+ or KDB-X process in the **Connections** view of the KX
   sidebar, as usual.
2. **Allow access**: right-click the connection and choose **Allow MCP access**.
   The connection now shows **MCP**.
3. **Set up your agent** (once): see [below](#set-up-your-agent).
4. **Ask** your agent a question about that connection's data.

To stop an agent using a connection, right-click it and choose **Remove MCP
access**. This takes effect at once and leaves your own connection open. **KX:
Remove MCP access from all connections** turns it off everywhere.

Access is remembered across restarts.

## What the agent can do

The server gives agents these tools:

| Tool                      | What it does                                                                                  |
| :------------------------ | :-------------------------------------------------------------------------------------------- |
| `list_connections`        | Lists the connections that are allowed and connected.                                         |
| `run_q`                   | Runs q on one of those connections and returns the console output or q error.                 |
| `show_in_data_explorer`   | Runs q and shows you the result as a table in the Data Explorer.                              |
| `get_data_explorer_state` | Reads what a Data Explorer tab shows, including the cells you selected.                       |
| `update_data_explorer`    | Changes what a Data Explorer tab shows: a new query, drill in or back, sort, or another page. |
| `get_plot_image`          | Gets the image of the plot the Data Explorer shows, for the agent to look at.                 |

You don't call these yourself: the agent picks them when your question needs
your data. If you want to be sure it uses them, mention it, for example "use
`run_q` on my `tick` connection".

The Data Explorer tools work with the [Data Explorer](data-explorer.md). On an
allowed connection, agents can also read a Data Explorer tab you opened yourself
with `ctrl`+`alt`+`d`, including its query and the cells you selected. Keep
credentials out of queries you open there, as you would out of the agent's chat.

### Plots

Ask for a plot, for example "show a heatmap of price against size from `trade`
on my `tick` connection", and the agent opens the data in the Data Explorer as a
[heatmap](data-explorer.md#heatmap), drawn by matplotlib on that q process. It
can change the heatmap's columns, scales and bins, and drill into a cell, as you
can, or into a band of cells, such as "drill into the $70 band". The image goes
to you, not to the agent, unless it asks for it with `get_plot_image`, so it
doesn't use up the agent's context.

The q process needs **PyKX loaded** (`\l pykx.q`) and **matplotlib installed**
in the Python environment PyKX uses. If either is missing, the agent is told,
and tells you how to fix it.

## What the agent can't do

- **Use kdb Insights Enterprise or REPL connections.** Only kdb+ and KDB-X
  connections are supported for now.
- **Work across several VS Code windows.** The MCP server runs in one window at
  a time, so agents only reach the connections in that window. To move it,
  choose **Serve from this window** in the window you want.
- **Run Python or SQL.** `run_q` takes q only. Heatmaps are drawn in Python, but
  by the extension, not from the agent's code.

## Set up your agent

Run **KX: Generate MCP config** from the Command Palette and pick your agent.
You only need to do this once per agent.

| Agent              | What to do                                                                                                                                          |
| :----------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| **GitHub Copilot** | Nothing. Copilot finds the server by itself. VS Code asks you to trust it the first time.                                                           |
| **Claude Code**    | Click **Add to Claude Code**, then start a new conversation. This covers both the Claude Code CLI and the Claude Code VS Code extension.            |
| **Codex**          | Click **Copy and open config.toml**, paste the copied block into the file, save it and restart Codex.                                               |
| **Claude Desktop** | Click **Copy**, add the copied entry to `mcpServers` in `claude_desktop_config.json`, then quit and reopen Claude Desktop. Needs Node.js installed. |

Claude Desktop's config file is at:

- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`

VS Code must be open, with the KX sidebar loaded, for any agent to reach your
connections.

## Keep your token private

The config holds a secret token that lets an agent run q on your allowed
connections. Never paste it into an agent's chat. Keep Codex and Claude Desktop
config files out of source control.

If you think the token has leaked, run **KX: Regenerate MCP token**. Copilot and
Claude Code pick up the new token by themselves. Codex and Claude Desktop still
hold the old one, so the notification offers **Regenerate config** (or
**Generate MCP config**): pick the agent and replace its old entry with the new
one, as when you first set it up.

## Stop long-running queries

An agent query that runs longer than `kdb.mcp.queryTimeoutSeconds` (60 seconds
by default) is reported to the agent as timed out, but the extension can't
cancel it in q. To have q stop it, set a timeout on the process to the same
value:

```q
\T 60
```

The extension warns you if a connection has no timeout set.

Agents also have their own time limit for a tool call, which must be longer than
the query timeout. Codex's config is set up for you. For Claude Code, set the
environment variable `MCP_TOOL_TIMEOUT=72000` (in milliseconds) before starting
it.

## Troubleshooting

- **The agent can't see any connections.** Check that you are connected to the
  connection in the KX sidebar and that it shows **MCP**. With several windows
  open, choose **Serve from this window** in the window where your connections
  are.
- **The agent can't reach the server after restarting VS Code.** Open the KX
  sidebar to load the extension. In Claude Code, run `/mcp` to reconnect.
- **The port is in use.** If another program holds port `7464`, the extension
  offers another one. Run **KX: Generate MCP config** again afterwards.

Every agent query is logged in the **kdb** output channel.

## Commands

| Command                                        | Where                    | What it does                                                            |
| :--------------------------------------------- | :----------------------- | :---------------------------------------------------------------------- |
| **Allow MCP access**                           | Right-click a connection | Lets agents use that connection.                                        |
| **Remove MCP access**                          | Right-click a connection | Stops agents using that connection, at once.                            |
| **KX: Remove MCP access from all connections** | Command Palette          | Stops agents using any connection.                                      |
| **KX: Generate MCP config**                    | Command Palette          | Sets up an agent to reach the server. Run it again if the port changes. |
| **KX: Regenerate MCP token**                   | Command Palette          | Replaces the secret token, for example if it may have leaked.           |

## Settings

| Setting                       | Default | What it does                                             |
| :---------------------------- | :------ | :------------------------------------------------------- |
| `kdb.mcp.enabled`             | `true`  | Turns the MCP server on or off.                          |
| `kdb.mcp.queryTimeoutSeconds` | `60`    | How long q gets to run an agent query.                   |
| `kdb.mcp.maxOutputChars`      | `20000` | The most output an agent gets back; longer is cut short. |
| `kdb.mcp.port`                | `7464`  | The local port the server listens on.                    |

For the full details of how the server behaves, see the developer notes on
[MCP Server Internals](../developer/mcp-server.md).
