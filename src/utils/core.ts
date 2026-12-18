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

import { ChildProcess } from "child_process";
import { createHash } from "crypto";
import { writeFile } from "fs/promises";
import { pathExists } from "fs-extra";
import { homedir } from "node:os";
import path, { isAbsolute } from "node:path";
import { tmpdir } from "os";
import { join } from "path";
import * as semver from "semver";
import {
  commands,
  ConfigurationTarget,
  Uri,
  workspace,
  WorkspaceFolder,
} from "vscode";

import { ext } from "../extensionVariables";
import { tryExecuteCommand } from "./cpUtils";
import { MessageKind, notify } from "./notifications";
import { errorMessage } from "./shared";
import { readTextFile, stat, which } from "./shell";
import { showWelcome } from "../commands/setupCommand";
import {
  InsightDetails,
  Insights,
  Server,
  ServerDetails,
} from "../models/connectionsModels";
import { QueryResult } from "../models/queryResult";

const logger = "core";

export function log(childProcess: ChildProcess): void {
  notify(`Process ${childProcess.pid} started`, MessageKind.DEBUG, {
    logger,
  });
}

export async function checkOpenSslInstalled(): Promise<string | null> {
  try {
    const result = await tryExecuteCommand(
      undefined,
      "openssl",
      log,
      "version",
    );
    if (result.code === 0) {
      const matcher = /(\d+.\d+.\d+)/;
      const installedVersion = result.cmdOutput.match(matcher);

      notify(
        `Detected version ${installedVersion} of OpenSSL installed.`,
        MessageKind.DEBUG,
        { logger },
      );

      return semver.clean(installedVersion ? installedVersion[1] : "");
    }
  } catch (err) {
    // Disabled the error, as it is not critical
    // kdbOutputLog(`Error in checking OpenSSL version: ${err}`, "ERROR");
    notify("OpenSSL not found.", MessageKind.DEBUG, {
      logger,
      params: err,
    });
  }
  return null;
}

export function getHash(input: string): string {
  return createHash("sha256").update(input).digest("base64");
}

export function getKeyForServerName(name: string) {
  const conf = workspace.getConfiguration("kdb");
  const servers = conf.get<{ [key: string]: { serverAlias: string } }>(
    "servers",
    {},
  );
  let result = Object.keys(servers).find(
    (key) => servers[key].serverAlias === name,
  );
  if (result) {
    return result;
  }
  const insgihts = conf.get<{ [key: string]: { alias: string } }>(
    "insightsEnterpriseConnections",
    {},
  );
  result = Object.keys(insgihts).find((key) => insgihts[key].alias === name);
  return result || "";
}

export function getOsFile(): string | undefined {
  if (process.platform === "win32") {
    return "w64.zip";
  } else if (process.platform === "darwin") {
    return "m64.zip";
  } else if (process.platform === "linux") {
    return "l64.zip";
  } else {
    return undefined;
  }
}

export function getPlatformFolder(
  platform: string,
  arch?: string,
): string | undefined {
  if (platform === "win32") {
    return "w64";
  } else if (platform === "darwin") {
    return "m64";
  } else if (platform === "linux") {
    return arch === "arm64" ? "l64arm" : "l64";
  }
  return undefined;
}

export function resolveQHome(
  home: string,
  platform: string = process.platform,
  arch?: string,
  exists: (target: string) => boolean = stat,
): { path: string; kdbx: boolean } | undefined {
  const kdbx = path.resolve(home, "bin", "q");
  if (exists(kdbx)) {
    return { path: kdbx, kdbx: true };
  }
  const folder = getPlatformFolder(platform, arch);
  if (folder) {
    for (const name of ["q", "q.exe"]) {
      const target = path.resolve(home, folder, name);
      if (exists(target)) {
        return { path: target, kdbx: false };
      }
    }
  }
  return undefined;
}

export function classifyQBinary(
  target: string,
  platform: string = process.platform,
  arch?: string,
): { home: string; kdbx: boolean } | undefined {
  const parsed = path.parse(target.trim());
  if (parsed.name !== "q") {
    return undefined;
  }
  const folder = path.basename(parsed.dir);
  const home = path.resolve(parsed.dir, "..");
  if (folder === "bin" && !parsed.ext) {
    return { home, kdbx: true };
  }
  if (
    folder === getPlatformFolder(platform, arch) &&
    (!parsed.ext || parsed.ext.toLowerCase() === ".exe")
  ) {
    return { home, kdbx: false };
  }
  return undefined;
}

function loadEnvironment(folder: string, env: { [key: string]: string }) {
  /* c8 ignore start */
  const data = readTextFile(path.resolve(folder, ".env"));
  for (const line of data.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith("#")) {
      const [key, value] = trimmed.split("=");
      if (key && value !== undefined) {
        env[key.trim()] = value
          // Normalize
          .replace(/["']/gs, "")
          // Variable expansion
          .replace(
            /\$([A-Za-z_]+[A-Za-z0-9_]*)|\${([A-Za-z0-9_]*)}|%([A-Za-z_]+[A-Za-z0-9_]*)%/g,
            (match, a, b, c) => {
              const v = a ?? b ?? c;
              return env[v] ?? process.env[v] ?? match;
            },
          )
          .trim();
      }
    }
  }
  /* c8 ignore stop */
}

export function getEnvironment(resource?: WorkspaceFolder): {
  [key: string]: string;
} {
  /* c8 ignore start */
  const env: { [key: string]: string } = {
    ...process.env,
    qBinPath: "",
    qBinKdbX: "true",
  };

  // Everything the workspace itself supplies (its .env and its
  // qHomeDirectoryWorkspace setting) can name the binary to run, so none of it
  // is used until the workspace is trusted. VS Code already ignores the setting
  // there (restrictedConfigurations); the check keeps this safe on its own.
  const trusted = workspace.isTrusted;

  if (resource && trusted) {
    try {
      loadEnvironment(resource.uri.fsPath, env);
    } catch (error) {
      notify(errorMessage(error), MessageKind.DEBUG, { logger });
    }
  }

  const qHomeDirectory = workspace
    .getConfiguration("kdb", resource)
    .get<string>("qHomeDirectory", "");

  let qHomeDirectoryWorkspace = trusted
    ? workspace
        .getConfiguration("kdb", resource)
        .get<string>("qHomeDirectoryWorkspace", "")
    : "";

  if (
    resource &&
    qHomeDirectoryWorkspace &&
    !isAbsolute(qHomeDirectoryWorkspace)
  ) {
    qHomeDirectoryWorkspace = join(
      resource.uri.fsPath,
      qHomeDirectoryWorkspace,
    );
  }

  let home = qHomeDirectoryWorkspace || env.QHOME || qHomeDirectory || "";

  if (home) {
    const found = resolveQHome(home, process.platform, process.arch);
    if (found) {
      env.qBinKdbX = found.kdbx ? "true" : "";
      env.QHOME = home;
      env.qBinPath = found.path;
      return env;
    }
  }

  env.qBinKdbX = "true";

  home = join(homedir(), ".kx");
  const target = join(home, "bin", "q");

  if (stat(target)) {
    env.QHOME = home;
    env.qBinPath = target;
    return env;
  }

  try {
    for (const found of which("q")) {
      const binary = classifyQBinary(found, process.platform, process.arch);
      if (binary) {
        const target = found.trim();
        if (stat(target)) {
          env.qBinKdbX = binary.kdbx ? "true" : "";
          env.QHOME = binary.home;
          env.qBinPath = target;
          break;
        }
      }
    }
  } catch (error) {
    notify(errorMessage(error), MessageKind.DEBUG, { logger });
  }

  return env;
  /* c8 ignore stop */
}

export async function getWorkspaceFolder(
  corePath: string,
): Promise<string | undefined> {
  if (await pathExists(join(corePath, "q"))) {
    return corePath;
  } else if (
    await pathExists(join(corePath, getPlatformFolder(process.platform)!))
  ) {
    return join(corePath, getPlatformFolder(process.platform)!);
  }
  return undefined;
}

const reportedInvalid = new Set<string>();

function isValidEntry(entry: unknown, field: string): boolean {
  return (
    !!entry &&
    typeof entry === "object" &&
    typeof (entry as any)[field] === "string"
  );
}

/**
 * Keep only the entries of a user setting that are objects with a string
 * `field`, reporting the rest instead of letting them break the caller. Each
 * problem is reported once while it persists; fixing it re-arms the report.
 */
function validConnections<T>(
  setting: string,
  value: unknown,
  field: string,
): { [name: string]: T } {
  const current = new Set<string>();
  const report = (problem: string) => {
    const key = `${setting}:${problem}`;
    current.add(key);
    if (!reportedInvalid.has(key)) {
      reportedInvalid.add(key);
      notify(
        `Invalid "${setting}" in settings.json: ${problem}. Fix the setting and reload the window.`,
        MessageKind.ERROR,
        { logger, params: problem },
      );
    }
  };
  const result: { [name: string]: T } = {};
  if (value === undefined || value === null) {
    // nothing to report
  } else if (typeof value !== "object" || Array.isArray(value)) {
    report("expected an object");
  } else {
    for (const [name, entry] of Object.entries(value)) {
      if (isValidEntry(entry, field)) {
        result[name] = entry as T;
      } else {
        report(`entry "${name}" is missing a string "${field}"`);
      }
    }
  }
  for (const key of reportedInvalid) {
    if (key.startsWith(`${setting}:`) && !current.has(key)) {
      reportedInvalid.delete(key);
    }
  }
  return result;
}

/**
 * Write a connection setting back without losing the entries the getters hid
 * as invalid: those stay in settings.json for the user to fix.
 */
async function updateConnections<T>(
  setting: string,
  field: string,
  connections: { [name: string]: T },
): Promise<void> {
  const configuration = workspace.getConfiguration();
  const raw = configuration.get<unknown>(setting);
  const kept: { [name: string]: unknown } = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [name, entry] of Object.entries(raw)) {
      if (!isValidEntry(entry, field) && !(name in connections)) {
        kept[name] = entry;
      }
    }
  }
  await configuration.update(
    setting,
    { ...kept, ...connections },
    ConfigurationTarget.Global,
  );
}

async function resetConnections(setting: string): Promise<void> {
  await workspace
    .getConfiguration()
    .update(setting, {}, ConfigurationTarget.Global);
}

function sortByField<T>(
  list: { [name: string]: T },
  field: string,
): { [name: string]: T } {
  return Object.fromEntries(
    Object.entries(list).sort(([, a], [, b]) =>
      (a as any)[field].localeCompare((b as any)[field]),
    ),
  );
}

export function getServers(): Server {
  const raw = workspace.getConfiguration().get<unknown>("kdb.servers");

  if (!raw) {
    resetConnections("kdb.servers");
  }

  return sortByField(
    validConnections<ServerDetails>("kdb.servers", raw, "serverAlias"),
    "serverAlias",
  );
}

export function getAutoFocusOutputOnEntrySetting(): boolean {
  return workspace
    .getConfiguration("kdb")
    .get<boolean>("autoFocusOutputOnEntry", true);
}

export function getHideDetailedConsoleQueryOutputSetting(): boolean {
  return workspace
    .getConfiguration("kdb")
    .get<boolean>("hideSourceExpressions", true);
}

export function setOutputWordWrapper(): void {
  let existWrap = false;
  const logConfig = workspace.getConfiguration("[Log]");
  if (logConfig) {
    const wordWrap = logConfig["editor.wordWrap"];
    if (wordWrap) {
      existWrap = true;
    }
  }
  if (!existWrap) {
    workspace
      .getConfiguration()
      .update(
        "[Log]",
        { "editor.wordWrap": "off" },
        ConfigurationTarget.Global,
      );
  }
}

export function getInsights(): Insights {
  const configuration = workspace.getConfiguration();
  const raw = configuration.get<unknown>("kdb.insightsEnterpriseConnections");
  const insights = validConnections<InsightDetails>(
    "kdb.insightsEnterpriseConnections",
    raw,
    "alias",
  );

  if (Object.keys(insights).length > 0) {
    return sortByField(insights, "alias");
  }
  if (raw && Object.keys(raw).length > 0) {
    // only invalid entries: leave them, and the legacy setting, untouched
    return {};
  }
  const legacy = configuration.get<unknown>("kdb.insights");
  const insightsList = validConnections<InsightDetails>(
    "kdb.insights",
    legacy,
    "alias",
  );
  if (Object.keys(insightsList).length > 0) {
    updateInsights(insightsList);
    if (
      Object.keys(insightsList).length === Object.keys(legacy as object).length
    ) {
      configuration.update(
        "kdb.insights",
        undefined,
        ConfigurationTarget.Global,
      );
    }
    return sortByField(insightsList, "alias");
  }
  if (!raw) {
    resetConnections("kdb.insightsEnterpriseConnections");
  }
  return {};
}

export async function updateServers(servers: Server): Promise<void> {
  await updateConnections("kdb.servers", "serverAlias", servers);
}

export async function updateInsights(insights: Insights): Promise<void> {
  await updateConnections(
    "kdb.insightsEnterpriseConnections",
    "alias",
    insights,
  );
}

export function getServerName(server: ServerDetails): string {
  return server.serverAlias != ""
    ? `${server.serverAlias} [${server.serverName}:${server.serverPort}]`
    : `[${server.serverName}:${server.serverPort}]`;
}

/**
 * The short display name of a connection label — the inverse of
 * {@link getServerName}. KDB labels carry a " [host:port]" suffix; strip it to
 * get the serverAlias. Insights labels and the REPL have no suffix and pass
 * through unchanged.
 */
export function getConnShortName(connLabel: string): string {
  const suffix = connLabel.lastIndexOf(" [");
  return suffix > 0 ? connLabel.slice(0, suffix) : connLabel;
}

export function getServerAlias(serverList: ServerDetails[]): void {
  serverList.forEach(({ serverAlias }) => {
    if (serverAlias) {
      ext.kdbConnectionAliasList.push(serverAlias);
    }
  });
}

export function tokenUndefinedError(connLabel: string): void {
  notify(
    `Error retrieving access token for Insights connection named: ${connLabel}`,
    MessageKind.ERROR,
    { logger },
  );
}

export function invalidUsernameJWT(connLabel: string): void {
  notify(
    `JWT did not contain a valid preferred username for Insights connection: ${connLabel}`,
    MessageKind.ERROR,
    { logger },
  );
}

export async function offerConnectAction(connLabel?: string) {
  /* c8 ignore start */
  if (connLabel) {
    const result = await notify(
      `You aren't connected to ${connLabel}, would you like to connect?`,
      MessageKind.WARNING,
      {},
      "Connect",
      "Cancel",
    );
    if (result === "Connect") {
      await commands.executeCommand(
        "kdb.connections.connect.via.dialog",
        connLabel,
      );
      return true;
    }
  } else {
    notify(
      "No connection choosen. Once choosen please try again.",
      MessageKind.WARNING,
      { logger },
    );
  }
  return false;
  /* c8 ignore stop */
}

export function noSelectedConnectionAction(): void {
  notify(
    `You didn't selected any existing connection to execute this action, please select a connection and try again.`,
    MessageKind.INFO,
  );
}

export function offerReconnectionAfterEdit(connLabel: string): void {
  /* c8 ignore start */
  notify(
    `You are no longer connected to ${connLabel}, would you like to connect?`,
    MessageKind.INFO,
    {},
    "Connect",
    "Cancel",
  ).then(async (result) => {
    if (result === "Connect") {
      await commands.executeCommand(
        "kdb.connections.connect.via.dialog",
        connLabel,
      );
    }
  });
  /* c8 ignore stop */
}

export function getInsightsAlias(insightsList: InsightDetails[]): void {
  insightsList.forEach((x) => {
    ext.kdbConnectionAliasList.push(x.alias);
  });
}

export function getServerIconState(connLabel: string): string {
  if (ext.activeConnection?.connLabel === connLabel) {
    return "-active";
  } else if (
    ext.connectedConnectionList?.some((conn) => conn.connLabel === connLabel)
  ) {
    return "-connected";
  }
  return "";
}

export function getWorkspaceIconsState(connLabel: string): string {
  if (
    ext.connectedConnectionList?.some((conn) => conn.connLabel === connLabel)
  ) {
    return "-active";
  }
  return "";
}

export function getStatus(label: string): string {
  if (ext.activeConnection?.connLabel === label) {
    return "- active";
  } else if (
    ext.connectedConnectionList?.some((conn) => conn.connLabel === label)
  ) {
    return "- connected";
  }
  return "- disconnected";
}

export async function checkLocalInstall() {
  const hide = workspace
    .getConfiguration()
    .get<boolean>("kdb.neverShowQInstallAgain", false);

  if (hide) return;
  showWelcome();
}

export async function convertBase64License(
  encodedLicense: string,
  tempDir: string = tmpdir(),
): Promise<Uri> {
  const decodedLicense = Buffer.from(encodedLicense, "base64");
  await writeFile(join(tempDir, "kc.lic"), decodedLicense);
  return Uri.parse(join(tmpdir(), "kc.lic"));
}

export function isTable(result: QueryResult): boolean {
  if (!result.data || !result.meta || result.meta.length === 0) {
    return false;
  }
  return true;
}

export function formatTable(headers_: any, rows_: any, opts: any) {
  if (!opts) {
    opts = {};
  }

  const data = new Array(rows_.length);
  for (let i = 0; i < rows_.lenth; ++i) {
    data[i] = typeof rows_[i] === "object" ? Object.values(rows_[i]) : rows_[i];
  }

  const hsep = opts.hsep === undefined ? " " : opts.hsep;
  const align = opts.align || [];
  const keys = opts.keys || [];
  const stringLength =
    opts.stringLength ||
    function (s: any) {
      return String(s).length;
    };

  const dotsizes = reduce(
    data,

    function (acc: any, row: any) {
      forEach(row, function (c: any, ix: any) {
        const [left, right] = dotoffsets(c);

        if (!acc[ix]) {
          acc[ix] = [left, right];
        } else {
          if (left > acc[ix][0]) {
            acc[ix][0] = left;
          }
          if (right > acc[ix][1]) {
            acc[ix][1] = right;
          }
        }
      });
      return acc;
    },
    [],
  );

  const rows = map(data, function (row: any) {
    return map(row, function (c_: any, ix: any) {
      const c = String(c_);
      if (align[ix] === ".") {
        const [left, right] = dotoffsets(c);
        const test = /\./.test(c);
        const [maxLeft, maxRight] = dotsizes[ix];
        const leftSize = maxLeft - left;
        const rightSize = (maxRight === 0 || test ? 0 : 1) + maxRight - right;
        return " ".repeat(leftSize) + c + " ".repeat(rightSize);
      } else {
        return c;
      }
    });
  });

  const sizes = reduce(
    rows,

    function (acc: any, row: any) {
      forEach(row, function (c: any, ix: any) {
        const n = stringLength(c);
        if (!acc[ix] || n > acc[ix]) {
          acc[ix] = n;
        }
      });
      return acc;
    },

    headers_.map((x: any) => x.length),
  );

  let result = map(rows, function (row: any) {
    return map(row, function (c: any, ix: any) {
      const n = sizes[ix] - stringLength(c) || 0;
      const s = Array(Math.max(n + 1, 1)).join(" ");
      if (align[ix] === "r" /* || align[ix] === '.'*/) {
        return s + c;
      }

      if (align[ix] === "c") {
        return (
          Array(Math.ceil(n / 2 + 1)).join(" ") +
          c +
          Array(Math.floor(n / 2 + 1)).join(" ")
        );
      }

      return c + s;
    }).join(hsep);
  });

  const headers = map(headers_, function (c: any, ix: any) {
    return c + " ".repeat(Math.max(0, sizes[ix] - c.length));
  });

  let columnSeparatorIndex = 0;
  for (let i = 0; i < keys.length; ++i) {
    columnSeparatorIndex += headers[i].length;
  }

  const header = headers.join(hsep);
  const separator = "-".repeat(header.length);

  result.unshift(separator);
  result.unshift(header);

  if (columnSeparatorIndex > 0) {
    const insertAt = (str: any, sub: any, pos: any) =>
      `${str.slice(0, pos)}${sub}${str.slice(pos)}`;

    result = result.map((x: any) => insertAt(x, "|", columnSeparatorIndex + 1));
  }

  return result.join("\n");
}

export function hasWorkspaceOrShowOption(action: string) {
  if (workspace.workspaceFolders && workspace.workspaceFolders.length > 0) {
    return true;
  }
  notify(
    `No workspace folder is open. Please open a folder to enable ${action}.`,
    MessageKind.WARNING,
    {},
    "Open",
  ).then((res) => {
    if (res === "Open") {
      commands.executeCommand("workbench.action.files.openFolder");
    }
  });
  return false;
}

function reduce(xs: any, f: any, init: any) {
  if (xs.reduce) {
    return xs.reduce(f, init);
  }

  let i = 0;
  const acc = arguments.length >= 3 ? init : xs[i++];
  for (; i < xs.length; i++) {
    f(acc, xs[i], i);
  }

  return acc;
}

function forEach(xs: any, f: any) {
  if (xs.forEach) {
    return xs.forEach(f);
  }

  for (let i = 0; i < xs.length; i++) {
    f.call(xs, xs[i], i);
  }
}

function dotoffsets(c: string) {
  const m = /\.[^.]*$/.exec(c);
  return m ? [m.index, c.length - m.length - 1] : [c.length, 0];
}

function map(xs: any, f: any) {
  if (xs.map) {
    return xs.map(f);
  }

  const res = [];
  for (let i = 0; i < xs.length; i++) {
    res.push(f.call(xs, xs[i], i));
  }
}

export function isBaseVersionGreaterOrEqual(
  baseVersion: string,
  targetVersion: string,
): boolean {
  return semver.gte(`${baseVersion}.0`, `${targetVersion}.0`);
}

export function getBasename(uri: Uri): string {
  return path.basename(uri.path);
}

export function isQuick(server: string | undefined) {
  return (
    !!server && server.includes(":") && !server.startsWith(`${ext.REPL} (`)
  );
}

export function isQuickAlias(alias: string | undefined) {
  return alias?.startsWith("(");
}

export function calculateSeconds(value: number, unit: string): number {
  switch (unit) {
    case "Seconds":
      return value;
    case "Minutes":
      return value * 60;
    case "Hours":
      return value * 60 * 60;
    default:
      return value;
  }
}

export function deconstructSeconds(seconds: number): {
  value: number;
  unit: "Seconds" | "Minutes" | "Hours";
} {
  const minutes = seconds / 60;
  const hours = minutes / 60;

  if (hours > 0 && hours % 1 === 0) {
    return { value: hours, unit: "Hours" };
  } else if (minutes > 0 && minutes % 1 === 0) {
    return { value: minutes, unit: "Minutes" };
  } else {
    return { value: seconds, unit: "Seconds" };
  }
}

export function formatSeconds(seconds: number): string {
  const minutes = seconds / 60;
  const hours = minutes / 60;

  if (hours >= 1 && hours % 1 === 0) {
    return `${hours}h`;
  } else if (minutes >= 1 && minutes % 1 === 0) {
    return `${minutes}m`;
  } else {
    return `${seconds}s`;
  }
}
