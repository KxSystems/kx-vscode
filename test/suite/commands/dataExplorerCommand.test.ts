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

import { InsightsConnection } from "../../../src/classes/insightsConnection";
import * as dataExplorerCommand from "../../../src/commands/dataExplorerCommand";
import * as workspaceCommand from "../../../src/commands/workspaceCommand";
import { ext } from "../../../src/extensionVariables";
import {
  ExplorerColumn,
  ExplorerResult,
  ExplorerState,
  ExplorerTable,
} from "../../../src/models/dataExplorer";
import { DataExplorerPanel } from "../../../src/panels/dataExplorer";
import { ConnectionManagementService } from "../../../src/services/connectionManagerService";
import * as notifications from "../../../src/utils/notifications";
import * as queryUtils from "../../../src/utils/queryUtils";

const DRILL_STEP =
  "{[d;i;c]$[.Q.qt d;(0!d)[i;c];99h=type d;$[c~`key;key[d] i;value[d] i];d i]}";

function column(field: string, more: Partial<ExplorerColumn> = {}) {
  return <ExplorerColumn>{
    field,
    name: field,
    isKey: false,
    numeric: false,
    drillable: false,
    ...more,
  };
}

// A q table of two columns, with the explorer's row numbers first
function table(more: Partial<ExplorerTable> = {}): ExplorerTable {
  return {
    columns: [
      column("index", { name: "#" }),
      column("a", { order: [1, 0] }),
      column("b", { order: [0, 1] }),
    ],
    rows: [
      { index: "0", a: "2", b: "x" },
      { index: "1", a: "1", b: "y" },
    ],
    total: 2,
    truncated: false,
    warnings: [],
    ...more,
  };
}

function shown(more: Partial<ExplorerState> = {}): ExplorerState {
  return {
    query: "t",
    language: "q",
    connLabel: "conn",
    path: [],
    result: { kind: "table", table: table() },
    ...more,
  };
}

// A structured q result, as a kdb connection returns one
function structured(columns: any[], count?: number) {
  return { columns, count, warnings: [] as unknown[] };
}

// Lets the work the tab's handlers start, without awaiting it, finish
async function settle() {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe("dataExplorerCommand", () => {
  afterEach(() => {
    sinon.restore();
  });

  describe("sortOfShown", () => {
    const { sortOfShown } = dataExplorerCommand;

    it("sorts the shown table by a column with xasc or xdesc", () => {
      assert.deepStrictEqual(sortOfShown(shown(), "`a xasc t"), {
        field: "a",
        direction: "ascending",
      });
      assert.deepStrictEqual(sortOfShown(shown(), "  `b xdesc t"), {
        field: "b",
        direction: "descending",
      });
    });

    it("compares the queries as q is sent them", () => {
      const state = shown({ query: "select from t;  / all of it" });
      assert.deepStrictEqual(sortOfShown(state, "`a xasc select from t"), {
        field: "a",
        direction: "ascending",
      });
    });

    it("runs a sort of another query in q", () => {
      assert.strictEqual(sortOfShown(shown(), "`a xasc u"), undefined);
    });

    it("runs a sort by a column the table does not have in q", () => {
      assert.strictEqual(sortOfShown(shown(), "`c xasc t"), undefined);
    });

    it("does not sort by the row numbers", () => {
      const state = shown({
        result: {
          kind: "table",
          table: table({
            columns: [column("index", { name: "#" }), column("a")],
          }),
        },
      });
      assert.strictEqual(sortOfShown(state, "`index xasc t"), undefined);
    });

    it("runs anything but a single column xasc or xdesc in q", () => {
      assert.strictEqual(sortOfShown(shown(), "`a`b xasc t"), undefined);
      assert.strictEqual(sortOfShown(shown(), "`a iasc t"), undefined);
      assert.strictEqual(sortOfShown(shown(), "xasc[`a;t]"), undefined);
      assert.strictEqual(sortOfShown(shown(), "t"), undefined);
    });

    it("runs a query of several statements in q", () => {
      assert.strictEqual(sortOfShown(shown(), "`a xasc t;1"), undefined);
      const several = shown({ query: "t:([]a:1 2);t" });
      assert.strictEqual(
        sortOfShown(several, "`a xasc t:([]a:1 2);t"),
        undefined,
      );
      assert.strictEqual(sortOfShown(shown(), "`a xasc t\nt"), undefined);
    });

    it("runs in q when the table was cut short", () => {
      const state = shown({
        result: { kind: "table", table: table({ total: 5, truncated: true }) },
      });
      assert.strictEqual(sortOfShown(state, "`a xasc t"), undefined);
    });

    it("runs in q when the tab shows a drill into the result", () => {
      const state = shown({ path: [{ row: 0, field: "a" }] });
      assert.strictEqual(sortOfShown(state, "`a xasc t"), undefined);
    });

    it("runs in q when the tab shows no table", () => {
      for (const result of <ExplorerResult[]>[
        { kind: "empty" },
        { kind: "running" },
        { kind: "text", text: "1" },
        { kind: "error", message: "Error: type" },
      ]) {
        assert.strictEqual(
          sortOfShown(shown({ result }), "`a xasc t"),
          undefined,
        );
      }
    });

    it("runs in q for a Python tab", () => {
      const state = shown({ language: "python" });
      assert.strictEqual(sortOfShown(state, "`a xasc t"), undefined);
    });

    it("runs in q for a dictionary or a list shown as a table", () => {
      const list = shown({
        result: {
          kind: "table",
          table: table({
            columns: [column("index", { name: "#" }), column("values")],
          }),
        },
      });
      const dict = shown({
        result: {
          kind: "table",
          table: table({
            columns: [
              column("index", { name: "#" }),
              column("key"),
              column("values"),
            ],
          }),
        },
      });
      assert.strictEqual(sortOfShown(list, "`values xasc t"), undefined);
      assert.strictEqual(sortOfShown(dict, "`key xasc t"), undefined);
    });
  });

  describe("drillCode", () => {
    const { drillCode } = dataExplorerCommand;

    it("evaluates the query with value when there is no path", () => {
      assert.strictEqual(drillCode("t", []), 'value "t"');
    });

    it("drills one step into a cell", () => {
      assert.strictEqual(
        drillCode("t", [{ row: 2, field: "a" }]),
        `${DRILL_STEP}[value "t";2;\`$"a"]`,
      );
    });

    it("drills each step into the one before", () => {
      assert.strictEqual(
        drillCode("t", [
          { row: 1, field: "a" },
          { row: 0, field: "values" },
        ]),
        `${DRILL_STEP}[${DRILL_STEP}[value "t";1;\`$"a"];0;\`$"values"]`,
      );
    });

    it("escapes quotes and backslashes in the query and the field", () => {
      assert.strictEqual(
        drillCode('x:"a\\b"', [{ row: 0, field: 'f"g' }]),
        `${DRILL_STEP}[value "x:\\"a\\\\b\\"";0;\`$"f\\"g"]`,
      );
    });

    it("drops a trailing semicolon", () => {
      assert.strictEqual(drillCode("t;", []), 'value "t"');
    });

    it("is undefined for a query of several lines", () => {
      assert.strictEqual(drillCode("a:1\nb:2", []), undefined);
    });

    it("refuses a path that is not row numbers and fields", () => {
      assert.throws(
        () => drillCode("t", <any>[{ row: "0];exit 0;[", field: "a" }]),
        /Not a cell to drill into/,
      );
      assert.throws(() => drillCode("t", <any>"0"), /Not a cell/);
    });
  });

  describe("toExplorerResult", () => {
    const { toExplorerResult } = dataExplorerCommand;

    it("shows an error result as an error", () => {
      assert.deepStrictEqual(
        toExplorerResult("Error: type", false, "0", false),
        {
          kind: "error",
          message: "Error: type",
        },
      );
    });

    it("shows an Insights error with its message", () => {
      const result = toExplorerResult(
        { error: true, errorMsg: "boom" },
        true,
        "1.12",
        false,
      );
      assert.strictEqual(result.kind, "error");
      assert.match((<any>result).message, /boom/);
    });

    it("shows nothing as empty", () => {
      for (const nothing of [undefined, null, ""]) {
        assert.deepStrictEqual(toExplorerResult(nothing, false, "0", false), {
          kind: "empty",
        });
      }
    });

    it("shows a string or number as text", () => {
      assert.deepStrictEqual(toExplorerResult("abc", false, "0", false), {
        kind: "text",
        text: "abc",
      });
      assert.deepStrictEqual(toExplorerResult(42, false, "0", false), {
        kind: "text",
        text: "42",
      });
    });

    it("turns an image away", () => {
      sinon
        .stub(queryUtils, "resultToBase64")
        .returns("data:image/png;base64,");
      const result = toExplorerResult({ columns: [] }, false, "0", false);
      assert.deepStrictEqual(result, {
        kind: "error",
        message: "This result is an image. The Data Explorer shows tables.",
      });
    });

    it("shows a structured table with its row numbers first", () => {
      const result = toExplorerResult(
        structured(
          [
            { name: "a", type: "floats", values: ["2.5", "1"] },
            { name: "s", type: "symbols", values: ["x", "y"], isKey: true },
          ],
          2,
        ),
        false,
        "0",
        false,
      );
      assert.strictEqual(result.kind, "table");
      const shownTable = (<any>result).table as ExplorerTable;
      assert.deepStrictEqual(
        shownTable.columns.map((c) => [c.field, c.name, c.type, c.isKey]),
        [
          ["index", "#", undefined, false],
          ["a", "a", "floats", false],
          ["s", "s", "symbols", true],
        ],
      );
      assert.deepStrictEqual(shownTable.rows, [
        { index: "0", a: "2.5", s: "x" },
        { index: "1", a: "1", s: "y" },
      ]);
      assert.strictEqual(shownTable.total, 2);
      assert.deepStrictEqual(shownTable.warnings, []);
    });

    it("marks a number column numeric", () => {
      const result = <any>(
        toExplorerResult(
          structured([{ name: "a", type: "float", values: ["1"] }], 1),
          false,
          "0",
          false,
        )
      );
      const a = result.table.columns.find((c: any) => c.field === "a");
      assert.strictEqual(a.numeric, true);
    });

    it("lets a general column be drilled into", () => {
      const result = <any>toExplorerResult(
        structured(
          [
            { name: "g", type: "general", values: ["1 2", "3"] },
            { name: "l", type: "longs", values: ["1", "2"] },
          ],
          2,
        ),
        false,
        "0",
        false,
      );
      const byField = new Map<string, ExplorerColumn>(
        result.table.columns.map((c: ExplorerColumn) => [c.field, c]),
      );
      assert.strictEqual(byField.get("g")!.drillable, true);
      assert.strictEqual(byField.get("l")!.drillable, false);
      assert.strictEqual(byField.get("index")!.drillable, false);
    });

    it("keeps the count q gave for a result cut short, and its warnings", () => {
      const results = structured(
        [{ name: "a", type: "longs", values: ["1", "2"] }],
        1000,
      );
      results.warnings = ["truncated"];
      const result = <any>toExplorerResult(results, false, "0", false);
      assert.strictEqual(result.table.total, 1000);
      assert.strictEqual(result.table.rows.length, 2);
      assert.deepStrictEqual(result.table.warnings, ["truncated"]);
    });

    it("counts a string as one value, not its characters", () => {
      const result = <any>(
        toExplorerResult(
          structured([{ name: "values", type: "chars", values: "hello" }], 5),
          false,
          "0",
          false,
        )
      );
      assert.strictEqual(result.table.total, result.table.rows.length);
    });

    it("keeps an order q gave for every row, and its attribute", () => {
      const result = <any>toExplorerResult(
        structured(
          [
            {
              name: "a",
              type: "longs",
              values: ["3", "1", "2"],
              order: [1, 2, 0],
              attributes: "s",
            },
          ],
          3,
        ),
        false,
        "0",
        false,
      );
      const a = result.table.columns.find((c: any) => c.field === "a");
      assert.deepStrictEqual(a.order, [1, 2, 0]);
      assert.strictEqual(a.attribute, "sorted");
      assert.strictEqual(a.type, "longs (s)");
    });

    it("names each attribute", () => {
      const names: Record<string, string> = {
        u: "unique",
        p: "partitioned",
        g: "grouped",
      };
      for (const [code, name] of Object.entries(names)) {
        const result = <any>(
          toExplorerResult(
            structured(
              [{ name: "a", type: "longs", values: ["1"], attributes: code }],
              1,
            ),
            false,
            "0",
            false,
          )
        );
        assert.strictEqual(result.table.columns[1].attribute, name);
      }
    });

    it("drops an order that does not order every row once", () => {
      for (const order of [
        [0, 1],
        [0, 0, 1],
        [0, 1, 3],
        [0, 1, -1],
        [0, 1, 1.5],
        "012",
      ]) {
        const result = <any>(
          toExplorerResult(
            structured(
              [{ name: "a", type: "longs", values: ["3", "1", "2"], order }],
              3,
            ),
            false,
            "0",
            false,
          )
        );
        const a = result.table.columns.find((c: any) => c.field === "a");
        assert.strictEqual(a.order, undefined, `order ${order}`);
      }
    });
  });

  describe("tabs", () => {
    const uri = vscode.Uri.file("/work/test.q");
    let show: sinon.SinonStub;
    let setResult: sinon.SinonStub;
    let retrieve: sinon.SinonStub;
    let execute: sinon.SinonStub;
    let resolve: sinon.SinonStub;

    function editor(
      text: string,
      options: { languageId?: string; selected?: string; line?: number } = {},
    ): vscode.TextEditor {
      const lines = text.split("\n");
      const line = options.line ?? lines.length - 1;
      return <vscode.TextEditor>(<unknown>{
        document: {
          uri,
          languageId: options.languageId ?? "q",
          lineAt: (at: number) => ({ text: lines[at] }),
          getText: (range?: unknown) =>
            range instanceof vscode.Range
              ? lines.slice(0, range.end.line).join("\n")
              : options.selected,
        },
        selection: {
          isEmpty: options.selected === undefined,
          active: { line },
          start: { line },
        },
      });
    }

    // The state and handlers of the nth show, from the last back
    function shownAt(back = 1) {
      const call = show.getCall(show.callCount - back);
      return { state: <ExplorerState>call.args[1], handlers: call.args[2] };
    }

    beforeEach(() => {
      ext.context = <vscode.ExtensionContext>(<unknown>{
        extensionUri: vscode.Uri.file("/ext"),
      });
      setResult = sinon.stub();
      show = sinon.stub(DataExplorerPanel, "show").returns(setResult);
      resolve = sinon.stub(workspaceCommand, "resolveRunTarget");
      retrieve = sinon.stub(
        ConnectionManagementService.prototype,
        "retrieveConnectedConnection",
      );
      execute = sinon.stub(
        ConnectionManagementService.prototype,
        "executeQuery",
      );
      sinon.stub(notifications, "notify");
    });

    function connectTo(label: string) {
      const conn = { connLabel: label };
      resolve.resolves({ kind: "connection", conn });
      retrieve.returns(conn);
      return conn;
    }

    describe("openDataExplorer", () => {
      it("does nothing with no editor", async () => {
        await dataExplorerCommand.openDataExplorer(undefined);
        sinon.assert.notCalled(show);
      });

      it("turns a Python editor away", async () => {
        await dataExplorerCommand.openDataExplorer(
          editor("1+1", { languageId: "python" }),
        );
        sinon.assert.notCalled(show);
        sinon.assert.calledWithMatch(
          notifications.notify as sinon.SinonStub,
          "The Data Explorer supports q files for now.",
        );
      });

      it("shows the empty table for a blank line, without running", async () => {
        await dataExplorerCommand.openDataExplorer(editor("t\n   "));
        sinon.assert.calledOnce(show);
        assert.deepStrictEqual(shownAt().state, {
          query: "   ",
          language: "q",
          path: [],
          result: { kind: "empty" },
        });
        sinon.assert.notCalled(resolve);
        sinon.assert.notCalled(execute);
      });

      it("says so when the file runs on the REPL", async () => {
        resolve.resolves({ kind: "repl" });
        await dataExplorerCommand.openDataExplorer(editor("til 3"));
        const { state } = shownAt();
        assert.strictEqual(state.result.kind, "error");
        assert.match((<any>state.result).message, /not the REPL/);
        sinon.assert.notCalled(execute);
      });

      it("says so when the file has no connection", async () => {
        resolve.resolves(undefined);
        await dataExplorerCommand.openDataExplorer(editor("til 3"));
        assert.strictEqual(shownAt().state.result.kind, "error");
      });

      it("runs the cursor's line on the file's connection", async () => {
        connectTo("conn");
        execute.resolves(42);
        await dataExplorerCommand.openDataExplorer(editor("a:1\ntil 3"));
        sinon.assert.calledWith(execute, "til 3", "conn", ".", false, false);
        assert.deepStrictEqual(shownAt().state, {
          query: "til 3",
          language: "q",
          connLabel: "conn",
          path: [],
          result: { kind: "running" },
        });
        sinon.assert.calledWith(setResult, { kind: "text", text: "42" });
      });

      it("runs the selection when there is one", async () => {
        connectTo("conn");
        execute.resolves(1);
        await dataExplorerCommand.openDataExplorer(
          editor("x\ny", { selected: "1+1", line: 0 }),
        );
        sinon.assert.calledWith(execute, "1+1", "conn");
      });

      it("runs in the namespace set above the line", async () => {
        connectTo("conn");
        execute.resolves(1);
        await dataExplorerCommand.openDataExplorer(
          editor("\\d .foo\nbar", { line: 1 }),
        );
        sinon.assert.calledWith(execute, "bar", "conn", ".foo");
      });

      it("shows the error a query throws", async () => {
        connectTo("conn");
        execute.rejects(new Error("lost"));
        await dataExplorerCommand.openDataExplorer(editor("til 3"));
        sinon.assert.calledWith(setResult, { kind: "error", message: "lost" });
      });

      it("says the connection is not connected when it has gone", async () => {
        resolve.resolves({ kind: "connection", conn: { connLabel: "conn" } });
        retrieve.returns(undefined);
        await dataExplorerCommand.openDataExplorer(editor("til 3"));
        sinon.assert.calledWith(setResult, {
          kind: "error",
          message: "Connection conn is not connected.",
        });
        sinon.assert.notCalled(execute);
      });

      it("runs through the scratchpad on Insights", async () => {
        const conn = Object.create(InsightsConnection.prototype);
        conn.connLabel = "insights";
        conn.insightsVersion = "1.12";
        resolve.resolves({ kind: "connection", conn });
        retrieve.returns(conn);
        execute.resolves("raw");
        const scratchpad = sinon
          .stub(queryUtils, "needsScratchpad")
          .resolves({ error: true, errorMsg: "no scratchpad" } as any);
        await dataExplorerCommand.openDataExplorer(editor("til 3"));
        sinon.assert.calledWith(scratchpad, "insights");
        const result = setResult.lastCall.args[0];
        assert.strictEqual(result.kind, "error");
        assert.match(result.message, /no scratchpad/);
      });
    });

    describe("a tab opened from a blank line", () => {
      it("runs its bar's q on the file's connection", async () => {
        await dataExplorerCommand.openDataExplorer(
          editor("\\d .ns\n", { line: 1 }),
        );
        connectTo("conn");
        execute.resolves(7);
        shownAt().handlers.run("1+6");
        await settle();
        sinon.assert.calledWith(execute, "1+6", "conn", ".ns");
        sinon.assert.calledWith(setResult, { kind: "text", text: "7" });
      });

      it("has nothing to drill into", async () => {
        await dataExplorerCommand.openDataExplorer(editor(""));
        assert.strictEqual(shownAt().handlers.drill, undefined);
      });
    });

    describe("a tab's query bar", () => {
      beforeEach(async () => {
        connectTo("conn");
        execute.resolves(1);
        await dataExplorerCommand.openDataExplorer(
          editor("\\d .ns\nt", { line: 1 }),
        );
        execute.resetHistory();
      });

      it("runs other q on the tab's connection, in its namespace", async () => {
        sinon.stub(DataExplorerPanel, "snapshot").returns({ state: shown() });
        shownAt().handlers.run("til 5");
        await settle();
        sinon.assert.calledWith(execute, "til 5", "conn", ".ns");
        assert.strictEqual(shownAt().state.query, "til 5");
      });

      it("sorts the shown table itself for a sort of its query", async () => {
        const state = shown();
        sinon.stub(DataExplorerPanel, "snapshot").returns({ state });
        const sort = sinon.stub(DataExplorerPanel, "sort").resolves(undefined);
        const shows = show.callCount;
        shownAt().handlers.run("`a xdesc t");
        await settle();
        sinon.assert.calledWith(sort, "a", "descending", state);
        sinon.assert.notCalled(execute);
        assert.strictEqual(show.callCount, shows);
      });

      it("shows the empty table for blank q", async () => {
        sinon.stub(DataExplorerPanel, "snapshot").returns(undefined);
        shownAt().handlers.run("  ");
        await settle();
        assert.deepStrictEqual(shownAt().state.result, { kind: "empty" });
        sinon.assert.notCalled(execute);
      });

      it("drills into the query's result", async () => {
        execute.resolves("cell");
        shownAt().handlers.drill([{ row: 1, field: "a" }]);
        await settle();
        const code = execute.lastCall.args[0] as string;
        assert.ok(code.startsWith(DRILL_STEP), code);
        assert.ok(code.endsWith('[value "t";1;`$"a"]'), code);
        assert.deepStrictEqual(shownAt().state.path, [{ row: 1, field: "a" }]);
      });

      it("will not drill into a query of several lines", async () => {
        await dataExplorerCommand.openDataExplorer(
          editor("x", { selected: "a:1\nb:2" }),
        );
        execute.resetHistory();
        shownAt().handlers.drill([{ row: 0, field: "a" }]);
        await settle();
        sinon.assert.notCalled(execute);
        assert.match(setResult.lastCall.args[0].message, /more than one line/);
      });
    });

    describe("showAgentQuery", () => {
      it("runs the agent's q with its own run, not the connection", async () => {
        const run = sinon
          .stub()
          .resolves(
            structured([{ name: "a", type: "longs", values: ["1", "2"] }], 2),
          );
        const result = await dataExplorerCommand.showAgentQuery(
          "conn",
          "t",
          run,
        );
        sinon.assert.calledWith(run, "t");
        sinon.assert.notCalled(execute);
        sinon.assert.notCalled(retrieve);
        assert.strictEqual(result.kind, "table");
        assert.deepStrictEqual(shownAt().state.connLabel, "conn");
      });

      it("drills with the agent's run too", async () => {
        const run = sinon.stub().resolves(1);
        await dataExplorerCommand.showAgentQuery("conn", "t", run);
        shownAt().handlers.drill([{ row: 0, field: "a" }]);
        await settle();
        assert.ok((run.lastCall.args[0] as string).startsWith(DRILL_STEP));
        sinon.assert.notCalled(execute);
      });

      it("runs the bar's q as the user, on the tab's connection", async () => {
        const run = sinon.stub().resolves(1);
        retrieve.returns({ connLabel: "conn" });
        execute.resolves(2);
        await dataExplorerCommand.showAgentQuery("conn", "t", run);
        sinon.stub(DataExplorerPanel, "snapshot").returns(undefined);
        run.resetHistory();
        shownAt().handlers.run("til 2");
        await settle();
        sinon.assert.notCalled(run);
        sinon.assert.calledWith(execute, "til 2", "conn", ".");
      });

      it("shows the error the agent's run throws", async () => {
        const run = sinon.stub().rejects(new Error("not allowed"));
        const result = await dataExplorerCommand.showAgentQuery(
          "conn",
          "t",
          run,
        );
        assert.deepStrictEqual(result, {
          kind: "error",
          message: "not allowed",
        });
      });

      it("shows the empty table for blank q, without running it", async () => {
        const run = sinon.stub();
        const result = await dataExplorerCommand.showAgentQuery(
          "conn",
          " ",
          run,
        );
        assert.deepStrictEqual(result, { kind: "empty" });
        sinon.assert.notCalled(run);
      });
    });
  });

  describe("context menu", () => {
    let send: sinon.SinonStub;
    let drillInto: sinon.SinonStub;

    beforeEach(() => {
      send = sinon.stub(DataExplorerPanel, "send");
      drillInto = sinon.stub(DataExplorerPanel, "drillInto");
    });

    const context = (more: object = {}) => ({
      webviewSection: <const>"explorerColumn",
      field: "a",
      drillable: true,
      ...more,
    });

    it("drills into a cell of nested values", () => {
      dataExplorerCommand.drillIntoExplorerCell(context({ row: 3 }));
      sinon.assert.calledWith(drillInto, { row: 3, field: "a" });
    });

    it("does not drill into a header, or a cell with nothing nested", () => {
      dataExplorerCommand.drillIntoExplorerCell(context());
      dataExplorerCommand.drillIntoExplorerCell(
        context({ row: 3, drillable: false }),
      );
      dataExplorerCommand.drillIntoExplorerCell(<any>context({ row: "3" }));
      dataExplorerCommand.drillIntoExplorerCell(undefined);
      sinon.assert.notCalled(drillInto);
    });

    it("fits the right-clicked column", () => {
      dataExplorerCommand.fitExplorerColumn(context());
      sinon.assert.calledWith(send, { command: "fitColumns", field: "a" });
    });

    it("fits nothing without a column", () => {
      dataExplorerCommand.fitExplorerColumn(undefined);
      sinon.assert.notCalled(send);
    });

    it("fits every column", () => {
      dataExplorerCommand.fitAllExplorerColumns();
      sinon.assert.calledWith(send, { command: "fitColumns" });
    });

    it("resets the column widths", () => {
      dataExplorerCommand.resetExplorerColumnWidths();
      sinon.assert.calledWith(send, { command: "resetColumnWidths" });
    });
  });
});
