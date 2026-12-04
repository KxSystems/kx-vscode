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

import { Position, Range, TextEditor, Uri, window } from "vscode";

import { contextAbove } from "./serverCommand";
import { getServerForUri, resolveRunTarget } from "./workspaceCommand";
import { InsightsConnection } from "../classes/insightsConnection";
import { ext } from "../extensionVariables";
import {
  ColumnAttribute,
  DrillStep,
  isDrillPath,
  isDrillStep,
  ExplorerColumn,
  ExplorerColumnContext,
  ExplorerLanguage,
  ExplorerResult,
  ExplorerState,
  ExplorerTable,
  SortDirection,
} from "../models/dataExplorer";
import { isErrorResult } from "../models/queryResult";
import { DataExplorerPanel } from "../panels/dataExplorer";
import { ConnectionManagementService } from "../services/connectionManagerService";
import { isTextResult } from "../services/notebookController";
import { splitColumnHeader } from "../utils/columnHeader";
import { MessageKind, notify } from "../utils/notifications";
import {
  formatScratchpadError,
  needsScratchpad,
  normalizeQuery,
  resultToBase64,
  sanitizeQuery,
} from "../utils/queryUtils";
import { convertToGrid } from "../utils/resultsRenderer";

const logger = "dataExplorerCommand";

/**
 * Shows the active q editor's selection, or the line the cursor is on when
 * nothing is selected, in the Data Explorer: put in its query bar and run on
 * the editor's connection, with the result in the table. A blank line shows
 * the empty table. Python is for a later phase: its key and palette entry are
 * q only, and a Python editor is turned away here too.
 */
export async function openDataExplorer(editor = window.activeTextEditor) {
  if (!editor) {
    return;
  }

  const language = languageOf(editor);
  if (language !== "q") {
    notify("The Data Explorer supports q files for now.", MessageKind.INFO, {
      logger,
    });
    return;
  }

  const selection = editor.selection;
  const query = selection.isEmpty
    ? editor.document.lineAt(selection.active.line).text
    : editor.document.getText(selection);
  const origin: ExplorerOrigin = {
    uri: editor.document.uri,
    language,
    context: contextAbove(
      editor.document.getText(
        new Range(new Position(0, 0), new Position(selection.start.line, 0)),
      ),
    ),
  };
  await runFromOrigin(origin, query);
}

/**
 * The editor a tab was opened from, for a tab with no connection (opened from
 * a blank line, or on a file with no kdb connection): its query bar's q runs
 * on this editor's connection, the one Ctrl+Alt+D uses.
 */
interface ExplorerOrigin {
  uri: Uri;
  language: ExplorerLanguage;
  /** The namespace (`\d`) at the line the tab was opened from */
  context: string;
}

// Runs `query` on the origin editor's connection; a blank query shows the
// empty table, and an editor with no kdb connection says so.
async function runFromOrigin(origin: ExplorerOrigin, query: string) {
  const showHere = (result: ExplorerResult) =>
    DataExplorerPanel.show(
      ext.context.extensionUri,
      { query, language: origin.language, path: [], result },
      { run: (next) => void runFromOrigin(origin, next) },
    );

  if (!query.trim()) {
    showHere({ kind: "empty" });
    return;
  }

  const target = await resolveRunTarget(origin.uri);
  if (!target) {
    // The file's connection is not connected, or no longer exists
    const server = getServerForUri(origin.uri);
    showHere({
      kind: "error",
      message: `${server ? `Connection ${server}` : "This file's connection"} is not connected. Connect to it, or choose another for this file with KX: Choose Connection.`,
    });
    return;
  }
  if (target.kind === "repl") {
    showHere({
      kind: "error",
      message:
        "The Data Explorer runs queries on a kdb connection, not the REPL. Connect to one, or choose one for this file with KX: Choose Connection.",
    });
    return;
  }

  await showInExplorer(
    {
      query,
      language: origin.language,
      connLabel: target.conn.connLabel,
      context: origin.context,
    },
    [],
  );
}

/** A query the Data Explorer shows, and where it runs */
interface ExplorerSource {
  query: string;
  language: ExplorerLanguage;
  connLabel: string;
  /** The namespace (`\d`) the query runs in */
  context: string;
  /**
   * Runs q for this source, the query or a drill into it, and returns the
   * structured result from a kdb connection. Set for a query an agent opened,
   * so every run goes through the MCP server's checks; otherwise the query
   * runs on the editor's connection.
   */
  run?: (code: string) => Promise<unknown>;
}

/**
 * Shows an agent's q in the Data Explorer, as Ctrl+Alt+D shows an editor's,
 * running it, and every later drill into it, with `run`. Resolves with what
 * the tab then shows, or undefined when another query replaced it in the tab
 * before it finished.
 */
export function showAgentQuery(
  connLabel: string,
  query: string,
  run: (code: string) => Promise<unknown>,
): Promise<ExplorerResult | undefined> {
  return showInExplorer(
    { query, language: "q", connLabel, context: ".", run },
    [],
  );
}

// Runs the source's query, drilled down `path`, and shows the result, which
// it resolves with; undefined when a newer query took the tab before the
// result came. A blank query shows the empty table. The tab drills further, or back up, by calling
// this again with a new path, and runs its query bar's q with runFromBar.
async function showInExplorer(
  source: ExplorerSource,
  path: DrillStep[],
): Promise<ExplorerResult | undefined> {
  const blank = !source.query.trim();
  const state: ExplorerState = {
    query: source.query,
    language: source.language,
    connLabel: source.connLabel,
    path,
    result: blank ? { kind: "empty" } : { kind: "running" },
  };
  const setResult = DataExplorerPanel.show(ext.context.extensionUri, state, {
    drill: (next) => void showInExplorer(source, next),
    run: (query) => void runFromBar(source, query),
  });
  if (blank) return state.result;
  const result = await runInExplorer(source, path);
  return setResult(result) ? result : undefined;
}

/**
 * Runs the query bar's q in place of `source`'s: on the tab's connection, as
 * the user, through the normal connection lookup, even in a tab an agent
 * opened. A sort of the shown table by one of its columns sorts it where it
 * is, without running anything.
 */
async function runFromBar(source: ExplorerSource, query: string) {
  // The tab as it is now, its result in: the bar runs only on the tab it is in
  const shown = DataExplorerPanel.snapshot()?.state;
  const sort = shown && sortOfShown(shown, query);
  if (shown && sort) {
    await DataExplorerPanel.sort(sort.field, sort.direction, shown);
    return;
  }
  await showInExplorer(
    {
      query,
      language: source.language,
      connLabel: source.connLabel,
      context: source.context,
    },
    [],
  );
}

// `col xasc <q>` or `col xdesc <q>`, with the column a q name
const SORT_SHORTCUT = /^\s*`([A-Za-z][\w]*)\s+(xasc|xdesc)\s+([\s\S]*)$/;

/**
 * The sort `query` asks for when it is `` `col xasc <shown query> `` or
 * `` `col xdesc <shown query> `` and the explorer can show that itself: the
 * shown query's own table (not a drill into it), with every row held, and
 * `col` one of its columns that q gave a sort order for. Undefined for
 * anything else, which runs in q.
 * The bar keeps the q as typed, which run in full would show the same.
 *
 * TODO(caching): with the result cache, results cut at TABULAR_LIMIT and
 * sorts on several columns could be sorted in q from the cached result.
 */
export function sortOfShown(
  shown: ExplorerState,
  query: string,
): { field: string; direction: SortDirection } | undefined {
  if (shown.language !== "q" || shown.path.length) return undefined;
  if (shown.result.kind !== "table") return undefined;
  const table = shown.result.table;
  if (table.truncated) return undefined;
  if (!isQTable(table)) return undefined;

  const match = SORT_SHORTCUT.exec(query);
  if (!match) return undefined;
  const [, name, verb, rest] = match;
  const sorted = statementOf(rest);
  // A query of several statements would be sorted only in its first, so it
  // runs in q; so does anything with a `;` the comparison cannot see past.
  if (!sorted || sorted !== statementOf(shown.query) || sorted.includes(";")) {
    return undefined;
  }
  const column = table.columns.find(
    (c) => c.field === name && !isRowNumberColumn(c),
  );
  // Only in the order q sorted it in: a column q could not sort runs in q,
  // which shows its error
  if (!column?.order) return undefined;
  return {
    field: column.field,
    direction: verb === "xasc" ? "ascending" : "descending",
  };
}

// A query as q is sent it, for comparing two: comments stripped, on one
// line, without a trailing `;`. Undefined for a query of several lines, or
// one too long to send.
function statementOf(query: string) {
  try {
    const line = sanitizeQuery(normalizeQuery(query).trim()).trim();
    return /[\r\n]/.test(line) ? undefined : line;
  } catch {
    return undefined;
  }
}

// q holds a dictionary or a list in `key` and `values` columns, which xasc
// and xdesc do not sort; any other result shown as a table is a q table.
function isQTable(table: ExplorerTable) {
  const fields = table.columns
    .filter((column) => !isRowNumberColumn(column))
    .map((column) => column.field)
    .join(" ");
  return fields !== "values" && fields !== "key values";
}

// The explorer's `#` column, the row numbers the Results view heads `Index`
function isRowNumberColumn(column: ExplorerColumn) {
  return column.name === "#";
}

async function runInExplorer(
  source: ExplorerSource,
  path: DrillStep[],
): Promise<ExplorerResult> {
  const connMngService = new ConnectionManagementService();
  const conn = source.run
    ? undefined
    : connMngService.retrieveConnectedConnection(source.connLabel);
  if (!source.run && !conn) {
    return {
      kind: "error",
      message: `Connection ${source.connLabel} is not connected.`,
    };
  }

  try {
    const code = path.length ? drillCode(source.query, path) : source.query;
    if (code === undefined) {
      return {
        kind: "error",
        message:
          "Drilling into a query of more than one line is not supported yet: select a single-line expression.",
      };
    }
    if (source.run) {
      // An agent's: kdb connections only, through MCP's own checks
      return toExplorerResult(await source.run(code), false, "0", false);
    }
    const isInsights = conn instanceof InsightsConnection;
    const isPython = source.language === "python";
    const run = connMngService.executeQuery(
      code,
      source.connLabel,
      source.context,
      false,
      isPython,
    );
    const results = isInsights
      ? await needsScratchpad(source.connLabel, run)
      : await run;
    return toExplorerResult(
      results,
      isInsights,
      conn instanceof InsightsConnection ? (conn.insightsVersion ?? "0") : "0",
      isPython,
    );
  } catch (error) {
    notify(
      `Running the Data Explorer query on ${source.connLabel} failed.`,
      MessageKind.DEBUG,
      { logger, params: error },
    );
    return {
      kind: "error",
      message: error instanceof Error ? error.message : `${error}`,
    };
  }
}

// Takes one cell of a result: a table's (keyed or not) by row and column, a
// dictionary's key or value by row, or a list's item.
const DRILL_STEP =
  "{[d;i;c]$[.Q.qt d;(0!d)[i;c];99h=type d;$[c~`key;key[d] i;value[d] i];d i]}";

/**
 * The q that evaluates `query` and drills down `path` into its result, or
 * undefined when the query does not fit on one line. The query is evaluated
 * again each time, with `value`, so a query of several statements still
 * gives its last value.
 *
 * TODO(caching): look the query's result up in the result cache instead of
 * evaluating it again, so a drill neither repeats the query's side effects
 * nor reads a result that changed since it was shown; that also lifts the
 * one-line limit.
 */
export function drillCode(
  query: string,
  path: DrillStep[],
): string | undefined {
  // The path comes from the webview and from a command's argument: a row is
  // written into the q as it is, so it must be a row number, nothing else.
  if (!isDrillPath(path)) {
    throw new Error("Not a cell to drill into.");
  }
  const line = sanitizeQuery(normalizeQuery(query).trim());
  if (/[\r\n]/.test(line)) {
    return undefined;
  }
  return path.reduce(
    (code, step) =>
      `${DRILL_STEP}[${code};${step.row};\`$${qString(step.field)}]`,
    `value ${qString(line)}`,
  );
}

// A q string literal holding `text`
function qString(text: string) {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Context menu: drills into the right-clicked cell's nested value. */
export function drillIntoExplorerCell(context?: ExplorerColumnContext) {
  const step = { row: context?.row, field: context?.field };
  if (context?.drillable && isDrillStep(step)) {
    DataExplorerPanel.drillInto(step);
  }
}

/** Context menu: widens or narrows the right-clicked column to its data. */
export function fitExplorerColumn(context?: ExplorerColumnContext) {
  if (context?.field !== undefined) {
    DataExplorerPanel.send({ command: "fitColumns", field: context.field });
  }
}

/** Context menu: fits every column of the table to its data. */
export function fitAllExplorerColumns() {
  DataExplorerPanel.send({ command: "fitColumns" });
}

/** Context menu: puts every column back to its default width. */
export function resetExplorerColumnWidths() {
  DataExplorerPanel.send({ command: "resetColumnWidths" });
}

function languageOf(editor: TextEditor): ExplorerLanguage {
  return editor.document.languageId === "python" ? "python" : "q";
}

/**
 * Turns a structured query result, as the connection returns it, into what the
 * Data Explorer shows.
 */
export function toExplorerResult(
  results: any,
  isInsights: boolean,
  connVersion: string,
  isPython: boolean,
): ExplorerResult {
  if (isInsights && results?.error) {
    return { kind: "error", message: formatScratchpadError(results) };
  }
  if (isErrorResult(results)) {
    return { kind: "error", message: results };
  }
  if (results === undefined || results === null || results === "") {
    return { kind: "empty" };
  }
  if (typeof results === "string" || typeof results === "number") {
    return { kind: "text", text: `${results}` };
  }
  if (resultToBase64(results)) {
    return {
      kind: "error",
      message: "This result is an image. The Data Explorer shows tables.",
    };
  }

  // The same columns the KDB Results view shows, its Index column first.
  const grid = convertToGrid(results, isInsights, connVersion, isPython, false);
  const defs: any[] = grid.columnDefs ?? [];
  if (defs.length === 0) {
    return { kind: "empty" };
  }

  const columns = defs.map(toColumn);
  const rowData: any[] = grid.rowData ?? [];
  addColumnDetails(columns, results, rowData.length);
  const rows = rowData.map((row: any) => {
    const values: Record<string, string> = {};
    for (const column of columns) {
      const value = row[column.field];
      values[column.field] =
        value === undefined || value === null ? "" : `${value}`;
    }
    return values;
  });

  // A string is one value, but q counts its characters
  const total =
    typeof results.count === "number" && !isTextResult(results)
      ? Math.max(results.count, rows.length)
      : rows.length;
  const warnings: string[] = Array.isArray(results.warnings)
    ? results.warnings.map((warning: unknown) => `${warning}`)
    : [];
  // formatQ.q and evaluatePy.q count the rows after the cut, so the warning
  // they add is the only sign of it
  const truncated =
    total > rows.length ||
    warnings.some((warning) => /truncated to TABULAR_LIMIT/i.test(warning));

  return {
    kind: "table",
    table: { columns, rows, total, warnings, truncated },
  };
}

// The row numbers convertToGrid puts first, headed `Index` in the Results
// view and `#` in the explorer
function isRowNumbers(def: any) {
  return def.field === "index" && def.pinned === "left";
}

// Each structured column carries the order its values sort in, kept only when
// it orders every row once (a truncated result or a column q could not sort
// does not), and the attribute it has.
function addColumnDetails(
  columns: ExplorerColumn[],
  results: any,
  rowCount: number,
) {
  const source = results?.columns;
  const structured: any[] = Array.isArray(source)
    ? source
    : source
      ? [source]
      : [];
  const byName = new Map<string, any>(
    structured.map((column) => [`${column?.name}`, column]),
  );
  for (const column of columns) {
    const details = byName.get(column.field);
    if (!details) continue;
    if (isPermutation(details.order, rowCount)) {
      column.order = details.order;
    }
    // The header shows the attribute as the KDB Results view does, in
    // brackets after the type, e.g. `longs (s)`; agents get it by name.
    const attribute = ATTRIBUTES[`${details.attributes}`];
    if (attribute) column.attribute = attribute;
  }
}

const ATTRIBUTES: Record<string, ColumnAttribute | undefined> = {
  s: "sorted",
  u: "unique",
  p: "partitioned",
  g: "grouped",
};

function isPermutation(order: unknown, length: number): order is number[] {
  if (!Array.isArray(order) || order.length !== length) return false;
  const seen = new Uint8Array(length);
  for (const index of order) {
    if (!Number.isInteger(index) || index < 0 || index >= length) return false;
    if (seen[index]) return false;
    seen[index] = 1;
  }
  return true;
}

function toColumn(def: any): ExplorerColumn {
  const header = isRowNumbers(def) ? "#" : `${def.headerName ?? def.field}`;
  const { name, type } = splitColumnHeader(header);
  return {
    field: `${def.field}`,
    name,
    type,
    isKey: !!def.isKey,
    numeric: def.cellDataType === "number",
    drillable: type?.startsWith("general") ?? false,
  };
}
