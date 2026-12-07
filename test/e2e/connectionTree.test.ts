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

import { activate, focus, scratch, settle, terminal, until } from "./utils";
import {
  CONNECTION as LOCAL,
  SERVER as LOCAL_SERVER,
  kdb as local,
  labelOf,
  start as startLocal,
} from "./utils/connection";
import * as dialog from "./utils/dialog";
import {
  CONNECTION as SHARED,
  browser,
  insights,
  instanceAt,
  PORT,
  start as startInsights,
} from "./utils/insights";
import * as prompt from "./utils/prompt";
import { FakeQ } from "./utils/qserver";
import { render, runOn, runUntil, treeItem } from "./utils/tree";

const VIEW = "kdb-servers";

const SERVER = {
  serverName: "127.0.0.1",
  serverPort: "25096",
  serverAlias: "TESTTREE",
  auth: false,
  tls: false,
  managed: false,
};

const RENAMED = { ...SERVER, serverAlias: "TESTTREE2" };
const INSTANCE = instanceAt(PORT, "TESTTREEIE");
const RENAMED_INSTANCE = { ...INSTANCE, alias: "TESTTREEIE2" };

const files = scratch("tree");

interface Declared {
  serverAlias?: string;
  alias?: string;
  auth?: boolean;
  tls?: boolean;
  serverPort?: string;
}

const declared = (setting: string) =>
  Object.values(
    vscode.workspace
      .getConfiguration()
      .get<{ [key: string]: Declared }>(setting) ?? {},
  );

const server = (alias: string) =>
  declared("kdb.servers").find((entry) => entry.serverAlias === alias);

const instance = (alias: string) =>
  declared("kdb.insightsEnterpriseConnections").find(
    (entry) => entry.alias === alias,
  );

const node = (label: string) => treeItem(VIEW, label);

const said = () =>
  prompt.notifications.map((notification) => notification.message).join(" | ");

const waitFor = (condition: () => boolean, what: string) =>
  until(condition, what).catch((error: Error) =>
    assert.fail(`${error.message}, after: ${said()}`),
  );

const tabs = () =>
  vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .map((tab) => tab.label);

describe("The connections tree", () => {
  const tree = new FakeQ();
  const saved: { [name: string]: unknown } = {};

  before(async () => {
    await activate();
    await startLocal();
    await startInsights();
    browser();
    for (const name of ["kdb.servers", "kdb.insightsEnterpriseConnections"]) {
      saved[name] = vscode.workspace
        .getConfiguration()
        .inspect(name)?.globalValue;
    }
    await tree.listen(Number(SERVER.serverPort));
    await vscode.commands.executeCommand("kdb.connections.add.kdb", SERVER, []);
    await until(() => !!server(SERVER.serverAlias), "TESTTREE to be added");
    await render(VIEW);
  });

  beforeEach(() => {
    prompt.clear();
    dialog.clear();
  });

  after(async () => {
    dialog.uninstall();
    prompt.clear();
    for (const label of [
      labelOf(SERVER),
      labelOf(RENAMED),
      INSTANCE.alias,
      RENAMED_INSTANCE.alias,
    ]) {
      await vscode.commands.executeCommand("kdb.connections.disconnect", label);
    }
    void tree.close();
    for (const [name, value] of Object.entries(saved)) {
      await vscode.workspace
        .getConfiguration()
        .update(name, value, vscode.ConfigurationTarget.Global);
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    files.clear();
  });

  describe("a kdb+ connection", () => {
    it("connects from its item", async () => {
      await runUntil(
        "kdb.connections.connect",
        node(labelOf(SERVER)),
        () => tree.connections > 0,
        "TESTTREE to be dialled",
      );

      await until(
        () =>
          tree.requests.some((request) => request.fn === ".vscode.getManifest"),
        "the TESTTREE handshake",
      );
      await until(() => !!terminal("KX TESTTREE"), "the TESTTREE console");
    });

    it("runs unassigned files on the connection made active", async () => {
      const file = files.write("active.q", '"ACTIVE_FROM_TREE"\n');

      for (const [label, target, other] of [
        [LOCAL, local, tree],
        [labelOf(SERVER), tree, local],
      ] as const) {
        await runOn("kdb.connections.setActive", node(label));
        await settle();
        await focus(file);
        target.clear();
        other.clear();

        await vscode.commands.executeCommand("kdb.execute.fileQuery");

        await until(
          () => target.queries().length > 0,
          `${label} to receive the file`,
        );
        assert.deepStrictEqual(other.queries(), [], `${label} was not used`);
      }
    });

    it("shows the contents of an item in the process", async () => {
      tree.clear();

      await vscode.commands.executeCommand(
        "kdb.connections.content.selectView",
        {
          label: "trade",
          connLabel: labelOf(SERVER),
          coreIcon: "p-tables",
        },
      );

      await until(
        () => tree.queries().some((request) => request.args?.code === "trade"),
        "trade to be asked for",
      );
    });

    it("refuses an item that belongs to no connection", async () => {
      await vscode.commands.executeCommand(
        "kdb.connections.content.selectView",
        {
          label: "trade",
        },
      );

      await prompt.untilRaised("Connection label not found");
    });

    it("leaves the connection anonymous when adding credentials is dismissed", async () => {
      dialog.cancels("input", "Username");

      await runOn("kdb.connections.addAuthentication", node(labelOf(SERVER)));
      await settle();

      assert.strictEqual(server(SERVER.serverAlias)?.auth, false);
    });

    it("introduces itself with the credentials added to it", async () => {
      dialog.types("Username", "e2e");
      dialog.types("Password", "secret");

      await runUntil(
        "kdb.connections.addAuthentication",
        node(labelOf(SERVER)),
        () => server(SERVER.serverAlias)?.auth === true,
        "TESTTREE to need credentials",
        () => dialog.raised("input").length > 0,
      );

      for (
        let attempt = 0;
        attempt < 5 && tree.handshakes.at(-1) !== "e2e:secret";
        attempt++
      ) {
        await vscode.commands.executeCommand(
          "kdb.connections.disconnect",
          labelOf(SERVER),
        );
        await render(VIEW);
        const dialled = tree.connections;
        await vscode.commands.executeCommand(
          "kdb.connections.connect.via.dialog",
          labelOf(SERVER),
        );
        await until(
          () => tree.connections > dialled,
          "TESTTREE to be dialled again",
        );
      }

      assert.strictEqual(tree.handshakes.at(-1), "e2e:secret");
    });

    it.skip("needs TLS once it is enabled", async () => {
      await runOn("kdb.connections.enableTLS", node(labelOf(SERVER)));

      await waitFor(
        () => server(SERVER.serverAlias)?.tls === true,
        "TESTTREE to need TLS",
      );
    });

    it("opens its edit window", async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");

      await runUntil(
        "kdb.connections.edit",
        node(labelOf(SERVER)),
        () => tabs().includes("Edit Connection"),
        "the edit window",
      );
    });

    it("refuses a new name that is already taken", async () => {
      await vscode.commands.executeCommand(
        "kdb.connections.edit.kdb",
        { ...SERVER, serverAlias: LOCAL_SERVER.serverAlias },
        SERVER.serverAlias,
        false,
        [],
      );

      await prompt.untilRaised("Connection Name is already in use");
      assert.ok(server(SERVER.serverAlias));
    });

    it("takes the name it is given", async () => {
      await vscode.commands.executeCommand(
        "kdb.connections.edit.kdb",
        RENAMED,
        SERVER.serverAlias,
        false,
        [],
      );

      await until(
        () => !!server(RENAMED.serverAlias),
        "TESTTREE to be renamed",
      );
      assert.strictEqual(server(SERVER.serverAlias), undefined);
      assert.strictEqual(server(RENAMED.serverAlias)?.tls, false);
    });

    it.skip("offers to connect again under the name it was given", async () => {
      await runUntil(
        "kdb.connections.connect",
        node(labelOf(RENAMED)),
        () => !!terminal("KX TESTTREE2"),
        "the TESTTREE2 console",
      );
      prompt.answer("You are no longer connected", "Connect", 500);
      const dialled = tree.connections;

      await vscode.commands.executeCommand(
        "kdb.connections.edit.kdb",
        RENAMED,
        RENAMED.serverAlias,
        false,
        [],
      );

      await prompt.untilRaised("You are no longer connected");
      await waitFor(
        () => tree.connections > dialled,
        "TESTTREE2 to be dialled again",
      );
      await until(() => !!terminal("KX TESTTREE2"), "the TESTTREE2 console");
    });

    it("stays when its removal is cancelled", async () => {
      prompt.answer("You are going to remove", "Cancel");

      await runOn("kdb.connections.remove.kdb", node(labelOf(RENAMED)));

      await prompt.untilRaised(`You are going to remove ${labelOf(RENAMED)}`);
      await settle();
      assert.ok(server(RENAMED.serverAlias));
    });

    it("is disconnected and forgotten when it is removed", async () => {
      prompt.answer("You are going to remove", "Proceed");

      await runOn("kdb.connections.remove.kdb", node(labelOf(RENAMED)));

      await until(
        () => !server(RENAMED.serverAlias),
        "TESTTREE2 to be removed",
      );
      await until(
        () => !terminal("KX TESTTREE2"),
        "the TESTTREE2 console to close",
      );
    });
  });

  describe("an Insights connection", () => {
    before(async () => {
      await vscode.commands.executeCommand(
        "kdb.connections.add.insights",
        INSTANCE,
        [],
      );
      await until(() => !!instance(INSTANCE.alias), "TESTTREEIE to be added");
      await render(VIEW);
    });

    it("connects from its item", async () => {
      await runUntil(
        "kdb.connections.connect",
        node(INSTANCE.alias),
        () => !!terminal(`KX ${INSTANCE.alias}`),
        "the TESTTREEIE console",
      );
    });

    it("asks for its meta again when it is refreshed", async () => {
      insights.clear();

      await runUntil(
        "kdb.connections.refresh.meta",
        node(INSTANCE.alias),
        () => insights.calls("/meta").length > 0,
        "the meta to be asked for again",
      );
    });

    it("asks every connection for its meta again when none is given", async () => {
      insights.clear();

      await vscode.commands.executeCommand("kdb.connections.refresh.meta");

      await until(
        () => insights.calls("/meta").length >= 2,
        `the meta of ${SHARED} and ${INSTANCE.alias} to be asked for again`,
      );
    });

    it("opens its edit window", async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");

      await runUntil(
        "kdb.connections.edit",
        node(INSTANCE.alias),
        () => tabs().includes("Edit Connection"),
        "the edit window",
      );
    });

    it("refuses an address that is not https", async () => {
      await vscode.commands.executeCommand(
        "kdb.connections.edit.insights",
        { ...INSTANCE, server: `http://localhost:${PORT}/` },
        INSTANCE.alias,
        [],
      );

      await prompt.untilRaised("require a secure https:// URL");
      assert.strictEqual(instance(INSTANCE.alias)?.alias, INSTANCE.alias);
    });

    it("offers to connect again under the name it was given", async () => {
      prompt.answer("You are no longer connected", "Connect", 500);

      await vscode.commands.executeCommand(
        "kdb.connections.edit.insights",
        RENAMED_INSTANCE,
        INSTANCE.alias,
        [],
      );

      await until(
        () => !!instance(RENAMED_INSTANCE.alias),
        "TESTTREEIE to be renamed",
      );
      assert.strictEqual(instance(INSTANCE.alias), undefined);
      await waitFor(
        () => !!terminal(`KX ${RENAMED_INSTANCE.alias}`),
        "the TESTTREEIE2 console",
      );
    });

    describe("removed while it is connected", () => {
      const SPARE = { ...SERVER, serverAlias: "TESTTREESPARE" };
      const QUERY = '"STILL_CONNECTED"';

      before(async () => {
        await vscode.commands.executeCommand(
          "kdb.connections.add.kdb",
          SPARE,
          [],
        );
        await until(
          () => !!server(SPARE.serverAlias),
          "TESTTREESPARE to be added",
        );
        for (
          let attempt = 0;
          attempt < 20 && !terminal(`KX ${SPARE.serverAlias}`);
          attempt++
        ) {
          await render(VIEW);
          await vscode.commands.executeCommand(
            "kdb.connections.connect.via.dialog",
            labelOf(SPARE),
          );
          await settle();
        }
        await until(
          () => !!terminal(`KX ${SPARE.serverAlias}`),
          "the TESTTREESPARE console",
        );
      });

      it("is disconnected and forgotten", async () => {
        prompt.answer("You are going to remove", "Proceed");

        await runUntil(
          "kdb.connections.remove.insights",
          node(RENAMED_INSTANCE.alias),
          () => !instance(RENAMED_INSTANCE.alias),
          "TESTTREEIE2 to be removed",
          () => prompt.raised("You are going to remove").length > 0,
        );
        await until(
          () => !terminal(`KX ${RENAMED_INSTANCE.alias}`),
          "the TESTTREEIE2 console to close",
        );
        assert.ok(instance(SHARED), `${SHARED} was removed with it`);
      });

      it.skip("leaves the connection made after it connected", async () => {
        tree.clear();

        await vscode.commands.executeCommand("kdb.queryHistory.rerun", {
          details: {
            executorName: "tree.q",
            connectionName: labelOf(SPARE),
            connectionType: 1,
            query: QUERY,
            time: new Date().toISOString(),
            success: true,
            language: "q",
          },
        });

        await waitFor(
          () => tree.queries().some((request) => request.args?.code === QUERY),
          "TESTTREESPARE to run the query",
        );
      });
    });
  });
});
