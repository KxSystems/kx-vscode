---
type: Guide
title: Data Explorer
description:
  Show a q query's result as a table you can sort, page, copy and drill into,
  without running the query again.
tags: [kdb, vscode, data-explorer, q, results]
timestamp: 2026-12-23
---

# Data Explorer

Run a line of q and look through its result as a table: sort it, page through
it, copy cells into a spreadsheet, and click into nested values.

For example, with the cursor on this line in a q file:

```q
select from trade where date=.z.d
```

press `ctrl`+`alt`+`d` (`⌘`+`⌥`+`d` on macOS). The result opens in the Data
Explorer tab beside your editor, and the focus stays in your editor so you can
move on to the next line.

The query runs once. Sorting, paging and drilling read the result kept on the q
process, so a slow query isn't run again and a query that changes data doesn't
change it twice.

## Get started

1. **Connect** a q file to a kdb+ or KDB-X connection, as usual.
2. **Select** some q, or put the cursor on a line.
3. **Press** `ctrl`+`alt`+`d`, or run **KX: Open in Data Explorer** from the
   Command Palette.

There is one Data Explorer tab. Running another query replaces what it shows.

The first time you use it on a q process, the extension asks before installing
its small q module, `kxda`, on that host. See
[The kxda module](#the-kxda-module) below.

## What you can do

| To                         | Do this                                                                                     |
| :------------------------- | :------------------------------------------------------------------------------------------ |
| Sort by a column           | Click its header: descending, then ascending, then unsorted.                                |
| Page through rows          | Use the page controls. A page holds 250 rows.                                               |
| Select cells               | Click, drag or Shift+click for a block, Ctrl+click (`⌘`+click) to add or remove a cell.     |
| Copy                       | `ctrl`+`c` (`⌘`+`c`) or right-click **Copy**. It pastes as a table into a spreadsheet.      |
| Look inside a nested value | Click an underlined cell, or right-click **Drill Into Value**. The breadcrumb goes back up. |
| Widen a column             | Drag a header's edge, double-click it to fit, or right-click **Fit Column to Data**.        |
| Run a different query      | Edit the bar at the top and press `ctrl`+`d` (`⌘`+`d`). Enter adds a new line.              |

Long values are cut at 40 characters; hover over a cell to see all of it.

## Plots

**Plot Type**, at the right of the breadcrumb, shows the result as a **Table**
(the default) or a **Heatmap**. Each plot is drawn at once from the first
columns it can use. Change its settings on the line above it, then click
**Plot**. Hover over a control to see what it sets.

Hover over a plot to see what's under the mouse. Click to drill into those rows:
the plot is drawn again over just them, and the breadcrumb shows their ranges in
short, for example `All rows › Heatmap › price 190–192 · size 100–400`. Hover
over the crumb to see the full ranges. Switch **Plot Type** to **Table** to see
those rows, and click a crumb to go back up. Each plot type keeps its own
settings while you drill, go back and switch between them.

### Heatmap

A heatmap counts the rows in each cell of a grid over two numeric or temporal
columns. Brighter cells hold more rows.

- For **X** and **Y**, pick the column, a **Linear** or **Log** scale, and the
  bins: a number of **Bins**, or a **Width** in the column's units, such as
  `10`, or `0D00:05` for five minutes of a timestamp.
- Pick a **Linear** or **Log** **Gradient** for the colours.

Click a cell to drill into its rows.

### What plots need

Plots are drawn by matplotlib on your q process, so the process needs:

- **PyKX loaded** (`\l pykx.q`). Python runs inside q through PyKX.
- **matplotlib installed** in the Python environment PyKX uses
  (`pip install matplotlib`).

If either is missing, the plot area says so. The binning runs in q, over the
result kept there, so only the counts reach Python.

## The kxda module

The Data Explorer keeps results on your q process with a small q module called
`kxda`, which ships with the extension. It holds q code only, none of your data.

- If the process already has it, or it is installed on the host, it is used.
- Otherwise the extension asks before installing it, in `~/.kx/mod` or the first
  folder on the process's module search path. Choose **Install and load**, and
  the answer is remembered for that connection.
- After an extension update, a process still running an older copy shows a
  notice offering to reload it, when you connect to it or first use the explorer
  there. It shows again if something fails because the copy is old, and an agent
  is told, so it can tell you. Reloading clears the results kept there.

Results are freed when you close the tab, or after 30 minutes unused. An open
tab keeps its result. If a result has gone, the tab offers **Run again**.

## Agents

AI agents connected through the [MCP Server](mcp-server.md) can open the Data
Explorer, sort, page and drill in it, and read what it shows, including the
cells you selected. When you ask for a plot, they show the result as a heatmap,
change its settings, drill into it, and can look at the image. They can only do
this on connections you have allowed for MCP.

## What it can't do yet

- **Python, SQL or the REPL.** It works with q files on a kdb+ or KDB-X
  connection.
- **Keep results on kdb Insights Enterprise.** On Insights it shows at most
  10,000 rows, and each drill runs the query again.
- **Select or copy across pages.** Selecting, copying and fitting columns cover
  the page you see.
- **Other plots.** Heatmap is the only plot type so far, and it bins numeric and
  temporal columns, not symbols.

## Commands

| Command                                         | What it does                                                    |
| :---------------------------------------------- | :-------------------------------------------------------------- |
| **KX: Open in Data Explorer**                   | Runs the selection or current line and shows it as a table.     |
| **KX: Reset Data Explorer Backend Permissions** | Forgets your answers about installing `kxda`, so it asks again. |

## Settings

| Setting                        | Default | What it does                                                                                     |
| :----------------------------- | :------ | :----------------------------------------------------------------------------------------------- |
| `kdb.dataExplorer.loadBackend` | `ask`   | Whether to install `kxda` on a host: `ask`, `always`, or `never` (use it only if already there). |

For how the cache works, its limits and the design decisions behind it, see
[Data Explorer Internals](../developer/data-explorer.md).
