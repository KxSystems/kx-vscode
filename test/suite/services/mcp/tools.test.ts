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

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as assert from "assert";
import * as sinon from "sinon";
import * as vscode from "vscode";

import { fakeContext } from "./fakeContext";
import { LocalConnection } from "../../../../src/classes/localConnection";
import * as dataExplorerCommand from "../../../../src/commands/dataExplorerCommand";
import { ext } from "../../../../src/extensionVariables";
import {
  ExplorerState,
  ExplorerTable,
  ExplorerViewState,
} from "../../../../src/models/dataExplorer";
import { queryConstants } from "../../../../src/models/queryResult";
import { DataExplorerPanel } from "../../../../src/panels/dataExplorer";
import {
  InsightsNode,
  KdbNode,
} from "../../../../src/services/kdbTreeProvider";
import * as mcpAccess from "../../../../src/services/mcp/mcpAccess";
import { setMcpAccess } from "../../../../src/services/mcp/mcpAccess";
import { registerTools } from "../../../../src/services/mcp/tools";
import * as loggers from "../../../../src/utils/loggers";
import * as notifications from "../../../../src/utils/notifications";

type ToolResult = {
  content: { type: string; text: string }[];
  isError?: boolean;
};
type Handler = (args: Record<string, unknown>) => Promise<ToolResult>;

const SERVER_DETAILS = {
  serverAlias: "",
  serverName: "127.0.0.1",
  serverPort: "5001",
  tls: false,
  auth: false,
  managed: false,
};

// KdbNode appends [host:port] to its label, and that label is the name MCP
// clients use, so tests name connections the same way
function nodeName(label: string): string {
  return `${label}[${SERVER_DETAILS.serverName}:${SERVER_DETAILS.serverPort}]`;
}

// Captures the handlers registerTools() gives the server
function captureTools(): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  const server = {
    registerTool: (name: string, _config: unknown, handler: Handler) =>
      handlers.set(name, handler),
  };
  registerTools(server as unknown as McpServer, "test-workspace");
  return handlers;
}

// A local connection that is connected in this window, or not
function addLocal(label: string, connected: boolean): LocalConnection {
  const node = new KdbNode(
    [],
    label,
    SERVER_DETAILS,
    vscode.TreeItemCollapsibleState.None,
  );
  ext.connectionsList.push(node);
  const conn = new LocalConnection("127.0.0.1:5001", node.label, []);
  conn.connected = connected;
  ext.connectedConnectionList.push(conn);
  return conn;
}

function addInsightsNodeNamed(label: string): void {
  ext.connectionsList.push(
    new InsightsNode(
      [],
      label,
      { alias: label, server: "insights", auth: false },
      vscode.TreeItemCollapsibleState.None,
    ),
  );
}

describe("MCP tools", () => {
  let tools: Map<string, Handler>;

  beforeEach(() => {
    ext.context = fakeContext();
    // Calls are logged; other test files usually create this first
    ext.outputChannel ??= vscode.window.createOutputChannel("kdb", {
      log: true,
    });
    ext.connectionsList.length = 0;
    ext.connectedConnectionList.length = 0;
    tools = captureTools();
  });

  afterEach(() => {
    sinon.restore();
  });

  function runQ(connection: string, code: string): Promise<ToolResult> {
    return tools.get("run_q")!({ connection, code });
  }

  describe("list_connections", () => {
    it("lists only allowed connections that are connected", async () => {
      addLocal("local-q", true);
      addLocal("off", true);
      addLocal("sleeping", false);
      await setMcpAccess(nodeName("local-q"), true);
      await setMcpAccess(nodeName("sleeping"), true);

      const result = await tools.get("list_connections")!({});
      const body = JSON.parse(result.content[0].text);

      assert.deepStrictEqual(body.connections, [{ name: nodeName("local-q") }]);
      assert.strictEqual(body.workspace, "test-workspace");
    });

    it("adds a hint when no connection is listed", async () => {
      addLocal("sleeping", false);
      await setMcpAccess(nodeName("sleeping"), true);

      const result = await tools.get("list_connections")!({});
      const body = JSON.parse(result.content[0].text);

      assert.deepStrictEqual(body.connections, []);
      assert.match(
        body.hint,
        /connected in VS Code, and has MCP access allowed/,
      );
    });

    it("gives no hint when a connection is listed", async () => {
      addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);

      const result = await tools.get("list_connections")!({});

      assert.strictEqual(JSON.parse(result.content[0].text).hint, undefined);
    });

    it("leaves out a label that an Insights connection shares", async () => {
      addLocal("shared", true);
      addInsightsNodeNamed(nodeName("shared"));
      await setMcpAccess(nodeName("shared"), true);

      const result = await tools.get("list_connections")!({});

      assert.deepStrictEqual(
        JSON.parse(result.content[0].text).connections,
        [],
      );
    });
  });

  describe("run_q refusals", () => {
    it("refuses a connection that does not exist", async () => {
      const result = await runQ("nope", "1+1");

      assert.strictEqual(result.isError, true);
      assert.match(result.content[0].text, /No connection named 'nope'/);
    });

    it("refuses a connection that is not allowed", async () => {
      const conn = addLocal("local-q", true);
      const execute = sinon.stub(conn, "executeQuery").resolves("42");

      const result = await runQ(nodeName("local-q"), "1+1");

      assert.strictEqual(result.isError, true);
      assert.match(result.content[0].text, /not allowed for MCP/);
      assert.strictEqual(execute.called, false);
    });

    it("refuses an allowed connection that is not connected", async () => {
      addLocal("local-q", false);
      await setMcpAccess(nodeName("local-q"), true);

      const result = await runQ(nodeName("local-q"), "1+1");

      assert.match(result.content[0].text, /isn't connected/);
    });

    // A process that drops is taken out of the connected list, as
    // disconnectBehaviour does, rather than left with connected = false. The
    // answer should say the process may have stopped, not that the server is down.
    it("says the process may have stopped, not the server, once a dropped connection is gone", async () => {
      addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      ext.connectedConnectionList.length = 0;

      const result = await runQ(nodeName("local-q"), "1+1");

      assert.strictEqual(result.isError, true);
      assert.match(result.content[0].text, /q process may have stopped/);
      assert.doesNotMatch(result.content[0].text, /server/i);
    });

    it("refuses a label that an Insights connection shares", async () => {
      const conn = addLocal("local-q", true);
      addInsightsNodeNamed(nodeName("local-q"));
      await setMcpAccess(nodeName("local-q"), true);
      const execute = sinon.stub(conn, "executeQuery").resolves("42");

      const result = await runQ(nodeName("local-q"), "1+1");

      assert.match(
        result.content[0].text,
        /Insights connections aren't supported/,
      );
      assert.strictEqual(execute.called, false);
    });
  });

  describe("run_q", () => {
    it("runs the query without a trailing semicolon", async () => {
      const conn = addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      const execute = sinon.stub(conn, "executeQuery").resolves("42");

      const result = await runQ(nodeName("local-q"), "1+1;");

      assert.strictEqual(execute.firstCall.args[0], "1+1");
      assert.strictEqual(result.isError, false);
      assert.strictEqual(result.content[0].text, "42");
    });

    it("reports a q error as an error result", async () => {
      const conn = addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      sinon.stub(conn, "executeQuery").resolves(`${queryConstants.error}type`);

      const result = await runQ(nodeName("local-q"), "bad");

      assert.strictEqual(result.isError, true);
      assert.strictEqual(result.content[0].text, `${queryConstants.error}type`);
    });

    it("cuts output at the configured limit and says so", async () => {
      const conn = addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      sinon.stub(conn, "executeQuery").resolves("x".repeat(25000));

      const result = await runQ(nodeName("local-q"), "til 25000");
      const text = result.content[0].text;

      assert.ok(text.startsWith("x".repeat(20000)));
      assert.ok(text.includes("Output cut short: the first 20000 of 25000"));
    });

    it("reports a query that runs past the timeout", async () => {
      const conn = addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      sinon.stub(conn, "executeQuery").returns(new Promise(() => undefined));
      // Keeps the popup out of the test window and records what it shows
      const offered = sinon.stub(notifications, "notify").resolves(undefined);
      const clock = sinon.useFakeTimers();
      try {
        const pending = runQ(nodeName("local-q"), "1+1");
        await clock.tickAsync(62_000);
        const result = await pending;

        assert.strictEqual(result.isError, true);
        assert.match(
          result.content[0].text,
          /exceeded its configured 60-second execution budget, and q did not respond within the additional 2-second grace period/,
        );
        // The log also calls notify, so pick out the warning by its kind
        const warnings = offered
          .getCalls()
          .filter((call) => call.args[1] === notifications.MessageKind.WARNING);
        assert.strictEqual(warnings.length, 1);
        assert.match(
          String(warnings[0].args[0]),
          /^An agent's query on '.+' ran past the 60-second MCP query timeout and may still be running in q\. Other queries on this connection will wait until it finishes\.$/,
        );
        // Nothing is offered: disconnecting wouldn't stop the query in q
        assert.strictEqual(warnings[0].args.length, 3);
      } finally {
        clock.restore();
      }
    });

    it("explains a 'stop from q and keeps q's error", async () => {
      const conn = addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      sinon.stub(conn, "executeQuery").resolves(`${queryConstants.error}stop`);
      // \T reads as 0, so it isn't put down to a timeout
      sinon.stub(conn, "executeQueryRaw").resolves("0");

      const result = await runQ(nodeName("local-q"), "do[1e9;1]");
      const text = result.content[0].text;

      assert.strictEqual(result.isError, true);
      assert.match(text, /stopped the query \('stop\)/);
      assert.match(text, /It is no longer running/);
      assert.ok(text.endsWith(`${queryConstants.error}stop`));
    });

    it("keeps the q text out of the log", async () => {
      const conn = addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      sinon.stub(conn, "executeQuery").resolves("ok");
      const logged = sinon.stub(loggers, "kdbOutputLog");
      const code = "\\password secret_password_123";

      await runQ(nodeName("local-q"), code);

      const messages = logged.getCalls().map((call) => String(call.args[0]));
      assert.ok(messages.length > 0);
      assert.ok(
        messages.every((message) => !message.includes("secret_password_123")),
      );
      assert.ok(
        messages.some((message) =>
          message.includes(`(${code.length} characters)`),
        ),
      );
    });
  });
  describe("show_in_data_explorer", () => {
    function show(connection: string, code: string): Promise<ToolResult> {
      return tools.get("show_in_data_explorer")!({ connection, code });
    }

    it("refuses a connection that is not allowed, without opening the tab", async () => {
      addLocal("local-q", true);
      const showAgentQuery = sinon.stub(dataExplorerCommand, "showAgentQuery");

      const result = await show(nodeName("local-q"), "t");

      assert.strictEqual(result.isError, true);
      assert.match(result.content[0].text, /not allowed for MCP/);
      sinon.assert.notCalled(showAgentQuery);
    });

    it("tells the agent what the table holds, not its values", async () => {
      addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      sinon.stub(dataExplorerCommand, "showAgentQuery").resolves({
        kind: "table",
        table: {
          columns: [
            {
              field: "s",
              name: "s",
              type: "symbols (g)",
              attribute: "grouped",
              isKey: true,
              numeric: false,
              drillable: false,
            },
            {
              field: "n",
              name: "n",
              type: "general",
              isKey: false,
              numeric: false,
              drillable: true,
            },
          ],
          rows: [{ s: "secret_value", n: "1 2" }],
          total: 7,
          truncated: false,
          warnings: ["cut short"],
        },
      });

      const result = await show(nodeName("local-q"), "t");
      const body = JSON.parse(result.content[0].text);

      assert.strictEqual(result.isError, false);
      assert.strictEqual(body.window, "test-workspace");
      assert.deepStrictEqual(body.shown, {
        kind: "table",
        rows: 7,
        rowsInTable: 1,
        columns: [
          { name: "s", type: "symbols (g)", attribute: "grouped", key: true },
          { name: "n", type: "general", nested: true },
        ],
        warnings: ["cut short"],
      });
      assert.ok(!result.content[0].text.includes("secret_value"));
    });

    it("reports a q error as an error result", async () => {
      addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      sinon
        .stub(dataExplorerCommand, "showAgentQuery")
        .resolves({ kind: "error", message: `${queryConstants.error}type` });

      const result = await show(nodeName("local-q"), "1+`a");

      assert.strictEqual(result.isError, true);
      assert.strictEqual(result.content[0].text, `${queryConstants.error}type`);
    });

    it("runs the q, and each later drill, on the allowed connection", async () => {
      const conn = addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      const execute = sinon.stub(conn, "executeQuery").resolves("ok");
      const showAgentQuery = sinon
        .stub(dataExplorerCommand, "showAgentQuery")
        .resolves({ kind: "empty" });

      await show(nodeName("local-q"), "t");
      const [label, code, run] = showAgentQuery.firstCall.args;
      assert.strictEqual(label, nodeName("local-q"));
      assert.strictEqual(code, "t");

      assert.strictEqual(await run("til 3;"), "ok");
      sinon.assert.calledWith(execute, "til 3", ".", false, false);
    });

    it("refuses a later drill once access is taken away", async () => {
      const conn = addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      const execute = sinon.stub(conn, "executeQuery").resolves("ok");
      const showAgentQuery = sinon
        .stub(dataExplorerCommand, "showAgentQuery")
        .resolves({ kind: "empty" });
      await show(nodeName("local-q"), "t");
      const run = showAgentQuery.firstCall.args[2];

      await setMcpAccess(nodeName("local-q"), false);

      await assert.rejects(run("t"), /not allowed for MCP/);
      sinon.assert.notCalled(execute);
    });
  });

  describe("the Data Explorer tab", () => {
    const TABLE: ExplorerTable = {
      columns: [
        {
          field: "index",
          name: "#",
          isKey: false,
          numeric: true,
          drillable: false,
        },
        {
          field: "px_1",
          name: "price",
          type: "floats",
          isKey: false,
          numeric: true,
          drillable: false,
        },
      ],
      rows: [
        { index: "0", px_1: "2.5" },
        { index: "1", px_1: "1.5" },
      ],
      total: 2,
      truncated: false,
      warnings: [],
    };
    const VIEW: ExplorerViewState = {
      sort: { field: "px_1", direction: "descending" },
      page: 0,
      pages: 1,
      selectedCount: 1,
      selected: [{ row: 1, field: "px_1" }],
      fitted: ["px_1"],
    };

    function explorer(more: Partial<ExplorerState> = {}): ExplorerState {
      return {
        query: "select from t",
        language: "q",
        connLabel: nodeName("local-q"),
        path: [],
        result: { kind: "table", table: TABLE },
        ...more,
      };
    }

    function getState(): Promise<ToolResult> {
      return tools.get("get_data_explorer_state")!({});
    }

    function sortBy(column: string, direction: string): Promise<ToolResult> {
      return tools.get("sort_data_explorer")!({ column, direction });
    }

    beforeEach(async () => {
      await setMcpAccess(nodeName("local-q"), true);
    });

    describe("get_data_explorer_state", () => {
      it("says when no tab is open", async () => {
        sinon.stub(DataExplorerPanel, "snapshot").returns(undefined);

        const result = await getState();

        assert.strictEqual(result.isError, true);
        assert.match(result.content[0].text, /No Data Explorer tab is open/);
      });

      it("refuses when MCP is turned off", async () => {
        sinon.stub(mcpAccess, "isMcpEnabled").returns(false);
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });

        const result = await getState();

        assert.strictEqual(result.isError, true);
        assert.match(result.content[0].text, /turned off/);
      });

      it("refuses a tab showing a connection that isn't allowed", async () => {
        for (const connLabel of ["other", undefined]) {
          sinon.restore();
          sinon
            .stub(DataExplorerPanel, "snapshot")
            .returns({ state: explorer({ connLabel }) });

          const result = await getState();

          assert.strictEqual(result.isError, true);
          assert.match(result.content[0].text, /isn't allowed for MCP/);
        }
      });

      it("refuses a tab whose label an Insights connection shares", async () => {
        addInsightsNodeNamed(nodeName("local-q"));
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });

        const result = await getState();

        assert.strictEqual(result.isError, true);
      });

      it("describes the tab by column name, with the selected values", async () => {
        sinon.stub(DataExplorerPanel, "snapshot").returns({
          state: explorer({ path: [{ row: 0, field: "px_1" }] }),
          view: VIEW,
        });

        const result = await getState();
        const body = JSON.parse(result.content[0].text);

        assert.strictEqual(result.isError, false);
        assert.strictEqual(body.query, "select from t");
        assert.strictEqual(body.connection, nodeName("local-q"));
        assert.deepStrictEqual(body.drillPath, [{ row: 0, column: "price" }]);
        assert.deepStrictEqual(body.sort, {
          column: "price",
          direction: "descending",
        });
        assert.deepStrictEqual(body.page, { page: 1, of: 1, rowsPerPage: 250 });
        assert.strictEqual(body.selectedCells, 1);
        assert.deepStrictEqual(body.selected, [
          { row: 1, column: "price", value: "1.5" },
        ]);
        assert.deepStrictEqual(body.fittedColumns, ["price"]);
        assert.strictEqual(body.shown.kind, "table");
      });

      it("says every column is fitted", async () => {
        sinon.stub(DataExplorerPanel, "snapshot").returns({
          state: explorer(),
          view: { ...VIEW, fitted: "all" },
        });

        const body = JSON.parse((await getState()).content[0].text);

        assert.strictEqual(body.fittedColumns, "all");
      });

      it("describes a tab whose page has not reported yet", async () => {
        sinon.stub(DataExplorerPanel, "snapshot").returns({
          state: explorer({ result: { kind: "running" } }),
        });

        const body = JSON.parse((await getState()).content[0].text);

        assert.deepStrictEqual(body.shown, { kind: "running" });
        assert.strictEqual(body.selectedCells, 0);
        assert.strictEqual(body.sort, undefined);
      });
    });

    describe("sort_data_explorer", () => {
      it("sorts by the column's name, and reports what the tab then shows", async () => {
        const state = explorer();
        sinon.stub(DataExplorerPanel, "snapshot").returns({ state });
        const sort = sinon
          .stub(DataExplorerPanel, "sort")
          .resolves({ state, view: VIEW });

        const result = await sortBy("price", "descending");

        sinon.assert.calledWith(sort, "px_1", "descending", state);
        const body = JSON.parse(result.content[0].text);
        assert.deepStrictEqual(body.sort, {
          column: "price",
          direction: "descending",
        });
      });

      it("finds a column by its field too", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });
        const sort = sinon
          .stub(DataExplorerPanel, "sort")
          .resolves({ state: explorer(), view: VIEW });

        await sortBy("px_1", "ascending");

        sinon.assert.calledWith(sort, "px_1", "ascending");
      });

      it("takes the sort off for none", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });
        const sort = sinon
          .stub(DataExplorerPanel, "sort")
          .resolves({ state: explorer(), view: { ...VIEW, sort: undefined } });

        await sortBy("price", "none");

        assert.strictEqual(sort.firstCall.args[1], undefined);
      });

      it("names the columns when there is no such column", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });
        const sort = sinon.stub(DataExplorerPanel, "sort");

        const result = await sortBy("size", "ascending");

        assert.strictEqual(result.isError, true);
        assert.match(result.content[0].text, /no column 'size'.*#, price/);
        sinon.assert.notCalled(sort);
      });

      it("says when the tab shows no table", async () => {
        sinon.stub(DataExplorerPanel, "snapshot").returns({
          state: explorer({ result: { kind: "text", text: "1" } }),
        });

        const result = await sortBy("price", "ascending");

        assert.strictEqual(result.isError, true);
        assert.match(result.content[0].text, /isn't showing a table/);
      });

      it("says when the tab does not answer", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });
        sinon.stub(DataExplorerPanel, "sort").resolves(undefined);

        const result = await sortBy("price", "ascending");

        assert.strictEqual(result.isError, true);
        assert.match(result.content[0].text, /didn't sort/);
      });

      it("gives up on a sort in q after the query timeout", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });
        sinon
          .stub(DataExplorerPanel, "sort")
          .returns(new Promise(() => undefined));
        const clock = sinon.useFakeTimers();
        try {
          const pending = sortBy("price", "ascending");
          await clock.tickAsync(62_000);
          const result = await pending;

          assert.strictEqual(result.isError, true);
          assert.match(
            result.content[0].text,
            /hasn't answered within the 60-second limit.*get_data_explorer_state/,
          );
        } finally {
          clock.restore();
        }
      });

      it("refuses a tab on a connection that isn't allowed", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer({ connLabel: "other" }) });
        const sort = sinon.stub(DataExplorerPanel, "sort");

        const result = await sortBy("price", "ascending");

        assert.strictEqual(result.isError, true);
        sinon.assert.notCalled(sort);
      });
    });
  });
});
