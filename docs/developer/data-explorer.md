---
type: Developer Note
title: Data Explorer Internals
description:
  The full behaviour of the Data Explorer — the table, drilling, the kxda result
  cache, loading and updating it, limits, secured processes, agents and the
  decisions behind them.
tags: [kdb, vscode, data-explorer, kxda, mcp, developer]
timestamp: 2026-12-23
---

# Data Explorer Internals

The detailed reference for the Data Explorer: every rule and edge case. For the
short user guide, see [Data Explorer](../user/data-explorer.md).

The Data Explorer shows the result of a q query as an interactive table in its
own tab. You can sort it, page through it, select and copy cells, and drill into
nested values. Agents connected through the extension's
[MCP server](mcp-server.md) can open, change and read the same tab.

## Where the code is

| File                                            | What it holds                                                                                       |
| :---------------------------------------------- | :-------------------------------------------------------------------------------------------------- |
| `src/commands/dataExplorerCommand.ts`           | `openDataExplorer`, running a query, paging, sorting and drilling, holding and renewing the result. |
| `src/panels/dataExplorer.ts`                    | `DataExplorerPanel`, the one reused webview tab, and how it acts on what it shows.                  |
| `src/webview/components/kdbDataExplorerView.ts` | `KdbDataExplorerView`, the Lit table: headers, selection, copy, widths, breadcrumb, query bar.      |
| `src/models/dataExplorer.ts`                    | Shared types: drill steps and paths, `EXPLORER_PAGE_SIZE` (250).                                    |
| `src/utils/kxda.ts`                             | Loading, installing and stamping the `kxda` module, and its load errors.                            |
| `src/services/kxdaAccess.ts`                    | `kdb.dataExplorer.loadBackend` and the per-connection leave to install `kxda`.                      |
| `resources/q/mod/kxda/init.q`                   | The `kxda` module itself.                                                                           |
| `src/services/mcp/tools.ts`                     | The `show_in_data_explorer`, `get_data_explorer_state` and `update_data_explorer` MCP tools.        |

Tests mirror these under `test/suite/`, and `test/q/tests/kxda.quke` tests the
module in q (`npm run q-test`).

## Opening it

- **Ctrl+Alt+D** (⌘⌥D on macOS) in a q editor runs the selection, or the line
  under the cursor when nothing is selected, and shows the result in the Data
  Explorer. It is also **KX: Open in Data Explorer** in the Command Palette.
- There is one Data Explorer tab. Running another query brings that tab forward
  with the new result, and keeps the focus in the editor, so the user can move
  on to the next line.
- A blank line shows an empty table. A tab opened from a blank line runs its
  query bar on the connection of the file it was opened from.
- The query runs on the connection the file runs on, in the namespace (`\d`) in
  force above it.

## The table

- **Columns** have the same layout as the KDB Results view, with a `#` row
  number column first, counting from 0. Under each name is its type and
  attribute, for example `longs (s)`. Key columns are tinted and marked `key`.
- **Other results** are laid out as a table too: a dictionary as key and value
  columns, a list as one column, an atom as one value. Functions show as their
  kind (lambda, unary, dynamicload and so on), as in the KDB Results view.
- **Strings and images:** a string is shown whole, as one value. An image result
  gets a message: the explorer shows tables.
- **Row count:** the tab shows how many rows the result has, and which rows the
  current page holds.
- **Paging:** 250 rows a page. Only the page shown is sent from q.
- **Sorting:** click a header to sort descending, again for ascending, and again
  to take the sort off. On a kdb connection, q sorts the whole result, as its
  own `xasc` and `xdesc` do. Equal values keep their order. Row numbers don't
  sort.
- **Column widths:** values are cut at 40 characters, with the full value in a
  tooltip. Column names are never cut. Drag a header's edge to resize a column,
  or double-click it to fit. Right-click for **Fit Column to Data**, **Fit All
  Columns to Data** (up to 1000 characters) and **Reset Column Widths**.
- **Selection:** click a cell; Shift+click or drag selects a block; Ctrl+click
  (⌘+click) adds or removes a cell. Headers select the same way, the `#` header
  too, and a drag or Shift+click can run from the headers into the cells. A
  plain click on a header still sorts. Escape, or a click away from the table,
  clears the selection; a click in the query bar or on the page controls keeps
  it. Moving to another page of a result kept on q clears it, as only the page
  on screen is loaded.
- **Copy:** Ctrl+C, ⌘C or **Copy** on the right-click menu. Selected header
  names go on the first line, above the selected values, as a spreadsheet copies
  a block. One cell copies as its value. A block copies in two forms:
  spreadsheets, documents and chats get a plain HTML table, every value in the
  same font, with a value of several lines kept in one cell; text editors get
  tab-separated text, quoted as the KDB Results view's CSV export quotes it, and
  a value is quoted only when it holds a tab or line break, so a q string like
  `"a\"b"` pastes as itself.
- **The right-click menu** on the table has the explorer's own **Copy** in place
  of VS Code's Cut, Copy and Paste, as Cut and Paste do nothing on a table. The
  query bar keeps VS Code's own.
- **Errors** are shown in place of the table, laid out as q gives them, so the
  caret stays under the spot it points to.
- **Starting again:** a new query, or a step down or back up, resets the column
  widths and the selection. A connection that isn't connected is named in the
  message.

## Drilling into nested values

- A cell that holds a nested value (a list, dictionary or table in a cell) is
  underlined in blue when the mouse is over it. Click it, or right-click and
  pick **Drill Into Value**, to open that value as a table of its own.
  Ctrl+click or Shift+click selects such a cell instead.
- A breadcrumb under the query bar shows the way down, for example
  `All rows › row 3 · trades`. Click a crumb to go back up to it. Each level
  keeps the sort it had.
- Drilling reads the result kept in q. It never runs the query again.
- There is no depth limit: a drill can go on as long as a cell holds another
  nested value.

## The query bar

- The bar at the top shows the query. Edit it and press **Ctrl+D** (⌘D) to run
  it on the tab's connection, as the user, even in a tab an agent opened. Enter
  adds a line; the bar grows to three lines, then scrolls.
- Typing `` `col xasc <the query shown> `` or `` `col xdesc <the query shown> ``
  sorts the table already there, rather than running anything: on q from the
  kept result, or in the tab on Insights. This works for the query shown at the
  top level, by one of its columns; anything else, such as a sort on several
  columns, runs in q.

## When the query ran, and expired results

- The status line says when the query ran and how long it took, for example _Ran
  in 4.2 s at 14:05 · cached_. It changes only when the query runs again, not on
  a sort, page or drill.
- A result unused for a while is removed from q (see
  [Limits and clean-up](#limits-and-clean-up)). Coming back to it, the tab says
  the result is no longer available and offers **Run again**, which runs the
  query and puts back the sorts and drills. It is never run again by itself,
  because the query may be slow or give a different answer.

## Not supported yet

- **Python:** q editors only. A Python editor gets a message.
- **The REPL:** a file that runs on the REPL gets a message asking for a kdb
  connection.
- **kdb Insights Enterprise:** queries run on the scratchpad only, whatever
  target is picked for the file. Results are not kept on Insights, so each drill
  runs the query again, and the status line says so. Sorting and paging don't
  run it again. Drilling there needs a query that fits on one line. Insights
  sends at most 10,000 rows of a result; a larger one shows its first 10,000,
  with a message saying why and how to see more (refine the query, or select a
  range of rows). Insights' own "truncated to TABULAR_LIMIT" warning isn't shown
  for this cut, since it names the wrong limit.
- **SQL files** and **query history** (explorer runs aren't added to it).
- **Across pages:** selection, copy and fitting a column only cover the page
  shown.

## The result cache: the `kxda` module

### Why

A query can be slow, and need not give the same answer twice (live data, random
numbers, a query that inserts rows). So the explorer runs a query once, keeps
its result in the q process, and reads that result for every page, sort and
drill. Before the cache, every drill ran the whole query again, repeating its
side effects and sometimes drilling into a value that was never in the table
clicked.

### What it is

- A KDB-X module named `kxda`, written for this extension, loaded into the
  `.kxda` namespace. It ships with the extension in `resources/q/mod/kxda/`.
- Each Data Explorer tab has its own entry, keyed by the tab's GUID, which holds
  the query's result once. Sorts and drills are kept as row indexes into it, not
  as copies, so sorting a large table doesn't double the memory it takes.
- Results stay in q as q data. Its functions return q data, not text: only the
  page shown is formatted, by the extension, and sent.
- It exports `version`, `stamp`, `open`, `steps`, `info`, `page`, `rowIds`,
  `cache`, `drop`, `touch`, `limits` and `setLimits`.
- It uses nothing from KDB-X but its module loader (`use`), so it can also be
  loaded as a plain script under `\d .kxda` on kdb+ 4.1.

### Loading it onto a process

The module is loaded the first time the explorer is used on a connection, not on
connect, so connections that never use the explorer get nothing.

1. **Already there:** if the process has `.kxda` (the user, the owner or an
   earlier run loaded it), it is used.
2. **Installed on the host:** if a copy is on the process's module search path
   (`.Q.m.SP`), it is loaded. A copy the owner installed is never written over.
3. **Not there:** the extension asks before writing anything. The question names
   the connection and the folder, and says the file holds the Data Explorer's q
   code and none of the user's data. It installs to `~/.kx/mod/kxda` when that
   folder is on the search path, otherwise to the search path's first folder.
   From then on, any q session on that host can load it with ``.kxda:use`kxda``.

**Install and load** is remembered for that connection, updates included.
Closing the question remembers nothing, so it is asked again next time. The
answer follows a renamed connection, but not a new host or port, and goes when
the connection is deleted.

- **Setting:** `kdb.dataExplorer.loadBackend` is `ask` (the default), `always`
  or `never`. It is an application setting only, so a workspace's settings can't
  turn it on.
- **Reset:** **KX: Reset Data Explorer Backend Permissions** forgets every
  answer. It shows only when the setting is `ask`.
- **Refused or failed:** the tab says the backend isn't loaded, with q's error
  and what it means, and how to install `kxda` by hand.
- **A different `.kxda`:** if the process has a `.kxda` that lacks a function
  the explorer needs (one loaded by hand, or an old copy), the message says so
  and suggests restarting the q process.

### Updates

The copy the extension installs is stamped, on its first line and in `stamp`,
with `kx-vscode <extension version> sha1:<hash of the module>`, so the extension
can tell its own copy, and which build, from any other.

- An older copy on the host is replaced when the explorer next loads it, under
  the same leave as installing it. A copy from a newer extension is left alone.
- A process already running an older copy keeps using it. A notice says so, once
  per connection a session, with **Reload kxda** and **Keep Using It**: on
  connecting, where the process has kxda loaded already (`peekKxda`, which only
  reads its stamp, so a process without kxda is still left alone until the
  explorer is used), or at the explorer's first load. It shows again when a call
  fails for a function the old copy hasn't, which would otherwise ask to run the
  query again, to the same copy. An agent's reply carries a `kxda` note saying a
  reload is waiting. Reloading drops every result kept on that process, for
  every tab, window and agent using it, which the notice says. So the extension
  never reloads by itself, and doesn't offer it when `loadBackend` is `never`.

### Limits and clean-up

- Closing the tab removes its result from q at once (`drop`).
- A result unused for **30 minutes** expires. An open tab renews its result
  (`touch`) every third of the time to live, at least once a minute, so it
  doesn't expire while VS Code shows it; expiry only catches results left behind
  by a closed window, a lost connection or a laptop asleep. Expired entries are
  swept at the start of each call.
- A process keeps at most **1 GB** and **20 results**. Past either, the least
  recently used are evicted. A result bigger than the whole limit is kept cut
  down, and the tab says so.
- These limits are set in q, not in VS Code, because how much memory a server
  gives up is its owner's decision:
  ``.kxda.setLimits[`ttl`cap`count!(0D00:30;1024*1024*1024;20)]``.

### Secured processes and versions

- On a process that only accepts named functions (the `.vscode` API in
  `vscode.q`; see [secure-processes.md](../../secure-processes.md)), the
  explorer's calls go through the same API as the user's own queries. They work
  once `.kxda` is loaded, unless the owner's evaluator refuses them. That is the
  owner's decision.
- **No version gates:** nothing is refused because of its kdb+, KDB-X or `kxda`
  version. If it works, it is allowed. If loading or a call fails, the user (or
  an agent) gets q's error and an explanation.

## Plots

- **Plot Type** in the bar (`PLOT_TYPES` in `src/models/dataExplorer.ts`) shows
  the value as a table or a heatmap. A change is a `plotType` step on the tab's
  path and kxda's trail, so going back takes it off; kxda leaves the data as it
  is for it.
- Each drawn plot type is a `PlotKind` in `src/utils/plotKinds.ts`: its default
  settings, how a change from the form or an agent is checked, the kxda call
  that reduces the rows, reading its reply, the Python that draws it, and a
  drill. Each type's code is in its own file (`heatmap.ts`) on shared pieces in
  `plots.ts`: binned-axis settings, the inks, the categorical palette, the
  Python frame (`plotPython`) and the PNG layout chunk.
- Settings are kept per plot type and belong to the query, not the trail
  (`plots` in `dataExplorerCommand.ts`): drilling, going back and switching type
  keep them, and the plot follows the value shown, drawn again after each step.
  A column the value shown hasn't, as after going back up a drill, is replaced
  by the first it has (`fit`).
- Drawing (`drawPlot`) is two calls. A kxda call reduces the rows of the step
  shown in q and keeps the result on the entry for `.kxda.plotted`: for a
  heatmap, `.kxda.bins` gives each axis's bins, low and high, and
  `counts[y][x]`. Whole numbers and temporals bin as longs, so a timestamp keeps
  its nanoseconds. Temporals come back as q text in the column's type, which IPC
  would otherwise turn into a JavaScript date without them; numbers come back as
  numbers. Then Python runs through `evaluatePy.q`, reads `.kxda.plotted`, and
  draws it with matplotlib as a PNG. Only that small result crosses into Python.

- The last 10 PNGs are kept in the extension, found by a hash of the plot data,
  the settings, the theme and the size, so going back up a drill shows the one
  drawn before without Python. The kxda call still runs each time, so
  `.kxda.plotted` is what the tab shows, and data changed on q draws anew.
- The webview measures the space it has for a plot and reports it with its pixel
  ratio (`plotSize`), and the next plot is drawn to fill it, at that ratio, so
  it is sharp and not scaled. matplotlib's constrained layout places the axes
  around their labels and writes where, with the Y axis's limits, into the PNG
  (a `kx-layout` text chunk, read by `pngLayout`), so the webview maps a point
  to what is under it: a heatmap's cell. A smaller tab shrinks the image, whole,
  until the next draw. Once a larger one has held its size for 400 ms the plot
  is drawn again to fill it, with the settings it was drawn with, keeping the
  image meanwhile. A hidden or minimised window reports no size, so a plot drawn
  then, as by an agent, keeps the last one.
- Axis ticks are round values (whole hours, month starts, 2.5, 5, 10 …) placed
  where they fall in the bins: bin i starts at the first bin's low value plus i
  widths (in decades on a log scale). A month column, which has no fixed width,
  keeps ticks at bin edges.
- A click is a `bounds` step (`within`, both ends included), and kxda keeps the
  rows in it as indexes, like a sort: a heatmap cell's low and high on both
  columns. An agent's `plot_drill` can also take a band, bounded on one column
  only, or a block of cells, from the first bin's low to the last one's high, or
  give the values themselves (`{from, to}`), which needn't match bin edges. A
  cell holding every row shown can't be drilled into, as it would show the same
  rows again.
- PyKX or matplotlib missing is explained ahead of the error (`plotErrorHint`).
- A tab whose result isn't kept on q (Insights) can't draw a plot.
- `evaluatePy.q` takes Python `bytes` that start with the PNG signature as an
  image, as `savefig` into a `BytesIO` gives, and makes them a byte vector,
  since PyKX would otherwise make them a q string.

## Agents (MCP)

Agents reach the explorer through the extension's MCP server, and see and change
the same tab the user does.

| Tool                      | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| :------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `show_in_data_explorer`   | Runs q and shows the result in the tab, kept in q, as a table or, with `plot: "heatmap"` and optional `settings`, a heatmap. The agent gets the tab's id, how long the query took, the row count, the page, the columns and the plot's settings, never the values or the image.                                                                                                                                                                                                                                                      |
| `get_plot_image`          | The plot the tab shows, as a PNG image . Refused for a table, whose data the agent reads through the `data` expression instead.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `update_data_explorer`    | Changes what the tab shows: runs a new query, goes back up the drill path, drills into a cell, changes the plot type or the plot's settings (`plot`), drills into a heatmap cell, or a band or block of cells (`plot_drill`: x and y each `{from, to}` values, a bin or `[first, last]`, one left out for the whole axis), sorts, or shows another page. Only a new query runs anything. For a drawn heatmap, `get_data_explorer_state` also gives a `summary` (each axis's bins that hold rows and the fullest cells), so an agent can explain it without `run_q` or the image. Agents are told to use it whenever they are asked to sort, or to drill into a heatmap cell or band, rather than run the query again filtered or change the bins. |
| `get_data_explorer_state` | What the tab shows: query, connection, when it ran, drill path (with plot type and bounds steps), sort, page, columns, the plot's settings, bins and image size, and the cells selected with their values (up to 100). In place of the data, q expressions the agent can run to read it, and `counts` for the plot's data.                                                                                                                                                                                                           |

- Only connections allowed for MCP. A tab showing a query on any other
  connection is refused, so its query and data never reach the agent.
- An agent's query runs once, with the same checks and timeout as `run_q`, and
  `show_in_data_explorer` is bounded by the MCP timeout. A drill, sort or page
  the user makes in a tab an agent opened is the user's, and isn't checked
  again. **Run again** in an agent's tab runs as the user.
- kdb connections and q only. Insights isn't supported through MCP yet.
- The tools act on the Data Explorer in the window that serves MCP.
- Each shown query gets its own agent id. An agent is told if another query
  replaced its own in the tab before it finished, and why a result was cut.
- The dialog for allowing MCP access on a connection says agents can use the
  Data Explorer for it, even a tab the user opened: read its query, the
  selection and its whole result, and run a new query in it, drill, sort or
  change its page.
- MCP access, like the leave to install `kxda`, follows a renamed connection,
  but not a new host or port.
- Replies use a compact text layout rather than JSON: a field per line, and a
  list of records as one header line naming the fields, then one line per
  record. It takes roughly a third fewer tokens.
- What an agent reads names the selected cells, not the selected headers.

## Decisions

- **Ctrl+Alt+D:** Ctrl+I was the first choice, but it replaced VS Code's own
  Ctrl+I (suggestions on Windows and Linux; inline chat on macOS). Ctrl+Alt+D
  sits beside Ctrl+D (run selection) and was free in VS Code's defaults. Not
  checked: macOS defaults, or keys other extensions add.
- **One tab, reused:** a new query replaces the old one in the same tab, which
  keeps the focus in the editor.
- **One page at a time, for every result:** tables of millions of rows are
  expected, so every result is paged from q and none is cut short. A hybrid
  (small results sent whole, large ones paged) was rejected: a table just over
  the line would behave differently from one just under it.
- **One cached result per tab:** a new query in the tab replaces its result,
  freeing the old one at once.
- **Loaded on first use, with leave:** nothing is written to a q host without
  the user's say.
- **Installed where KDB-X looks:** the first version wrote `kxda` to a folder of
  the extension's own, which a new q process didn't search, so the user was
  asked again on every new process. Installing into the module search path fixed
  that, and lets any q session load it.
- **Limits set in q:** a server's owner, not a user's settings, decides what
  memory it gives up.
- **Insights reruns drills, and says so,** until Insights has an equivalent of
  the cache.
- **One Copy on the menu:** VS Code only lets a page hide its Cut, Copy and
  Paste all together, so the explorer hides all three on the table and adds its
  own Copy. A separate **Copy Column Name** was tried and dropped: right-click a
  header and Copy copies its name.
- **Copied as a table as well as text:** chat apps turned plain text into a
  table of their own, with a bold first row, and read a line starting `#` as a
  heading. A copy that is also a plain table pastes the same everywhere.
- **Plain text stays quoted:** a value of several lines keeps its line breaks
  inside quotes, as spreadsheets and the Results view's export expect, rather
  than being joined onto one line for text editors.
- **Paging a result kept on q clears the selection,** cells and headers both.

## Known issues

- **A query's own error can look like a missing backend.** If the query itself
  fails with an error named like one of the module's functions (for example
  `'open`), the tab says the backend isn't loaded, and the extension loads it
  again for nothing. The fix is to keep the query's error apart from the call's.
- **Descending sort of floats on Insights.** On a KDB-X connection q sorts, so
  the order matches `xdesc` exactly. An Insights tab sorts in the tab, comparing
  values as displayed, so floats that differ only past the display precision
  (`\P`) can come out in another order.
- **Copy from the menu may lose the table form.** If VS Code doesn't let the
  page reach the clipboard from a menu, the copy falls back to plain text, so a
  chat could draw it as text. Ctrl+C isn't affected.
- **Round trips:** a page of a sorted or drilled table takes two calls to q, and
  a sort or drill three, which is slow on remote connections.
- **The q tests' clean-up** doesn't remove the module's namespace, which may
  hide a problem in another test.
