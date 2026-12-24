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

// What each drawn plot type does, the same steps for each: its settings'
// defaults and checks, the kxda call that reduces the rows, reading its
// reply, the Python that draws it, and a drill into its rows.

import {
  applyHeatmapSettings,
  binBounds,
  heatmapDefaults,
  heatmapPython,
  heatmapUnplottable,
  parseGrid,
} from "./heatmap";
import { KxdaAxisSpec, kxdaBinsCall } from "./kxda";
import {
  BinAxis,
  DrillRange,
  Bound,
  DrawnSettings,
  DrawnType,
  HeatmapGrid,
  HeatmapSettings,
  PlotData,
  PlotLayout,
} from "../models/dataExplorer";

/** The columns of the value shown that a plot can use, by field */
export interface PlotColumns {
  /** Numbers and temporals, to bin */
  binnable: string[];
}

export interface PlotKind<S extends DrawnSettings, D extends PlotData> {
  /** The .kxda function `call` calls, to explain its error */
  fn: string;
  /** The settings it starts with over these columns */
  defaults(columns: PlotColumns): S;
  /** The settings with any column the value hasn't, as after going back up a drill, replaced */
  fit(settings: S, columns: PlotColumns): S;
  /** Settings changed by a change from the webview or an agent, or why not */
  apply(current: S, change: unknown): S | string;
  /** Why the settings can't be drawn over these columns, or undefined */
  unplottable(settings: S, columns: PlotColumns): string | undefined;
  /** The kxda call, as q text, that reduces step `step` of a tab's rows */
  call(tabId: string, step: number, settings: S): string;
  /** That call's reply, or undefined for anything else */
  parse(reply: unknown): D | undefined;
  /** The Python that draws what `dataCall` reads (see plotPython) */
  python(
    dataCall: string,
    settings: S,
    dark: boolean,
    layout: PlotLayout,
  ): string;
  /**
   * The bounds of the rows at x, y of what it drew, each a bin or a run of
   * bins, either left out for the whole axis; or why there are none
   */
  drill(data: D, x?: DrillRange, y?: DrillRange): Bound[] | string;
}

function axisSpec(axis: BinAxis): KxdaAxisSpec {
  return {
    column: axis.column ?? "",
    scale: axis.scale,
    ...(axis.width ? { width: axis.width } : { bins: axis.bins }),
  };
}

// An axis with a column the value hasn't takes the default's
function fitAxis(axis: BinAxis, fallback: BinAxis, binnable: string[]) {
  return axis.column && binnable.includes(axis.column)
    ? axis
    : { ...axis, column: fallback.column };
}

const heatmap: PlotKind<HeatmapSettings, HeatmapGrid> = {
  fn: "bins",
  defaults: ({ binnable }) => heatmapDefaults(binnable),
  fit: (settings, { binnable }) => {
    const defaults = heatmapDefaults(binnable);
    return {
      ...settings,
      x: fitAxis(settings.x, defaults.x, binnable),
      y: fitAxis(settings.y, defaults.y, binnable),
    };
  },
  apply: applyHeatmapSettings,
  unplottable: (settings, { binnable }) =>
    heatmapUnplottable(settings, binnable),
  call: (tabId, step, settings) =>
    kxdaBinsCall(tabId, step, axisSpec(settings.x), axisSpec(settings.y)),
  parse: parseGrid,
  python: heatmapPython,
  drill: binBounds,
};

const KINDS = { heatmap };

/** What plot type `type` does */
export function plotKind(type: DrawnType): PlotKind<DrawnSettings, PlotData> {
  // Each kind takes its own settings and data, which the caller keeps by type
  return KINDS[type] as unknown as PlotKind<DrawnSettings, PlotData>;
}
