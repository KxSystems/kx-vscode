# Change log

All notable changes to the **kdb VS Code extension** are documented in this
file.

## v1.22.1

### Fixes

- Fixed an issue where VS Code 1.133 and earlier stopped responding for about 40 seconds after a query result was written to the connection's output console.
- Fixed an issue where, in VS Code 1.149 and later, the lines after a line holding only `\` were not highlighted as a comment, and the keywords inside a quke `feature` block, such as `before`, `should` and `expect`, were not highlighted as quke keywords.

## v1.22.0

### Enhancements

- You can now debug q scripts. For an overview, see the [debugger overview](https://code.kx.com/vscode/guides/debugger-overview.html). Run **KX: Debug File** from the run menu in the editor title of any `.q` file, or from the Command Palette, to run the script in a local q in a **q Debug** terminal. For step-by-step instructions, see [Debug q code](https://code.kx.com/vscode/guides/debugger.html).
    - Set breakpoints in the script and in scripts it loads with `\l`, including while the session runs. Continue, step over, step into, and step out, through top-level statements and function bodies alike.
    - Execution pauses on uncaught errors (the **Uncaught Errors** breakpoint, on by default) with the q error and its backtrace. Continuing from an error ends the session, as q stops loading a script at its first error.
    - While paused, the **Variables** view shows the locals of the selected stack frame, or the globals at the top level of the script. Hover over a name, add a watch expression, or evaluate q in the **Debug Console**.
    - Values are shown on one line as q writes them, and a value that does not fit expands into the lines q displays it with. **Copy Value** copies those lines, and **Show Value in Debug Console** prints them.
    - A `q` launch configuration in `launch.json` can set the `program`, its working directory (`cwd`), the q executable (`qExecutable`), and `verboseTrace` to show the raw q debugger output. By default, q is found from `QHOME`, then `kdb.qHomeDirectory`, then `~/.kx`. See [configure a debug session](https://code.kx.com/vscode/guides/debugger.html#configure-a-debug-session).
    - Debugging a file while a session runs asks to restart that session, or to stop it and debug the new file. On Windows, debugging requires Windows Subsystem for Linux (WSL). See the [prerequisites](https://code.kx.com/vscode/guides/debugger.html#prerequisites).
- [KX Notebook](https://code.kx.com/vscode/guides/kx-notebooks.html) table outputs now show at most 100 rows by default, so cells that return large tables run faster. A line gives the full row count when rows are left out.
    - The `kdb.notebookRowLimit` (up to 1,000,000) and `kdb.notebookRowLimitFrom` (`first` or `last`) settings set the defaults.
    - The notebook toolbar sets both for the open notebook only, saved in its `.kxnb` file. A notebook running on the REPL ignores them.
    - On kdb Insights Enterprise connections, the limit replaces the fixed sample of the first 10,000 rows.
- The [output console](https://code.kx.com/vscode/guides/views/results.html#output-console) scrolls to the start of each new result when `kdb.autoFocusOutputOnEntry` is on (the default). Errors are shown in red, and results are separated by a single blank line.
- Quick connections can now be removed from the **CONNECTIONS** view with **Remove connection**, which also deletes their saved password. The view and the connection picker always list the same connections, and you are asked for the password again when it is missing.
- The connection picker explains that a quick connection string is `host:port:user:password`, and the new connection form has clearer labels and descriptions, such as **Connection Name** instead of **Server Name**.

### Fixes

- Fixed an issue where a query with an unmatched brace, or another error raised before a query ran on a q connection, gave an unclear message. Errors from q connections are now shown in the output console starting with `Error:`, as in notebooks, and the caret under a notebook stack trace points at the right column.
- Fixed an issue where row indexes in notebooks and the **KDB RESULTS** view started at 1 instead of 0 for q connections.
- Fixed an issue where a `kdb.servers` or `kdb.insightsEnterpriseConnections` setting that is not valid stopped the extension from starting. An error now names the setting to fix, and the valid connections still load.
- Fixed an issue where a query never finished when the reply from a q process cannot be read. It now ends with an error.
- Fixed an `e.forEach is not a function` error when the variables of a q connection were not returned as a list.
- Fixed an issue where connection commands failed when run from the Command Palette with no connection selected.
- Updated the survey link.

### Internal improvements

- Replies from q processes are no longer evaluated as code when loading server objects.
- Added an agent-driven manual test tool in `tools/manual-test` that drives a real VS Code window against an authenticated q.
- SonarQube and Snyk scans run on pull requests from forks.
- Removed unused reserved-word code and updated dependencies.

## v1.21.0

### Enhancements

- [Queries](https://code.kx.com/vscode/guides/data-sources/overview.html)
  replace data sources. A `.kxquery` file opens in a new query editor that runs
  qSQL, SQL, getData, preview (where the connection offers it), and UDAs on a
  kdb Insights Enterprise connection. The **Datasources** view is now
  **QUERIES** in the left side panel, with **KX: New Query** and **KX: Convert
  datasources to queries** from the Command Palette.
  - Opening a `.kdb.json` data source
    [converts it to a `.kxquery` file](https://code.kx.com/vscode/guides/data-sources/overview.html#migrating-from-data-sources),
    keeping its connection, target, aggregations, and labels. The original file
    is left on disk, and time ranges are rewritten to the UTC instants the data
    source asked for.
  - qSQL offers the `assembly distributed` execution target on Insights, in the
    query editor and the
    [workbook](https://code.kx.com/vscode/guides/workbooks.html) target picker.
    getData, UDAs, and qSQL choose
    [`scope`](https://code.kx.com/vscode/guides/data-sources/queries.html#uda-queries)
    from the same dropdown.
  - Query parameters are validated against their type, with an example of the
    expected value. Table and column dropdowns are filled from the connection's
    meta, [label](https://code.kx.com/vscode/guides/connections/labels.html)
    keys and values are suggested, and blank optional parameters are left out of
    the request.
- The [REPL](https://code.kx.com/vscode/get-started/repl.html) is easier to work
  with.
  - Pasting into the REPL never runs code as it lands. A single line goes into
    the input; several lines are held until `RETURN` runs them or `Ctrl+C`
    discards them.
  - With `kdb.hideSourceExpressions` off, the REPL shows each statement it runs
    at its own prompt, the way a q console transcript reads.
  - You can choose each open REPL by name in the connection picker, such as
    `REPL (folderA)`, and the status bar names the REPL a file runs on.
  - The REPL activates the Python environment selected for its folder in
    [Python Environments](https://marketplace.visualstudio.com/items?itemName=ms-python.vscode-python-envs)
    and sets `PYKX_EXECUTABLE`, so a `.env` file is no longer needed for
    [PyKX](https://code.kx.com/vscode/get-started/repl.html#use-pykx-within-repl).
- Use `Ctrl+D` / `Cmd+D` keyboard shortcuts in a
  [KX Notebook](https://code.kx.com/vscode/guides/kx-notebooks.html) cell to run
  the selection, or the current line, and view the result in the cell output.
- The welcome page now adapts to the machine. When q is already found, it shows
  where and offers **Start REPL**. On Windows, it explains that
  [KDB-X runs in WSL](https://code.kx.com/vscode/get-started/kdbx-install.html)
  and offers **Set QHOME** to use an existing kdb+ installation instead.

### Fixes

- Fixed an issue where switching to a nested context such as `\d .foo.i` made
  the REPL unresponsive.
- Fixed an issue where pasted comments were run as file paths, and
  right-clicking the REPL ran the clipboard.
- Fixed an issue where function definitions were shown on a single line in the
  REPL.
- Fixed an issue where Python errors in the REPL printed the contents of
  `evaluatePy.q` instead of the error.
- Fixed errors running the REPL on Windows.
- Fixed an issue where CSV export quoted every value and triple-quoted strings.
- Booleans in [results](https://code.kx.com/vscode/guides/views/results.html)
  are shown as `1b` / `0b` instead of `true` / `false`.
- Keyed tables, attributes, empty schemas, and single values are rendered
  correctly in results, and gateway stack traces are shown.
- Fixed a
  [scratchpad](https://code.kx.com/vscode/guides/data-sources/scratchpad.html)
  issue where unknown UDAs showed an uninformative `Error: undefined` message; a
  meaningful error is now shown instead.
- Transient Insights websocket errors are no longer reported.
- The connection picker is sorted.
- The **Suggest a Feature** link opens the KX forum. For more information, refer
  to
  [Help and Feedback](https://code.kx.com/vscode/help-support/help-and-feedback.html).

# v1.20.1

### Enhancements

- The [output console](https://code.kx.com/vscode/guides/views/results.html#output-console) now supports
  wider output, allowing you to scroll horizontally through wide tables instead
  of truncating them to the visible panel width. Rows that exceed the maximum
  console width are truncated rather than wrapped, which is consistent with q
  console behavior.

# v1.20.0

### Enhancements

- Every connected connection now has its own
  [output console](https://code.kx.com/vscode/guides/views/results.html#output-console)
  in the **Terminal** panel. Query results, and the kdb Insights Enterprise
  scratchpad log, are written to the console of the connection that produced
  them instead of to a single shared output channel. When results are sent to
  the **KDB RESULTS** view, the console prints a link to open it.
- Files that are not assigned to a connection now run on the **active target** —
  the KX terminal last started or focused, whether that is a
  [REPL](https://code.kx.com/vscode/get-started/repl.html) or a connection's
  output console. The status bar item and the code lens are now offered for any
  `q`, `quke`, `py`, or `sql` file rather than for workbooks alone.
- The status bar connection and timeout selectors now follow **KX Notebooks**.
  Opening a notebook shows the connection it is assigned to, `(active)` when it
  has none, and the query timeout when that connection is an Insights one, in
  the same way as for a `q`, `quke`, `Python` or `sql` file.
- Connections can now be chosen for files opened from outside the workspace.
  Previously, selecting one failed with the error _Document (…) is not in
  workspace_. Assignments for these files are kept in memory and are lost when
  VS Code restarts.
- Added an
  [**Output Destination**](https://code.kx.com/vscode/guides/views/results.html#output-destination)
  selector to the editor title bar for `q`, `quke`, `py`, `sql`, and datasource
  (`kdb.json`) files, so that you can send query results either to the
  connection's output console or to the **KDB RESULTS** view.
- Images returned by a process, such as a plot, are now written to their own
  `.plot` file and opened in the chart editor, so that a process that emits
  several images produces a separate chart view for each image.
- Images emitted by an Insights connection's scratchpad over its WebSocket are
  now rendered. In a KX Notebook, the image is appended to the output of the
  cell that produced it. Elsewhere, the image opens in the chart viewer.
- When connected to a process that uses `vscode.q` and defines
  `.vscode.customQEvaluator`, error messages thrown by the `customQEvaluator`
  now include the call stack.
- Insights connection addresses must now be secure `https://` URLs. The
  extension reports a validation error for any other address. The address
  placeholder in the connection form now uses `example.com`, and the login flow
  follows authentication redirects.
- Connection form fields are now marked as required, and validation messages
  name the field they refer to (for example _Port number is required._ rather
  than _Input value must be a number._).
- `vscode.q`, the API injected into connected q processes, is now published as
  an asset with each release.

### Fixes

- Fixed an issue where evaluating a single-character Python query threw a type
  error.
- Fixed the syntax highlighting of the `by` clause.
- Fixed an issue where a PNG returned as an array of bytes was not recognized as
  an image.
- Fixed an issue where Insights queries and scratchpad populates did not report
  a readable error if the coordinator or gateway connection dropped mid-request.
  These now report the error and are recorded in the
  [query history](https://code.kx.com/vscode/guides/views/query-history.html).
- The datasource notice for a missing database is now a warning rather than an
  error.
- Fixed an issue where the status bar timeout selector stayed hidden after an
  Insights connection was assigned to a file that had no connection, until
  another editor was focused.

### Internal improvements

- Replaced the UI test suite with an end-to-end suite (`npm run test:e2e`) that
  drives the extension through its real commands in its own VS Code window,
  against stand-in Insights and q processes.
- Added q unit tests covering `vscode.q` and `evaluatePy.q`, and split the
  evaluation and formatting parts of `evaluatePy.q`.
- `secure.q` now loads the compiled `vscode.q` instead of the templated source.
- Excluded files that are not needed from the packaged `.vsix`.
- CI skips the q test job on pull requests from forks, and `.sh` files are
  checked out with LF line endings so they run under bash on Windows.

# v1.19.0

### Enhancements

- Added a **KX: Start REPL Here** context menu command in the file explorer.
  Right-click a folder, or a file to use its parent directory, to start a REPL
  rooted there. Executions always target the active REPL (the one last started
  or focused). When no REPL is active, they fall back to the most specific REPL
  whose base directory contains the file, then to the workspace REPL. The base
  directory's `mod` folder is added to the module search path (`QPATH`) allowing
  the KX modules system to resolve project-local modules with ``use`…``.

- Added REPL keyboard shortcuts:

  | Shortcut                                                              | Action                       |
  | --------------------------------------------------------------------- | ---------------------------- |
  | Ctrl+Left / Ctrl+Right (Windows, Linux), Alt+Left / Alt+Right (macOS) | Jump to previous / next word |
  | Ctrl+Backspace (Windows, Linux), Option+Backspace (macOS)             | Delete previous word         |
  | Ctrl+Delete (Windows, Linux), Option+Delete (macOS)                   | Delete next word             |
  | Ctrl+L                                                                | Clear the REPL               |

### Fixes

- Fixed an issue where the REPL treated a solitary `/` as a single-line comment
  instead of the start of a multiline comment when it was not closed by a `\`.
- Fixed an issue where the REPL mangled the repeat count of timing system
  commands such as `\ts:1000 exp` and `\t:100 exp`.
- Fixed an issue where a backslash in a system command's arguments (e.g.
  `\someCommand "\t"`) was not escaped correctly when the command was rewritten
  for execution.

# v1.18.1

### Enhancements

- VS Code endpoint detection now proactively checks for `.vscode.getManifest`
  availability rather than falling back to `vscode.q` only after `123` execution
  fails.

# v1.18.0

### Enhancements

- Added an option for VS Code to generate named functions instead of using
  anonymous lambdas.

### Internal Improvements

- Updated dependencies to address known security vulnerabilities.

# v1.17.2

### Enhancements

- Added scratchpad logging over websockets for active connection.
- Aligned q and Python query results with the Insights web UI.

### Fixes

- Apply timeout to notebook queries.
- Fixed how self-signed certificates are accepted for Insights connections.

### Internal Improvements

- Updated q unit tests.
- Removed redundant IPC library.
- Fixed completion telemetry.
- Updated dependencies to address identified security vulnerabilities.

# v1.17.1

### Fixes

- Resolved an issue with telemetry reporting.
- Added variable expansion for `.env` files.

### Internal Improvements

- Updated dependencies to address identified security vulnerabilities.

# v1.17.0

### Enhancements

- Added quick connections for faster access to kdb environments
- REPL is now the default execution target
- Introduced SQL Workbook support
- Added ability to connect and automatically execute queries
- Replaced ag-grid-community with a custom grid for the kdb Results View
- Improved support for nested objects in the kdb Results View
- Moved documentation to a dedicated
  [documentation site](https://code.kx.com/vscode/)
- Added ability to execute selection in quke files
- Scratchpad and Data Sources now support configurable query timeouts helping
  prevent long-running or runaway queries

### Fixes

- kdb output channel now correctly supports log levels
- Fixed CSV export issues for cells containing lists or strings
- Fixed auto-resizing behavior for grid columns
- Resolved issues with specific Python query executions

### Internal Improvements

- Updated telemetry data collection
- Implemented the use of structured text for datasources
- Added use of structured text for Python
- Added q CI testing

# v1.16.1

### Fixes

- Updated Keycloak URL configuration to support Insights Enterprise 1.17
- Resolved an issue with REPL system command path
- Improved clarity and layout of the welcome page
- Updated and refined documentation

# v1.16.0

### Enhancements

- Introduce KDB-X to the welcome page and streamline the setup and activation
  process
- Added the ability to execute SQL files directly within the REPL environment
- Removed the deprecated `Bundled q` connection feature

### Fixes

- Resolved an issue where the copy action was not appearing for certain files in
  the query history
- Fixed an issue where My q connections would attempt to reconnect after a q
  process had terminated

# v1.15.0

### Enhancements

- Deprecated the `Hide Detailed Console Query Output` setting and added a new
  `Hide Source Expressions` setting.

### Fixes

- Resolved an issue where QDoc comments were not collapsing as expected
- Resolved an issue where query history was not showing for some files
- Resolved an issue where stopping the bundled q triggered multiple errors
- Resolved an issue with walkthrough error messages not displaying correctly
- Resolved an issue where recently added connections were not showing
- Resolved an issue where authentication details were missing for modified
  connections
- Updated the subscribe notification text

### Internal Improvements

- Updated dependencies to address security vulnerabilities

# v1.14.0

### Enhancements

- Added a new setting to hide detailed console query output that, when disabled,
  shows the query that generated the output, the connection the query was run
  on, and the time when it was run
- The `QHOME` environment variable and the `kdb.qHomeDirectory` setting are now
  treated as identical when locating the q executable for REPL and bundled q
  connections.
- Added REPL execution support for Python files
- Added REPL execution support in KX Notebooks
- Added `.venv` support to REPL
- Added `.env` support to REPL
- Added workspace picker for REPL for multi-root workspaces
- Implemented stop execution support on Windows
- Enhanced the language server with:
  - Pattern matching syntax support
  - Filter function support
  - Folding comments
  - Support for language server features on notebook q code cells

### Fixes

- Fixed issues with bundled q connections failing on remote setups
- Fixed error messages during clean install
- Support editing connections without the need to re-enter authentication
  details when just changing port and host
- QSQL endpoint queries now preserve new lines
- Fixed issues where adding BundledQ or MyQ connections did not update
  connection list

### Internal Improvements

- Split large test files into smaller, category-specific files for better
  readability and maintainability
- Test files can now be run one by one instead of all at once

# v1.13.1

### Fixes

- Fixed issue with corrupted settings for VSCode
- Fixed OpenSSL message severity: debug messages were incorrectly logged as
  errors

# v1.13.0

### Enhancements

- Added a new setting to prevent focus change when executing a query
- Introduced SQL code block support in notebooks
- Enabled connection association and execution for plain SQL files
- Notebooks now support DAP targets and automatically populate scratchpad
- Starting from Insights Enterprise `version 1.14`, workbook enhancements enable
  you to target specific `tiers` and `DAP processes` within kdb Insights
  connections.
- Improved the q REPL command functionality
- Extended qsql API to allow targeting specific DAP processes, not just tiers
- Refactorings are connection aware

### Fixes

- Fixed an issue where opening "Edit Connection" on multiple connections grouped
  them under a single label
- Added confirmation prompt when removing a connection
- Resolved an issue where the selected tab changed on startup
- Fixed broken **Add Connection** action in the welcome view
- Addressed issue where the "Create KX Notebook" command failed if an unsaved
  notebook already existed
- Improved naming consistency for VSCode kdb+ connections
- Ensured connections are sorted alphabetically in VSCode
- Made notebook error messages on IE connections more descriptive, matching kdb+
  standards
- Added separate connection checks for `getData` and scratchpad in VSCode
- Fixed issue where the "Enable TLS" checkbox state was not saved
- Resolved problems with previewing local kdb variables
- Corrected the displayed result count cap of KDB Results (now accurately
  reflects the 10,000 limit)
- Fixed keywords after underscore operator is not identified
- Fixed line comments syntax highlighting is wrong after system commands

### Internal Improvements

- Updated dependencies for better performance and security
- Added support for debugging unit tests
- Switched to the `c8` coverage tool for improved test coverage reporting
- Resolved Chevrotain (LS Server package) warnings related to test coverage
- Migrated from deprecated telemetry to the current standard
- Unified progress tracking, logging, telemetry, and notifications for
  consistency
- The extension now automatically detects the appropriate endpoint for
  `Query Environment-enabled` IE connections.

# v1.12.0

This release requires VS Code version 1.96.0 or higher.

### Enhancements

- Added **KX Notebooks**, which allows you to compose and execute Q, Python, and
  Markdown code blocks in a single notebook
- Workspace enhancements now allow connection association for all **q** and
  **py** files and target selection for all **q** files.
- Execute **q** code directly on kdb Insights Enterprise DAPs processes from the
  editor
- Added the **Help & Feedback** view to the activity bar, which provides quick
  links to documentation, feature suggestion, feedback, and bug reporting
- Added **Feedback Survey**, inviting you to provide feedback
- Added **Copy Query** for query history when query is executed

### Fixes

- Fixed Results tab theme change issue
- Fix for Insights query-enabled servers: QSQL queries now execute correctly
  even when QE is disabled
- Resolved an issue where datasources QSQL would not support displaying results
  other than `table` and `dict`
- kdb+ MyQ connections now allow empty passwords even when a username is
  provided
- VS Code scratchpad calls no longer routed through Service Broker; they now
  target Scratchpad Manager directly
- Fixed issue where clicking a table in Meta Explorer did not display table
  contents for kdb+ connections
- Resolved scratchpad population issue in VS Code with date columns on kdb
  Insights Enterprise 1.13.5

### Internal Improvements

- Added new endpoints for scratchpad

# v1.11.2

### Fixes

- Fix README image links for CORS policy at VSCode Marketplace

# v1.11.1

### Fixes

- Fix README image links

# v1.11.0

### Enhancements

- Added UDA tab to the Datasource Files
- Added the **Reset Scratchpad** option for insights connections version 1.13 or
  higher
- Allow users to create custom authentication logic
- Improved language server performance and resource usage
- Support Query Environment Enabled for Insights connections.

### Fixes

- Fixed kdb results view theme issue
- Fixed case insensitivity for connection labels

### Internal Improvements

- Improved ESlint rules for the codebase
- Merged PyKX kdb+ structuredText changes

# v1.10.2

### Fixes

- Resolved issue with export csv method

# v1.10.1

### Fixes

- Fix third-party package vulnerability

# v1.10.0

### Enhancements

- Display GGPlot for binary data output from q queries, providing a quick way to
  generate charts inside VSCode, making it easier to identify patterns, trends,
  and outliers in your data
- Show stack trace for errors in the kdb Insights Enterprise scratchpad
- Autocomplete for
  [Query APIs](https://code.kx.com/insights/1.12/enterprise/analysis/queryapi.html)
- Add support for Python for KDB+ connections
- Semantic highlighting for function definitions
- Improved table headers in the results tab
- Show query progress for KDB+ connections
- Added notification for data source refresh

### Fixes

- Fixed issue with starting local q server when using WSL
- Fixed double error message when unable to connect to Insights
- Fixed query errors being written to the 'kdb' output rather than the 'q
  console output'
- Fixed issue with editing a connection and moving it into an existing group
- Ensured 'query is running' notification shows until the results are rendered
- Fixed unresponsiveness of the extension when displaying large tables with KDB
  Results
- Fixed unicode characters not displayed correctly in results table
- Fixed OpenSSL installation check when using WSL
- Fixed QSQL populate scratchpad not working

### Internal Improvements

- Removed jwtDecode types
- Changed the output for local q queries for structured text

# v1.9.1

### Fixes

- Fixed Insights version validation

# v1.9.0

### Enhancements

- Highlight local variables semantically
- Display the version of the connected Insights server

### Fixes

- Fixed flickering issue in the results tab, improving the UX
- Fixed Issue [#382](https://github.com/KxSystems/kx-vscode/issues/382)
- Fixed the run q file not using the current editor contents
- Fixed the autocomplete functionality for new and unsaved documents
- Fixed issues with results tab format when querying Insights connections
  version 1.11 or newer

### Internal Improvements

- Migrate to Shoelace Web Components
- Move server object logic to separate it from model's code

# v1.8.0

### Enhancements

- Added the ability to add multiple labels to a single connection
- Show KDB+ process explorer item content when clicked
- Added the ability to export and import connections
- All the files in the workspace are considered when using language server
  features
- Show call hierarchy is implemented in language server
- Query history shows an ellipsis of the query execution text to the available
  line length
- Added limit option to datasource for 1.11 + versions of Insights Enterprise
  connections

### Fixes

- Fixed KDB results columns resizing back to default sizes every time a
  datasource was run
- Fixed KDB results for large data sets

# v1.7.0

### Enhancements

- Now you can edit existing connections
- You can now reconnect to an edited connection (if the connection was already
  connected)
- Labels are now available for connections
- Now you can connect Insights servers with a self-signed SSL certificate
- Updated KDB+ process icons

### Fixes

- https is prefixed for unschemed Insights server urls
- Use the custom editor to open datasource when renaming or deleting
- Removed unnecessary buttons in walkthrough
- Fixed toggle parameter cache doesn't work in workbooks
- Fixed files can't be executed from entity tree
- Fixed output pane doesn't work after connection idle
- Fixed incorrect behaviour on q process startup failure
- Fixed datasource icon discrepancy between views

### Internal Improvements

- Fixed axios security vulnerability

# v1.6.1

### Fixes

- Update Ag-Grid package to avoid prototype pollution

# v1.6.0

### Enhancements

- Display meta data for Insights connections
- Added option to click on meta data and open the meta data in json format
- Ability to change the name of the Keycloak realm, used for authentication,
  from the default value of `insights`. This enables the connection to a kdb
  Insights Enterprise Free trial instance
- Improve the console log quality to "kdb" output pane
- Insights free trial instances are supported
- Added execute block command for q code
- Added hotkey to cache function parameters for q code
- Extension now recognizes which version of Insights is connected
- Extension changes scratchpad endpoints according to the Insights versions
- Allow connection information in user settings to be editable
- Allow same server address to be used in multiple connections
- Language server features works on unsaved files
- Expand Selection command is implemented

### Fixes

- Disconnect when q process is stopped
- Fix query execution on KDB+ connections not refreshing completion items
- Fixed delay when executing query on KDB+ connections
- Make connection names case insensitive
- Fixed GUID type displayed as number for Insights
- Fixed problem when the user closes (not hides) the Results Tab
- Fixed time zone for populate scratchpad

### Internal Improvements

- Added logging framework

# v1.5.2

### Fixes

- Local connection listener behaviour fixed (if the connection is closed, the
  connection will disconnect)
- Return to show console output if results tab isn't visible in case of query
  execution
- Linter fixes

# v1.5.1

### Fixes

- Documentation fixes.

# v1.5.0

This release requires VS Code version 1.86.0 or higher.

### Enhancements

- **Multiple Connections** - It is now possible to have more than one connection
  open simultaneously. q and Python files run against the active connection,
  which can be chosen from the list of open connections.
- **Workbooks** - We have introduced Workbook files, which can be associated
  with a specific connection rather than just running against the active
  connection. These files are identified with the extension `*.kdb.q` (for q) or
  `*.kdb.py` (for Python) and are created in `.kx` directory of the current
  workspace folder.
  - A new **WORKBOOK** view displays the list of Workbooks per workspace.
- **Data sources** - Data sources can be associated with a specific connection
  rather than just running against the active connection. They are created in
  the `.kx` directory of the current workspace folder as `*.kdb.json` files.
  - A new **DATASOURCES** view displays the list of data sources per workspace.
- **Data Source Editor** - The data source editor visual design has been
  improved.
- **OUTLINE** - A new OUTLINE view provides support for q and quke files.
- **Command Grouping** - All extension commands are now grouped under the KX
  prefix.
- **Syntax Highlighting** - The syntax highlighting for q and quke files has
  been improved.
- **Connections Icons** - New status sensitive icons have been implemented for
  connections/
- **q file icon** - New icon for q files.

### Fixes

- Inconsistent command descriptions have been fixed.
- The Execute entire file button was only working when the code editor was
  selected. This is resolved.
- Language server, parser and linter improvements.
- Updated dependencies.

### Internal Improvements

- Corrected parser inconsistencies
- Language server support for quke files
- Improved query execution for Insights connections

# v1.4.0

### Enhancements

- Changed the workflow of adding new connections to improve the experience of
  new users

### Fixes

- Previously when running code without an active q connection nothing took
  place, now an error message is displayed
- KDB Results tab now supports display the result of a scan operation
- Using the query panel to re-run the query will now show the new results
- Corrected issues with linter warnings about undeclared variables, and declared
  variables not being used as parameters
- Connections must now have unique names
- Unprojected function assignments are now displayed in output
- The limitation of 64 characters for the server name has been increased to 2048
- "temporality" parameter of getData API in kdb Insights has been updated
- MacOS keyboard shortcut documentation has been updated
- Issues with the colorization of comments have been fixed

# v1.3.0

### Enhancements

- Ability to connect to Insights Enterprise in case of remote development
  environments such as WSL and SSH.
- Execute files from the right-click menu.
- On the Results tab, on a kdb Insights Enterprise connection, hover the mouse
  over a column header to see the column Q type if it exists.
- Linting enhancements:
  - Implement the following rules:
    - Declare after use
    - Invalid Escape
    - Fixed Seed
    - Too many arguments - when more than 8 arguments are being passed
  - Line length limits have been removed to ensure there are no warnings after a
    long block comment.
  - Handle .z.exit correctly.
  - Optionally disable linting.

### Fixes

- Ability to switch users connected to a kdb Insights Enterprise URL. The new
  flow to switch users when you are already logged in is as follows:
  - Disconnect from the URL.
  - Log into the URL using browser and log out of environment.
  - On reconnecting you are asked to enter your login details and you can chose
    a different user.

- Fix to ensure you can login again if a login attempt fails.

- Fix for an invalid "settings.json" file causing "Add Connection" to fail
  without error.

- Ensure the "Execute Entire File" button works even if the cursor is not in the
  code editor window.

- Fixes for the Data Sources:
  - Custom APIs are no longer listed, these will be added in a future release
    when the execution of a Custom API is supported.
  - The "Run" button will be greyed out while a Data Source is executing, to
    ensure there are no concurrent executions.
  - To see Data Source results within the "Output" tab, ensure that the output
    is from "q Console Output".

- Fixes for the tree:
  - The only variables being displayed were longs.
  - Connections were string queries were forbidden broke the tree

- Fixes for KDB Results:
  - incorrect display of empty tables
  - not displaying results for non-tables or non-atoms.

- Fix for incorrectly displayed types for local q and kdb Insights Enterprise
  connections.

- Fix for the console occasionally displaying the results from the previous
  query.

- Fix for syntax highlighting when using the @see qdoc tag

### Internal Improvements

- Fixed various CVEs

# v1.2.1

### Fixes

- Documentation fixes

# v1.2.0

### Enhancements

- Execution of Python code on kdb Insights Enterprise
- Rename symbol support
- Basic linting support
- kdb+/q REPL flow

### Fixes

- Fix auto closing quote in wrong place
- Fix confusing scratchpad wording
- Fix for datasource rename
- Fix for datasource qsql execution
- Fix flickering output tab
- Fix for activate results view on query execution
- Fix for displaying error messages from datasource execution
- Fix non-ascii character rendering for console and results view

### Internal Improvements

- Removed request-promise dependency
- Implemented webview tests

# v1.1.1

### Fixes

- Documentation fixes

# v1.1.0

### Enhancements

- Updated connection creation workflow
- Reduced visual noise in output pane

### Fixes

- Several fixes for results tab
- Fix where uppercase variables are flagged as issues
- Fix where removing connection did not disconnect first
- Fixes for highlighting and indenting
- Fix to remove option to run q in a new instance if not available

### Internal Improvements

- Updated authentication service
- Improved datasource rendering

# v1.0.1

### Internal Improvements

- Documentation improvements

# v1.0.0

### Enhancements

- Added kdb Insights Enterprise connections
- kdb Insights Enterprise Scratchpad integration; execute q commands and scripts
  in VS Code
- Create persisted Data Sources to execute API, SQL and qSQL against kdb
  Insights Enterprise connections
- Populate Scratchpads from Data Sources and interrogate on the scratchpad
- Support for TLS secured remote kdb connections
- KDB Results View - graphical tabular view of executed queries

### Internal Improvements

- Improved kdb connections tree to support embedded namespaces
- kdb connections tree is now sorted
- Autocomplete fixes for embedded namespaces

# v0.1.17

### Internal Improvements

- KX Language Server improvements

# v0.1.16

### Internal Improvements

- Renamed to 'kdb'

- Preview KX Language Server implementation

# v0.1.15

### Enhancements

- New context sensitive icons for tree view

- Refresh functionality moved from context menu to icon in view title bar

# v0.1.14

### Fixes

- Fix where namespaces without a prefix would have duplicate items and incorrect
  contexts

- Fix to display objects in the default namespace with no prepended "."

- Fix to only allow expanding the instance/node if a connection is active

- Fix to filter "," namespace from views retrieval

# v0.1.13

### Enhancements

- Added command to refresh server objects

### Fixes

- Server objects can now be enumerated without a pre-script

- Tree for non-default namespaces and variables are now filtered to ensure views
  are not present

- Views tree now shows views correctly

- Language server no longer makes duplicate suggestions

- Fix for context menu after new server object items are added, all options now
  shown

### Internal Improvements

- Logo improved to work with both light and dark themes

# v0.1.12

### Enhancements

- Added explorer tree for viewing q server objects

- Added autocomplete and code navigation

### Fixes

- Fixed colors for syntax highlighting

### Internal Improvements

- Added language server to support code completion and navigation

# v0.1.11

### Enhancements

- If no text is selected, Ctrl+Q will execute the current line

- Results now scroll into view on execution

- Clearer error message if empty query is executed

### Fixes

- QHOME path now respected for existing q installations, and local connections
  can be created for them

### Internal Improvements

- Queries are now wrapped with .Q.s to support displaying all possible types in
  results

- Branding updates

# v0.1.10

### Enhancements

- Updated onboarding flow design, also improved q process management after
  onboarding

- Added ability to execute a file or the current selection and display results
  in the Output pane

- Added activity bar

### Fixes

- Fix for Mac that showed a message when single clicking the connection in
  connection manager

### Internal Improvements

# v0.1.9

### Enhancements

- Updated onboarding flow to direct the user to the external KX website for new
  licenses.

- Updated onboarding flow to allow users to use both the base64 encoded string
  or downloaded file for license.

### Fixes

### Internal Improvements

- Removed q terminal from the extension with the decision to use the editor and
  output window in favor of the confusion with the terminal.

# v0.1.8

### Enhancements

- Updated the connection manager to validate input for new connections,
  including alias, hostname, port, username and password.

### Fixes

### Internal Improvements

# v0.1.7

### Enhancements

- Updated the connection manager to allow aliases to be optional.

### Fixes

### Internal Improvements

# v0.1.6

### Enhancements

### Fixes

- Fixed issue when after establishing a connection via connection manager, and
  the kdb instance going down, the UI still showed connected. This update will
  provide the user a toast style notification about the connection failure as
  well as updating the connection status in the connection manager UI (tree).

### Internal Improvements

# v0.1.5

### Enhancements

- Added the core Azure infrastructure code that will be used by subsequent
  releases to deploy KX Insights directly from VS Code.

- Added internal validation code for Azure resources.

### Fixes

- Fixed issue with bundling with esbuild to address issues with node-fetch used
  by Azure resources.

### Internal Improvements

# v0.1.4

### Enhancements

### Fixes

- Fixed extension activation not registered for terminal (and other new
  commands).

### Internal Improvements

# v0.1.3

### Enhancements

- Updated the connection manager to use aliases for connections

- Updated the connection manager to allow auth for kdb endpoints, using the
  secret storage in VS Code for protection of secrets

### Fixes

- Fixes to global storage for server info in better to manage form.

### Internal Improvements

- Initial infrastructure code for SQL queries from editor, more to come in next
  release.

# v0.1.2

### Enhancements

- Updated the q terminal to not be started by the Command Pallette and instead
  be started / stopped from the normal terminal controls.

- Updated the q terminal to use the shared connection manager for kdb
  connections.

- Added the walkthrough for new users.

### Fixes

- Updated installation logic. The extension will now check to see if QHOME is
  defined and if so, it will assume that the user has already installed the
  runtime. If there is no QHOME defined, the extension will prompt the user to
  install. These will use generic uris which we are still figuring out. There
  are really 3 profiles for users. The first would be a "managed" install, which
  would install the bits inside VS Code for the user. The second would be where
  the user wants to install q runtime outside of VS Code and use it in there,
  and be guided by the extension and the last is the advanced user who already
  has the q runtime installed.

### Internal Improvements

- Updated the internal connection manager caching for better response and less
  connections required when using multiple inputs such as q terminal and the
  editor pane.

# v0.1.1

### Enhancements

- Add visual indicator to registered connections in the kdb servers panel. This
  is used to inform the user of the currently connected (active connections) kdb
  server.

- Add logic to ensure only one connection can be activated at a specific time.

- Add welcome panel when no connections are registered.

### Fixes

- Removed the check for q install, this is being reworked to no annoy users with
  local installs.

### Internal Improvements
