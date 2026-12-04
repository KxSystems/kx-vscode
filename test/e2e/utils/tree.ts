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

import * as vscode from "vscode";

import { settle, until } from "./index";

export interface TreeItemHandle {
  $treeViewId: string;
  $treeItemHandle: string;
}

export const treeItem = (
  view: string,
  ...labels: string[]
): TreeItemHandle => ({
  $treeViewId: view,
  $treeItemHandle: [
    "0",
    ...labels.map((label) => `0:${label.replace("/", "//")}`),
  ].join("/"),
});

export const treeItemWithId = (view: string, id: string): TreeItemHandle => ({
  $treeViewId: view,
  $treeItemHandle: `1/${id}`,
});

export async function render(view: string) {
  await vscode.commands.executeCommand(`${view}.focus`);
  await settle();
}

export async function runOn(command: string, item: TreeItemHandle) {
  await render(item.$treeViewId);
  await vscode.commands.executeCommand("runCommands", {
    commands: [{ command, args: item }],
  });
}

export async function runUntil(
  command: string,
  item: TreeItemHandle,
  done: () => boolean,
  what: string,
  started: () => boolean = done,
) {
  for (let attempt = 0; attempt < 20 && !started(); attempt++) {
    await runOn(command, item);
    for (let wait = 0; wait < 4 && !started(); wait++) {
      await settle();
    }
  }
  await until(done, what);
}
