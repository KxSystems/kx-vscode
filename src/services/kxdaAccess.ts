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

import { window, workspace } from "vscode";

import { ext } from "../extensionVariables";

// Whether the extension may write kxda, the Data Explorer's backend, to a q
// process's host so it can load it there. Nothing is written without leave:
// the kdb.dataExplorer.loadBackend setting (ask, always or never), and for
// ask, the answer given for each connection, saved in globalState rather than
// a setting, so that a workspace's settings.json can't grant it.
const ACCESS_KEY = "kdb.dataExplorer.backendAllowed";

type AccessMap = { [connectionLabel: string]: true };

export type LoadBackend = "ask" | "always" | "never";

export function loadBackendSetting(): LoadBackend {
  const value = workspace
    .getConfiguration("kdb")
    .get<string>("dataExplorer.loadBackend", "ask");
  return value === "always" || value === "never" ? value : "ask";
}

function getAccessMap(): AccessMap {
  const stored =
    ext.context?.globalState?.get<Record<string, unknown>>(ACCESS_KEY) ?? {};
  const map: AccessMap = {};
  for (const [label, value] of Object.entries(stored)) {
    if (value === true) map[label] = true;
  }
  return map;
}

export function isBackendAllowed(label: string): boolean {
  return Object.prototype.hasOwnProperty.call(getAccessMap(), label);
}

export async function setBackendAllowed(
  label: string,
  allowed: boolean,
): Promise<void> {
  // Deleting or editing a connection calls this, so skip the write when
  // nothing changes
  if (isBackendAllowed(label) === allowed) return;
  const map = getAccessMap();
  if (allowed) map[label] = true;
  else delete map[label];
  await ext.context.globalState.update(ACCESS_KEY, map);
}

// A rename on the same host and port keeps the answer, since it's the same
// process; a new host or port may be a process no one agreed to write to,
// even under the same label.
export async function updateBackendAccessOnEdit(
  oldLabel: string,
  newLabel: string,
  sameAddress: boolean,
): Promise<void> {
  if (oldLabel === newLabel) {
    if (!sameAddress) await setBackendAllowed(oldLabel, false);
    return;
  }
  if (sameAddress && isBackendAllowed(oldLabel)) {
    await setBackendAllowed(newLabel, true);
  }
  await setBackendAllowed(oldLabel, false);
}

export async function removeAllBackendAccess(): Promise<void> {
  await ext.context.globalState.update(ACCESS_KEY, {});
}

export const LOAD_BACKEND = "Install and load";
export const UPDATE_BACKEND = "Update and load";

/**
 * Whether kxda may be written to `path` on the host of connection `label`'s
 * q process: as the setting says, or as the user answers, once per
 * connection. `update` when it replaces an older copy of the extension's. An
 * answer of Install and load, or Update and load, is saved for the connection, and covers later updates.
 */
export async function mayWriteBackend(
  label: string,
  path: string,
  update = false,
): Promise<boolean> {
  const setting = loadBackendSetting();
  if (setting !== "ask") return setting === "always";
  if (isBackendAllowed(label)) return true;
  const what = update
    ? `This replaces the older copy at ${path} on that q process's host and loads it.`
    : `This installs it at ${path} on that q process's host and loads it.`;
  const button = update ? UPDATE_BACKEND : LOAD_BACKEND;
  const answer = await window.showInformationMessage(
    update
      ? `Update and load the kxda module on ${label}?`
      : `Install and load the kxda module on ${label}?`,
    {
      modal: true,
      detail: `The Data Explorer needs the kxda q module to work. ${what}`,
    },
    button,
  );
  if (answer !== button) return false;
  await setBackendAllowed(label, true);
  return true;
}
