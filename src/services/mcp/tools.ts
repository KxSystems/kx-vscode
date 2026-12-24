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

import { compact, CompactValue } from "./compact";
import { isMcpAllowed, isMcpEnabled } from "./mcpAccess";
import {
  explainProcessStop,
  queryTimeoutSeconds,
  TIMEOUT_GRACE_MS,
} from "./qTimeout";
import { LocalConnection } from "../../classes/localConnection";
import {
  agentPlotImage,
  AgentRun,
  AgentShown,
  AgentTab,
  agentTab,
  AgentUpdate,
  showAgentQuery,
  shownTabId,
  updateAgentTab,
} from "../../commands/dataExplorerCommand";
import { ext } from "../../extensionVariables";
import {
  DrillRange,
  EXPLORER_PAGE_SIZE,
  ExplorerResult,
  ExplorerState,
  ExplorerViewState,
  isDrawnType,
  PathStep,
  PLOT_TYPES,
  PlotResult,
  PlotType,
} from "../../models/dataExplorer";
import { isErrorResult, queryConstants } from "../../models/queryResult";
import { DataExplorerPanel } from "../../panels/dataExplorer";
import { heatmapSummary } from "../../utils/heatmap";
import { MessageKind, notify } from "../../utils/notifications";
import { pngSize } from "../../utils/plots";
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
            `The query exceeded its configured ${seconds}-second timeout. q did not confirm that execution stopped, so the query may still be running, and this connection can't cancel it. Wait, or check the process before running more queries.`,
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

  // A byte vector printed as hex would fill the agent's context to the cap
  if (typeof result === "string" && result.startsWith(PNG_HEX)) {
    return outcome(
      text(
        'The result is a PNG image, which isn\'t returned as text. To show the user a plot of data, open the data in the Data Explorer with show_in_data_explorer and plot "heatmap".',
      ),
      "returned an image",
    );
  }

  const output =
    typeof result === "string" ? result : JSON.stringify(result ?? "");
  return outcome(text(capOutput(output)), "succeeded");
}

const PNG_HEX = "0x89504e470d0a1a0a";

// An agent's way to its connection for the Data Explorer: checked again
// through MCP each time, and bounded by the query timeout
function agentFor(connectionName: string): AgentRun {
  return {
    connection: () => {
      const again = resolveForMcp(connectionName);
      if (again.kind === "refused") throw new Error(again.message);
      return again.connection;
    },
    bound: async (run) => {
      const seconds = queryTimeoutSeconds();
      try {
        return await withTimeout(run, seconds);
      } catch (error) {
        if (error instanceof QueryTimeout) {
          warnTimedOut(connectionName, seconds);
        }
        throw error;
      }
    },
  };
}

// What the agent is told when the process runs an older copy of the
// extension's kxda, so it can pass on that a reload is waiting in VS Code
const KXDA_STALE_NOTE =
  "The q process runs an older copy of the kxda module than this extension ships, so newer Data Explorer features, such as some plot types, fail on it until it is reloaded. VS Code shows the user a warning offering Reload kxda: tell the user to choose it, or to restart the q process. Either clears every result the Data Explorer keeps on that process.";

function kxdaNote(agent: AgentRun): Record<string, CompactValue> {
  try {
    return agent.connection().loadedKxda()?.how === "stale"
      ? { kxda: KXDA_STALE_NOTE }
      : {};
  } catch {
    return {};
  }
}

// Opens the q's result in the Data Explorer. The agent is told what the table
// holds (rows, columns and their types), not its values: the user sees them,
// and run_q reads them. The query runs once, checked and timed as run_q is,
// and the whole call, loading kxda and reading the first page included, is
// bounded by the same timeout; drills, sorts and pages read the kept result.
async function showInDataExplorer(
  connectionName: string,
  code: string,
  workspaceLabel: string,
  plot: PlotType = "table",
  settings?: PlotRequest,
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

  const agent = agentFor(connectionName);
  const seconds = queryTimeoutSeconds();
  let shown: AgentShown | undefined;
  try {
    shown = await withTimeout(
      showAgentQuery(connectionName, code, agent),
      seconds,
    );
  } catch (error) {
    if (!(error instanceof QueryTimeout)) throw error;
    return outcome(
      text(
        `The Data Explorer hasn't shown the result within the ${seconds}-second limit (kdb.mcp.queryTimeoutSeconds). q may still be running the query, or the user hasn't yet answered a prompt to install the kxda module. Call get_data_explorer_state to see what the tab shows.`,
        true,
      ),
      "timed out",
    );
  }
  if (!shown) {
    return outcome(
      text(
        "Another query replaced this one in the Data Explorer before it finished, so the tab doesn't show its result.",
        true,
      ),
      "was replaced",
    );
  }
  const { result, ran, id } = shown;
  if (result.kind === "error" || result.kind === "expired") {
    return outcome(text(capOutput(result.message), true), "returned an error");
  }

  // The plot is drawn over the result now kept on q, in the time left
  let drawn: AgentShown | undefined;
  if (plot !== "table" && result.kind === "table") {
    const left = Math.max(1, seconds - (Date.now() - started) / 1000);
    try {
      drawn = await withTimeout(
        updateAgentTab(
          {
            plot: {
              type: plot,
              settings: settings && plotSettings(settings, result),
            },
          },
          agent,
        ),
        left,
      );
    } catch (error) {
      if (!(error instanceof QueryTimeout)) throw error;
      return outcome(
        text(
          `The table is shown, but the ${plot} wasn't drawn within the ${seconds}-second limit (kdb.mcp.queryTimeoutSeconds). Call get_data_explorer_state to see whether it was drawn since.`,
          true,
        ),
        "timed out drawing",
      );
    }
    const failed = drawn && plotFailure(drawn);
    if (failed) {
      return outcome(
        text(
          capOutput(
            `The query's result is shown in the Data Explorer as a table, but the ${plot} couldn't be drawn:\n\n${failed}${kxdaNote(agent).kxda ? `\n\n${KXDA_STALE_NOTE}` : ""}`,
          ),
          true,
        ),
        `drew no ${plot}`,
      );
    }
  }
  return outcome(
    text(
      capOutput(
        compact({
          window: workspaceLabel,
          id,
          runtime_ms: ran?.ms,
          ...openedFields(result),
          ...plotFields(agentTab()),
          ...kxdaNote(agent),
          note: "Shown in the Data Explorer's one tab, in place of what it showed before. The user sees the values there; this summary leaves them out. Use run_q to read values. To sort the table the user sees, call update_data_explorer with this id and a sort: don't run the query again sorted.",
        }),
      ),
    ),
    "succeeded",
  );
}

/**
 * A plot's settings as an agent gives them, by column name: each plot type
 * takes the ones that are its own
 */
interface PlotRequest {
  x?: AxisRequest;
  y?: AxisRequest;
  gradient?: "linear" | "log";
}

interface AxisRequest {
  column?: string;
  scale?: "linear" | "log";
  bins?: number;
  width?: string;
}

// The settings as the tab takes them, each column named by its field in the
// table shown
function plotSettings(request: PlotRequest, result: ExplorerResult) {
  const columns = result.kind === "table" ? result.table.columns : [];
  const field = (name?: string) =>
    name === undefined
      ? name
      : (columns.find((c) => c.name === name)?.field ?? name);
  const axis = (value?: AxisRequest) =>
    value && { ...value, column: field(value.column) };
  return { ...request, x: axis(request.x), y: axis(request.y) };
}

// Why the plot an update asked for wasn't drawn, or undefined when it was
// or none was asked for
function plotFailure(shown: AgentShown): string | undefined {
  if (shown.result.kind === "error" || shown.result.kind === "expired") {
    return shown.result.message;
  }
  const plot: PlotResult | undefined = shown.plot;
  return plot?.kind === "error" ? plot.message : undefined;
}

// A step of the tab's path as an agent reads it
function pathField(
  step: PathStep,
  nameOf: (field: string) => string,
): Record<string, CompactValue> {
  if ("plotType" in step) return { plotType: step.plotType };
  if ("bounds" in step) {
    return {
      bounds: step.bounds.map((bound) => ({
        column: nameOf(bound.column),
        minimum: bound.minimum,
        maximum: bound.maximum,
      })),
    };
  }
  return { row: step.row, column: nameOf(step.field) };
}

// What an agent is told of how the tab shows its value: "table", or the
// plot's settings, what it drew, and a q expression for what it was drawn
// from. The image itself only comes from get_plot_image.
function plotFields(tab?: AgentTab): Record<string, CompactValue> {
  const type = tab?.plotType;
  if (!tab || !isDrawnType(type)) return { plot: "table" };
  const result = tab.plot?.result;
  const drawn =
    result?.kind === "image" && result.data.type === type ? result : undefined;
  const status = drawn
    ? "drawn"
    : result?.kind === "image"
      ? "idle"
      : (result?.kind ?? "idle");
  const binned = (value?: {
    column?: string;
    scale: string;
    bins: number;
    width?: string;
  }) =>
    value && {
      column: value.column,
      scale: value.scale,
      ...(value.width ? { width: value.width } : { bins: value.bins }),
    };
  const common = {
    status,
    error: result?.kind === "error" ? result.message : undefined,
    rows: drawn?.data.rows,
    leftOut: drawn?.data.skipped || undefined,
    image: drawn && pngSize(drawn.image),
    counts: drawn && `.kxda.plotted[${qId(tab.key)}]`,
  };
  const settings = tab.plot?.settings.heatmap;
  const data = drawn?.data;
  return {
    plot: {
      type,
      x: binned(settings?.x),
      y: binned(settings?.y),
      gradient: settings?.gradient,
      bins: data && { x: data.x.low.length, y: data.y.low.length },
      ...common,
      note: data
        ? "The user sees the heatmap. To explain it, call get_data_explorer_state and answer from its summary. counts is a q expression (run it with run_q) for its grid g, a dictionary of type, x, y, counts, rows and skipped. g`x and g`y are each a dictionary of column, scale, width, low and high: low and high are lists with an item per bin, its lowest and highest value (numbers, or q text in the column's type for a temporal), so x bin i runs from g[`x;`low;i] to g[`x;`high;i]. counts is a list per y bin of the rows in each x bin, so g[`counts;y;x] is the cell at x, y. rows is how many rows the value shown has, skipped how many of them were left out (null, infinite, or not positive on a log scale). To drill into a cell, call update_data_explorer with plot_drill x and y, bins numbered from 0 at the bottom left; into a band of values, with x or y as {from, to}. Do that rather than selecting the rows with run_q or changing the bins: the drill reads the result kept in q and is added to the breadcrumb."
        : undefined,
    },
  };
}

// The drawn heatmap's counts in brief, so explaining it needs no other call
function plotSummary(tab?: AgentTab) {
  const result = tab?.plot?.result;
  if (result?.kind !== "image" || result.data.type !== tab?.plotType) {
    return undefined;
  }
  return heatmapSummary(result.data);
}

// What an agent is told of a result it opened: its size, page and columns,
// never its values
function openedFields(result: ExplorerResult): Record<string, CompactValue> {
  if (result.kind !== "table") {
    return result.kind === "text"
      ? { kind: "text", value: result.text }
      : { kind: result.kind };
  }
  const { table } = result;
  return {
    kind: "table",
    count: table.page?.count ?? table.total,
    paging: {
      size: EXPLORER_PAGE_SIZE,
      current: Math.floor((table.page?.offset ?? 0) / EXPLORER_PAGE_SIZE),
    },
    truncated: table.truncated || undefined,
    truncatedBy: table.truncatedBy,
    columns: table.columns.map((column) => ({
      name: column.name,
      type: column.type,
      attribute: column.attribute,
      key: column.isKey || undefined,
      nested: column.drillable || undefined,
    })),
    warnings: table.warnings.length ? table.warnings : undefined,
  };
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

// A tab's id as a q GUID, as .kxda takes it
function qId(id: string) {
  return `"G"$"${id}"`;
}

// What the user is looking at, by column name: the settings, and in place of
// the data, q expressions for it on the kept entry. The selected cells come
// with their values: what the user points at is theirs to ask about.
function describeExplorer(
  state: ExplorerState,
  view: ExplorerViewState | undefined,
  tab: AgentTab | undefined,
): Record<string, CompactValue> {
  const table = state.result.kind === "table" ? state.result.table : undefined;
  const nameOf = (field: string) =>
    table?.columns.find((column) => column.field === field)?.name ?? field;
  // A selected cell's row is its position in the result; a table kept on q
  // holds one page of it, which says where each of its rows is
  const valueAt = (row: number, field: string) =>
    table?.rows[table.page ? table.page.rowIds.indexOf(row) : row]?.[field];
  const offset = table?.page?.offset ?? 0;
  const current = view?.page ?? Math.floor(offset / EXPLORER_PAGE_SIZE);
  const rowCount = table?.page?.count ?? table?.rows.length ?? 0;
  const sort = tab?.sort ?? view?.sort;
  const opened = openedFields(state.result);
  delete opened.paging;
  return {
    id: tab?.id,
    connection: state.connLabel,
    query: state.query,
    runtime_ms: state.ran?.ms,
    created: state.ran ? new Date(state.ran.at).toISOString() : undefined,
    cached: state.ran?.cached,
    path: state.path.length
      ? state.path.map((step) => pathField(step, nameOf))
      : undefined,
    sort: sort
      ? { column: nameOf(sort.field), direction: sort.direction }
      : "none",
    paging: table && {
      size: EXPLORER_PAGE_SIZE,
      current,
      pages:
        view?.pages ?? Math.max(1, Math.ceil(rowCount / EXPLORER_PAGE_SIZE)),
    },
    ...opened,
    ...plotFields(tab),
    summary: plotSummary(tab),
    data: tab && `.kxda.cache[${qId(tab.key)};${tab.step}]`,
    rows:
      tab &&
      `.kxda.page[${qId(tab.key)};${tab.step};${current * EXPLORER_PAGE_SIZE};${EXPLORER_PAGE_SIZE}]`,
    focusedRow: view?.selected[0]?.row,
    selectedCells: view?.selectedCount || undefined,
    selected: view?.selected.length
      ? view.selected.map((cell) => ({
          row: cell.row,
          column: nameOf(cell.field),
          value: valueAt(cell.row, cell.field),
        }))
      : undefined,
    fittedColumns:
      view?.fitted === "all"
        ? "all"
        : view?.fitted.length
          ? view.fitted.map((field) => nameOf(field))
          : undefined,
  };
}

function dataExplorerState(id: string | undefined): CallToolResult {
  const explorer = explorerForMcp();
  if (explorer.kind === "refused") {
    log("get_data_explorer_state refused");
    return text(explorer.message, true);
  }
  if (!tabFor(id)) {
    log("get_data_explorer_state refused: no such tab");
    return text(noSuchTab(id), true);
  }
  log("get_data_explorer_state succeeded");
  return text(
    capOutput(
      compact(describeExplorer(explorer.state, explorer.view, agentTab())),
    ),
  );
}

function noSuchTab(id: string | undefined) {
  return `No Data Explorer tab has id '${id}': it was closed, or now shows another query. Use "focused" for the open tab, or show_in_data_explorer to open one.`;
}

// The tab a call names: "focused", or its id, which names the query the open
// tab shows and stops working once it shows another. The tab's id, or
// "focused" for a tab that shows no query of its own.
function tabFor(id: string | undefined): string | undefined {
  if (!DataExplorerPanel.tabId()) return undefined;
  const shown = shownTabId();
  if (!id || id === "focused") return shown ?? "focused";
  return id === shown ? shown : undefined;
}

/** An agent's update, by column name */
interface UpdateRequest {
  id?: string;
  query?: string;
  sort?: { column: string; direction: "ascending" | "descending" | "none" };
  drill?: { row: number; column: string };
  back?: number;
  page?: number;
  plot?: PlotRequest & { type?: PlotType };
  plot_drill?: { x?: DrillRange; y?: DrillRange };
}

async function updateDataExplorer(
  request: UpdateRequest,
): Promise<CallToolResult> {
  const started = Date.now();
  const explorer = explorerForMcp();
  if (explorer.kind === "refused") {
    log("update_data_explorer refused");
    return text(explorer.message, true);
  }
  const tabId = tabFor(request.id);
  if (!tabId) {
    log("update_data_explorer refused: no such tab");
    return text(noSuchTab(request.id), true);
  }
  const { state } = explorer;
  const { query, sort, drill, back, page } = request;
  const plotDrill = request.plot_drill;
  const table = state.result.kind === "table" ? state.result.table : undefined;
  // A column named, by its name or field, in the table shown now
  const columnFor = (name: string) =>
    table?.columns.find((c) => c.name === name) ??
    table?.columns.find((c) => c.field === name);
  const noColumn = (name: string) =>
    text(
      table
        ? `The table has no column '${name}'. Its columns are: ${table.columns.map((c) => c.name).join(", ")}.`
        : "The Data Explorer isn't showing a table.",
      true,
    );
  // A drill names a column of the table shown now, unless a new query or
  // going back comes first; a sort, of what the drill then shows. Those
  // are left for q, whose kxda signals an unknown column or row.
  const drillHere = drill && query === undefined && !back;
  const drillColumn = drill && columnFor(drill.column);
  if (drillHere && !drillColumn) return noColumn(drill.column);
  // Only a column of nested values can be drilled into, as in the tab
  if (drillHere && drillColumn && !drillColumn.drillable) {
    const nested = table?.columns.filter((c) => c.drillable) ?? [];
    return text(
      `Column '${drillColumn.name}' holds no nested values, so it can't be drilled into. ${
        nested.length
          ? `The columns that can be: ${nested.map((c) => c.name).join(", ")}.`
          : "No column of this table can be."
      }`,
      true,
    );
  }
  const sortHere = sort && query === undefined && !back && !drill;
  const sortColumn = sort && columnFor(sort.column);
  if (sortHere && !sortColumn) return noColumn(sort.column);

  const seconds = queryTimeoutSeconds();
  // A tab whose result isn't kept on q holds it whole, and can only be
  // sorted, in the webview, as a header click does
  if (!agentTab()) {
    if (
      !sort ||
      !sortColumn ||
      query !== undefined ||
      drill ||
      back ||
      page ||
      request.plot ||
      plotDrill
    ) {
      return text(
        "The Data Explorer tab doesn't keep its result in q, so it can only be sorted. Call show_in_data_explorer to open the query again.",
        true,
      );
    }
    return sortInWebview(
      state,
      sortColumn.field,
      sort.direction,
      tabId,
      started,
      seconds,
    );
  }

  const agent = agentFor(state.connLabel ?? "");
  let shown: AgentShown | undefined;
  try {
    shown = await withTimeout(
      updateAgentTab(
        {
          query,
          back,
          drill: drill && {
            row: drill.row,
            field: drillColumn?.field ?? drill.column,
          },
          sort: sort && {
            field: sortColumn?.field ?? sort.column,
            direction: sort.direction === "none" ? undefined : sort.direction,
          },
          page,
          plot: plotUpdate(request.plot, state.result),
          plotDrill,
        },
        agent,
      ),
      seconds,
    );
  } catch (error) {
    if (!(error instanceof QueryTimeout)) throw error;
    log("update_data_explorer timed out");
    return text(
      `The Data Explorer's update runs in q, which hasn't answered within the ${seconds}-second limit (kdb.mcp.queryTimeoutSeconds). It may still finish: call get_data_explorer_state to see what the tab shows.`,
      true,
    );
  }
  if (!shown) {
    log("update_data_explorer got no answer");
    return text(
      "The Data Explorer didn't change: it now shows another query, or was closed. Call get_data_explorer_state and try again.",
      true,
    );
  }
  const { result } = shown;
  if (result.kind === "error" || result.kind === "expired") {
    log("update_data_explorer returned an error");
    return text(capOutput(result.message), true);
  }
  if (shown.plot?.kind === "error") {
    log("update_data_explorer drew no plot");
    return text(
      capOutput(
        `The tab changed, but the plot couldn't be drawn:\n\n${shown.plot.message}\n\n${compact({ ...updatedFields(shown, started), ...kxdaNote(agent) })}`,
      ),
      true,
    );
  }
  log("update_data_explorer succeeded");
  return text(
    capOutput(
      compact({ ...updatedFields(shown, started), ...kxdaNote(agent) }),
    ),
  );
}

// An agent's plot request as the tab takes it: the type, and the plot's
// settings with their columns by field
function plotUpdate(
  request: UpdateRequest["plot"],
  result: ExplorerResult,
): AgentUpdate["plot"] {
  if (!request) return undefined;
  const { type, ...settings } = request;
  const asked = Object.keys(settings).length > 0;
  return {
    type,
    settings: asked ? plotSettings(settings, result) : undefined,
  };
}

// The plot the tab shows, for the agent to see
function plotImage(id: string | undefined): CallToolResult {
  const explorer = explorerForMcp();
  if (explorer.kind === "refused") {
    log("get_plot_image refused");
    return text(explorer.message, true);
  }
  if (!tabFor(id)) {
    log("get_plot_image refused: no such tab");
    return text(noSuchTab(id), true);
  }
  const shown = agentPlotImage();
  if ("message" in shown) {
    log("get_plot_image found no image");
    return text(shown.message, true);
  }
  log("get_plot_image succeeded");
  const base64PNG = shown.image.replace(/^data:image\/png;base64,/, "");
  return {
    content: [{ type: "image", data: base64PNG, mimeType: "image/png" }],
  };
}

// What an agent is told after an update: the tab as it now is, no values
function updatedFields(
  shown: AgentShown,
  started: number,
): Record<string, CompactValue> {
  const tab = agentTab();
  const table = shown.result.kind === "table" ? shown.result.table : undefined;
  const nameOf = (field: string) =>
    table?.columns.find((c) => c.field === field)?.name ?? field;
  // The page is the one the result shows: an update that changes nothing
  // leaves the tab on the page the user had
  const fields = openedFields(shown.result);
  return {
    id: shown.id,
    runtime_ms: Date.now() - started,
    path: tab?.path.length
      ? tab.path.map((step) => pathField(step, nameOf))
      : undefined,
    sort: tab?.sort
      ? { column: nameOf(tab.sort.field), direction: tab.sort.direction }
      : "none",
    ...fields,
    ...plotFields(tab),
  };
}

// Sorts a table the tab holds whole, in the webview, as a header click does
async function sortInWebview(
  state: ExplorerState,
  field: string,
  direction: "ascending" | "descending" | "none",
  tabId: string,
  started: number,
  seconds: number,
): Promise<CallToolResult> {
  let sorted: Awaited<ReturnType<typeof DataExplorerPanel.sort>>;
  try {
    sorted = await withTimeout(
      DataExplorerPanel.sort(
        field,
        direction === "none" ? undefined : direction,
        state,
      ),
      seconds,
    );
  } catch (error) {
    if (!(error instanceof QueryTimeout)) throw error;
    log("update_data_explorer timed out");
    return text(
      `The Data Explorer hasn't sorted within the ${seconds}-second limit (kdb.mcp.queryTimeoutSeconds). Call get_data_explorer_state to see what the tab shows.`,
      true,
    );
  }
  if (!sorted) {
    log("update_data_explorer got no answer");
    return text(
      "The Data Explorer didn't sort: it didn't respond, or it now shows another query. Call get_data_explorer_state and try again.",
      true,
    );
  }
  log("update_data_explorer succeeded");
  const { view } = sorted;
  const table =
    sorted.state.result.kind === "table"
      ? sorted.state.result.table
      : undefined;
  const nameOf = (f: string) =>
    table?.columns.find((c) => c.field === f)?.name ?? f;
  const fields = openedFields(sorted.state.result);
  if (typeof fields.paging === "object") {
    fields.paging = { size: EXPLORER_PAGE_SIZE, current: view.page };
  }
  return text(
    capOutput(
      compact({
        id: tabId,
        runtime_ms: Date.now() - started,
        sort: view.sort
          ? { column: nameOf(view.sort.field), direction: view.sort.direction }
          : "none",
        ...fields,
      }),
    ),
  );
}

const SHOW_IN_DATA_EXPLORER_DESCRIPTION = `Run q code on a kdb+ or q process the user has allowed and connected in VS Code, and show the result to the user as a table in the kdb extension's Data Explorer tab.

There is one Data Explorer tab, and it can't show two results at once. If the tab already shows a result, this replaces it, along with its drill path and sort, and the id an earlier call returned stops working. So before calling this, ask the user in chat whether to replace what the tab shows, and call it only once they say yes. If the user wants to keep it, tell them to open a second tab from the Data Explorer themselves. Tell the user the result is shown in the Data Explorer, not that a new tab was opened.

Use this when the user wants to see data, such as a table, or a plot of it. With plot "heatmap" the result is shown as a heatmap of two numeric or temporal columns, counting the rows in each cell. Plots are reduced in q and drawn with matplotlib in that process through PyKX. The process needs PyKX loaded and matplotlib installed: if either is missing, the error says so, and you should tell the user how to fix it. Shape the query so the columns to plot are in its result.

It returns a summary of what is shown (row count, column names and types, and the plot's settings), not the values or the image: use run_q to read values, and get_plot_image to see the plot. The code runs in that process, so it can change its data and files. Call list_connections first to find the process names.`;

const AXIS_SCHEMA = z.object({
  column: z
    .string()
    .optional()
    .describe("A numeric or temporal column of the table shown"),
  scale: z.enum(["linear", "log"]).optional().describe("The axis's scale"),
  bins: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .optional()
    .describe("How many bins, in place of a width"),
  width: z
    .string()
    .optional()
    .describe(
      'Each bin\'s width, in place of a count: a number in the column\'s units, or a q literal such as "0D00:05" for a timestamp; in decades on a log scale. "" goes back to a count.',
    ),
});

const PLOT_SETTINGS_SCHEMA = z.object({
  x: AXIS_SCHEMA.optional().describe("The horizontal axis, binned"),
  y: AXIS_SCHEMA.optional().describe("The vertical axis, binned"),
  gradient: z
    .enum(["linear", "log"])
    .optional()
    .describe("Heatmap only: how a cell's row count maps to its colour"),
});

// One bin of a plot's axis, the first and last of a run of them, or a range
// of the axis's values
const VALUE = z.union([z.number(), z.string()]);
const DRILL_RANGE = z.union([
  z.number().int().min(0),
  z.tuple([z.number().int().min(0), z.number().int().min(0)]),
  z.object({ from: VALUE, to: VALUE }),
]);

const PLOT_TYPE_NAMES = PLOT_TYPES.map((plot) => plot.type) as [
  PlotType,
  ...PlotType[],
];

const GET_PLOT_IMAGE_DESCRIPTION = `Return the plot a tab of the kdb extension's Data Explorer shows, as a PNG image, to look at what the user sees. Only for a plot: for a table, read its data with the data expression get_data_explorer_state gives, through run_q. The image is large, so call this only when you need to see the plot; get_data_explorer_state describes it, and gives a q expression for its bins and counts, without it.`;

const TAB_ID_DESCRIPTION =
  'The tab: "focused" (the default) for the open tab, or the id show_in_data_explorer returned';

const GET_DATA_EXPLORER_STATE_DESCRIPTION = `Report what the user sees in a tab of the kdb extension's Data Explorer: the query and connection, when it ran, the drill path, the sort, the page, the columns, and the cells the user has selected, with their values (up to 100; focusedRow is the first one's row). The data itself isn't sent: data is a q expression for the whole value shown, kept in q, and rows one for the page the user sees. Run either with run_q to read values. With a plot shown, it also gives the plot's settings, its bins, a summary of each axis's bins and the fullest cells, and counts, a q expression for every cell. To describe or explain a heatmap, answer from the summary: it needs no run_q or get_plot_image. get_plot_image gives the image. Use this to find out what the user is looking at or pointing to. To sort, drill into or page the table, or change or drill into the plot, call update_data_explorer.`;

const UPDATE_DATA_EXPLORER_DESCRIPTION = `Change what a tab of the kdb extension's Data Explorer shows, leaving everything not named as it is: run a new query in it, go back up the drill path, drill into a cell, sort, or show another page.

Use plot to switch between the table and a plot (heatmap), or to change the settings of the plot type shown: its columns, scales (linear or log), and bins (a count or a width); a heatmap's gradient. The plot is drawn again. Use plot_drill to drill into a heatmap cell, as the user clicking it does, or a band or block of cells: x and y each take {from, to} values of its column, a bin or [first, last], and one left out takes the whole axis, so "the $63 to $75 band" of a price on y is plot_drill {y: {from: 63, to: 75}}, with no need to find bins or read anything first. The tab then shows the rows in it, and the plot is drawn again over them. Whenever the user asks to drill into, zoom into, filter to or see the rows of a cell, band, range or area of the heatmap, use plot_drill, giving the values the user named as {from, to}: don't run the query again filtered to the values, with query, run_q or show_in_data_explorer, which runs it again and starts a new breadcrumb. Don't change the bins to drill: leave the plot's settings as they are. Going back takes off a drill, a plot type change or a plot drill, in turn.

Call this whenever the user asks to sort, order or rank the table in the Data Explorer, or one you opened with show_in_data_explorer, by a column (descending, ascending, or none to take the sort off), as clicking the column header does. Don't run the query again with xasc, xdesc, iasc or idesc, or call show_in_data_explorer again, to sort it: the result is kept in q and sorted there, so the query doesn't run again. Drilling, going back and paging read the kept result too. Sorting, drilling, going back and paging don't change the data in q; a new query runs in that process as run_q does, so it can change its data and files.

Changes apply in this order: query, back, drill, plot, plot_drill, sort, page. Returns the tab's id, how long the update took, the drill path, the sort, the row count, the page, the columns and the plot's settings, not the values or the image.`;

const RUN_Q_DESCRIPTION = `Run q code on a kdb+ or q process the user has allowed and connected in VS Code, and return the result as console text, or the q error.

The code runs in that process, so it can change its data and files.
Output longer than the user's limit is cut short. Call list_connections first to find the process names.

To drill into a heatmap cell, band or range of values the Data Explorer shows, call update_data_explorer with plot_drill rather than selecting its rows here: this runs the query again, and the tab doesn't show what it finds.`;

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
      // The q it runs can reach other hosts (hopen, .Q.hg, system), so the
      // world it touches is not closed
      annotations: { openWorldHint: true },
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
        plot: z
          .enum(PLOT_TYPE_NAMES)
          .optional()
          .describe(
            'How to show the result: "table" (the default), or a plot when the user asks for a plot or visualization: "heatmap" for how rows spread over two numeric or temporal columns',
          ),
        settings: PLOT_SETTINGS_SCHEMA.optional().describe(
          "The plot's settings: anything left out keeps its default (the first two numeric or temporal columns, linear, 50 bins)",
        ),
      },
      // It runs q as run_q does
      annotations: { openWorldHint: true },
    },
    async ({ connection, code, plot, settings }) =>
      showInDataExplorer(connection, code, workspaceLabel, plot, settings),
  );

  server.registerTool(
    "get_plot_image",
    {
      description: GET_PLOT_IMAGE_DESCRIPTION,
      inputSchema: {
        id: z.string().optional().describe(TAB_ID_DESCRIPTION),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => plotImage(id),
  );

  server.registerTool(
    "get_data_explorer_state",
    {
      description: GET_DATA_EXPLORER_STATE_DESCRIPTION,
      inputSchema: {
        id: z.string().optional().describe(TAB_ID_DESCRIPTION),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => dataExplorerState(id),
  );

  server.registerTool(
    "update_data_explorer",
    {
      description: UPDATE_DATA_EXPLORER_DESCRIPTION,
      inputSchema: {
        id: z.string().optional().describe(TAB_ID_DESCRIPTION),
        query: z
          .string()
          .optional()
          .describe(
            "New q to run in the tab, on its connection, in place of its query. The other fields then apply to its result.",
          ),
        back: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Levels to go back up the drill path, before any drill"),
        drill: z
          .object({
            row: z
              .number()
              .int()
              .min(0)
              .describe(
                "The row's position in the value shown, as the # column shows it",
              ),
            column: z.string().describe("The column's name"),
          })
          .optional()
          .describe(
            "Drills into a cell of a column of nested values (nested: true in the columns), adding a step to the drill path, as clicking a nested value does",
          ),
        sort: z
          .object({
            column: z
              .string()
              .describe(
                "The column's name, as show_in_data_explorer or get_data_explorer_state lists it",
              ),
            direction: z
              .enum(["ascending", "descending", "none"])
              .describe("The order to sort in, or none to take the sort off"),
          })
          .optional()
          .describe("Sorts the value shown by one column, replacing any sort"),
        page: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "The page to show, from 0; the first page after any other change",
          ),
        plot: PLOT_SETTINGS_SCHEMA.extend({
          type: z
            .enum(PLOT_TYPE_NAMES)
            .optional()
            .describe(
              "Shows the value as a table or a plot, a step on the drill path that going back takes off",
            ),
        })
          .optional()
          .describe(
            "The plot type, and the settings of the plot type then shown: anything left out stays as it is. The plot is drawn again with them.",
          ),
        plot_drill: z
          .object({
            x: DRILL_RANGE.optional().describe(
              "Across: {from, to} for a range of the column's values (both included; q text for a temporal), one bin from 0 at the left, or [first, last] for a run of bins. Leave it out for all of x, as for a band of y values",
            ),
            y: DRILL_RANGE.optional().describe(
              "Up: {from, to} for a range of the column's values (both included; q text for a temporal), one bin from 0 at the bottom, or [first, last] for a run of bins. Leave it out for all of y, as for a band of x values",
            ),
          })
          .optional()
          .describe(
            "Drills into the rows the plot draws at x, y, as it's drawn before this call: a heatmap's cell (x and y), as clicking it does, a band of cells (only x or only y, as for 'the $70 band' of a y column), or a block (runs of bins). A bounds step on the drill path keeps the rows in it, and the plot is drawn again over them. Use it rather than run_q or a query filtered to the same values",
          ),
      },
      annotations: { readOnlyHint: false, idempotentHint: false },
    },
    // zod has checked it; without strictNullChecks (as tests compile) zod
    // types a [first, last] run as a tuple that may be short
    async (request) => updateDataExplorer(request as UpdateRequest),
  );
}
