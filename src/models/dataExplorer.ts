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
  /** Whether a plot can bin the column: numbers and temporals */
  binnable?: boolean;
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

/** The plot types drawn as an image, each with its own settings */
export type DrawnType = "heatmap";

/** How the tab shows the value at the end of its path */
export type PlotType = "table" | DrawnType;

export const PLOT_TYPES: { type: PlotType; label: string }[] = [
  { type: "table", label: "Table" },
  { type: "heatmap", label: "Heatmap" },
];

export function isDrawnType(type: unknown): type is DrawnType {
  return type !== "table" && isPlotType(type);
}

/** A plot type's name as the tab shows it, such as Heatmap */
export function plotLabel(type: PlotType): string {
  return PLOT_TYPES.find((plot) => plot.type === type)?.label ?? type;
}

export function isPlotType(type: unknown): type is PlotType {
  return PLOT_TYPES.some((plot) => plot.type === type);
}

/**
 * Keeps the rows whose `column` lies within minimum and maximum, both
 * included: q text in the column's type, or numbers
 */
export interface Bound {
  column: string;
  minimum: string | number;
  maximum: string | number;
}

/**
 * One step from the query's result to what the tab shows: a drill into a
 * cell, a change of plot type, or bounds, as a drill into a plot's cell or bin
 * gives
 */
export type PathStep = DrillStep | { plotType: PlotType } | { bounds: Bound[] };

function isBound(bound: unknown): bound is Bound {
  const { column, minimum, maximum } = (bound ?? {}) as Partial<Bound>;
  const value = (v: unknown) =>
    typeof v === "string" || (typeof v === "number" && Number.isFinite(v));
  return typeof column === "string" && value(minimum) && value(maximum);
}

export function isPathStep(step: unknown): step is PathStep {
  if (isDrillStep(step)) return true;
  if (typeof step !== "object" || step === null) return false;
  const value = step as Record<string, unknown>;
  if ("plotType" in value) return isPlotType(value.plotType);
  return (
    Array.isArray(value.bounds) &&
    value.bounds.length > 0 &&
    value.bounds.every(isBound)
  );
}

export function isPath(path: unknown): path is PathStep[] {
  return Array.isArray(path) && path.every(isPathStep);
}

/** The plot type the path leaves the tab showing: its last change, or table */
export function plotTypeOf(path: PathStep[]): PlotType {
  for (let at = path.length - 1; at >= 0; at--) {
    const step = path[at];
    if ("plotType" in step) return step.plotType;
  }
  return "table";
}

export type AxisScale = "linear" | "log";

/** How a plot bins one axis: `width`, when set, in place of `bins` */
export interface BinAxis {
  column?: string;
  scale: AxisScale;
  bins: number;
  /** A number, or q text in the column's units, such as 0D00:05 */
  width?: string;
}

export interface HeatmapSettings {
  x: BinAxis;
  y: BinAxis;
  /** How counts map to colour */
  gradient: AxisScale;
}

/** Each drawn plot type's settings */
export interface PlotSettingsByType {
  heatmap: HeatmapSettings;
}

/** One drawn plot type's settings */
export type DrawnSettings = PlotSettingsByType[DrawnType];

/** The settings a query's plots have, by type, once each has some */
export type PlotSettings = Partial<PlotSettingsByType>;

export const DEFAULT_BINS = 50;

/** One binned axis of a plot: each bin's lowest and highest value */
export interface AxisBins {
  column: string;
  scale: AxisScale;
  low: (string | number)[];
  high: (string | number)[];
}

/**
 * Bins along one axis of a plot to drill into: one bin, or the first and last
 * of a run of them, both included, numbered from 0
 */
export type BinRange = number | [number, number];

/** What a drill takes on one axis of a plot: bins, or a range of its values */
export type DrillRange =
  BinRange | { from: string | number; to: string | number };

/** A binned heatmap: counts[y][x], with how many rows it was made from */
export interface HeatmapGrid {
  type: "heatmap";
  x: AxisBins;
  y: AxisBins;
  counts: number[][];
  rows: number;
  skipped: number;
}

/** What a plot was drawn from, as q made it (.kxda.plotted) */
export type PlotData = HeatmapGrid;

export type PlotResult =
  | { kind: "idle" }
  | { kind: "running" }
  | {
      kind: "image";
      /** A PNG, as a data URL */
      image: string;
      data: PlotData;
      /** What it was drawn with, which the form may since have changed */
      settings: DrawnSettings;
      /** Where its axes are, to map a point on it to a bin or cell */
      layout: PlotLayout;
    }
  | { kind: "error"; message: string };

export interface ExplorerPlot {
  settings: PlotSettings;
  result: PlotResult;
}

/** The space the webview has for a plot, in CSS pixels */
export interface PlotSize {
  width: number;
  height: number;
  /** Device pixels per CSS pixel, so the image is drawn sharp */
  scale: number;
}

/**
 * Where a plot's axes sit in its image, as fractions of its width and height
 * from the bottom left, and the image's size in CSS pixels. The Python that
 * draws it says where it put them, and the webview maps a point on the image
 * to a bin or cell with them.
 */
export interface PlotLayout {
  left: number;
  bottom: number;
  width: number;
  height: number;
  /** The Y axis's limits as drawn, for a plot whose Y is a count */
  yLimits?: [number, number];
  cssWidth: number;
  cssHeight: number;
  scale: number;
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
  /**
   * The steps from the query's result to what is shown: drills into cells,
   * plot types and the bounds of plot drills
   */
  path: PathStep[];
  result: ExplorerResult;
  ran?: ExplorerRun;
  /** Each plot type's settings, and what was last drawn */
  plot?: ExplorerPlot;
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
  | { command: "drill"; path: PathStep[] }
  /** Show the value as another plot type, a step on the path */
  | { command: "plotType"; plotType: PlotType }
  /** A plot's form changed, without drawing it */
  | { command: "plotSettings"; plotType: DrawnType; settings: unknown }
  /** Draw a plot with these settings */
  | { command: "plot"; plotType: DrawnType; settings: unknown }
  /** Drill into the plot's rows at x, y: a heatmap's cell at bin x, y from the bottom left */
  | { command: "plotDrill"; x: number; y?: number }
  /** The space there is for a plot, for the next one drawn */
  | { command: "plotSize"; size: PlotSize }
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
