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

/* eslint @typescript-eslint/no-explicit-any: 0 */

import * as assert from "assert";
import * as sinon from "sinon";
import * as vscode from "vscode";

import {
  ExplorerPlot,
  ExplorerState,
  ExplorerViewState,
} from "../../../src/models/dataExplorer";
import { DataExplorerPanel } from "../../../src/panels/dataExplorer";

const extensionUri = vscode.Uri.file("/ext");

function state(more: Partial<ExplorerState> = {}): ExplorerState {
  return {
    query: "t",
    language: "q",
    connLabel: "conn",
    path: [],
    result: { kind: "running" },
    ...more,
  };
}

const VIEW: ExplorerViewState = {
  sort: { field: "a", direction: "ascending" },
  page: 0,
  pages: 1,
  selectedCount: 0,
  selected: [],
  fitted: [],
};

// A webview panel that records what the tab sends it, and lets a test send
// what its page would
interface FakePanel {
  panel: any;
  posted: any[];
  receive: (message: any) => void;
  dispose: () => void;
}

describe("DataExplorerPanel", () => {
  let panels: FakePanel[];
  let create: sinon.SinonStub;

  function fakePanel(): FakePanel {
    const posted: any[] = [];
    let onMessage: (message: any) => void = () => undefined;
    let onDispose: () => void = () => undefined;
    const panel = {
      title: "",
      iconPath: undefined,
      reveal: sinon.stub(),
      onDidDispose: (callback: () => void) => {
        onDispose = callback;
        return { dispose: () => undefined };
      },
      webview: {
        html: "",
        cspSource: "vscode-resource:",
        asWebviewUri: (uri: vscode.Uri) => uri,
        postMessage: (message: any) => {
          posted.push(message);
          return Promise.resolve(true);
        },
        onDidReceiveMessage: (callback: (message: any) => void) => {
          onMessage = callback;
          return { dispose: () => undefined };
        },
      },
    };
    return {
      panel,
      posted,
      receive: (message) => onMessage(message),
      dispose: () => onDispose(),
    };
  }

  beforeEach(() => {
    panels = [];
    create = sinon.stub(vscode.window, "createWebviewPanel").callsFake(() => {
      const fake = fakePanel();
      panels.push(fake);
      return fake.panel;
    });
  });

  afterEach(() => {
    // Closes the tab, so the next test opens its own
    panels.forEach((fake) => fake.dispose());
    sinon.restore();
  });

  // Opens the tab with `shown`, and has its page say it is ready
  function openReady(shown = state(), handlers = {}) {
    const setResult = DataExplorerPanel.show(extensionUri, shown, handlers);
    const fake = panels[panels.length - 1];
    fake.receive({ command: "ready" });
    return { fake, setResult };
  }

  describe("page", () => {
    it("asks the handler for the page the webview wants", () => {
      const page = sinon.stub();
      const { fake } = openReady(state(), { page });
      fake.receive({ command: "page", page: 3 });
      sinon.assert.calledOnceWithExactly(page, 3);
    });

    it("ignores a page that isn't a row of pages", () => {
      const page = sinon.stub();
      const { fake } = openReady(state(), { page });
      for (const bad of [-1, 1.5, "2", undefined]) {
        fake.receive({ command: "page", page: bad });
      }
      sinon.assert.notCalled(page);
    });
  });

  describe("sort", () => {
    it("asks the handler to sort a kept result, or take the sort off", () => {
      const sort = sinon.stub();
      const { fake } = openReady(state(), { sort });
      fake.receive({ command: "sort", field: "a", direction: "descending" });
      fake.receive({ command: "sort", field: "a" });
      sinon.assert.calledWith(sort.firstCall, "a", "descending");
      sinon.assert.calledWith(sort.secondCall, "a", undefined);
    });

    it("ignores a sort that isn't a column and a direction", () => {
      const sort = sinon.stub();
      const { fake } = openReady(state(), { sort });
      fake.receive({ command: "sort", field: 1, direction: "ascending" });
      fake.receive({ command: "sort", field: "a", direction: "up" });
      sinon.assert.notCalled(sort);
    });
  });

  describe("rerun and closed", () => {
    it("asks the handler to run the query again", () => {
      const rerun = sinon.stub();
      const { fake } = openReady(state(), { rerun });
      fake.receive({ command: "rerun" });
      sinon.assert.calledOnce(rerun);
    });

    it("tells the last handlers when the tab closes", () => {
      const first = sinon.stub();
      const last = sinon.stub();
      const { fake } = openReady(state(), { closed: first });
      DataExplorerPanel.show(extensionUri, state({ query: "u" }), {
        closed: last,
      });
      fake.dispose();
      sinon.assert.notCalled(first);
      sinon.assert.calledOnce(last);
    });
  });

  describe("tabId", () => {
    const GUID =
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

    it("is undefined with no tab open", () => {
      assert.strictEqual(DataExplorerPanel.tabId(), undefined);
    });

    it("is a GUID, kept by the tab for every query it shows", () => {
      openReady();
      const id = DataExplorerPanel.tabId();
      assert.match(`${id}`, GUID);
      DataExplorerPanel.show(extensionUri, state({ query: "u" }));
      assert.strictEqual(DataExplorerPanel.tabId(), id);
    });

    it("is new for a new tab, and gone when the tab closes", () => {
      const { fake } = openReady();
      const first = DataExplorerPanel.tabId();
      fake.dispose();
      assert.strictEqual(DataExplorerPanel.tabId(), undefined);
      openReady();
      assert.notStrictEqual(DataExplorerPanel.tabId(), first);
    });
  });

  describe("show", () => {
    it("sends when the query ran with its result", () => {
      const { fake, setResult } = openReady();
      const ran = { ms: 12, at: 1765367220000, cached: true };
      assert.strictEqual(setResult({ kind: "text", text: "1" }, ran), true);
      assert.deepStrictEqual(
        fake.posted[fake.posted.length - 1].state.ran,
        ran,
      );
    });

    it("opens one tab beside the editor, keeping the editor's focus", () => {
      DataExplorerPanel.show(extensionUri, state());
      sinon.assert.calledOnce(create);
      const [viewType, title, options, webviewOptions] = create.firstCall.args;
      assert.strictEqual(viewType, "kdb.dataExplorer");
      assert.strictEqual(title, "Data Explorer");
      assert.deepStrictEqual(options, {
        viewColumn: vscode.ViewColumn.Beside,
        preserveFocus: true,
      });
      assert.strictEqual(webviewOptions.enableScripts, true);
      assert.strictEqual(webviewOptions.retainContextWhenHidden, true);
    });

    it("loads only the bundle, with a nonce", () => {
      DataExplorerPanel.show(extensionUri, state());
      const html: string = panels[0].panel.webview.html;
      const nonce = /script-src 'nonce-([^']+)'/.exec(html)?.[1];
      assert.ok(nonce, html);
      assert.match(html, /default-src 'none'/);
      assert.ok(html.includes(`nonce="${nonce}" src=`), html);
      assert.match(html, /webview\.js/);
      assert.match(html, /<kdb-data-explorer-view>/);
    });

    it("lets a plot in only as a data URL", () => {
      DataExplorerPanel.show(extensionUri, state());
      const html: string = panels[0].panel.webview.html;
      assert.match(html, /img-src data:[;"]/);
    });

    it("waits for the page to be ready before sending the state", () => {
      const shown = state();
      DataExplorerPanel.show(extensionUri, shown);
      assert.deepStrictEqual(panels[0].posted, []);
      panels[0].receive({ command: "ready" });
      assert.deepStrictEqual(panels[0].posted, [
        { command: "state", state: shown },
      ]);
    });

    it("sends the state again when the page is ready again", () => {
      const { fake } = openReady();
      fake.receive({ command: "ready" });
      assert.strictEqual(fake.posted.length, 2);
    });

    it("reuses the open tab for the next query, keeping the editor's focus", () => {
      const { fake } = openReady();
      const next = state({ query: "select from trade" });
      DataExplorerPanel.show(extensionUri, next);
      sinon.assert.calledOnce(create);
      sinon.assert.calledWith(fake.panel.reveal, undefined, true);
      // Opened as Data Explorer, and not renamed after the query
      sinon.assert.calledWith(create, sinon.match.any, "Data Explorer");
      assert.strictEqual(fake.panel.title, "");
      assert.deepStrictEqual(fake.posted.at(-1), {
        command: "state",
        state: next,
      });
    });

    it("opens a new tab once the last was closed", () => {
      openReady();
      panels[0].dispose();
      DataExplorerPanel.show(extensionUri, state());
      sinon.assert.calledTwice(create);
    });

    it("sets the query's result", () => {
      const { fake, setResult } = openReady();
      setResult({ kind: "text", text: "1" });
      assert.deepStrictEqual(fake.posted.at(-1).state.result, {
        kind: "text",
        text: "1",
      });
    });

    it("drops a result that comes in after a newer query was shown", () => {
      const { fake, setResult } = openReady();
      const next = state({ query: "u" });
      DataExplorerPanel.show(extensionUri, next);
      const posts = fake.posted.length;
      setResult({ kind: "text", text: "late" });
      assert.strictEqual(fake.posted.length, posts);
      assert.strictEqual(DataExplorerPanel.snapshot()?.state, next);
    });

    it("drops a result that comes in after the tab was closed", () => {
      const { fake, setResult } = openReady();
      fake.dispose();
      const posts = fake.posted.length;
      setResult({ kind: "text", text: "late" });
      assert.strictEqual(fake.posted.length, posts);
    });
  });

  describe("messages from the page", () => {
    it("drills with the handler of the query shown", () => {
      const drill = sinon.stub();
      const { fake } = openReady(state(), { drill });
      fake.receive({ command: "drill", path: [{ row: 1, field: "a" }] });
      sinon.assert.calledWith(drill, [{ row: 1, field: "a" }]);
    });

    it("ignores a drill whose path is not rows and fields", () => {
      const drill = sinon.stub();
      const { fake } = openReady(state(), { drill });
      fake.receive({
        command: "drill",
        path: [{ row: "1;exit 0", field: "a" }],
      });
      fake.receive({ command: "drill", path: "0" });
      sinon.assert.notCalled(drill);
    });

    it("drills down plot types and bounds too", () => {
      const drill = sinon.stub();
      const { fake } = openReady(state(), { drill });
      const path = [
        { plotType: "heatmap" },
        { bounds: [{ column: "a", minimum: 0, maximum: "1" }] },
      ];
      fake.receive({ command: "drill", path });
      sinon.assert.calledOnceWithExactly(drill, path);
    });

    it("ignores a drill into a plot type or bounds it hasn't", () => {
      const drill = sinon.stub();
      const { fake } = openReady(state(), { drill });
      fake.receive({ command: "drill", path: [{ plotType: "pie" }] });
      fake.receive({ command: "drill", path: [{ bounds: [] }] });
      fake.receive({
        command: "drill",
        path: [{ bounds: [{ column: "a", minimum: {}, maximum: 1 }] }],
      });
      fake.receive({ command: "drill", path: ["heatmap", 1] });
      sinon.assert.notCalled(drill);
    });

    describe("plots", () => {
      it("changes the plot type, to one it has", () => {
        const plotType = sinon.stub();
        const { fake } = openReady(state(), { plotType });
        fake.receive({ command: "plotType", plotType: "heatmap" });
        fake.receive({ command: "plotType", plotType: "table" });
        fake.receive({ command: "plotType", plotType: "pie" });
        fake.receive({ command: "plotType" });
        assert.deepStrictEqual(
          plotType.getCalls().map((call) => call.args),
          [["heatmap"], ["table"]],
        );
      });

      it("keeps and draws a drawn plot's settings, passed on as they came", () => {
        const plotSettings = sinon.stub();
        const plot = sinon.stub();
        const { fake } = openReady(state(), { plotSettings, plot });
        const settings = { x: { column: "a" }, anything: 1 };
        fake.receive({
          command: "plotSettings",
          plotType: "heatmap",
          settings,
        });
        fake.receive({ command: "plot", plotType: "heatmap", settings });
        sinon.assert.calledOnceWithExactly(plotSettings, "heatmap", settings);
        sinon.assert.calledOnceWithExactly(plot, "heatmap", settings);
      });

      it("ignores settings for the table, or a plot type it hasn't", () => {
        const plotSettings = sinon.stub();
        const plot = sinon.stub();
        const { fake } = openReady(state(), { plotSettings, plot });
        for (const plotType of ["table", "pie", undefined]) {
          fake.receive({ command: "plotSettings", plotType, settings: {} });
          fake.receive({ command: "plot", plotType, settings: {} });
        }
        sinon.assert.notCalled(plotSettings);
        sinon.assert.notCalled(plot);
      });

      it("drills into a cell by whole bins, y left out for a whole axis", () => {
        const plotDrill = sinon.stub();
        const { fake } = openReady(state(), { plotDrill });
        fake.receive({ command: "plotDrill", x: 2, y: 3 });
        fake.receive({ command: "plotDrill", x: 0 });
        assert.deepStrictEqual(
          plotDrill.getCalls().map((call) => call.args),
          [
            [2, 3],
            [0, undefined],
          ],
        );
      });

      it("ignores a drill into bins that aren't whole numbers", () => {
        const plotDrill = sinon.stub();
        const { fake } = openReady(state(), { plotDrill });
        for (const [x, y] of [
          [1.5, 0],
          [0, 0.5],
          ["1", 0],
          [undefined, 0],
          [0, "1;exit 0"],
        ]) {
          fake.receive({ command: "plotDrill", x, y });
        }
        sinon.assert.notCalled(plotDrill);
      });

      it("passes on the space the page has, for the handler to check", () => {
        const plotSize = sinon.stub();
        const { fake } = openReady(state(), { plotSize });
        const size = { width: 800, height: 400, scale: 2 };
        fake.receive({ command: "plotSize", size });
        sinon.assert.calledOnceWithExactly(plotSize, size);
      });
    });

    it("puts the text of the page's Copy on the clipboard", async () => {
      // VS Code's clipboard can't be stubbed: the real one, put back after
      const before = await vscode.env.clipboard.readText();
      try {
        await vscode.env.clipboard.writeText("before");
        const { fake } = openReady(state());
        fake.receive({ command: "copy", text: 3 });
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.strictEqual(await vscode.env.clipboard.readText(), "before");
        fake.receive({ command: "copy", text: "a\tb" });
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.strictEqual(await vscode.env.clipboard.readText(), "a\tb");
      } finally {
        await vscode.env.clipboard.writeText(before);
      }
    });

    it("runs the query bar's text with the handler of the query shown", () => {
      const run = sinon.stub();
      const { fake } = openReady(state(), { run });
      fake.receive({ command: "run", query: "til 3" });
      sinon.assert.calledWith(run, "til 3");
    });

    it("ignores a run with no text", () => {
      const run = sinon.stub();
      const { fake } = openReady(state(), { run });
      fake.receive({ command: "run", query: 3 });
      fake.receive({ command: "run" });
      sinon.assert.notCalled(run);
    });

    it("uses the handlers of the newest query", () => {
      const first = sinon.stub();
      const second = sinon.stub();
      const { fake } = openReady(state(), { run: first });
      DataExplorerPanel.show(extensionUri, state({ query: "u" }), {
        run: second,
      });
      fake.receive({ command: "run", query: "x" });
      sinon.assert.notCalled(first);
      sinon.assert.calledWith(second, "x");
    });

    it("keeps what the page says the table shows", () => {
      const shown = state();
      const { fake } = openReady(shown);
      fake.receive({ command: "view", view: VIEW });
      assert.deepStrictEqual(DataExplorerPanel.snapshot(), {
        state: shown,
        view: VIEW,
      });
    });

    it("forgets the view when another query is shown", () => {
      const { fake } = openReady();
      fake.receive({ command: "view", view: VIEW });
      DataExplorerPanel.show(extensionUri, state({ query: "u" }));
      assert.strictEqual(DataExplorerPanel.snapshot()?.view, undefined);
    });
  });

  describe("snapshot", () => {
    it("is undefined with no tab open", () => {
      assert.strictEqual(DataExplorerPanel.snapshot(), undefined);
    });

    it("is undefined once the tab is closed", () => {
      openReady();
      panels[0].dispose();
      assert.strictEqual(DataExplorerPanel.snapshot(), undefined);
    });

    it("holds the result once it is set", () => {
      const { setResult } = openReady();
      setResult({ kind: "empty" });
      assert.deepStrictEqual(DataExplorerPanel.snapshot()?.state.result, {
        kind: "empty",
      });
    });
  });

  describe("setPlot and keepPlot", () => {
    const plot: ExplorerPlot = {
      settings: {
        heatmap: {
          x: { column: "a", scale: "linear", bins: 10 },
          y: { column: "b", scale: "log", bins: 20 },
          gradient: "linear",
        },
      },
      result: { kind: "running" },
    };

    it("sends the plot to the tab with the state, and keeps it", () => {
      const { fake } = openReady();
      fake.posted.length = 0;
      DataExplorerPanel.setPlot(plot);
      assert.strictEqual(fake.posted.length, 1);
      assert.strictEqual(fake.posted[0].command, "state");
      assert.deepStrictEqual(fake.posted[0].state.plot, plot);
      assert.deepStrictEqual(DataExplorerPanel.snapshot()?.state.plot, plot);
    });

    it("keeps the form's settings without sending them back", () => {
      const { fake } = openReady();
      fake.posted.length = 0;
      DataExplorerPanel.keepPlot(plot);
      assert.deepStrictEqual(fake.posted, []);
      assert.deepStrictEqual(DataExplorerPanel.snapshot()?.state.plot, plot);
    });

    it("does nothing with no tab open", () => {
      DataExplorerPanel.setPlot(plot);
      DataExplorerPanel.keepPlot(plot);
      assert.strictEqual(DataExplorerPanel.snapshot(), undefined);
    });
  });

  describe("drillInto", () => {
    it("drills a step further down the path shown", () => {
      const drill = sinon.stub();
      openReady(state({ path: [{ row: 0, field: "a" }] }), { drill });
      DataExplorerPanel.drillInto({ row: 2, field: "b" });
      sinon.assert.calledWith(drill, [
        { row: 0, field: "a" },
        { row: 2, field: "b" },
      ]);
    });

    it("does nothing with no tab open", () => {
      assert.doesNotThrow(() =>
        DataExplorerPanel.drillInto({ row: 0, field: "a" }),
      );
    });
  });

  describe("send", () => {
    it("sends to a ready tab", () => {
      const { fake } = openReady();
      DataExplorerPanel.send({ command: "resetColumnWidths" });
      assert.deepStrictEqual(fake.posted.at(-1), {
        command: "resetColumnWidths",
      });
    });

    it("sends nothing to a tab whose page is not ready", () => {
      DataExplorerPanel.show(extensionUri, state());
      DataExplorerPanel.send({ command: "fitColumns" });
      assert.deepStrictEqual(panels[0].posted, []);
    });
  });

  describe("sort", () => {
    it("asks the page to sort, and resolves with what it then shows", async () => {
      const shown = state();
      const { fake } = openReady(shown);
      const sorted = DataExplorerPanel.sort("a", "ascending", shown);
      assert.deepStrictEqual(fake.posted.at(-1), {
        command: "sort",
        field: "a",
        direction: "ascending",
      });
      sinon.assert.calledWith(fake.panel.reveal, undefined, true);
      fake.receive({ command: "view", view: VIEW });
      assert.deepStrictEqual(await sorted, { state: shown, view: VIEW });
    });

    it("is undefined when the tab shows another query", async () => {
      const { fake } = openReady();
      const posts = fake.posted.length;
      assert.strictEqual(
        await DataExplorerPanel.sort("a", "ascending", state()),
        undefined,
      );
      assert.strictEqual(fake.posted.length, posts);
    });

    it("is undefined when another query replaces the table meanwhile", async () => {
      const shown = state();
      const { fake } = openReady(shown);
      const sorted = DataExplorerPanel.sort("a", "descending", shown);
      DataExplorerPanel.show(extensionUri, state({ query: "u" }));
      fake.receive({ command: "view", view: VIEW });
      assert.strictEqual(await sorted, undefined);
    });

    it("is undefined with no tab, or one not ready", async () => {
      const shown = state();
      assert.strictEqual(
        await DataExplorerPanel.sort("a", undefined, shown),
        undefined,
      );
      DataExplorerPanel.show(extensionUri, shown);
      assert.strictEqual(
        await DataExplorerPanel.sort("a", undefined, shown),
        undefined,
      );
    });

    it("gives up when the page does not answer", async () => {
      const clock = sinon.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
      });
      const shown = state();
      openReady(shown);
      const sorted = DataExplorerPanel.sort("a", "ascending", shown);
      await clock.tickAsync(2000);
      assert.strictEqual(await sorted, undefined);
    });
  });
});
