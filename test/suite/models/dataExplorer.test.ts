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
  isDrawnType,
  isDrillPath,
  isDrillStep,
  isPath,
  isPathStep,
  isPlotType,
  PathStep,
  plotLabel,
  PLOT_TYPES,
  plotTypeOf,
} from "../../../src/models/dataExplorer";

describe("dataExplorer model", () => {
  describe("isDrillStep", () => {
    it("accepts a row number and a field", () => {
      assert.strictEqual(isDrillStep({ row: 0, field: "a" }), true);
      assert.strictEqual(isDrillStep({ row: 12, field: "" }), true);
    });

    it("refuses a row that is not a whole, non-negative number", () => {
      assert.strictEqual(isDrillStep({ row: -1, field: "a" }), false);
      assert.strictEqual(isDrillStep({ row: 1.5, field: "a" }), false);
      assert.strictEqual(isDrillStep({ row: NaN, field: "a" }), false);
      assert.strictEqual(isDrillStep({ row: Infinity, field: "a" }), false);
      assert.strictEqual(
        isDrillStep({ row: Number.MAX_SAFE_INTEGER + 1, field: "a" }),
        false,
      );
    });

    it("refuses a row given as q code, or as text", () => {
      assert.strictEqual(isDrillStep({ row: "0;exit 0", field: "a" }), false);
      assert.strictEqual(isDrillStep({ row: "1", field: "a" }), false);
    });

    it("refuses a field that is not text", () => {
      assert.strictEqual(isDrillStep({ row: 0, field: 1 }), false);
      assert.strictEqual(isDrillStep({ row: 0 }), false);
    });

    it("refuses what is not an object", () => {
      assert.strictEqual(isDrillStep(undefined), false);
      assert.strictEqual(isDrillStep(null), false);
      assert.strictEqual(isDrillStep(3), false);
    });
  });

  describe("isDrillPath", () => {
    it("accepts an empty path and a path of steps", () => {
      assert.strictEqual(isDrillPath([]), true);
      assert.strictEqual(
        isDrillPath([
          { row: 0, field: "a" },
          { row: 2, field: "values" },
        ]),
        true,
      );
    });

    it("refuses a path with one bad step", () => {
      assert.strictEqual(
        isDrillPath([
          { row: 0, field: "a" },
          { row: -2, field: "b" },
        ]),
        false,
      );
    });

    it("refuses what is not an array", () => {
      assert.strictEqual(isDrillPath(undefined), false);
      assert.strictEqual(isDrillPath({ row: 0, field: "a" }), false);
    });
  });

  describe("plot types", () => {
    it("are the table and the heatmap, each with its label", () => {
      assert.deepStrictEqual(PLOT_TYPES, [
        { type: "table", label: "Table" },
        { type: "heatmap", label: "Heatmap" },
      ]);
      assert.strictEqual(plotLabel("heatmap"), "Heatmap");
      assert.strictEqual(plotLabel("table"), "Table");
    });

    it("know their own names", () => {
      assert.ok(isPlotType("table"));
      assert.ok(isPlotType("heatmap"));
      assert.ok(!isPlotType("Heatmap"));
      assert.ok(!isPlotType("scatter"));
      assert.ok(!isPlotType(undefined));
    });

    it("are drawn for all but the table", () => {
      assert.ok(isDrawnType("heatmap"));
      assert.ok(!isDrawnType("table"));
      assert.ok(!isDrawnType("scatter"));
      assert.ok(!isDrawnType(1));
    });
  });

  describe("isPathStep", () => {
    it("accepts a drill, a plot type and bounds", () => {
      assert.ok(isPathStep({ row: 1, field: "a" }));
      assert.ok(isPathStep({ plotType: "heatmap" }));
      assert.ok(isPathStep({ plotType: "table" }));
      assert.ok(
        isPathStep({
          bounds: [
            { column: "a", minimum: 0, maximum: 1.5 },
            { column: "t", minimum: "2026.01.01", maximum: "2026.01.02" },
          ],
        }),
      );
    });

    it("refuses a plot type it hasn't", () => {
      assert.ok(!isPathStep({ plotType: "scatter" }));
      assert.ok(!isPathStep({ plotType: undefined }));
    });

    it("refuses bounds that are empty, or have a bad bound", () => {
      const bound = { column: "a", minimum: 0, maximum: 1 };
      assert.ok(!isPathStep({ bounds: [] }));
      assert.ok(!isPathStep({ bounds: bound }));
      for (const bad of [
        { ...bound, column: 1 },
        { ...bound, minimum: NaN },
        { ...bound, maximum: Infinity },
        { ...bound, minimum: null },
        { ...bound, maximum: [1] },
        { column: "a", minimum: 0 },
      ]) {
        assert.ok(!isPathStep({ bounds: [bound, bad] }), JSON.stringify(bad));
      }
    });

    it("refuses anything else, without throwing", () => {
      for (const bad of [undefined, null, {}, "heatmap", "plotType", 1, true]) {
        assert.ok(!isPathStep(bad), String(bad));
      }
    });
  });

  describe("isPath", () => {
    it("accepts a path of any steps", () => {
      assert.ok(isPath([]));
      assert.ok(
        isPath([
          { row: 0, field: "a" },
          { plotType: "heatmap" },
          { bounds: [{ column: "x", minimum: 1, maximum: 2 }] },
        ]),
      );
    });

    it("refuses a path with one bad step, or what isn't a list", () => {
      assert.ok(!isPath([{ plotType: "heatmap" }, { row: -1, field: "a" }]));
      assert.ok(!isPath({ plotType: "heatmap" }));
      assert.ok(!isPath(["heatmap"]));
      assert.ok(!isPath([null]));
    });
  });

  describe("plotTypeOf", () => {
    it("is the table with no change of plot type", () => {
      assert.strictEqual(plotTypeOf([]), "table");
      assert.strictEqual(plotTypeOf([{ row: 0, field: "a" }]), "table");
    });

    it("is the last plot type the path changed to, whatever follows it", () => {
      const path: PathStep[] = [
        { plotType: "heatmap" },
        { bounds: [{ column: "x", minimum: 1, maximum: 2 }] },
      ];
      assert.strictEqual(plotTypeOf(path), "heatmap");
      assert.strictEqual(plotTypeOf([...path, { plotType: "table" }]), "table");
      assert.strictEqual(
        plotTypeOf([...path, { plotType: "table" }, { row: 3, field: "n" }]),
        "table",
      );
    });
  });
});
