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

import { randomUUID } from "crypto";
import * as vscode from "vscode";

import {
  DrawnType,
  DrillStep,
  ExplorerHostMessage,
  ExplorerPlot,
  ExplorerResult,
  ExplorerRun,
  ExplorerState,
  ExplorerViewMessage,
  ExplorerViewState,
  isDrawnType,
  isPath,
  isPlotType,
  PathStep,
  PlotType,
  SortDirection,
} from "../models/dataExplorer";
import { getNonce } from "../utils/getNonce";
import { getIconPath } from "../utils/iconsUtils";
import { getUri } from "../utils/uriUtils";
import { webviewReset } from "../utils/webviewPage";

// One tab, so its title doesn't name the query
const TITLE = "Data Explorer";
// How long a change asked of the table waits for the webview to report it
const VIEW_WAIT_MS = 2000;

/** How the tab acts on what it shows, set by whoever shows it */
export interface ExplorerHandlers {
  /** Shows the value at the end of `path` into the query's result */
  drill?: (path: PathStep[]) => void;
  /** Shows the value as another plot type */
  plotType?: (type: PlotType) => void;
  /** Keeps a plot form's settings, as the user changes them */
  plotSettings?: (type: DrawnType, settings: unknown) => void;
  /** Draws a plot with the form's settings */
  plot?: (type: DrawnType, settings: unknown) => void;
  /** Drills into the plot's rows at x, y: a heatmap's cell */
  plotDrill?: (x: number, y?: number) => void;
  /** The space there is for a plot */
  plotSize?: (size: unknown) => void;
  /** Runs the query bar's text */
  run?: (query: string) => void;
  /** Shows page `page` (from 0) of a result kept on q */
  page?: (page: number) => void;
  /** Sorts a result kept on q, or takes its sort off with no direction */
  sort?: (field: string, direction?: SortDirection) => void;
  /** Runs the query again, its result kept on q having gone */
  rerun?: () => void;
  /** The tab has closed */
  closed?: () => void;
}

/**
 * The Data Explorer tab. There is one: opening it again brings the open tab
 * forward with the new query and its result.
 */
export class DataExplorerPanel {
  static readonly viewType = "kdb.dataExplorer";
  private static current: DataExplorerPanel | undefined;

  private readonly panel: vscode.WebviewPanel;
  // The tab's id, which keys its result in the q process's cache (kxda). The
  // tab keeps it for every query it shows; a new tab gets a new one.
  private readonly id = randomUUID();
  private readonly disposables: vscode.Disposable[] = [];
  private ready = false;
  private disposed = false;
  // Counts the queries shown, so a result that arrives after a newer query
  // was opened is dropped instead of replacing it.
  private run = 0;
  // Runs the query the tab shows again, drilled down `path`
  private drill?: (path: PathStep[]) => void;
  // The plot type, the plot forms and drills
  private plotType?: (type: PlotType) => void;
  private plotSettings?: (type: DrawnType, settings: unknown) => void;
  private plotNow?: (type: DrawnType, settings: unknown) => void;
  private plotDrill?: (x: number, y?: number) => void;
  private plotSize?: (size: unknown) => void;
  // Runs the query bar's text in place of the query the tab shows
  private runQuery?: (query: string) => void;
  // Shows another page of a result kept on q
  private showPage?: (page: number) => void;
  // Sorts a result kept on q
  private sortKept?: (field: string, direction?: SortDirection) => void;
  // Runs the query again when its kept result has gone
  private rerun?: () => void;
  // Told when the tab closes
  private closed?: () => void;
  // What the table shows, as the webview last reported it, and who waits for
  // its next report
  private view?: ExplorerViewState;
  private viewWaiters: ((view?: ExplorerViewState) => void)[] = [];

  /**
   * Shows `state` in the Data Explorer tab, opening it beside the editor if
   * there is none. `drill` is how the tab drills into this query's result,
   * and `run` how it runs the query bar's text. Returns a function that sets
   * the result of this query, and when it ran, and returns true, or does
   * nothing and returns false once another query has been opened.
   */
  static show(
    extensionUri: vscode.Uri,
    state: ExplorerState,
    handlers: ExplorerHandlers = {},
  ) {
    let current = DataExplorerPanel.current;
    if (current && !current.disposed) {
      current.update(state);
      // Keeps focus in the editor, so the next line can be sent straight away
      current.panel.reveal(undefined, true);
    } else {
      current = DataExplorerPanel.open(extensionUri, state);
      DataExplorerPanel.current = current;
    }
    current.drill = handlers.drill;
    current.plotType = handlers.plotType;
    current.plotSettings = handlers.plotSettings;
    current.plotNow = handlers.plot;
    current.plotDrill = handlers.plotDrill;
    current.plotSize = handlers.plotSize;
    current.runQuery = handlers.run;
    current.showPage = handlers.page;
    current.sortKept = handlers.sort;
    current.rerun = handlers.rerun;
    current.closed = handlers.closed;
    return current.resultSetter();
  }

  /** The open tab's id, which keys its cached result; undefined with no tab */
  static tabId(): string | undefined {
    const current = DataExplorerPanel.current;
    return current && !current.disposed ? current.id : undefined;
  }

  /** Shows the plots' settings and what was drawn in the open tab */
  static setPlot(plot: ExplorerPlot) {
    const current = DataExplorerPanel.current;
    if (current && !current.disposed) {
      current.state = { ...current.state, plot };
      current.post();
    }
  }

  /**
   * Keeps the plots' settings as the form shows them, without sending
   * them back to the form, which has them already
   */
  static keepPlot(plot: ExplorerPlot) {
    const current = DataExplorerPanel.current;
    if (current && !current.disposed) {
      current.state = { ...current.state, plot };
    }
  }

  /** Context menu: drills into a cell of the table the tab shows. */
  static drillInto(step: DrillStep) {
    const current = DataExplorerPanel.current;
    if (current && !current.disposed) {
      current.drill?.([...current.state.path, step]);
    }
  }

  private static open(extensionUri: vscode.Uri, state: ExplorerState) {
    const panel = vscode.window.createWebviewPanel(
      DataExplorerPanel.viewType,
      TITLE,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, "out")],
      },
    );
    return new DataExplorerPanel(panel, extensionUri, state);
  }

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    private state: ExplorerState,
  ) {
    this.panel = panel;
    this.panel.iconPath = getIconPath("tables.svg") as {
      light: vscode.Uri;
      dark: vscode.Uri;
    };
    this.panel.webview.html = this.getWebviewContent(extensionUri);
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (message: ExplorerViewMessage) => {
        if (message.command === "ready") {
          this.ready = true;
          this.post();
        } else if (message.command === "drill") {
          if (isPath(message.path)) this.drill?.(message.path);
        } else if (message.command === "plotType") {
          if (isPlotType(message.plotType)) this.plotType?.(message.plotType);
        } else if (message.command === "plotSettings") {
          if (isDrawnType(message.plotType)) {
            this.plotSettings?.(message.plotType, message.settings);
          }
        } else if (message.command === "plot") {
          if (isDrawnType(message.plotType)) {
            this.plotNow?.(message.plotType, message.settings);
          }
        } else if (message.command === "plotSize") {
          this.plotSize?.(message.size);
        } else if (message.command === "plotDrill") {
          if (
            Number.isInteger(message.x) &&
            (message.y === undefined || Number.isInteger(message.y))
          ) {
            this.plotDrill?.(message.x, message.y);
          }
        } else if (message.command === "run") {
          if (typeof message.query === "string") {
            this.runQuery?.(message.query);
          }
        } else if (message.command === "page") {
          if (Number.isSafeInteger(message.page) && message.page >= 0) {
            this.showPage?.(message.page);
          }
        } else if (message.command === "sort") {
          if (
            typeof message.field === "string" &&
            [undefined, "ascending", "descending"].includes(message.direction)
          ) {
            this.sortKept?.(message.field, message.direction);
          }
        } else if (message.command === "rerun") {
          this.rerun?.();
        } else if (message.command === "copy") {
          if (typeof message.text === "string") {
            vscode.env.clipboard.writeText(message.text);
          }
        } else if (message.command === "view") {
          this.view = message.view;
          this.answerWaiters(message.view);
        }
      },
      null,
      this.disposables,
    );
  }

  /**
   * The open tab's query, result and what its table shows, or undefined when
   * no Data Explorer tab is open.
   */
  static snapshot():
    { state: ExplorerState; view?: ExplorerViewState } | undefined {
    const current = DataExplorerPanel.current;
    if (!current || current.disposed) return undefined;
    return { state: current.state, view: current.view };
  }

  /**
   * Sorts the open tab's table, as clicking its header does, and resolves
   * with what the tab then shows; undefined when there is no tab, another
   * query replaced it, or it did not answer in time. A table kept on q is
   * sorted there, so its answer is waited for as long as q takes; any other
   * is sorted in the webview, which answers within VIEW_WAIT_MS.
   */
  static async sort(
    field: string,
    direction: SortDirection | undefined,
    expected: ExplorerState,
  ): Promise<{ state: ExplorerState; view: ExplorerViewState } | undefined> {
    const current = DataExplorerPanel.current;
    if (!current || current.disposed || !current.ready) return undefined;
    // Only the table the caller looked at: another query may have replaced it
    if (current.state !== expected) return undefined;
    const run = current.run;
    // A table kept on q, by a column it has, is sorted there: the tab gets a
    // new state of the same run, and the view is reported once it has it
    const kept =
      expected.result.kind === "table" &&
      !!expected.result.table.page &&
      expected.result.table.columns.some(
        // The `#` row numbers are not sorted
        (column) => column.field === field && column.name !== "#",
      );
    const next = () =>
      new Promise<ExplorerViewState | undefined>((resolve) =>
        current.viewWaiters.push(resolve),
      );
    let answered = next();
    current.panel.webview.postMessage({
      command: "sort",
      field,
      direction,
    } satisfies ExplorerHostMessage);
    current.panel.reveal(undefined, true);
    if (kept) {
      // Taken by another query, or closed, the wait ends with undefined. A
      // report from before q's page came, as of a selection, is passed over.
      let view = await answered;
      while (view && current.state === expected) {
        answered = next();
        view = await answered;
      }
      if (!view || current.run !== run) return undefined;
      return { state: current.state, view };
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), VIEW_WAIT_MS);
    });
    const view = await Promise.race([answered, late]).finally(() =>
      clearTimeout(timer),
    );
    if (!view || current.run !== run || current.disposed) return undefined;
    return { state: current.state, view };
  }

  /** Sends a message to the open Data Explorer tab, if there is one. */
  static send(message: ExplorerHostMessage) {
    const current = DataExplorerPanel.current;
    if (current && current.ready && !current.disposed) {
      current.panel.webview.postMessage(message);
    }
  }

  private update(state: ExplorerState) {
    this.run++;
    this.state = state;
    this.view = undefined;
    // What they waited to see has gone
    this.answerWaiters();
    this.post();
  }

  private answerWaiters(view?: ExplorerViewState) {
    const waiters = this.viewWaiters;
    this.viewWaiters = [];
    waiters.forEach((resolve) => resolve(view));
  }

  private resultSetter() {
    const run = this.run;
    return (result: ExplorerResult, ran?: ExplorerRun) => {
      if (run !== this.run || this.disposed) return false;
      this.state = { ...this.state, result, ran };
      this.post();
      return true;
    };
  }

  // Messages sent before the page's script listens are lost, so the state
  // waits for the page to say it is ready, and is sent again whenever it is.
  private post() {
    if (!this.ready || this.disposed) return;
    const message: ExplorerHostMessage = {
      command: "state",
      state: this.state,
    };
    this.panel.webview.postMessage(message);
  }

  private dispose() {
    this.disposed = true;
    this.answerWaiters();
    this.closed?.();
    if (DataExplorerPanel.current === this) {
      DataExplorerPanel.current = undefined;
    }
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }

  private getWebviewContent(extensionUri: vscode.Uri) {
    const webview = this.panel.webview;
    const nonce = getNonce();
    const script = getUri(webview, extensionUri, ["out", "webview.js"]);
    // Only the bundle runs. Styles may be inline: the reset, the components'
    // own, and the column widths the table sets on its elements.
    const csp = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      // A plot, a PNG sent as a data URL
      "img-src data:",
    ].join("; ");

    return /* html */ `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <meta http-equiv="Content-Security-Policy" content="${csp}" />
        ${webviewReset(nonce)}
        <script type="module" nonce="${nonce}" src="${script}"></script>
        <title>${TITLE}</title>
      </head>
      <body>
        <kdb-data-explorer-view></kdb-data-explorer-view>
      </body>
      </html>
    `;
  }
}
