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

import * as vscode from "vscode";

import {
  DrillStep,
  ExplorerHostMessage,
  ExplorerResult,
  ExplorerState,
  ExplorerViewMessage,
  ExplorerViewState,
  isDrillPath,
  SortDirection,
} from "../models/dataExplorer";
import { getNonce } from "../utils/getNonce";
import { getIconPath } from "../utils/iconsUtils";
import { getUri } from "../utils/uriUtils";
import { webviewReset } from "../utils/webviewPage";

const TITLE = "Data Explorer";
const TITLE_QUERY_LENGTH = 30;
// How long a change asked of the table waits for the webview to report it
const VIEW_WAIT_MS = 2000;

/** How the tab acts on what it shows, set by whoever shows it */
export interface ExplorerHandlers {
  /** Shows the value at the end of `path` into the query's result */
  drill?: (path: DrillStep[]) => void;
  /** Runs the query bar's text */
  run?: (query: string) => void;
}

/**
 * The Data Explorer tab. There is one: opening it again brings the open tab
 * forward with the new query and its result.
 */
export class DataExplorerPanel {
  static readonly viewType = "kdb.dataExplorer";
  private static current: DataExplorerPanel | undefined;

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private ready = false;
  private disposed = false;
  // Counts the queries shown, so a result that arrives after a newer query
  // was opened is dropped instead of replacing it.
  private run = 0;
  // Runs the query the tab shows again, drilled down `path`
  private drill?: (path: DrillStep[]) => void;
  // Runs the query bar's text in place of the query the tab shows
  private runQuery?: (query: string) => void;
  // What the table shows, as the webview last reported it, and who waits for
  // its next report
  private view?: ExplorerViewState;
  private viewWaiters: ((view: ExplorerViewState) => void)[] = [];

  /**
   * Shows `state` in the Data Explorer tab, opening it beside the editor if
   * there is none. `drill` is how the tab drills into this query's result,
   * and `run` how it runs the query bar's text. Returns a function that sets
   * the result of this query and returns true, or does nothing and returns
   * false once another query has been opened.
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
    current.runQuery = handlers.run;
    return current.resultSetter();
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
      titleFor(state.query),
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
          if (isDrillPath(message.path)) this.drill?.(message.path);
        } else if (message.command === "run") {
          if (typeof message.query === "string") {
            this.runQuery?.(message.query);
          }
        } else if (message.command === "view") {
          this.view = message.view;
          const waiters = this.viewWaiters;
          this.viewWaiters = [];
          waiters.forEach((resolve) => resolve(message.view));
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
   * with what the table then shows; undefined when there is no tab, or it
   * did not answer within VIEW_WAIT_MS.
   */
  static async sort(
    field: string,
    direction: SortDirection | undefined,
    expected: ExplorerState,
  ): Promise<ExplorerViewState | undefined> {
    const current = DataExplorerPanel.current;
    if (!current || current.disposed || !current.ready) return undefined;
    // Only the table the caller looked at: another query may have replaced it
    if (current.state !== expected) return undefined;
    const answered = new Promise<ExplorerViewState>((resolve) =>
      current.viewWaiters.push(resolve),
    );
    current.panel.webview.postMessage({
      command: "sort",
      field,
      direction,
    } satisfies ExplorerHostMessage);
    current.panel.reveal(undefined, true);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), VIEW_WAIT_MS);
    });
    const view = await Promise.race([answered, late]).finally(() =>
      clearTimeout(timer),
    );
    return current.state === expected ? view : undefined;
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
    this.panel.title = titleFor(state.query);
    this.post();
  }

  private resultSetter() {
    const run = this.run;
    return (result: ExplorerResult) => {
      if (run !== this.run || this.disposed) return false;
      this.state = { ...this.state, result };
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

// The tab names the query's first line.
export function titleFor(query: string) {
  const first = query.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (!first) return TITLE;
  const short =
    first.length > TITLE_QUERY_LENGTH
      ? `${first.slice(0, TITLE_QUERY_LENGTH - 1)}…`
      : first;
  return `${TITLE}: ${short}`;
}
