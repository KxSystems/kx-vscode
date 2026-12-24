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

// What the Data Explorer's plots share: q (kxda) reduces the rows the tab
// shows, next to the data, and matplotlib, through PyKX in the same process,
// draws what q made. Only that small result crosses into Python. Each plot
// type (heatmap.ts) builds on the pieces here.

import {
  AxisBins,
  AxisScale,
  BinAxis,
  PlotLayout,
  PlotSize,
} from "../models/dataExplorer";
import { queryConstants } from "../models/queryResult";

// The q types kxda bins: numbers, and temporals but datetime
const BIN_TYPES = new Set([5, 6, 7, 8, 9, 12, 13, 14, 16, 17, 18, 19]);

/** Whether a plot can bin a column of q type `type` */
export function isBinnable(type: number): boolean {
  return BIN_TYPES.has(Math.abs(type));
}

export const MAX_BINS = 1000;

// A bin width: a number, or a q temporal literal such as 0D00:05 or 00:05.
// Only these characters, as it goes into q as text that q evaluates.
const WIDTH = /^[0-9][0-9A-Za-z.:+-]*$/;

export function isScale(scale: unknown): scale is AxisScale {
  return scale === "linear" || scale === "log";
}

/**
 * A binned axis changed by `axis`, from the webview or an agent, over
 * `fallback`: a message for the first thing in it that isn't a setting
 */
export function readBinAxis(
  axis: unknown,
  fallback: BinAxis,
): BinAxis | string {
  const value = (axis ?? {}) as Partial<Record<keyof BinAxis, unknown>>;
  const next: BinAxis = { ...fallback };
  if (value.column !== undefined) {
    if (typeof value.column !== "string") return "A column must be a name.";
    next.column = value.column;
  }
  if (value.scale !== undefined) {
    if (!isScale(value.scale)) return 'A scale is "linear" or "log".';
    next.scale = value.scale;
  }
  if (value.bins !== undefined) {
    const bins = Number(value.bins);
    if (!Number.isInteger(bins) || bins < 1 || bins > MAX_BINS) {
      return `Bins must be a whole number from 1 to ${MAX_BINS}.`;
    }
    next.bins = bins;
    // A count asked for replaces a width set before
    if (value.width === undefined) delete next.width;
  }
  if (value.width !== undefined) {
    const width = `${value.width ?? ""}`.trim();
    if (width === "") {
      delete next.width;
    } else if (!WIDTH.test(width)) {
      return `A bin width is a number, or a q literal in the column's units such as 0D00:05: "${width}" isn't one.`;
    } else {
      next.width = width;
    }
  }
  return next;
}

/** Why `axis` can't be binned over columns `binnable`, or undefined */
export function unbinnable(
  name: string,
  axis: BinAxis,
  binnable: string[],
  plot: string,
): string | undefined {
  if (!axis.column) return `Pick the ${name} column.`;
  if (!binnable.includes(axis.column)) {
    return `${axis.column} isn't a numeric or temporal column of this value, so the ${plot} can't bin it. Columns it can: ${binnable.join(", ")}.`;
  }
  return undefined;
}

// A bin edge as a number, as IPC gives a number, or text, as kxda gives a
// temporal in its own type
function readValue(value: unknown): string | number {
  return typeof value === "number" ? value : `${value ?? ""}`;
}

/** One binned axis of kxda's reply, or undefined for anything else */
export function readBins(axis: any): AxisBins | undefined {
  if (!Array.isArray(axis?.low) || !Array.isArray(axis?.high)) {
    return undefined;
  }
  return {
    column: `${axis.column ?? ""}`,
    scale: axis.scale === "log" ? "log" : "linear",
    low: axis.low.map(readValue),
    high: axis.high.map(readValue),
  };
}

/** Counts as kxda gives them, a list per row: one bin across comes back as atoms */
export function readCounts(counts: unknown[]): number[][] {
  return counts.map((row: unknown) =>
    (Array.isArray(row) ? row : [row]).map(Number),
  );
}

/**
 * A range as a breadcrumb shows it, short: one value when both ends are the
 * same, a timestamp's day once, and no fraction of a second unless the ends
 * are within one, then only the digits that tell them apart; the crumb's
 * tooltip has it all
 */
export function rangeLabel(
  minimum: string | number,
  maximum: string | number,
): string {
  const cut = (value: string | number, digits: number) =>
    binLabel(value).replace(
      /(\d\d:\d\d:\d\d)\.(\d+)$/,
      (_, time: string, fraction: string) =>
        digits ? `${time}.${fraction.slice(0, digits)}` : time,
    );
  let low = cut(minimum, 0);
  let high = cut(maximum, 0);
  for (const digits of [3, 6, 9]) {
    if (low !== high || minimum === maximum) break;
    low = cut(minimum, digits);
    high = cut(maximum, digits);
  }
  const day = /^(\d{4}\.\d\d\.\d\d)D(.*)$/;
  const [a, b] = [day.exec(low), day.exec(high)];
  if (low === high) return a ? `${a[1]} ${a[2]}` : low;
  if (a && b && a[1] === b[1]) {
    low = `${a[1]} ${a[2]}`;
    high = b[2];
  }
  return `${low}–${high}`;
}

/** A bin edge as a plot labels it */
export function binLabel(value: string | number): string {
  if (typeof value === "number") {
    return Number.isInteger(value) ? `${value}` : `${+value.toPrecision(4)}`;
  }
  // A timestamp's or time's zero fraction
  return value.replace(/\.0+$/, "");
}

// The space the image has when the webview hasn't said, in CSS pixels
const DEFAULT_SIZE: PlotSize = { width: 900, height: 560, scale: 1 };

// Where the axes are when the image doesn't say: the Python reads where
// matplotlib's constrained layout put them and writes it into the PNG
const DEFAULT_AXES = { left: 0.1, bottom: 0.15, width: 0.72, height: 0.78 };

/**
 * The size to draw a plot that fills `size`: at its full size and the
 * screen's pixel ratio, so it is sharp and isn't scaled. Where the axes sit
 * comes from the image once drawn (pngLayout).
 */
export function plotLayout(size: PlotSize = DEFAULT_SIZE): PlotLayout {
  const clamp = (value: number, low: number, high: number) =>
    Math.min(high, Math.max(low, Number.isFinite(value) ? value : low));
  return {
    ...DEFAULT_AXES,
    cssWidth: Math.round(clamp(size.width, 420, 4000)),
    cssHeight: Math.round(clamp(size.height, 300, 3000)),
    scale: clamp(size.scale, 1, 3),
  };
}

// The key of the PNG text chunk the Python writes the axes' place into
const LAYOUT_KEY = "kx-layout";

/**
 * Where the axes are in a plot the Python drew, as fractions of the image
 * from the bottom left, and the Y axis's limits: read from the PNG's tEXt
 * chunk. Undefined when it has none.
 */
export function pngLayout(
  dataUrl: string,
):
  | Pick<PlotLayout, "left" | "bottom" | "width" | "height" | "yLimits">
  | undefined {
  const png = Buffer.from(
    dataUrl.replace(/^data:image\/png;base64,/, ""),
    "base64",
  );
  // After the 8-byte signature, chunks: length, type, data, CRC
  for (let at = 8; at + 8 <= png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + length);
    if (type === "IDAT" || type === "IEND") break;
    if (type === "tEXt") {
      const split = data.indexOf(0);
      if (split > 0 && data.toString("latin1", 0, split) === LAYOUT_KEY) {
        try {
          const axes = JSON.parse(data.toString("latin1", split + 1));
          const fractions = [axes.left, axes.bottom, axes.width, axes.height];
          if (
            fractions.every((n) => typeof n === "number" && n >= 0 && n <= 1)
          ) {
            const limits = axes.yLimits;
            const yLimits =
              Array.isArray(limits) &&
              limits.length === 2 &&
              limits.every((n: unknown) => Number.isFinite(n))
                ? ([limits[0], limits[1]] as [number, number])
                : undefined;
            return {
              left: axes.left,
              bottom: axes.bottom,
              width: axes.width,
              height: axes.height,
              ...(yLimits && { yLimits }),
            };
          }
        } catch {
          return undefined;
        }
      }
    }
    at += 12 + length;
  }
  return undefined;
}

// Text, axis and grid inks for each theme kind
const INK = {
  light: {
    primary: "#191919",
    secondary: "#666666",
    axis: "#c2c2c2",
    grid: "#e6e6e6",
  },
  dark: {
    primary: "#efefef",
    secondary: "#9c9c9c",
    axis: "#474747",
    grid: "#2e2e2e",
  },
};

// The UI sans faces to draw in, the first the q host has
const FONTS = [
  "Segoe UI",
  "Inter",
  "SF Pro Text",
  "Helvetica Neue",
  "Helvetica",
  "Arial",
  "Liberation Sans",
  "Noto Sans",
  "Ubuntu",
  "DejaVu Sans",
];

// Python's text for a JSON value: a JSON string is a Python string literal
function pyString(text: string) {
  return JSON.stringify(text);
}

/**
 * The Python, run in q through PyKX, that draws a plot of what `dataCall`
 * reads from kxda as a PNG: its last expression is the image's bytes.
 * `body`, Python at the indent of a with block, draws on `ax` in `fig`, with
 * the data as `g` and `options` merged into `o`. matplotlib's constrained
 * layout fits the labels, and where it put the axes, and the Y axis's
 * limits, are written into the PNG (pngLayout reads them), so the webview can
 * map a click to what is under it. Everything is in one function, so nothing
 * is left in the user's Python but it.
 */
export function plotPython(
  dataCall: string,
  dark: boolean,
  layout: PlotLayout,
  options: Record<string, unknown>,
  body: string,
): string {
  // 100 dpi per CSS pixel ratio: the image is cssWidth by cssHeight CSS
  // pixels, and a point of text is the size it is anywhere else
  const all = JSON.stringify({
    ...options,
    ink: dark ? INK.dark : INK.light,
    fonts: FONTS,
    key: LAYOUT_KEY,
    inchesWide: layout.cssWidth / 100,
    inchesHigh: layout.cssHeight / 100,
    dpi: 100 * layout.scale,
    // The device pixels in one CSS pixel
    px: layout.scale,
    ticks: {
      x: Math.max(3, Math.floor(layout.cssWidth / 110)),
      y: Math.max(3, Math.floor(layout.cssHeight / 55)),
    },
  });
  const indented = body
    .trim()
    .split("\n")
    .map((line) => (line ? `        ${line}` : line))
    .join("\n");
  return `def _kx_plot():
    import io
    import datetime
    import json
    import math
    import re
    import matplotlib
    from matplotlib import font_manager, ticker
    from matplotlib.backends.backend_agg import FigureCanvasAgg
    from matplotlib.figure import Figure
    from matplotlib.colors import LinearSegmentedColormap, LogNorm, Normalize
    import numpy as np
    import pykx as kx

    o = json.loads(${pyString(all)})
    g = kx.q(${pyString(dataCall)}).py()
    ink = o["ink"]

    def name(v):
        return v.decode("utf-8") if isinstance(v, bytes) else str(v)

    def number(v):
        if float(v).is_integer() and abs(v) < 1e15:
            return f"{int(v):,}"
        return f"{v:,.0f}" if abs(v) >= 1e4 else f"{v:.4g}"

    # Tick labels, and what they all share, for the axis title. Temporal
    # ticks are rounded to a tenth of their spacing or finer and shown to
    # that: a timestamp's date goes in the title when every tick is on one
    # day, and under the time where the day changes otherwise
    stamp = re.compile(r"(\\d{4})\\.(\\d\\d)\\.(\\d\\d)D(\\d\\d):(\\d\\d):(\\d\\d)(?:\\.(\\d+))?")
    day = re.compile(r"(\\d{4})\\.(\\d\\d)\\.(\\d\\d)")
    clock = re.compile(r"(-?)(?:(\\d+)D)?(\\d\\d):(\\d\\d)(?::(\\d\\d)(?:\\.(\\d+))?)?")
    SEC = 10**9
    DAY = 86400 * SEC
    EPOCH = datetime.date(2000, 1, 1)

    # A temporal text as its kind and whole nanoseconds, or None
    def instant(t):
        m = stamp.fullmatch(t)
        if m:
            y, mo, d, h, mi, s, f = m.groups()
            days = (datetime.date(int(y), int(mo), int(d)) - EPOCH).days
            clock_ns = (int(h) * 3600 + int(mi) * 60 + int(s)) * SEC
            return "stamp", days * DAY + clock_ns + int((f or "").ljust(9, "0")[:9])
        m = day.fullmatch(t)
        if m:
            y, mo, d = m.groups()
            return "stamp", (datetime.date(int(y), int(mo), int(d)) - EPOCH).days * DAY
        m = clock.fullmatch(t)
        if m:
            sign, d, h, mi, s, f = m.groups()
            ns = (int(d or 0) * 86400 + int(h) * 3600 + int(mi) * 60 + int(s or 0)) * SEC
            ns += int((f or "").ljust(9, "0")[:9])
            return ("span" if d is not None else "clock"), -ns if sign else ns
        return None

    def clock_text(ns, unit):
        s, frac = divmod(ns, SEC)
        h, rest = divmod(s, 3600)
        t = f"{h:02d}:{rest // 60:02d}"
        if unit < 60 * SEC:
            t += f":{rest % 60:02d}"
        if unit < SEC:
            t += f".{frac // 10**6:03d}"
        return t

    def temporal(texts):
        found = [instant(t) for t in texts]
        if not found or not all(found) or len({k for k, _ in found}) > 1:
            return None
        kind = found[0][0]
        values = [v for _, v in found]
        gaps = [b - a for a, b in zip(values, values[1:]) if b > a]
        step = min(gaps) if gaps else 0
        units = ([DAY] if kind == "stamp" else []) + [60 * SEC, SEC, 10**6]
        unit = next((u for u in units if u * 10 <= step), None)
        if unit is None:
            return None
        values = [(v + unit // 2) // unit * unit for v in values]
        # Shows no more than the ticks need: no zero seconds or milliseconds
        while unit < 60 * SEC and all(v % (unit * (60 if unit == SEC else 1000)) == 0 for v in values):
            unit *= 60 if unit == SEC else 1000
        if kind == "stamp":
            days = [v // DAY for v in values]
            dates = [(EPOCH + datetime.timedelta(days=d)).strftime("%Y.%m.%d") for d in days]
            if all(v % DAY == 0 for v in values):
                return dates, ""
            times = [clock_text(v % DAY, unit) for v in values]
            if len(set(days)) == 1:
                return times, dates[0]
            return [t + ("\\n" + dates[i] if i == 0 or days[i] != days[i - 1] else "") for i, t in enumerate(times)], ""
        if kind == "span":
            def span(v):
                d, rest = divmod(abs(v), DAY)
                return ("-" if v < 0 else "") + (f"{d}D" if d else "") + clock_text(rest, unit)
            return [span(v) for v in values], ""
        return [clock_text(v, unit) for v in values], ""

    def labels(values):
        texts = [name(v) if isinstance(v, (bytes, str)) else number(v) for v in values]
        return temporal(texts) or ([re.sub(r"\\.0+$", "", t) for t in texts], "")

    # The nanoseconds in one of a temporal column's units, from how q writes
    # it: a time (hh:mm:ss.mmm) counts milliseconds, a second seconds, a
    # minute minutes and a date days; a timestamp and a timespan, nanoseconds
    def unit_of(t, kind):
        if kind != "clock":
            return 1 if "D" in t else DAY
        parts = t.lstrip("-").split(":")
        if len(parts) == 2:
            return 60 * SEC
        return 10**6 if "." in parts[2] else SEC

    # Nanoseconds as q writes a value of the kind, for labels to read
    def q_text(kind, ns):
        sign = "-" if ns < 0 else ""
        d, rest = divmod(abs(ns), DAY)
        s, frac = divmod(rest, SEC)
        hms = f"{s // 3600:02d}:{s % 3600 // 60:02d}:{s % 60:02d}.{frac:09d}"
        if kind == "stamp":
            return (EPOCH + datetime.timedelta(days=ns // DAY)).strftime("%Y.%m.%d") + "D" + hms
        if kind == "span":
            return f"{sign}{d}D{hms}"
        return f"{sign}{d * 24 + s // 3600:02d}:{s % 3600 // 60:02d}:{s % 60:02d}.{frac:09d}"

    # Round steps for a temporal axis, from 10 milliseconds to two weeks
    STEPS = (
        [10**6 * k for k in (10, 20, 50, 100, 200, 500)]
        + [SEC * k for k in (1, 2, 5, 10, 15, 30)]
        + [60 * SEC * k for k in (1, 2, 5, 10, 15, 30)]
        + [3600 * SEC * k for k in (1, 2, 3, 6, 12)]
        + [DAY * k for k in (1, 2, 7, 14)]
    )

    # Round values over a binned axis, at most "most" gaps apart, as where
    # they fall in bins from 0 and their labels: bin i runs from
    # low[0] + i * width (in log10 on a log scale, and in the column's units
    # for a temporal). None when there aren't two, as for a month column.
    def round_ticks(a, most):
        n = len(a["low"])
        w = a["width"]
        first = a["low"][0]
        if not n or not w or w <= 0:
            return None
        nice = lambda lo, hi, whole: ticker.MaxNLocator(
            nbins=most, steps=[1, 2, 2.5, 5, 10], integer=whole).tick_values(lo, hi)
        if isinstance(first, (bytes, str)):
            text = name(first)
            got = instant(text)
            if not got:
                return None
            kind, lo = got
            per = w * unit_of(text, kind)
            span = n * per
            step = next((s for s in STEPS if s * most >= span), None)
            if step is None and kind == "stamp":
                # Past two weeks a step, the first of every month or months
                start = EPOCH + datetime.timedelta(days=lo // DAY)
                end = EPOCH + datetime.timedelta(days=(lo + span) // DAY)
                since, until = start.year * 12 + start.month - 1, end.year * 12 + end.month - 1
                k = next((m for m in (1, 2, 3, 6, 12, 24, 60, 120) if m * most >= until - since), 240)
                months = range(-(-since // k) * k, until + 1, k)
                values = [(datetime.date(m // 12, m % 12 + 1, 1) - EPOCH).days * DAY for m in months]
            elif step is None or span < 2 * STEPS[0]:
                unit = DAY if step is None else 1
                values = [int(round(v)) * unit for v in nice(lo / unit, (lo + span) / unit, True)]
            else:
                values = list(range(-(-lo // step) * step, lo + span + 1, step))
            at = [(v - lo) / per for v in values]
            values = [q_text(kind, v) for v in values]
        else:
            log = name(a["scale"]) == "log"
            if log and first <= 0:
                return None
            lo = math.log10(first) if log else float(first)
            top = lo + n * w
            values = []
            if log:
                values = ticker.LogLocator(base=10, numticks=most + 2).tick_values(10**lo, 10**top)
                if sum(lo <= math.log10(v) <= top for v in values if v > 0) < 2:
                    values = nice(10**lo, 10**top, False)
            else:
                values = nice(lo, top, isinstance(first, int))
            values = [v for v in values if v > 0] if log else list(values)
            at = [((math.log10(v) if log else v) - lo) / w for v in values]
        kept = [(t, v) for t, v in zip(at, values) if -1e-9 <= t <= n + 1e-9]
        if len(kept) < 2:
            return None
        texts, shared = labels([v for _, v in kept])
        return [t for t, _ in kept], texts, shared

    # A binned axis, in bins from 0: ticks at round values, or at bin edges
    # labelled with the values there when there are none, and the column's
    # name with what they share
    def axis(a, most, set_ticks, set_labels, set_title, rotate):
        n = len(a["low"])
        found = round_ticks(a, most)
        if found:
            ticks, texts, shared = found
        else:
            ticks = sorted(set(int(round(t)) for t in np.linspace(0, n, min(n, most) + 1)))
            texts, shared = labels([a["low"][t] if t < n else a["high"][n - 1] for t in ticks])
        set_ticks(ticks)
        # Slanted when the widest line would crowd its neighbours
        room = o["inchesWide"] * 100 * 0.85 / max(1, len(ticks) - 1)
        widest = max(len(line) for t in texts for line in t.split("\\n"))
        long = rotate and widest * 6.2 > room * 0.9
        set_labels(texts, rotation=30 if long else 0, ha="right" if long else "center") if rotate else set_labels(texts)
        title = name(a["column"])
        notes = [x for x in (shared, "log scale" if name(a["scale"]) == "log" else "") if x]
        set_title(title + (f" ({', '.join(notes)})" if notes else ""), labelpad=6)

    have = {f.name for f in font_manager.fontManager.ttflist}
    family = next((f for f in o["fonts"] if f in have), "DejaVu Sans")
    style = {
        "font.family": family,
        "font.size": 8,
        "text.color": ink["primary"],
        "axes.labelcolor": ink["secondary"],
        "axes.labelsize": 8.5,
        "axes.edgecolor": ink["axis"],
        "axes.linewidth": 0.8,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "xtick.color": ink["axis"],
        "ytick.color": ink["axis"],
        "xtick.labelcolor": ink["secondary"],
        "ytick.labelcolor": ink["secondary"],
        "xtick.major.size": 3,
        "ytick.major.size": 3,
        "xtick.major.width": 0.8,
        "ytick.major.width": 0.8,
        "legend.labelcolor": ink["secondary"],
        "legend.frameon": False,
    }
    # Leaves out what an older matplotlib hasn't
    style = {k: v for k, v in style.items() if k in matplotlib.rcParams}
    size = dict(figsize=(o["inchesWide"], o["inchesHigh"]), dpi=o["dpi"])
    with matplotlib.rc_context(style):
        # A figure of its own, not pyplot's, so the user's backend and figures
        # are left as they are
        try:
            fig = Figure(layout="constrained", **size)
        except TypeError:
            fig = Figure(constrained_layout=True, **size)
        FigureCanvasAgg(fig)
        ax = fig.add_subplot()
${indented}
        # Lays it out, then says where the axes ended up
        fig.canvas.draw()
        p = ax.get_position()
        placed = json.dumps({
            "left": p.x0, "bottom": p.y0, "width": p.width, "height": p.height,
            "yLimits": [float(v) for v in ax.get_ylim()]})
        buf = io.BytesIO()
        fig.savefig(buf, format="png", transparent=True, metadata={o["key"]: placed})
    return buf.getvalue()

_kx_plot()`;
}

/**
 * What to do when an error says the q process lacks what a plot needs to
 * draw: PyKX, or a Python module such as matplotlib. Undefined otherwise.
 */
export function plotErrorHint(error: string): string | undefined {
  const message = error.startsWith(queryConstants.error)
    ? error.slice(queryConstants.error.length)
    : error;
  const firstLine = message.split("\n")[0].trim();

  // evaluatePy.q's own check, or q naming a .pykx function it hasn't got
  if (
    firstLine.includes(".pykx is not defined") ||
    /^'?\.pykx(\.\w+)*$/.test(firstLine)
  ) {
    return "PyKX isn't loaded in this q process. Plots are drawn with matplotlib, in Python, which runs in q through PyKX: load it with \\l pykx.q (installing it first with pip install pykx, if need be), then plot again.";
  }

  const missing = /No module named '([\w.]+)'/.exec(message);
  if (missing) {
    const module = missing[1].split(".")[0];
    return `The Python that PyKX uses in this q process has no module '${module}'. Install it in that Python environment (for example pip install ${module}), then plot again; if it still isn't found, restart the q process.`;
  }
  return undefined;
}

const DATA_URL = "data:image/png;base64,";

/** A PNG's size, read from its IHDR chunk, and its length in bytes */
export function pngSize(dataUrl: string): {
  width?: number;
  height?: number;
  bytes: number;
} {
  const encoded = dataUrl.startsWith(DATA_URL)
    ? dataUrl.slice(DATA_URL.length)
    : dataUrl;
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  const bytes = (encoded.length * 3) / 4 - padding;
  // The signature (8), the IHDR chunk's length and type (8), then its width
  // and height
  const head = Buffer.from(encoded.slice(0, 32), "base64");
  if (head.length < 24 || head.toString("latin1", 12, 16) !== "IHDR") {
    return { bytes };
  }
  return {
    width: head.readUInt32BE(16),
    height: head.readUInt32BE(20),
    bytes,
  };
}
