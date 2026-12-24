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

// Loading kxda, the Data Explorer's result cache (resources/q/mod/kxda/init.q),
// into a connected q process as .kxda. No version is checked: whatever q the
// process runs, the loader tries, and a failure is explained.
//
// The extension installs kxda where KDB-X looks for modules, so any q session
// on that host can load it with .kxda:use`kxda: in ~/.kx/mod (%USERPROFILE%
// on Windows) when that is on the module search path (.Q.m.SP), otherwise in
// the search path's first folder. The copy it writes carries a stamp, on its
// first line and in .kxda.stamp, naming the extension's version and the hash
// of the module it ships, so the extension can tell its own copy, and which
// build, from one the process's owner installed.

import { createHash } from "crypto";

// How .kxda came to be loaded:
// - found: already loaded, by the user or an earlier run, and current, a
//   newer copy of the extension's, or not the extension's
// - stale: already loaded, and an older copy of the extension's
// - installed: a copy that isn't the extension's, found on the search path
// - reused: the extension's current copy, or a newer one written by a newer
//   extension, found on the search path
// - written: the extension's copy, installed where there was none
// - updated: the extension's copy, written over an older one of its own
// - reloaded: loaded again into the running process, with .Q.m.reuse
export type KxdaHow =
  | "found"
  | "stale"
  | "installed"
  | "reused"
  | "written"
  | "updated"
  | "reloaded";

export interface KxdaLoaded {
  how: KxdaHow;
  version: string;
}

// What the loader may do: only look, write kxda if it has to and load it, or
// also load it again into a process that has it already
export const enum KxdaMode {
  Look = 0,
  Write = 1,
  Reload = 2,
}

// The files use looks for, in each .Q.m.SP folder, in the order it looks
// (the .so forms aren't looked for)
const MODULE_FILES = [
  "kxda.k",
  "kxda.q",
  "kxda.k_",
  "kxda.q_",
  "kxda/init.k",
  "kxda/init.q",
  "kxda/init.k_",
  "kxda/init.q_",
];

// Errors the loader signals start with this, so they can be told apart from
// whatever else q reports
export const KXDA_LOAD_ERROR = "kxda.load: ";

const E = KXDA_LOAD_ERROR;

// [stamp; the module's text; mode] -> "<how> <version>", or in Look mode, or
// in any mode sent no module text, "missing <path>" or "outdated <path>" when
// kxda would have to be written to <path> first: nothing is written without
// leave. One line, as it is also
// sent as text through .vscode.runQQuery, whose evaluator splits code into
// lines.
export const KXDA_LOADER = [
  "{[stamp;src;mode]",
  "has:{$[99h=type v:@[value;`.kxda;()]; `version in key v; 0b]};",
  'older:{[a;b] v:{3#("J"$"." vs first "-" vs x),0 0 0}; a:v a; b:v b; i:first where a<>b; $[null i; 0b; a[i]<b[i]]};',
  'state:{[older;stamp;how] s:$[`stamp in key .kxda; .kxda.stamp; ""]; $[10h<>type s; how; not s like "kx-vscode *"; how; s~stamp; how; older[(" " vs stamp)1; (" " vs s)1]; how; "stale"]," ",.kxda.version}[older;stamp];',
  'if[has[] and mode<2; :state "found"];',
  `sp:@[value;\`.Q.m.SP;{'"${E}no module search path (.Q.m.SP): ",x}];`,
  "if[10h=type sp; sp:enlist sp];",
  `if[0=count sp; '"${E}the module search path (.Q.m.SP) is empty"];`,
  'sp:{$["/"=last x; -1_x; x]} each ssr[;"\\\\";"/"] each sp;',
  `fs:(${MODULE_FILES.map((file) => `"${file}"`).join(";")});`,
  'c:raze {(x,"/"),/:y}[;fs] each sp;',
  "c:c where {not ()~key hsym `$x} each c;",
  'l:$[count c; @[{first read0 hsym `$x}; first c; ""]; ""]; if[10h<>type l; l:""];',
  'p:"/ ",stamp;',
  'mine:$[count c; (first[c] like "*/kxda/init.q") and l like "/ kx-vscode *"; 0b];',
  'how:$[0=count c; `written; not mine; `installed; p~(count p) sublist l; `reused; older[(" " vs p)2; (" " vs l)2]; `reused; `updated];',
  "f:$[count c; first c; [",
  ' w:.z.o like "w*"; n:{[w;x] $[w; lower x; x]}[w];',
  ' h:ssr[getenv $[w; `USERPROFILE; `HOME];"\\\\";"/"];',
  ' m:(n each sp)~\\:n h,"/.kx/mod";',
  ' $[any m; sp first where m; first sp],"/kxda/init.q"]];',
  'if[(how in `written`updated) and (mode=0) or 0=count src; :$[how=`written; "missing "; "outdated "],f];',
  `if[how in \`written\`updated; .[{[f;s] (hsym \`$f) 0: {$[count[x] and ""~last x; -1_x; x]} "\\n" vs s}; (f;src); {[f;e] '"${E}could not write ",f,": ",e}[f]]];`,
  `ld:$[mode=2; @[value; \`.Q.m.reuse; {'"${E}this q has no .Q.m.reuse to reload kxda with"}]; use];`,
  `.kxda:@[ld; \`kxda; {'"${E}",$[x; ".Q.m.reuse\`kxda"; "use\`kxda"]," failed: ",y}[mode=2]];`,
  `if[not has[]; '"${E}the kxda module loaded, but has no version"];`,
  'state $[mode=2; "reloaded"; string how]}',
].join(" ");

// The stamp of the module the extension ships: its version and the module's
// hash, so a rebuild with the same version still counts as a new copy
export function kxdaStamp(version: string, source: string): string {
  const hash = createHash("sha1").update(source).digest("hex");
  return `kx-vscode ${version} sha1:${hash}`;
}

// init.q's line that holds the stamp, empty as the repo has it
const STAMP_LINE = /^stamp:"".*$/m;

// The module as the extension writes it: the stamp on its first line, where
// anyone reading the file sees who wrote it, and in its stamp variable, where
// the extension sees which copy a process has loaded
export function kxdaModuleText(stamp: string, source: string): string {
  if (!STAMP_LINE.test(source)) {
    throw new Error(`${KXDA_LOAD_ERROR}the bundled init.q has no stamp line`);
  }
  return (
    `/ ${stamp}: written by the kdb VS Code extension, which replaces this file when it updates kxda, so edits here are overwritten\n` +
    source.replace(STAMP_LINE, `stamp:${qString(stamp)}`)
  );
}

// s as a q string literal
const Q_ESCAPES: Record<string, string> = {
  "\\": "\\\\",
  '"': '\\"',
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
};

export function qString(s: string): string {
  let escaped = "";
  for (const c of s) {
    const code = c.charCodeAt(0);
    escaped +=
      Q_ESCAPES[c] ??
      (code < 32 ? "\\" + code.toString(8).padStart(3, "0") : c);
  }
  return `"${escaped}"`;
}

// The loader applied to its arguments, as q text for .vscode.runQQuery
export function kxdaLoaderCall(
  stamp: string,
  source: string,
  mode: KxdaMode,
): string {
  return `${KXDA_LOADER}[${qString(stamp)};${qString(source)};${mode}]`;
}

// Asks a process that has kxda loaded already which copy it is, as q text:
// "found <version>" or "stale <version>", as the loader says, or "none"
// where there is no .kxda. Only then is the loader sent, in Look mode, which
// for a loaded .kxda only reads its stamp: nothing is written or loaded.
export function kxdaPeekCall(stamp: string): string {
  return `$[99h=type @[value;\`.kxda;()]; ${KXDA_LOADER}[${qString(stamp)};"";${KxdaMode.Look}]; "none"]`;
}

// Where the loader would write kxda, from its "missing <path>" or "outdated
// <path>" reply, and whether that replaces an older copy of the extension's;
// undefined for any other reply
export function parseKxdaWrite(
  reply: unknown,
): { path: string; update: boolean } | undefined {
  if (typeof reply !== "string") return undefined;
  const text = reply.trim().replace(/^"(.*)"$/, "$1");
  const match = /^(missing|outdated) (.+)$/.exec(text);
  return match
    ? { path: match[2], update: match[1] === "outdated" }
    : undefined;
}

// Why kxda isn't loaded when writing it to `path` wasn't allowed: the user
// declined when asked, or `turnedOff`, kdb.dataExplorer.loadBackend is never.
// A refusal isn't saved, so running the query again asks again.
export function explainKxdaNotAllowed(
  label: string,
  path: string,
  update = false,
  turnedOff = false,
): string {
  const what = update
    ? `updating the older copy of kxda at ${path} on that q process's host`
    : `installing kxda at ${path} on that q process's host`;
  const why = turnedOff
    ? `${capitalize(what)} is turned off by the kdb.dataExplorer.loadBackend setting. Set it to ask or always and run the query again`
    : `You chose not to allow ${what}. Run the query again and choose ${update ? "Update" : "Install"} and load`;
  return `The Data Explorer needs the kxda q module, which isn't loaded on ${label}. ${why}, or have the process's owner install kxda in a folder on its module search path (.Q.m.SP).`;
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// The loader's "<how> <version>", or undefined for any other reply
export function parseKxdaLoaded(reply: unknown): KxdaLoaded | undefined {
  if (typeof reply !== "string") {
    return undefined;
  }
  // .vscode.runQQuery's text format shows a string quoted
  const text = reply.trim().replace(/^"(.*)"$/, "$1");
  const match =
    /^(found|stale|installed|reused|written|updated|reloaded) (\S+)$/.exec(
      text,
    );
  return match ? { how: match[1] as KxdaHow, version: match[2] } : undefined;
}

// What it means that the process runs an older copy of the extension's kxda,
// and what the user can do about it
export function explainKxdaStale(label: string): string {
  return `The kxda module on ${label} is out of date: the q process is running an older copy than this extension ships. Restart the q process to load the new one, or reload it now. Reloading clears every result the Data Explorer keeps on that process, for every tab, window and agent using it.`;
}

// The first line of a q error, which a stack trace can follow, without the
// `Error: ` an Error's text adds or the `'` q signals it with
function firstErrorLine(error: string) {
  return error
    .trim()
    .split(/\r?\n/)[0]
    .replace(/^(Error: )?'?/, "")
    .trim();
}

// q's error, on a line of its own after the explanation, as q shows it
function qErrorLine(error: string) {
  return `\nq error: '${error.trim().replace(/^'/, "")}`;
}

// What a failure to load kxda means, and what the user can do about it
export function explainKxdaError(error: string): string {
  const message = error.replace(/^'/, "").trim();
  const what =
    "The Data Explorer needs the kxda q module, which could not be loaded";
  if (message.startsWith(KXDA_LOAD_ERROR + "no module search path")) {
    return `${what}: this q process has no module search path, so it has no use and isn't KDB-X. Its owner can load kxda into .kxda as a script instead.${qErrorLine(message)}`;
  }
  if (message.startsWith(KXDA_LOAD_ERROR + "could not write")) {
    return `${what}: the q process couldn't write it to its module folder. Its owner can install kxda in a folder on its module search path (.Q.m.SP) instead.${qErrorLine(message)}`;
  }
  if (message.startsWith(KXDA_LOAD_ERROR + "this q has no .Q.m.reuse")) {
    return `The kxda module could not be reloaded: this q can't load a module again while it runs. Restart the q process to load the new one.${qErrorLine(message)}`;
  }
  if (message.startsWith(KXDA_LOAD_ERROR)) {
    return `${what}.${qErrorLine(message)}`;
  }
  return `${what}: the q process refused or failed the request that loads it, which a secured process may do. Its owner can load kxda into .kxda.${qErrorLine(message)}`;
}

// --- Calls into a loaded .kxda ----------------------------------------------

// What .kxda.info says about a step of a tab's cached result
export interface KxdaColumn {
  name: string;
  /** q's type number */
  type: number;
  /** q's attribute, s, u, p or g; empty for none */
  attribute: string;
  isKey: boolean;
}

export interface KxdaInfo {
  step: number;
  /** Rows (or items) at this step */
  count: number;
  kind: "table" | "dictionary" | "list" | "atom";
  columns: KxdaColumn[];
  /** The query's result's row count, before any cut to fit the cap */
  total: number;
  /** Whether the result was cut to fit the cap */
  cut: boolean;
  /** How long the query took to run, in ms: only open sends it */
  runtime?: number;
}

// The evaluator a secured process runs a tab's query with: its owner's
// .vscode.customQEvaluator when there is one, as .vscode.runQQuery would
const SECURE_EVALUATOR =
  '{[a] $[`customQEvaluator in key .vscode; `data`error`errorMsg!(.vscode.customQEvaluator a;0b;""); .vscode.i.evaluateQ a]}';

// [id; code; ctx] -> .kxda.open's reply, with evaluateQ.q's lambda (its text)
// as the evaluator. Sent as a lambda, to a process that isn't secured.
export function kxdaOpenLambda(evaluateQ: string): string {
  // A space before the semicolon, since evaluateQ.q ends in a newline
  return `{[id;code;ctx] evaluateQ: ${evaluateQ} ; .kxda.open[id;code;ctx;evaluateQ]}`;
}

// .kxda.open as q text, for .vscode.runQQuery on a secured process
export function kxdaOpenCall(id: string, code: string, ctx: string): string {
  return `.kxda.open[${qString(id)};${qString(code)};${qString(ctx)};${SECURE_EVALUATOR}]`;
}

// The rows of one page of a step, as q text
export function kxdaPageCall(
  id: string,
  step: number,
  offset: number,
  size: number,
): string {
  return `.kxda.page[${qString(id)};${step};${offset};${size}]`;
}

// One breadcrumb of a tab's trail, as .kxda.steps takes it: a sort of the
// step before it, a drill into one of its cells, the plot type it's shown as,
// or bounds that keep the rows whose values lie within them. A drill's row is
// its position in the step's object, as .kxda.rowIds gives it. A bound's
// minimum and maximum are q text in the column's type, as .kxda.bins gives
// them, or numbers.
export type KxdaCrumb =
  | { sort: { column: string; direction: "ascending" | "descending" } }
  | { drill: { row: number; column: string } }
  | { plotType: string }
  | { bounds: KxdaBound[] };

export interface KxdaBound {
  column: string;
  minimum: string | number;
  maximum: string | number;
}

// A bound's value as q: text, which kxda casts to the column's type, so a
// timestamp keeps its nanoseconds and a float its every digit
function qBoundValue(value: string | number) {
  return qString(typeof value === "number" ? `${value}` : value);
}

// A name as a q symbol, whatever characters it has
function qSymbol(name: string) {
  return `\`$${qString(name)}`;
}

function qCrumb(crumb: KxdaCrumb) {
  if ("sort" in crumb) {
    const direction = crumb.sort.direction === "descending" ? "desc" : "asc";
    return `(enlist\`sort)!enlist \`column\`direction!(${qSymbol(crumb.sort.column)};\`${direction})`;
  }
  if ("plotType" in crumb) {
    return `(enlist\`plotType)!enlist ${qSymbol(crumb.plotType)}`;
  }
  if ("bounds" in crumb) {
    // A list of dictionaries with the same keys is a table, whose rows kxda
    // takes one by one
    const bounds = crumb.bounds.map(
      (bound) =>
        `\`column\`minimum\`maximum!(${qSymbol(bound.column)};${qBoundValue(bound.minimum)};${qBoundValue(bound.maximum)})`,
    );
    return `(enlist\`bounds)!enlist ${bounds.length === 1 ? `enlist ${bounds[0]}` : `(${bounds.join(";")})`}`;
  }
  return `(enlist\`drill)!enlist \`row\`column!(${Math.trunc(crumb.drill.row)};${qSymbol(crumb.drill.column)})`;
}

// How .kxda.bins bins one axis of a plot
export interface KxdaAxisSpec {
  column: string;
  scale: "linear" | "log";
  bins?: number;
  /** A number, or q text in the column's units, such as 0D00:05 */
  width?: string;
}

function qAxisSpec(axis: KxdaAxisSpec) {
  const keys = ["column", "scale"];
  const values = [qSymbol(axis.column), `\`${axis.scale}`];
  if (axis.width !== undefined) {
    keys.push("width");
    values.push(qString(axis.width));
  } else {
    keys.push("bins");
    values.push(`${Math.max(1, Math.trunc(axis.bins ?? 50))}`);
  }
  return `${keys.map((key) => `\`${key}`).join("")}!(${values.join(";")})`;
}

// Bins step `step` of a tab for a heatmap, as q text: its reply is the grid
export function kxdaBinsCall(
  id: string,
  step: number,
  x: KxdaAxisSpec,
  y: KxdaAxisSpec,
): string {
  return `.kxda.bins[${qString(id)};${step};\`x\`y!(${qAxisSpec(x)};${qAxisSpec(y)})]`;
}

// The data of the plot last made for a tab, as q text
export function kxdaPlottedCall(id: string): string {
  return `.kxda.plotted[${qString(id)}]`;
}

// Sets a tab's breadcrumb trail, as q text: its reply is the last step's info
export function kxdaStepsCall(id: string, trail: KxdaCrumb[]): string {
  const crumbs = trail.map(qCrumb);
  const list =
    crumbs.length === 0
      ? "()"
      : crumbs.length === 1
        ? `enlist ${crumbs[0]}`
        : `(${crumbs.join(";")})`;
  return `.kxda.steps[${qString(id)};${list}]`;
}

// Each row's position in the step's object, for one page, as q text
export function kxdaRowIdsCall(
  id: string,
  step: number,
  offset: number,
  size: number,
): string {
  return `.kxda.rowIds[${qString(id)};${step};${offset};${size}]`;
}

// Forgets a tab's result, as q text: when the tab closes, or keeps another
export function kxdaDropCall(id: string): string {
  return `.kxda.drop[${qString(id)}]`;
}

// Marks an open tab's result as used now, so it doesn't expire, as q text:
// its reply lists the ids that had no result
export function kxdaTouchCall(id: string): string {
  return `.kxda.touch[${qString(id)}]`;
}

// The time to live of a result unused, in ms, as q text
export const KXDA_TTL_CALL = '"j"$1e-6*"j"$.kxda.limits[][`ttl]';

// Whether a q error is .kxda saying it has no result for the tab: it expired,
// was evicted for room, or its process restarted without a reload noticed
export function isKxdaMiss(error: string): boolean {
  return firstErrorLine(error).startsWith("kxda.miss");
}

// The whole of a step, as q text: for a string, which is one value
export function kxdaCacheCall(id: string, step: number): string {
  return `.kxda.cache[${qString(id)};${step}]`;
}

// .kxda.open's or .kxda.info's info, or undefined for anything else
export function parseKxdaInfo(data: unknown): KxdaInfo | undefined {
  const info = data as Partial<Record<keyof KxdaInfo, unknown>> | null;
  if (
    typeof info !== "object" ||
    info === null ||
    typeof info.count !== "number" ||
    typeof info.total !== "number" ||
    !["table", "dictionary", "list", "atom"].includes(`${info.kind}`) ||
    !Array.isArray(info.columns)
  ) {
    return undefined;
  }
  return {
    step: typeof info.step === "number" ? info.step : 0,
    count: info.count,
    kind: info.kind as KxdaInfo["kind"],
    columns: info.columns.map((column: any) => ({
      name: `${column?.name ?? ""}`,
      type: Number(column?.type),
      attribute: `${column?.attribute ?? ""}`,
      isKey: !!column?.isKey,
    })),
    total: info.total,
    cut: !!info.cut,
    runtime: typeof info.runtime === "number" ? info.runtime : undefined,
  };
}

export const KXDA_NOT_LOADED =
  "The Data Explorer needs the kxda q module, which isn't loaded on this process.";

// Whether a q error is from calling .kxda's function `fn` (open, page, ...)
// on a process whose .kxda isn't loaded, or lacks it. With no .kxda, q names
// the function in full ('.kxda.open); with a .kxda that lacks it, only by its
// own name ('open). Only the first line is read, as a stack trace can follow.
export function isKxdaNotLoaded(error: string, fn: string): boolean {
  const first = firstErrorLine(error);
  return first === `.kxda.${fn}` || first === fn;
}

// What a call into a missing .kxda, or one without the function, means. Most
// often .kxda has gone, as after a process restart, and running the query
// again loads it. `found` is the .kxda the loader has just found, when it
// was there all along: then it is a different one, which only a reload fixes.
export function explainKxdaNotLoaded(
  error: string,
  fn: string,
  found?: KxdaLoaded,
): string {
  const first = firstErrorLine(error);
  if (found?.how === "stale") {
    return `The kxda module on this process is an older copy than this extension ships, without .kxda.${fn}, which this needs. Restart the q process, or choose Reload kxda in the notice, to load the new one. Either way, every cached Data Explorer result on the process is dropped.${qErrorLine(first)}`;
  }
  if (found?.how === "found") {
    return `The .kxda on this process (version ${found.version}) isn't the one this extension ships: it has no .kxda.${fn}. Restart the q process to load the extension's version, or reload it without a restart with .kxda:.Q.m.reuse\`kxda where this q has .Q.m.reuse. Either way, every cached Data Explorer result on the process is dropped.${qErrorLine(first)}`;
  }
  return `${KXDA_NOT_LOADED} Run the query again to load it.${qErrorLine(first)}`;
}
