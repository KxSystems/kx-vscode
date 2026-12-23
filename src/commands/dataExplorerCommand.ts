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

import { randomUUID } from "crypto";
import { Position, Range, TextEditor, Uri, window } from "vscode";

import { contextAbove } from "./serverCommand";
import { getServerForUri, resolveRunTarget } from "./workspaceCommand";
import {
  InsightsConnection,
  SCRATCHPAD_SAMPLE_SIZE,
} from "../classes/insightsConnection";
import { LocalConnection } from "../classes/localConnection";
import { ext } from "../extensionVariables";
import {
  ColumnAttribute,
  DrillStep,
  EXPLORER_PAGE_SIZE as PAGE_SIZE,
  isDrillPath,
  isDrillStep,
  ExplorerColumn,
  ExplorerColumnContext,
  ExplorerLanguage,
  ExplorerResult,
  ExplorerRun,
  ExplorerState,
  ExplorerTable,
  SortDirection,
} from "../models/dataExplorer";
import { isErrorResult, queryConstants } from "../models/queryResult";
import { DataExplorerPanel, ExplorerHandlers } from "../panels/dataExplorer";
import { ConnectionManagementService } from "../services/connectionManagerService";
import {
  loadBackendSetting,
  mayWriteBackend,
  removeAllBackendAccess,
} from "../services/kxdaAccess";
import { isTextResult } from "../services/notebookController";
import { splitColumnHeader } from "../utils/columnHeader";
import {
  explainKxdaNotLoaded,
  explainKxdaStale,
  isKxdaNotLoaded,
  KxdaCrumb,
  KxdaInfo,
  KxdaLoaded,
  isKxdaMiss,
} from "../utils/kxda";
import { MessageKind, notify } from "../utils/notifications";
import {
  formatScratchpadError,
  needsScratchpad,
  normalizeQuery,
  resultToBase64,
  sanitizeQuery,
} from "../utils/queryUtils";
import { convertToGrid } from "../utils/resultsRenderer";
import { errorMessage } from "../utils/shared";

const logger = "dataExplorerCommand";

/**
 * Shows the active q editor's selection, or the line the cursor is on when
 * nothing is selected, in the Data Explorer: put in its query bar and run on
 * the editor's connection, with the result in the table. A blank line shows
 * the empty table. Python is for a later phase: its key and palette entry are
 * q only, and a Python editor is turned away here too.
 */
export async function openDataExplorer(editor = window.activeTextEditor) {
  if (!editor) {
    return;
  }

  const language = languageOf(editor);
  if (language !== "q") {
    notify("The Data Explorer supports q files for now.", MessageKind.INFO, {
      logger,
    });
    return;
  }

  const selection = editor.selection;
  const query = selection.isEmpty
    ? editor.document.lineAt(selection.active.line).text
    : editor.document.getText(selection);
  const origin: ExplorerOrigin = {
    uri: editor.document.uri,
    language,
    context: contextAbove(
      editor.document.getText(
        new Range(new Position(0, 0), new Position(selection.start.line, 0)),
      ),
    ),
  };
  await runFromOrigin(origin, query);
}

/**
 * The editor a tab was opened from, for a tab with no connection (opened from
 * a blank line, or on a file with no kdb connection): its query bar's q runs
 * on this editor's connection, the one Ctrl+Alt+D uses.
 */
interface ExplorerOrigin {
  uri: Uri;
  language: ExplorerLanguage;
  /** The namespace (`\d`) at the line the tab was opened from */
  context: string;
}

// Runs `query` on the origin editor's connection; a blank query shows the
// empty table, and an editor with no kdb connection says so.
async function runFromOrigin(origin: ExplorerOrigin, query: string) {
  const showHere = (result: ExplorerResult) => {
    // Nothing of the tab's is kept on q any more, and no agent's id names it
    release();
    shownTab = undefined;
    DataExplorerPanel.show(
      ext.context.extensionUri,
      { query, language: origin.language, path: [], result },
      { run: (next) => void runFromOrigin(origin, next) },
    );
  };

  if (!query.trim()) {
    showHere({ kind: "empty" });
    return;
  }

  const target = await resolveRunTarget(origin.uri);
  if (!target) {
    // The file's connection is not connected, or no longer exists
    const server = getServerForUri(origin.uri);
    showHere({
      kind: "error",
      message: `${server ? `Connection ${server}` : "This file's connection"} is not connected. Connect to it, or choose another for this file with KX: Choose Connection.`,
    });
    return;
  }
  if (target.kind === "repl") {
    showHere({
      kind: "error",
      message:
        "The Data Explorer cannot run queries on the REPL. Select a kdb connection for this file with KX: Choose Connection, then run the query again.",
    });
    return;
  }

  await showInExplorer(
    {
      query,
      language: origin.language,
      connLabel: target.conn.connLabel,
      context: origin.context,
    },
    [],
  );
}

/** A query the Data Explorer shows, and where it runs */
interface ExplorerSource {
  query: string;
  language: ExplorerLanguage;
  connLabel: string;
  /** The namespace (`\d`) the query runs in */
  context: string;
  /**
   * Set for a query an agent opened: its connection is checked again through
   * the MCP server each time it runs, and its run bounded by MCP's timeout.
   * Otherwise the query runs on the editor's connection.
   */
  agent?: AgentRun;
}

/** How an agent's query reaches its connection, for the Data Explorer */
export interface AgentRun {
  /** The connection, checked again through MCP: throws when refused */
  connection(): LocalConnection;
  /** Bounds a run of the agent's query by MCP's timeout */
  bound<T>(run: Promise<T>): Promise<T>;
}

/** What an agent's query showed, for its reply */
export interface AgentShown {
  result: ExplorerResult;
  ran?: ExplorerRun;
  /** The agent's id for the query the tab shows, when it is kept on q */
  id?: string;
}

/**
 * Shows an agent's q in the Data Explorer, as Ctrl+Alt+D shows an editor's,
 * keeping its result on q. Resolves with what the tab then shows, or
 * undefined when another query replaced it in the tab before it finished.
 */
export async function showAgentQuery(
  connLabel: string,
  query: string,
  agent: AgentRun,
): Promise<AgentShown | undefined> {
  const source: ExplorerSource = {
    query,
    language: "q",
    connLabel,
    context: ".",
    agent,
  };
  if (!query.trim()) {
    const result = await showInExplorer(source, []);
    return result && { result };
  }
  const kept: Kept = { trail: [] };
  const setResult = openTab(source, [], kept);
  const shown = await runInto(kept, source, []);
  if (!settle(shown, setResult)) return undefined;
  return {
    result: shown.result,
    ran: shown.ran,
    id: shown.cached && queryIdOf(source),
  };
}

// Runs the source's query, drilled down `path`, and shows the result, which
// it resolves with; undefined when a newer query took the tab before the
// result came. A blank query shows the empty table. The tab drills further, or back up, by calling
// this again with a new path, and runs its query bar's q with runFromBar.
async function showInExplorer(
  source: ExplorerSource,
  path: DrillStep[],
): Promise<ExplorerResult | undefined> {
  const kept: Kept = { trail: [] };
  if (!source.query.trim()) {
    const empty: ExplorerResult = { kind: "empty" };
    openTab(source, path, kept, empty);
    release();
    return empty;
  }
  const setResult = openTab(source, path, kept);
  const shown = await runInto(kept, source, path);
  return settle(shown, setResult) ? shown.result : undefined;
}

// Shows the source's query, drilled down `path`, in the tab, with `result`
// until the tab is given another: the setter for it. `kept` is what the tab
// knows of its result kept on q, and a run it has already.
function openTab(
  source: ExplorerSource,
  path: DrillStep[],
  kept: Kept,
  result: ExplorerResult = { kind: "running" },
): ResultSetter {
  const show: ResultSetter = DataExplorerPanel.show(
    ext.context.extensionUri,
    {
      query: source.query,
      language: source.language,
      connLabel: source.connLabel,
      path,
      result,
      ...(kept.ran && { ran: kept.ran }),
    },
    tabHandlers(source, kept, () => setResult),
  );
  const tab: ShownTab = { source, kept, setter: () => setResult, result };
  shownTab = tab;
  // Keeps what the tab shows, for an agent's update that changes nothing
  const setResult: ResultSetter = (shown, ran) => {
    const set = show(shown, ran);
    if (set) tab.result = shown;
    return set;
  };
  return setResult;
}

// What the tab shows now, for an agent's update and get info
let shownTab: ShownTab | undefined;

// The id an agent knows a tab by: one per query shown, so an id stops
// working once the tab shows another query, while drilling, sorting and
// paging the same query keep it. q keys the kept result by the panel's id.
const queryIds = new WeakMap<ExplorerSource, string>();

function queryIdOf(source: ExplorerSource): string {
  let id = queryIds.get(source);
  if (!id) {
    id = randomUUID();
    queryIds.set(source, id);
  }
  return id;
}

/** The agent's id for the query the open tab shows; undefined with no tab */
export function shownTabId(): string | undefined {
  return shownTab && DataExplorerPanel.tabId()
    ? queryIdOf(shownTab.source)
    : undefined;
}

interface ShownTab {
  source: ExplorerSource;
  kept: Kept;
  setter: () => ResultSetter;
  /** What it shows */
  result: ExplorerResult;
}

/** What an agent may change in the tab: anything left out stays as it is */
export interface AgentUpdate {
  /** New q to run in the tab, which starts again from its result */
  query?: string;
  /** Levels to go back up the drill path */
  back?: number;
  /** A cell to drill into: its row's position in the object shown */
  drill?: DrillStep;
  /** Sorts the value shown by a column (its field), or takes the sort off */
  sort?: { field: string; direction?: SortDirection };
  /** The page to show, from 0 */
  page?: number;
}

/** What the tab keeps on q, for an agent's get info */
export interface AgentTab {
  /** The agent's id for the query shown */
  id: string;
  /** What keys the result on q, for .kxda calls */
  key: string;
  query: string;
  connLabel: string;
  path: DrillStep[];
  /** The step of the trail the tab shows, and what q said of it */
  step: number;
  info: KxdaInfo;
  sort?: { field: string; direction: SortDirection };
  ran?: ExplorerRun;
}

/** The tab, if its result is kept on q */
export function agentTab(): AgentTab | undefined {
  const tab = shownTab;
  const cached = tab?.kept.cached;
  if (!tab || !cached || cached.tabId !== DataExplorerPanel.tabId()) {
    return undefined;
  }
  return {
    id: queryIdOf(tab.source),
    key: cached.tabId,
    query: tab.source.query,
    connLabel: tab.source.connLabel,
    path: pathOf(tab.kept.trail),
    step: cached.info.step,
    info: cached.info,
    sort: cached.sort,
    ran: tab.kept.ran,
  };
}

// The drills of a trail, as the tab's path shows them
function pathOf(trail: KxdaCrumb[]): DrillStep[] {
  return trail.flatMap((crumb) =>
    "drill" in crumb
      ? [{ row: crumb.drill.row, field: crumb.drill.column }]
      : [],
  );
}

/**
 * Changes what the tab shows for an agent, as the user's clicks would: a new
 * query first, run with the agent's checks, then going back up, drilling,
 * sorting and paging the kept result, none of which runs the query again.
 * Resolves with what the tab then shows; undefined when the tab doesn't keep
 * its result on q, or something else took the tab first.
 */
export async function updateAgentTab(
  update: AgentUpdate,
  agent: AgentRun,
): Promise<AgentShown | undefined> {
  let ran: AgentShown | undefined;
  if (update.query !== undefined) {
    const label = shownTab?.source.connLabel;
    if (!label) return undefined;
    ran = await showAgentQuery(label, update.query, agent);
    if (!ran || ran.result.kind !== "table") return ran;
  }
  const tab = shownTab;
  const cached = tab?.kept.cached;
  if (!tab || !cached || cached.tabId !== DataExplorerPanel.tabId()) {
    return undefined;
  }
  const { source, kept } = tab;
  let path = pathOf(kept.trail);
  if (update.back) path = path.slice(0, Math.max(0, path.length - update.back));
  if (update.drill) {
    if (!isDrillPath([update.drill])) {
      return {
        result: { kind: "error", message: "Not a cell to drill into." },
      };
    }
    path = [...path, update.drill];
  }
  let trail = trailTo(kept.trail, path);
  if (update.sort) {
    trail = withSort(trail, update.sort.field, update.sort.direction);
  }
  const moved = JSON.stringify(trail) !== JSON.stringify(kept.trail);
  const page = update.page ?? 0;
  if (!moved && update.page === undefined) {
    // Nothing more to change: what the tab shows already
    return ran ?? { result: tab.result, ran: kept.ran, id: queryIdOf(source) };
  }
  const pathMoved = JSON.stringify(path) !== JSON.stringify(pathOf(kept.trail));
  const next: Kept = pathMoved ? { ...kept } : kept;
  let result = moved ? await applyTrail(next, trail) : undefined;
  // q signals a step it can't take, such as a drill into a row or column the
  // value hasn't, and keeps the trail it had: the tab is left as it was
  if (result?.kind === "error") {
    const message = ran
      ? `${result.message}\nThe query ran, and the tab shows its result.`
      : `${result.message}\nThe tab is unchanged.`;
    return { result: { kind: "error", message } };
  }
  // Something else took the tab while q ran the steps
  if (shownTab !== tab) return undefined;
  const setResult = pathMoved ? openTab(source, path, next) : tab.setter();
  if (!result || (page > 0 && result.kind === "table")) {
    const at = next.cached!;
    const pages = Math.max(1, Math.ceil(at.info.count / PAGE_SIZE));
    if (page >= pages) {
      // The tab keeps the rest of the change, on its first page, and the
      // agent is told so, as it is told of a new query run first
      if (result) setResult(result, next.ran);
      const applied = result || ran;
      const message = `There is no page ${page}: the table has ${pages} page${pages === 1 ? "" : "s"}, numbered from 0. ${applied ? "The rest of the update was applied, and the tab shows page 0." : "The tab is unchanged."}`;
      return { result: { kind: "error", message } };
    }
    result = await readPage(at, page * PAGE_SIZE);
  }
  if (!setResult(result, next.ran)) return undefined;
  return { result, ran: next.ran, id: queryIdOf(source) };
}

// Runs the source's query, drilled down `path`, for the tab: `kept` takes
// where its result is kept on q and when it ran. `asUser` runs it as the
// user's, without the agent's checks and timeout, when the user's click
// starts it on a tab an agent opened.
async function runInto(
  kept: Kept,
  source: ExplorerSource,
  path: DrillStep[],
  asUser = false,
) {
  const shown = await runInExplorer(source, path, asUser);
  kept.cached = shown.cached;
  kept.ran = shown.ran;
  return shown;
}

// Shows what a run gave, if its tab still shows its query, and keeps track
// of the result it left on q: held while the tab shows it, dropped at once
// when the tab closed meanwhile. Whether it was shown.
function settle(shown: ExplorerShown, setResult: ResultSetter) {
  const cached = shown.cached;
  if (setResult(shown.result, shown.ran)) {
    if (cached) hold(cached);
    else release();
    return true;
  }
  // The entry this run left on q is no one's, unless a newer .kxda.open on
  // the same process and tab, sent after this run's, replaces it there
  const newer = lastOpen !== shown.opened && lastOpen;
  if (
    cached &&
    !(newer && newer.conn === cached.conn && newer.tabId === cached.tabId)
  ) {
    dropEntry(cached.conn, cached.tabId);
  }
  return false;
}

// The last .kxda.open sent, which replaces the entry its tab had on q
let lastOpen: OpenSent | undefined;

interface OpenSent {
  conn: LocalConnection;
  tabId: string;
}

// The result kept on q for the Data Explorer tab, there being one tab: it is
// dropped when the tab closes or keeps another, and touched while it stays,
// so it doesn't expire while VS Code shows it
let held: Held | undefined;

interface Held {
  conn: LocalConnection;
  tabId: string;
  /** Touches it, once q has said how often */
  timer?: NodeJS.Timeout;
}

// How often a held result is touched when q can't say its time to live, and
// at least: a third of the time to live, so one missed touch is survived
const TOUCH_MS = 10 * 60 * 1000;
const MIN_TOUCH_MS = 60 * 1000;

function hold(cached: CachedResult) {
  if (held?.conn === cached.conn && held.tabId === cached.tabId) return;
  release();
  const mine: Held = { conn: cached.conn, tabId: cached.tabId };
  held = mine;
  void touchOn(mine);
}

// Stops touching the held result, if any, and drops it on q unless told not
// to
function release(dropOnQ = true) {
  const was = held;
  held = undefined;
  if (was?.timer) clearInterval(was.timer);
  if (was && dropOnQ) dropEntry(was.conn, was.tabId);
}

function dropEntry(conn: LocalConnection, tabId: string) {
  conn
    .kxdaDrop(tabId)
    .catch((error: unknown) =>
      notify(
        `Could not drop the Data Explorer's cached result on ${conn.connLabel}; it expires unused.`,
        MessageKind.DEBUG,
        { logger, params: error },
      ),
    );
}

// Touches the held result every third of its time to live, as q reports it
async function touchOn(mine: Held) {
  const { conn, tabId } = mine;
  const ttl = await conn.kxdaTtlMs();
  const every = ttl ? Math.max(MIN_TOUCH_MS, Math.floor(ttl / 3)) : TOUCH_MS;
  // Released, or replaced, while q answered
  if (held !== mine) return;
  mine.timer = setInterval(() => {
    conn
      .kxdaTouch(tabId)
      .catch((error: unknown) =>
        notify(
          `Could not renew the Data Explorer's cached result on ${conn.connLabel}.`,
          MessageKind.DEBUG,
          { logger, params: error },
        ),
      );
  }, every);
}

/**
 * Stops touching and forgets the held result, and the last open sent,
 * without telling q: for tests
 */
export function forgetHeldResult() {
  release(false);
  lastOpen = undefined;
  shownTab = undefined;
}

/** What a tab knows of its result kept on q, once it is */
interface Kept {
  cached?: CachedResult;
  ran?: ExplorerRun;
  /** The breadcrumbs from the result to what the tab shows */
  trail: KxdaCrumb[];
}

type ResultSetter = ReturnType<typeof DataExplorerPanel.show>;

// How a tab acts on what it shows: with its result kept on q, by reading it;
// without, by running the query again
function tabHandlers(
  source: ExplorerSource,
  kept: Kept,
  setter: () => ResultSetter,
): ExplorerHandlers {
  return {
    drill: (path) =>
      void (kept.cached
        ? drillKept(source, kept, path)
        : showInExplorer(source, path)),
    run: (query) => void runFromBar(source, query, kept, setter),
    page: (page) => {
      const { cached, ran } = kept;
      if (!cached) return;
      void readPage(cached, page * PAGE_SIZE).then((result) =>
        setter()(result, ran),
      );
    },
    sort: (field, direction) => {
      if (kept.cached) void sortKept(kept, field, direction, setter());
    },
    rerun: () => void rerunKept(source, kept),
    closed: () => release(),
  };
}

// Runs the query again when its kept result has gone, then takes the tab
// back down its trail: the same sorts and drills, on the new result. The
// user clicks Run again, so it runs as theirs, even on a tab an agent opened.
async function rerunKept(source: ExplorerSource, kept: Kept) {
  const trail = kept.trail;
  const path = trail.flatMap((crumb) =>
    "drill" in crumb
      ? [{ row: crumb.drill.row, field: crumb.drill.column }]
      : [],
  );
  const next: Kept = { trail: [] };
  const setResult = openTab(source, path, next);
  const shown = await runInto(next, source, [], true);
  if (shown.cached && trail.length) {
    shown.result = await applyTrail(next, trail);
    shown.cached = next.cached;
  }
  settle(shown, setResult);
}

// Sorts what the tab shows of its kept result, or takes the sort off, and
// shows its first page
async function sortKept(
  kept: Kept,
  field: string,
  direction: SortDirection | undefined,
  setResult: ResultSetter,
) {
  const trail = withSort(kept.trail, field, direction);
  const result = await applyTrail(kept, trail);
  // q refused the sort and kept the trail it had: the tab keeps its table,
  // sent again so the view stops waiting, and the error is shown beside it
  const shown = DataExplorerPanel.snapshot()?.state.result;
  if (result.kind === "error" && kept.trail !== trail && shown) {
    setResult(shown, kept.ran);
    notify(`Could not sort: ${result.message}`, MessageKind.ERROR, { logger });
    return;
  }
  setResult(result, kept.ran);
}

// Shows the value at the end of `path` into the tab's kept result, a step
// down or back up, without running the query again
async function drillKept(
  source: ExplorerSource,
  kept: Kept,
  path: DrillStep[],
) {
  if (!isDrillPath(path)) return;
  const next: Kept = { ...kept };
  const setResult = openTab(source, path, next);
  setResult(await applyTrail(next, trailTo(kept.trail, path)), next.ran);
}

/**
 * Sets the tab's trail on q to `trail` and reads the first page of its last
 * step. `kept` takes the trail once q has it; a failed step leaves it, and
 * q's entry, as they were, except that a result gone from q takes it, for
 * Run again.
 */
async function applyTrail(
  kept: Kept,
  trail: KxdaCrumb[],
): Promise<ExplorerResult> {
  const cached = kept.cached;
  if (!cached) return { kind: "empty" };
  let info: KxdaInfo | undefined;
  try {
    info = await cached.conn.kxdaSteps(cached.tabId, trail);
  } catch (error) {
    const result = cacheError(cached.conn, errorMessage(error), "steps");
    // Gone from q: Run again takes the tab down the trail asked for
    if (result.kind === "expired") kept.trail = trail;
    return result;
  }
  if (!info) {
    return {
      kind: "error",
      message: "The kxda module gave a reply the Data Explorer could not read.",
    };
  }
  kept.trail = trail;
  kept.cached = { ...cached, info, sort: sortOf(trail) };
  return readPage(kept.cached, 0);
}

// The trail with its last step's sort replaced: a sort applies to the value
// shown, after the last drill
function withSort(
  trail: KxdaCrumb[],
  field: string,
  direction: SortDirection | undefined,
): KxdaCrumb[] {
  const last = trail[trail.length - 1];
  const kept = last && "sort" in last ? trail.slice(0, -1) : trail;
  return direction ? [...kept, { sort: { column: field, direction } }] : kept;
}

// The sort of the value the trail ends at, if any
function sortOf(trail: KxdaCrumb[]) {
  const last = trail[trail.length - 1];
  return last && "sort" in last
    ? { field: last.sort.column, direction: last.sort.direction }
    : undefined;
}

// The trail to the value at the end of `path`: the crumbs the trail shares
// with it, each level keeping the sort it had, then the drills it doesn't
// have yet. Going back up keeps the sort of the level gone back to.
function trailTo(trail: KxdaCrumb[], path: DrillStep[]): KxdaCrumb[] {
  const next: KxdaCrumb[] = [];
  let depth = 0;
  for (const crumb of trail) {
    if ("drill" in crumb) {
      const step = path[depth];
      if (
        !step ||
        step.row !== crumb.drill.row ||
        step.field !== crumb.drill.column
      ) {
        break;
      }
      depth++;
    }
    next.push(crumb);
  }
  // A drill's row is a position in its level's object, which a sort of that
  // level doesn't move, so every level's sort can stay
  for (const step of path.slice(depth)) {
    next.push({ drill: { row: step.row, column: step.field } });
  }
  return next;
}

/**
 * Runs the query bar's q in place of `source`'s: on the tab's connection, as
 * the user, through the normal connection lookup, even in a tab an agent
 * opened. A sort of the shown table by one of its columns sorts it where it
 * is, without running anything.
 */
async function runFromBar(
  source: ExplorerSource,
  query: string,
  kept?: Kept,
  setter?: () => ResultSetter,
) {
  // The tab as it is now, its result in: the bar runs only on the tab it is in
  const shown = DataExplorerPanel.snapshot()?.state;
  const sort = shown && sortOfShown(shown, query);
  if (shown && sort) {
    if (kept?.cached && setter) {
      // Kept on q: q sorts every row it holds
      await sortKept(kept, sort.field, sort.direction, setter());
    } else {
      await DataExplorerPanel.sort(sort.field, sort.direction, shown);
    }
    return;
  }
  await showInExplorer(
    {
      query,
      language: source.language,
      connLabel: source.connLabel,
      context: source.context,
    },
    [],
  );
}

// `col xasc <q>` or `col xdesc <q>`, with the column a q name
const SORT_SHORTCUT = /^\s*`([A-Za-z][\w]*)\s+(xasc|xdesc)\s+([\s\S]*)$/;

/**
 * The sort `query` asks for when it is `` `col xasc <shown query> `` or
 * `` `col xdesc <shown query> `` and the explorer can show that itself: the
 * shown query's own table (not a drill into it), with every row held, and
 * `col` one of its columns that q gave a sort order for. Undefined for
 * anything else, which runs in q.
 * The bar keeps the q as typed, which run in full would show the same.
 *
 * TODO(caching): with the result cache, results cut at TABULAR_LIMIT and
 * sorts on several columns could be sorted in q from the cached result.
 */
export function sortOfShown(
  shown: ExplorerState,
  query: string,
): { field: string; direction: SortDirection } | undefined {
  if (shown.language !== "q" || shown.path.length) return undefined;
  if (shown.result.kind !== "table") return undefined;
  const table = shown.result.table;
  if (table.truncated) return undefined;
  if (!isQTable(table)) return undefined;

  const match = SORT_SHORTCUT.exec(query);
  if (!match) return undefined;
  const [, name, verb, rest] = match;
  const sorted = statementOf(rest);
  // A query of several statements would be sorted only in its first, so it
  // runs in q; so does anything with a `;` the comparison cannot see past.
  if (!sorted || sorted !== statementOf(shown.query) || sorted.includes(";")) {
    return undefined;
  }
  const column = table.columns.find(
    (c) => c.field === name && !isRowNumberColumn(c),
  );
  // Only in the order q sorted it in: a column q could not sort runs in q,
  // which shows its error. A table kept on q is sorted there.
  if (!column || (!column.order && !table.page)) return undefined;
  return {
    field: column.field,
    direction: verb === "xasc" ? "ascending" : "descending",
  };
}

// A query as q is sent it, for comparing two: comments stripped, on one
// line, without a trailing `;`. Undefined for a query of several lines, or
// one too long to send.
function statementOf(query: string) {
  try {
    const line = sanitizeQuery(normalizeQuery(query).trim()).trim();
    return /[\r\n]/.test(line) ? undefined : line;
  } catch {
    return undefined;
  }
}

// q holds a dictionary or a list in `key` and `values` columns, which xasc
// and xdesc do not sort; any other result shown as a table is a q table.
function isQTable(table: ExplorerTable) {
  const fields = table.columns
    .filter((column) => !isRowNumberColumn(column))
    .map((column) => column.field)
    .join(" ");
  return fields !== "values" && fields !== "key values";
}

// The explorer's `#` column, the row numbers the Results view heads `Index`
function isRowNumberColumn(column: ExplorerColumn) {
  return column.name === "#";
}

/** What a tab shows of a query, when the query ran, and where it is kept */
interface ExplorerShown {
  result: ExplorerResult;
  ran?: ExplorerRun;
  cached?: CachedResult;
  /** The .kxda.open that kept it */
  opened?: OpenSent;
}

/** A tab's result kept on q by kxda, and what q said of it */
interface CachedResult {
  conn: LocalConnection;
  tabId: string;
  /** What q said of the step the tab shows */
  info: KxdaInfo;
  /** The sort of that step, if any */
  sort?: { field: string; direction: SortDirection };
}

async function runInExplorer(
  source: ExplorerSource,
  path: DrillStep[],
  asUser = false,
): Promise<ExplorerShown> {
  const connMngService = new ConnectionManagementService();
  const agent = asUser ? undefined : source.agent;
  let conn;
  try {
    conn = agent
      ? agent.connection()
      : connMngService.retrieveConnectedConnection(source.connLabel);
  } catch (error) {
    // Refused through MCP
    return { result: { kind: "error", message: errorMessage(error) } };
  }
  if (!conn) {
    return {
      result: {
        kind: "error",
        message: `Connection ${source.connLabel} is not connected.`,
      },
    };
  }
  // A KDB-X tab's query runs once, through the cache, and its drills read
  // the cached result, an agent's as the user's
  const tabId = DataExplorerPanel.tabId();
  if (
    conn instanceof LocalConnection &&
    tabId &&
    !path.length &&
    source.language === "q"
  ) {
    return runOnCache(conn, source, tabId, agent);
  }
  const started = Date.now();
  const result = await runAgain(source, path, conn, connMngService);
  // Timed here, since Insights doesn't say how long a query took
  if (conn instanceof InsightsConnection && result.kind !== "error") {
    const at = Date.now();
    return {
      result,
      ran: { ms: at - started, at, cached: false, note: INSIGHTS_NOTE },
    };
  }
  return { result };
}

// The status line of an Insights tab, whose result isn't kept: its rows are
// all in the tab, so sorting and paging don't run the query, but drilling does
const INSIGHTS_NOTE = "not cached on Insights: each drill runs the query again";

// Runs the source's query, drilled down `path`, as an ordinary query: an
// agent's tab, Insights, and drills
async function runAgain(
  source: ExplorerSource,
  path: DrillStep[],
  conn: ReturnType<ConnectionManagementService["retrieveConnectedConnection"]>,
  connMngService: ConnectionManagementService,
): Promise<ExplorerResult> {
  try {
    const code = path.length ? drillCode(source.query, path) : source.query;
    if (code === undefined) {
      return {
        kind: "error",
        message:
          "Drilling into a query of more than one line is not supported yet: select a single-line expression.",
      };
    }
    const isInsights = conn instanceof InsightsConnection;
    const isPython = source.language === "python";
    const run = connMngService.executeQuery(
      code,
      source.connLabel,
      source.context,
      false,
      isPython,
    );
    const results = isInsights
      ? await needsScratchpad(source.connLabel, run)
      : await run;
    return toExplorerResult(
      results,
      isInsights,
      conn instanceof InsightsConnection ? (conn.insightsVersion ?? "0") : "0",
      isPython,
    );
  } catch (error) {
    notify(
      `Running the Data Explorer query on ${source.connLabel} failed.`,
      MessageKind.DEBUG,
      { logger, params: error },
    );
    return {
      kind: "error",
      message: errorMessage(error),
    };
  }
}

/**
 * Runs the source's query once with .kxda.open, keeping its result on q for
 * tab `tabId`, and shows its first page. Loads kxda first if this connection
 * hasn't yet; a failure to load it is what the tab shows. With `agent`, the open
 * is bounded by its timeout.
 */
async function runOnCache(
  conn: LocalConnection,
  source: ExplorerSource,
  tabId: string,
  agent?: AgentRun,
): Promise<ExplorerShown> {
  try {
    // Set when this run loads kxda: a .kxda it finds, and that then fails a
    // call, is a different one from this extension's
    const loading = !conn.hasKxda();
    // Writing kxda to the process's host needs leave: the setting, or the
    // user's answer for this connection
    const loaded = await conn.ensureKxda((path, update) =>
      mayWriteBackend(conn.connLabel, path, update),
    );
    if (loaded.how === "stale") void offerKxdaReload(conn);
    const found = loading ? loaded : undefined;
    // Set as it is sent: q runs a process's calls in the order they come
    const sent: OpenSent = { conn, tabId };
    lastOpen = sent;
    const open = conn.kxdaOpen(
      tabId,
      sanitizeQuery(source.query),
      source.context,
    );
    // An agent's run gives up at MCP's timeout; q still finishes it, and
    // the entry it leaves expires unused
    const opened = await (agent ? agent.bound(open) : open);
    if (typeof opened === "string") {
      return { result: cacheError(conn, opened, "open", found) };
    }
    const at = Date.now();
    const cached = { conn, tabId, info: opened };
    return {
      result: await readPage(cached, 0, found),
      ran: { ms: opened.runtime ?? 0, at, cached: true },
      cached,
      opened: sent,
    };
  } catch (error) {
    notify(
      `Running the Data Explorer query on ${source.connLabel} failed.`,
      MessageKind.DEBUG,
      { logger, params: error },
    );
    return {
      result: {
        kind: "error",
        message: errorMessage(error),
      },
    };
  }
}

const RELOAD_KXDA = "Reload kxda";
const KEEP_KXDA = "Keep Using It";

// The connections told this session that they run an older kxda, so the
// notice isn't shown again on every query
const staleNoticed = new Set<string>();

/**
 * Tells the user that the process runs an older copy of the extension's kxda,
 * once per connection a session, and offers to reload it, which drops every
 * result kept there. Never reloads by itself: other windows and agents may be
 * using the same process. With kdb.dataExplorer.loadBackend never, a reload,
 * which may write the new copy, isn't offered.
 */
async function offerKxdaReload(conn: LocalConnection) {
  const label = conn.connLabel;
  if (staleNoticed.has(label)) return;
  staleNoticed.add(label);
  const items = loadBackendSetting() === "never" ? [] : [RELOAD_KXDA];
  const answer = await window.showWarningMessage(
    explainKxdaStale(label),
    ...items,
    KEEP_KXDA,
  );
  if (answer !== RELOAD_KXDA) return;
  try {
    const reloaded = await conn.reloadKxda((path, update) =>
      mayWriteBackend(label, path, update),
    );
    if (reloaded.how === "stale") {
      window.showWarningMessage(
        `The kxda module on ${label} was reloaded, but q loaded an older copy than this extension ships. Restart the q process to load the new one.`,
      );
      return;
    }
    window.showInformationMessage(
      `kxda ${reloaded.version} is now loaded on ${label}. The results the Data Explorer kept there were cleared: run the Data Explorer's queries on ${label} again to see them.`,
    );
  } catch (error) {
    notify(errorMessage(error), MessageKind.ERROR, {
      logger,
      params: error,
    });
  }
}

/**
 * The page of a cached result that starts at row `offset`, as the tab shows
 * it. A string is one value, so it is read whole instead. `found` is the
 * .kxda this run's load found, for explaining a failed call.
 */
async function readPage(
  cached: CachedResult,
  offset: number,
  found?: KxdaLoaded,
): Promise<ExplorerResult> {
  const { conn, tabId, info } = cached;
  const whole = info.kind === "list" && Math.abs(info.columns[0]?.type) === 10;
  // The .kxda function being called, for explaining its failure
  let fn = whole ? "cache" : "page";
  try {
    const page = await (whole
      ? conn.kxdaWhole(tabId, info.step)
      : conn.kxdaPage(tabId, info.step, offset, PAGE_SIZE));
    if (isErrorResult(page)) {
      return cacheError(conn, page, fn, found);
    }
    const result = toExplorerResult(page, false, "0", false);
    if (result.kind === "table") {
      // A sorted or drilled step's rows aren't in order of the object: q
      // says where each one is
      fn = "rowIds";
      const rowIds = info.step
        ? await conn.kxdaRowIds(
            tabId,
            info.step,
            offset,
            result.table.rows.length,
          )
        : result.table.rows.map((_, at) => offset + at);
      applyInfo(result.table, info, offset, rowIds);
      if (cached.sort) result.table.page!.sort = cached.sort;
    }
    return result;
  } catch (error) {
    return cacheError(conn, errorMessage(error), fn, found);
  }
}

// An error from calling .kxda's `fn` as the tab shows it. A .kxda that is missing,
// or lacks the function called, is explained, and loaded again next time.
function cacheError(
  conn: LocalConnection,
  error: string,
  fn: string,
  found?: KxdaLoaded,
): ExplorerResult {
  const message = error.startsWith(queryConstants.error)
    ? error.slice(queryConstants.error.length)
    : error;
  if (isKxdaNotLoaded(message, fn)) {
    conn.forgetKxda();
    return { kind: "error", message: explainKxdaNotLoaded(message, fn, found) };
  }
  if (isKxdaMiss(message)) {
    return {
      kind: "expired",
      message: `The cached result for this query is no longer available on ${conn.connLabel}. It either expired after going unused, or was removed because the cache exceeded its memory or result limit. Run the query again to reload it.`,
    };
  }
  return { kind: "error", message: error };
}

// Puts what q knows of the whole result on the page shown of it: where the
// page starts in it and how many rows it has, the row count before any cut,
// whether it was cut, and its columns' attributes, which a page of rows
// loses. The `#` column gives each row's position in the result.
function applyInfo(
  table: ExplorerTable,
  info: KxdaInfo,
  offset: number,
  rowIds: number[],
) {
  table.page = { offset, count: info.count, rowIds };
  table.total = info.total;
  table.truncated = info.cut;
  const numbers = table.columns.find(isRowNumberColumn);
  if (numbers) {
    table.rows.forEach((row, at) => (row[numbers.field] = `${rowIds[at]}`));
  }
  for (const column of table.columns) {
    const letter = info.columns.find((c) => c.name === column.field)?.attribute;
    const attribute = ATTRIBUTES[letter ?? ""];
    if (!letter || !attribute) continue;
    column.attribute = attribute;
    // The header shows it after the type, as the KDB Results view does
    if (column.type && !column.type.endsWith(`(${letter})`)) {
      column.type = `${column.type} (${letter})`;
    }
  }
}

// Takes one cell of a result: a table's (keyed or not) by row and column, a
// dictionary's key or value by row, or a list's item.
const DRILL_STEP =
  "{[d;i;c]$[.Q.qt d;(0!d)[i;c];99h=type d;$[c~`key;key[d] i;value[d] i];d i]}";

/**
 * The q that evaluates `query` and drills down `path` into its result, or
 * undefined when the query does not fit on one line. The query is evaluated
 * again each time, with `value`, so a query of several statements still
 * gives its last value.
 *
 * TODO(caching): look the query's result up in the result cache instead of
 * evaluating it again, so a drill neither repeats the query's side effects
 * nor reads a result that changed since it was shown; that also lifts the
 * one-line limit.
 */
export function drillCode(
  query: string,
  path: DrillStep[],
): string | undefined {
  // The path comes from the webview and from a command's argument: a row is
  // written into the q as it is, so it must be a row number, nothing else.
  if (!isDrillPath(path)) {
    throw new Error("Not a cell to drill into.");
  }
  const line = sanitizeQuery(normalizeQuery(query).trim());
  if (/[\r\n]/.test(line)) {
    return undefined;
  }
  return path.reduce(
    (code, step) =>
      `${DRILL_STEP}[${code};${step.row};\`$${qString(step.field)}]`,
    `value ${qString(line)}`,
  );
}

// A q string literal holding `text`
function qString(text: string) {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Forgets every connection's answer to whether the Data Explorer may write
 * its backend to the q process's host, so each is asked again.
 */
export async function resetBackendPermissions() {
  await removeAllBackendAccess();
  notify(
    "The Data Explorer will ask again before loading its backend on any connection.",
    MessageKind.INFO,
    { logger },
  );
}

/** Context menu: drills into the right-clicked cell's nested value. */
export function drillIntoExplorerCell(context?: ExplorerColumnContext) {
  const step = { row: context?.row, field: context?.field };
  if (context?.drillable && isDrillStep(step)) {
    DataExplorerPanel.drillInto(step);
  }
}

/** Context menu: widens or narrows the right-clicked column to its data. */
export function fitExplorerColumn(context?: ExplorerColumnContext) {
  if (context?.field !== undefined) {
    DataExplorerPanel.send({ command: "fitColumns", field: context.field });
  }
}

/** Context menu: copies the selected cells or headers, as Ctrl+C does. */
export function copyExplorerSelection() {
  DataExplorerPanel.send({ command: "copy" });
}

/** Context menu: fits every column of the table to its data. */
export function fitAllExplorerColumns() {
  DataExplorerPanel.send({ command: "fitColumns" });
}

/** Context menu: puts every column back to its default width. */
export function resetExplorerColumnWidths() {
  DataExplorerPanel.send({ command: "resetColumnWidths" });
}

function languageOf(editor: TextEditor): ExplorerLanguage {
  return editor.document.languageId === "python" ? "python" : "q";
}

/**
 * Turns a structured query result, as the connection returns it, into what the
 * Data Explorer shows.
 */
export function toExplorerResult(
  results: any,
  isInsights: boolean,
  connVersion: string,
  isPython: boolean,
): ExplorerResult {
  if (isInsights && results?.error) {
    return { kind: "error", message: formatScratchpadError(results) };
  }
  if (isErrorResult(results)) {
    return { kind: "error", message: results };
  }
  if (results === undefined || results === null || results === "") {
    return { kind: "empty" };
  }
  if (typeof results === "string" || typeof results === "number") {
    return { kind: "text", text: `${results}` };
  }
  if (resultToBase64(results)) {
    return {
      kind: "error",
      message: "This result is an image. The Data Explorer shows tables.",
    };
  }

  // The same columns the KDB Results view shows, its Index column first.
  const grid = convertToGrid(results, isInsights, connVersion, isPython, false);
  const defs: any[] = grid.columnDefs ?? [];
  if (defs.length === 0) {
    return { kind: "empty" };
  }

  const columns = defs.map(toColumn);
  const rowData: any[] = grid.rowData ?? [];
  addColumnDetails(columns, results, rowData.length);
  const rows = rowData.map((row: any) => {
    const values: Record<string, string> = {};
    for (const column of columns) {
      const value = row[column.field];
      values[column.field] =
        value === undefined || value === null ? "" : `${value}`;
    }
    return values;
  });

  // A string is one value, but q counts its characters
  const total =
    typeof results.count === "number" && !isTextResult(results)
      ? Math.max(results.count, rows.length)
      : rows.length;
  let warnings: string[] = Array.isArray(results.warnings)
    ? results.warnings.map((warning: unknown) => `${warning}`)
    : [];
  // formatQ.q and evaluatePy.q count the rows after the cut, so the warning
  // they add is the only sign of it
  const isTabularLimit = (warning: string) =>
    /truncated to TABULAR_LIMIT/i.test(warning);
  const truncated = total > rows.length || warnings.some(isTabularLimit);
  // Insights gives the TABULAR_LIMIT warning for the scratchpad's sample size
  // cut too. A full sample is that cut, so the warning would name the wrong
  // limit: the explorer's own "Showing the first" line says why instead.
  let truncatedBy: string | undefined;
  if (isInsights && rows.length >= SCRATCHPAD_SAMPLE_SIZE) {
    warnings = warnings.filter((warning) => !isTabularLimit(warning));
    const size = SCRATCHPAD_SAMPLE_SIZE.toLocaleString();
    truncatedBy =
      `Results from kdb Insights Enterprise are not retained on the server, so the Data Explorer receives at most ${size} rows per query. ` +
      "To view additional rows, refine the query with a where clause or select a row range.";
  }

  return {
    kind: "table",
    table: { columns, rows, total, warnings, truncated, truncatedBy },
  };
}

// The row numbers convertToGrid puts first, headed `Index` in the Results
// view and `#` in the explorer
function isRowNumbers(def: any) {
  return def.field === "index" && def.pinned === "left";
}

// Each structured column carries the order its values sort in, kept only when
// it orders every row once (a truncated result or a column q could not sort
// does not), and the attribute it has.
function addColumnDetails(
  columns: ExplorerColumn[],
  results: any,
  rowCount: number,
) {
  const source = results?.columns;
  const structured: any[] = Array.isArray(source)
    ? source
    : source
      ? [source]
      : [];
  const byName = new Map<string, any>(
    structured.map((column) => [`${column?.name}`, column]),
  );
  for (const column of columns) {
    const details = byName.get(column.field);
    if (!details) continue;
    if (isPermutation(details.order, rowCount)) {
      column.order = details.order;
    }
    // The header shows the attribute as the KDB Results view does, in
    // brackets after the type, e.g. `longs (s)`; agents get it by name.
    const attribute = ATTRIBUTES[`${details.attributes}`];
    if (attribute) column.attribute = attribute;
  }
}

const ATTRIBUTES: Record<string, ColumnAttribute | undefined> = {
  s: "sorted",
  u: "unique",
  p: "partitioned",
  g: "grouped",
};

function isPermutation(order: unknown, length: number): order is number[] {
  if (!Array.isArray(order) || order.length !== length) return false;
  const seen = new Uint8Array(length);
  for (const index of order) {
    if (!Number.isInteger(index) || index < 0 || index >= length) return false;
    if (seen[index]) return false;
    seen[index] = 1;
  }
  return true;
}

function toColumn(def: any): ExplorerColumn {
  const header = isRowNumbers(def) ? "#" : `${def.headerName ?? def.field}`;
  const { name, type } = splitColumnHeader(header);
  return {
    field: `${def.field}`,
    name,
    type,
    isKey: !!def.isKey,
    numeric: def.cellDataType === "number",
    drillable: type?.startsWith("general") ?? false,
  };
}
