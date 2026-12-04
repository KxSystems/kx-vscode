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
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

import {
  activate,
  assign,
  assigned,
  focus,
  keepSettings,
  until,
  WORKSPACE,
} from "./utils";
import { CONNECTION, SERVER, kdb, start } from "./utils/connection";
import { runUntil, treeItemWithId } from "./utils/tree";

const KX = path.join(WORKSPACE, ".kx");
const at = (name: string) => vscode.Uri.file(path.join(KX, name));
const relative = (name: string) => `.kx/${name}`;

const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs);

const activeFile = () => vscode.window.activeTextEditor?.document.uri;

const isActive = (uri: vscode.Uri) =>
  activeFile()?.scheme === "file" && activeFile()?.fsPath === uri.fsPath;

const queryEditorOn = (uri: vscode.Uri) =>
  tabs().some(
    (tab) =>
      tab.isActive &&
      tab.input instanceof vscode.TabInputCustom &&
      tab.input.viewType === "kdb.queryEditor" &&
      tab.input.uri.fsPath === uri.fsPath,
  );

async function create(command: string, name: string) {
  await vscode.commands.executeCommand(command);
  const uri = at(name);
  await until(
    () => fs.existsSync(uri.fsPath),
    () =>
      `${command} to save ${name}, only ${fs.existsSync(KX) ? fs.readdirSync(KX) : "nothing"}`,
  );
  return uri;
}

describe("Workbooks and queries", () => {
  let restore: (() => Promise<void>) | undefined;

  before(async () => {
    await activate();
    await start();
    restore = keepSettings();
    fs.rmSync(KX, { recursive: true, force: true });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  after(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    fs.rmSync(KX, { recursive: true, force: true });
    await restore?.();
  });

  describe("creating", () => {
    for (const [command, kind, name] of [
      ["kdb.scratchpad.create", "q", "workbook-1.kdb.q"],
      ["kdb.scratchpad.python.create", "python", "workbook-1.kdb.py"],
      ["kdb.scratchpad.sql.create", "sql", "workbook-1.kdb.sql"],
    ]) {
      it(`saves a new ${kind} workbook in the .kx folder and opens it`, async () => {
        const uri = await create(command, name);

        await until(() => isActive(uri), `${name} to be in front`);
        assert.strictEqual(fs.readFileSync(uri.fsPath, "utf8"), "");
      });
    }

    it("numbers a new workbook after the ones already there", async () => {
      const uri = await create("kdb.scratchpad.create", "workbook-2.kdb.q");

      await until(() => isActive(uri), "workbook-2.kdb.q to be in front");
    });

    it("leaves a new workbook running on the active target", () => {
      for (const name of ["workbook-1.kdb.q", "workbook-2.kdb.q"]) {
        assert.strictEqual(
          assigned("connectionMap")[relative(name)],
          undefined,
        );
      }
    });

    it("saves a new query in the .kx folder and opens it in the query editor", async () => {
      const uri = await create("kdb.query.create", "query-1.kxquery");

      await until(() => queryEditorOn(uri), "the query editor on query-1");
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(uri.fsPath, "utf8")), {
        version: 1,
      });
    });
  });

  describe("running a workbook", () => {
    const uri = at("run.kdb.q");

    before(async () => {
      fs.mkdirSync(KX, { recursive: true });
      fs.writeFileSync(uri.fsPath, '"RUN_WORKBOOK"\n');
      await assign("connectionMap", {
        [relative("run.kdb.q")]: SERVER.serverAlias,
      });
    });

    it("runs the whole workbook on the connection it is assigned to", async () => {
      await focus(uri, new vscode.Selection(0, 0, 0, 0));
      kdb.clear();

      await vscode.commands.executeCommand("kdb.scratchpad.run");

      await until(
        () => kdb.queries().length > 0,
        `${CONNECTION} to receive the workbook`,
      );
      assert.deepStrictEqual(
        kdb.queries().map((request) => request.args?.code),
        ['"RUN_WORKBOOK"\n'],
      );
    });
  });

  describe("from the Workbooks view", () => {
    const uri = at("listed.kdb.q");
    const item = () =>
      treeItemWithId("kdb-scratchpad-explorer", uri.toString());

    before(async () => {
      fs.mkdirSync(KX, { recursive: true });
      fs.writeFileSync(uri.fsPath, "/ listed\n");
      await vscode.commands.executeCommand("kdb.scratchpad.explorer.refresh");
    });

    beforeEach(() =>
      vscode.commands.executeCommand("workbench.action.closeAllEditors"),
    );

    it("opens a workbook to rename it", async () => {
      await runUntil(
        "kdb.file.rename",
        item(),
        () => isActive(uri),
        "listed.kdb.q to be opened for renaming",
      );
      await vscode.commands.executeCommand(
        "workbench.action.focusActiveEditorGroup",
      );

      assert.ok(fs.existsSync(uri.fsPath), "the workbook was renamed away");
    });

    it("deletes a workbook", async () => {
      await runUntil(
        "kdb.file.delete",
        item(),
        () => !fs.existsSync(uri.fsPath),
        "listed.kdb.q to be deleted",
      );
    });
  });

  describe("from the Queries view", () => {
    const uri = at("listed.kxquery");
    const item = () => treeItemWithId("kdb-query-explorer", uri.toString());

    before(async () => {
      fs.mkdirSync(KX, { recursive: true });
      fs.writeFileSync(uri.fsPath, JSON.stringify({ version: 1 }));
      await vscode.commands.executeCommand("kdb.query.refresh");
    });

    beforeEach(() =>
      vscode.commands.executeCommand("workbench.action.closeAllEditors"),
    );

    it("opens a query in the query editor to rename it", async () => {
      await runUntil(
        "kdb.file.rename",
        item(),
        () => queryEditorOn(uri),
        "listed.kxquery to be opened for renaming",
      );
      await vscode.commands.executeCommand(
        "workbench.action.focusActiveEditorGroup",
      );

      assert.ok(fs.existsSync(uri.fsPath), "the query was renamed away");
    });

    it("deletes a query", async () => {
      await runUntil(
        "kdb.file.delete",
        item(),
        () => !fs.existsSync(uri.fsPath),
        "listed.kxquery to be deleted",
      );
    });
  });

  describe("renaming a file", () => {
    const from = at("before.q");
    const to = at("after.q");

    before(async () => {
      fs.mkdirSync(KX, { recursive: true });
      fs.writeFileSync(from.fsPath, "/ before\n");
      await assign("connectionMap", {
        [relative("before.q")]: SERVER.serverAlias,
      });
      await assign("targetMap", { [relative("before.q")]: "e2e-assembly tp" });
      await assign("timeoutMap", { [relative("before.q")]: 9 });
    });

    it("carries its connection, target and timeout to the new name", async () => {
      const edit = new vscode.WorkspaceEdit();
      edit.renameFile(from, to);
      assert.ok(await vscode.workspace.applyEdit(edit), "the rename failed");

      const moved = () =>
        assigned("connectionMap")[relative("after.q")] === SERVER.serverAlias &&
        assigned("targetMap")[relative("after.q")] === "e2e-assembly tp" &&
        assigned("timeoutMap")[relative("after.q")] === 9 &&
        (["connectionMap", "targetMap", "timeoutMap"] as const).every(
          (map) => assigned(map)[relative("before.q")] === undefined,
        );

      await until(
        moved,
        () =>
          `the assignments to follow the file: ${JSON.stringify(
            (["connectionMap", "targetMap", "timeoutMap"] as const).map((map) =>
              Object.entries(assigned(map)).filter(([key]) =>
                key.startsWith(".kx/"),
              ),
            ),
          )}`,
      );
    });
  });
});
