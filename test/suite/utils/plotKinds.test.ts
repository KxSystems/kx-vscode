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

import { HeatmapSettings } from "../../../src/models/dataExplorer";
import {
  applyHeatmapSettings,
  binBounds,
  heatmapDefaults,
  parseGrid,
} from "../../../src/utils/heatmap";
import { kxdaBinsCall } from "../../../src/utils/kxda";
import { plotKind } from "../../../src/utils/plotKinds";

describe("plotKinds", () => {
  describe("heatmap", () => {
    const kind = plotKind("heatmap");
    const columns = { binnable: ["a", "b", "c"] };

    it("calls .kxda.bins, its reply read and drilled as a heatmap's", () => {
      assert.strictEqual(kind.fn, "bins");
      assert.strictEqual(kind.apply, applyHeatmapSettings);
      assert.strictEqual(kind.parse, parseGrid);
      assert.strictEqual(kind.drill, binBounds);
    });

    it("starts with the heatmap's defaults over the columns", () => {
      assert.deepStrictEqual(
        kind.defaults(columns),
        heatmapDefaults(columns.binnable),
      );
    });

    describe("fit", () => {
      const settings: HeatmapSettings = {
        x: { column: "c", scale: "log", bins: 20 },
        y: { column: "b", scale: "linear", bins: 10, width: "5" },
        gradient: "log",
      };

      it("keeps settings whose columns the value has", () => {
        assert.deepStrictEqual(kind.fit(settings, columns), settings);
      });

      it("takes the default's column for one the value hasn't, keeping the rest", () => {
        assert.deepStrictEqual(kind.fit(settings, { binnable: ["b", "d"] }), {
          x: { column: "b", scale: "log", bins: 20 },
          y: { column: "b", scale: "linear", bins: 10, width: "5" },
          gradient: "log",
        });
        assert.deepStrictEqual(
          kind.fit(
            { ...settings, y: { ...settings.y, column: undefined } },
            columns,
          ),
          { ...settings, y: { ...settings.y, column: "b" } },
        );
      });
    });

    it("says why the settings can't be drawn over the columns", () => {
      assert.strictEqual(
        kind.unplottable(kind.defaults(columns), columns),
        undefined,
      );
      assert.match(
        kind.unplottable(kind.defaults(columns), { binnable: [] }) ?? "",
        /has none/,
      );
    });

    it("bins the tab's step by each axis's count, or its width when set", () => {
      const settings: HeatmapSettings = {
        x: { column: "a", scale: "linear", bins: 20, width: "0D00:05" },
        y: { column: "b", scale: "log", bins: 30 },
        gradient: "linear",
      };
      assert.strictEqual(
        kind.call("tab", 2, settings),
        kxdaBinsCall(
          "tab",
          2,
          { column: "a", scale: "linear", width: "0D00:05" },
          { column: "b", scale: "log", bins: 30 },
        ),
      );
    });

    it("bins by count for a blank width, and a missing column as blank", () => {
      const settings: HeatmapSettings = {
        x: { scale: "linear", bins: 20, width: "" },
        y: { column: "b", scale: "linear", bins: 30 },
        gradient: "linear",
      };
      assert.strictEqual(
        kind.call("tab", 0, settings),
        kxdaBinsCall(
          "tab",
          0,
          { column: "", scale: "linear", bins: 20 },
          { column: "b", scale: "linear", bins: 30 },
        ),
      );
    });

    it("draws with the heatmap's Python", () => {
      const python = kind.python(
        '.kxda.plotted["tab"]',
        kind.defaults(columns),
        false,
        {
          left: 0.1,
          bottom: 0.1,
          width: 0.8,
          height: 0.8,
          cssWidth: 900,
          cssHeight: 560,
          scale: 1,
        },
      );
      assert.match(python, /pcolormesh/);
    });
  });
});
