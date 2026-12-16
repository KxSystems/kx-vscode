---
type: Reference
title: Reference Card
description:
  Command palette entries, keybindings, settings, execution matrix and telemetry
  events for the kdb VS Code extension.
tags: [kdb, vscode, reference, keybindings, settings, telemetry]
timestamp: 2026-12-03
---

## Command Palette

| Command                                           | Command                                            | Command                                     |
| :------------------------------------------------ | :------------------------------------------------- | :------------------------------------------ |
| KX: Welcome to KDB-X                              | KX: New Connection                                 | KX: Focus on Connections view               |
| KX: Install KDB-X                                 | KX: New Notebook                                   | KX: Focus on Queries view                   |
| KX: Start REPL                                    | KX: New Workbook (q)                               | KX: Focus on Workbooks view                 |
| KX: Import Connections                            | KX: New Workbook (Python)                          | KX: Focus on Query History view             |
| KX: Export Connections                            | KX: New Workbook (SQL)                             | KX: Focus on Help and Feedback view         |
| KX: Debug File                                    | KX: New Query                                      | KX: Focus on KDB Results view               |
| KX: Regenerate MCP token                          | KX: Convert datasources to queries                 | KX: Open in Data Explorer                   |
| KX: Remove MCP access from all connections        | KX: Generate MCP config                            |                                             |
| KX: Set Notebook Row Limit (not used by the REPL) | KX: Show First or Last Rows (not used by the REPL) | KX: Reset Data Explorer Backend Permissions |

## Keybindings

| Command                       | When                  | Windows / Linux          | macOS            |
| :---------------------------- | :-------------------- | :----------------------- | :--------------- |
| KX: Execute Entire File       | `q` `py` `sql`        | `ctrl`+`shift`+`d`       | `⌘`+`⇧`+`d`      |
| KX: Execute Current Selection | `q` `py` `sql` `kxnb` | `ctrl`+`d`               | `⌘`+`d`          |
| KX: Execute Current Block     | `q`                   | `ctrl`+`shift`+`e`       | `⌘`+`⇧`+`e`      |
| KX: Populate Scratchpad       | `q` `py` `sql`        | `ctrl`+`shift`+`alt`+`p` | `⌘`+`⇧`+`⌥`+`p`  |
| KX: Reset Scratchpad          | `q` `py` `sql` `kxnb` | `ctrl`+`shift`+`delete`  | `⌘`+`⇧`+`fn`+`⌫` |
| KX: Choose Connection         | `q` `py` `sql` `kxnb` |                          |                  |
| KX: Choose Execution Target   | `q` `py` `sql`        | `ctrl`+`alt`+`t`         | `⌘`+`⌥`+`t`      |
| KX: Toggle Parameter Cache    | `q`                   | `ctrl`+`shift`+`y`       | `⌘`+`⇧`+`y`      |
| KX: Open in Data Explorer     | `q`                   | `ctrl`+`alt`+`d`         | `⌘`+`⌥`+`d`      |

**Choose Connection** offers `(active)`, which runs on the connection or REPL
last used, and each open REPL by name, such as `REPL (folderA)`, which always
runs on that REPL, starting it in its folder if it is not running. A file
already assigned `REPL` keeps running on the REPL last started or focused. The
status bar names the REPL a file runs on.

**Open in Data Explorer** runs the selection, or the current line when nothing
is selected, on the file's connection and shows it in the Data Explorer tab
beside the editor: the code in its q expression bar, the result in a table with
the same columns as the KDB Results view. Running it again reuses the tab. A
blank line shows an empty table. A file that runs on the REPL is not supported
yet. Clicking a column header sorts by it, cycling descending, ascending and
unsorted; clicking a cell selects it, Shift+click or a drag selects a block, and
Ctrl+click (⌘+click on macOS) adds or removes a cell. Ctrl+C (⌘C) or the context
menu's Copy copies the selection as tab-separated rows, ready to paste into a
spreadsheet; Escape clears it. Click a cell holding a nested value (underlined
in blue under the mouse), or right-click it for **Drill Into Value**, to open that value as a
table (Ctrl+click or Shift+click selects such a cell instead); the breadcrumb
goes back up. q files only for now. Values are cut off at 40 characters (column
names never are): drag a header's right edge to widen or narrow its column
(double-click the edge to fit it), or right-click a column for **Fit Column to
Data**, **Fit All Columns to Data** (up to 1000 characters) and **Reset Column
Widths**. Drag across headers (or Ctrl+click, ⌘+click on macOS, and
Shift+click) to select them, then Ctrl+C or right-click **Copy** to copy their
names, tab-separated; a plain click still sorts. A drag or Shift+click can run
from the headers into the cells, and Copy then puts the names above the values,
as a spreadsheet copies them. Clicking away from the table clears the
selection. The table's right-click menu
has **Copy** for the selected cells or headers, but not Cut or Paste, which do
nothing on a table.

On a kdb connection the result stays on the q process, kept by the extension's
`kxda` module, so paging, sorting and drilling read it there without running the
query again; the tab's bar says how long the query took and when it ran. The
first time on a process the extension loads `kxda` into `.kxda`. When none is
installed on its module search path (`.Q.m.SP`), it asks before installing a
copy in `~/.kx/mod`, or in the search path's first folder when `~/.kx/mod` isn't
on it, so any q session on that host can then load it with ``.kxda:use`kxda``.
The copy it installs is stamped with the extension's version on its first line,
and replaced when a new version of the extension ships a changed module; a
process still running an older copy gets a notice offering to reload it (which
clears the results kept there) or to restart q. Choosing **Install and load** is
remembered for that connection, updates included; `kdb.dataExplorer.loadBackend` set to
`always` or `never` skips the question, and **KX: Reset Data Explorer Backend
Permissions** forgets every answer. The tab holds one page of 250 rows at a
time, so selecting, copying and fitting columns cover the page shown. Closing
the tab frees the result on q; a result unused for 30 minutes expires (open tabs
keep theirs), and the tab then offers to run the query again. On Insights the
tab holds every row, and each drill runs the query again.

In the Data Explorer, Ctrl+D (⌘D on macOS) runs the q in the expression bar, and
Enter adds a new line. It runs on the tab's connection, as you, even in a tab an
agent opened; a tab opened from a blank line runs it on the connection of the
file it was opened from. `` `col xasc <shown query> `` or
`` `col xdesc <shown query> `` sorts the table already shown without running the
query: on q from the kept result, or in the tab on Insights; anything else runs
in q. A descending sort, there or from a header, keeps equal values in their
original order, as q's `xdesc` does.

In a KX notebook cell, **Execute Current Selection** runs the selection, or the
current line when nothing is selected, and shows its result in the cell's
output. `ctrl`+`enter` runs the whole cell, as in any VS Code notebook.

A notebook table output shows at most `kdb.notebookRowLimit` rows (up to
1,000,000), the first or last as `kdb.notebookRowLimitFrom` says, with a line
giving the full row count when rows are left out. The settings are the defaults:
the notebook toolbar sets both for the open notebook only, saved in its `.kxnb`
file. The REPL ignores them.

### REPL

| Action                              | Windows / Linux   | macOS                  |
| :---------------------------------- | :---------------- | :--------------------- |
| Execute command line                | `RETURN`          | `RETURN`               |
| Delete left of cursor               | `BACKSPACE`       | `⌫`                    |
| Delete right of cursor              | `DEL`             | `fn`+`⌫`               |
| Move cursor left                    | `←` / `shift`+`←` | `←` / `⇧`+`←`          |
| Move cursor right                   | `→` / `shift`+`→` | `→` / `⇧`+`→`          |
| Recall previous history entry       | `↑`               | `↑`                    |
| Recall next history entry           | `↓`               | `↓`                    |
| Move cursor to start of line        | `HOME`            | `HOME` / `⌘`+`←`       |
| Move cursor to end of line          | `END`             | `END` / `⌘`+`→`        |
| Move cursor up (multi-line input)   | `shift`+`↑`       | `⇧`+`↑`                |
| Move cursor down (multi-line input) | `shift`+`↓`       | `⇧`+`↓`                |
| Jump to previous word               | `ctrl`+`←`        | `⌥`+`←`                |
| Jump to next word                   | `ctrl`+`→`        | `⌥`+`→`                |
| Delete previous word                | `ctrl`+`⌫`        | `⌥`+`⌫`                |
| Delete next word                    | `ctrl`+`delete`   | `⌥`+`d` (`fn`+`⌥`+`⌫`) |
| Paste code                          | `ctrl`+`v`        | `⌘`+`v`                |
| Stop execution (Reset on Windows)   | `ctrl`+`c`        | `⌃`+`c`                |
| Reset                               | `ctrl`+`d`        | `⌃`+`d`                |
| Clear the REPL                      | `ctrl`+`l`        | `⌃`+`l`                |

With `kdb.hideSourceExpressions` off, code the REPL runs from a file, a
selection or a notebook cell is shown statement by statement, each at a prompt
of its own before its output, the way a q console transcript reads. Python is
shown as written.

Pasted code is never run as it lands. A single line goes into the input at the
cursor. Several lines are shown under the prompt and held: `RETURN` runs them,
`ctrl`+`c` discards them (and stops a running query), and a further paste adds
to them. Whether a right click pastes is VS Code's
`terminal.integrated.rightClickBehavior` setting.

### Debugging

While a q debug session is paused, the Variables and Watch views show each value
on one line as q writes it, with the lines of a function joined, ending in `..`
when q cuts it short. A value that does not fit on one line expands into the
numbered lines q displays it with. **Copy Value** copies those lines, or a
single line, and **Show Value in Debug Console** on the right-click menu prints
them in the Debug Console. Expanding or copying a value never runs its
expression again: both use the value read when it was shown. Copying anything
else, such as an assignment in the Watch view or a result in the Debug Console,
copies the text shown.

Continuing from an uncaught error ends the session, as q stops loading a script
at its first error: the statements after it, and any breakpoints in them, do not
run.

## Settings

| Setting                                            | Scope               | Type      | Default       |
| :------------------------------------------------- | :------------------ | :-------- | :------------ |
| [kdb.qHomeDirectory](q-home-directory.md)          | machine             | `string`  | `""`          |
| kdb.servers                                        | machine             | `object`  | `{}`          |
| kdb.insightsEnterpriseConnections                  | machine             | `object`  | `{}`          |
| kdb.connectionLabels                               | machine             | `array`   | `[]`          |
| kdb.labelsConnectionMap                            | machine             | `array`   | `[]`          |
| kdb.hideSurvey                                     | machine             | `boolean` | `false`       |
| kdb.hideSourceExpressions                          | machine             | `boolean` | `true`        |
| kdb.hideSubscribeRegistrationNotification          | machine             | `boolean` | `false`       |
| kdb.neverShowQInstallAgain                         | machine             | `boolean` | `false`       |
| kdb.autoFocusOutputOnEntry                         | machine             | `boolean` | `true`        |
| [kdb.mcp.enabled](mcp-server.md)                   | application         | `boolean` | `true`        |
| [kdb.mcp.maxOutputChars](mcp-server.md)            | application         | `number`  | `20000`       |
| [kdb.mcp.queryTimeoutSeconds](mcp-server.md)       | application         | `number`  | `60`          |
| [kdb.mcp.port](mcp-server.md)                      | machine             | `number`  | `7464`        |
| kdb.dataExplorer.loadBackend                       | application         | `string`  | `"ask"`       |
| kdb.notebookRowLimit                               | machine-overridable | `number`  | `100`         |
| kdb.notebookRowLimitFrom                           | machine-overridable | `string`  | `"first"`     |
| [kdb.qHomeDirectoryWorkspace](q-home-directory.md) | resource            | `string`  | `""`          |
| kdb.connectionMap                                  | resource            | `object`  | `{}`          |
| kdb.targetMap                                      | resource            | `object`  | `{}`          |
| kdb.timeoutMap                                     | resource            | `object`  | `{}`          |
| kdb.defaultTimeout                                 | resource            | `number`  | `30`          |
| kdb.linting                                        | resource            | `boolean` | `false`       |
| kdb.refactoring                                    | resource            | `string`  | `"Workspace"` |

`kdb.connectionMap`, `kdb.targetMap` and `kdb.timeoutMap` are keyed by workspace
relative path, so they only cover files inside the workspace. Files opened from
outside the workspace can still be assigned a connection, an execution target
and a timeout, but those assignments are kept in memory and are lost when VS
Code restarts.

## Execution

| Type                | REPL | My q | IE SP | IE q/SQL | IE API | IE UDA | IE Populate SP |
| :------------------ | :--: | :--: | :---: | :------: | :----: | :----: | :------------: |
| File `q`            |  ✓   |  ✓   |   ✓   |    ✓     |        |        |       ✓        |
| File `quke`         |  ✓   |  ✓   |   ✓   |    ✓     |        |        |                |
| File `py`           |  ✓   |  ✓   |   ✓   |    ✓     |        |        |       ✓        |
| File `sql`          |  ✓   |  ✓   |       |    ✓     |        |        |       ✓        |
| Workbook `q`        |  ✓   |  ✓   |   ✓   |    ✓     |        |        |       ✓        |
| Workbook `py`       |  ✓   |  ✓   |   ✓   |    ✓     |        |        |       ✓        |
| Workbook `sql`      |  ✓   |  ✓   |       |    ✓     |        |        |       ✓        |
| Notebook Cell `q`   |  ✓   |  ✓   |   ✓   |    ✓     |        |        |       ✓        |
| Notebook Cell `py`  |  ✓   |  ✓   |   ✓   |    ✓     |        |        |       ✓        |
| Notebook Cell `sql` |  ✓   |  ✓   |       |    ✓     |        |        |       ✓        |
| Query               |      |      |       |    ✓     |   ✓    |   ✓    |       ✓        |

`REPL` and `My q` requires [PyKX](use-pykx-within-repl.md) for Python support.

`quke` files support selection and current line execution only — there is no
whole file run.

## Telemetry

| Telemetry                         | Measurements | Source                                   |
| :-------------------------------- | :----------: | :--------------------------------------- |
| Extension.Activated               |              | src/extension.ts                         |
| Extension.CustomAuth.Activated    |              | src/extension.ts                         |
| ¦                                 |              |                                          |
| Welcome.Displayed                 |              | src/commands/setupCommand.ts             |
| Install.kdbx                      |              | src/commands/setupCommand.ts             |
| Install.kdbx.workspace            |              | src/commands/setupCommand.ts             |
| Install.kdbx.win32.fail           |              | src/commands/setupCommand.ts             |
| Repl.Start                        |              | src/commands/workspaceCommand.ts         |
| Repl.StartFolder                  |              | src/commands/workspaceCommand.ts         |
| Debug.Start                       |              | src/commands/debugCommand.ts             |
| Debug.win32.fail                  |              | src/commands/debugCommand.ts             |
| MCP.AllowAccess                   |              | src/commands/mcpCommand.ts               |
| MCP.RemoveAccess                  |              | src/commands/mcpCommand.ts               |
| MCP.RemoveAllAccess               |              | src/commands/mcpCommand.ts               |
| MCP.GenerateConfig                |              | src/commands/mcpCommand.ts               |
| MCP.RegenerateToken               |              | src/commands/mcpCommand.ts               |
| MCP.TakeOver                      |              | src/services/mcp/mcpServer.ts            |
| MCP.AutoTakeOver                  |              | src/services/mcp/mcpServer.ts            |
| MCP.UnprovenServer                |              | src/services/mcp/mcpServer.ts            |
| ¦                                 |              |                                          |
| Connection.Create.kdb             |              | src/commands/serverCommand.ts            |
| Connection.Edit.kdb               |              | src/commands/serverCommand.ts            |
| Connection.Delete.kdb             |              | src/services/connectionManagerService.ts |
| Connection.Create.ie              |              | src/commands/serverCommand.ts            |
| Connection.Edit.ie                |              | src/commands/serverCommand.ts            |
| Connection.Delete.ie              |              | src/services/connectionManagerService.ts |
| Connection.Export.All             |              | src/extension.ts                         |
| Connection.Export.Single          |              | src/extension.ts                         |
| Connection.Import                 |              | src/extension.ts                         |
| Connection.Cancel.ie.sp           |              | src/classes/insightsConnection.ts        |
| Connection.Reset.ie.sp            |              | src/classes/insightsConnection.ts        |
| Connection.Label.Create           |      ✓       | src/utils/connLabel.ts                   |
| Connection.Label.Delete           |      ✓       | src/utils/connLabel.ts                   |
| ¦                                 |              |                                          |
| Run.Workbook.repl.q               |              | src/utils/queryUtils.ts                  |
| Run.Workbook.repl.py              |              | src/utils/queryUtils.ts                  |
| Run.Workbook.repl.sql             |              | src/utils/queryUtils.ts                  |
| Run.File.repl.q                   |              | src/utils/queryUtils.ts                  |
| Run.File.repl.quke                |              | src/utils/queryUtils.ts                  |
| Run.File.repl.py                  |              | src/utils/queryUtils.ts                  |
| Run.File.repl.sql                 |              | src/utils/queryUtils.ts                  |
| Run.Cell.repl.q                   |              | src/utils/queryUtils.ts                  |
| Run.Cell.repl.py                  |              | src/utils/queryUtils.ts                  |
| Run.Cell.repl.sql                 |              | src/utils/queryUtils.ts                  |
| ¦                                 |              |                                          |
| Run.Workbook.kdb.q                |              | src/utils/queryUtils.ts                  |
| Run.Workbook.kdb.py               |              | src/utils/queryUtils.ts                  |
| Run.Workbook.kdb.sql              |              | src/utils/queryUtils.ts                  |
| Run.File.kdb.q                    |              | src/utils/queryUtils.ts                  |
| Run.File.kdb.quke                 |              | src/utils/queryUtils.ts                  |
| Run.File.kdb.py                   |              | src/utils/queryUtils.ts                  |
| Run.File.kdb.sql                  |              | src/utils/queryUtils.ts                  |
| Run.Cell.kdb.q                    |              | src/utils/queryUtils.ts                  |
| Run.Cell.kdb.py                   |              | src/utils/queryUtils.ts                  |
| Run.Cell.kdb.sql                  |              | src/utils/queryUtils.ts                  |
| ¦                                 |              |                                          |
| Run.Workbook.ie.q                 |              | src/utils/queryUtils.ts                  |
| Run.Workbook.ie.py                |              | src/utils/queryUtils.ts                  |
| Run.Workbook.ie.sql               |              | src/utils/queryUtils.ts                  |
| Run.File.ie.q                     |              | src/utils/queryUtils.ts                  |
| Run.File.ie.quke                  |              | src/utils/queryUtils.ts                  |
| Run.File.ie.py                    |              | src/utils/queryUtils.ts                  |
| Run.File.ie.sql                   |              | src/utils/queryUtils.ts                  |
| Run.Cell.ie.q                     |              | src/utils/queryUtils.ts                  |
| Run.Cell.ie.py                    |              | src/utils/queryUtils.ts                  |
| Run.Cell.ie.sql                   |              | src/utils/queryUtils.ts                  |
| ¦                                 |              |                                          |
| Run.Workbook.ie.dap.q             |              | src/utils/queryUtils.ts                  |
| Run.Workbook.ie.dap.py            |              | src/utils/queryUtils.ts                  |
| Run.File.ie.dap.q                 |              | src/utils/queryUtils.ts                  |
| Run.File.ie.dap.quke              |              | src/utils/queryUtils.ts                  |
| Run.File.ie.dap.py                |              | src/utils/queryUtils.ts                  |
| Run.Cell.ie.dap.q                 |              | src/utils/queryUtils.ts                  |
| Run.Cell.ie.dap.py                |              | src/utils/queryUtils.ts                  |
| ¦                                 |              |                                          |
| Run.Workbook.kdb.quick.q          |              | src/utils/queryUtils.ts                  |
| Run.Workbook.kdb.quick.py         |              | src/utils/queryUtils.ts                  |
| Run.Workbook.kdb.quick.sql        |              | src/utils/queryUtils.ts                  |
| Run.File.kdb.quick.q              |              | src/utils/queryUtils.ts                  |
| Run.File.kdb.quick.quke           |              | src/utils/queryUtils.ts                  |
| Run.File.kdb.quick.py             |              | src/utils/queryUtils.ts                  |
| Run.File.kdb.quick.sql            |              | src/utils/queryUtils.ts                  |
| Run.Cell.kdb.quick.q              |              | src/utils/queryUtils.ts                  |
| Run.Cell.kdb.quick.py             |              | src/utils/queryUtils.ts                  |
| Run.Cell.kdb.quick.sql            |              | src/utils/queryUtils.ts                  |
| ¦                                 |              |                                          |
| Run.Datasource.api                |              | src/utils/queryUtils.ts                  |
| Run.Datasource.qsql               |              | src/utils/queryUtils.ts                  |
| Run.Datasource.sql                |              | src/utils/queryUtils.ts                  |
| Run.Datasource.uda                |              | src/utils/queryUtils.ts                  |
| ¦                                 |              |                                          |
| Populate.Datasource.api           |              | src/utils/queryUtils.ts                  |
| Populate.Datasource.qsql          |              | src/utils/queryUtils.ts                  |
| Populate.Datasource.sql           |              | src/utils/queryUtils.ts                  |
| Populate.Datasource.uda           |              | src/utils/queryUtils.ts                  |
| ¦                                 |              |                                          |
| Populate.Workbook.ie.q            |              | src/utils/queryUtils.ts                  |
| Populate.Workbook.ie.py           |              | src/utils/queryUtils.ts                  |
| Populate.Workbook.ie.sql          |              | src/utils/queryUtils.ts                  |
| Populate.File.ie.q                |              | src/utils/queryUtils.ts                  |
| Populate.File.ie.py               |              | src/utils/queryUtils.ts                  |
| Populate.File.ie.sql              |              | src/utils/queryUtils.ts                  |
| Populate.Cell.ie.q                |              | src/utils/queryUtils.ts                  |
| Populate.Cell.ie.py               |              | src/utils/queryUtils.ts                  |
| Populate.Cell.ie.sql              |              | src/utils/queryUtils.ts                  |
| ¦                                 |              |                                          |
| Results.Table.Displayed           |              | src/services/resultsPanelProvider.ts     |
| Results.Export.csv                |              | src/services/resultsPanelProvider.ts     |
| Results.Graphics.Displayed.kdb.q  |              | src/commands/serverCommand.ts            |
| Results.Graphics.Displayed.kdb.py |              | src/commands/serverCommand.ts            |
| Results.Graphics.Displayed.ie.q   |              | src/commands/serverCommand.ts            |
| Results.Graphics.Displayed.ie.py  |              | src/commands/serverCommand.ts            |
| Results.Graphics.Displayed.ie.ws  |              | src/classes/scratchpadLogger.ts          |
| ¦                                 |              |                                          |
| Language.References               |              | server/src/qLangServer.ts                |
| Language.Definition               |              | server/src/qLangServer.ts                |
| Language.Completion               |              | server/src/qLangServer.ts                |
| Language.RenameRequest            |              | server/src/qLangServer.ts                |
| Language.ParameterCache           |              | server/src/qLangServer.ts                |
| Language.CallHierarchy            |              | server/src/qLangServer.ts                |
| ¦                                 |              |                                          |
| Help.Open.Documentation           |              | src/extension.ts                         |
| Help.Open.ReportBug               |              | src/extension.ts                         |
| Help.Open.SuggestFeature          |              | src/extension.ts                         |
| Help.Open.Survey                  |              | src/extension.ts                         |
| Help.Hide.Survey                  |              | src/utils/feedbackSurveyUtils.ts         |
