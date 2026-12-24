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

import { BinAxis, PlotLayout } from "../../../src/models/dataExplorer";
import {
  binLabel,
  isBinnable,
  isScale,
  MAX_BINS,
  plotErrorHint,
  plotLayout,
  plotPython,
  pngLayout,
  pngSize,
  rangeLabel,
  readBinAxis,
  readBins,
  readCounts,
  unbinnable,
} from "../../../src/utils/plots";

// A PNG's chunk: its length, type and data, with a CRC nothing here checks
function chunk(type: string, data: Buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([
    length,
    Buffer.from(type, "latin1"),
    data,
    Buffer.alloc(4),
  ]);
}

const SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

function ihdr(width: number, height: number) {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  return chunk("IHDR", data);
}

function text(key: string, value: string) {
  return chunk("tEXt", Buffer.from(`${key}\0${value}`, "latin1"));
}

// A PNG as a data URL, of the chunks given between its header and its end
function png(...chunks: Buffer[]) {
  const bytes = Buffer.concat([
    SIGNATURE,
    ihdr(1800, 1120),
    ...chunks,
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

const AXES = { left: 0.1, bottom: 0.2, width: 0.7, height: 0.6 };

describe("plots", () => {
  describe("isBinnable", () => {
    it("bins numbers and temporals, as atoms or lists", () => {
      for (const type of [5, 6, 7, 8, 9, 12, 13, 14, 16, 17, 18, 19]) {
        assert.ok(isBinnable(type), `${type}`);
        assert.ok(isBinnable(-type), `${-type}`);
      }
    });

    it("doesn't bin booleans, bytes, chars, symbols, datetimes or lists", () => {
      for (const type of [0, 1, 2, 4, 10, 11, 15, 20, 98, 99]) {
        assert.ok(!isBinnable(type), `${type}`);
      }
    });
  });

  describe("isScale", () => {
    it("is linear or log", () => {
      assert.ok(isScale("linear"));
      assert.ok(isScale("log"));
      assert.ok(!isScale("Log"));
      assert.ok(!isScale(undefined));
    });
  });

  describe("readBinAxis", () => {
    const fallback: BinAxis = { column: "a", scale: "linear", bins: 50 };

    it("keeps the fallback for nothing given", () => {
      assert.deepStrictEqual(readBinAxis(undefined, fallback), fallback);
      assert.deepStrictEqual(readBinAxis({}, fallback), fallback);
    });

    it("doesn't change the fallback", () => {
      const before = { ...fallback, width: "5" };
      readBinAxis({ bins: 10 }, before);
      assert.deepStrictEqual(before, { ...fallback, width: "5" });
    });

    it("takes a column, scale and count", () => {
      assert.deepStrictEqual(
        readBinAxis({ column: "b", scale: "log", bins: "20" }, fallback),
        { column: "b", scale: "log", bins: 20 },
      );
    });

    it("refuses a column that isn't a name, or another scale", () => {
      assert.strictEqual(
        readBinAxis({ column: 3 }, fallback),
        "A column must be a name.",
      );
      assert.strictEqual(
        readBinAxis({ scale: "sqrt" }, fallback),
        'A scale is "linear" or "log".',
      );
    });

    it("refuses a count that isn't whole, or is outside 1 to the most", () => {
      for (const bins of [0, -1, 2.5, MAX_BINS + 1, "many"]) {
        assert.strictEqual(
          readBinAxis({ bins }, fallback),
          `Bins must be a whole number from 1 to ${MAX_BINS}.`,
          `${bins}`,
        );
      }
      assert.strictEqual(
        (readBinAxis({ bins: MAX_BINS }, fallback) as BinAxis).bins,
        MAX_BINS,
      );
    });

    it("replaces a width set before with a count asked for", () => {
      const axis = readBinAxis({ bins: 10 }, { ...fallback, width: "5" });
      assert.deepStrictEqual(axis, { ...fallback, bins: 10 });
    });

    it("keeps the width when both are given", () => {
      assert.deepStrictEqual(readBinAxis({ bins: 10, width: "5" }, fallback), {
        ...fallback,
        bins: 10,
        width: "5",
      });
    });

    it("takes a number or a q temporal literal as a width, trimmed", () => {
      for (const [given, kept] of [
        [5, "5"],
        ["0.25", "0.25"],
        [" 0D00:05 ", "0D00:05"],
        ["00:05", "00:05"],
        ["1e-3", "1e-3"],
      ]) {
        assert.strictEqual(
          (readBinAxis({ width: given }, fallback) as BinAxis).width,
          kept,
        );
      }
    });

    it("goes back to a count for a blank width", () => {
      const axis = readBinAxis({ width: "  " }, { ...fallback, width: "5" });
      assert.deepStrictEqual(axis, fallback);
    });

    it("refuses a width that isn't a number or a literal, as q evaluates it", () => {
      for (const width of ["1;exit 0", "-5", ".5", "`a", "til 3", '"5"']) {
        const message = readBinAxis({ width }, fallback);
        assert.strictEqual(typeof message, "string", width);
        assert.match(<string>message, /isn't one\.$/, width);
      }
    });
  });

  describe("unbinnable", () => {
    const axis = (column?: string): BinAxis => ({
      column,
      scale: "linear",
      bins: 50,
    });

    it("asks for a column when there is none", () => {
      assert.strictEqual(
        unbinnable("X", axis(), ["a"], "heatmap"),
        "Pick the X column.",
      );
      assert.strictEqual(
        unbinnable("Y", axis(""), ["a"], "heatmap"),
        "Pick the Y column.",
      );
    });

    it("names the columns it can bin, for one it can't", () => {
      assert.strictEqual(
        unbinnable("X", axis("s"), ["a", "b"], "heatmap"),
        "s isn't a numeric or temporal column of this value, so the heatmap can't bin it. Columns it can: a, b.",
      );
    });

    it("is undefined for a column it can bin", () => {
      assert.strictEqual(
        unbinnable("X", axis("b"), ["a", "b"], "heatmap"),
        undefined,
      );
    });
  });

  describe("readBins", () => {
    it("reads an axis, numbers as numbers and temporals as text", () => {
      assert.deepStrictEqual(
        readBins({
          column: "t",
          scale: "linear",
          low: ["2026.01.01D00:00:00.000000000", 1],
          high: [2, null],
        }),
        {
          column: "t",
          scale: "linear",
          low: ["2026.01.01D00:00:00.000000000", 1],
          high: [2, ""],
        },
      );
    });

    it("reads any scale but log as linear", () => {
      const axis = { column: "a", low: [], high: [] };
      assert.strictEqual(readBins({ ...axis, scale: "log" })?.scale, "log");
      assert.strictEqual(readBins({ ...axis, scale: "sqrt" })?.scale, "linear");
      assert.strictEqual(readBins(axis)?.column, "a");
      assert.strictEqual(readBins({ low: [], high: [] })?.column, "");
    });

    it("refuses an axis without lists of lows and highs", () => {
      assert.strictEqual(readBins(undefined), undefined);
      assert.strictEqual(readBins({ low: [1] }), undefined);
      assert.strictEqual(readBins({ low: 1, high: [1] }), undefined);
    });
  });

  describe("readCounts", () => {
    it("reads a list per row as numbers", () => {
      assert.deepStrictEqual(
        readCounts([
          [1, 2],
          ["3", 4],
        ]),
        [
          [1, 2],
          [3, 4],
        ],
      );
    });

    it("reads one bin across, which q gives as atoms, as rows of one", () => {
      assert.deepStrictEqual(readCounts([5, 6]), [[5], [6]]);
    });
  });

  describe("binLabel", () => {
    it("shows whole numbers whole, and others to 4 significant digits", () => {
      assert.strictEqual(binLabel(3), "3");
      assert.strictEqual(binLabel(-20), "-20");
      assert.strictEqual(binLabel(1.23456), "1.235");
      assert.strictEqual(binLabel(0.000123456), "0.0001235");
      assert.strictEqual(binLabel(1234567.8), "1235000");
    });

    it("drops a temporal's zero fraction, and only a zero one", () => {
      assert.strictEqual(
        binLabel("2026.01.01D10:00:00.000000000"),
        "2026.01.01D10:00:00",
      );
      assert.strictEqual(binLabel("10:00:00.000"), "10:00:00");
      assert.strictEqual(binLabel("10:00:00.500"), "10:00:00.500");
      assert.strictEqual(binLabel("2026.01.01"), "2026.01.01");
    });
  });

  describe("rangeLabel", () => {
    it("joins two numbers with a dash, and shows one for the same", () => {
      assert.strictEqual(rangeLabel(1, 5), "1–5");
      assert.strictEqual(rangeLabel(1.5, 2.25), "1.5–2.25");
      assert.strictEqual(rangeLabel(3, 3), "3");
    });

    it("shows a timestamp's day once when both ends are on it", () => {
      assert.strictEqual(
        rangeLabel(
          "2026.01.01D10:00:00.000000000",
          "2026.01.01D11:30:00.000000000",
        ),
        "2026.01.01 10:00:00–11:30:00",
      );
    });

    it("shows both days when the ends are on different ones", () => {
      assert.strictEqual(
        rangeLabel(
          "2026.01.01D00:00:00.000000000",
          "2026.01.02D00:00:00.000000000",
        ),
        "2026.01.01D00:00:00–2026.01.02D00:00:00",
      );
    });

    it("drops the fraction of a second, unless the ends are within one", () => {
      assert.strictEqual(
        rangeLabel(
          "2026.01.01D10:00:00.123456789",
          "2026.01.01D10:00:05.999999999",
        ),
        "2026.01.01 10:00:00–10:00:05",
      );
      assert.strictEqual(
        rangeLabel(
          "2026.01.01D10:00:00.120000000",
          "2026.01.01D10:00:00.450000000",
        ),
        "2026.01.01 10:00:00.120–10:00:00.450",
      );
    });

    it("shows only the digits that tell ends within a millisecond apart", () => {
      assert.strictEqual(
        rangeLabel(
          "2026.01.01D10:00:00.123456789",
          "2026.01.01D10:00:00.123999999",
        ),
        "2026.01.01 10:00:00.123456–10:00:00.123999",
      );
      assert.strictEqual(
        rangeLabel(
          "2026.01.01D10:00:00.123456001",
          "2026.01.01D10:00:00.123456009",
        ),
        "2026.01.01 10:00:00.123456001–10:00:00.123456009",
      );
    });

    it("shows a single timestamp with its day, without its fraction", () => {
      const at = "2026.01.01D10:00:00.500000000";
      assert.strictEqual(rangeLabel(at, at), "2026.01.01 10:00:00");
    });

    it("joins times and dates as they are", () => {
      assert.strictEqual(
        rangeLabel("10:00:00.000", "10:05:00.000"),
        "10:00:00–10:05:00",
      );
      assert.strictEqual(
        rangeLabel("2026.01.01", "2026.01.31"),
        "2026.01.01–2026.01.31",
      );
    });
  });

  describe("plotLayout", () => {
    it("draws at 900 by 560 at a pixel ratio of 1 when the webview hasn't said", () => {
      const layout = plotLayout();
      assert.strictEqual(layout.cssWidth, 900);
      assert.strictEqual(layout.cssHeight, 560);
      assert.strictEqual(layout.scale, 1);
    });

    it("fills the space given, at the screen's pixel ratio", () => {
      const layout = plotLayout({ width: 1200.4, height: 700.6, scale: 2 });
      assert.strictEqual(layout.cssWidth, 1200);
      assert.strictEqual(layout.cssHeight, 701);
      assert.strictEqual(layout.scale, 2);
    });

    it("keeps the size and ratio within bounds", () => {
      assert.deepStrictEqual(
        pick(plotLayout({ width: 100, height: 10000, scale: 5 })),
        [420, 3000, 3],
      );
      assert.deepStrictEqual(
        pick(plotLayout({ width: 9000, height: 10, scale: 0.5 })),
        [4000, 300, 1],
      );
      assert.deepStrictEqual(
        pick(plotLayout({ width: NaN, height: Infinity, scale: NaN })),
        [420, 300, 1],
      );
    });

    it("places the axes by default, until the image says where they went", () => {
      const { left, bottom, width, height } = plotLayout();
      for (const fraction of [left, bottom, width, height]) {
        assert.ok(fraction > 0 && fraction < 1);
      }
      assert.ok(left + width < 1 && bottom + height < 1);
    });

    function pick(layout: PlotLayout) {
      return [layout.cssWidth, layout.cssHeight, layout.scale];
    }
  });

  describe("pngLayout", () => {
    it("reads where the axes are from the kx-layout text chunk", () => {
      assert.deepStrictEqual(
        pngLayout(png(text("kx-layout", JSON.stringify(AXES)))),
        AXES,
      );
    });

    it("reads the Y axis's limits when they're two numbers", () => {
      const layout = { ...AXES, yLimits: [0, 12.5] };
      assert.deepStrictEqual(
        pngLayout(png(text("kx-layout", JSON.stringify(layout)))),
        layout,
      );
      for (const yLimits of [[0], [0, "1"], [0, null], "0 1"]) {
        assert.deepStrictEqual(
          pngLayout(
            png(text("kx-layout", JSON.stringify({ ...AXES, yLimits }))),
          ),
          AXES,
          JSON.stringify(yLimits),
        );
      }
    });

    it("reads past other text chunks", () => {
      assert.deepStrictEqual(
        pngLayout(
          png(
            text("Software", "matplotlib"),
            text("kx-layout", JSON.stringify(AXES)),
          ),
        ),
        AXES,
      );
    });

    it("reads a PNG without the data URL's prefix", () => {
      const url = png(text("kx-layout", JSON.stringify(AXES)));
      assert.deepStrictEqual(pngLayout(url.split(",")[1]), AXES);
    });

    it("is undefined for a PNG without it, or with it after the image data", () => {
      assert.strictEqual(pngLayout(png()), undefined);
      assert.strictEqual(
        pngLayout(png(text("Software", "matplotlib"))),
        undefined,
      );
      assert.strictEqual(
        pngLayout(
          png(
            chunk("IDAT", Buffer.alloc(3)),
            text("kx-layout", JSON.stringify(AXES)),
          ),
        ),
        undefined,
      );
    });

    it("is undefined for fractions outside 0 to 1, or text that isn't JSON", () => {
      for (const axes of [
        { ...AXES, left: 1.5 },
        { ...AXES, width: -0.1 },
        { ...AXES, height: "0.5" },
        { left: 0.1 },
      ]) {
        assert.strictEqual(
          pngLayout(png(text("kx-layout", JSON.stringify(axes)))),
          undefined,
          JSON.stringify(axes),
        );
      }
      assert.strictEqual(pngLayout(png(text("kx-layout", "{left"))), undefined);
    });

    it("is undefined for something that isn't a PNG", () => {
      assert.strictEqual(pngLayout(""), undefined);
      assert.strictEqual(pngLayout("data:image/png;base64,AAAA"), undefined);
    });
  });

  describe("pngSize", () => {
    it("reads the width and height from the header, and counts the bytes", () => {
      const url = png();
      const bytes = Buffer.from(url.split(",")[1], "base64").length;
      assert.deepStrictEqual(pngSize(url), {
        width: 1800,
        height: 1120,
        bytes,
      });
      assert.deepStrictEqual(pngSize(url.split(",")[1]), {
        width: 1800,
        height: 1120,
        bytes,
      });
    });

    it("counts the bytes whatever base64's padding", () => {
      for (const length of [1, 2, 3, 4]) {
        const encoded = Buffer.alloc(length).toString("base64");
        assert.strictEqual(pngSize(encoded).bytes, length);
      }
    });

    it("gives only the bytes for what has no PNG header", () => {
      const encoded = Buffer.from("not a png at all, not at all").toString(
        "base64",
      );
      assert.deepStrictEqual(pngSize(encoded), { bytes: 28 });
    });
  });

  describe("plotErrorHint", () => {
    it("says to load PyKX when q has no .pykx", () => {
      for (const error of [
        "Error: .pykx is not defined, load pykx.q",
        "'.pykx.eval",
        ".pykx",
        "Error: .pykx.pyexec\n  [1] ..",
      ]) {
        const hint = plotErrorHint(error);
        assert.match(hint ?? "", /^PyKX isn't loaded in this q process/, error);
        assert.match(hint ?? "", /\\l pykx\.q/);
        assert.match(hint ?? "", /pip install pykx/);
      }
    });

    it("names the Python module that's missing, by its top package", () => {
      const hint = plotErrorHint(
        "Error: ModuleNotFoundError: No module named 'matplotlib.backends'",
      );
      assert.match(hint ?? "", /has no module 'matplotlib'/);
      assert.match(hint ?? "", /pip install matplotlib/);
      assert.match(hint ?? "", /restart the q process/);
    });

    it("finds the module named past the first line", () => {
      assert.match(
        plotErrorHint("QError: py\nNo module named 'numpy'") ?? "",
        /module 'numpy'/,
      );
    });

    it("is undefined for any other error", () => {
      assert.strictEqual(plotErrorHint("Error: type"), undefined);
      assert.strictEqual(plotErrorHint("'.pykx.eval[1]"), undefined);
      assert.strictEqual(plotErrorHint("kxda: no plot"), undefined);
    });
  });

  describe("plotPython", () => {
    const layout: PlotLayout = {
      ...AXES,
      cssWidth: 1100,
      cssHeight: 550,
      scale: 2,
    };
    const dataCall = '.kxda.plotted["tab \\"1\\""]';

    // The options the Python reads, from its json.loads line
    function options(python: string) {
      const line = python
        .split("\n")
        .find((l) => l.trim().startsWith("o = json.loads("))!;
      const literal = line.trim().slice("o = json.loads(".length, -1);
      return JSON.parse(JSON.parse(literal));
    }

    it("is one function, called last, so its value is the image's bytes", () => {
      const python = plotPython(dataCall, false, layout, {}, "pass");
      assert.ok(python.startsWith("def _kx_plot():\n"));
      assert.ok(python.endsWith("\n\n_kx_plot()"));
      assert.match(python, /\n {4}return buf\.getvalue\(\)\n/);
      // Nothing else is defined at the top level
      const topLevel = python.split("\n").filter((line) => /^\S/.test(line));
      assert.deepStrictEqual(topLevel, ["def _kx_plot():", "_kx_plot()"]);
    });

    it("reads the data with the call given, quoted as a Python string", () => {
      const python = plotPython(dataCall, false, layout, {}, "pass");
      assert.ok(python.includes(`g = kx.q(${JSON.stringify(dataCall)}).py()`));
    });

    it("draws the body in the figure's with block", () => {
      const python = plotPython(
        dataCall,
        false,
        layout,
        {},
        "\nax.plot([1])\n\nax.set_title('x')\n",
      );
      assert.ok(
        python.includes(
          "        ax = fig.add_subplot()\n        ax.plot([1])\n\n        ax.set_title('x')\n",
        ),
      );
    });

    it("sizes the figure to the space, at 100 dpi per pixel ratio", () => {
      const o = options(plotPython(dataCall, false, layout, {}, "pass"));
      assert.strictEqual(o.inchesWide, 11);
      assert.strictEqual(o.inchesHigh, 5.5);
      assert.strictEqual(o.dpi, 200);
      assert.strictEqual(o.px, 2);
      assert.deepStrictEqual(o.ticks, { x: 10, y: 10 });
    });

    it("has at least 3 ticks a side in a small space", () => {
      const small = { ...layout, cssWidth: 200, cssHeight: 100 };
      const o = options(plotPython(dataCall, false, small, {}, "pass"));
      assert.deepStrictEqual(o.ticks, { x: 3, y: 3 });
    });

    it("inks for the theme, and merges the plot's own options", () => {
      const light = options(
        plotPython(dataCall, false, layout, { ramp: ["#fff"] }, "pass"),
      );
      const dark = options(plotPython(dataCall, true, layout, {}, "pass"));
      assert.strictEqual(light.ink.primary, "#191919");
      assert.strictEqual(dark.ink.primary, "#efefef");
      assert.deepStrictEqual(light.ramp, ["#fff"]);
      assert.strictEqual(light.key, "kx-layout");
      assert.ok(light.fonts.includes("DejaVu Sans"));
    });

    it("writes where the axes went into the PNG, under the key pngLayout reads", () => {
      const python = plotPython(dataCall, false, layout, {}, "pass");
      assert.match(python, /metadata=\{o\["key"\]: placed\}/);
      assert.match(
        python,
        /"yLimits": \[float\(v\) for v in ax\.get_ylim\(\)\]/,
      );
    });

    it("draws on a figure of its own, leaving pyplot alone", () => {
      const python = plotPython(dataCall, false, layout, {}, "pass");
      assert.doesNotMatch(python, /matplotlib\.pyplot|plt\./);
      assert.match(python, /fig = Figure\(layout="constrained", \*\*size\)/);
    });
  });
});
