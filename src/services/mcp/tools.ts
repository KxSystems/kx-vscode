/*
 * Copyright (c) 1998-2026 KX Systems Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the
 * License. You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the
 * specific language governing permissions and limitations under the License.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { workspace } from "vscode";
import { z } from "zod";

import { isMcpAllowed, isMcpEnabled } from "./mcpAccess";
import {
  explainProcessStop,
  queryTimeoutSeconds,
  TIMEOUT_GRACE_MS,
} from "./qTimeout";
import { LocalConnection } from "../../classes/localConnection";
import { showAgentQuery } from "../../commands/dataExplorerCommand";
import { ext } from "../../extensionVariables";
import {
  EXPLORER_PAGE_SIZE,
  ExplorerResult,
  ExplorerState,
  ExplorerViewState,
} from "../../models/dataExplorer";
import { isErrorResult, queryConstants } from "../../models/queryResult";
import { DataExplorerPanel } from "../../panels/dataExplorer";
import { MessageKind, notify } from "../../utils/notifications";
import { sanitizeQuery } from "../../utils/queryUtils";
import { InsightsNode } from "../kdbTreeProvider";

const logger = "mcp";

class QueryTimeout extends Error {}

// A query still running after kdb.mcp.queryTimeoutSeconds (plus a grace, so a
// q \T of the same value answers first) is reported to the agent as timed
// out. The query isn't cancelled: local connections have no cancel.
function withTimeout<T>(promise: Promise<T>, seconds: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new QueryTimeout(
            `The query exceeded its configured ${seconds}-second execution budget, and q did not respond within the additional ${TIMEOUT_GRACE_MS / 1000}-second grace period. q did not confirm that execution stopped, so the query may still be running, and this connection can't cancel it. Wait, or check the process before running more queries.`,
          ),
        ),
      seconds * 1000 + TIMEOUT_GRACE_MS,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Disconnecting doesn't stop a running query in q (it finishes first, and a
// reconnect waits behind it), so the user is only told why the connection is
// busy, with nothing offered.
function warnTimedOut(connectionName: string, seconds: number): void {
  notify(
    `An agent's query on '${connectionName}' ran past the ${seconds}-second MCP query timeout and may still be running in q. Other queries on this connection will wait until it finishes.`,
    MessageKind.WARNING,
    { logger },
  );
}

function maxOutputChars(): number {
  return workspace
    .getConfiguration("kdb")
    .get<number>("mcp.maxOutputChars", 20000);
}

// The output cut to the limit, with a note telling the agent how to narrow it
function capOutput(output: string): string {
  const limit = maxOutputChars();
  if (output.length <= limit) {
    return output;
  }
  return (
    output.slice(0, limit) +
    `\n\n[Output cut short: the first ${limit} of ${output.length} characters are shown. Narrow the query, for example by selecting fewer columns or rows, counting first, or using a smaller sample.]`
  );
}

// q's 'stop, which \T (and an interrupt) end a query with
function isStopError(result: string): boolean {
  return /^'?stop\b/.test(result.slice(queryConstants.error.length));
}

type McpResolution =
  | { kind: "ok"; connection: LocalConnection }
  | { kind: "refused"; message: string };

function refused(message: string): McpResolution {
  return { kind: "refused", message };
}

// Connected in this window and allowed for MCP
export function isAllowedAndConnected(conn: unknown): conn is LocalConnection {
  return (
    conn instanceof LocalConnection &&
    conn.connected &&
    isMcpAllowed(conn.connLabel)
  );
}

// A label shared with an Insights connection is never served through MCP
function sharesLabelWithInsights(label: string): boolean {
  return ext.connectionsList.some(
    (node) => node instanceof InsightsNode && node.label === label,
  );
}

// Both checks of the core rule, on every call, with an exact label match
// (never ConnectionManagementService's ip:port regex or its fallback to the
// active connection).
function resolveForMcp(connectionName: string): McpResolution {
  if (!isMcpEnabled()) {
    return refused("MCP access is turned off in the kdb extension settings.");
  }

  const nodes = ext.connectionsList.filter(
    (node) => node.label === connectionName,
  );
  if (nodes.length === 0) {
    return refused(`No connection named '${connectionName}'.`);
  }
  // A label shared by a kdb and an Insights connection is treated as Insights
  if (sharesLabelWithInsights(connectionName)) {
    return refused("Insights connections aren't supported through MCP yet.");
  }

  if (!isMcpAllowed(connectionName)) {
    return refused(
      `Connection '${connectionName}' is not allowed for MCP. Ask the user to enable 'Allow MCP access' on it.`,
    );
  }

  const connection = ext.connectedConnectionList.find(
    (conn): conn is LocalConnection =>
      conn instanceof LocalConnection && conn.connLabel === connectionName,
  );
  if (!connection?.connected) {
    return refused(
      `Connection '${connectionName}' isn't connected, so its q process may have stopped. Ask the user to check that the process is running, then connect to it in the kdb explorer.`,
    );
  }

  return { kind: "ok", connection };
}

// Allowed and connected, which is what list_connections shows
function listUsableConnections() {
  return ext.connectedConnectionList
    .filter(isAllowedAndConnected)
    .filter((conn) => !sharesLabelWithInsights(conn.connLabel))
    .map((conn) => ({ name: conn.connLabel }));
}

// Whether list_connections would list anything from this window
export function hasUsableConnection(): boolean {
  return listUsableConnections().length > 0;
}

function text(message: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text: message }], isError };
}

function log(message: string) {
  notify(message, MessageKind.DEBUG, { logger });
}

async function runQ(
  connectionName: string,
  code: string,
): Promise<CallToolResult> {
  const started = Date.now();
  // The q text is left out: it can hold credentials typed or generated into it
  const outcome = (result: CallToolResult, summary: string) => {
    log(
      `run_q on '${connectionName}' ${summary} in ${Date.now() - started}ms (${code.length} characters)`,
    );
    return result;
  };

  const resolution = resolveForMcp(connectionName);
  if (resolution.kind === "refused") {
    return outcome(text(resolution.message, true), "refused");
  }

  const seconds = queryTimeoutSeconds();
  const sent = Date.now();
  let result: unknown;
  try {
    result = await withTimeout(
      resolution.connection.executeQuery(sanitizeQuery(code), ".", true, false),
      seconds,
    );
  } catch (error) {
    if (error instanceof QueryTimeout) {
      warnTimedOut(connectionName, seconds);
      return outcome(text(error.message, true), "timed out");
    }
    const message = error instanceof Error ? error.message : String(error);
    return outcome(text(message, true), "failed");
  }

  if (isErrorResult(result)) {
    if (isStopError(result)) {
      const stop = await explainProcessStop(
        resolution.connection,
        Date.now() - sent,
      );
      return outcome(
        text(`${stop.message}\n\n${capOutput(result)}`, true),
        stop.timedOut ? "stopped by the process timeout" : "stopped by q",
      );
    }
    return outcome(text(capOutput(result), true), "returned a q error");
  }

  const output =
    typeof result === "string" ? result : JSON.stringify(result ?? "");
  return outcome(text(capOutput(output)), "succeeded");
}

// Opens the q's result in the Data Explorer. The agent is told what the table
// holds (rows, columns and their types), not its values: the user sees them,
// and run_q reads them. Each run, the first and any drill the user makes into
// it, is checked and timed as run_q is.
async function showInDataExplorer(
  connectionName: string,
  code: string,
  workspaceLabel: string,
): Promise<CallToolResult> {
  const started = Date.now();
  const outcome = (result: CallToolResult, summary: string) => {
    log(
      `show_in_data_explorer on '${connectionName}' ${summary} in ${Date.now() - started}ms (${code.length} characters)`,
    );
    return result;
  };

  const resolution = resolveForMcp(connectionName);
  if (resolution.kind === "refused") {
    return outcome(text(resolution.message, true), "refused");
  }

  const run = async (q: string) => {
    const again = resolveForMcp(connectionName);
    if (again.kind === "refused") {
      throw new Error(again.message);
    }
    const seconds = queryTimeoutSeconds();
    try {
      return await withTimeout(
        again.connection.executeQuery(sanitizeQuery(q), ".", false, false),
        seconds,
      );
    } catch (error) {
      if (error instanceof QueryTimeout) {
        warnTimedOut(connectionName, seconds);
      }
      throw error;
    }
  };

  const result = await showAgentQuery(connectionName, code, run);
  if (!result) {
    return outcome(
      text(
        "Another query replaced this one in the Data Explorer before it finished, so the tab doesn't show its result.",
        true,
      ),
      "was replaced",
    );
  }
  if (result.kind === "error") {
    return outcome(text(capOutput(result.message), true), "returned an error");
  }
  return outcome(
    text(
      capOutput(
        JSON.stringify(
          {
            window: workspaceLabel,
            shown: describeResult(result),
            note: "The user sees the values in the Data Explorer; this summary leaves them out. Use run_q to read values, and sort_data_explorer to sort the table the user sees.",
          },
          null,
          2,
        ),
      ),
    ),
    "succeeded",
  );
}

function describeResult(result: ExplorerResult) {
  switch (result.kind) {
    case "table":
      return {
        kind: "table",
        rows: result.table.total,
        rowsInTable: result.table.rows.length,
        truncated: result.table.truncated || undefined,
        columns: result.table.columns.map((column) => ({
          name: column.name,
          type: column.type,
          attribute: column.attribute,
          key: column.isKey || undefined,
          nested: column.drillable || undefined,
        })),
        warnings: result.table.warnings.length
          ? result.table.warnings
          : undefined,
      };
    case "text":
      return { kind: "text", value: result.text };
    case "error":
      return { kind: "error", message: result.message };
    case "expired":
      return { kind: "expired", message: result.message };
    default:
      return { kind: result.kind };
  }
}

// The Data Explorer tab, if it is open and shows a query on a connection that
// is allowed for MCP. A query the user ran on another connection is not the
// agent's to read or change.
function explorerRefused(message: string) {
  return { kind: "refused" as const, message };
}

function explorerForMcp():
  | { kind: "ok"; state: ExplorerState; view?: ExplorerViewState }
  | { kind: "refused"; message: string } {
  if (!isMcpEnabled()) {
    return explorerRefused(
      "MCP access is turned off in the kdb extension settings.",
    );
  }
  const snapshot = DataExplorerPanel.snapshot();
  if (!snapshot) {
    return explorerRefused(
      "No Data Explorer tab is open. Use show_in_data_explorer to open one.",
    );
  }
  const label = snapshot.state.connLabel;
  if (!label || !isMcpAllowed(label) || sharesLabelWithInsights(label)) {
    return explorerRefused(
      "The Data Explorer is showing a query on a connection that isn't allowed for MCP.",
    );
  }
  return { kind: "ok", ...snapshot };
}

// What the user is looking at, by column name, with the selected cells'
// values: what they point at is theirs to ask about.
function describeExplorer(state: ExplorerState, view?: ExplorerViewState) {
  const table = state.result.kind === "table" ? state.result.table : undefined;
  const nameOf = (field: string) =>
    table?.columns.find((column) => column.field === field)?.name ?? field;
  // A selected cell's row is its position in the result; a table kept on q
  // holds one page of it, which says where each of its rows is
  const valueAt = (row: number, field: string) =>
    table?.rows[table.page ? table.page.rowIds.indexOf(row) : row]?.[field];
  return {
    query: state.query,
    connection: state.connLabel,
    drillPath: state.path.map((step) => ({
      row: step.row,
      column: nameOf(step.field),
    })),
    shown: describeResult(state.result),
    sort: view?.sort && {
      column: nameOf(view.sort.field),
      direction: view.sort.direction,
    },
    page: view && {
      page: view.page + 1,
      of: view.pages,
      rowsPerPage: EXPLORER_PAGE_SIZE,
    },
    selectedCells: view?.selectedCount ?? 0,
    selected: view?.selected.map((cell) => ({
      row: cell.row,
      column: nameOf(cell.field),
      value: valueAt(cell.row, cell.field),
    })),
    fittedColumns:
      view?.fitted === "all"
        ? "all"
        : view?.fitted.map((field) => nameOf(field)),
  };
}

function dataExplorerState(): CallToolResult {
  const explorer = explorerForMcp();
  if (explorer.kind === "refused") {
    log("get_data_explorer_state refused");
    return text(explorer.message, true);
  }
  log("get_data_explorer_state succeeded");
  return text(
    capOutput(
      JSON.stringify(describeExplorer(explorer.state, explorer.view), null, 2),
    ),
  );
}

async function sortDataExplorer(
  columnName: string,
  direction: "ascending" | "descending" | "none",
): Promise<CallToolResult> {
  const explorer = explorerForMcp();
  if (explorer.kind === "refused") {
    log("sort_data_explorer refused");
    return text(explorer.message, true);
  }
  const result = explorer.state.result;
  if (result.kind !== "table") {
    return text("The Data Explorer isn't showing a table to sort.", true);
  }
  const column =
    result.table.columns.find((c) => c.name === columnName) ??
    result.table.columns.find((c) => c.field === columnName);
  if (!column) {
    return text(
      `The table has no column '${columnName}'. Its columns are: ${result.table.columns.map((c) => c.name).join(", ")}.`,
      true,
    );
  }
  // A table kept on q is sorted there, as long as q takes: no longer than a
  // query of the agent's may run
  const seconds = queryTimeoutSeconds();
  let sorted: Awaited<ReturnType<typeof DataExplorerPanel.sort>>;
  try {
    sorted = await withTimeout(
      DataExplorerPanel.sort(
        column.field,
        direction === "none" ? undefined : direction,
        explorer.state,
      ),
      seconds,
    );
  } catch (error) {
    if (!(error instanceof QueryTimeout)) throw error;
    log("sort_data_explorer timed out");
    return text(
      `The Data Explorer's table is sorted in q, which hasn't answered within the ${seconds}-second limit (kdb.mcp.queryTimeoutSeconds), plus a ${TIMEOUT_GRACE_MS / 1000}-second grace. The sort may still finish: call get_data_explorer_state to see what the tab shows.`,
      true,
    );
  }
  if (!sorted) {
    log("sort_data_explorer got no answer");
    return text(
      "The Data Explorer didn't sort: it didn't respond, or it now shows another query. Call get_data_explorer_state and try again.",
      true,
    );
  }
  log("sort_data_explorer succeeded");
  return text(
    capOutput(
      JSON.stringify(describeExplorer(sorted.state, sorted.view), null, 2),
    ),
  );
}

const SHOW_IN_DATA_EXPLORER_DESCRIPTION = `Run q code on a kdb+ or q process the user has allowed and connected in VS Code, and show the result to the user as a table in the kdb extension's Data Explorer tab.

Use this when the user wants to see data, such as a table. It returns a summary of what is shown (row count, column names and types), not the values: use run_q to read values. The code runs in that process, so it can change its data and files. Call list_connections first to find the process names.`;

const GET_DATA_EXPLORER_STATE_DESCRIPTION = `Report what the user sees in the kdb extension's Data Explorer: the query and connection, the columns, the sort, the page, any cell the user drilled into, and the cells the user has selected, with their values (up to 100). Use this to find out what the user is looking at or pointing to.`;

const SORT_DATA_EXPLORER_DESCRIPTION = `Sort the table the user sees in the kdb extension's Data Explorer by one of its columns, as clicking the column header does: descending, ascending, or none to take the sort off. Use this, rather than running the query again sorted, when the user asks to sort the table they are looking at. The data in q is not changed.`;

const RUN_Q_DESCRIPTION = `Run q code on a kdb+ or q process the user has allowed and connected in VS Code, and return the result as console text, or the q error.

The code runs in that process, so it can change its data and files.
Output longer than the user's limit is cut short. Call list_connections first to find the process names.`;

const NO_CONNECTIONS =
  "No kdb+ or q processes are available. Ask the user to check that their process is running, connected in VS Code, and has MCP access allowed.";

export function registerTools(server: McpServer, workspaceLabel: string): void {
  server.registerTool(
    "list_connections",
    {
      description:
        "List the kdb+ and q processes (kdb+, KDB-X, q) that the user has allowed for MCP and connected in the kdb VS Code extension, and the workspace name. Use this for any request about the user's kdb+ or q processes, servers or data, rather than other MCP servers or connectors. If no processes are listed, or the server can't be reached, check that the kdb+ or q process is running, connected in the kdb VS Code extension, and has MCP access allowed.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      const connections = listUsableConnections();
      log(`list_connections returned ${connections.length} connection(s)`);
      // The server runs while any connection is allowed, connected or not,
      // so an empty list usually means the q process isn't connected yet
      const body =
        connections.length > 0
          ? { workspace: workspaceLabel, connections }
          : { workspace: workspaceLabel, connections, hint: NO_CONNECTIONS };
      return text(JSON.stringify(body, null, 2));
    },
  );

  server.registerTool(
    "run_q",
    {
      description: RUN_Q_DESCRIPTION,
      inputSchema: {
        connection: z
          .string()
          .describe("The exact connection name from list_connections"),
        code: z.string().describe("The q code to run"),
      },
      annotations: { openWorldHint: false },
    },
    async ({ connection, code }) => runQ(connection, code),
  );

  server.registerTool(
    "show_in_data_explorer",
    {
      description: SHOW_IN_DATA_EXPLORER_DESCRIPTION,
      inputSchema: {
        connection: z
          .string()
          .describe("The exact connection name from list_connections"),
        code: z.string().describe("The q code whose result to show"),
      },
      annotations: { openWorldHint: false },
    },
    async ({ connection, code }) =>
      showInDataExplorer(connection, code, workspaceLabel),
  );

  server.registerTool(
    "get_data_explorer_state",
    {
      description: GET_DATA_EXPLORER_STATE_DESCRIPTION,
      annotations: { readOnlyHint: true },
    },
    async () => dataExplorerState(),
  );

  server.registerTool(
    "sort_data_explorer",
    {
      description: SORT_DATA_EXPLORER_DESCRIPTION,
      inputSchema: {
        column: z
          .string()
          .describe("The column's name, as get_data_explorer_state lists it"),
        direction: z
          .enum(["ascending", "descending", "none"])
          .describe("The order to sort in, or none to take the sort off"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ column, direction }) => sortDataExplorer(column, direction),
  );
}
