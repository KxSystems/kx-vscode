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

import * as assert from "assert";

import {
  DEFAULT_BINS,
  HeatmapGrid,
  HeatmapSettings,
  PlotLayout,
} from "../../../src/models/dataExplorer";
import {
  applyHeatmapSettings,
  binBounds,
  heatmapDefaults,
  heatmapPython,
  heatmapSummary,
  heatmapUnplottable,
  parseGrid,
} from "../../../src/utils/heatmap";

// Three bins across a, two up b, counts[y][x], 10 rows in all
function grid(more: Partial<HeatmapGrid> = {}): HeatmapGrid {
  return {
    type: "heatmap",
    x: { column: "a", scale: "linear", low: [0, 10, 20], high: [9, 19, 29] },
    y: { column: "b", scale: "linear", low: [0, 5], high: [4, 9] },
    counts: [
      [1, 0, 2],
      [3, 0, 4],
    ],
    rows: 10,
    skipped: 0,
    ...more,
  };
}

describe("heatmap", () => {
  describe("heatmapDefaults", () => {
    it("bins the first two columns it can, linear, at the default count", () => {
      assert.deepStrictEqual(heatmapDefaults(["a", "b", "c"]), {
        x: { column: "a", scale: "linear", bins: DEFAULT_BINS },
        y: { column: "b", scale: "linear", bins: DEFAULT_BINS },
        gradient: "linear",
      });
    });

    it("bins one column against itself when there's only one", () => {
      const settings = heatmapDefaults(["a"]);
      assert.strictEqual(settings.x.column, "a");
      assert.strictEqual(settings.y.column, "a");
    });

    it("names no column when there's none", () => {
      const settings = heatmapDefaults([]);
      assert.strictEqual(settings.x.column, undefined);
      assert.strictEqual(settings.y.column, undefined);
    });
  });

  describe("applyHeatmapSettings", () => {
    const current = heatmapDefaults(["a", "b"]);

    it("keeps the settings for no change", () => {
      assert.deepStrictEqual(applyHeatmapSettings(current, undefined), current);
      assert.deepStrictEqual(applyHeatmapSettings(current, {}), current);
      assert.deepStrictEqual(
        applyHeatmapSettings(current, { x: undefined, other: undefined }),
        current,
      );
    });

    it("changes only the axis named", () => {
      assert.deepStrictEqual(
        applyHeatmapSettings(current, { x: { column: "b", bins: 10 } }),
        { ...current, x: { column: "b", scale: "linear", bins: 10 } },
      );
    });

    it("changes the gradient", () => {
      const changed = <HeatmapSettings>(
        applyHeatmapSettings(current, { gradient: "log" })
      );
      assert.strictEqual(changed.gradient, "log");
      assert.deepStrictEqual(changed.x, current.x);
    });

    it("names the settings that aren't a heatmap's", () => {
      assert.strictEqual(
        applyHeatmapSettings(current, { bins: 10 }),
        "A heatmap takes x, y and gradient, not bins.",
      );
      assert.strictEqual(
        applyHeatmapSettings(current, { bins: 10, size: 2, x: {} }),
        "A heatmap takes x, y and gradient, not bins or size.",
      );
    });

    it("says which axis is wrong, and how", () => {
      assert.strictEqual(
        applyHeatmapSettings(current, { x: { bins: 0 } }),
        "x: Bins must be a whole number from 1 to 1000.",
      );
      assert.strictEqual(
        applyHeatmapSettings(current, { y: { scale: "sqrt" } }),
        'y: A scale is "linear" or "log".',
      );
    });

    it("refuses another gradient", () => {
      assert.strictEqual(
        applyHeatmapSettings(current, { gradient: "sqrt" }),
        'gradient is "linear" or "log".',
      );
    });

    it("leaves the current settings as they were", () => {
      const before = JSON.stringify(current);
      applyHeatmapSettings(current, { x: { column: "b" }, gradient: "log" });
      assert.strictEqual(JSON.stringify(current), before);
    });
  });

  describe("heatmapUnplottable", () => {
    it("says when the value has no column to bin", () => {
      assert.strictEqual(
        heatmapUnplottable(heatmapDefaults([]), []),
        "A heatmap bins numeric or temporal columns, and this value has none.",
      );
    });

    it("says which axis has a column it can't bin, X first", () => {
      const settings = heatmapDefaults(["a", "b"]);
      assert.match(
        heatmapUnplottable({ ...settings, x: { ...settings.x, column: "s" } }, [
          "a",
          "b",
        ]) ?? "",
        /^s isn't a numeric or temporal column/,
      );
      assert.strictEqual(
        heatmapUnplottable(
          { ...settings, y: { ...settings.y, column: undefined } },
          ["a", "b"],
        ),
        "Pick the Y column.",
      );
    });

    it("is undefined for columns it can bin", () => {
      assert.strictEqual(
        heatmapUnplottable(heatmapDefaults(["a", "b"]), ["a", "b"]),
        undefined,
      );
    });
  });

  describe("parseGrid", () => {
    const reply = {
      type: "heatmap",
      x: { column: "a", scale: "linear", low: [0, 10], high: [9, 19] },
      y: { column: "t", scale: "linear", low: ["00:00"], high: ["00:59"] },
      counts: [[1, 2]],
      rows: 5,
      skipped: 2,
    };

    it("reads .kxda.bins's reply", () => {
      assert.deepStrictEqual(parseGrid(reply), {
        type: "heatmap",
        x: reply.x,
        y: reply.y,
        counts: [[1, 2]],
        rows: 5,
        skipped: 2,
      });
    });

    it("reads one bin across, as atoms, as rows of one", () => {
      assert.deepStrictEqual(
        parseGrid({
          ...reply,
          x: { ...reply.x, low: [0], high: [9] },
          y: { ...reply.y, low: [0, 1], high: [0, 1] },
          counts: [3, 4],
        })?.counts,
        [[3], [4]],
      );
    });

    it("counts no rows, or none left out, when q doesn't say", () => {
      const { rows, skipped, ...rest } = reply;
      assert.ok(rows && skipped);
      const parsed = parseGrid(rest);
      assert.strictEqual(parsed?.rows, 0);
      assert.strictEqual(parsed?.skipped, 0);
    });

    it("refuses anything else", () => {
      assert.strictEqual(parseGrid(undefined), undefined);
      assert.strictEqual(parseGrid("grid"), undefined);
      assert.strictEqual(parseGrid({ ...reply, x: undefined }), undefined);
      assert.strictEqual(parseGrid({ ...reply, y: { low: [] } }), undefined);
      assert.strictEqual(parseGrid({ ...reply, counts: 3 }), undefined);
    });
  });

  describe("heatmapSummary", () => {
    it("gives each axis's bins that hold rows, and the fullest cells", () => {
      assert.deepStrictEqual(heatmapSummary(grid()), {
        x: [
          [0, 9, 4],
          [20, 29, 6],
        ],
        y: [
          [0, 4, 3],
          [5, 9, 7],
        ],
        cellsWithRows: 4,
        fullestCells: [
          { x: [20, 29], y: [5, 9], rows: 4 },
          { x: [0, 9], y: [5, 9], rows: 3 },
          { x: [20, 29], y: [0, 4], rows: 2 },
          { x: [0, 9], y: [0, 4], rows: 1 },
        ],
      });
    });

    it("lists at most 10 cells, and counts them all", () => {
      const n = 12;
      const wide = grid({
        x: {
          column: "a",
          scale: "linear",
          low: [...Array(n).keys()],
          high: [...Array(n).keys()],
        },
        y: { column: "b", scale: "linear", low: [0], high: [0] },
        counts: [[...Array(n).keys()].map((at) => at + 1)],
        rows: 78,
      });
      const summary = heatmapSummary(wide);
      assert.strictEqual(summary.cellsWithRows, n);
      assert.strictEqual(summary.fullestCells.length, 10);
      assert.strictEqual(summary.fullestCells[0].rows, 12);
      assert.strictEqual(summary.fullestCells[9].rows, 3);
    });

    it("gives nothing for an empty grid", () => {
      const summary = heatmapSummary(
        grid({
          counts: [
            [0, 0, 0],
            [0, 0, 0],
          ],
          rows: 0,
        }),
      );
      assert.deepStrictEqual(summary, {
        x: [],
        y: [],
        cellsWithRows: 0,
        fullestCells: [],
      });
    });
  });

  describe("binBounds", () => {
    it("bounds a cell by its bins' lowest and highest values", () => {
      assert.deepStrictEqual(binBounds(grid(), 0, 0), [
        { column: "a", minimum: 0, maximum: 9 },
        { column: "b", minimum: 0, maximum: 4 },
      ]);
    });

    it("bounds a band of cells across one axis, the other left unbounded", () => {
      assert.deepStrictEqual(binBounds(grid(), 2), [
        { column: "a", minimum: 20, maximum: 29 },
      ]);
      assert.deepStrictEqual(binBounds(grid(), undefined, 1), [
        { column: "b", minimum: 5, maximum: 9 },
      ]);
    });

    it("bounds a block, from its first bins' lows to its last bins' highs", () => {
      assert.deepStrictEqual(binBounds(grid(), [1, 2], [0, 1]), [
        { column: "a", minimum: 10, maximum: 29 },
        { column: "b", minimum: 0, maximum: 9 },
      ]);
    });

    it("takes a range of values as given, without counting its rows", () => {
      assert.deepStrictEqual(binBounds(grid(), { from: 5, to: 15 }), [
        { column: "a", minimum: 5, maximum: 15 },
      ]);
      // Even over bins that hold nothing, or every row: q selects them
      assert.deepStrictEqual(
        binBounds(grid(), 1, { from: "2026.01.01", to: "2026.01.02" }),
        [
          { column: "a", minimum: 10, maximum: 19 },
          { column: "b", minimum: "2026.01.01", maximum: "2026.01.02" },
        ],
      );
    });

    it("asks for x, y or both when given neither", () => {
      assert.strictEqual(
        binBounds(grid()),
        "Give x, y or both: a bin, or the first and last of a run of bins.",
      );
    });

    it("says how many bins there are for bins it hasn't", () => {
      const message =
        "the heatmap has 3 bins across (x) and 2 up (y), numbered from 0 at the bottom left.";
      for (const [x, y] of [
        [3, 0],
        [0, 2],
        [-1, 0],
        [1.5, 0],
        [[2, 1], 0],
        [[0, 3], 0],
      ]) {
        const said = binBounds(grid(), <any>x, <any>y);
        assert.strictEqual(typeof said, "string", JSON.stringify([x, y]));
        assert.ok((<string>said).includes(message), <string>said);
        assert.ok(
          (<string>said).startsWith(
            `There are no bins ${JSON.stringify({ x, y })}:`,
          ),
        );
      }
    });

    it("won't drill into bins that hold no rows", () => {
      assert.strictEqual(
        binBounds(grid(), 1, 0),
        "The bins at x 1, y 0 hold no rows to drill into.",
      );
      assert.strictEqual(
        binBounds(grid(), 1),
        "The bins at x 1 hold no rows to drill into.",
      );
    });

    it("won't drill into bins that hold every row, which would show the same", () => {
      const said = binBounds(grid(), [0, 2]);
      assert.strictEqual(
        said,
        "The bins at x [0,2] hold all 10 of the rows shown, so drilling into them would show the same rows. Go back, or change the bins or columns.",
      );
    });

    it("keeps the q text of a temporal's bin edges", () => {
      const times = grid({
        y: {
          column: "t",
          scale: "linear",
          low: [
            "2026.01.01D00:00:00.000000000",
            "2026.01.01D12:00:00.000000000",
          ],
          high: [
            "2026.01.01D11:59:59.999999999",
            "2026.01.01D23:59:59.999999999",
          ],
        },
      });
      assert.deepStrictEqual(binBounds(times, undefined, 0), [
        {
          column: "t",
          minimum: "2026.01.01D00:00:00.000000000",
          maximum: "2026.01.01D11:59:59.999999999",
        },
      ]);
    });
  });

  describe("heatmapPython", () => {
    const layout: PlotLayout = {
      left: 0.1,
      bottom: 0.1,
      width: 0.8,
      height: 0.8,
      cssWidth: 900,
      cssHeight: 560,
      scale: 1,
    };

    function options(python: string) {
      const line = python
        .split("\n")
        .find((l) => l.trim().startsWith("o = json.loads("))!;
      return JSON.parse(
        JSON.parse(line.trim().slice("o = json.loads(".length, -1)),
      );
    }

    it("passes the gradient, and a ramp light to dark", () => {
      const settings = {
        ...heatmapDefaults(["a", "b"]),
        gradient: <const>"log",
      };
      const light = options(heatmapPython("g", settings, false, layout));
      const dark = options(heatmapPython("g", settings, true, layout));
      assert.strictEqual(light.gradient, "log");
      assert.strictEqual(light.ramp[0], "#cce3fd");
      // A dark theme runs it the other way, so near zero recedes
      assert.deepStrictEqual(dark.ramp, [...light.ramp].reverse());
    });

    it("draws the counts as a mesh with a colour bar, empty cells left out", () => {
      const python = heatmapPython(
        "g",
        heatmapDefaults(["a", "b"]),
        false,
        layout,
      );
      assert.match(python, /ax\.pcolormesh\(/);
      assert.match(python, /np\.ma\.masked_equal\(counts, 0\)/);
      assert.match(python, /LogNorm\(vmin=1/);
      assert.match(python, /fig\.colorbar\(mesh/);
    });
  });
});
