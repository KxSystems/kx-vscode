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

import { activate, settle, until } from "./utils";
import * as dialog from "./utils/dialog";
import * as prompt from "./utils/prompt";

interface Label {
  name: string;
  color: { name: string; colorHex: string };
}

interface LabelMap {
  labelName: string;
  connections: string[];
}

const LABELS = "kdb.connectionLabels";
const MAP = "kdb.labelsConnectionMap";
const SERVERS = "kdb.servers";

const global = <T>(name: string) =>
  vscode.workspace.getConfiguration().inspect<T>(name)?.globalValue;

const labels = () =>
  (global<Label[]>(LABELS) ?? []).filter((label) =>
    label.name.startsWith("e2e-"),
  );

const named = (name: string) => labels().find((label) => label.name === name);

const mapped = (name: string) =>
  (global<LabelMap[]>(MAP) ?? []).find((entry) => entry.labelName === name)
    ?.connections;

const node = (name: string, color = named(name)?.color.name ?? "White") => ({
  label: name,
  source: { name, color: { name: color } },
});

const LABELLED = {
  serverName: "127.0.0.1",
  serverPort: "25097",
  serverAlias: "E2ELABELLED",
  auth: false,
  tls: false,
  managed: false,
};

const add = (name: string, color: string) =>
  vscode.commands.executeCommand("kdb.connections.labels.add", name, color);

describe("Connection labels", () => {
  const saved: { [name: string]: unknown } = {};

  before(async () => {
    await activate();
    for (const name of [LABELS, MAP, SERVERS]) {
      saved[name] = global(name);
    }
  });

  beforeEach(() => {
    prompt.clear();
    dialog.clear();
  });

  after(async () => {
    dialog.uninstall();
    prompt.clear();
    for (const name of [LABELS, MAP, SERVERS]) {
      await vscode.workspace
        .getConfiguration()
        .update(name, saved[name], vscode.ConfigurationTarget.Global);
    }
  });

  describe("creating", () => {
    it("creates a label in the color it is given", async () => {
      await add("e2e-alpha", "Blue");

      await until(() => !!named("e2e-alpha"), "e2e-alpha to be created");
      assert.deepStrictEqual(named("e2e-alpha")?.color, {
        name: "Blue",
        colorHex: "#2371C8",
      });
    });

    it("takes the color whatever its case", async () => {
      await add("e2e-beta", "green");

      await until(() => !!named("e2e-beta"), "e2e-beta to be created");
      assert.strictEqual(named("e2e-beta")?.color.name, "Green");
    });

    it("keeps the labels in name order", async () => {
      await add("e2e-aardvark", "Red");

      await until(() => !!named("e2e-aardvark"), "e2e-aardvark to be created");
      assert.deepStrictEqual(
        labels().map((label) => label.name),
        ["e2e-aardvark", "e2e-alpha", "e2e-beta"],
      );
    });

    for (const [name, color, refusal] of [
      ["", "Red", "Label name can't be empty."],
      ["e2e-alpha", "Red", "Label with this name already exists."],
      ["e2e-gamma", "Purple", "No Color selected for the label."],
    ]) {
      it(`refuses ${name ? `${name} in ${color}` : "a label without a name"}`, async () => {
        await add(name, color);

        await prompt.untilRaised(refusal);
        assert.strictEqual(prompt.raised(refusal)[0].kind, "error");
        assert.strictEqual(named("e2e-gamma"), undefined);
        assert.strictEqual(named("e2e-alpha")?.color.name, "Blue");
      });
    }
  });

  describe("with a connection under it", () => {
    it("files a connection under the labels it is added with", async () => {
      await vscode.commands.executeCommand(
        "kdb.connections.add.kdb",
        LABELLED,
        ["e2e-alpha"],
      );

      await until(
        () => mapped("e2e-alpha")?.includes(LABELLED.serverAlias) === true,
        `${LABELLED.serverAlias} to be filed under e2e-alpha`,
      );
    });

    it("renames a label and keeps its connections under it", async () => {
      dialog.types("Enter label name", "e2e-renamed");

      await vscode.commands.executeCommand(
        "kdb.connections.labels.rename",
        node("e2e-alpha"),
      );

      await until(() => !!named("e2e-renamed"), "e2e-alpha to be renamed");
      assert.strictEqual(dialog.raised("input")[0].options.value, "e2e-alpha");
      assert.strictEqual(named("e2e-alpha"), undefined);
      assert.strictEqual(named("e2e-renamed")?.color.name, "Blue");
      await until(
        () => mapped("e2e-renamed")?.includes(LABELLED.serverAlias) === true,
        "the connection to follow the label",
      );
      assert.strictEqual(mapped("e2e-alpha"), undefined);
    });

    it("refuses to rename a label onto one that exists", async () => {
      dialog.types("Enter label name", "e2e-beta");

      await vscode.commands.executeCommand(
        "kdb.connections.labels.rename",
        node("e2e-renamed"),
      );

      await prompt.untilRaised("Label with this name already exists.");
      assert.ok(named("e2e-renamed"));
      assert.strictEqual(named("e2e-beta")?.color.name, "Green");
    });

    it("leaves a label alone when the rename is dismissed", async () => {
      dialog.cancels("input", "Enter label name");

      await vscode.commands.executeCommand(
        "kdb.connections.labels.rename",
        node("e2e-renamed"),
      );
      await settle();

      assert.ok(named("e2e-renamed"));
    });

    it("offers every color, starting from the one it has", async () => {
      dialog.cancels("pick", "Select label color");

      await vscode.commands.executeCommand(
        "kdb.connections.labels.edit",
        node("e2e-renamed"),
      );

      const [request] = dialog.raised("pick");
      assert.deepStrictEqual(request.items, [
        "White",
        "Red",
        "Green",
        "Yellow",
        "Blue",
        "Magenta",
        "Cyan",
      ]);
      assert.strictEqual(request.options.placeHolder, "Blue");
      assert.strictEqual(named("e2e-renamed")?.color.name, "Blue");
    });

    it("changes a label to the color picked", async () => {
      dialog.picks("Select label color", "Magenta");

      await vscode.commands.executeCommand(
        "kdb.connections.labels.edit",
        node("e2e-renamed"),
      );

      await until(
        () => named("e2e-renamed")?.color.name === "Magenta",
        "e2e-renamed to turn magenta",
      );
      assert.strictEqual(named("e2e-renamed")?.color.colorHex, "#BC3FBC");
    });

    it("deletes a label", async () => {
      await vscode.commands.executeCommand(
        "kdb.connections.labels.delete",
        node("e2e-renamed"),
      );

      await until(() => !named("e2e-renamed"), "e2e-renamed to be deleted");
      assert.deepStrictEqual(
        labels().map((label) => label.name),
        ["e2e-aardvark", "e2e-beta"],
      );
    });

    it("forgets what was under a deleted label once the tree catches up", async () => {
      await vscode.commands.executeCommand("kdb-servers.focus");
      await vscode.commands.executeCommand(
        "kdb.connections.refresh.serverObjects",
      );

      await until(
        () => mapped("e2e-renamed") === undefined,
        "the deleted label's connections to be forgotten",
      );
    });
  });
});
