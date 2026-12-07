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

import * as assert from "node:assert";
import * as path from "node:path";
import * as vscode from "vscode";

import { activate, assign, focus, keepSettings, scratch, until } from "./utils";
import { SERVER, kdb, start as startKdb } from "./utils/connection";
import { CONNECTION, start } from "./utils/insights";
import { PNG } from "./utils/insightsServer";
import { webview } from "./utils/webview";

const files = scratch("chart");
const IMAGE = `data:image/png;base64,${PNG}`;

const charts = () =>
  vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(
      (tab) =>
        tab.input instanceof vscode.TabInputCustom &&
        tab.input.viewType === "kdb.chartEditor",
    )
    .map((tab) => (tab.input as vscode.TabInputCustom).uri);

const plotted = (uri: vscode.Uri) =>
  vscode.workspace.textDocuments.find(
    (document) => document.uri.toString() === uri.toString(),
  );

async function discard(uri: vscode.Uri) {
  await vscode.commands.executeCommand(
    "vscode.openWith",
    uri,
    "kdb.chartEditor",
  );
  await vscode.commands.executeCommand(
    "workbench.action.revertAndCloseActiveEditor",
  );
}

async function plot(file: vscode.Uri) {
  const before = charts().map((uri) => uri.toString());
  await focus(file);
  await vscode.commands.executeCommand("kdb.execute.fileQuery");
  const opened = () => charts().find((uri) => !before.includes(uri.toString()));
  await until(() => !!opened(), "a chart to be opened");
  const uri = opened()!;
  await until(
    () => (plotted(uri)?.getText() ?? "").includes("charts"),
    "the chart to be drawn",
  );
  return { uri, plot: JSON.parse(plotted(uri)!.getText()) };
}

describe("The chart viewer", () => {
  let restore: (() => Promise<void>) | undefined;
  let first: vscode.Uri | undefined;

  before(async () => {
    await activate();
    await startKdb();
    await start();
    restore = keepSettings();
    files.write("local.q", '"PLOT"\n');
    files.write("insights.q", "showPlot[]\n");
    await assign("connectionMap", {
      [files.relative("local.q")]: SERVER.serverAlias,
      [files.relative("insights.q")]: CONNECTION,
    });
  });

  after(async () => {
    kdb.bytes = undefined;
    await vscode.commands.executeCommand("kdb.results.destination.terminal");
    for (const uri of charts()) {
      await discard(uri);
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    files.clear();
    await restore?.();
  });

  it("draws what a kdb+ query plotted for the results view", async () => {
    await vscode.commands.executeCommand("kdb.results.destination.view");
    kdb.bytes = [...Buffer.from(PNG, "base64")];

    const { uri, plot: drawn } = await plot(files.uri("local.q"));

    kdb.bytes = undefined;
    first = uri;
    assert.strictEqual(uri.scheme, "untitled");
    assert.match(path.basename(uri.path), /^plot-\d+\.plot$/);
    assert.strictEqual(path.basename(path.dirname(uri.path)), ".kx");
    assert.deepStrictEqual(drawn, { charts: [{ data: IMAGE }] });
  });

  it("draws what an Insights query plotted, whatever the destination", async () => {
    await vscode.commands.executeCommand("kdb.results.destination.terminal");

    const { uri, plot: drawn } = await plot(files.uri("insights.q"));

    assert.match(path.basename(uri.path), /^plot-\d+\.plot$/);
    assert.notStrictEqual(uri.toString(), first?.toString());
    assert.deepStrictEqual(drawn, { charts: [{ data: IMAGE }] });
  });

  it("opens a saved plot in the chart viewer", async () => {
    const saved = files.write(
      "saved.plot",
      JSON.stringify({ charts: [{ data: IMAGE }] }),
    );

    await vscode.commands.executeCommand("vscode.open", saved);

    await until(
      () => charts().some((uri) => uri.fsPath === saved.fsPath),
      "saved.plot to open in the chart viewer",
    );
  });

  it("shows every chart a plot holds as an image", async () => {
    const view = await webview("kdb-chart-view");
    try {
      await view.send(
        JSON.stringify({ charts: [{ data: IMAGE }, { data: IMAGE }] }),
      );

      const shown = await view.eval(async () => {
        await __until(() => {
          const images =
            __find("kdb-chart-view").shadowRoot.querySelectorAll("img");
          return (
            images.length === 2 &&
            [...images].every((image: any) => image.complete)
          );
        }, "the charts to be drawn");
        return [
          ...__find("kdb-chart-view").shadowRoot.querySelectorAll("img"),
        ].map((image: any) => ({
          src: image.getAttribute("src"),
          width: image.naturalWidth,
          height: image.naturalHeight,
        }));
      });

      assert.deepStrictEqual(shown, [
        { src: IMAGE, width: 10, height: 9 },
        { src: IMAGE, width: 10, height: 9 },
      ]);
    } finally {
      view.dispose();
    }
  });
});
