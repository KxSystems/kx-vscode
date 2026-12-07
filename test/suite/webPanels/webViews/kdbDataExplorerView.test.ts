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

import "../../../fixtures";
import * as assert from "assert";
import * as sinon from "sinon";

import {
  ExplorerColumn,
  ExplorerState,
  ExplorerTable,
} from "../../../../src/models/dataExplorer";
import { KdbDataExplorerView } from "../../../../src/webview/components/kdbDataExplorerView";

// The key that adds a cell to the selection, as the component reads it
const IS_MAC = navigator.userAgent.includes("Mac");
const TOGGLE = IS_MAC ? { metaKey: true } : { ctrlKey: true };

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

function tableOf(
  columns: ExplorerColumn[],
  rows: Record<string, string>[],
): ExplorerTable {
  return { columns, rows, total: rows.length, truncated: false, warnings: [] };
}

// Three rows: a sorts 2 0 1 ascending, b is text
const TABLE = tableOf(
  [
    column("a", { numeric: true }),
    column("b"),
    column("n", { drillable: true }),
  ],
  [
    { a: "3", b: "x", n: "1 2" },
    { a: "10", b: 'say "hi"', n: "" },
    { a: "1", b: "z\tw", n: "3 4" },
  ],
);

function state(more: Partial<ExplorerState> = {}): ExplorerState {
  return {
    query: "t",
    language: "q",
    connLabel: "conn",
    path: [],
    result: { kind: "table", table: TABLE },
    ...more,
  };
}

function mouse(more: Partial<MouseEvent> = {}) {
  return <MouseEvent>{
    button: 0,
    buttons: 1,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...more,
  };
}

describe("KdbDataExplorerView", () => {
  let view: any;
  let post: sinon.SinonStub;

  // What the extension would send the page
  function receive(data: any) {
    view.message(<MessageEvent>{ data });
  }

  function show(shown = state()) {
    receive({ command: "state", state: shown });
  }

  function posted(command: string) {
    return post
      .getCalls()
      .map((call) => call.args[0])
      .filter((message) => message.command === command);
  }

  const col = (field: string) => TABLE.columns.find((c) => c.field === field)!;

  beforeEach(() => {
    view = new KdbDataExplorerView();
    post = sinon.stub(view.vscode, "postMessage");
  });

  afterEach(() => {
    sinon.restore();
    for (const name of DOM_GLOBALS) delete (globalThis as any)[name];
  });

  // The page's focus, on nothing that types text, for the key and copy
  // handlers that leave the query bar's own alone
  const DOM_GLOBALS = ["document", "HTMLTextAreaElement", "HTMLInputElement"];
  function focusOutsideTextFields() {
    (globalThis as any).document = { activeElement: null };
    (globalThis as any).HTMLTextAreaElement = class {};
    (globalThis as any).HTMLInputElement = class {};
  }

  describe("state", () => {
    it("shows the state the extension sends", () => {
      const shown = state();
      show(shown);
      assert.strictEqual(view.explorer, shown);
    });

    it("starts each state unsorted, unfitted, unselected, on the first page", () => {
      show();
      view.sort = { field: "a", direction: "ascending" };
      view.fitted = "all";
      view.selectOnly({ row: 0, field: "a" });
      view.page = 3;
      show(state({ query: "u" }));
      assert.strictEqual(view.sort, undefined);
      assert.deepStrictEqual([...view.fitted], []);
      assert.strictEqual(view.selection.size, 0);
      assert.strictEqual(view.anchor, undefined);
      assert.strictEqual(view.page, 0);
    });

    it("puts a new query in the bar, over what was typed", () => {
      view.queryBar = { value: "typed" };
      show(state({ query: "u", result: { kind: "running" } }));
      assert.strictEqual(view.queryBar.value, "u");
    });

    it("leaves what was typed when only the result comes in", () => {
      view.queryBar = { value: "" };
      show(state({ result: { kind: "running" } }));
      view.queryBar.value = "typed meanwhile";
      show(state());
      assert.strictEqual(view.queryBar.value, "typed meanwhile");
    });

    it("puts a blank query in the bar for the empty table", () => {
      view.queryBar = { value: "typed" };
      show(state({ query: "", result: { kind: "empty" } }));
      assert.strictEqual(view.queryBar.value, "");
    });
  });

  describe("column widths", () => {
    beforeEach(() => show());

    it("fits one column, then another", () => {
      receive({ command: "fitColumns", field: "a" });
      receive({ command: "fitColumns", field: "b" });
      assert.deepStrictEqual([...view.fitted], ["a", "b"]);
    });

    it("fits every column", () => {
      receive({ command: "fitColumns" });
      assert.strictEqual(view.fitted, "all");
      receive({ command: "fitColumns", field: "a" });
      assert.strictEqual(view.fitted, "all");
    });

    it("resets the widths", () => {
      receive({ command: "fitColumns" });
      receive({ command: "resetColumnWidths" });
      assert.deepStrictEqual([...view.fitted], []);
    });

    it("cuts long values at 40 characters until fitted", () => {
      const long = tableOf([column("v")], [{ v: "x".repeat(500) }]);
      show(state({ result: { kind: "table", table: long } }));
      assert.deepStrictEqual(view.columnWidths(long), [40]);
      receive({ command: "fitColumns", field: "v" });
      assert.deepStrictEqual(view.columnWidths(long), [500]);
    });

    it("never cuts below the header, and keeps a short column readable", () => {
      const narrow = tableOf(
        [column("a_long_name"), column("v")],
        [{ a_long_name: "1", v: "" }],
      );
      // The name and room for the sort arrow; at least 3 characters
      assert.deepStrictEqual(view.columnWidths(narrow), [13, 3]);
    });

    it("measures the longest line of a value of several lines", () => {
      const lines = tableOf([column("v")], [{ v: "abcdef\nab" }]);
      assert.deepStrictEqual(view.columnWidths(lines), [6]);
    });
  });

  describe("sorting", () => {
    beforeEach(() => show());

    function order() {
      return view.displayOrder(TABLE);
    }

    it("cycles a header from unsorted to descending, ascending and back", () => {
      view.cycleSort(col("a"));
      assert.deepStrictEqual(view.sort, {
        field: "a",
        direction: "descending",
      });
      view.cycleSort(col("a"));
      assert.deepStrictEqual(view.sort, { field: "a", direction: "ascending" });
      view.cycleSort(col("a"));
      assert.strictEqual(view.sort, undefined);
    });

    it("starts another column at descending", () => {
      view.cycleSort(col("a"));
      view.cycleSort(col("a"));
      view.cycleSort(col("b"));
      assert.deepStrictEqual(view.sort, {
        field: "b",
        direction: "descending",
      });
    });

    it("goes back to the first page", () => {
      view.page = 1;
      view.cycleSort(col("a"));
      assert.strictEqual(view.page, 0);
    });

    it("sorts numbers by value", () => {
      view.sort = { field: "a", direction: "ascending" };
      assert.deepStrictEqual(order(), [2, 0, 1]);
      view.sort = { field: "a", direction: "descending" };
      assert.deepStrictEqual(order(), [1, 0, 2]);
    });

    it("shows the rows unsorted with no sort", () => {
      assert.deepStrictEqual(order(), [0, 1, 2]);
    });

    it("uses the order q gave for the column", () => {
      const table = tableOf(
        [column("s", { order: [1, 2, 0] })],
        [{ s: "c" }, { s: "a" }, { s: "b" }],
      );
      show(state({ result: { kind: "table", table } }));
      view.sort = { field: "s", direction: "ascending" };
      assert.deepStrictEqual(view.displayOrder(table), [1, 2, 0]);
    });

    it("puts numbers before text and blanks last", () => {
      const table = tableOf(
        [column("v")],
        [{ v: "" }, { v: "b" }, { v: "2" }, { v: "a" }, { v: "10" }],
      );
      show(state({ result: { kind: "table", table } }));
      view.sort = { field: "v", direction: "ascending" };
      assert.deepStrictEqual(view.displayOrder(table), [2, 4, 3, 1, 0]);
    });

    it("compares text with its numbers by value", () => {
      const table = tableOf(
        [column("v")],
        [{ v: "row10" }, { v: "row9" }, { v: "row1" }],
      );
      show(state({ result: { kind: "table", table } }));
      view.sort = { field: "v", direction: "ascending" };
      assert.deepStrictEqual(view.displayOrder(table), [2, 1, 0]);
    });

    it("keeps equal values in their order when descending, as xdesc does", () => {
      const table = tableOf(
        [column("k")],
        [{ k: "1" }, { k: "2" }, { k: "1" }, { k: "2" }, { k: "1" }],
      );
      show(state({ result: { kind: "table", table } }));
      view.sort = { field: "k", direction: "ascending" };
      assert.deepStrictEqual(view.displayOrder(table), [0, 2, 4, 1, 3]);
      view.sort = { field: "k", direction: "descending" };
      assert.deepStrictEqual(view.displayOrder(table), [1, 3, 0, 2, 4]);
    });

    it("keeps equal values in q's order when descending by q's order", () => {
      const table = tableOf(
        [column("k", { order: [1, 3, 0, 2] })],
        [{ k: "b" }, { k: "a" }, { k: "b" }, { k: "a" }],
      );
      show(state({ result: { kind: "table", table } }));
      view.sort = { field: "k", direction: "descending" };
      assert.deepStrictEqual(view.displayOrder(table), [0, 2, 1, 3]);
    });

    it("ignores a sort by a column the table does not have", () => {
      view.sort = { field: "gone", direction: "ascending" };
      assert.deepStrictEqual(order(), [0, 1, 2]);
    });

    describe("asked by the extension", () => {
      it("sorts, and reports what it shows", () => {
        receive({ command: "sort", field: "a", direction: "ascending" });
        assert.deepStrictEqual(view.sort, {
          field: "a",
          direction: "ascending",
        });
        const [report] = posted("view");
        assert.deepStrictEqual(report.view.sort, {
          field: "a",
          direction: "ascending",
        });
      });

      it("takes the sort off with no direction", () => {
        view.sort = { field: "a", direction: "ascending" };
        receive({ command: "sort", field: "a" });
        assert.strictEqual(view.sort, undefined);
      });

      it("leaves the table for an unknown column, and still reports", () => {
        view.sort = { field: "a", direction: "ascending" };
        receive({ command: "sort", field: "gone", direction: "descending" });
        assert.deepStrictEqual(view.sort, {
          field: "a",
          direction: "ascending",
        });
        assert.strictEqual(posted("view").length, 1);
      });
    });
  });

  describe("paging", () => {
    function rows(n: number) {
      return tableOf(
        [column("i")],
        Array.from({ length: n }, (_, i) => ({ i: `${i}` })),
      );
    }

    it("has 250 rows to a page", () => {
      show(state({ result: { kind: "table", table: rows(501) } }));
      assert.strictEqual(view.pages, 3);
      show(state({ result: { kind: "table", table: rows(250) } }));
      assert.strictEqual(view.pages, 1);
    });

    it("has one page with no table", () => {
      show(state({ result: { kind: "empty" } }));
      assert.strictEqual(view.pages, 1);
    });

    it("keeps to the pages there are", () => {
      show(state({ result: { kind: "table", table: rows(501) } }));
      view.goTo(9);
      assert.strictEqual(view.page, 2);
      view.goTo(-1);
      assert.strictEqual(view.page, 0);
    });
  });

  describe("selection", () => {
    beforeEach(() => show());

    function selected() {
      return [...view.selection].sort();
    }

    it("selects one cell on a click", () => {
      view.cellDown(mouse(), 1, col("b"));
      assert.deepStrictEqual(selected(), ["1\tb"]);
    });

    it("selects the block from the last cell clicked with Shift", () => {
      view.cellDown(mouse(), 0, col("a"));
      view.cellDown(mouse({ shiftKey: true }), 1, col("b"));
      assert.deepStrictEqual(selected(), ["0\ta", "0\tb", "1\ta", "1\tb"]);
    });

    it("selects a block in the rows' sorted order", () => {
      view.sort = { field: "a", direction: "ascending" };
      // Shown 2, 0, 1: from row 2 to row 0 is the top two shown
      view.cellDown(mouse(), 2, col("a"));
      view.cellDown(mouse({ shiftKey: true }), 0, col("a"));
      assert.deepStrictEqual(selected(), ["0\ta", "2\ta"]);
    });

    it("adds and takes away a cell with Ctrl (⌘ on macOS)", () => {
      view.cellDown(mouse(), 0, col("a"));
      view.cellDown(mouse(TOGGLE), 2, col("b"));
      assert.deepStrictEqual(selected(), ["0\ta", "2\tb"]);
      view.cellDown(mouse(TOGGLE), 0, col("a"));
      assert.deepStrictEqual(selected(), ["2\tb"]);
    });

    it("adds a block to the selection with Shift and Ctrl", () => {
      view.cellDown(mouse(), 2, col("n"));
      view.cellDown(mouse(TOGGLE), 0, col("a"));
      view.cellDown(mouse({ shiftKey: true, ...TOGGLE }), 1, col("a"));
      assert.deepStrictEqual(selected(), ["0\ta", "1\ta", "2\tn"]);
    });

    it("selects the block a drag covers", () => {
      view.cellDown(mouse(), 0, col("a"));
      view.cellEnter(mouse(), 2, col("b"));
      assert.strictEqual(view.selection.size, 6);
      view.endDrag();
      view.cellEnter(mouse(), 0, col("a"));
      assert.strictEqual(view.selection.size, 6);
    });

    it("keeps the selection on a right-click inside it", () => {
      view.cellDown(mouse(), 0, col("a"));
      view.cellDown(mouse({ shiftKey: true }), 1, col("b"));
      view.cellDown(mouse({ button: 2 }), 1, col("a"));
      assert.strictEqual(view.selection.size, 4);
    });

    it("selects the cell a right-click outside it is on", () => {
      view.cellDown(mouse(), 0, col("a"));
      view.cellDown(mouse({ button: 2 }), 2, col("b"));
      assert.deepStrictEqual(selected(), ["2\tb"]);
    });

    it("clears on Escape", () => {
      view.cellDown(mouse(), 0, col("a"));
      focusOutsideTextFields();
      view.keydown(<KeyboardEvent>{ key: "Escape" });
      assert.strictEqual(view.selection.size, 0);
    });

    describe("copying", () => {
      it("copies the selection as tab-separated rows, in the order shown", () => {
        view.sort = { field: "a", direction: "ascending" };
        view.cellDown(mouse(), 2, col("a"));
        view.cellDown(mouse({ shiftKey: true }), 0, col("b"));
        assert.strictEqual(view.selectionText(TABLE), '1\t"z\tw"\n3\tx');
      });

      it("leaves a cell in the block that is not selected blank", () => {
        view.cellDown(mouse(), 0, col("a"));
        view.cellDown(mouse(TOGGLE), 1, col("b"));
        assert.strictEqual(view.selectionText(TABLE), '3\t\n\t"say ""hi"""');
      });

      it("puts the selection on the clipboard on a copy event", () => {
        focusOutsideTextFields();
        view.cellDown(mouse(), 0, col("b"));
        const setData = sinon.stub();
        const preventDefault = sinon.stub();
        view.copy(<any>{ clipboardData: { setData }, preventDefault });
        sinon.assert.calledWith(setData, "text/plain", "x");
        sinon.assert.calledOnce(preventDefault);
      });

      it("leaves a copy with nothing selected alone", () => {
        const preventDefault = sinon.stub();
        view.copy(<any>{ clipboardData: {}, preventDefault });
        sinon.assert.notCalled(preventDefault);
      });
    });

    describe("reporting", () => {
      it("tells the extension what the table shows when it changes", () => {
        view.cellDown(mouse(), 1, col("b"));
        view.reportView();
        view.reportView();
        const reports = posted("view");
        assert.strictEqual(reports.length, 1);
        assert.deepStrictEqual(reports[0].view, {
          sort: undefined,
          page: 0,
          pages: 1,
          selectedCount: 1,
          selected: [{ row: 1, field: "b" }],
          fitted: [],
        });
      });

      it("lists at most 100 selected cells, and counts them all", () => {
        const many = tableOf(
          [column("i")],
          Array.from({ length: 150 }, (_, i) => ({ i: `${i}` })),
        );
        show(state({ result: { kind: "table", table: many } }));
        view.cellDown(mouse(), 0, many.columns[0]);
        view.cellDown(mouse({ shiftKey: true }), 149, many.columns[0]);
        view.reportView();
        const [report] = posted("view");
        assert.strictEqual(report.view.selectedCount, 150);
        assert.strictEqual(report.view.selected.length, 100);
      });
    });
  });

  describe("drilling", () => {
    beforeEach(() => show(state({ path: [{ row: 5, field: "x" }] })));

    it("drills into a nested value on a plain click", () => {
      view.cellClick(mouse(), TABLE, 0, col("n"));
      assert.deepStrictEqual(posted("drill"), [
        {
          command: "drill",
          path: [
            { row: 5, field: "x" },
            { row: 0, field: "n" },
          ],
        },
      ]);
    });

    it("selects instead with Shift, Ctrl, Alt or another button", () => {
      for (const more of [
        { shiftKey: true },
        TOGGLE,
        { altKey: true },
        { button: 2 },
      ]) {
        view.cellClick(mouse(more), TABLE, 0, col("n"));
      }
      assert.deepStrictEqual(posted("drill"), []);
    });

    it("does not drill into an empty cell, or a column of plain values", () => {
      view.cellClick(mouse(), TABLE, 1, col("n"));
      view.cellClick(mouse(), TABLE, 0, col("a"));
      assert.deepStrictEqual(posted("drill"), []);
    });
  });

  describe("query bar", () => {
    const runKey = IS_MAC ? { metaKey: true } : { ctrlKey: true };

    function key(more: Partial<KeyboardEvent>) {
      return <KeyboardEvent>(<unknown>{
        key: "d",
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        preventDefault: sinon.stub(),
        stopPropagation: sinon.stub(),
        ...more,
      });
    }

    it("runs its q on Ctrl+D (⌘D on macOS), keeping the key from VS Code", () => {
      view.queryBar = { value: "til 3" };
      const event = key(runKey);
      view.barKeydown(event);
      assert.deepStrictEqual(posted("run"), [
        { command: "run", query: "til 3" },
      ]);
      sinon.assert.calledOnce(event.preventDefault as sinon.SinonStub);
      sinon.assert.calledOnce(event.stopPropagation as sinon.SinonStub);
    });

    it("runs on Ctrl+D with Caps Lock on", () => {
      view.queryBar = { value: "1" };
      view.barKeydown(key({ ...runKey, key: "D" }));
      assert.strictEqual(posted("run").length, 1);
    });

    it("leaves other keys to the text box", () => {
      view.queryBar = { value: "1" };
      for (const more of [
        { key: "d" },
        { ...runKey, key: "Enter" },
        { ...runKey, shiftKey: true },
        { ...runKey, altKey: true },
      ]) {
        const event = key(more);
        view.barKeydown(event);
        sinon.assert.notCalled(event.preventDefault as sinon.SinonStub);
      }
      assert.deepStrictEqual(posted("run"), []);
    });

    it("runs blank q when the bar is not drawn yet", () => {
      view.runBar();
      assert.deepStrictEqual(posted("run"), [{ command: "run", query: "" }]);
    });
  });
});
