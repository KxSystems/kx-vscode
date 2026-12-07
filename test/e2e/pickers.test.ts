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

import {
  activate,
  assign,
  discardNotebook,
  assigned,
  focus,
  keepSettings,
  scratch,
  settle,
  until,
} from "./utils";
import {
  CONNECTION as KDB,
  SERVER,
  start as startKdb,
} from "./utils/connection";
import * as dialog from "./utils/dialog";
import { ASSEMBLY, DAP, TIER } from "./utils/fixtures";
import { CONNECTION, start } from "./utils/insights";
import * as prompt from "./utils/prompt";

const files = scratch("pickers");

const TARGET = "Choose Execution Target";
const UNIT = "Select the timeout unit";
const VARIABLE = "Enter Output Variable Name";

const TIER_TARGET = `${ASSEMBLY} ${TIER}`;
const DAP_TARGET = `${TIER_TARGET} ${DAP}`;

const picked = (match: string) =>
  dialog.raised("pick").filter((request) => request.prompt.includes(match));

async function lenses(uri: vscode.Uri) {
  await vscode.workspace.openTextDocument(uri);
  for (let attempt = 0; attempt < 50; attempt++) {
    const found = await vscode.commands.executeCommand<vscode.CodeLens[]>(
      "vscode.executeCodeLensProvider",
      uri,
    );
    if (found?.length) {
      return found.map((lens) => ({
        title: lens.command?.title,
        command: lens.command?.command,
      }));
    }
    await settle();
  }
  assert.fail(`no code lenses for ${uri.fsPath}`);
}

describe("Choosing what a file runs on", () => {
  let restore: (() => Promise<void>) | undefined;

  const insightsFile = files.uri("target.q");
  const insightsSql = files.uri("target.sql");
  const kdbFile = files.uri("local.q");
  const replFile = files.uri("repl.q");
  const unassigned = files.uri("unassigned.q");
  const notebook = files.uri("cells.kxnb");

  before(async () => {
    await activate();
    await startKdb();
    await start();
    restore = keepSettings();

    for (const uri of [
      insightsFile,
      insightsSql,
      kdbFile,
      replFile,
      unassigned,
    ]) {
      files.write(uri.path.split("/").pop()!, "1+1\n");
    }
    files.write(
      "cells.kxnb",
      JSON.stringify({
        cells: [
          { kind: 2, languageId: "q", value: "1+1", outputs: [] },
          { kind: 2, languageId: "sql", value: "select from t", outputs: [] },
        ],
      }),
    );

    await assign("connectionMap", {
      [files.relative("target.q")]: CONNECTION,
      [files.relative("target.sql")]: CONNECTION,
      [files.relative("local.q")]: SERVER.serverAlias,
      [files.relative("repl.q")]: "REPL",
      [files.relative("cells.kxnb")]: CONNECTION,
    });
  });

  beforeEach(() => {
    dialog.clear();
    prompt.clear();
  });

  after(async () => {
    dialog.uninstall();
    prompt.clear();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    files.clear();
    await restore?.();
  });

  describe("the execution target", () => {
    it("offers the scratchpad, the assembly, its tiers and their processes", async () => {
      await focus(insightsFile);
      dialog.cancels("pick", TARGET);

      await vscode.commands.executeCommand("kdb.file.pickTarget");

      assert.deepStrictEqual(picked(TARGET)[0]?.items, [
        "scratchpad",
        ASSEMBLY,
        TIER_TARGET,
        DAP_TARGET,
      ]);
      assert.strictEqual(
        picked(TARGET)[0].prompt,
        `${TARGET} (${CONNECTION}) scratchpad`,
      );
    });

    it("runs the file on the tier picked", async () => {
      await focus(insightsFile);
      dialog.picks(TARGET, TIER_TARGET);

      await vscode.commands.executeCommand("kdb.file.pickTarget");

      await until(
        () => assigned("targetMap")[files.relative("target.q")] === TIER_TARGET,
        "the tier to be assigned",
      );
    });

    it("shows the target the file runs on as the one to change", async () => {
      await focus(insightsFile);
      dialog.cancels("pick", TARGET);

      await vscode.commands.executeCommand("kdb.file.pickTarget");

      assert.strictEqual(
        picked(TARGET)[0].prompt,
        `${TARGET} (${CONNECTION}) ${TIER_TARGET}`,
      );
      assert.strictEqual(
        assigned("targetMap")[files.relative("target.q")],
        TIER_TARGET,
      );
    });

    it("runs the file on a single process when one is picked", async () => {
      await focus(insightsFile);
      dialog.picks(TARGET, DAP_TARGET);

      await vscode.commands.executeCommand("kdb.file.pickTarget");

      await until(
        () => assigned("targetMap")[files.relative("target.q")] === DAP_TARGET,
        "the process to be assigned",
      );
    });

    it("goes back to the scratchpad when it is picked", async () => {
      await focus(insightsFile);
      dialog.picks(TARGET, "scratchpad");

      await vscode.commands.executeCommand("kdb.file.pickTarget");

      await until(
        () => assigned("targetMap")[files.relative("target.q")] === undefined,
        "the target to be cleared",
      );
    });

    it("offers only the default to a kdb+ connection", async () => {
      await focus(kdbFile);
      dialog.cancels("pick", TARGET);

      await vscode.commands.executeCommand("kdb.file.pickTarget");

      assert.deepStrictEqual(picked(TARGET)[0]?.items, ["default"]);
      assert.ok(
        picked(TARGET)[0].prompt.startsWith(`${TARGET} (${KDB})`),
        picked(TARGET)[0].prompt,
      );
    });

    it("offers nothing to a file that runs on the REPL", async () => {
      await focus(replFile);

      await vscode.commands.executeCommand("kdb.file.pickTarget");
      await settle();

      assert.deepStrictEqual(picked(TARGET), []);
    });
  });

  describe("the execution timeout", () => {
    const timeout = () => assigned("timeoutMap")[files.relative("target.q")];

    it("offers seconds, minutes, hours and clearing it", async () => {
      await focus(insightsFile);
      dialog.cancels("pick", UNIT);

      await vscode.commands.executeCommand("kdb.file.pickTimeout");

      assert.deepStrictEqual(picked(UNIT)[0]?.items, [
        "Seconds",
        "Minutes",
        "Hours",
        "Clear",
      ]);
    });

    it("keeps the timeout typed, in seconds", async () => {
      await focus(insightsFile);
      dialog.picks(UNIT, "Minutes");
      dialog.types("timeout value in minutes", "2");

      await vscode.commands.executeCommand("kdb.file.pickTimeout");

      await until(() => timeout() === 120, "a two minute timeout");
    });

    for (const [unit, value, refusal] of [
      ["Seconds", "-5", "Please enter a positive number"],
      ["Seconds", "soon", "Please enter a positive number"],
      ["Hours", "8", "Please enter a maximum of 7 hours"],
    ]) {
      it(`refuses ${value} ${unit.toLowerCase()}`, async () => {
        await focus(insightsFile);
        dialog.picks(UNIT, unit);
        dialog.types(`timeout value in ${unit.toLowerCase()}`, value);

        await vscode.commands.executeCommand("kdb.file.pickTimeout");

        assert.strictEqual(dialog.raised("input")[0]?.invalid, refusal);
        assert.strictEqual(timeout(), 120);
      });
    }

    it("leaves the timeout alone when a long one is not kept", async () => {
      await focus(insightsFile);
      dialog.picks(UNIT, "Hours");
      dialog.types("timeout value in hours", "1");
      prompt.answer("High timeout warning", "Cancel");

      await vscode.commands.executeCommand("kdb.file.pickTimeout");

      await prompt.untilRaised("High timeout warning");
      await settle();
      assert.strictEqual(timeout(), 120);
    });

    it("keeps a long timeout once it is confirmed", async () => {
      await focus(insightsFile);
      dialog.picks(UNIT, "Hours");
      dialog.types("timeout value in hours", "1");
      prompt.answer("High timeout warning", "Keep Timeout");

      await vscode.commands.executeCommand("kdb.file.pickTimeout");

      await until(() => timeout() === 3600, "a one hour timeout");
    });

    it("goes back to the default when it is cleared", async () => {
      await focus(insightsFile);
      dialog.picks(UNIT, "Clear");

      await vscode.commands.executeCommand("kdb.file.pickTimeout");

      await until(() => timeout() === undefined, "the timeout to be cleared");
    });
  });

  describe("a notebook cell", () => {
    let document: vscode.NotebookDocument;
    const cell = (index: number) => document.cellAt(index);

    before(async () => {
      document = await vscode.workspace.openNotebookDocument(notebook);
      await vscode.window.showNotebookDocument(document);
    });

    after(() => discardNotebook(document));

    it("runs on the tier picked for it, and only it", async () => {
      dialog.picks(TARGET, TIER_TARGET);

      await vscode.commands.executeCommand("kdb.file.pickTarget", cell(0));

      await until(
        () => cell(0).metadata.target === TIER_TARGET,
        "the cell to be given the tier",
      );
      assert.strictEqual(
        assigned("targetMap")[files.relative("cells.kxnb")],
        undefined,
      );
    });

    it("keeps its output in the variable named for it", async () => {
      dialog.types(VARIABLE, "kept.out");

      await vscode.commands.executeCommand("kdb.file.inputVariable", cell(0));

      await until(
        () => cell(0).metadata.variable === "kept.out",
        "the cell to be given the variable",
      );
      assert.strictEqual(cell(0).metadata.target, TIER_TARGET);
    });

    for (const [value, refusal] of [
      ["1st", "Variable name can't start with a number or underscore."],
      ["_hidden", "Variable name can't start with a number or underscore."],
      ["has space", "Variable name contains invalid characters."],
      [
        "x".repeat(33),
        "Variable name should be less than or equal to 32 characters.",
      ],
    ]) {
      it(`refuses ${value.length > 10 ? "a name over 32 characters" : value} as a variable`, async () => {
        dialog.types(VARIABLE, value);

        await vscode.commands.executeCommand("kdb.file.inputVariable", cell(0));

        assert.strictEqual(dialog.raised("input")[0]?.invalid, refusal);
        assert.strictEqual(cell(0).metadata.variable, "kept.out");
      });
    }

    it("offers the variable it already has to be changed", async () => {
      dialog.cancels("input", VARIABLE);

      await vscode.commands.executeCommand("kdb.file.inputVariable", cell(0));

      assert.strictEqual(dialog.raised("input")[0]?.options.value, "kept.out");
      assert.strictEqual(cell(0).metadata.variable, "kept.out");
    });

    it("drops the variable when it goes back to the scratchpad", async () => {
      dialog.picks(TARGET, "scratchpad");

      await vscode.commands.executeCommand("kdb.file.pickTarget", cell(0));

      await until(
        () =>
          cell(0).metadata.target === undefined &&
          cell(0).metadata.variable === undefined,
        "the cell to run on the scratchpad again",
      );
    });

    it("names a variable for a sql cell without a target", async () => {
      dialog.types(VARIABLE, "rows");

      await vscode.commands.executeCommand("kdb.file.inputVariable", cell(1));

      await until(
        () => cell(1).metadata.variable === "rows",
        "the sql cell to be given the variable",
      );
    });
  });

  describe("the code lenses", () => {
    it("names the connection and the target of an Insights file", async () => {
      await assign("targetMap", { [files.relative("target.q")]: TIER_TARGET });

      await until(
        () => assigned("targetMap")[files.relative("target.q")] === TIER_TARGET,
        "the target to be assigned",
      );
      assert.deepStrictEqual(await lenses(insightsFile), [
        { title: `Run on ${CONNECTION}`, command: "kdb.file.pickConnection" },
        { title: TIER_TARGET, command: "kdb.file.pickTarget" },
      ]);
    });

    it("names the scratchpad when an Insights file has no target", async () => {
      await assign("targetMap", { [files.relative("target.q")]: undefined });

      await until(
        () => assigned("targetMap")[files.relative("target.q")] === undefined,
        "the target to be cleared",
      );
      assert.deepStrictEqual(await lenses(insightsFile), [
        { title: `Run on ${CONNECTION}`, command: "kdb.file.pickConnection" },
        { title: "scratchpad", command: "kdb.file.pickTarget" },
      ]);
    });

    it("offers no target to an Insights sql file", async () => {
      assert.deepStrictEqual(await lenses(insightsSql), [
        { title: `Run on ${CONNECTION}`, command: "kdb.file.pickConnection" },
      ]);
    });

    it("offers no target to a kdb+ file", async () => {
      assert.deepStrictEqual(await lenses(kdbFile), [
        {
          title: `Run on ${SERVER.serverAlias}`,
          command: "kdb.file.pickConnection",
        },
      ]);
    });

    it("runs an unassigned file on the active target", async () => {
      assert.deepStrictEqual(await lenses(unassigned), [
        { title: "Run on active", command: "kdb.file.pickConnection" },
      ]);
    });
  });
});
