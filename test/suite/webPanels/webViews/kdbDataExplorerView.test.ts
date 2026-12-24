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
import { nothing } from "lit";
import * as sinon from "sinon";

import {
  ExplorerColumn,
  ExplorerState,
  ExplorerTable,
  HeatmapGrid,
  HeatmapSettings,
  PlotLayout,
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
  const DOM_GLOBALS = [
    "document",
    "HTMLTextAreaElement",
    "HTMLInputElement",
    "HTMLElement",
    "ClipboardItem",
  ];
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

  describe("a result gone from q", () => {
    const expired = state({
      result: { kind: "expired", message: "This result is no longer kept" },
    });

    it("says so, with a button that runs the query again", () => {
      show(expired);
      const notice: any = view.renderNotice();
      assert.ok(notice.strings.join("").includes("Run again"));
      assert.deepStrictEqual(notice.values[0], "This result is no longer kept");
      notice.values[1]();
      assert.deepStrictEqual(posted("rerun"), [{ command: "rerun" }]);
    });

    it("draws no table, which the notice explains", () => {
      show(expired);
      assert.strictEqual(view.renderBody(), nothing);
    });
  });

  describe("body", () => {
    it("draws no table under an error, which the notice explains", () => {
      show(state({ result: { kind: "error", message: "lost" } }));
      assert.strictEqual(view.renderBody(), nothing);
    });

    it("draws the table's outline for an empty result", () => {
      show(state({ query: "", result: { kind: "empty" } }));
      assert.notStrictEqual(view.renderBody(), nothing);
    });
  });

  describe("status line", () => {
    const at = new Date(2026, 11, 10, 14, 5).getTime();
    const time = new Date(at).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });

    // The text a template would show, its parts and values in order
    function text(template: any) {
      return template.strings
        .map((part: string, i: number) =>
          i < template.values.length ? part + template.values[i] : part,
        )
        .join("")
        .replace(/\s+/g, " ");
    }

    it("isn't there for a result that says nothing of its run", () => {
      show();
      assert.strictEqual(view.renderRan(), nothing);
    });

    it("isn't there while the query runs", () => {
      show(
        state({
          result: { kind: "running" },
          ran: { ms: 5, at, cached: true },
        }),
      );
      assert.strictEqual(view.renderRan(), nothing);
    });

    it("says how long the query took, when, and that it is cached", () => {
      show(state({ ran: { ms: 4210, at, cached: true } }));
      assert.ok(
        text(view.renderRan()).includes(`>Ran in 4.2 s at ${time} · cached<`),
      );
    });

    it("gives ms under a second, and under 1 ms for 0", () => {
      show(state({ ran: { ms: 12, at, cached: true } }));
      assert.match(text(view.renderRan()), /Ran in 12 ms at/);
      show(state({ ran: { ms: 0, at, cached: true } }));
      assert.match(text(view.renderRan()), /Ran in under 1 ms at/);
    });

    it("gives the note of a result that isn't kept, such as Insights'", () => {
      show(
        state({
          ran: { ms: 1300, at, cached: false, note: "not cached on Insights" },
        }),
      );
      assert.ok(
        text(view.renderRan()).includes(
          `>Ran in 1.3 s at ${time} · not cached on Insights<`,
        ),
      );
    });

    it("says a result that isn't kept is not cached", () => {
      show(state({ ran: { ms: 12, at, cached: false } }));
      assert.match(text(view.renderRan()), /· not cached</);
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

    describe("a result kept on q", () => {
      // Page `page` of a kept result of `count` rows, holding two of them
      function kept(page: number, count = 1000): ExplorerState {
        const offset = page * 250;
        const table = tableOf(
          [
            column("index", { name: "#" }),
            column("x"),
            column("n", { drillable: true }),
          ],
          [
            { index: `${offset}`, x: "a", n: "1 2" },
            { index: `${offset + 1}`, x: "b", n: "3 4" },
          ],
        );
        table.total = count;
        table.page = { offset, count, rowIds: [offset, offset + 1] };
        return state({ result: { kind: "table", table } });
      }

      it("pages through every row q holds, not the rows it was sent", () => {
        show(kept(0));
        assert.strictEqual(view.pages, 4);
      });

      it("asks the extension for another page, keeping this one meanwhile", () => {
        show(kept(0));
        view.goTo(2);
        assert.deepStrictEqual(posted("page"), [{ command: "page", page: 2 }]);
        assert.strictEqual(view.page, 2);
        assert.strictEqual(view.loadingPage, 2);
      });

      it("doesn't ask for the page it holds", () => {
        show(kept(1));
        view.page = 1;
        view.goTo(1);
        assert.deepStrictEqual(posted("page"), []);
        assert.strictEqual(view.loadingPage, undefined);
      });

      it("keeps the widths when the page comes, but not the selection", () => {
        show(kept(0));
        view.fitted = new Set(["x"]);
        view.goTo(3);
        view.selectOnly({ row: 0, field: "x" });
        const next = kept(3);
        (<any>next.result).table.page.sort = {
          field: "x",
          direction: "ascending",
        };
        show(next);
        assert.strictEqual(view.page, 3);
        assert.strictEqual(view.loadingPage, undefined);
        assert.deepStrictEqual(view.sort, {
          field: "x",
          direction: "ascending",
        });
        assert.deepStrictEqual([...view.fitted], ["x"]);
        assert.strictEqual(view.selection.size, 0);
      });

      it("starts again on the first page for a new query", () => {
        show(kept(3));
        view.page = 3;
        show({ ...kept(0), query: "u" });
        assert.strictEqual(view.page, 0);
      });

      it("drills into a cell by its row in the result", () => {
        const shown = kept(2);
        show(shown);
        const table = (<any>shown.result).table;
        view.cellClick(mouse(), table, 1, table.columns[2]);
        assert.deepStrictEqual(posted("drill"), [
          { command: "drill", path: [{ row: 501, field: "n" }] },
        ]);
      });

      it("reports a selected cell by its row in the result", () => {
        show(kept(2));
        view.selectOnly({ row: 1, field: "x" });
        view.reportView(true);
        const [report] = posted("view").slice(-1);
        assert.deepStrictEqual(report.view.selected, [
          { row: 501, field: "x" },
        ]);
      });

      it("asks q to sort on a header click, rather than sorting the page", () => {
        const shown = kept(2);
        show(shown);
        view.page = 2;
        const table = (<any>shown.result).table;
        view.cycleSort(table.columns[1]);
        assert.deepStrictEqual(posted("sort"), [
          { command: "sort", field: "x", direction: "descending" },
        ]);
        assert.strictEqual(view.sort, undefined);
        assert.strictEqual(view.loadingPage, 0);
        // The rows come in q's order
        view.sort = { field: "x", direction: "ascending" };
        assert.strictEqual(view.sortedOrder(table), undefined);
      });

      it("moves a header on from the sort q applied", () => {
        const next = kept(0);
        const table = (<any>next.result).table;
        table.page.sort = { field: "x", direction: "descending" };
        show(next);
        view.cycleSort(table.columns[1]);
        assert.deepStrictEqual(posted("sort"), [
          { command: "sort", field: "x", direction: "ascending" },
        ]);
      });

      it("reports an extension's sort once q's sorted page comes", () => {
        show(kept(0));
        post.resetHistory();
        receive({ command: "sort", field: "x", direction: "ascending" });
        assert.deepStrictEqual(posted("view"), []);
        assert.deepStrictEqual(posted("sort"), [
          { command: "sort", field: "x", direction: "ascending" },
        ]);
        const next = kept(0);
        (<any>next.result).table.page.sort = {
          field: "x",
          direction: "ascending",
        };
        show(next);
        const [report] = posted("view");
        assert.deepStrictEqual(report.view.sort, {
          field: "x",
          direction: "ascending",
        });
      });

      it("reports an unknown column's sort at once, sorting nothing", () => {
        show(kept(0));
        post.resetHistory();
        receive({ command: "sort", field: "nope", direction: "ascending" });
        assert.deepStrictEqual(posted("sort"), []);
        assert.strictEqual(posted("view").length, 1);
      });

      it("says nothing of a cut while every row can be paged to", () => {
        show(kept(0));
        assert.strictEqual(view.renderNotice(), nothing);
      });

      it("says how many rows were kept of a cut result", () => {
        const cut = kept(0, 600);
        const table = (<any>cut.result).table;
        table.total = 900;
        table.truncated = true;
        show(cut);
        assert.notStrictEqual(view.renderNotice(), nothing);
      });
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
        assert.strictEqual(view.copyText(TABLE), '1\t"z\tw"\n3\tx');
      });

      it("leaves a cell in the block that is not selected blank", () => {
        view.cellDown(mouse(), 0, col("a"));
        view.cellDown(mouse(TOGGLE), 1, col("b"));
        assert.strictEqual(view.copyText(TABLE), '3\t\n\tsay "hi"');
      });

      it("copies one cell as its value, quotes and tabs unquoted", () => {
        view.cellDown(mouse(), 1, col("b"));
        assert.strictEqual(view.copyText(TABLE), 'say "hi"');
        view.cellDown(mouse(), 2, col("b"));
        assert.strictEqual(view.copyText(TABLE), "z\tw");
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

    describe("headers", () => {
      // A table with the row numbers' `#` column first
      const NUMBERED = tableOf(
        [column("#"), column("a"), column("b")],
        [
          { "#": "0", a: "1", b: "x" },
          { "#": "1", a: "2", b: "line one\nline two" },
        ],
      );
      const numbered = (field: string) =>
        NUMBERED.columns.find((c) => c.field === field)!;

      function headers() {
        return [...view.headerSelection].sort();
      }

      it("selects nothing on a plain click, which sorts", () => {
        view.headerDown(mouse(), col("a"));
        view.headerClick(col("a"));
        assert.deepStrictEqual(headers(), []);
        assert.deepStrictEqual(view.sort, {
          field: "a",
          direction: "descending",
        });
      });

      it("selects the headers a drag covers, and does not sort", () => {
        view.headerDown(mouse(), col("a"));
        view.headerEnter(mouse(), col("n"));
        view.headerClick(col("a"));
        assert.deepStrictEqual(headers(), ["a", "b", "n"]);
        assert.strictEqual(view.sort, undefined);
      });

      it("selects with Shift and Ctrl (⌘ on macOS), and does not sort", () => {
        view.headerDown(mouse(TOGGLE), col("a"));
        view.headerClick(col("a"));
        view.headerDown(mouse({ shiftKey: true }), col("b"));
        view.headerClick(col("b"));
        assert.deepStrictEqual(headers(), ["a", "b"]);
        view.headerDown(mouse(TOGGLE), col("a"));
        assert.deepStrictEqual(headers(), ["b"]);
        assert.strictEqual(view.sort, undefined);
      });

      it("selects the row numbers' header too", () => {
        show(state({ result: { kind: "table", table: NUMBERED } }));
        view.headerDown(mouse(), numbered("#"));
        view.headerEnter(mouse(), numbered("a"));
        assert.deepStrictEqual(headers(), ["#", "a"]);
        assert.strictEqual(view.copyText(NUMBERED), "#\ta");
      });

      it("selects headers and cells with a drag from a header into the cells", () => {
        view.headerDown(mouse(), col("a"));
        view.cellEnter(mouse(), 1, col("b"));
        assert.deepStrictEqual(headers(), ["a", "b"]);
        assert.deepStrictEqual(selected(), ["0\ta", "0\tb", "1\ta", "1\tb"]);
        assert.strictEqual(view.copyText(TABLE), 'a\tb\n3\tx\n10\tsay "hi"');
      });

      it("selects headers and cells with a drag from a cell up into the headers", () => {
        view.cellDown(mouse(), 1, col("b"));
        view.headerEnter(mouse(), col("a"));
        assert.deepStrictEqual(headers(), ["a", "b"]);
        assert.deepStrictEqual(selected(), ["0\ta", "0\tb", "1\ta", "1\tb"]);
      });

      it("selects headers and cells with Shift from a header to a cell", () => {
        view.headerDown(mouse(TOGGLE), col("b"));
        view.cellDown(mouse({ shiftKey: true }), 0, col("a"));
        assert.deepStrictEqual(headers(), ["a", "b"]);
        assert.deepStrictEqual(selected(), ["0\ta", "0\tb"]);
      });

      it("adds a header to the cells with Ctrl, a blank above an unselected one", () => {
        view.cellDown(mouse(), 0, col("a"));
        view.headerDown(mouse(TOGGLE), col("b"));
        assert.deepStrictEqual(headers(), ["b"]);
        assert.deepStrictEqual(selected(), ["0\ta"]);
        assert.strictEqual(view.copyText(TABLE), "\tb\n3\t");
      });

      it("drops the headers on a plain click on a cell", () => {
        view.headerDown(mouse(TOGGLE), col("a"));
        view.cellDown(mouse(), 1, col("b"));
        assert.deepStrictEqual(headers(), []);
        assert.deepStrictEqual(selected(), ["1\tb"]);
      });

      it("selects only the header a right-click outside the selection is on", () => {
        view.cellDown(mouse(), 0, col("a"));
        view.headerDown(mouse({ button: 2 }), col("b"));
        assert.deepStrictEqual(headers(), ["b"]);
        assert.deepStrictEqual(selected(), []);
      });

      it("keeps the selection on a right-click on a selected header", () => {
        view.headerDown(mouse(), col("a"));
        view.cellEnter(mouse(), 1, col("b"));
        view.headerDown(mouse({ button: 2 }), col("b"));
        assert.deepStrictEqual(headers(), ["a", "b"]);
        assert.strictEqual(view.selection.size, 4);
      });

      it("clears the headers on Escape", () => {
        view.headerDown(mouse(TOGGLE), col("a"));
        focusOutsideTextFields();
        view.keydown(<KeyboardEvent>{ key: "Escape" });
        assert.deepStrictEqual(headers(), []);
      });

      it("puts headers and cells on the clipboard as text and as a table", () => {
        show(state({ result: { kind: "table", table: NUMBERED } }));
        focusOutsideTextFields();
        view.headerDown(mouse(), numbered("#"));
        view.cellEnter(mouse(), 1, numbered("b"));
        const setData = sinon.stub();
        view.copy(<any>{ clipboardData: { setData }, preventDefault() {} });
        sinon.assert.calledWith(
          setData,
          "text/plain",
          '#\ta\tb\n0\t1\tx\n1\t2\t"line one\nline two"',
        );
        const html = setData
          .getCalls()
          .find((call) => call.args[0] === "text/html")!.args[1];
        assert.ok(html.includes("<tr><td>#</td><td>a</td><td>b</td></tr>"));
        // A value of several lines stays in one cell
        assert.ok(
          html.includes(
            '<td>line one<br style="mso-data-placement:same-cell">line two</td>',
          ),
        );
        assert.ok(!html.includes("<th"));
      });

      it("escapes values in the table form", () => {
        const odd = tableOf([column("a")], [{ a: '<b>&"' }]);
        show(state({ result: { kind: "table", table: odd } }));
        focusOutsideTextFields();
        view.cellDown(mouse(), 0, odd.columns[0]);
        const setData = sinon.stub();
        view.copy(<any>{ clipboardData: { setData }, preventDefault() {} });
        sinon.assert.calledWith(
          setData,
          "text/html",
          sinon.match("<td>&lt;b&gt;&amp;&quot;</td>"),
        );
      });
    });

    describe("the menu's Copy", () => {
      let write: sinon.SinonStub;

      beforeEach(() => {
        write = sinon.stub();
        Object.defineProperty(navigator, "clipboard", {
          value: { write },
          configurable: true,
        });
        (globalThis as any).ClipboardItem = class {
          constructor(public items: Record<string, Blob>) {}
        };
      });

      afterEach(() => {
        delete (navigator as any).clipboard;
      });

      it("writes the selection to the clipboard as text and as a table", async () => {
        write.resolves();
        view.cellDown(mouse(), 0, col("b"));
        receive({ command: "copy" });
        sinon.assert.calledOnce(write);
        const [item] = write.firstCall.args[0];
        assert.strictEqual(await item.items["text/plain"].text(), "x");
        assert.ok(
          (await item.items["text/html"].text()).includes("<td>x</td>"),
        );
        assert.deepStrictEqual(posted("copy"), []);
      });

      it("hands the text to the extension when the page can't reach the clipboard", async () => {
        write.rejects(new Error("not allowed"));
        view.cellDown(mouse(), 0, col("b"));
        receive({ command: "copy" });
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepStrictEqual(posted("copy"), [
          { command: "copy", text: "x" },
        ]);
      });

      it("copies nothing with nothing selected", () => {
        receive({ command: "copy" });
        sinon.assert.notCalled(write);
        assert.deepStrictEqual(posted("copy"), []);
      });
    });

    describe("clicking away", () => {
      // Stand-ins for the elements a click goes through
      class Element {
        dataset: Record<string, string> = {};
        constructor(
          public tagName: string,
          public classes: string[] = [],
        ) {}
        classList = { contains: (name: string) => this.classes.includes(name) };
      }

      function click(...path: Element[]) {
        view.clickAway(<any>{ button: 0, composedPath: () => [...path, view] });
      }

      beforeEach(() => {
        (globalThis as any).HTMLElement = Element;
        view.cellDown(mouse(), 0, col("a"));
        view.headerDown(mouse(TOGGLE), col("b"));
      });

      it("clears the selection on a click beside or below the table", () => {
        click(new Element("DIV", ["grid"]));
        assert.strictEqual(view.selection.size, 0);
        assert.strictEqual(view.headerSelection.size, 0);
      });

      it("clears it on a click on the space filling out a row", () => {
        click(new Element("TD", ["filler"]), new Element("TR"));
        assert.strictEqual(view.selection.size, 0);
      });

      it("keeps it on a click on a cell or a header", () => {
        click(new Element("DIV", ["cell"]), new Element("TD"));
        click(new Element("BUTTON", ["sort"]), new Element("TH"));
        assert.strictEqual(view.selection.size, 1);
        assert.strictEqual(view.headerSelection.size, 1);
      });

      it("keeps it on a click in the query bar or on the pager", () => {
        click(new Element("TEXTAREA"), new Element("DIV", ["bar"]));
        click(new Element("BUTTON"), new Element("DIV", ["pager"]));
        assert.strictEqual(view.selection.size, 1);
        assert.strictEqual(view.headerSelection.size, 1);
      });

      it("keeps it on a right-click, for the menu's Copy", () => {
        view.clickAway(<any>{
          button: 2,
          composedPath: () => [new Element("DIV", ["grid"]), view],
        });
        assert.strictEqual(view.selection.size, 1);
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

  describe("context menu", () => {
    class Element {
      dataset: Record<string, string>;
      constructor(context?: object) {
        this.dataset = context
          ? { vscodeContext: JSON.stringify(context) }
          : {};
      }
    }

    beforeEach(() => {
      (globalThis as any).HTMLElement = Element;
      view.dataset = {};
    });

    function rightClick(...path: Element[]) {
      view.contextMenu(<any>{ composedPath: () => [...path, view] });
      return view.dataset.vscodeContext
        ? JSON.parse(view.dataset.vscodeContext)
        : undefined;
    }

    // Every data-vscode-context the table draws, header and cell
    function contexts(template: any, found: any[] = []) {
      if (Array.isArray(template)) {
        for (const each of template) contexts(each, found);
      } else if (template?.strings) {
        template.strings.forEach((text: string, at: number) => {
          if (text.endsWith("data-vscode-context=")) {
            found.push(JSON.parse(template.values[at]));
          }
        });
        for (const value of template.values) contexts(value, found);
      }
      return found;
    }

    it("hands VS Code the context of what was right-clicked", () => {
      const context = rightClick(
        new Element(),
        new Element({ webviewSection: "explorerColumn", field: "a", row: 0 }),
        new Element({ outer: true, field: "ignored" }),
      );
      assert.deepStrictEqual(context, {
        webviewSection: "explorerColumn",
        field: "a",
        row: 0,
        outer: true,
      });
    });

    it("takes the context off a right-click outside the table", () => {
      rightClick(new Element({ webviewSection: "explorerColumn" }));
      assert.strictEqual(rightClick(new Element()), undefined);
    });

    it("hides VS Code's Cut, Copy and Paste on every header and cell", () => {
      show();
      const found = contexts(view.renderTable(TABLE));
      // A header and three cells for each of the three columns
      assert.strictEqual(found.length, 12);
      for (const context of found) {
        assert.strictEqual(context.webviewSection, "explorerColumn");
        assert.strictEqual(context.preventDefaultContextMenuItems, true);
      }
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

  describe("plots", () => {
    // a and b can be binned, s can't
    const PLOT_TABLE = tableOf(
      [
        column("a", { numeric: true, binnable: true }),
        column("s"),
        column("b", { numeric: true, binnable: true }),
      ],
      [{ a: "1", s: "x", b: "2" }],
    );

    // counts[y][x]: 8 rows, none at x 1, y 0
    function grid(more: Partial<HeatmapGrid> = {}): HeatmapGrid {
      return {
        type: "heatmap",
        x: { column: "a", scale: "linear", low: [0, 10], high: [9, 19] },
        y: { column: "b", scale: "linear", low: [0, 5], high: [4, 9] },
        counts: [
          [1, 0],
          [3, 4],
        ],
        rows: 8,
        skipped: 0,
        ...more,
      };
    }

    const SETTINGS: HeatmapSettings = {
      x: { column: "b", scale: "log", bins: 20, width: "0.5" },
      y: { column: "a", scale: "linear", bins: 30 },
      gradient: "log",
    };

    function showPlot(more: Partial<ExplorerState> = {}) {
      show(
        state({
          path: [{ plotType: "heatmap" }],
          result: { kind: "table", table: PLOT_TABLE },
          ...more,
        }),
      );
    }

    it("takes the plot type from the path", () => {
      show(state());
      assert.strictEqual(view.plotType, "table");
      showPlot();
      assert.strictEqual(view.plotType, "heatmap");
      showPlot({
        path: [{ plotType: "heatmap" }, { plotType: "table" }],
      });
      assert.strictEqual(view.plotType, "table");
    });

    it("asks the extension for another plot type", () => {
      show(state());
      view.choosePlotType("heatmap");
      assert.deepStrictEqual(posted("plotType"), [
        { command: "plotType", plotType: "heatmap" },
      ]);
    });

    describe("the form", () => {
      it("starts with the first two columns it can bin", () => {
        showPlot();
        assert.deepStrictEqual(view.binnable, ["a", "b"]);
        const form = view.formOf("heatmap");
        assert.strictEqual(form.x.column, "a");
        assert.strictEqual(form.y.column, "b");
        assert.strictEqual(form.gradient, "linear");
      });

      it("shows the settings the extension keeps, binned by width or count", () => {
        showPlot({
          plot: { settings: { heatmap: SETTINGS }, result: { kind: "idle" } },
        });
        assert.deepStrictEqual(view.formOf("heatmap"), SETTINGS);
        assert.deepStrictEqual(view.binBy, {
          "heatmap.x": "width",
          "heatmap.y": "bins",
        });
      });

      it("sends a blank width for an axis binned by count", () => {
        showPlot({
          plot: { settings: { heatmap: SETTINGS }, result: { kind: "idle" } },
        });
        assert.deepStrictEqual(view.formSettings("heatmap"), {
          ...SETTINGS,
          y: { ...SETTINGS.y, width: "" },
        });
      });

      it("tells the extension of each change, without drawing", () => {
        showPlot({
          plot: { settings: { heatmap: SETTINGS }, result: { kind: "idle" } },
        });
        view.editAxis("heatmap", "x", { column: "a" });
        view.editForm("heatmap", { gradient: "linear" });
        const sent = posted("plotSettings");
        assert.strictEqual(sent.length, 2);
        assert.deepStrictEqual(sent[0].settings.x, {
          ...SETTINGS.x,
          column: "a",
        });
        assert.strictEqual(sent[1].settings.gradient, "linear");
        // Each change keeps the ones before it
        assert.strictEqual(sent[1].settings.x.column, "a");
        assert.deepStrictEqual(posted("plot"), []);
      });

      it("draws the form's settings on Plot, not submitting the page", () => {
        showPlot({
          plot: { settings: { heatmap: SETTINGS }, result: { kind: "idle" } },
        });
        const event = { preventDefault: sinon.stub() };
        view.submitPlot(event, "heatmap");
        sinon.assert.calledOnce(event.preventDefault);
        assert.deepStrictEqual(posted("plot"), [
          {
            command: "plot",
            plotType: "heatmap",
            settings: view.formSettings("heatmap"),
          },
        ]);
      });

      it("takes the settings again with each state the extension sends", () => {
        showPlot({
          plot: { settings: { heatmap: SETTINGS }, result: { kind: "idle" } },
        });
        assert.strictEqual(view.formOf("heatmap").x.column, "b");
        showPlot();
        // None kept: the defaults again
        assert.strictEqual(view.formOf("heatmap").x.column, "a");
        assert.deepStrictEqual(view.binBy, {
          "heatmap.x": "bins",
          "heatmap.y": "bins",
        });
      });
    });

    describe("the image", () => {
      const layout: PlotLayout = {
        left: 0.1,
        bottom: 0.2,
        width: 0.8,
        height: 0.6,
        cssWidth: 1000,
        cssHeight: 500,
        scale: 1,
      };

      // A mouse event at x, y in the page over an image drawn in box
      function over(
        clientX: number,
        clientY: number,
        box = { left: 0, top: 0, width: 1000, height: 500 },
      ) {
        return {
          clientX,
          clientY,
          currentTarget: { getBoundingClientRect: () => box },
        };
      }

      it("maps a point to the cell under it, from the bottom left", () => {
        // 25% across the axes and 75% up them
        assert.deepStrictEqual(view.plotHit(over(300, 175), grid(), layout), {
          x: 0,
          y: 1,
        });
        assert.deepStrictEqual(view.plotHit(over(899, 349), grid(), layout), {
          x: 1,
          y: 0,
        });
      });

      it("finds the picture inside a box it was shrunk to fit", () => {
        // Twice as high as the picture: it's centred, 250 pixels down
        const tall = { left: 0, top: 0, width: 1000, height: 1000 };
        assert.deepStrictEqual(
          view.plotHit(over(300, 425, tall), grid(), layout),
          { x: 0, y: 1 },
        );
        // Half the picture's size, from 10, 20 in the page
        const small = { left: 10, top: 20, width: 500, height: 250 };
        assert.deepStrictEqual(
          view.plotHit(over(160, 107.5, small), grid(), layout),
          { x: 0, y: 1 },
        );
      });

      it("finds no cell outside the axes, or on an image not laid out", () => {
        assert.strictEqual(
          view.plotHit(over(50, 175), grid(), layout),
          undefined,
        );
        assert.strictEqual(
          view.plotHit(over(300, 480), grid(), layout),
          undefined,
        );
        assert.strictEqual(
          view.plotHit(over(950, 175), grid(), layout),
          undefined,
        );
        assert.strictEqual(
          view.plotHit(
            over(1, 1, { left: 0, top: 0, width: 0, height: 0 }),
            grid(),
            layout,
          ),
          undefined,
        );
      });

      it("drills into a cell with some, but not all, of the rows", () => {
        assert.ok(view.drillable(grid(), { x: 0, y: 1 }));
        assert.ok(!view.drillable(grid(), { x: 1, y: 0 }));
        assert.ok(!view.drillable(grid(), { x: 5, y: 0 }));
        const one = grid({
          counts: [
            [8, 0],
            [0, 0],
          ],
        });
        assert.ok(!view.drillable(one, { x: 0, y: 0 }));
      });

      describe("caption", () => {
        it("counts the rows, and says a cell can be clicked", () => {
          assert.strictEqual(
            view.plotCaption(grid()),
            "8 rows. Click a cell to drill into its rows.",
          );
        });

        it("says how many rows were left out", () => {
          assert.strictEqual(
            view.plotCaption(grid({ skipped: 1200 })),
            `8 rows, ${(1200).toLocaleString()} left out (null, infinite, or not positive on a log scale). Click a cell to drill into its rows.`,
          );
        });

        it("doesn't offer a click when no cell can be drilled into", () => {
          const one = grid({
            counts: [
              [1, 0],
              [0, 0],
            ],
            rows: 1,
          });
          assert.strictEqual(view.plotCaption(one), "1 row.");
        });

        it("names the cell under the pointer, its bins and rows", () => {
          assert.strictEqual(
            view.plotCaption(grid(), { x: 0, y: 1 }),
            "a 0 to 9 · b 5 to 9 · 3 rows: click to drill in",
          );
          assert.strictEqual(
            view.plotCaption(grid(), { x: 1, y: 0 }),
            "a 10 to 19 · b 0 to 4 · 0 rows",
          );
        });

        it("labels temporal bins without their zero fraction", () => {
          const times = grid({
            x: {
              column: "t",
              scale: "linear",
              low: ["10:00:00.000", "11:00:00.000"],
              high: ["10:59:59.999", "11:59:59.999"],
            },
          });
          assert.strictEqual(
            view.plotCaption(times, { x: 0, y: 1 }),
            "t 10:00:00 to 10:59:59.999 · b 5 to 9 · 3 rows: click to drill in",
          );
        });

        it("gives the whole plot's count off the cells", () => {
          assert.strictEqual(
            view.plotCaption(grid(), { x: 4, y: 1 }),
            "8 rows. Click a cell to drill into its rows.",
          );
        });
      });
    });
  });
});
