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

/* c8 ignore start */

import { LitElement, css, html, nothing } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { ifDefined } from "lit/directives/if-defined.js";
import { live } from "lit/directives/live.js";

import { baseStyles } from "./baseStyles";
import {
  AxisScale,
  DrillStep,
  EXPLORER_PAGE_SIZE as PAGE_SIZE,
  ExplorerColumn,
  ExplorerColumnContext,
  ExplorerHostMessage,
  ExplorerState,
  ExplorerTable,
  ExplorerViewMessage,
  ExplorerViewState,
  AxisBins,
  BinAxis,
  DrawnSettings,
  DrawnType,
  HeatmapSettings,
  isDrawnType,
  PathStep,
  PlotData,
  plotLabel,
  PlotLayout,
  PlotSettings,
  PlotSettingsByType,
  PLOT_TYPES,
  PlotType,
  plotTypeOf,
  SortDirection,
} from "../../models/dataExplorer";
import { heatmapDefaults } from "../../utils/heatmap";
import { binLabel, rangeLabel } from "../../utils/plots";
import { bind } from "../directives";

// What the pager hides, in turn, to fit a narrower window
const PAGER_HIDES = ["", "range", "range page", "range page labels"];
// The most selected cells the view reports to the extension by name
const REPORTED_CELLS = 100;
// A column is as wide as its header and its longest value, in characters,
// within these bounds; a column fitted to its data goes up to FITTED_CHARS.
const MIN_COLUMN_CHARS = 3;
const COLUMN_CHARS = 40;
const FITTED_CHARS = 1000;
// The sort arrow and the gap before it, beside a column's name
const HEADER_EXTRA_CHARS = 2;
// A column's horizontal padding, both sides, in em: as th and td set it
const COLUMN_PADDING_EM = 1.5;
// How many lines the query bar grows to before it scrolls
const QUERY_BAR_LINES = 3;

const styles = css`
  :host {
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }

  /* The row and column counts drop below the query when it would leave the
     box narrower than 20em. */
  .bar {
    display: flex;
    align-items: flex-start;
    flex-wrap: wrap;
    gap: 0.5em 0.75em;
    padding: 0.75em 1em;
    border-bottom: 1px solid var(--vscode-editorGroup-border);
  }

  .bar .language {
    flex: 0 0 auto;
    padding-top: 0.35em;
    font-weight: 600;
    white-space: nowrap;
  }

  .bar textarea {
    flex: 1 1 20em;
    min-width: 0;
    resize: none;
    font-family: var(--vscode-editor-font-family);
    font-size: var(--vscode-editor-font-size);
    line-height: 1.4;
    padding: 0.35em 0.6em;
    border-radius: 4px;
    /* Long lines wrap instead of scrolling sideways; the box grows with its
       text to QUERY_BAR_LINES lines, then scrolls up and down. */
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    overflow-x: hidden;
    overflow-y: auto;
  }

  /* The pager's buttons, and the plot form's Plot: rounded, edged with the
     theme's button border, the text and any icon centred on one line. */
  .pager button,
  .plot-form button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.4em;
    flex: 0 0 auto;
    height: 2em;
    padding: 0 0.8em;
    line-height: 1;
    white-space: nowrap;
    border: 1px solid
      var(--vscode-button-border, var(--vscode-contrastBorder, transparent));
    border-radius: 4px;
  }

  /* The icon is a block and the label a box of one line, so the flexbox
     centres the two on each other. */
  .pager button svg {
    display: block;
    flex: none;
    width: 0.85em;
    height: 0.85em;
  }

  .pager button .label {
    display: block;
    line-height: 1;
  }

  .pager button:disabled,
  .plot-form button:disabled {
    opacity: 0.4;
  }

  /* A disabled button keeps its colour under the mouse */
  .pager button:disabled:hover,
  .plot-form button:disabled:hover {
    background-color: var(
      --vscode-button-secondaryBackground,
      var(--vscode-button-background)
    );
  }

  /* The result's size, as plain text in the pager's row-range colour, so it
     reads as information rather than something to click */
  .counts {
    flex: 0 0 auto;
    padding-top: 0.4em;
    white-space: nowrap;
    color: var(--vscode-descriptionForeground);
  }

  /* The breadcrumb, and Plot Type at the right of the same row */
  .crumb-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.4em 1em;
    padding: 0.3em 1em;
    border-bottom: 1px solid var(--vscode-editorGroup-border);
  }

  .crumbs {
    flex: 1 1 auto;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.4em;
  }

  .crumbs .crumb {
    max-width: 32em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 0;
    border: none;
    font: inherit;
    color: var(--vscode-textLink-foreground);
    background: none;
    cursor: pointer;
  }

  .crumbs .crumb:hover {
    text-decoration: underline;
  }

  .crumbs .crumb.current {
    font-style: italic;
    color: inherit;
    cursor: default;
  }

  .crumbs .separator {
    color: var(--vscode-descriptionForeground);
  }

  /* The page buttons and the row range are each kept whole: the range drops
     to a line of its own when the two do not fit side by side; narrower
     still, fitPager hides the range, then the page box, then the buttons'
     words, as each is needed for the buttons to fit. */
  .pager {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.4em 1em;
    padding: 0.5em 1em;
    border-bottom: 1px solid var(--vscode-editorGroup-border);
  }

  .pager .nav,
  .pager .page {
    display: flex;
    align-items: center;
    flex: none;
    gap: 0.5em;
    white-space: nowrap;
  }

  .pager .page {
    margin: 0 0.25em;
  }

  .pager[data-hide~="range"] .range,
  .pager[data-hide~="page"] .page,
  .pager[data-hide~="labels"] button .label {
    display: none;
  }

  .pager input {
    flex: none;
    width: 4em;
    height: 2em;
    padding: 0 0.5em;
    border-color: var(
      --vscode-input-border,
      var(--vscode-editorGroup-border, transparent)
    );
    border-radius: 4px;
    appearance: textfield;
    -moz-appearance: textfield;
  }

  .pager input::-webkit-inner-spin-button,
  .pager input::-webkit-outer-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }

  .pager .range {
    flex: none;
    white-space: nowrap;
    color: var(--vscode-descriptionForeground);
  }

  /* The notice keeps its full height: the grid below it takes the shrinking.
     A scrolling pre.notice would otherwise shrink to almost nothing, since a
     scroll container's minimum height in a flex column is 0. */
  .notice {
    flex: none;
    margin: 0;
    padding: 0.5em 1em;
    white-space: pre-wrap;
    font-family: var(--vscode-editor-font-family);
    font-size: var(--vscode-editor-font-size);
  }

  /* A message of several lines, such as q's error with the code it failed in
     and a caret under the spot, keeps its lines as q wrote them: a wrapped
     line would move the caret. Long lines scroll instead. */
  pre.notice {
    white-space: pre;
    overflow: auto;
    max-height: 40vh;
  }

  .notice.error {
    color: var(--vscode-errorForeground);
  }

  .plot-type {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 0.4em;
    white-space: nowrap;
    color: var(--vscode-descriptionForeground);
  }

  select {
    color: var(--vscode-dropdown-foreground);
    background-color: var(--vscode-dropdown-background);
    border: 1px solid var(--vscode-dropdown-border, transparent);
    border-radius: 2px;
    font-family: inherit;
    font-size: inherit;
    padding: 0.2em 0.3em;
  }

  /* A plot: its settings above, the image below, filling the rest */
  .plot-pane {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: auto;
  }

  /* A plot's settings on one line, wrapping in a narrow tab: each
     group named once, its controls described by their tooltips */
  .plot-form {
    flex: none;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35em 1.25em;
    padding: 0.35em 1em;
    border-bottom: 1px solid var(--vscode-editorGroup-border);
  }

  .plot-form fieldset {
    display: flex;
    align-items: center;
    gap: 0.3em;
    margin: 0;
    padding: 0;
    border: none;
  }

  .plot-form .axis-name {
    font-weight: 600;
  }

  .plot-form input {
    width: 5.5em;
    padding: 0.15em 0.3em;
  }

  /* Its height is the space left, whatever the image's: the plot is
     drawn to fill it */
  .plot-view {
    flex: 1 1 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.4em;
    min-height: 0;
    overflow: auto;
    padding: 0.5em 1em;
  }

  /* Drawn at the size of the space it has, so not scaled; shrunk to fit,
     whole, if the tab has since got smaller (never enlarged past its drawn
     size, which would blur it). cellAt finds the picture inside the box. */
  .plot-view img {
    flex: 1 1 0;
    min-height: 0;
    width: 100%;
    object-fit: contain;
  }

  .plot-view img.drillable {
    cursor: pointer;
  }

  .plot-caption {
    flex: none;
    color: var(--vscode-descriptionForeground);
  }

  .notice.warning {
    color: var(--vscode-editorWarning-foreground);
  }

  /* A result gone from q: what happened, and a button to run it again */
  .expired {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.5em 0.75em;
  }

  /* The notice keeps its text's spaces and line breaks; its button doesn't,
     and is only as big as its label */
  .expired button {
    flex: none;
    white-space: nowrap;
    font: inherit;
    padding: 0.25em 0.75em;
    border: 1px solid
      var(--vscode-button-border, var(--vscode-contrastBorder, transparent));
    border-radius: 4px;
    color: var(--vscode-button-foreground);
    background: var(--vscode-button-background);
    cursor: pointer;
  }

  .expired button:hover {
    background: var(--vscode-button-hoverBackground);
  }

  .grid {
    flex: 1 1 auto;
    overflow: auto;
  }

  /* A page of a result kept on q is on its way: the page shown stays, dimmed */
  .grid.loading {
    opacity: 0.6;
  }

  /* Cells are selected as cells, not as text: a text selection copied by the
     browser puts each cell on a line of its own. */
  table {
    user-select: none;
    table-layout: fixed;
    border-spacing: 0;
    border-collapse: separate;
    font-family: var(--vscode-editor-font-family);
    font-size: var(--vscode-editor-font-size);
  }

  table.outline {
    table-layout: auto;
    width: 100%;
  }

  thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    padding: 0.35em 0.75em;
    font-weight: 600;
    text-align: left;
    white-space: nowrap;
    background-color: var(--vscode-editor-background);
    border-bottom: 1px solid var(--vscode-editorGroup-border);
  }

  th .type {
    display: block;
    white-space: nowrap;
    font-weight: normal;
    font-size: 0.85em;
    color: var(--vscode-descriptionForeground);
  }

  th .sort > span:first-child {
    min-width: 0;
    flex: 1 1 auto;
  }

  td {
    padding: 0.2em 0.75em;
    border-bottom: 1px solid var(--vscode-editorGroup-border);
  }

  /* Each column has a fixed width (see columnWidths), the same on every
     page; a value too long for it is cut with an ellipsis. */
  .cell {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: pre;
  }

  /* A column is always wide enough for its whole header, as in the KDB
     Results view: names are never cut. */
  th .name {
    display: block;
    white-space: pre;
  }

  th.sortable {
    padding: 0;
  }

  /* The strip along a header's right edge that drags the column wider or
     narrower; a double-click fits the column to its data. th is sticky, so
     it places the strip. */
  th .resizer {
    position: absolute;
    top: 0;
    right: -3px;
    bottom: 0;
    width: 6px;
    z-index: 2;
    cursor: col-resize;
  }

  th .resizer:hover,
  th .resizer.active {
    background-color: var(--vscode-sash-hoverBorder, var(--vscode-focusBorder));
  }

  :host(.resizing),
  :host(.resizing) * {
    cursor: col-resize !important;
  }

  /* The whole header cell is the sort button, drawn as the header it sits in. */
  th .sort {
    display: flex;
    align-items: flex-start;
    gap: 0.4em;
    width: 100%;
    padding: 0.35em 0.75em;
    border: none;
    border-radius: 0;
    font: inherit;
    font-weight: 600;
    text-align: left;
    color: inherit;
    background: none;
    cursor: pointer;
  }

  th .sort:hover {
    background-color: var(--vscode-list-hoverBackground);
  }

  /* Headers selected, by a drag across them or Ctrl/Shift+click, to copy
     their names */
  thead th.selected {
    color: var(--vscode-list-activeSelectionForeground, inherit);
    background-color: var(--vscode-list-activeSelectionBackground);
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: -1px;
  }

  thead th.selected .sort:hover {
    background: none;
  }

  /* The row numbers' header, which does not sort */
  th .sort.label {
    cursor: default;
  }

  th .sort.label:hover {
    background: none;
  }

  th .sort .direction {
    width: 1em;
    color: var(--vscode-descriptionForeground);
  }

  /* A keyed table's key columns, tinted as the results view tints them. */
  th.key,
  td.key {
    background-color: var(--vscode-list-inactiveSelectionBackground);
  }

  tbody tr:hover td {
    background-color: var(--vscode-list-hoverBackground);
  }

  /* A cell holding a nested value, to drill into by a click or the context
     menu: underlined in the link colour under the mouse only, as a link in a
     dense table, so a column of them is not all underlines. */
  tbody td.drillable .cell {
    text-decoration: none;
    text-decoration-color: var(--vscode-textLink-foreground);
    text-decoration-thickness: 1px;
    text-underline-offset: 2px;
    /* The cell clips what overflows it, the underline too: room below the
       text for it, taken back so the row stays as tall as any other */
    padding-bottom: 3px;
    margin-bottom: -3px;
  }

  tbody td.drillable:hover .cell {
    text-decoration-line: underline;
  }

  tbody td.drillable {
    cursor: pointer;
  }

  /* Fills the table out to the window's width; holds no data */
  .filler {
    padding: 0;
  }

  tbody td {
    cursor: default;
    user-select: none;
  }

  tbody tr td.selected {
    color: var(--vscode-list-activeSelectionForeground, inherit);
    background-color: var(--vscode-list-activeSelectionBackground);
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: -1px;
  }

  td.empty {
    padding: 2em;
    text-align: center;
    color: var(--vscode-descriptionForeground);
    font-family: var(--vscode-font-family);
  }

  tbody tr.no-results:hover td {
    background-color: transparent;
  }
`;

@customElement("kdb-data-explorer-view")
export class KdbDataExplorerView extends LitElement {
  static readonly styles = [baseStyles, styles];

  readonly vscode = acquireVsCodeApi();

  @state() private explorer: ExplorerState = {
    query: "",
    language: "q",
    path: [],
    result: { kind: "empty" },
  };
  @state() private page = 0;
  // Each plot type's form as the user edits it, from the extension's settings
  @state() private plotForms: PlotSettings = {};
  // Whether each binned axis is binned by a count or a width, as its form
  // shows it, by type and axis, such as heatmap.x
  @state() private binBy: Record<string, "bins" | "width"> = {};
  // What of the plot is under the mouse, described under the image
  @state() private hoverHit?: PlotHit;
  // The page asked of the extension, for a result kept on q, until it comes
  @state() private loadingPage?: number;
  // A sort asked of q, for a result kept there, until its page comes: then
  // the view is reported, even if unchanged, for whoever asked
  private sortAsked = false;
  @state() private sort?: SortState;
  // The columns fitted to their data, by field, or every column
  @state() private fitted: Set<string> | "all" = new Set();
  // The columns dragged to a width, in characters, by field: over fitting
  @state() private resized = new Map<string, number>();
  // The column being dragged, while it is
  @state() private resizing?: string;
  // The selected cells, each named by its row's position in the result, so
  // sorting and paging keep a selection on the same values, and its column
  @state() private selection = new Set<string>();
  // The selected headers, by field, to copy their names, alone or over
  // the selected cells
  @state() private headerSelection = new Set<string>();
  // Where a Shift+click or a drag measures its block from: a cell, or a
  // header, which counts as the row above the page's first
  private anchor?: Point;
  private dragging = false;
  // Set when the mouse went down on a header to select rather than sort, so
  // the click that follows does not sort
  private headerSelecting = false;

  @query(".grid") private grid?: HTMLElement;
  @query(".bar textarea") private queryBar?: HTMLTextAreaElement;

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("resize", this.reportPlotSize);
    document.addEventListener("visibilitychange", this.reportPlotSize);
    window.addEventListener("message", this.message);
    window.addEventListener("mouseup", this.endDrag);
    window.addEventListener("keydown", this.keydown);
    document.addEventListener("copy", this.copy);
    this.addEventListener("contextmenu", this.contextMenu);
    this.addEventListener("mousedown", this.clickAway);
    this.post({ command: "ready" });
  }

  // A click away from the table's cells and headers, as on the space beside
  // or below the table, takes the selection off. The pager keeps it, paging
  // keeping a selection on the same values, and so does the query bar.
  private readonly clickAway = (event: MouseEvent) => {
    if (event.button !== 0) return;
    if (!this.selection.size && !this.headerSelection.size) return;
    const onTable = event
      .composedPath()
      .some(
        (target) =>
          target instanceof HTMLElement &&
          (((target.tagName === "TD" || target.tagName === "TH") &&
            !target.classList.contains("filler") &&
            !target.classList.contains("empty")) ||
            target.classList.contains("pager") ||
            target.classList.contains("bar")),
      );
    if (!onTable) this.clearSelection();
  };

  // VS Code builds the webview's context menu from the data-vscode-context
  // of the event's target and its ancestors, but it sees the event once it
  // has left the shadow root, with this element as its target. So the
  // context of what was right-clicked is copied onto this element first,
  // merged inner over outer as VS Code merges it, or taken off when there is
  // none, as in the query bar, whose Cut, Copy and Paste then stay.
  private readonly contextMenu = (event: MouseEvent) => {
    let context: Record<string, unknown> | undefined;
    for (const target of event.composedPath()) {
      if (target === this) break;
      const json =
        target instanceof HTMLElement ? target.dataset.vscodeContext : "";
      if (!json) continue;
      try {
        context = { ...JSON.parse(json), ...context };
      } catch {
        // Not ours to report: VS Code would skip it too
      }
    }
    if (context) this.dataset.vscodeContext = JSON.stringify(context);
    else delete this.dataset.vscodeContext;
  };

  disconnectedCallback() {
    this.barObserver.disconnect();
    this.pagerObserver.disconnect();
    this.watchedPager = undefined;
    window.removeEventListener("resize", this.reportPlotSize);
    document.removeEventListener("visibilitychange", this.reportPlotSize);
    window.removeEventListener("message", this.message);
    window.removeEventListener("mouseup", this.endDrag);
    window.removeEventListener("keydown", this.keydown);
    document.removeEventListener("copy", this.copy);
    this.removeEventListener("contextmenu", this.contextMenu);
    this.removeEventListener("mousedown", this.clickAway);
    super.disconnectedCallback();
  }

  private post(message: ExplorerViewMessage) {
    this.vscode.postMessage(message);
  }

  private readonly message = (event: MessageEvent<ExplorerHostMessage>) => {
    if (event.data?.command === "state") {
      const next = event.data.state;
      // A new query, or a step down or back up, puts its query in the bar,
      // over anything typed there; a result coming in leaves the bar alone.
      if (
        this.queryBar &&
        (next.result.kind === "running" ||
          next.query !== this.explorer.query ||
          next.result.kind === "empty")
      ) {
        this.queryBar.value = next.query;
      }
      const page = this.nextPage(next);
      this.explorer = next;
      this.takePlotSettings(next.plot?.settings);
      this.loadingPage = undefined;
      this.clearSelection();
      if (page !== undefined) {
        // Another page of the result shown: its widths stay
        this.page = page;
        if (this.grid) this.grid.scrollTop = 0;
      } else {
        this.sort = undefined;
        this.fitted = new Set();
        this.resized = new Map();
        this.page = 0;
      }
      // A result kept on q is sorted there, and says how
      const kept =
        next.result.kind === "table" ? next.result.table.page : undefined;
      if (kept) this.sort = kept.sort;
      if (this.sortAsked && next.result.kind !== "running") {
        this.sortAsked = false;
        this.reportView(true);
      }
    } else if (event.data?.command === "fitColumns") {
      const field = event.data.field;
      this.fitColumns(field);
    } else if (event.data?.command === "copy") {
      // The menu's Copy. The webview may not reach the clipboard from a
      // menu: the text then goes back for the extension to put there, as
      // plain text only
      const table = this.table;
      if (table && (this.selection.size || this.headerSelection.size)) {
        this.writeClipboard(table).catch(() =>
          this.post({ command: "copy", text: this.copyText(table) }),
        );
      }
    } else if (event.data?.command === "resetColumnWidths") {
      this.fitted = new Set();
      this.resized = new Map();
    } else if (event.data?.command === "sort") {
      this.applySort(event.data.field, event.data.direction);
    }
  };

  // The page `next` holds when it is another page of the result shown, kept
  // on q; undefined for anything else
  private nextPage(next: ExplorerState) {
    const shown = this.table?.page;
    const result = next.result;
    if (!shown || result.kind !== "table" || !result.table.page)
      return undefined;
    if (
      next.query !== this.explorer.query ||
      JSON.stringify(next.path) !== JSON.stringify(this.explorer.path)
    ) {
      return undefined;
    }
    return Math.floor(result.table.page.offset / PAGE_SIZE);
  }

  // A sort asked for by the extension, such as an agent's: the same as
  // clicking the header until it shows that direction. An unknown column
  // leaves the table as it is; the report says what it shows either way.
  private applySort(field: string, direction?: SortDirection) {
    const table = this.table;
    const sortable = table?.columns.some(
      (column) => column.field === field && !isRowNumbers(column),
    );
    if (table?.page && sortable) {
      // Kept on q: the view is reported once q's sorted page comes
      this.askSort(field, direction);
      return;
    }
    if (sortable) {
      this.sort = direction ? { field, direction } : undefined;
      this.goTo(0);
    }
    this.reportView(true);
  }

  // Tells the extension what the table shows whenever that changes, so an
  // agent can read it back through the Data Explorer's MCP tools.
  private reportView(always = false) {
    const selected: DrillStep[] = [];
    const table = this.table;
    for (const key of this.selection) {
      if (selected.length >= REPORTED_CELLS) break;
      const cell = parseKey(key);
      selected.push(
        table ? { ...cell, row: resultRow(table, cell.row) } : cell,
      );
    }
    const view: ExplorerViewState = {
      sort: this.sort,
      page: this.page,
      pages: this.pages,
      selectedCount: this.selection.size,
      selected,
      fitted: this.fitted === "all" ? "all" : [...this.fitted],
    };
    const report = JSON.stringify(view);
    if (always || report !== this.reported) {
      this.reported = report;
      this.post({ command: "view", view });
    }
  }

  private reported?: string;

  // On mousedown, so a right-click selects the cell its menu is for. Click
  // selects one cell, Shift+click the block from the last cell or header
  // clicked, Ctrl+click (⌘+click on macOS) adds or takes away one cell; a
  // drag selects the block it covers, the headers too if it reaches them.
  private cellDown(event: MouseEvent, row: number, column: ExplorerColumn) {
    const cell = { row, field: column.field };
    const key = cellKey(cell);
    if (event.button === 2) {
      // Right-clicking inside the selection keeps it, so Copy copies it all
      if (!this.selection.has(key)) this.selectOnly(cell);
      return;
    }
    if (event.button !== 0) return;
    const toggle = IS_MAC ? event.metaKey : event.ctrlKey;
    if (event.shiftKey && this.anchor) {
      this.selectBlock(this.anchor, cell, toggle);
    } else if (toggle) {
      const next = new Set(this.selection);
      if (!next.delete(key)) next.add(key);
      this.selection = next;
      this.anchor = cell;
    } else {
      this.selectOnly(cell);
      this.dragging = true;
    }
  }

  // A plain click on a nested value drills into it. Shift+click, Ctrl+click
  // (⌘+click on macOS), a drag or a right-click still select the cell.
  private cellClick(
    event: MouseEvent,
    table: ExplorerTable,
    row: number,
    column: ExplorerColumn,
  ) {
    const toggle = IS_MAC ? event.metaKey : event.ctrlKey;
    if (event.button !== 0 || event.shiftKey || toggle || event.altKey) return;
    if (!canDrill(table, row, column)) return;
    this.drill([
      ...this.explorer.path,
      { row: resultRow(table, row), field: column.field },
    ]);
  }

  private cellEnter(event: MouseEvent, row: number, column: ExplorerColumn) {
    if (!this.dragging || !this.anchor || !(event.buttons & 1)) return;
    this.selectBlock(this.anchor, { row, field: column.field });
  }

  private readonly endDrag = () => {
    this.dragging = false;
  };

  // Headers select as cells do, to copy their names: a drag across them, or
  // on down into the cells, Shift+click for the block from the last header
  // or cell clicked, Ctrl+click (⌘+click on macOS) to add or take one away.
  // A plain click still sorts.
  private headerDown(event: MouseEvent, column: ExplorerColumn) {
    const header = { field: column.field };
    this.headerSelecting = false;
    if (event.button === 2) {
      // Right-clicking inside the selection keeps it, so Copy copies it all
      if (!this.headerSelection.has(column.field)) {
        this.selection = new Set();
        this.headerSelection = new Set([column.field]);
      }
      this.anchor = header;
      return;
    }
    if (event.button !== 0) return;
    const toggle = IS_MAC ? event.metaKey : event.ctrlKey;
    if (event.shiftKey && this.anchor) {
      this.headerSelecting = true;
      this.selectBlock(this.anchor, header, toggle);
    } else if (toggle) {
      this.headerSelecting = true;
      const next = new Set(this.headerSelection);
      if (!next.delete(column.field)) next.add(column.field);
      this.headerSelection = next;
      this.anchor = header;
    } else {
      // Selects nothing yet: only a drag onto another header or a cell does
      this.anchor = header;
      this.dragging = true;
    }
  }

  private headerEnter(event: MouseEvent, column: ExplorerColumn) {
    if (!this.dragging || !this.anchor || !(event.buttons & 1)) return;
    this.headerSelecting = true;
    this.selectBlock(this.anchor, { field: column.field });
  }

  private headerClick(column: ExplorerColumn) {
    if (this.headerSelecting) {
      this.headerSelecting = false;
      return;
    }
    this.headerSelection = new Set();
    this.cycleSort(column);
  }

  // Selects the block between two corners, in place of the selection or,
  // with `add`, beside it
  private selectBlock(from: Point, to: Point, add = false) {
    const { cells, headers } = this.block(from, to);
    this.selection = add ? new Set([...this.selection, ...cells]) : cells;
    this.headerSelection = add
      ? new Set([...this.headerSelection, ...headers])
      : headers;
  }

  // What Copy copies, as a spreadsheet copies a block: the selected headers'
  // names on the first line, over the selected cells' values, in the columns
  // either covers, left to right. A header or cell inside the block but not
  // selected is left blank (undefined).
  private copyGrid(table: ExplorerTable) {
    const rows = new Set<number>();
    const fields = new Set(this.headerSelection);
    for (const key of this.selection) {
      const cell = parseKey(key);
      rows.add(cell.row);
      fields.add(cell.field);
    }
    const columns = table.columns.filter((column) => fields.has(column.field));
    const grid: (string | undefined)[][] = [];
    if (this.headerSelection.size) {
      grid.push(
        columns.map((column) =>
          this.headerSelection.has(column.field) ? column.name : undefined,
        ),
      );
    }
    const position = this.displayPositions(table);
    for (const row of [...rows].sort((a, b) => position[a] - position[b])) {
      grid.push(
        columns.map((column) =>
          this.selection.has(cellKey({ row, field: column.field }))
            ? (table.rows[row][column.field] ?? "")
            : undefined,
        ),
      );
    }
    return grid;
  }

  // The selection as tab-separated rows, for plain text. One cell copies as
  // its value exactly, to paste back as it was. In a block, only a value
  // holding a tab or line break is quoted, which would otherwise split it
  // across columns or rows: a quote alone is left as it is, so a q string
  // such as "a\"b" pastes as itself, not as """a\""b""".
  private copyText(table: ExplorerTable) {
    const grid = this.copyGrid(table);
    if (grid.length === 1 && grid[0].length === 1) {
      return grid[0][0] ?? "";
    }
    return grid
      .map((line) => line.map((value) => gridField(value ?? "")).join("\t"))
      .join("\n");
  }

  // Puts the selection on the clipboard as plain text and as an HTML table.
  // An app that takes HTML, a spreadsheet or a document, pastes the table as
  // it is: every value, headers too, a plain cell in the app's own font,
  // where one turning plain text into a table would draw the first row as
  // a bold heading, or a line starting `#` as a title.
  private writeClipboard(table: ExplorerTable) {
    const grid = this.copyGrid(table);
    const text = this.copyText(table);
    const item = new ClipboardItem({
      "text/plain": new Blob([text], { type: "text/plain" }),
      "text/html": new Blob([htmlTable(grid)], { type: "text/html" }),
    });
    return navigator.clipboard.write([item]);
  }

  private selectOnly(cell: Cell) {
    this.selection = new Set([cellKey(cell)]);
    this.headerSelection = new Set();
    this.anchor = cell;
  }

  private clearSelection() {
    this.selection = new Set();
    this.headerSelection = new Set();
    this.anchor = undefined;
    this.dragging = false;
  }

  // The cells and headers between two corners, as the table shows them:
  // rows in their sorted order, columns left to right. A header corner
  // stands for the row above the page's first, so a block reaching it takes
  // the headers of its columns and the rows from the top of the page.
  private block(from: Point, to: Point) {
    const table = this.table;
    const cells = new Set<string>();
    const headers = new Set<string>();
    if (!table) return { cells, headers };
    const order = this.displayOrder(table);
    const position = this.displayPositions(table);
    const columns = table.columns.map((column) => column.field);
    const [left, right] = ordered(
      columns.indexOf(from.field),
      columns.indexOf(to.field),
    );
    if (left < 0) return { cells, headers };
    if (from.row === undefined || to.row === undefined) {
      for (let column = left; column <= right; column++) {
        headers.add(columns[column]);
      }
    }
    // A page of a result kept on q holds only that page's rows
    const pageTop = table.page ? 0 : this.page * PAGE_SIZE;
    const at = (point: Point) =>
      point.row === undefined ? undefined : position[point.row];
    const corners = [at(from), at(to)].filter(
      (each): each is number => each !== undefined,
    );
    if (!corners.length) return { cells, headers };
    const [top, bottom] =
      corners.length === 2
        ? ordered(corners[0], corners[1])
        : [Math.min(pageTop, corners[0]), corners[0]];
    for (let row = top; row <= bottom; row++) {
      for (let column = left; column <= right; column++) {
        cells.add(cellKey({ row: order[row], field: columns[column] }));
      }
    }
    return { cells, headers };
  }

  private isSelected(row: number, column: ExplorerColumn) {
    return this.selection.has(cellKey({ row, field: column.field }));
  }

  private readonly keydown = (event: KeyboardEvent) => {
    if (inTextField() || !(this.selection.size || this.headerSelection.size)) {
      return;
    }
    if (event.key === "Escape") {
      this.clearSelection();
      return;
    }
    // Ctrl+C (⌘C on macOS) copies the selected cells itself, rather than
    // waiting for a copy event, which VS Code does not always send to a
    // webview. The copy event below covers the context menu's Copy.
    const copyKey = IS_MAC ? event.metaKey : event.ctrlKey;
    const table = this.table;
    if (copyKey && event.key.toLowerCase() === "c" && table) {
      event.preventDefault();
      this.writeClipboard(table).catch(() => document.execCommand("copy"));
    }
  };

  // Ctrl+C, ⌘C and the context menu's Copy all end in a copy event. The
  // selected cells go to the clipboard as tab-separated rows, as a
  // spreadsheet copies them; a cell inside the block but not selected is
  // left blank. Copying in the query bar is left alone.
  private readonly copy = (event: ClipboardEvent) => {
    const table = this.table;
    const selected = this.selection.size || this.headerSelection.size;
    if (!table || !selected || inTextField()) return;
    event.clipboardData?.setData("text/plain", this.copyText(table));
    event.clipboardData?.setData("text/html", htmlTable(this.copyGrid(table)));
    event.preventDefault();
  };

  // Fits one column, or every column when `field` is absent, to its data,
  // over any width it was dragged to
  private fitColumns(field?: string) {
    if (field === undefined) {
      this.fitted = "all";
      this.resized = new Map();
      return;
    }
    if (this.fitted !== "all") this.fitted = new Set([...this.fitted, field]);
    if (this.resized.has(field)) {
      const resized = new Map(this.resized);
      resized.delete(field);
      this.resized = resized;
    }
  }

  // Drags a column's right edge: the column follows the mouse, down to its
  // header's width and up to FITTED_CHARS, until the button comes up.
  private resizeStart(
    event: MouseEvent,
    column: ExplorerColumn,
    chars: number,
  ) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const th = (event.currentTarget as HTMLElement).closest("th");
    if (!th) return;
    // A character's width in the table's font, measured once per drag
    const probe = document.createElement("span");
    probe.style.cssText = "position:absolute;visibility:hidden;width:100ch";
    th.appendChild(probe);
    const charPx = probe.getBoundingClientRect().width / 100 || 8;
    probe.remove();
    const startX = event.clientX;
    const least = headerChars(column);
    const field = column.field;
    this.resizing = field;
    this.classList.add("resizing");
    const move = (moved: MouseEvent) => {
      if (!(moved.buttons & 1)) return end();
      const next = Math.min(
        Math.max(chars + (moved.clientX - startX) / charPx, least),
        FITTED_CHARS,
      );
      this.resized = new Map(this.resized).set(field, next);
    };
    const end = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", end);
      this.resizing = undefined;
      this.classList.remove("resizing");
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", end);
  }

  private isFitted(column: ExplorerColumn) {
    return this.fitted === "all" || this.fitted.has(column.field);
  }

  private get table(): ExplorerTable | undefined {
    const result = this.explorer.result;
    return result.kind === "table" ? result.table : undefined;
  }

  private get pages() {
    const table = this.table;
    const rows = table?.page?.count ?? table?.rows.length ?? 0;
    return Math.max(1, Math.ceil(rows / PAGE_SIZE));
  }

  private goTo(page: number) {
    const to = Math.min(Math.max(0, page), this.pages - 1);
    const held = this.table?.page;
    if (held && to !== Math.floor(held.offset / PAGE_SIZE)) {
      // A result kept on q: the extension sends the page, and the page
      // shown stays until it comes
      this.page = to;
      this.loadingPage = to;
      this.post({ command: "page", page: to });
      return;
    }
    this.page = to;
    this.loadingPage = undefined;
    if (this.grid) this.grid.scrollTop = 0;
  }

  protected updated() {
    this.fitQueryBar();
    this.watchPager();
    this.reportView();
    this.reportPlotSize();
  }

  // The space under the bar, breadcrumb and plot form, less the image's
  // padding and caption, as last told to the extension
  private plotSizeSent = "";

  // Tells the extension how much space a plot has, when it changes, so the
  // next one is drawn to fill it at the screen's pixel ratio
  private readonly reportPlotSize = () => {
    // A minimised or hidden window has no space to measure, and a plot drawn
    // meanwhile, as by an agent, is drawn to the last size it had
    if (
      document.hidden ||
      window.innerWidth < 100 ||
      window.innerHeight < 100
    ) {
      return;
    }
    const size = {
      ...(this.measurePlotView() ?? this.estimatePlotView()),
      scale: window.devicePixelRatio || 1,
    };
    const sent = JSON.stringify(size);
    if (sent === this.plotSizeSent) return;
    this.plotSizeSent = sent;
    this.post({ command: "plotSize", size });
  };

  // A plot's space, once its view is shown: the view takes what the
  // bar, breadcrumb, form and any notice leave, whatever the image's size,
  // so it is measured, less its padding, gap and a line of caption
  private measurePlotView() {
    const view = this.renderRoot.querySelector(".plot-view");
    if (!(view instanceof HTMLElement) || !view.clientHeight) return undefined;
    const style = getComputedStyle(view);
    const px = (value: string) => parseFloat(value) || 0;
    const caption = view.querySelector(".plot-caption");
    const line = caption ? px(getComputedStyle(caption).lineHeight) || 18 : 0;
    return {
      width: Math.floor(
        view.clientWidth - px(style.paddingLeft) - px(style.paddingRight),
      ),
      height: Math.floor(
        view.clientHeight -
          px(style.paddingTop) -
          px(style.paddingBottom) -
          (caption ? px(style.rowGap) + line : 0),
      ),
    };
  }

  // A plot's space before its view is shown, as in the table view:
  // the window less the bar, breadcrumb and form, as tall as they are or
  // will likely be
  private estimatePlotView() {
    const height = (selector: string, fallback: number) =>
      (this.renderRoot.querySelector(selector) as HTMLElement | null)
        ?.offsetHeight ?? fallback;
    const above =
      height(".bar", 52) + height(".crumb-row", 30) + height(".plot-form", 34);
    return {
      width: Math.floor(window.innerWidth - 32),
      height: Math.floor(window.innerHeight - above - 52),
    };
  }

  // The query bar's text wraps at its width, so a narrower or wider window
  // changes how many lines it needs: it is fitted again whenever its width
  // changes (not its height, which fitting it sets).
  protected firstUpdated() {
    if (this.queryBar) this.barObserver.observe(this.queryBar);
  }

  private barWidth = 0;
  private readonly barObserver = new ResizeObserver(([entry]) => {
    const width = entry?.contentRect.width ?? 0;
    if (width !== this.barWidth) {
      this.barWidth = width;
      this.fitQueryBar();
    }
  });

  // The pager is drawn only for a result of more than one page, so the
  // element watched changes as results come and go.
  private watchPager() {
    const pager = this.renderRoot.querySelector<HTMLElement>(".pager");
    if (pager !== this.watchedPager) {
      this.pagerObserver.disconnect();
      if (pager) this.pagerObserver.observe(pager);
      this.watchedPager = pager ?? undefined;
    }
    this.fitPager();
  }

  private watchedPager?: HTMLElement;
  private readonly pagerObserver = new ResizeObserver(() => this.fitPager());

  // Hides as little of the pager as lets its buttons fit on one line,
  // measured each time, so it follows the theme's font and the page count.
  private fitPager() {
    const pager = this.watchedPager;
    const nav = pager?.querySelector<HTMLElement>(".nav");
    if (!pager || !nav) return;
    const style = getComputedStyle(pager);
    const room =
      pager.clientWidth -
      (parseFloat(style.paddingLeft) || 0) -
      (parseFloat(style.paddingRight) || 0);
    for (const hide of PAGER_HIDES) {
      if (hide) pager.dataset.hide = hide;
      else delete pager.dataset.hide;
      if (nav.offsetWidth <= room) break;
    }
  }

  // As tall as its text, wrapped, up to QUERY_BAR_LINES lines. The box is
  // border-box sized, and scrollHeight counts the padding but not the border.
  private fitQueryBar() {
    const bar = this.queryBar;
    if (!bar) return;
    const style = getComputedStyle(bar);
    const px = (value: string) => parseFloat(value) || 0;
    const border = px(style.borderTopWidth) + px(style.borderBottomWidth);
    const padding = px(style.paddingTop) + px(style.paddingBottom);
    const max = px(style.lineHeight) * QUERY_BAR_LINES + padding + border;
    bar.style.height = "auto";
    bar.style.height = `${Math.min(bar.scrollHeight + border, max)}px`;
  }

  // Ctrl+D (⌘D on macOS) runs the bar's q, as Execute Current Selection does
  // in an editor; Enter adds a line, as in any text box. The key goes no
  // further, so VS Code does not act on it too.
  private readonly barKeydown = (event: KeyboardEvent) => {
    const runKey = IS_MAC ? event.metaKey : event.ctrlKey;
    if (
      runKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "d"
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.runBar();
    }
  };

  private runBar() {
    this.post({ command: "run", query: this.queryBar?.value ?? "" });
  }

  private renderBar() {
    const table = this.table;
    const python = this.explorer.language === "python";
    const label = python ? "Python expression" : "q expression";
    return html`
      <div class="bar">
        <span class="language">${python ? "Python" : "q"}</span>
        <textarea
          aria-label=${label}
          title=${`${IS_MAC ? "⌘D" : "Ctrl+D"} runs the ${label}`}
          spellcheck="false"
          placeholder=${label}
          rows="1"
          .value=${this.explorer.query}
          @keydown=${this.barKeydown}
          @input=${() => this.fitQueryBar()}></textarea>
        ${
          table
            ? html`<span class="counts"
                >${count(table.page?.count ?? table.total, "row")} ·
                ${count(table.columns.length, "column")}</span
              >`
            : nothing
        }
        ${this.renderRan()}
      </div>
    `;
  }

  // When the query behind what is shown ran, and whether its result is kept
  // on q: it stays while the user pages, sorts and drills
  private renderRan() {
    const ran = this.explorer.ran;
    if (!ran || this.explorer.result.kind === "running") return nothing;
    const time = new Date(ran.at).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    return html`<span
      class="counts ran"
      title=${
        ran.cached
          ? "Paging, sorting and drilling read the result kept on q, without running the query again"
          : ""
      }
      >Ran in ${duration(ran.ms)} at ${time} ·
      ${ran.cached ? "cached" : (ran.note ?? "not cached")}</span
    >`;
  }

  // Each click on a header moves its column on from unsorted to descending,
  // ascending and back to unsorted; another column starts again at
  // descending.
  private cycleSort(column: ExplorerColumn) {
    const current =
      this.sort?.field === column.field ? this.sort.direction : undefined;
    const next =
      current === undefined
        ? "descending"
        : current === "descending"
          ? "ascending"
          : undefined;
    if (this.table?.page) {
      this.askSort(column.field, next);
      return;
    }
    this.sort = next ? { field: column.field, direction: next } : undefined;
    this.goTo(0);
  }

  // Asks the extension to sort a result kept on q; its first page, sorted,
  // comes back as the tab's state
  private askSort(field: string, direction?: SortDirection) {
    this.sortAsked = true;
    this.loadingPage = 0;
    this.post({ command: "sort", field, direction });
  }

  private sortedOrder(table: ExplorerTable): number[] | undefined {
    const sort = this.sort;
    // A page of a result kept on q comes sorted
    if (!sort || table.page) return undefined;
    const column = table.columns.find((c) => c.field === sort.field);
    if (!column) return undefined;
    if (this.ordersFor !== table) {
      this.orders.clear();
      this.ordersFor = table;
    }
    const key = `${sort.direction}\t${sort.field}`;
    let order = this.orders.get(key);
    if (!order) {
      const ascending = column.order ?? compareOrder(table, column.field);
      order =
        sort.direction === "ascending"
          ? ascending
          : stableDescending(table, column.field, ascending);
      this.orders.set(key, order);
    }
    return order;
  }

  // Each column's width in characters: its longest value over the whole
  // result, within MIN_COLUMN_CHARS and COLUMN_CHARS (FITTED_CHARS once
  // fitted), but never narrower than its header (name, with room for the sort
  // arrow, and type line), which is not cut. Taken over every row, not the
  // page, so paging keeps the widths.
  private columnWidths(table: ExplorerTable) {
    if (this.longestFor !== table) {
      this.longest = table.columns.map((column) => {
        let longest = 0;
        for (const row of table.rows) {
          const value = row[column.field];
          // Only a value longer than the widest so far can widen the column
          if (value && value.length > longest) {
            longest = Math.max(longest, longestLine(value));
          }
        }
        return longest;
      });
      this.longestFor = table;
    }
    return table.columns.map((column, at) => {
      const header = headerChars(column);
      const dragged = this.resized.get(column.field);
      if (dragged !== undefined) return Math.max(header, dragged);
      const limit = this.isFitted(column) ? FITTED_CHARS : COLUMN_CHARS;
      const data = Math.min(
        Math.max(this.longest[at], MIN_COLUMN_CHARS),
        limit,
      );
      return Math.max(header, data);
    });
  }

  private longest: number[] = [];
  private longestFor?: ExplorerTable;

  // Every row, by position in the result, in the order the table shows them
  private displayOrder(table: ExplorerTable) {
    const sorted = this.sortedOrder(table);
    if (sorted) return sorted;
    if (this.unsortedFor !== table) {
      this.unsorted = Array.from(table.rows, (_, index) => index);
      this.unsortedFor = table;
    }
    return this.unsorted;
  }

  private unsorted: number[] = [];
  private unsortedFor?: ExplorerTable;

  // Where each row of the result sits in the table as shown
  private displayPositions(table: ExplorerTable) {
    const order = this.displayOrder(table);
    if (this.positionsFor !== order) {
      const position = new Int32Array(order.length);
      order.forEach((row, at) => (position[row] = at));
      this.positions = position;
      this.positionsFor = order;
    }
    return this.positions;
  }

  private positions = new Int32Array(0);
  private positionsFor?: number[];

  // Sorted orders worked out for the table shown, by direction and column
  private readonly orders = new Map<string, number[]>();
  private ordersFor?: ExplorerTable;

  private sortAttribute(column: ExplorerColumn) {
    return this.sort?.field === column.field ? this.sort.direction : "none";
  }

  private arrow(column: ExplorerColumn) {
    if (this.sort?.field !== column.field) return "";
    return this.sort.direction === "ascending" ? "▲" : "▼";
  }

  // Asks for the value at the end of `path`: a step down into a cell, or back
  // up to a crumb.
  private drill(path: PathStep[]) {
    this.post({ command: "drill", path });
  }

  // --- Plots ----------------------------------------------------------------

  private get plotType(): PlotType {
    return plotTypeOf(this.explorer.path);
  }

  // The extension's settings replace the forms'; with none, as for a new
  // query, each form starts again from the columns shown
  private takePlotSettings(settings?: PlotSettings) {
    this.plotForms = { ...settings };
    const by = (axis?: BinAxis) => (axis?.width ? "width" : "bins");
    this.binBy = {
      "heatmap.x": by(settings?.heatmap?.x),
      "heatmap.y": by(settings?.heatmap?.y),
    };
  }

  // The columns the table shows that a plot can bin
  private get binnable(): string[] {
    return (this.table?.columns ?? [])
      .filter((column) => column.binnable)
      .map((column) => column.field);
  }

  // A form's settings: what the user has changed, or its defaults over the
  // columns shown
  private formOf<T extends DrawnType>(type: T): PlotSettingsByType[T] {
    const form = this.plotForms[type];
    if (form) return form;
    return heatmapDefaults(this.binnable) as PlotSettingsByType[T];
  }

  // A form's settings as the extension takes them: each binned axis with a
  // width, or a count with the width cleared
  private formSettings(type: DrawnType): DrawnSettings {
    const form = this.formOf(type);
    const axis = (name: "x" | "y", value: BinAxis) =>
      this.binBy[`${type}.${name}`] === "width"
        ? value
        : { ...value, width: "" as string | undefined };
    return { ...form, x: axis("x", form.x), y: axis("y", form.y) };
  }

  private editForm(type: DrawnType, change: Partial<DrawnSettings>) {
    this.plotForms = {
      ...this.plotForms,
      [type]: { ...this.formOf(type), ...change },
    };
    this.post({
      command: "plotSettings",
      plotType: type,
      settings: this.formSettings(type),
    });
  }

  private editAxis(type: DrawnType, name: "x" | "y", change: Partial<BinAxis>) {
    const form = this.formOf(type) as HeatmapSettings;
    this.editForm(type, { [name]: { ...form[name], ...change } });
  }

  private choosePlotType(type: string) {
    this.post({ command: "plotType", plotType: type as PlotType });
  }

  private submitPlot(event: Event, type: DrawnType) {
    event.preventDefault();
    this.post({
      command: "plot",
      plotType: type,
      settings: this.formSettings(type),
    });
  }

  // A point of a plot's image as fractions of its axes from the bottom left
  private axesPoint(event: MouseEvent, layout: PlotLayout) {
    const image = event.currentTarget as HTMLImageElement;
    const box = image.getBoundingClientRect();
    if (!box.width || !box.height) return undefined;
    // The picture, kept whole in its box (object-fit: contain), centred in
    // whichever way the box is too long for it
    const ratio = layout.cssWidth / layout.cssHeight;
    const width = Math.min(box.width, box.height * ratio);
    const height = width / ratio;
    const left = box.left + (box.width - width) / 2;
    const top = box.top + (box.height - height) / 2;
    const across = (event.clientX - left) / width;
    const up = 1 - (event.clientY - top) / height;
    return {
      across: (across - layout.left) / layout.width,
      up: (up - layout.bottom) / layout.height,
    };
  }

  // What of the plot is under a point of its image: a heatmap's cell, from
  // the bottom left; undefined off its axes
  private plotHit(
    event: MouseEvent,
    data: PlotData,
    layout: PlotLayout,
  ): PlotHit | undefined {
    const point = this.axesPoint(event, layout);
    if (!point) return undefined;
    const { across, up } = point;
    if (across < 0 || across >= 1 || up < 0 || up >= 1) return undefined;
    return {
      x: Math.floor(across * data.x.low.length),
      y: Math.floor(up * data.y.low.length),
    };
  }

  // The rows under a hit, to drill into: none, and there is nothing to click
  private hitRows(data: PlotData, hit: PlotHit): number {
    return data.counts[hit.y ?? -1]?.[hit.x] ?? 0;
  }

  // Whether drilling into the plot under the mouse shows fewer rows: a cell
  // holding every row would show the same rows, drawn the same
  private drillable(data: PlotData, hit: PlotHit): boolean {
    const rows = this.hitRows(data, hit);
    return rows > 0 && rows < data.rows;
  }

  // What the caption says of the plot under the mouse, or of the whole plot
  private plotCaption(data: PlotData, hit?: PlotHit): string {
    const rows = (n: number) =>
      `${n.toLocaleString()} ${n === 1 ? "row" : "rows"}`;
    const bin = (axis: AxisBins, at: number) =>
      `${axis.column} ${binLabel(axis.low[at])} to ${binLabel(axis.high[at])}`;
    const count = hit && this.hitRows(data, hit);
    if (
      hit &&
      count !== undefined &&
      data.counts[hit.y ?? -1]?.[hit.x] !== undefined
    ) {
      return `${bin(data.x, hit.x)} · ${bin(data.y, hit.y!)} · ${rows(count)}${this.drillable(data, hit) ? ": click to drill in" : ""}`;
    }
    return `${rows(data.rows)}${data.skipped ? `, ${data.skipped.toLocaleString()} left out (null, infinite, or not positive on a log scale)` : ""}.${data.counts.some((row) => row.some((n) => n > 0 && n < data.rows)) ? " Click a cell to drill into its rows." : ""}`;
  }

  private renderPlotType() {
    if (!this.table && this.plotType === "table") return nothing;
    const running = this.explorer.result.kind === "running";
    return html`<label class="plot-type"
      >Plot Type
      <select
        ?disabled=${running}
        @change=${(event: Event) =>
          this.choosePlotType((event.target as HTMLSelectElement).value)}>
        ${PLOT_TYPES.map(
          (plot) =>
            html`<option
              value=${plot.type}
              .selected=${live(plot.type === this.plotType)}>
              ${plot.label}
            </option>`,
        )}
      </select></label
    >`;
  }

  // A scale to choose: linear or log
  private renderScale(
    label: string,
    title: string,
    scale: AxisScale,
    change: (scale: AxisScale) => void,
  ) {
    return html`<select
      aria-label=${label}
      title=${title}
      @change=${(event: Event) =>
        change((event.target as HTMLSelectElement).value as AxisScale)}>
      <option value="linear" .selected=${live(scale === "linear")}>
        Linear
      </option>
      <option value="log" .selected=${live(scale === "log")}>Log</option>
    </select>`;
  }

  // One binned axis's settings: the column, scale, and bins by count or
  // width, named once, each control described by its tooltip
  private renderAxis(type: DrawnType, name: "x" | "y", title: string) {
    const axis = (this.formOf(type) as HeatmapSettings)[name];
    const binnable = this.binnable;
    const key = `${type}.${name}`;
    const by = this.binBy[key] ?? "bins";
    const choose = (event: Event) => (event.target as HTMLSelectElement).value;
    return html`<fieldset>
      <span class="axis-name">${title}</span>
      <select
        aria-label=${`${title} column`}
        title=${`${title} column`}
        @change=${(event: Event) =>
          this.editAxis(type, name, { column: choose(event) })}>
        ${
          binnable.length === 0
            ? html`<option value="">No numeric or temporal columns</option>`
            : binnable.map(
                (column) =>
                  html`<option
                    value=${column}
                    .selected=${live(column === axis.column)}>
                    ${column}
                  </option>`,
              )
        }
      </select>
      ${this.renderScale(
        `${title} scale`,
        `${title} scale`,
        axis.scale,
        (scale) => this.editAxis(type, name, { scale }),
      )}
      <select
        aria-label=${`${title} bins by`}
        title="Bin by a count of bins, or by each bin's width"
        @change=${(event: Event) => {
          this.binBy = {
            ...this.binBy,
            [key]: choose(event) === "width" ? "width" : "bins",
          };
          this.post({
            command: "plotSettings",
            plotType: type,
            settings: this.formSettings(type),
          });
        }}>
        <option value="bins" .selected=${live(by === "bins")}>Bins</option>
        <option value="width" .selected=${live(by === "width")}>Width</option>
      </select>
      ${
        by === "bins"
          ? html`<input
              type="number"
              min="1"
              max="1000"
              aria-label=${`${title} bins`}
              title="How many bins, up to 1000"
              ${bind(`${axis.bins}`)}
              @input=${(event: Event) => {
                const bins = Number((event.target as HTMLInputElement).value);
                if (Number.isInteger(bins) && bins > 0) {
                  this.editAxis(type, name, { bins });
                }
                this.requestUpdate();
              }} />`
          : html`<input
              type="text"
              placeholder="10, 0D00:05"
              aria-label=${`${title} bin width`}
              title="Each bin's width, in the column's units: a number, or a q literal such as 0D00:05 for timestamps; in decades on a log scale"
              ${bind(axis.width ?? "")}
              @input=${(event: Event) => {
                this.editAxis(type, name, {
                  width: (event.target as HTMLInputElement).value,
                });
                this.requestUpdate();
              }} />`
      }
    </fieldset>`;
  }

  // The heatmap's settings: both axes binned, and how counts map to colour
  private renderHeatmapForm() {
    const form = this.formOf("heatmap");
    return html`${this.renderAxis("heatmap", "x", "X")}
      ${this.renderAxis("heatmap", "y", "Y")}
      <fieldset>
        <span class="axis-name">Gradient</span>
        ${this.renderScale(
          "Gradient",
          "How a cell's row count maps to its colour",
          form.gradient,
          (gradient) => this.editForm("heatmap", { gradient }),
        )}
      </fieldset>`;
  }

  private renderPlotView(type: DrawnType) {
    const result = this.explorer.plot?.result ?? { kind: "idle" };
    const label = plotLabel(type).toLowerCase();
    switch (result.kind) {
      case "running":
        return html`<div class="plot-view">
          <span class="plot-caption">Drawing the ${label}…</span>
        </div>`;
      case "error":
        return html`<pre class="notice error" role="alert">
${result.message}</pre>`;
      case "image": {
        const { data, layout } = result;
        // A plot of another type, drawn before the type changed
        if (data.type !== type) break;
        const hit = this.hoverHit;
        const drillable = !!hit && this.drillable(data, hit);
        const alt = `Heatmap of ${data.y.column} against ${data.x.column}`;
        return html`<div class="plot-view">
          <img
            class=${classes(drillable && "drillable")}
            style=${`max-width: ${layout.cssWidth}px; max-height: ${layout.cssHeight}px`}
            src=${result.image}
            alt=${alt}
            @mousemove=${(event: MouseEvent) =>
              (this.hoverHit = this.plotHit(event, data, layout))}
            @mouseleave=${() => (this.hoverHit = undefined)}
            @click=${(event: MouseEvent) => {
              const at = this.plotHit(event, data, layout);
              if (at && this.drillable(data, at)) {
                this.post({ command: "plotDrill", x: at.x, y: at.y });
              }
            }} />
          <span class="plot-caption">${this.plotCaption(data, hit)}</span>
        </div>`;
      }
    }
    return html`<div class="plot-view">
      <span class="plot-caption"
        >Pick the X and Y columns, then click Plot.</span
      >
    </div>`;
  }

  // A drawn plot: its settings above, the image below
  private renderPlot(type: DrawnType) {
    return html`<div class="plot-pane">
      <form
        class="plot-form"
        @submit=${(event: Event) => this.submitPlot(event, type)}>
        ${this.renderHeatmapForm()}
        <button
          type="submit"
          ?disabled=${this.explorer.plot?.result.kind === "running"}>
          Plot
        </button>
      </form>
      ${this.renderPlotView(type)}
    </div>`;
  }

  // Where the table is in the query's result: the result itself, then each
  // cell drilled into. Each crumb but the last goes back up to it.
  private renderCrumbs() {
    const path = this.explorer.path;
    if (!this.explorer.query) return nothing;
    const crumbs = ["All rows", ...path.map(crumbLabel)];
    return html`
      <div class="crumb-row">
        <nav class="crumbs" aria-label="Drilldown">
          ${crumbs.map((label, depth) =>
            depth < crumbs.length - 1
              ? html`<button
                    class="crumb"
                    title=${ifDefined(crumbTitle(path[depth - 1]))}
                    @click=${() => this.drill(path.slice(0, depth))}>
                    ${label}</button
                  ><span class="separator" aria-hidden="true">›</span>`
              : html`<span
                  class="crumb current"
                  aria-current="location"
                  title=${ifDefined(crumbTitle(path[depth - 1]))}
                  >${label}</span
                >`,
          )}
        </nav>
        ${this.renderPlotType()}
      </div>
    `;
  }

  private renderPager(table: ExplorerTable) {
    const total = table.page?.count ?? table.rows.length;
    if (total <= PAGE_SIZE) return nothing;
    const first = this.page * PAGE_SIZE;
    const last = Math.min(first + PAGE_SIZE, total);
    const atStart = this.page === 0;
    const atEnd = this.page === this.pages - 1;
    return html`
      <div class="pager">
        <div class="nav">
          <button
            title="First page"
            ?disabled=${atStart}
            @click=${() => this.goTo(0)}>
            ${icon(FIRST)}<span class="label">First</span>
          </button>
          <button
            title="Previous page"
            ?disabled=${atStart}
            @click=${() => this.goTo(this.page - 1)}>
            ${icon(PREVIOUS)}<span class="label">Prev</span>
          </button>
          <span class="page">
            <span>Page</span>
            <input
              type="number"
              aria-label="Page"
              min="1"
              max=${this.pages}
              .value=${`${this.page + 1}`}
              @change=${(event: Event) =>
                this.goTo(
                  Number((event.target as HTMLInputElement).value) - 1,
                )} />
            <span>of ${this.pages.toLocaleString()}</span>
          </span>
          <button
            title="Next page"
            ?disabled=${atEnd}
            @click=${() => this.goTo(this.page + 1)}>
            <span class="label">Next</span>${icon(NEXT)}
          </button>
          <button
            title="Last page"
            ?disabled=${atEnd}
            @click=${() => this.goTo(this.pages - 1)}>
            <span class="label">Last</span>${icon(LAST)}
          </button>
        </div>
        <span class="range"
          >Rows ${(first + 1).toLocaleString()}–${last.toLocaleString()} of
          ${total.toLocaleString()}</span
        >
      </div>
    `;
  }

  // A value, bound as text so nothing around it in the template is drawn
  // with it.
  private renderCell(
    table: ExplorerTable,
    row: number,
    column: ExplorerColumn,
    chars: number,
  ) {
    const value = table.rows[row][column.field] ?? "";
    return html`<div
      class="cell"
      title=${ifDefined(cutOff(value, chars))}
      .textContent=${value}></div>`;
  }

  private renderTable(table: ExplorerTable) {
    // A page of a result kept on q holds only that page's rows
    const first = table.page ? 0 : this.page * PAGE_SIZE;
    const order = this.sortedOrder(table);
    // The rows on this page, by their position in the result
    const rows =
      order?.slice(first, first + PAGE_SIZE) ??
      Array.from(
        { length: Math.max(0, Math.min(PAGE_SIZE, table.rows.length - first)) },
        (_, offset) => first + offset,
      );
    const widths = this.columnWidths(table);
    const tableWidth = widths.reduce((sum, chars) => sum + chars, 0);
    return html`
      <table
        style="width: max(calc(${tableWidth}ch + ${
          widths.length * COLUMN_PADDING_EM
        }em), 100%)">
        <colgroup>
          ${widths.map(
            (chars) =>
              html`<col
                style="width: calc(${chars}ch + ${COLUMN_PADDING_EM}em)" />`,
          )}
          <col />
        </colgroup>
        <thead>
          <tr>
            ${table.columns.map(
              (column) => html`
                <th
                  class=${classes(
                    "sortable",
                    column.isKey && "key",
                    this.isFitted(column) && "fitted",
                    this.headerSelection.has(column.field) && "selected",
                  )}
                  aria-selected=${this.headerSelection.has(column.field)}
                  @mousedown=${(event: MouseEvent) =>
                    this.headerDown(event, column)}
                  @mouseenter=${(event: MouseEvent) =>
                    this.headerEnter(event, column)}
                  aria-sort=${ifDefined(
                    isRowNumbers(column)
                      ? undefined
                      : this.sortAttribute(column),
                  )}
                  data-vscode-context=${columnContext(column)}>
                  ${
                    isRowNumbers(column)
                      ? html`<span class="sort label">
                          ${headerName(column)}
                        </span>`
                      : html`<button
                          class="sort"
                          title="Sort by ${column.name}"
                          @click=${() => this.headerClick(column)}>
                          ${headerName(column)}
                          <span class="direction" aria-hidden="true"
                            >${this.arrow(column)}</span
                          >
                        </button>`
                  }
                  <span
                    class=${classes(
                      "resizer",
                      this.resizing === column.field && "active",
                    )}
                    title="Drag to resize, double-click to fit to data"
                    aria-hidden="true"
                    @mousedown=${(event: MouseEvent) =>
                      this.resizeStart(
                        event,
                        column,
                        widths[columnAt(table, column)],
                      )}
                    @click=${(event: MouseEvent) => event.stopPropagation()}
                    @dblclick=${() => this.fitColumns(column.field)}></span>
                </th>
              `,
            )}
            <th class="filler" aria-hidden="true"></th>
          </tr>
        </thead>
        <tbody>
          ${
            rows.length
              ? rows.map(
                  (index) => html`
                    <tr>
                      ${table.columns.map(
                        (column) => html`
                          <td
                            class=${classes(
                              column.isKey && "key",
                              this.isFitted(column) && "fitted",
                              this.isSelected(index, column) && "selected",
                              canDrill(table, index, column) && "drillable",
                            )}
                            aria-selected=${this.isSelected(index, column)}
                            data-vscode-context=${columnContext(
                              column,
                              resultRow(table, index),
                              canDrill(table, index, column),
                            )}
                            @mousedown=${(event: MouseEvent) =>
                              this.cellDown(event, index, column)}
                            @click=${(event: MouseEvent) =>
                              this.cellClick(event, table, index, column)}
                            @mouseenter=${(event: MouseEvent) =>
                              this.cellEnter(event, index, column)}>
                            ${this.renderCell(
                              table,
                              index,
                              column,
                              widths[columnAt(table, column)],
                            )}
                          </td>
                        `,
                      )}
                      <td class="filler" aria-hidden="true"></td>
                    </tr>
                  `,
                )
              : this.renderNoResults(table.columns.length + 1)
          }
        </tbody>
      </table>
    `;
  }

  // The table's outline, before there is a result or when there is none.
  private renderOutline(message: string) {
    return html`
      <table class="outline">
        <thead>
          <tr>
            <th>#</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${this.renderNoResults(2, message)}
        </tbody>
      </table>
    `;
  }

  private renderNoResults(span: number, message = "No results to show") {
    return html`
      <tr class="no-results">
        <td class="empty" colspan=${span}>${message}</td>
      </tr>
    `;
  }

  private renderNotice() {
    const result = this.explorer.result;
    switch (result.kind) {
      case "error":
        return message(result.message, "error");
      case "expired":
        return html`<div class="notice warning expired" role="alert">
          <span .textContent=${result.message}></span>
          <button @click=${() => this.post({ command: "rerun" })}>
            Run again
          </button>
        </div>`;
      case "text":
        return message(result.text);
      case "table": {
        const { rows, total, warnings, truncated, truncatedBy, page } =
          result.table;
        const notes = [...warnings];
        const why = truncatedBy ? ` ${truncatedBy}` : "";
        if (page) {
          // Every row q holds can be paged to; only a cut leaves some out.
          // A value drilled into is whole; bounds, as a plot drill's, keep
          // rows of the part kept, so it can't say which of all rows they are.
          const path = this.explorer.path;
          const drilled = path.some((step) => "row" in step);
          const bounded = path.some((step) => "bounds" in step);
          if (truncated && !drilled && total > page.count) {
            notes.push(
              bounded
                ? `The query's ${total.toLocaleString()} rows were cut to fit the cache, so these are the rows in range among the part kept.`
                : `Showing the first ${page.count.toLocaleString()} of ${total.toLocaleString()} rows.`,
            );
          }
        } else if (truncated && total <= rows.length) {
          notes.push(
            `Showing the first ${rows.length.toLocaleString()} rows.${why}`,
          );
        } else if (total > rows.length) {
          notes.push(
            `Showing the first ${rows.length.toLocaleString()} of ${total.toLocaleString()} rows.${why}`,
          );
        }
        return notes.length ? message(notes.join("\n"), "warning") : nothing;
      }
      default:
        return nothing;
    }
  }

  private renderBody() {
    const result = this.explorer.result;
    switch (result.kind) {
      case "table":
        return this.renderTable(result.table);
      // The notice above says why there is nothing to show
      case "text":
      case "error":
      case "expired":
        return nothing;
      case "running":
        return this.renderOutline(
          `Running on ${this.explorer.connLabel ?? "the connection"}…`,
        );
      default:
        return this.renderOutline("No results to show");
    }
  }

  protected render() {
    const table = this.table;
    const type = this.plotType;
    const drawn =
      isDrawnType(type) && this.explorer.result.kind === "table"
        ? type
        : undefined;
    return html`
      ${this.renderBar()} ${this.renderCrumbs()}
      ${table && !drawn ? this.renderPager(table) : nothing}
      ${this.renderNotice()}
      ${
        drawn
          ? this.renderPlot(drawn)
          : html`<div
              class=${classes(
                "grid",
                this.loadingPage !== undefined && "loading",
              )}>
              ${this.renderBody()}
            </div>`
      }
    `;
  }
}

// What of a plot is under the mouse: a heatmap's cell
interface PlotHit {
  x: number;
  y?: number;
}

// What a breadcrumb says of a step: the cell drilled into, the plot type, or
// the bounds of a plot drill, short
function crumbLabel(step: PathStep) {
  if ("plotType" in step) {
    return PLOT_TYPES.find((plot) => plot.type === step.plotType)?.label ?? "";
  }
  if ("bounds" in step) {
    return step.bounds
      .map(
        (bound) =>
          `${bound.column} ${rangeLabel(bound.minimum, bound.maximum)}`,
      )
      .join(" · ");
  }
  return `row ${step.row} · ${step.field}`;
}

// A breadcrumb's tooltip: a plot drill's bounds in full
function crumbTitle(step?: PathStep) {
  if (!step || !("bounds" in step)) return undefined;
  return step.bounds
    .map(
      (bound) =>
        `${bound.column} ${binLabel(bound.minimum)} to ${binLabel(bound.maximum)}`,
    )
    .join("\n");
}

const IS_MAC = navigator.userAgent.includes("Mac");

// A run's length: ms under a second, then seconds to one decimal place.
// q times a run in whole ms, so 0 is anything under one.
function duration(ms: number) {
  if (ms < 1) return "under 1 ms";
  return ms < 1000
    ? `${Math.round(ms)} ms`
    : `${(ms / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} s`;
}

// Chevrons drawn as lines in the text's colour, 16 units square
const PREVIOUS = "M10 3.5 5.5 8l4.5 4.5";
const NEXT = "M6 3.5 10.5 8 6 12.5";
const FIRST = "M8.5 3.5 4 8l4.5 4.5M13 3.5 8.5 8l4.5 4.5";
const LAST = "M3 3.5 7.5 8 3 12.5M7.5 3.5 12 8l-4.5 4.5";

function icon(path: string) {
  return html`<svg viewBox="0 0 16 16" aria-hidden="true">
    <path
      d=${path}
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round" />
  </svg>`;
}

interface Cell {
  row: number;
  field: string;
}

// A value in a copied block of tab-separated rows: quoted, with its own
// quotes doubled, only when it holds a tab or line break.
function gridField(value: string) {
  return /[\t\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

// A copied block as an HTML table, every value a plain cell, a blank one
// left empty. A value's line breaks are kept as <br>, which Excel would take
// for a new row but for mso-data-placement.
function htmlTable(grid: (string | undefined)[][]) {
  const escape = (value: string) =>
    value.replace(
      /[&<>"]/g,
      (char) =>
        ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!,
    );
  const lines = (value: string) =>
    value.replace(/\r?\n/g, '<br style="mso-data-placement:same-cell">');
  const rows = grid
    .map(
      (line) =>
        `<tr>${line
          .map((value) => `<td>${lines(escape(value ?? ""))}</td>`)
          .join("")}</tr>`,
    )
    .join("");
  return `<meta charset="utf-8"><table><tbody>${rows}</tbody></table>`;
}

// A corner of a block: a cell, or a column's header when `row` is absent
interface Point {
  row?: number;
  field: string;
}

// A row number cannot hold a tab, so it separates the two parts of the key
function cellKey(cell: Cell) {
  return `${cell.row}\t${cell.field}`;
}

function parseKey(key: string): Cell {
  const at = key.indexOf("\t");
  return { row: Number(key.slice(0, at)), field: key.slice(at + 1) };
}

function ordered(a: number, b: number): [number, number] {
  return a <= b ? [a, b] : [b, a];
}

// Whether the focus is in the query bar or the page box, whose own copy and
// keys are left alone
function inTextField() {
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return (
    active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement
  );
}

interface SortState {
  field: string;
  direction: SortDirection;
}

const collator = new Intl.Collator(undefined, { numeric: true });

// For a column the result gave no order for: numbers by value, anything else
// as text, numbers before text and blanks last.
function compareOrder(table: ExplorerTable, field: string): number[] {
  const keys = table.rows.map((row) => {
    const text = row[field] ?? "";
    const number = text.trim() === "" ? NaN : Number(text);
    return { text, number };
  });
  return keys
    .map((_, index) => index)
    .sort((a, b) => {
      const x = keys[a];
      const y = keys[b];
      const xNum = !Number.isNaN(x.number);
      const yNum = !Number.isNaN(y.number);
      if (xNum && yNum) return x.number - y.number || a - b;
      if (xNum !== yNum) return xNum ? -1 : 1;
      if (!x.text !== !y.text) return x.text ? -1 : 1;
      return collator.compare(x.text, y.text) || a - b;
    });
}

// Descending from ascending, with equal values kept in the order they came
// in, as q's xdesc keeps them: the runs of equal values reversed, each run's
// rows in their ascending order. Values are equal when q formats them alike.
function stableDescending(
  table: ExplorerTable,
  field: string,
  ascending: number[],
): number[] {
  const order: number[] = [];
  let end = ascending.length;
  while (end > 0) {
    const value = table.rows[ascending[end - 1]]?.[field];
    let start = end - 1;
    while (start > 0 && table.rows[ascending[start - 1]]?.[field] === value) {
      start--;
    }
    for (let i = start; i < end; i++) order.push(ascending[i]);
    end = start;
  }
  return order;
}

// A value the column cuts off shows whole in its tooltip
function cutOff(value: string | undefined, chars: number) {
  return value && longestLine(value) > chars ? value : undefined;
}

// Under a column's name: its type, with its attribute in brackets as the
// KDB Results view shows it, and whether it is a key, e.g. `symbols (g) · key`
function typeLine(column: ExplorerColumn) {
  return [column.type, column.isKey && "key"].filter(Boolean).join(" · ");
}

function longestLine(text: string) {
  let longest = 0;
  for (const line of text.split("\n")) {
    longest = Math.max(longest, line.length);
  }
  return longest;
}

// A column's header width in characters: its name, with room for the sort
// arrow, and its type line, which no column is narrower than
function headerChars(column: ExplorerColumn) {
  return Math.max(
    column.name.length + HEADER_EXTRA_CHARS,
    // The type line is drawn smaller
    Math.ceil(typeLine(column).length * 0.85),
  );
}

function columnAt(table: ExplorerTable, column: ExplorerColumn) {
  return table.columns.indexOf(column);
}

// What a right-click on the column hands its context-menu commands
function columnContext(
  column: ExplorerColumn,
  row?: number,
  drillable = false,
) {
  const context: ExplorerColumnContext = {
    webviewSection: "explorerColumn",
    preventDefaultContextMenuItems: true,
    field: column.field,
    row,
    drillable,
  };
  return JSON.stringify(context);
}

// The `#` column of row numbers: positions in the result, not a q column,
// so not sorted
function isRowNumbers(column: ExplorerColumn) {
  return column.name === "#";
}

// A column's name, and its type below it, as its header shows them
function headerName(column: ExplorerColumn) {
  return html`<span>
    <span class="name" .textContent=${column.name}></span>
    ${typeLine(column) ? html`<span class="type">${typeLine(column)}</span>` : nothing}
  </span>`;
}

// The position in the result of row `index` of the table: on a page of a
// result kept on q, the page's own rows count from 0
function resultRow(table: ExplorerTable, index: number) {
  return table.page?.rowIds[index] ?? index;
}

// A cell of a column of nested values, unless it is empty
function canDrill(table: ExplorerTable, row: number, column: ExplorerColumn) {
  return column.drillable && !!table.rows[row]?.[column.field];
}

// A message above the table, as notebook outputs show errors: several lines,
// such as an error's code excerpt and caret, in a <pre> so they stay aligned;
// one line in a paragraph that wraps. Set as text, so nothing around it in the
// template is drawn with it.
function message(text: string, kind?: "error" | "warning") {
  const role = kind === "error" ? "alert" : undefined;
  const lines = text.replace(/\n+$/, "");
  return lines.includes("\n")
    ? html`<pre
        class=${classes("notice", kind ?? false)}
        role=${ifDefined(role)}
        .textContent=${lines}></pre>`
    : html`<p
        class=${classes("notice", kind ?? false)}
        role=${ifDefined(role)}
        .textContent=${lines}></p>`;
}

function count(n: number, noun: string) {
  return `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
}

function classes(...names: (string | false)[]) {
  return names.filter(Boolean).join(" ");
}

declare global {
  interface HTMLElementTagNameMap {
    "kdb-data-explorer-view": KdbDataExplorerView;
  }
}

/* c8 ignore stop */
