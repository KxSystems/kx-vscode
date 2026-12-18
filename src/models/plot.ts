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

export interface Chart {
  data: string;
}

export interface Plot {
  charts: Chart[];
}

/**

 */


/**
 * For security, check that a value is a base64 PNG.
 * The extension will only write PNGs to a .plot file, so reject alternative payloads
 * - a quote or angle bracket ends the `src` attribute, and could be used to inject code
 *   like an onerror handler
 * - URLs can be used for tracking-images
 * @param value The value to test
 * @returns Whether it is safe to use as an image source
 */
export function isPngDataUri(value: unknown): value is string {
  const PNG_DATA_URI = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
  return typeof value === "string" && PNG_DATA_URI.test(value);
}

/**
 * Reads the contents of a .plot file, keeping only what can safely be shown. A
 * file can come from anywhere (a cloned repository, an attachment), so neither
 * its syntax nor its shape is trusted.
 * @param text The file's contents
 * @returns The plot, with every chart that is not a PNG data URI dropped; empty
 * when the text is not a plot at all
 */
export function parsePlot(text: string): Plot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { charts: [] };
  }
  const charts = (parsed as Partial<Plot> | null)?.charts;
  if (!Array.isArray(charts)) {
    return { charts: [] };
  }
  return {
    charts: charts.filter((chart): chart is Chart => isPngDataUri(chart?.data)),
  };
}
