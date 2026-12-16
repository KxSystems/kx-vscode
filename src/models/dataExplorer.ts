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

/**
 * A column of a Data Explorer table. `field` keys the column's value in each
 * row; `name` and `type` are what the header shows.
 */
export interface ExplorerColumn {
  field: string;
  name: string;
  type?: string;
  /** The q attribute the column carries, by name */
  attribute?: ColumnAttribute;
  isKey: boolean;
  numeric: boolean;
  /**
   * The rows in ascending order of this column, as q (`iasc`) or Python
   * (`argsort`) sorted them. Absent when the result did not give one for every
   * row; the webview then compares the formatted values itself.
   */
  order?: number[];
  /**
   * Whether the column's cells may hold nested values to drill into: q types
   * a column of lists, dictionaries or tables `general`.
   */
  drillable: boolean;
}

/**
 * One step down from a result into a nested value: the row, by its position
 * in the result, and the column of the cell drilled into.
 */
export interface DrillStep {
  row: number;
  field: string;
}

/**
 * Whether `step` is a drill step: a row number and a column. A step reaches
 * the extension from the webview and from a command's argument, and its row
 * is written into q as it is, so nothing else may pass.
 */
export function isDrillStep(step: unknown): step is DrillStep {
  const { row, field } = (step ?? {}) as Partial<DrillStep>;
  return (
    typeof row === "number" &&
    Number.isSafeInteger(row) &&
    row >= 0 &&
    typeof field === "string"
  );
}

/** Whether `path` is a list of drill steps */
export function isDrillPath(path: unknown): path is DrillStep[] {
  return Array.isArray(path) && path.every(isDrillStep);
}

/**
 * The result a Data Explorer shows. Rows hold the values as q formats them,
 * keyed by column field, in the order q returned them: sorting, selection and
 * drilldown work on this shape in the webview.
 */
export interface ExplorerTable {
  columns: ExplorerColumn[];
  rows: Record<string, string>[];
  /**
   * The result's row count as q reports it. q counts the rows after cutting
   * them down to TABULAR_LIMIT, so this can equal `rows.length` for a cut
   * result: `truncated` says whether it was cut.
   */
  total: number;
  /**
   * Whether the result was cut: by q down to TABULAR_LIMIT, or by the row
   * count the extension asked Insights for
   */
  truncated: boolean;
  /** Why the result was cut, when a warning doesn't already say so */
  truncatedBy?: string;
  /** What q said about the result, such as that it was truncated */
  warnings: string[];
  /**
   * Set when the result is kept on q (kxda) and `rows` are one page of it,
   * which the tab asks the extension for.
   */
  page?: ExplorerPage;
}

/**
 * The rows in one page of a result kept on q: the host reads pages of this
 * size and the webview counts its pages by it
 */
export const EXPLORER_PAGE_SIZE = 250;

/** Which page of a result kept on q a table holds */
export interface ExplorerPage {
  /** The position of the page's first row among the rows shown */
  offset: number;
  /** How many rows there are to page through */
  count: number;
  /**
   * Each row's position in the object shown (the result, or the value drilled
   * into), for the `#` column and drills
   */
  rowIds: number[];
  /** The sort q applied to the rows, if any */
  sort?: { field: string; direction: SortDirection };
}

export type ColumnAttribute = "sorted" | "unique" | "partitioned" | "grouped";

export type ExplorerLanguage = "q" | "python";

export type ExplorerResult =
  | { kind: "empty" }
  | { kind: "running" }
  | { kind: "table"; table: ExplorerTable }
  | { kind: "text"; text: string }
  | { kind: "error"; message: string }
  /** The result kept on q is gone; the tab offers to run the query again */
  | { kind: "expired"; message: string };

/**
 * When the query behind what a tab shows ran, for its status line. It stays
 * while the user pages, sorts and drills, which read the kept result.
 */
export interface ExplorerRun {
  /** How long the query took on q, in ms */
  ms: number;
  /** When it finished, in ms since the epoch */
  at: number;
  /** Whether its result is kept on q (kxda), or each step runs it again */
  cached: boolean;
  /** What the status line says of a result that isn't kept, in place of "not cached" */
  note?: string;
}

export interface ExplorerState {
  query: string;
  language: ExplorerLanguage;
  connLabel?: string;
  /** The cells drilled through from the query's result to what is shown */
  path: DrillStep[];
  result: ExplorerResult;
  ran?: ExplorerRun;
}

export type SortDirection = "ascending" | "descending";

/**
 * What the table shows of its result, which only the webview knows: the
 * webview reports it whenever it changes.
 */
export interface ExplorerViewState {
  sort?: { field: string; direction: SortDirection };
  /** From 0 */
  page: number;
  pages: number;
  /** How many cells are selected; `selected` lists at most the first 100 */
  selectedCount: number;
  selected: DrillStep[];
  /** The columns fitted to their data, by field, or every column */
  fitted: string[] | "all";
}

/** Host → webview */
export type ExplorerHostMessage =
  | { command: "state"; state: ExplorerState }
  /** Sort by a column, or take the sort off when `direction` is absent */
  | { command: "sort"; field: string; direction?: SortDirection }
  /** Fit one column, or every column when `field` is absent, to its data */
  | { command: "fitColumns"; field?: string }
  | { command: "resetColumnWidths" }
  /** Copy what the table has selected, answered by a `copy` message back */
  | { command: "copy" };

/**
 * What a right-click on a table column hands the Data Explorer's context-menu
 * commands, through the cell's `data-vscode-context`.
 */
export interface ExplorerColumnContext {
  webviewSection: "explorerColumn";
  /**
   * Hides VS Code's own Cut, Copy and Paste, all or none: Cut and Paste do
   * nothing on the table, so the menu has the extension's Copy in their place
   */
  preventDefaultContextMenuItems: true;
  field: string;
  /** The cell's row, by position in the result; absent on a header */
  row?: number;
  /** Whether the cell is one to drill into, for the menu's when clause */
  drillable: boolean;
}

/** Webview → host */
export type ExplorerViewMessage =
  | { command: "ready" }
  /** Show the value at the end of `path`, a step down or back up */
  | { command: "drill"; path: DrillStep[] }
  /** Run the query bar's text, as the user, in place of what is shown */
  | { command: "run"; query: string }
  /** Show another page of a result kept on q, from 0 */
  | { command: "page"; page: number }
  /** Run the query again, its result having gone from q */
  | { command: "rerun" }
  /**
   * Sort a result kept on q by a column, or take the sort off when
   * `direction` is absent
   */
  | { command: "sort"; field: string; direction?: SortDirection }
  | { command: "view"; view: ExplorerViewState }
  /** The selection's text, for the clipboard, after a `copy` asked for it */
  | { command: "copy"; text: string };
