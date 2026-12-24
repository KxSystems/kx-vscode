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

// The Data Explorer's heatmap: q (.kxda.bins) bins the rows the tab shows on
// two columns, and matplotlib draws the binned counts.

import {
  isScale,
  plotPython,
  readBinAxis,
  readBins,
  readCounts,
  unbinnable,
} from "./plots";
import {
  BinRange,
  Bound,
  DEFAULT_BINS,
  DrillRange,
  HeatmapGrid,
  HeatmapSettings,
  PlotLayout,
} from "../models/dataExplorer";

/** The settings a heatmap starts with: the first two columns it can bin */
export function heatmapDefaults(binnable: string[]): HeatmapSettings {
  return {
    x: { column: binnable[0], scale: "linear", bins: DEFAULT_BINS },
    y: {
      column: binnable[1] ?? binnable[0],
      scale: "linear",
      bins: DEFAULT_BINS,
    },
    gradient: "linear",
  };
}

/**
 * Settings changed by `change`, from the webview or an agent, over `current`:
 * a message for the first thing in it that isn't a setting.
 */
export function applyHeatmapSettings(
  current: HeatmapSettings,
  change: unknown,
): HeatmapSettings | string {
  const value = (change ?? {}) as Record<string, unknown>;
  const others = Object.keys(value).filter(
    (key) => value[key] !== undefined && !["x", "y", "gradient"].includes(key),
  );
  if (others.length) {
    return `A heatmap takes x, y and gradient, not ${others.join(" or ")}.`;
  }
  const x = readBinAxis(value.x, current.x);
  if (typeof x === "string") return `x: ${x}`;
  const y = readBinAxis(value.y, current.y);
  if (typeof y === "string") return `y: ${y}`;
  let gradient = current.gradient;
  if (value.gradient !== undefined) {
    if (!isScale(value.gradient)) return 'gradient is "linear" or "log".';
    gradient = value.gradient;
  }
  return { x, y, gradient };
}

/**
 * Why the settings can't be drawn over a value with columns `binnable`, or
 * undefined when they can.
 */
export function heatmapUnplottable(
  settings: HeatmapSettings,
  binnable: string[],
): string | undefined {
  if (binnable.length === 0) {
    return "A heatmap bins numeric or temporal columns, and this value has none.";
  }
  return (
    unbinnable("X", settings.x, binnable, "heatmap") ??
    unbinnable("Y", settings.y, binnable, "heatmap")
  );
}

/**
 * A heatmap's counts in brief, to explain it from: each axis's bins that hold
 * rows as [lowest, highest, rows], and the fullest cells.
 */
export function heatmapSummary(grid: HeatmapGrid) {
  const across = grid.x.low.map((_, x) =>
    grid.counts.reduce((sum, row) => sum + (row[x] ?? 0), 0),
  );
  const up = grid.y.low.map((_, y) =>
    (grid.counts[y] ?? []).reduce((sum, count) => sum + count, 0),
  );
  const bins = (axis: HeatmapGrid["x"], totals: number[]) =>
    totals.flatMap((rows, at) =>
      rows ? [[axis.low[at], axis.high[at], rows]] : [],
    );
  const cells = grid.counts
    .flatMap((row, y) => row.map((rows, x) => ({ x, y, rows })))
    .filter((cell) => cell.rows)
    .sort((a, b) => b.rows - a.rows);
  return {
    x: bins(grid.x, across),
    y: bins(grid.y, up),
    cellsWithRows: cells.length,
    fullestCells: cells.slice(0, 10).map(({ x, y, rows }) => ({
      x: [grid.x.low[x], grid.x.high[x]],
      y: [grid.y.low[y], grid.y.high[y]],
      rows,
    })),
  };
}

/** .kxda.bins's reply, or undefined for anything else */
export function parseGrid(reply: unknown): HeatmapGrid | undefined {
  const grid = reply as any;
  const x = readBins(grid?.x);
  const y = readBins(grid?.y);
  if (!x || !y || !Array.isArray(grid?.counts)) return undefined;
  return {
    type: "heatmap",
    x,
    y,
    counts: readCounts(grid.counts),
    rows: Number(grid.rows) || 0,
    skipped: Number(grid.skipped) || 0,
  };
}

/**
 * The bounds of the heatmap's rows in bins x across and y up, to drill into
 * them: a cell, or a band or block of cells when either is a run of bins or
 * is left out, for the whole axis. A range of values is the bounds as given,
 * whatever bins they fall in. Or why there are none.
 */
export function binBounds(
  grid: HeatmapGrid,
  x?: DrillRange,
  y?: DrillRange,
): Bound[] | string {
  const nx = grid.x.low.length;
  const ny = grid.y.low.length;
  const runOf = (range: BinRange | undefined, n: number) => {
    const [first, last] =
      range === undefined
        ? [0, n - 1]
        : typeof range === "number"
          ? [range, range]
          : range;
    return Number.isInteger(first) &&
      Number.isInteger(last) &&
      first >= 0 &&
      first <= last &&
      last < n
      ? { first, last }
      : undefined;
  };
  const valuesOf = (range: DrillRange | undefined) =>
    typeof range === "object" && !Array.isArray(range) ? range : undefined;
  const binsOf = (range: DrillRange | undefined) =>
    valuesOf(range) ? undefined : (range as BinRange | undefined);
  // An axis given as values counts as every bin here
  const across = runOf(binsOf(x), nx);
  const up = runOf(binsOf(y), ny);
  if (x === undefined && y === undefined) {
    return "Give x, y or both: a bin, or the first and last of a run of bins.";
  }
  if (!across || !up) {
    return `There are no bins ${JSON.stringify({ x, y })}: the heatmap has ${nx} bins across (x) and ${ny} up (y), numbered from 0 at the bottom left. Give a bin, or the first and last of a run of bins, as [3, 7].`;
  }
  // An axis left out isn't bounded: its nulls stay in
  const bound = (
    axis: HeatmapGrid["x"],
    range: DrillRange,
    run: { first: number; last: number },
  ): Bound => {
    const values = valuesOf(range);
    return {
      column: axis.column,
      minimum: values ? values.from : axis.low[run.first],
      maximum: values ? values.to : axis.high[run.last],
    };
  };
  const bounds = [
    ...(x === undefined ? [] : [bound(grid.x, x, across)]),
    ...(y === undefined ? [] : [bound(grid.y, y, up)]),
  ];
  // The grid can't count the rows within values, which q selects
  if (valuesOf(x) || valuesOf(y)) return bounds;
  let count = 0;
  for (let at = up.first; at <= up.last; at++) {
    for (let bin = across.first; bin <= across.last; bin++) {
      count += grid.counts[at]?.[bin] ?? 0;
    }
  }
  const named = `${x === undefined ? "" : `x ${JSON.stringify(x)}`}${x !== undefined && y !== undefined ? ", " : ""}${y === undefined ? "" : `y ${JSON.stringify(y)}`}`;
  if (!count) return `The bins at ${named} hold no rows to drill into.`;
  // Rows that hold every row the value has would be the same rows, drawn
  // the same
  if (count >= grid.rows) {
    return `The bins at ${named} hold all ${grid.rows.toLocaleString()} of the rows shown, so drilling into them would show the same rows. Go back, or change the bins or columns.`;
  }
  return bounds;
}

// A one-hue blue ramp, light to dark, from the dataviz palette: near zero
// recedes toward the surface, so a dark theme runs it the other way
const RAMP = [
  "#cce3fd",
  "#b6d5f8",
  "#9dc8f7",
  "#84b9f3",
  "#6aabf1",
  "#519ced",
  "#338ced",
  "#257de0",
  "#2370cd",
  "#1b64be",
  "#1757ac",
  "#0f4a96",
  "#0e3d7e",
];

/** The Python that draws the grid `dataCall` reads as a PNG (see plotPython) */
export function heatmapPython(
  dataCall: string,
  settings: HeatmapSettings,
  dark: boolean,
  layout: PlotLayout,
): string {
  const options = {
    gradient: settings.gradient,
    ramp: dark ? [...RAMP].reverse() : RAMP,
  };
  return plotPython(
    dataCall,
    dark,
    layout,
    options,
    `
counts = np.array(g["counts"], dtype=float).reshape(len(g["y"]["low"]), len(g["x"]["low"]))
top = max(counts.max() if counts.size else 0, 1)
log = o["gradient"] == "log"
norm = LogNorm(vmin=1, vmax=max(top, 2)) if log else Normalize(vmin=0, vmax=top)
cmap = LinearSegmentedColormap.from_list("kx", o["ramp"])
ny, nx = counts.shape
mesh = ax.pcolormesh(
    np.arange(nx + 1), np.arange(ny + 1), np.ma.masked_equal(counts, 0),
    cmap=cmap, norm=norm, edgecolors="face", linewidth=0, antialiased=False)
ax.set_xlim(0, nx)
ax.set_ylim(0, ny)
axis(g["x"], o["ticks"]["x"], ax.set_xticks, ax.set_xticklabels, ax.set_xlabel, True)
axis(g["y"], o["ticks"]["y"], ax.set_yticks, ax.set_yticklabels, ax.set_ylabel, False)
bar = fig.colorbar(mesh, ax=ax, aspect=40, pad=0.015)
bar.outline.set_visible(False)
bar.ax.tick_params(color=ink["axis"], labelcolor=ink["secondary"], length=3)
bar.set_label("Rows" + (" (log scale)" if log else ""), color=ink["secondary"], labelpad=8)
`,
  );
}
