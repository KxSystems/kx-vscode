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

// How .kxda came to be loaded: already there, a copy installed on the module
// search path, or the extension's copy written to the q process user's own
// folder: $HOME/.kx/vscode/<version>/mod, or %LOCALAPPDATA%\kx-vscode\<version>\mod
// on Windows. Never a shared temp folder, where another user could put their
// own code in its place.
export type KxdaHow = "found" | "installed" | "written";

export interface KxdaLoaded {
  how: KxdaHow;
  version: string;
}

// The files use looks for, in each .Q.m.SP folder
const MODULE_FILES = [
  "kxda.q",
  "kxda.k",
  "kxda.q_",
  "kxda.k_",
  "kxda/init.q",
  "kxda/init.k",
  "kxda/init.q_",
  "kxda/init.k_",
];

// Errors the loader signals start with this, so they can be told apart from
// whatever else q reports
export const KXDA_LOAD_ERROR = "kxda.load: ";

// [extension version; init.q's text; write] -> "<how> <version>", or with
// write false, "missing <path>" when kxda would have to be written to <path>
// first: nothing is written without leave. One line, as it is also sent as
// text through .vscode.runQQuery, whose evaluator splits code into lines.
export const KXDA_LOADER = [
  "{[ver;src;write]",
  "has:{$[99h=type v:@[value;`.kxda;()]; `version in key v; 0b]};",
  'if[has[]; :"found ",.kxda.version];',
  `sp:@[value;\`.Q.m.SP;{'"${KXDA_LOAD_ERROR}no module search path (.Q.m.SP): ",x}];`,
  `fs:(${MODULE_FILES.map((file) => `"${file}"`).join(";")});`,
  'found:any {[d;fs] any {not ()~key hsym `$x} each (d,"/"),/:fs}[;fs] each sp;',
  'how:"installed";',
  "if[not found;",
  ' w:.z.o like "w*"; v:$[w; `LOCALAPPDATA; `HOME]; h:getenv v;',
  ` if[0=count h; '"${KXDA_LOAD_ERROR}no private folder to write it to: ",string[v]," is not set"];`,
  ' h:ssr[h;"\\\\";"/"]; if["/"=last h; h:-1_h];',
  ' dir:h,$[w; "/kx-vscode/"; "/.kx/vscode/"],ver,"/mod";',
  ' if[not write; :"missing ",dir,"/kxda/init.q"];',
  ` .[{[d;s] (hsym \`$d,"/kxda/init.q") 0: {$[count[x] and ""~last x; -1_x; x]} "\\n" vs s}; (dir;src); {[d;e] '"${KXDA_LOAD_ERROR}could not write ",d,"/kxda/init.q: ",e}[dir]];`,
  " .Q.m.SP:distinct .Q.m.SP,enlist dir;",
  ' how:"written"];',
  `.kxda:@[use; \`kxda; {'"${KXDA_LOAD_ERROR}use\`kxda failed: ",x}];`,
  `if[not has[]; '"${KXDA_LOAD_ERROR}the kxda module loaded, but has no version"];`,
  'how," ",.kxda.version}',
].join(" ");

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
  version: string,
  source: string,
  write: boolean,
): string {
  return `${KXDA_LOADER}[${qString(version)};${qString(source)};${write ? "1b" : "0b"}]`;
}

// The path the loader would write kxda to, from its "missing <path>" reply;
// undefined for any other reply
export function parseKxdaMissing(reply: unknown): string | undefined {
  if (typeof reply !== "string") return undefined;
  const text = reply.trim().replace(/^"(.*)"$/, "$1");
  const match = /^missing (.+)$/.exec(text);
  return match?.[1];
}

// Why kxda isn't loaded when writing it to `path` wasn't allowed
export function explainKxdaNotAllowed(label: string, path: string): string {
  return `The Data Explorer's backend (kxda) isn't loaded on ${label}: loading it means writing it to ${path} on that q process's host, which wasn't allowed. Choose Load when asked, or set kdb.dataExplorer.loadBackend, or have the process's owner install kxda in $QHOME/mod or on QPATH.`;
}

// The loader's "<how> <version>", or undefined for any other reply
export function parseKxdaLoaded(reply: unknown): KxdaLoaded | undefined {
  if (typeof reply !== "string") {
    return undefined;
  }
  // .vscode.runQQuery's text format shows a string quoted
  const text = reply.trim().replace(/^"(.*)"$/, "$1");
  const match = /^(found|installed|written) (\S+)$/.exec(text);
  return match ? { how: match[1] as KxdaHow, version: match[2] } : undefined;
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
  const what = "The Data Explorer's cache (kxda) could not be loaded";
  if (message.startsWith(KXDA_LOAD_ERROR + "no module search path")) {
    return `${what}: this q process has no module search path, so it has no use and isn't KDB-X. Its owner can load kxda into .kxda as a script instead.${qErrorLine(message)}`;
  }
  if (message.startsWith(KXDA_LOAD_ERROR + "no private folder")) {
    return `${what}: the q process has no folder of its own to write it to, and the extension won't use a shared temp folder, where another user could replace it. Its owner can install kxda in $QHOME/mod or on QPATH instead.${qErrorLine(message)}`;
  }
  if (message.startsWith(KXDA_LOAD_ERROR + "could not write")) {
    return `${what}: the q process couldn't write it to its user's folder. Its owner can install kxda in $QHOME/mod or on QPATH instead.${qErrorLine(message)}`;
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
// step before it, or a drill into one of its cells. A drill's row is its
// position in the step's object, as .kxda.rowIds gives it.
export type KxdaCrumb =
  | { sort: { column: string; direction: "ascending" | "descending" } }
  | { drill: { row: number; column: string } };

// A name as a q symbol, whatever characters it has
function qSymbol(name: string) {
  return `\`$${qString(name)}`;
}

function qCrumb(crumb: KxdaCrumb) {
  if ("sort" in crumb) {
    const direction = crumb.sort.direction === "descending" ? "desc" : "asc";
    return `(enlist\`sort)!enlist \`column\`direction!(${qSymbol(crumb.sort.column)};\`${direction})`;
  }
  return `(enlist\`drill)!enlist \`row\`column!(${Math.trunc(crumb.drill.row)};${qSymbol(crumb.drill.column)})`;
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
  "The Data Explorer's backend isn't loaded on this process.";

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
  if (found?.how === "found") {
    return `The .kxda on this process (version ${found.version}) isn't the one this extension ships: it has no .kxda.${fn}. Restart the q process to load the extension's version. If this q has .Q.m.reuse, which KDB-X doesn't document, .kxda:.Q.m.reuse\`kxda reloads it without a restart. Either way, every cached Data Explorer result on the process is dropped.${qErrorLine(first)}`;
  }
  return `${KXDA_NOT_LOADED} Run the query again to load it.${qErrorLine(first)}`;
}
