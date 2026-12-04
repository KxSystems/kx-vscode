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
import * as vscode from "vscode";

import {
  activate,
  assign,
  assigned,
  keepSettings,
  scratch,
  until,
} from "./utils";
import { ASSEMBLY, TIER } from "./utils/fixtures";
import { CONNECTION, start } from "./utils/insights";
import * as prompt from "./utils/prompt";

const files = scratch("convert");

interface Param {
  name: string;
  value?: unknown;
}

interface Converted {
  version: number;
  query: { name: string; params: Param[] };
}

const datasource = (selectedType: string, parts: object) => ({
  name: `e2e ${selectedType}`,
  insightsNode: CONNECTION,
  dataSource: {
    selectedType,
    api: { selectedApi: "getData", table: "" },
    qsql: { selectedTarget: "", query: "" },
    sql: { query: "" },
    ...parts,
  },
});

const SQL = datasource("SQL", { sql: { query: "select * from trade" } });

const QSQL = datasource("QSQL", {
  qsql: { selectedTarget: `${ASSEMBLY} ${TIER}`, query: "select from trade" },
});

const API = datasource("API", {
  api: {
    selectedApi: "getData",
    table: "trade",
    startTS: "2026-07-03T09:30",
    endTS: "2026-07-03T16:00",
  },
});

const UDA = datasource("UDA", {
  uda: {
    name: ".insightsUda.tableAPI",
    description: "Example UDA for using just a table parameter",
    params: [{ name: "table", type: -11, isReq: true, value: "trade" }],
  },
});

const read = (name: string) =>
  JSON.parse(fs.readFileSync(files.uri(name).fsPath, "utf8")) as Converted;

const valueOf = (file: Converted, name: string) =>
  file.query.params.find((param) => param.name === name)?.value;

const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs);

const queryEditorOn = (name: string) =>
  tabs().some(
    (tab) =>
      tab.isActive &&
      tab.input instanceof vscode.TabInputCustom &&
      tab.input.viewType === "kdb.queryEditor" &&
      tab.input.uri.fsPath === files.uri(name).fsPath,
  );

async function open(name: string) {
  await vscode.commands.executeCommand("vscode.open", files.uri(name));
}

describe("Datasources", () => {
  let restore: (() => Promise<void>) | undefined;

  before(async () => {
    await activate();
    await start();
    restore = keepSettings();
    files.clear();
    files.write("sql.kdb.json", JSON.stringify(SQL));
    files.write("qsql.kdb.json", JSON.stringify(QSQL));
    files.write("api.kdb.json", JSON.stringify(API));
    files.write("uda.kdb.json", JSON.stringify(UDA));
    files.write("broken.kdb.json", "{ not json");
  });

  beforeEach(async () => {
    prompt.clear();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  after(async () => {
    prompt.clear();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    files.clear();
    await restore?.();
  });

  describe("opening one", () => {
    it("converts it to a query and opens that in the query editor", async () => {
      await open("sql.kdb.json");

      await until(() => queryEditorOn("sql.kxquery"), "the converted query");
      await prompt.untilRaised("sql.kdb.json was converted to sql.kxquery.");
      const converted = read("sql.kxquery");
      assert.strictEqual(converted.version, 1);
      assert.strictEqual(converted.query.name, "SQL");
      assert.strictEqual(valueOf(converted, "query"), "select * from trade");
      assert.ok(
        fs.existsSync(files.uri("sql.kdb.json").fsPath),
        "the datasource was not left where it was",
      );
    });

    it("keeps the connection and the target the datasource had", async () => {
      await assign("connectionMap", {
        [files.relative("qsql.kdb.json")]: CONNECTION,
      });
      await assign("targetMap", {
        [files.relative("qsql.kdb.json")]: `${ASSEMBLY} ${TIER}`,
      });

      await open("qsql.kdb.json");

      await until(() => queryEditorOn("qsql.kxquery"), "the converted query");
      const converted = read("qsql.kxquery");
      assert.strictEqual(converted.query.name, "qSQL");
      assert.strictEqual(valueOf(converted, "target"), `${ASSEMBLY} ${TIER}`);
      assert.strictEqual(valueOf(converted, "query"), "select from trade");
      assert.strictEqual(
        assigned("connectionMap")[files.relative("qsql.kxquery")],
        CONNECTION,
      );
      assert.strictEqual(
        assigned("targetMap")[files.relative("qsql.kxquery")],
        `${ASSEMBLY} ${TIER}`,
      );
    });

    it("opens the query it was converted to rather than converting it again", async () => {
      const edited = { ...read("sql.kxquery"), edited: true };
      fs.writeFileSync(files.uri("sql.kxquery").fsPath, JSON.stringify(edited));

      await open("sql.kdb.json");

      await until(
        () => queryEditorOn("sql.kxquery"),
        "the query already there",
      );
      await prompt.untilRaised(
        "sql.kdb.json was already converted, opening sql.kxquery.",
      );
      assert.deepStrictEqual(read("sql.kxquery"), edited);
    });

    it("says it cannot convert a datasource that is not JSON", async () => {
      await open("broken.kdb.json");

      await prompt.untilRaised("broken.kdb.json could not be converted");
      assert.strictEqual(
        prompt.raised("could not be converted")[0].kind,
        "warning",
      );
      assert.ok(prompt.raised("is not valid JSON.").length > 0);
      assert.ok(!fs.existsSync(files.uri("broken.kxquery").fsPath));
    });
  });

  describe("Convert datasources to queries", () => {
    it("converts every datasource left", async () => {
      await vscode.commands.executeCommand("kdb.query.convert");

      await prompt.untilRaised("Converted 2 files.");
      const api = read("api.kxquery");
      assert.strictEqual(api.query.name, ".kxi.getData");
      assert.strictEqual(valueOf(api, "table"), "trade");
      assert.ok(valueOf(api, "startTS"), "the start of the range was dropped");
      assert.ok(valueOf(api, "endTS"), "the end of the range was dropped");
      const uda = read("uda.kxquery");
      assert.strictEqual(uda.query.name, ".insightsUda.tableAPI");
      assert.strictEqual(valueOf(uda, "table"), "trade");
    });

    it("says when there is nothing left to convert", async () => {
      await vscode.commands.executeCommand("kdb.query.convert");

      await prompt.untilRaised("Nothing left to convert.");
    });
  });
});
