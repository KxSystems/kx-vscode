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
import { LocalConnection } from "../../../src/classes/localConnection";
import * as dataExplorerCommand from "../../../src/commands/dataExplorerCommand";
import * as workspaceCommand from "../../../src/commands/workspaceCommand";
import { ext } from "../../../src/extensionVariables";
import {
  ExplorerColumn,
  ExplorerResult,
  ExplorerState,
  ExplorerTable,
  PlotResult,
} from "../../../src/models/dataExplorer";
import { DataExplorerPanel } from "../../../src/panels/dataExplorer";
import { ConnectionManagementService } from "../../../src/services/connectionManagerService";
import * as kxdaAccess from "../../../src/services/kxdaAccess";
import {
  explainKxdaNotLoaded,
  KXDA_NOT_LOADED,
  KXDA_TTL_CALL,
  kxdaBinsCall,
  kxdaPlottedCall,
} from "../../../src/utils/kxda";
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

// A PNG, base64, whose text chunk says where its axes are, as the plot's
// Python writes one
function pngWithAxes(axes: object): string {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([
      length,
      Buffer.from(type, "latin1"),
      data,
      Buffer.alloc(4),
    ]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(900, 0);
  header.writeUInt32BE(560, 4);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("tEXt", Buffer.from(`kx-layout\0${JSON.stringify(axes)}`, "latin1")),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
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
    it("sorts a table kept on q there, by any of its columns", () => {
      // q sorts every row it holds, so the page's own order isn't needed
      const kept = table({ page: { offset: 0, count: 9, rowIds: [0, 1] } });
      kept.columns[1].order = undefined;
      assert.deepStrictEqual(
        dataExplorerCommand.sortOfShown(
          shown({ result: { kind: "table", table: kept } }),
          "`a xasc t",
        ),
        { field: "a", direction: "ascending" },
      );
    });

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
      // The panel shows a result unless another query has taken the tab
      setResult = sinon.stub().returns(true);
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
        // An editor another test left open would otherwise stand in
        sinon.stub(vscode.window, "activeTextEditor").value(undefined);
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
        assert.match(
          (<any>state.result).message,
          /cannot run queries on the REPL/,
        );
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

      it("says on Insights when the query ran, and that it isn't cached", async () => {
        const conn = Object.create(InsightsConnection.prototype);
        conn.connLabel = "insights";
        resolve.resolves({ kind: "connection", conn });
        retrieve.returns(conn);
        sinon.stub(queryUtils, "needsScratchpad").resolves(<any>42);
        const before = Date.now();
        await dataExplorerCommand.openDataExplorer(editor("til 3"));
        const [result, ran] = setResult.lastCall.args;
        assert.deepStrictEqual(result, { kind: "text", text: "42" });
        assert.strictEqual(ran.cached, false);
        assert.strictEqual(
          ran.note,
          "not cached on Insights: each drill runs the query again",
        );
        assert.ok(ran.at >= before && ran.ms >= 0 && ran.ms <= ran.at - before);
      });

      it("says nothing of the run of an Insights query that failed", async () => {
        const conn = Object.create(InsightsConnection.prototype);
        conn.connLabel = "insights";
        resolve.resolves({ kind: "connection", conn });
        retrieve.returns(conn);
        sinon
          .stub(queryUtils, "needsScratchpad")
          .resolves({ error: true, errorMsg: "no scratchpad" } as any);
        await dataExplorerCommand.openDataExplorer(editor("til 3"));
        assert.strictEqual(setResult.lastCall.args[1], undefined);
      });

      describe("the cache, kxda", () => {
        let ensure: sinon.SinonStub;
        let open: sinon.SinonStub;
        let fetch: sinon.SinonStub;
        let forget: sinon.SinonStub;
        let has: sinon.SinonStub;
        let call: sinon.SinonStub;
        // .kxda.open's info for a sorted column of 1,000 rows
        const info = {
          step: 0,
          count: 1000,
          kind: "table",
          columns: [{ name: "a", type: 7, attribute: "s", isKey: false }],
          total: 1000,
          cut: false,
          runtime: 1234,
        };
        // The first page of it, as formatQ.q gives one
        const page = structured(
          [{ name: "a", type: "longs", values: ["0", "1"], order: [0, 1] }],
          2,
        );

        beforeEach(() => {
          sinon.stub(DataExplorerPanel, "tabId").returns("tab-1");
          ensure = sinon
            .stub(LocalConnection.prototype, "ensureKxda")
            .resolves({ how: "found", version: "1.0" });
          open = sinon.stub(LocalConnection.prototype, "kxdaOpen");
          fetch = sinon.stub(LocalConnection.prototype, "kxdaRead");
          forget = sinon.stub(LocalConnection.prototype, "forgetKxda");
          // Loaded by an earlier run, unless a test says otherwise
          has = sinon.stub(LocalConnection.prototype, "hasKxda").returns(true);
          call = sinon.stub(LocalConnection.prototype, "kxdaCall").resolves();
        });

        afterEach(() => dataExplorerCommand.forgetHeldResult());

        function connectToKdb(label: string) {
          const conn = Object.create(LocalConnection.prototype);
          conn.connLabel = label;
          resolve.resolves({ kind: "connection", conn });
          retrieve.returns(conn);
          return conn;
        }

        it("runs the query once through .kxda.open, and shows its first page", async () => {
          const conn = connectToKdb("conn");
          open.resolves(info);
          fetch.resolves(page);
          const before = Date.now();
          await dataExplorerCommand.openDataExplorer(editor("t"));
          assert.strictEqual(ensure.firstCall.thisValue, conn);
          sinon.assert.callOrder(ensure, open, fetch);
          sinon.assert.calledOnceWithExactly(open, "tab-1", "t", ".");
          sinon.assert.calledOnceWithExactly(
            fetch,
            '.kxda.page["tab-1";0;0;250]',
          );
          sinon.assert.notCalled(execute);

          const [result, ran] = setResult.lastCall.args;
          assert.strictEqual(result.kind, "table");
          // The whole result's size, the page it holds, and the attribute
          // the page lost
          assert.strictEqual(result.table.total, 1000);
          assert.strictEqual(result.table.truncated, false);
          assert.deepStrictEqual(result.table.page, {
            offset: 0,
            count: 1000,
            rowIds: [0, 1],
          });
          const a = result.table.columns.find((c: any) => c.field === "a");
          assert.strictEqual(a.type, "longs (s)");
          assert.strictEqual(a.attribute, "sorted");
          assert.strictEqual(ran.ms, 1234);
          assert.strictEqual(ran.cached, true);
          assert.ok(ran.at >= before && ran.at <= Date.now());
        });

        it("asks for leave, naming the connection, before writing kxda", async () => {
          connectToKdb("conn");
          open.resolves(info);
          fetch.resolves(page);
          const may = sinon.stub(kxdaAccess, "mayWriteBackend").resolves(false);
          await dataExplorerCommand.openDataExplorer(editor("t"));
          const mayWrite = ensure.firstCall.args[0];
          assert.strictEqual(await mayWrite("/p/kxda/init.q", false), false);
          sinon.assert.calledOnceWithExactly(
            may,
            "conn",
            "/p/kxda/init.q",
            false,
          );
        });

        it("passes on whether the write updates an older copy", async () => {
          connectToKdb("conn");
          open.resolves(info);
          fetch.resolves(page);
          const may = sinon.stub(kxdaAccess, "mayWriteBackend").resolves(true);
          await dataExplorerCommand.openDataExplorer(editor("t"));
          await ensure.firstCall.args[0]("/p/kxda/init.q", true);
          sinon.assert.calledOnceWithExactly(
            may,
            "conn",
            "/p/kxda/init.q",
            true,
          );
        });

        describe("an older kxda of its own on the process", () => {
          let warn: sinon.SinonStub;
          let inform: sinon.SinonStub;
          let reload: sinon.SinonStub;
          let setting: sinon.SinonStub;
          // The notice is shown once per connection a session, so each test
          // uses a connection of its own
          let labels = 0;
          const label = () => `stale-${++labels}`;
          // The notice runs beside the query, which doesn't wait for it
          const settle = async () => {
            for (let i = 0; i < 10; i++) {
              await new Promise((done) => setImmediate(done));
            }
          };

          beforeEach(() => {
            ensure.resolves({ how: "stale", version: "1.0" });
            open.resolves(info);
            fetch.resolves(page);
            // Resolving by default: the extension's own notices, on timers
            // of its own, may call these while a test waits
            warn = sinon
              .stub(vscode.window, "showWarningMessage")
              .resolves(undefined);
            inform = sinon
              .stub(vscode.window, "showInformationMessage")
              .resolves(undefined);
            reload = sinon
              .stub(LocalConnection.prototype, "reloadKxda")
              .resolves({ how: "reloaded", version: "1.1" });
            setting = sinon
              .stub(kxdaAccess, "loadBackendSetting")
              .returns("ask");
          });

          it("still shows the result, and says it's out of date", async () => {
            const name = label();
            connectToKdb(name);
            warn.resolves(undefined);
            await dataExplorerCommand.openDataExplorer(editor("t"));
            await settle();
            assert.strictEqual(setResult.lastCall.args[0].kind, "table");
            sinon.assert.calledOnce(warn);
            const [message, ...items] = warn.firstCall.args;
            assert.ok(
              message.startsWith(`The kxda module on ${name} is out of date: `),
            );
            assert.deepStrictEqual(items, ["Reload kxda", "Keep Using It"]);
            sinon.assert.notCalled(reload);
          });

          it("says so once per connection", async () => {
            connectToKdb(label());
            warn.resolves(undefined);
            await dataExplorerCommand.openDataExplorer(editor("t"));
            await dataExplorerCommand.openDataExplorer(editor("t"));
            await settle();
            sinon.assert.calledOnce(warn);
            connectToKdb(label());
            await dataExplorerCommand.openDataExplorer(editor("t"));
            await settle();
            sinon.assert.calledTwice(warn);
          });

          it("reloads it on Reload, and says the results were cleared", async () => {
            const name = label();
            const conn = connectToKdb(name);
            warn.resolves("Reload kxda");
            await dataExplorerCommand.openDataExplorer(editor("t"));
            await settle();
            sinon.assert.calledOnce(reload);
            assert.strictEqual(reload.firstCall.thisValue, conn);
            sinon.assert.calledOnce(inform);
            assert.ok(
              inform.firstCall.args[0].startsWith(
                `kxda 1.1 is now loaded on ${name}. The results the Data Explorer kept there were cleared`,
              ),
            );
          });

          it("doesn't reload on Keep Using It", async () => {
            connectToKdb(label());
            warn.resolves("Keep Using It");
            await dataExplorerCommand.openDataExplorer(editor("t"));
            await settle();
            sinon.assert.notCalled(reload);
            sinon.assert.notCalled(inform);
          });

          it("doesn't offer a reload when loadBackend is never", async () => {
            connectToKdb(label());
            setting.returns("never");
            warn.resolves(undefined);
            await dataExplorerCommand.openDataExplorer(editor("t"));
            await settle();
            const [, ...items] = warn.firstCall.args;
            assert.deepStrictEqual(items, ["Keep Using It"]);
          });

          it("says to restart q when the reload still finds an older copy", async () => {
            connectToKdb(label());
            warn.onFirstCall().resolves("Reload kxda");
            reload.resolves({ how: "stale", version: "1.0" });
            await dataExplorerCommand.openDataExplorer(editor("t"));
            await settle();
            sinon.assert.calledTwice(warn);
            assert.match(
              warn.secondCall.args[0],
              /^The kxda module on stale-\d+ was reloaded, but q loaded an older copy/,
            );
            assert.match(warn.secondCall.args[0], /Restart the q process/);
            sinon.assert.notCalled(inform);
          });

          it("shows a failed reload as an error", async () => {
            connectToKdb(label());
            warn.resolves("Reload kxda");
            reload.rejects(new Error("kxda could not be reloaded"));
            await dataExplorerCommand.openDataExplorer(editor("t"));
            await settle();
            const notify = notifications.notify as sinon.SinonStub;
            const shown = notify
              .getCalls()
              .find((call) => call.args[1] === notifications.MessageKind.ERROR);
            assert.ok(shown);
            assert.match(shown.args[0], /kxda could not be reloaded/);
            sinon.assert.notCalled(inform);
          });

          it("isn't shown for a .kxda that isn't stale", async () => {
            connectToKdb(label());
            ensure.resolves({ how: "found", version: "1.0" });
            await dataExplorerCommand.openDataExplorer(editor("t"));
            await settle();
            sinon.assert.notCalled(warn);
          });
        });

        it("isn't cut when the page holds every row", async () => {
          connectToKdb("conn");
          open.resolves({ ...info, count: 2, total: 2, columns: [] });
          fetch.resolves(page);
          await dataExplorerCommand.openDataExplorer(editor("t"));
          const [result] = setResult.lastCall.args;
          assert.strictEqual(result.table.truncated, false);
          assert.strictEqual(result.table.columns[1].type, "longs");
        });

        it("is cut when q kept only part of the result", async () => {
          connectToKdb("conn");
          open.resolves({ ...info, count: 2, total: 9, cut: true });
          fetch.resolves(page);
          await dataExplorerCommand.openDataExplorer(editor("t"));
          const [result] = setResult.lastCall.args;
          assert.strictEqual(result.table.truncated, true);
          assert.strictEqual(result.table.total, 9);
        });

        it("runs in the namespace above the line, the query as it is sent", async () => {
          connectToKdb("conn");
          open.resolves(info);
          fetch.resolves(page);
          await dataExplorerCommand.openDataExplorer(
            editor("\\d .foo\nbar;", { line: 1 }),
          );
          sinon.assert.calledWith(open, "tab-1", "bar", ".foo");
        });

        it("reads a string whole, as one value", async () => {
          connectToKdb("conn");
          open.resolves({
            ...info,
            kind: "list",
            count: 11,
            total: 11,
            columns: [
              { name: "values", type: 10, attribute: "", isKey: false },
            ],
          });
          fetch.resolves('"hello world"');
          await dataExplorerCommand.openDataExplorer(editor('"hello world"'));
          sinon.assert.calledWith(fetch, '.kxda.cache["tab-1";0]');
        });

        it("shows a failure to load it, without running the query", async () => {
          connectToKdb("conn");
          ensure.rejects(new Error("kxda could not be loaded"));
          await dataExplorerCommand.openDataExplorer(editor("t"));
          sinon.assert.calledWith(setResult, {
            kind: "error",
            message: "kxda could not be loaded",
          });
          sinon.assert.notCalled(open);
          sinon.assert.notCalled(execute);
        });

        it("shows the query's own error, and keeps kxda loaded", async () => {
          connectToKdb("conn");
          open.resolves("Error: type");
          await dataExplorerCommand.openDataExplorer(editor("1+`a"));
          sinon.assert.calledWith(setResult, {
            kind: "error",
            message: "Error: type",
          });
          sinon.assert.notCalled(fetch);
          sinon.assert.notCalled(forget);
        });

        for (const error of [".kxda.open", "open"]) {
          it(`says the backend isn't loaded for '${error}, and loads it next time`, async () => {
            connectToKdb("conn");
            open.resolves(`Error: ${error}`);
            await dataExplorerCommand.openDataExplorer(editor("t"));
            const [result] = setResult.lastCall.args;
            assert.strictEqual(result.kind, "error");
            assert.ok(result.message.startsWith(KXDA_NOT_LOADED));
            assert.ok(result.message.endsWith(`\nq error: '${error}`));
            sinon.assert.calledOnce(forget);
          });
        }

        it("says how to reload a different .kxda this run found", async () => {
          connectToKdb("conn");
          has.returns(false);
          ensure.resolves({ how: "found", version: "0.9" });
          open.resolves("Error: open");
          await dataExplorerCommand.openDataExplorer(editor("t"));
          const [result] = setResult.lastCall.args;
          assert.ok(!result.message.startsWith(KXDA_NOT_LOADED));
          assert.match(result.message, /\(version 0\.9\)/);
          assert.match(result.message, /Restart the q process/);
        });

        it("says to run again when this run loaded it and it then went", async () => {
          connectToKdb("conn");
          has.returns(false);
          ensure.resolves({ how: "written", version: "1.0" });
          open.resolves("Error: .kxda.open");
          await dataExplorerCommand.openDataExplorer(editor("t"));
          const [result] = setResult.lastCall.args;
          assert.ok(result.message.startsWith(KXDA_NOT_LOADED));
        });

        it("says the backend isn't loaded when a page call finds none", async () => {
          connectToKdb("conn");
          open.resolves(info);
          fetch.resolves("Error: .kxda.page");
          await dataExplorerCommand.openDataExplorer(editor("t"));
          const [result] = setResult.lastCall.args;
          assert.ok(result.message.startsWith(KXDA_NOT_LOADED));
          assert.ok(result.message.endsWith("\nq error: '.kxda.page"));
          sinon.assert.calledOnce(forget);
        });

        it("shows another page error as q gave it", async () => {
          connectToKdb("conn");
          open.resolves(info);
          fetch.resolves("Error: kxda: no breadcrumb step 3");
          await dataExplorerCommand.openDataExplorer(editor("t"));
          sinon.assert.calledWith(setResult, {
            kind: "error",
            message: "Error: kxda: no breadcrumb step 3",
          });
          sinon.assert.notCalled(forget);
        });

        it("shows the page the tab asks for, from the kept result", async () => {
          connectToKdb("conn");
          open.resolves(info);
          fetch.resolves(page);
          await dataExplorerCommand.openDataExplorer(editor("t"));
          const ran = setResult.lastCall.args[1];
          fetch.resetHistory();
          fetch.resolves(page);
          shownAt().handlers.page(2);
          await settle();
          sinon.assert.calledOnceWithExactly(
            fetch,
            '.kxda.page["tab-1";0;500;250]',
          );
          // Nothing runs the query again
          sinon.assert.calledOnce(open);
          const [result, sameRan] = setResult.lastCall.args;
          assert.deepStrictEqual(result.table.page, {
            offset: 500,
            count: 1000,
            rowIds: [500, 501],
          });
          // The # column counts from the page's first row in the result
          assert.deepStrictEqual(
            result.table.rows.map((row: any) => row.index),
            ["500", "501"],
          );
          assert.strictEqual(sameRan, ran);
        });

        it("says the backend isn't loaded when a page finds none", async () => {
          connectToKdb("conn");
          open.resolves(info);
          fetch.resolves(page);
          await dataExplorerCommand.openDataExplorer(editor("t"));
          fetch.resolves("Error: .kxda.page");
          shownAt().handlers.page(1);
          await settle();
          const [result] = setResult.lastCall.args;
          assert.ok(result.message.startsWith(KXDA_NOT_LOADED));
          sinon.assert.calledOnce(forget);
        });

        it("asks for no page before the result is kept", async () => {
          connectToKdb("conn");
          ensure.rejects(new Error("not loaded"));
          await dataExplorerCommand.openDataExplorer(editor("t"));
          shownAt().handlers.page(1);
          await settle();
          sinon.assert.notCalled(fetch);
        });

        // Opens `t` on the cache, its first page shown
        async function openKept() {
          connectToKdb("conn");
          open.resolves(info);
          fetch.resolves(page);
          await dataExplorerCommand.openDataExplorer(editor("t"));
          fetch.resetHistory();
        }

        // Has q answer .kxda.steps with step `step`'s info, and .kxda.rowIds
        // with `rowIds`
        function stepsAnswer(step: number, rowIds = [7, 3]) {
          call.callsFake(async (code: string) =>
            code.startsWith(".kxda.steps")
              ? { ...info, step, runtime: undefined }
              : rowIds,
          );
        }

        const SORT_A_DESC =
          '(enlist`sort)!enlist `column`direction!(`$"a";`desc)';
        const DRILL_17_N = '(enlist`drill)!enlist `row`column!(17;`$"n")';

        it("sorts the kept result on q, without running the query again", async () => {
          await openKept();
          const ran = setResult.lastCall.args[1];
          stepsAnswer(1);
          shownAt().handlers.sort("a", "descending");
          await settle();
          sinon.assert.calledWith(
            call,
            `.kxda.steps["tab-1";enlist ${SORT_A_DESC}]`,
          );
          sinon.assert.calledWith(fetch, '.kxda.page["tab-1";1;0;250]');
          sinon.assert.calledWith(call, '.kxda.rowIds["tab-1";1;0;2]');
          sinon.assert.calledOnce(open);
          sinon.assert.notCalled(execute);
          const [result, sameRan] = setResult.lastCall.args;
          assert.deepStrictEqual(result.table.page, {
            offset: 0,
            count: 1000,
            rowIds: [7, 3],
            sort: { field: "a", direction: "descending" },
          });
          // The # column gives each row's place in the result
          assert.deepStrictEqual(
            result.table.rows.map((row: any) => row.index),
            ["7", "3"],
          );
          assert.strictEqual(sameRan, ran);
        });

        it("replaces the sort, or takes it off", async () => {
          await openKept();
          stepsAnswer(1);
          shownAt().handlers.sort("a", "descending");
          await settle();
          shownAt().handlers.sort("b", "ascending");
          await settle();
          sinon.assert.calledWith(
            call,
            '.kxda.steps["tab-1";enlist (enlist`sort)!enlist `column`direction!(`$"b";`asc)]',
          );
          stepsAnswer(0);
          shownAt().handlers.sort("b");
          await settle();
          sinon.assert.calledWith(call, '.kxda.steps["tab-1";()]');
          assert.strictEqual(
            setResult.lastCall.args[0].table.page.sort,
            undefined,
          );
        });

        it("pages a sorted result in its sorted order", async () => {
          await openKept();
          stepsAnswer(1);
          shownAt().handlers.sort("a", "descending");
          await settle();
          fetch.resetHistory();
          shownAt().handlers.page(1);
          await settle();
          sinon.assert.calledWith(fetch, '.kxda.page["tab-1";1;250;250]');
          sinon.assert.calledWith(call, '.kxda.rowIds["tab-1";1;250;2]');
          assert.deepStrictEqual(setResult.lastCall.args[0].table.page.sort, {
            field: "a",
            direction: "descending",
          });
        });

        it("shows q's error for a sort q can't do, and keeps the trail", async () => {
          await openKept();
          call.rejects(new Error("type"));
          shownAt().handlers.sort("a", "descending");
          await settle();
          sinon.assert.calledWith(setResult, {
            kind: "error",
            message: "type",
          });
          // The failed sort isn't kept: the next step builds on the trail q has
          stepsAnswer(1);
          shownAt().handlers.drill([{ row: 17, field: "n" }]);
          await settle();
          sinon.assert.calledWith(
            call,
            `.kxda.steps["tab-1";enlist ${DRILL_17_N}]`,
          );
        });

        it("drills into the kept result, without running the query again", async () => {
          await openKept();
          const ran = setResult.lastCall.args[1];
          stepsAnswer(1);
          shownAt().handlers.drill([{ row: 17, field: "n" }]);
          await settle();
          sinon.assert.calledWith(
            call,
            `.kxda.steps["tab-1";enlist ${DRILL_17_N}]`,
          );
          sinon.assert.calledWith(fetch, '.kxda.page["tab-1";1;0;250]');
          sinon.assert.calledOnce(open);
          sinon.assert.notCalled(execute);
          // The tab shows the drill's path while it comes, still saying when
          // the query ran
          const { state } = shownAt();
          assert.deepStrictEqual(state.path, [{ row: 17, field: "n" }]);
          assert.strictEqual(state.result.kind, "running");
          assert.strictEqual(state.ran, ran);
          assert.strictEqual(setResult.lastCall.args[0].kind, "table");
        });

        it("keeps each level's sort through drills, and going back up", async () => {
          await openKept();
          stepsAnswer(1);
          shownAt().handlers.sort("a", "descending");
          await settle();
          stepsAnswer(2);
          shownAt().handlers.drill([{ row: 17, field: "n" }]);
          await settle();
          sinon.assert.calledWith(
            call,
            `.kxda.steps["tab-1";(${SORT_A_DESC};${DRILL_17_N})]`,
          );
          // Back up to the result: its sort stays
          stepsAnswer(1);
          shownAt().handlers.drill([]);
          await settle();
          sinon.assert.calledWith(
            call,
            `.kxda.steps["tab-1";enlist ${SORT_A_DESC}]`,
          );
          assert.deepStrictEqual(shownAt().state.path, []);
          assert.deepStrictEqual(setResult.lastCall.args[0].table.page.sort, {
            field: "a",
            direction: "descending",
          });
        });

        it("drills into another cell from a level, leaving the old one", async () => {
          await openKept();
          stepsAnswer(1);
          shownAt().handlers.drill([{ row: 17, field: "n" }]);
          await settle();
          shownAt().handlers.drill([]);
          await settle();
          shownAt().handlers.drill([{ row: 4, field: "n" }]);
          await settle();
          sinon.assert.calledWith(
            call,
            '.kxda.steps["tab-1";enlist (enlist`drill)!enlist `row`column!(4;`$"n")]',
          );
        });

        it("sorts from the bar's shortcut on q, for the result shown", async () => {
          await openKept();
          const [shownResult] = setResult.lastCall.args;
          sinon.stub(DataExplorerPanel, "snapshot").returns({
            state: shown({ result: shownResult }),
          });
          const sort = sinon.stub(DataExplorerPanel, "sort");
          stepsAnswer(1);
          shownAt().handlers.run("`a xdesc t");
          await settle();
          sinon.assert.calledWith(
            call,
            `.kxda.steps["tab-1";enlist ${SORT_A_DESC}]`,
          );
          sinon.assert.notCalled(sort);
          sinon.assert.calledOnce(open);
        });

        describe("the tab's entry on q", () => {
          const DROP = '.kxda.drop["tab-1"]';

          it("is dropped when the tab closes", async () => {
            await openKept();
            const conn = retrieve.lastCall.returnValue;
            call.resetHistory();
            shownAt().handlers.closed();
            sinon.assert.calledOnceWithExactly(call, DROP);
            assert.strictEqual(call.firstCall.thisValue, conn);
          });

          it("is dropped once, however often the tab says it closed", async () => {
            await openKept();
            call.resetHistory();
            shownAt().handlers.closed();
            shownAt().handlers.closed();
            sinon.assert.calledOnce(call);
          });

          it("isn't dropped while the tab sorts, pages and drills it", async () => {
            await openKept();
            stepsAnswer(1);
            shownAt().handlers.sort("a", "descending");
            shownAt().handlers.page(1);
            shownAt().handlers.drill([{ row: 17, field: "n" }]);
            await settle();
            sinon.assert.neverCalledWith(call, DROP);
          });

          it("is dropped when the tab shows a query that isn't kept", async () => {
            await openKept();
            call.resetHistory();
            await dataExplorerCommand.openDataExplorer(editor("   "));
            sinon.assert.calledOnceWithExactly(call, DROP);
          });

          it("is dropped from the old process when the tab keeps one on another", async () => {
            await openKept();
            const first = retrieve.lastCall.returnValue;
            call.resetHistory();
            const second = connectToKdb("other");
            await dataExplorerCommand.openDataExplorer(editor("t"));
            sinon.assert.calledWith(call, DROP);
            const drop = call.getCalls().find((c) => c.args[0] === DROP)!;
            assert.strictEqual(drop.thisValue, first);
            assert.notStrictEqual(first, second);
          });

          it("is dropped as soon as it comes when the tab closed meanwhile", async () => {
            connectToKdb("conn");
            open.resolves(info);
            fetch.resolves(page);
            setResult.returns(false);
            (<sinon.SinonStub>DataExplorerPanel.tabId)
              .onFirstCall()
              .returns("tab-1")
              .returns(undefined);
            await dataExplorerCommand.openDataExplorer(editor("t"));
            sinon.assert.calledWith(call, DROP);
          });

          it("isn't dropped when a newer query in the tab kept its own there", async () => {
            connectToKdb("conn");
            let finish!: (reply: unknown) => void;
            open.onFirstCall().returns(new Promise((done) => (finish = done)));
            open.resolves(info);
            fetch.resolves(page);
            const older = dataExplorerCommand.openDataExplorer(editor("t"));
            await settle();
            await dataExplorerCommand.openDataExplorer(editor("u"));
            // The older query's tab has gone to the newer one
            setResult.returns(false);
            call.resetHistory();
            finish(info);
            await older;
            sinon.assert.neverCalledWith(call, DROP);
          });

          it("is dropped as soon as it comes when a newer query in the tab isn't kept", async () => {
            connectToKdb("conn");
            open.resolves(info);
            fetch.resolves(page);
            setResult.returns(false);
            await dataExplorerCommand.openDataExplorer(editor("t"));
            sinon.assert.calledWith(call, DROP);
          });

          describe("touched while the tab is open", () => {
            let clock: sinon.SinonFakeTimers;

            beforeEach(() => {
              clock = sinon.useFakeTimers({
                toFake: ["setInterval", "clearInterval"],
              });
            });

            it("every third of q's time to live", async () => {
              call.callsFake(async (code: string) =>
                code === KXDA_TTL_CALL ? 300000 : [],
              );
              await openKept();
              await settle();
              clock.tick(99999);
              sinon.assert.neverCalledWith(call, '.kxda.touch["tab-1"]');
              clock.tick(1);
              sinon.assert.calledWith(call, '.kxda.touch["tab-1"]');
            });

            it("every 10 minutes when q can't say its time to live", async () => {
              call.callsFake(async (code: string) => {
                if (code === KXDA_TTL_CALL) throw new Error("limits");
                return [];
              });
              await openKept();
              await settle();
              clock.tick(10 * 60 * 1000 - 1);
              sinon.assert.neverCalledWith(call, '.kxda.touch["tab-1"]');
              clock.tick(1);
              sinon.assert.calledWith(call, '.kxda.touch["tab-1"]');
            });

            it("at most once a minute, however short its time to live", async () => {
              call.callsFake(async (code: string) =>
                code === KXDA_TTL_CALL ? 90000 : [],
              );
              await openKept();
              await settle();
              clock.tick(59999);
              sinon.assert.neverCalledWith(call, '.kxda.touch["tab-1"]');
              clock.tick(1);
              sinon.assert.calledWith(call, '.kxda.touch["tab-1"]');
            });

            it("no more once the tab closes", async () => {
              call.callsFake(async (code: string) =>
                code === KXDA_TTL_CALL ? 90000 : [],
              );
              await openKept();
              await settle();
              shownAt().handlers.closed();
              call.resetHistory();
              clock.tick(60000);
              sinon.assert.notCalled(call);
            });
          });
        });

        describe("a result gone from q", () => {
          const MISS = "kxda.miss: no cached result for this tab";

          it("offers to run the query again, when a page finds none", async () => {
            await openKept();
            fetch.resolves(`Error: ${MISS}`);
            shownAt().handlers.page(1);
            await settle();
            const [result] = setResult.lastCall.args;
            assert.strictEqual(result.kind, "expired");
            assert.match(result.message, /no longer available on conn\./);
            assert.match(result.message, /exceeded its memory or result limit/);
            sinon.assert.notCalled(forget);
          });

          it("offers it when a sort finds none", async () => {
            await openKept();
            call.rejects(new Error(MISS));
            shownAt().handlers.sort("a", "descending");
            await settle();
            assert.strictEqual(setResult.lastCall.args[0].kind, "expired");
          });

          it("runs it again and takes the tab back down its trail", async () => {
            await openKept();
            stepsAnswer(1);
            shownAt().handlers.sort("a", "descending");
            await settle();
            stepsAnswer(2);
            shownAt().handlers.drill([{ row: 17, field: "n" }]);
            await settle();
            call.resetHistory();
            stepsAnswer(2);
            shownAt().handlers.rerun();
            await settle();
            sinon.assert.calledTwice(open);
            // The tab shows where it was going back to while the query runs
            assert.deepStrictEqual(shownAt().state.path, [
              { row: 17, field: "n" },
            ]);
            sinon.assert.calledWith(
              call,
              `.kxda.steps["tab-1";(${SORT_A_DESC};${DRILL_17_N})]`,
            );
            assert.strictEqual(setResult.lastCall.args[0].kind, "table");
          });

          it("runs it again with nothing to apply at the top", async () => {
            await openKept();
            call.resetHistory();
            shownAt().handlers.rerun();
            await settle();
            sinon.assert.calledTwice(open);
            sinon.assert.neverCalledWithMatch(call, /^\.kxda\.steps/);
          });
        });

        describe("an agent's tab", () => {
          // The agent's connection, as MCP's check gives it, and its timeout
          function agentOn(conn: LocalConnection) {
            return {
              connection: sinon.stub().returns(conn),
              bound: sinon.stub().callsFake((run: Promise<unknown>) => run),
            };
          }

          function agentConn() {
            const conn = Object.create(LocalConnection.prototype);
            conn.connLabel = "conn";
            return conn;
          }

          it("runs the agent's q once through .kxda.open, on the connection MCP gives", async () => {
            const conn = agentConn();
            const agent = agentOn(conn);
            open.resolves(info);
            fetch.resolves(page);
            const shown = await dataExplorerCommand.showAgentQuery(
              "conn",
              "t",
              agent,
            );
            sinon.assert.calledOnce(agent.connection);
            assert.strictEqual(ensure.firstCall.thisValue, conn);
            assert.strictEqual(open.firstCall.thisValue, conn);
            sinon.assert.calledOnceWithExactly(open, "tab-1", "t", ".");
            sinon.assert.notCalled(retrieve);
            sinon.assert.notCalled(execute);
            assert.strictEqual(shown?.result.kind, "table");
            assert.ok(shown?.id);
            assert.strictEqual(shown?.id, dataExplorerCommand.shownTabId());
            assert.strictEqual(shown?.ran?.ms, 1234);
            assert.strictEqual(shown?.ran?.cached, true);
          });

          it("bounds the open by MCP's timeout", async () => {
            const agent = agentOn(agentConn());
            open.resolves(info);
            fetch.resolves(page);
            await dataExplorerCommand.showAgentQuery("conn", "t", agent);
            sinon.assert.calledOnce(agent.bound);
            assert.strictEqual(
              agent.bound.firstCall.args[0],
              open.firstCall.returnValue,
            );
          });

          it("shows a timeout as an error, keeping nothing", async () => {
            const agent = agentOn(agentConn());
            agent.bound.rejects(new Error("timed out"));
            open.resolves(info);
            const shown = await dataExplorerCommand.showAgentQuery(
              "conn",
              "t",
              agent,
            );
            assert.deepStrictEqual(shown?.result, {
              kind: "error",
              message: "timed out",
            });
            assert.strictEqual(shown?.id, undefined);
          });

          it("shows MCP's refusal, without loading kxda or running anything", async () => {
            const agent = agentOn(agentConn());
            agent.connection.throws(new Error("not allowed"));
            const shown = await dataExplorerCommand.showAgentQuery(
              "conn",
              "t",
              agent,
            );
            assert.deepStrictEqual(shown?.result, {
              kind: "error",
              message: "not allowed",
            });
            sinon.assert.notCalled(ensure);
            sinon.assert.notCalled(open);
          });

          it("drills into the kept result, without running the query again", async () => {
            const agent = agentOn(agentConn());
            open.resolves(info);
            fetch.resolves(page);
            await dataExplorerCommand.showAgentQuery("conn", "t", agent);
            stepsAnswer(1);
            shownAt().handlers.drill([{ row: 17, field: "n" }]);
            await settle();
            sinon.assert.calledWith(
              call,
              `.kxda.steps["tab-1";enlist ${DRILL_17_N}]`,
            );
            sinon.assert.calledOnce(open);
            sinon.assert.notCalled(execute);
          });

          it("sorts the kept result on q", async () => {
            const agent = agentOn(agentConn());
            open.resolves(info);
            fetch.resolves(page);
            await dataExplorerCommand.showAgentQuery("conn", "t", agent);
            stepsAnswer(1);
            shownAt().handlers.sort("a", "descending");
            await settle();
            sinon.assert.calledWith(
              call,
              `.kxda.steps["tab-1";enlist ${SORT_A_DESC}]`,
            );
            sinon.assert.calledOnce(open);
          });

          it("runs the bar's q as the user, on the tab's connection", async () => {
            const agent = agentOn(agentConn());
            open.resolves(info);
            fetch.resolves(page);
            await dataExplorerCommand.showAgentQuery("conn", "t", agent);
            const mine = connectToKdb("conn");
            sinon.stub(DataExplorerPanel, "snapshot").returns(undefined);
            agent.connection.resetHistory();
            shownAt().handlers.run("til 2");
            await settle();
            sinon.assert.notCalled(agent.connection);
            assert.strictEqual(open.lastCall.thisValue, mine);
            sinon.assert.calledWith(open, "tab-1", "til 2", ".");
          });

          it("runs Run again as the user, without the agent's checks or timeout, keeping its id", async () => {
            const agent = agentOn(agentConn());
            open.resolves(info);
            fetch.resolves(page);
            await dataExplorerCommand.showAgentQuery("conn", "t", agent);
            const id = dataExplorerCommand.shownTabId();
            const mine = connectToKdb("conn");
            agent.connection.resetHistory();
            agent.bound.resetHistory();
            shownAt().handlers.rerun();
            await settle();
            sinon.assert.notCalled(agent.connection);
            sinon.assert.notCalled(agent.bound);
            sinon.assert.calledTwice(open);
            assert.strictEqual(open.lastCall.thisValue, mine);
            assert.strictEqual(dataExplorerCommand.shownTabId(), id);
          });

          it("resolves undefined when another query took the tab first", async () => {
            setResult.returns(false);
            open.resolves(info);
            fetch.resolves(page);
            const shown = await dataExplorerCommand.showAgentQuery(
              "conn",
              "t",
              agentOn(agentConn()),
            );
            assert.strictEqual(shown, undefined);
          });

          describe("updateAgentTab", () => {
            let agent: ReturnType<typeof agentOn>;

            beforeEach(async () => {
              agent = agentOn(agentConn());
              open.resolves(info);
              fetch.resolves(page);
              await dataExplorerCommand.showAgentQuery("conn", "t", agent);
              fetch.resetHistory();
            });

            it("says what the tab keeps on q", () => {
              const tab = dataExplorerCommand.agentTab();
              assert.strictEqual(tab?.id, dataExplorerCommand.shownTabId());
              assert.strictEqual(tab?.key, "tab-1");
              assert.strictEqual(tab?.query, "t");
              assert.strictEqual(tab?.connLabel, "conn");
              assert.strictEqual(tab?.step, 0);
              assert.deepStrictEqual(tab?.path, []);
              assert.strictEqual(tab?.ran?.ms, 1234);
            });

            it("sorts the kept result on q, and says so", async () => {
              stepsAnswer(1);
              const shown = await dataExplorerCommand.updateAgentTab(
                { sort: { field: "a", direction: "descending" } },
                agent,
              );
              sinon.assert.calledWith(
                call,
                `.kxda.steps["tab-1";enlist ${SORT_A_DESC}]`,
              );
              sinon.assert.calledOnce(open);
              assert.strictEqual(shown?.id, dataExplorerCommand.shownTabId());
              assert.deepStrictEqual(dataExplorerCommand.agentTab()?.sort, {
                field: "a",
                direction: "descending",
              });
            });

            it("drills, showing the path in the tab, and goes back up", async () => {
              stepsAnswer(1);
              await dataExplorerCommand.updateAgentTab(
                { drill: { row: 17, field: "n" } },
                agent,
              );
              sinon.assert.calledWith(
                call,
                `.kxda.steps["tab-1";enlist ${DRILL_17_N}]`,
              );
              assert.deepStrictEqual(shownAt().state.path, [
                { row: 17, field: "n" },
              ]);
              assert.deepStrictEqual(dataExplorerCommand.agentTab()?.path, [
                { row: 17, field: "n" },
              ]);

              stepsAnswer(0);
              await dataExplorerCommand.updateAgentTab({ back: 1 }, agent);
              sinon.assert.calledWith(call, '.kxda.steps["tab-1";()]');
              assert.deepStrictEqual(shownAt().state.path, []);
              sinon.assert.calledOnce(open);
            });

            it("shows a page, reading only it", async () => {
              const shown = await dataExplorerCommand.updateAgentTab(
                { page: 2 },
                agent,
              );
              sinon.assert.calledOnceWithExactly(
                fetch,
                '.kxda.page["tab-1";0;500;250]',
              );
              assert.strictEqual(shown?.result.kind, "table");
              sinon.assert.neverCalledWithMatch(call, /^\.kxda\.steps/);
            });

            it("refuses a page past the last", async () => {
              const shown = await dataExplorerCommand.updateAgentTab(
                { page: 4 },
                agent,
              );
              assert.deepStrictEqual(shown?.result, {
                kind: "error",
                message:
                  "There is no page 4: the table has 4 pages, numbered from 0. The tab is unchanged.",
              });
              sinon.assert.notCalled(fetch);
            });

            it("runs a new query in the tab with the agent's checks", async () => {
              const shown = await dataExplorerCommand.updateAgentTab(
                { query: "u" },
                agent,
              );
              sinon.assert.calledTwice(open);
              sinon.assert.calledWith(open.secondCall, "tab-1", "u", ".");
              sinon.assert.calledTwice(agent.connection);
              assert.strictEqual(shown?.result.kind, "table");
              assert.strictEqual(dataExplorerCommand.agentTab()?.query, "u");
            });

            it("keeps the agent's id while the tab shows its query, and gives a new query a new one", async () => {
              const first = dataExplorerCommand.shownTabId();
              assert.ok(first);
              stepsAnswer(1);
              const sorted = await dataExplorerCommand.updateAgentTab(
                { sort: { field: "a", direction: "descending" } },
                agent,
              );
              assert.strictEqual(sorted?.id, first);
              connectToKdb("conn");
              sinon.stub(DataExplorerPanel, "snapshot").returns(undefined);
              shownAt().handlers.run("til 2");
              await settle();
              const next = dataExplorerCommand.shownTabId();
              assert.ok(next);
              assert.notStrictEqual(next, first);
              assert.strictEqual(dataExplorerCommand.agentTab()?.id, next);
            });

            it("changes nothing when asked for nothing", async () => {
              const shown = await dataExplorerCommand.updateAgentTab({}, agent);
              assert.strictEqual(shown?.id, dataExplorerCommand.shownTabId());
              sinon.assert.notCalled(fetch);
              sinon.assert.neverCalledWithMatch(call, /^\.kxda\.steps/);
            });

            it("does nothing for a tab that keeps nothing on q", async () => {
              dataExplorerCommand.forgetHeldResult();
              const shown = await dataExplorerCommand.updateAgentTab(
                { page: 1 },
                agent,
              );
              assert.strictEqual(shown, undefined);
              assert.strictEqual(dataExplorerCommand.agentTab(), undefined);
            });
          });

          describe("plots", () => {
            // Two columns a plot can bin, and a symbol it can't
            const plotInfo = {
              ...info,
              columns: [
                { name: "a", type: 7, attribute: null, isKey: false },
                { name: "b", type: 9, attribute: null, isKey: false },
                { name: "s", type: 11, attribute: null, isKey: false },
              ],
            };
            const PNG = pngWithAxes({
              left: 0.1,
              bottom: 0.2,
              width: 0.7,
              height: 0.6,
            });
            const IMAGE = `data:image/png;base64,${PNG}`;
            const HEATMAP = '(enlist`plotType)!enlist `$"heatmap"';
            const BINS_A_B = kxdaBinsCall(
              "tab-1",
              1,
              { column: "a", scale: "linear", bins: 50 },
              { column: "b", scale: "linear", bins: 50 },
            );
            let agent: ReturnType<typeof agentOn>;
            let draw: sinon.SinonStub;
            let setPlot: sinon.SinonStub;
            let keepPlot: sinon.SinonStub;
            let grid: any;
            // Each test bins a grid of its own, so none finds a picture
            // another drew
            let grids = 0;

            // q answers .kxda.steps with the info of the step after the
            // trail's last crumb, and .kxda.bins with the grid
            function answer() {
              call.callsFake(async (code: string) => {
                if (code.startsWith(".kxda.steps")) {
                  const step = (
                    code.match(/\(enlist`(sort|drill|plotType|bounds)\)/g) ?? []
                  ).length;
                  return { ...plotInfo, step, runtime: undefined };
                }
                if (code.startsWith(".kxda.bins")) return grid;
                return [7, 3];
              });
            }

            const update = (change: dataExplorerCommand.AgentUpdate) =>
              dataExplorerCommand.updateAgentTab(change, agent);

            const image = (plot?: PlotResult) =>
              <Extract<PlotResult, { kind: "image" }>>plot;

            beforeEach(async () => {
              // counts[y][x]: 8 rows, none at x 1, y 0
              grid = {
                type: "heatmap",
                x: {
                  column: "a",
                  scale: "linear",
                  low: [0, 10],
                  high: [9, 19],
                },
                y: { column: "b", scale: "linear", low: [0, 5], high: [4, 9] },
                counts: [
                  [1, 0],
                  [3, 4],
                ],
                rows: 8,
                skipped: ++grids,
              };
              agent = agentOn(agentConn());
              open.resolves(plotInfo);
              fetch.resolves(page);
              await dataExplorerCommand.showAgentQuery("conn", "t", agent);
              fetch.resetHistory();
              sinon
                .stub(DataExplorerPanel, "snapshot")
                .callsFake(() => ({ state: shownAt().state }));
              setPlot = sinon.stub(DataExplorerPanel, "setPlot");
              keepPlot = sinon.stub(DataExplorerPanel, "keepPlot");
              draw = sinon
                .stub(LocalConnection.prototype, "executeQuery")
                .resolves(PNG);
              answer();
            });

            it("marks the columns a plot can bin", () => {
              const columns = setResult.lastCall.args[0].table.columns;
              const a = columns.find((c: any) => c.field === "a");
              assert.strictEqual(a.binnable, true);
            });

            it("shows the value as a heatmap, binned on q and drawn through PyKX", async () => {
              const shown = await update({ plot: { type: "heatmap" } });
              sinon.assert.calledWith(
                call,
                `.kxda.steps["tab-1";enlist ${HEATMAP}]`,
              );
              sinon.assert.calledWith(call, BINS_A_B);
              sinon.assert.calledOnce(draw);
              const [python, ctx, stringify, isPython] = draw.firstCall.args;
              assert.ok(
                python.includes(JSON.stringify(kxdaPlottedCall("tab-1"))),
              );
              assert.deepStrictEqual(
                [ctx, stringify, isPython],
                [".", false, true],
              );
              // Both bounded by the agent's timeout
              sinon.assert.calledWith(agent.bound, draw.firstCall.returnValue);

              const plot = image(shown?.plot);
              assert.strictEqual(plot.kind, "image");
              assert.strictEqual(plot.image, IMAGE);
              assert.strictEqual(plot.data.rows, 8);
              // Where the PNG says its axes went
              assert.strictEqual(plot.layout.left, 0.1);
              assert.strictEqual(plot.layout.bottom, 0.2);
              assert.deepStrictEqual(shownAt().state.path, [
                { plotType: "heatmap" },
              ]);

              const tab = dataExplorerCommand.agentTab();
              assert.strictEqual(tab?.plotType, "heatmap");
              assert.strictEqual(tab?.plot?.settings.heatmap?.x.column, "a");
              assert.strictEqual(tab?.plot?.settings.heatmap?.y.column, "b");
              // The tab says it's drawing, then shows what was drawn
              assert.strictEqual(
                setPlot.firstCall.args[0].result.kind,
                "running",
              );
              assert.strictEqual(setPlot.lastCall.args[0].result.image, IMAGE);
            });

            it("draws with the settings asked for, and keeps them", async () => {
              await update({
                plot: {
                  type: "heatmap",
                  settings: {
                    x: { column: "b", bins: 10 },
                    y: { column: "a", width: "5" },
                    gradient: "log",
                  },
                },
              });
              sinon.assert.calledWith(
                call,
                kxdaBinsCall(
                  "tab-1",
                  1,
                  { column: "b", scale: "linear", bins: 10 },
                  { column: "a", scale: "linear", width: "5" },
                ),
              );
              assert.ok(
                draw.firstCall.args[0].includes('\\"gradient\\":\\"log\\"'),
              );
              assert.deepStrictEqual(
                dataExplorerCommand.agentTab()?.plot?.settings.heatmap,
                {
                  x: { column: "b", scale: "linear", bins: 10 },
                  y: { column: "a", scale: "linear", bins: 50, width: "5" },
                  gradient: "log",
                },
              );
            });

            it("draws the heatmap shown again with new settings, without moving", async () => {
              await update({ plot: { type: "heatmap" } });
              call.resetHistory();
              const shown = await update({
                plot: { settings: { gradient: "log" } },
              });
              sinon.assert.neverCalledWithMatch(call, /^\.kxda\.steps/);
              sinon.assert.calledWith(call, BINS_A_B);
              sinon.assert.calledTwice(draw);
              assert.strictEqual(shown?.plot?.kind, "image");
            });

            it("refuses a plot type it hasn't, leaving the tab as it was", async () => {
              const shown = await update({ plot: { type: <any>"pie" } });
              assert.deepStrictEqual(shown?.result, {
                kind: "error",
                message:
                  'A plot type is one of "table", "heatmap".\nThe tab is unchanged.',
              });
              sinon.assert.neverCalledWithMatch(call, /^\.kxda\.steps/);
            });

            it("refuses plot settings for a table", async () => {
              const shown = await update({
                plot: { settings: { gradient: "log" } },
              });
              assert.deepStrictEqual(shown?.result, {
                kind: "error",
                message:
                  'Plot settings are for a plot, and the tab shows a table: give the plot type too, such as "heatmap".\nThe tab is unchanged.',
              });
            });

            it("refuses settings a heatmap hasn't, before changing anything", async () => {
              const shown = await update({
                plot: { type: "heatmap", settings: { bins: 3 } },
              });
              assert.deepStrictEqual(shown?.result, {
                kind: "error",
                message:
                  "A heatmap takes x, y and gradient, not bins.\nThe tab is unchanged.",
              });
              sinon.assert.neverCalledWithMatch(call, /^\.kxda\.steps/);
              sinon.assert.notCalled(draw);
            });

            it("says why it can't bin a column an agent names, binning nothing", async () => {
              const shown = await update({
                plot: { type: "heatmap", settings: { x: { column: "s" } } },
              });
              assert.deepStrictEqual(shown?.plot, {
                kind: "error",
                message:
                  "s isn't a numeric or temporal column of this value, so the heatmap can't bin it. Columns it can: a, b.",
              });
              sinon.assert.neverCalledWithMatch(call, /^\.kxda\.bins/);
              sinon.assert.notCalled(draw);
            });

            it("says why it can't bin a column an agent mistypes", async () => {
              const shown = await update({
                plot: { type: "heatmap", settings: { y: { column: "nope" } } },
              });
              assert.strictEqual(shown?.plot?.kind, "error");
              assert.match(
                (shown?.plot as { message: string }).message,
                /^nope isn't a numeric or temporal column/,
              );
              sinon.assert.notCalled(draw);
            });

            it("goes back to the table, and to the same heatmap without drawing it again", async () => {
              await update({ plot: { type: "heatmap" } });
              const table = await update({ plot: { type: "table" } });
              assert.strictEqual(table?.plot, undefined);
              assert.deepStrictEqual(shownAt().state.path, [
                { plotType: "heatmap" },
                { plotType: "table" },
              ]);
              assert.strictEqual(
                dataExplorerCommand.agentTab()?.plotType,
                "table",
              );

              const back = await update({ back: 1 });
              // Binned again, as the data on q may have changed, but drawn
              // from the picture kept
              sinon.assert.calledOnce(draw);
              assert.strictEqual(image(back?.plot).image, IMAGE);
            });

            it("drills into a cell, a bounds step on the path, drawn again over its rows", async () => {
              await update({ plot: { type: "heatmap" } });
              const shown = await update({ plotDrill: { x: 0, y: 1 } });
              const bounds = [
                { column: "a", minimum: 0, maximum: 9 },
                { column: "b", minimum: 5, maximum: 9 },
              ];
              sinon.assert.calledWith(
                call,
                `.kxda.steps["tab-1";(${HEATMAP};(enlist\`bounds)!enlist (\`column\`minimum\`maximum!(\`$"a";"0";"9");\`column\`minimum\`maximum!(\`$"b";"5";"9")))]`,
              );
              assert.deepStrictEqual(dataExplorerCommand.agentTab()?.path, [
                { plotType: "heatmap" },
                { bounds },
              ]);
              // Binned over the rows in the cell, the step after the bounds
              sinon.assert.calledWith(
                call,
                kxdaBinsCall(
                  "tab-1",
                  2,
                  { column: "a", scale: "linear", bins: 50 },
                  { column: "b", scale: "linear", bins: 50 },
                ),
              );
              assert.strictEqual(shown?.plot?.kind, "image");

              await update({ back: 1 });
              sinon.assert.calledWith(
                call,
                `.kxda.steps["tab-1";enlist ${HEATMAP}]`,
              );
            });

            it("drills into a band of values, without reading its bins", async () => {
              await update({ plot: { type: "heatmap" } });
              await update({ plotDrill: { y: { from: 63, to: 75 } } });
              assert.deepStrictEqual(dataExplorerCommand.agentTab()?.path, [
                { plotType: "heatmap" },
                { bounds: [{ column: "b", minimum: 63, maximum: 75 }] },
              ]);
            });

            it("won't drill before a heatmap is drawn", async () => {
              const shown = await update({ plotDrill: { x: 0, y: 0 } });
              assert.deepStrictEqual(shown?.result, {
                kind: "error",
                message:
                  "The tab doesn't show a plot to drill into: draw one first.\nThe tab is unchanged.",
              });
            });

            it("won't drill into a cell that holds no rows", async () => {
              await update({ plot: { type: "heatmap" } });
              call.resetHistory();
              const shown = await update({ plotDrill: { x: 1, y: 0 } });
              assert.deepStrictEqual(shown?.result, {
                kind: "error",
                message:
                  "The bins at x 1, y 0 hold no rows to drill into.\nThe tab is unchanged.",
              });
              sinon.assert.notCalled(call);
            });

            it("keeps the sort of the value shown through a plot type step", async () => {
              await update({ sort: { field: "a", direction: "descending" } });
              await update({ plot: { type: "heatmap" } });
              await update({ sort: { field: "a", direction: "ascending" } });
              sinon.assert.calledWith(
                call,
                `.kxda.steps["tab-1";((enlist\`sort)!enlist \`column\`direction!(\`$"a";\`asc);${HEATMAP})]`,
              );
              assert.deepStrictEqual(dataExplorerCommand.agentTab()?.sort, {
                field: "a",
                direction: "ascending",
              });
              await update({ back: 1 });
              sinon.assert.calledWith(
                call,
                `.kxda.steps["tab-1";enlist (enlist\`sort)!enlist \`column\`direction!(\`$"a";\`asc)]`,
              );
            });

            describe("a draw that fails", () => {
              it("says to load PyKX, with q's error", async () => {
                draw.resolves("Error: .pykx is not defined");
                const shown = await update({ plot: { type: "heatmap" } });
                const message =
                  shown?.plot?.kind === "error" ? shown.plot.message : "";
                assert.match(message, /^PyKX isn't loaded in this q process/);
                assert.ok(message.endsWith("\n\nError: .pykx is not defined"));
              });

              it("names a Python module that's missing", async () => {
                draw.resolves(
                  "Error: ModuleNotFoundError: No module named 'matplotlib'",
                );
                const shown = await update({ plot: { type: "heatmap" } });
                assert.match(
                  shown?.plot?.kind === "error" ? shown.plot.message : "",
                  /no module 'matplotlib'/,
                );
              });

              it("says when matplotlib gave no image", async () => {
                draw.resolves("not a picture");
                const shown = await update({ plot: { type: "heatmap" } });
                assert.deepStrictEqual(shown?.plot, {
                  kind: "error",
                  message: "matplotlib didn't return an image.",
                });
              });

              it("says when q's plot data can't be read, drawing nothing", async () => {
                grid = { counts: 3 };
                const shown = await update({ plot: { type: "heatmap" } });
                assert.deepStrictEqual(shown?.plot, {
                  kind: "error",
                  message:
                    "The kxda module gave plot data the Data Explorer could not read.",
                });
                sinon.assert.notCalled(draw);
              });

              it("says kxda isn't loaded when q has no .kxda.bins, and loads it next time", async () => {
                call.callsFake(async (code: string) => {
                  if (code.startsWith(".kxda.bins")) {
                    throw new Error(".kxda.bins");
                  }
                  return code.startsWith(".kxda.steps")
                    ? { ...plotInfo, step: 1, runtime: undefined }
                    : [7, 3];
                });
                const shown = await update({ plot: { type: "heatmap" } });
                const message =
                  shown?.plot?.kind === "error" ? shown.plot.message : "";
                assert.ok(message.startsWith(KXDA_NOT_LOADED), message);
                sinon.assert.called(forget);
              });

              it("offers the reload again when an older kxda of its own lacks what the Python reads", async () => {
                const stale = { how: <const>"stale", version: "1.0" };
                sinon
                  .stub(LocalConnection.prototype, "loadedKxda")
                  .returns(stale);
                sinon.stub(kxdaAccess, "loadBackendSetting").returns("ask");
                const warn = sinon
                  .stub(vscode.window, "showWarningMessage")
                  .resolves(undefined);
                draw.resolves("Error: QError: .kxda.plotted");
                const shown = await update({ plot: { type: "heatmap" } });
                await settle();
                assert.deepStrictEqual(shown?.plot, {
                  kind: "error",
                  message: explainKxdaNotLoaded(
                    "'.kxda.plotted",
                    "plotted",
                    stale,
                  ),
                });
                sinon.assert.calledOnce(warn);
                assert.deepStrictEqual(warn.firstCall.args.slice(1), [
                  "Reload kxda",
                  "Keep Using It",
                ]);
                // Kept: loading it again would find the same copy
                sinon.assert.notCalled(forget);

                // Each call that needs it offers it again
                await update({ plot: { settings: { gradient: "log" } } });
                await settle();
                sinon.assert.calledTwice(warn);
              });
            });

            describe("agentPlotImage", () => {
              it("gives the heatmap drawn", async () => {
                await update({ plot: { type: "heatmap" } });
                assert.deepStrictEqual(dataExplorerCommand.agentPlotImage(), {
                  image: IMAGE,
                });
              });

              it("says the tab shows a table", () => {
                const said = dataExplorerCommand.agentPlotImage();
                assert.ok(
                  "message" in said &&
                    said.message.startsWith(
                      "The tab shows a table, not a plot.",
                    ),
                );
              });

              it("says why the heatmap couldn't be drawn", async () => {
                draw.resolves("not a picture");
                await update({ plot: { type: "heatmap" } });
                assert.deepStrictEqual(dataExplorerCommand.agentPlotImage(), {
                  message:
                    "The heatmap couldn't be drawn:\nmatplotlib didn't return an image.",
                });
              });

              it("says the heatmap is still being drawn", async () => {
                let finish: (png: string) => void = () => undefined;
                draw.returns(new Promise((done) => (finish = done)));
                const drawing = update({ plot: { type: "heatmap" } });
                await settle();
                assert.deepStrictEqual(dataExplorerCommand.agentPlotImage(), {
                  message:
                    "The heatmap is still being drawn. Call get_data_explorer_state, then try again.",
                });
                finish(PNG);
                await drawing;
              });

              it("says there's no tab", () => {
                dataExplorerCommand.forgetHeldResult();
                assert.deepStrictEqual(dataExplorerCommand.agentPlotImage(), {
                  message: "No Data Explorer tab is open.",
                });
              });
            });

            describe("the tab's own plot controls", () => {
              it("shows the value as a heatmap, drawn at once", async () => {
                shownAt().handlers.plotType("heatmap");
                await settle();
                sinon.assert.calledWith(
                  call,
                  `.kxda.steps["tab-1";enlist ${HEATMAP}]`,
                );
                sinon.assert.calledWith(call, BINS_A_B);
                sinon.assert.calledOnce(draw);
                // Not bounded by an agent's timeout
                sinon.assert.neverCalledWith(
                  agent.bound,
                  draw.firstCall.returnValue,
                );
              });

              it("changes nothing for the plot type shown, or one it hasn't", async () => {
                call.resetHistory();
                shownAt().handlers.plotType("table");
                shownAt().handlers.plotType("pie");
                await settle();
                sinon.assert.notCalled(call);
              });

              it("keeps the form's settings as they change, drawing nothing", async () => {
                shownAt().handlers.plotType("heatmap");
                await settle();
                draw.resetHistory();
                shownAt().handlers.plotSettings("heatmap", { gradient: "log" });
                sinon.assert.calledOnce(keepPlot);
                assert.strictEqual(
                  keepPlot.firstCall.args[0].settings.heatmap.gradient,
                  "log",
                );
                assert.strictEqual(
                  dataExplorerCommand.agentTab()?.plot?.settings.heatmap
                    ?.gradient,
                  "log",
                );
                // A change that isn't a setting is left out
                shownAt().handlers.plotSettings("heatmap", { bins: 1 });
                sinon.assert.calledOnce(keepPlot);
                await settle();
                sinon.assert.notCalled(draw);
              });

              it("says on Plot why it can't bin a column, binning nothing", async () => {
                shownAt().handlers.plotType("heatmap");
                await settle();
                call.resetHistory();
                draw.resetHistory();
                shownAt().handlers.plot("heatmap", { x: { column: "s" } });
                await settle();
                assert.deepStrictEqual(setPlot.lastCall.args[0].result, {
                  kind: "error",
                  message:
                    "s isn't a numeric or temporal column of this value, so the heatmap can't bin it. Columns it can: a, b.",
                });
                sinon.assert.notCalled(call);
                sinon.assert.notCalled(draw);
              });

              it("draws the form's settings on Plot, or says what's wrong with them", async () => {
                shownAt().handlers.plotType("heatmap");
                await settle();
                shownAt().handlers.plot("heatmap", { x: { column: "b" } });
                await settle();
                sinon.assert.calledWith(
                  call,
                  kxdaBinsCall(
                    "tab-1",
                    1,
                    { column: "b", scale: "linear", bins: 50 },
                    { column: "b", scale: "linear", bins: 50 },
                  ),
                );
                sinon.assert.calledTwice(draw);

                shownAt().handlers.plot("heatmap", { bins: 2 });
                await settle();
                assert.deepStrictEqual(setPlot.lastCall.args[0].result, {
                  kind: "error",
                  message: "A heatmap takes x, y and gradient, not bins.",
                });
                sinon.assert.calledTwice(draw);
              });

              it("drills into the cell clicked", async () => {
                shownAt().handlers.plotType("heatmap");
                await settle();
                shownAt().handlers.plotDrill(1, 1);
                await settle();
                assert.deepStrictEqual(shownAt().state.path, [
                  { plotType: "heatmap" },
                  {
                    bounds: [
                      { column: "a", minimum: 10, maximum: 19 },
                      { column: "b", minimum: 5, maximum: 9 },
                    ],
                  },
                ]);
              });

              describe("the space for the plot", () => {
                let clock: sinon.SinonFakeTimers;

                beforeEach(async () => {
                  shownAt().handlers.plotType("heatmap");
                  await settle();
                  draw.resetHistory();
                  clock = sinon.useFakeTimers({
                    toFake: ["setTimeout", "clearTimeout"],
                  });
                });

                afterEach(() => clock.restore());

                it("draws the plot again once a larger space has settled", async () => {
                  setPlot.resetHistory();
                  const size = { width: 2400, height: 1200, scale: 1 };
                  shownAt().handlers.plotSize(size);
                  clock.tick(399);
                  shownAt().handlers.plotSize({ ...size, width: 2500 });
                  clock.tick(399);
                  await settle();
                  sinon.assert.notCalled(draw);
                  clock.tick(1);
                  await settle();
                  sinon.assert.calledOnce(draw);
                  assert.ok(
                    draw.firstCall.args[0].includes('\\"inchesWide\\":25,'),
                  );
                  // The image shown stays while it's drawn: no running
                  sinon.assert.calledOnce(setPlot);
                  assert.strictEqual(
                    setPlot.firstCall.args[0].result.kind,
                    "image",
                  );
                });

                it("only shrinks the image to a smaller space", async () => {
                  shownAt().handlers.plotSize({
                    width: 430,
                    height: 310,
                    scale: 1,
                  });
                  clock.tick(400);
                  await settle();
                  sinon.assert.notCalled(draw);
                });

                it("ignores a size that isn't one", async () => {
                  for (const size of [
                    undefined,
                    { width: 0, height: 900, scale: 1 },
                    { width: 3000, height: 900 },
                    { width: "3000", height: 900, scale: 1 },
                  ]) {
                    shownAt().handlers.plotSize(size);
                  }
                  clock.tick(400);
                  await settle();
                  sinon.assert.notCalled(draw);
                });
              });
            });
          });

          it("shows the empty table for blank q, without running it", async () => {
            const agent = agentOn(agentConn());
            const shown = await dataExplorerCommand.showAgentQuery(
              "conn",
              " ",
              agent,
            );
            assert.deepStrictEqual(shown, { result: { kind: "empty" } });
            sinon.assert.notCalled(agent.connection);
            sinon.assert.notCalled(open);
          });
        });

        it("isn't used on Insights", async () => {
          const conn = Object.create(InsightsConnection.prototype);
          conn.connLabel = "insights";
          resolve.resolves({ kind: "connection", conn });
          retrieve.returns(conn);
          sinon.stub(queryUtils, "needsScratchpad").resolves(<any>1);
          await dataExplorerCommand.openDataExplorer(editor("til 3"));
          sinon.assert.notCalled(ensure);
          sinon.assert.notCalled(open);
        });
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
      preventDefaultContextMenuItems: <const>true,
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

    it("asks the tab to copy its selection", () => {
      dataExplorerCommand.copyExplorerSelection();
      sinon.assert.calledWith(send, { command: "copy" });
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

describe("checkKxdaOnConnect", () => {
  let warn: sinon.SinonStub;

  function connection(label: string, found?: { how: string; version: string }) {
    const conn = Object.create(LocalConnection.prototype);
    conn.connLabel = label;
    sinon.stub(conn, "peekKxda").resolves(found);
    return conn;
  }

  beforeEach(() => {
    warn = sinon.stub(vscode.window, "showWarningMessage").resolves(undefined);
    sinon.stub(kxdaAccess, "loadBackendSetting").returns("ask");
  });

  afterEach(() => sinon.restore());

  it("offers to reload an older kxda of the extension's the process runs", async () => {
    await dataExplorerCommand.checkKxdaOnConnect(
      connection("connect-stale", { how: "stale", version: "1.0" }),
    );
    await settle();
    sinon.assert.calledOnce(warn);
    assert.ok(
      warn.firstCall.args[0].startsWith(
        "The kxda module on connect-stale is out of date: ",
      ),
    );
    assert.deepStrictEqual(warn.firstCall.args.slice(1), [
      "Reload kxda",
      "Keep Using It",
    ]);
  });

  it("leaves a process with the extension's own kxda, another, or none alone", async () => {
    for (const found of [
      { how: "found", version: "1.0" },
      { how: "reused", version: "1.0" },
      undefined,
    ]) {
      await dataExplorerCommand.checkKxdaOnConnect(
        connection(`connect-${found?.how}`, found),
      );
    }
    await settle();
    sinon.assert.notCalled(warn);
  });
});

describe("resetBackendPermissions", () => {
  afterEach(() => sinon.restore());

  it("forgets every saved answer, and says the explorer will ask again", async () => {
    const remove = sinon.stub(kxdaAccess, "removeAllBackendAccess").resolves();
    const notify = sinon.stub(notifications, "notify");
    await dataExplorerCommand.resetBackendPermissions();
    sinon.assert.calledOnce(remove);
    sinon.assert.calledOnce(notify);
    assert.match(notify.firstCall.args[0], /ask again/);
  });
});
