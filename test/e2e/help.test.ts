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

import * as assert from "node:assert";
import * as vscode from "vscode";

import { activate, until } from "./utils";

const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs);

describe("Help and Feedback", () => {
  const opened: string[] = [];
  let openExternal: typeof vscode.env.openExternal;

  const replace = (value: typeof vscode.env.openExternal) =>
    Object.defineProperty(vscode.env, "openExternal", {
      configurable: true,
      writable: true,
      value,
    });

  before(async () => {
    await activate();
    openExternal = vscode.env.openExternal;
    replace(async (uri: vscode.Uri) => {
      opened.push(uri.toString(true));
      return true;
    });
  });

  beforeEach(async () => {
    opened.length = 0;
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  after(async () => {
    replace(openExternal);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  const opens = async (command: string, url: string) => {
    await vscode.commands.executeCommand(command);
    await until(() => opened.length > 0, `${command} to open a link`);
    assert.deepStrictEqual(opened, [url]);
  };

  it("opens the feature request forum", () =>
    opens(
      "kdb.help.suggestFeature",
      "https://forum.kx.com/c/ideas-feature-requests",
    ));

  it("opens the feedback survey", () =>
    opens(
      "kdb.help.provideFeedback",
      "https://app.userevidence.com/surveys/08f20f94-7d58-4194-903b-6090a5916028/share",
    ));

  it("opens a new bug report", () =>
    opens(
      "kdb.help.reportBug",
      "https://github.com/KxSystems/kx-vscode/issues/new?labels=bug",
    ));

  it("shows the extension page for the documentation", async () => {
    await vscode.commands.executeCommand("kdb.help.openDocumentation");
    await until(
      () => tabs().some((tab) => tab.isActive && /kdb/i.test(tab.label)),
      () =>
        `the extension page to open, only ${tabs().map((tab) => tab.label)}`,
    );
    assert.deepStrictEqual(opened, []);
  });
});
