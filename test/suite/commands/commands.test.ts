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

import * as assert from "assert";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("Commands", () => {
  const commands = new Map();
  let palette: any;
  let keybindings: any;
  let pkg: any;

  before(() => {
    const config = JSON.parse(
      readFileSync(resolve(__dirname, "..", "..", "..", "..", "package.json"), {
        encoding: "utf8",
      }),
    );
    config.contributes.commands.forEach((cmd: any) =>
      commands.set(cmd.command, cmd.title),
    );
    palette = config.contributes.menus.commandPalette;
    keybindings = config.contributes.keybindings;
    pkg = config;
  });

  describe("Untrusted workspaces (KXI-75749)", () => {
    it("should be limited, not fully supported", () => {
      assert.strictEqual(
        pkg.capabilities.untrustedWorkspaces.supported,
        "limited",
      );
    });

    it("should ignore the workspace settings that name what to run", () => {
      const restricted: string[] =
        pkg.capabilities.untrustedWorkspaces.restrictedConfigurations;
      assert.ok(restricted.includes("kdb.qHomeDirectoryWorkspace"));
      for (const setting of restricted) {
        assert.ok(pkg.contributes.configuration.properties[setting], setting);
      }
    });

    it("should hide the commands that start q from a restricted workspace", () => {
      const menus = Object.values<any[]>(pkg.contributes.menus).flat();
      for (const command of [
        "kdb.repl.start",
        "kdb.repl.openFolder",
        "kdb.debugFile",
      ]) {
        const entries = menus.filter((entry) => entry.command === command);
        assert.ok(entries.length > 0, command);
        for (const entry of entries) {
          if (entry.when === "false") continue;
          assert.match(entry.when ?? "", /isWorkspaceTrusted/, command);
        }
      }
    });
  });

  describe("Command Palette", () => {
    it("should include all commands", () => {
      assert.strictEqual(palette.length, commands.size);
      for (const cmd of palette) {
        assert.ok(commands.get(cmd.command));
      }
    });
    it("should have certain always visible commands", () => {
      const visible = [
        "kdb.show.welcome",
        "kdb.install.kdbx",
        "kdb.connections.export.all",
        "kdb.connections.import",
        "kdb.scratchpad.create",
        "kdb.scratchpad.python.create",
        "kdb.scratchpad.sql.create",
        "kdb.connections.add",
        "kdb.createNotebook",
        "kdb.query.create",
        "kdb.query.convert",
      ];
      const shown = palette.filter((cmd: any) => cmd.when === "true");
      assert.strictEqual(shown.length, visible.length);
      for (let i = 0; i < visible.length; i++) {
        assert.strictEqual(visible[i], shown[i].command);
      }
    });
    it("should have certain visible commands depending on context", () => {
      const visible = [
        "kdb.file.pickConnection",
        "kdb.file.pickTarget",
        "kdb.file.populateScratchpad",
        "kdb.scratchpad.editor.reset",
        // Only in a trusted workspace: it runs the q the workspace points to.
        "kdb.repl.start",
        "kdb.execute.selectedQuery",
        "kdb.execute.fileQuery",
        "kdb.scratchpad.python.run",
        "kdb.scratchpad.python.run.file",
        "kdb.execute.block",
        "kdb.toggleParameterCache",
        "kdb.notebook.rowLimit",
        "kdb.notebook.rowLimitFrom.first",
        "kdb.debugFile",
      ];
      const shown = palette.filter(
        (cmd: any) => cmd.when !== "true" && cmd.when !== "false",
      );
      assert.strictEqual(shown.length, visible.length);
      for (let i = 0; i < visible.length; i++) {
        assert.strictEqual(visible[i], shown[i].command);
      }
    });
  });

  describe("Keybindings", () => {
    it("should have a valid command", () => {
      for (const cmd of keybindings) {
        assert.ok(commands.get(cmd.command));
      }
    });
    it("should exist for certain commands", () => {
      const bindings = [
        "kdb.execute.selectedQuery",
        "kdb.execute.selectedQuery",
        "kdb.execute.fileQuery",
        "kdb.scratchpad.python.run",
        "kdb.scratchpad.python.run.file",
        "kdb.scratchpad.editor.reset",
        "kdb.file.populateScratchpad",
        "kdb.execute.block",
        "kdb.toggleParameterCache",
        "kdb.file.pickTarget",
      ];
      assert.strictEqual(bindings.length, keybindings.length);
      for (let i = 0; i < bindings.length; i++) {
        assert.strictEqual(bindings[i], keybindings[i].command);
      }
    });
  });
});
