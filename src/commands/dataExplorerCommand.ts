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

import { Position, Range, TextEditor, window } from "vscode";

import { contextAbove } from "./serverCommand";
import { resolveRunTarget } from "./workspaceCommand";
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

  if (!query.trim()) {
    DataExplorerPanel.show(ext.context.extensionUri, {
      query: "",
      language,
      path: [],
      result: { kind: "empty" },
    });
    return;
  }

  const target = await resolveRunTarget(editor.document.uri);

  if (!target || target.kind === "repl") {
    DataExplorerPanel.show(ext.context.extensionUri, {
      query,
      language,
      path: [],
      result: {
        kind: "error",
        message:
          "The Data Explorer runs queries on a kdb connection, not the REPL. Connect to one, or choose one for this file with KX: Choose Connection.",
      },
    });
    return;
  }

  const source: ExplorerSource = {
    query,
    language,
    connLabel: target.conn.connLabel,
    context: contextAbove(
      editor.document.getText(
        new Range(new Position(0, 0), new Position(selection.start.line, 0)),
      ),
    ),
  };
  await showInExplorer(source, []);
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
 * the tab then shows.
 */
export function showAgentQuery(
  connLabel: string,
  query: string,
  run: (code: string) => Promise<unknown>,
): Promise<ExplorerResult> {
  return showInExplorer(
    { query, language: "q", connLabel, context: ".", run },
    [],
  );
}

// Runs the source's query, drilled down `path`, and shows the result. The tab
// drills further, or back up, by calling this again with a new path.
async function showInExplorer(
  source: ExplorerSource,
  path: DrillStep[],
): Promise<ExplorerResult> {
  const setResult = DataExplorerPanel.show(
    ext.context.extensionUri,
    {
      query: source.query,
      language: source.language,
      connLabel: source.connLabel,
      path,
      result: { kind: "running" },
    },
    (next) => showInExplorer(source, next),
  );
  const result = await runInExplorer(source, path);
  setResult(result);
  return result;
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
 * evaluating it again; that also lifts the one-line limit.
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

  return { kind: "table", table: { columns, rows, total, warnings } };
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
    // The header names the attribute in brackets after the type; the
    // explorer shows the type alone and names the attribute in words.
    const attribute = ATTRIBUTES[`${details.attributes}`];
    if (attribute) {
      column.attribute = attribute;
      if (details.type) column.type = `${details.type}`;
    }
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
