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
  completions,
  keepSettings,
  scratch,
  settle,
  until,
  waitForLanguageServer,
  WORKSPACE,
} from "./utils";

const files = scratch("refactor");
const CONNECTION = "TESTREFACTOR";
const MODULES = path.join(WORKSPACE, "mod");
const MODULE = path.join(MODULES, "e2emod.q");

const SOURCES: { [name: string]: string } = {
  "a.q": ".e2e.shared:{x+1}\n.e2e.shared[1]\n",
  "b.q": ".e2e.shared[2]\n",
  "c.q": ".e2e.shared[3]\n",
  "locals.q": "f:{[x] y:x+1; y*2}\ng:{y:3; y}\n",
  "uses.q": "m:use`e2emod\nm.f[1]\nm.\n",
};

async function document(name: string) {
  return vscode.workspace.openTextDocument(files.uri(name));
}

async function at(name: string, text: string, occurrence = 0, into = 1) {
  const opened = await document(name);
  const source = opened.getText();
  let offset = -1;
  for (let found = 0; found <= occurrence; found++) {
    offset = source.indexOf(text, offset + 1);
    assert.notStrictEqual(offset, -1, `${name} has no ${text} #${occurrence}`);
  }
  return opened.positionAt(offset + into);
}

async function rename(name: string, position: vscode.Position, to: string) {
  const edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit>(
    "vscode.executeDocumentRenameProvider",
    files.uri(name),
    position,
    to,
  );
  return Object.fromEntries(
    (edit?.entries() ?? [])
      .filter(([, edits]) => edits.length > 0)
      .map(([uri, edits]) => [
        path.basename(uri.fsPath),
        edits.map((change) => ({
          line: change.range.start.line,
          character: change.range.start.character,
          text: change.newText,
        })),
      ]),
  );
}

const config = () => vscode.workspace.getConfiguration("kdb");

describe("Refactoring q", () => {
  let restore: (() => Promise<void>) | undefined;

  before(async () => {
    await activate();
    restore = keepSettings();
    files.clear();
    for (const [name, content] of Object.entries(SOURCES)) {
      files.write(name, content);
    }
    fs.mkdirSync(MODULES, { recursive: true });
    fs.writeFileSync(MODULE, "f:{x+1}\ng:{x*2}\nh:42\nexport:([f;g])\n");
    await assign("connectionMap", {
      [files.relative("a.q")]: CONNECTION,
      [files.relative("b.q")]: CONNECTION,
      [files.relative("c.q")]: "TESTELSEWHERE",
    });
    await vscode.window.showTextDocument(await document("a.q"));
    await waitForLanguageServer(files.uri("a.q"));
  });

  after(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await config().update(
      "refactoring",
      undefined,
      vscode.ConfigurationTarget.Workspace,
    );
    files.clear();
    fs.rmSync(MODULES, { recursive: true, force: true });
    await restore?.();
  });

  describe("renaming", () => {
    it("renames a global in every file that runs on the same connection", async () => {
      assert.deepStrictEqual(
        await rename("a.q", await at("a.q", ".e2e.shared"), ".e2e.common"),
        {
          "a.q": [
            { line: 0, character: 0, text: ".e2e.common" },
            { line: 1, character: 0, text: ".e2e.common" },
          ],
          "b.q": [{ line: 0, character: 0, text: ".e2e.common" }],
        },
      );
    });

    it("renames only in the open files when refactoring is set to the window", async () => {
      await config().update(
        "refactoring",
        "Window",
        vscode.ConfigurationTarget.Workspace,
      );
      await until(
        () => config().get("refactoring") === "Window",
        "refactoring to be set to the window",
      );
      await document("c.q");

      const renamed = await rename(
        "a.q",
        await at("a.q", ".e2e.shared"),
        ".e2e.common",
      );

      assert.deepStrictEqual(Object.keys(renamed).sort(), ["a.q", "c.q"]);
      await config().update(
        "refactoring",
        undefined,
        vscode.ConfigurationTarget.Workspace,
      );
    });

    it("renames a local only inside the lambda it belongs to", async () => {
      assert.deepStrictEqual(
        await rename("locals.q", await at("locals.q", "y:x"), "z"),
        {
          "locals.q": [
            { line: 0, character: 7, text: "z" },
            { line: 0, character: 14, text: "z" },
          ],
        },
      );
    });
  });

  describe("highlighting", () => {
    it("marks the parameters and locals of a lambda and nothing global", async () => {
      const opened = await document("locals.q");
      const legend =
        await vscode.commands.executeCommand<vscode.SemanticTokensLegend>(
          "vscode.provideDocumentSemanticTokensLegend",
          opened.uri,
        );
      const tokens =
        await vscode.commands.executeCommand<vscode.SemanticTokens>(
          "vscode.provideDocumentSemanticTokens",
          opened.uri,
        );

      const marked: string[] = [];
      let line = 0;
      let character = 0;
      for (let index = 0; index < tokens.data.length; index += 5) {
        const [deltaLine, deltaStart, length, type, modifiers] =
          tokens.data.slice(index, index + 5);
        line += deltaLine;
        character = deltaLine ? deltaStart : character + deltaStart;
        const text = opened
          .lineAt(line)
          .text.slice(character, character + length);
        const kinds = legend.tokenModifiers.filter(
          (_, bit) => modifiers & (1 << bit),
        );
        marked.push(
          `${line}:${character}:${text}:${legend.tokenTypes[type]}:${kinds}`,
        );
      }

      assert.deepStrictEqual(marked, [
        "0:4:x:variable:declaration,readonly",
        "0:7:y:variable:declaration,readonly",
        "0:9:x:variable:declaration,readonly",
        "0:14:y:variable:declaration,readonly",
        "1:3:y:variable:declaration,readonly",
        "1:8:y:variable:declaration,readonly",
      ]);
    });
  });

  describe("modules", () => {
    it("offers the members a module exports under its alias", async () => {
      const opened = await document("uses.q");
      const position = new vscode.Position(2, 2);
      let offered: string[] = [];
      for (
        let attempt = 0;
        attempt < 50 && !offered.includes("m.f");
        attempt++
      ) {
        offered = await completions(opened.uri, position);
        await settle();
      }

      assert.ok(offered.includes("m.f"), `m.f is missing from ${offered}`);
      assert.ok(offered.includes("m.g"), `m.g is missing from ${offered}`);
    });

    it("goes from a member of a module to where the module defines it", async () => {
      const locations = await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeDefinitionProvider",
        files.uri("uses.q"),
        await at("uses.q", "m.f", 0, 2),
      );

      assert.deepStrictEqual(
        locations.map((location) => [
          location.uri.fsPath,
          location.range.start.line,
        ]),
        [[MODULE, 0]],
      );
    });
  });

  describe("a file changed on disk", () => {
    it.skip("is read again once it is opened", async () => {
      await rename("a.q", await at("a.q", ".e2e.shared"), ".e2e.common");
      files.write("b.q", ".e2e.shared[2]\n.e2e.fresh:1\n");
      const opened = await document("b.q");

      let names: string[] = [];
      for (
        let attempt = 0;
        attempt < 20 && !names.includes(".e2e.fresh");
        attempt++
      ) {
        const symbols = await vscode.commands.executeCommand<
          vscode.DocumentSymbol[]
        >("vscode.executeDocumentSymbolProvider", opened.uri);
        names = (symbols ?? []).map((symbol) => symbol.name);
        await settle();
      }

      assert.ok(
        names.includes(".e2e.fresh"),
        `b.q is still read as it was: [${names}]`,
      );
    });
  });
});
