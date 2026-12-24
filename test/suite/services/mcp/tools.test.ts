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
  ExplorerResult,
  ExplorerState,
  ExplorerTable,
  ExplorerViewState,
  HeatmapGrid,
  HeatmapSettings,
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

// A PNG's signature and header, 900 by 560, as a data URL: enough for its size
function pngUrl(): string {
  const header = Buffer.alloc(25);
  header.writeUInt32BE(13, 0);
  header.write("IHDR", 4, "latin1");
  header.writeUInt32BE(900, 8);
  header.writeUInt32BE(560, 12);
  const bytes = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    header,
    Buffer.alloc(4),
  ]);
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

const PNG_URL = pngUrl();
const TAB_KEY = "8c6b8b64-6815-6084-0a3e-178401251b68";

// A heatmap of price against qty, counts[y][x]: 8 rows shown, 2 left out
const GRID: HeatmapGrid = {
  type: "heatmap",
  x: { column: "price", scale: "linear", low: [0, 10], high: [9, 19] },
  y: { column: "qty", scale: "log", low: [1, 10], high: [9, 99] },
  counts: [
    [1, 0],
    [3, 4],
  ],
  rows: 8,
  skipped: 2,
};

const HEATMAP: HeatmapSettings = {
  x: { column: "price", scale: "linear", bins: 50 },
  y: { column: "qty", scale: "log", bins: 20, width: "0.5" },
  gradient: "linear",
};

// A tab kept on q that shows the heatmap drawn
function heatmapTab(
  more: Partial<dataExplorerCommand.AgentTab> = {},
): dataExplorerCommand.AgentTab {
  return {
    id: TAB_KEY,
    key: TAB_KEY,
    query: "select from t",
    connLabel: nodeName("local-q"),
    path: [{ plotType: "heatmap" }],
    step: 1,
    info: <any>{},
    plotType: "heatmap",
    plot: {
      settings: { heatmap: HEATMAP },
      result: {
        kind: "image",
        image: PNG_URL,
        data: GRID,
        settings: HEATMAP,
        layout: <any>{},
      },
    },
    ...more,
  };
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

    it("doesn't return a PNG's bytes, pointing to the Data Explorer instead", async () => {
      const conn = addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      sinon
        .stub(conn, "executeQuery")
        .resolves(`0x89504e470d0a1a0a${"00".repeat(5000)}`);

      const result = await runQ(nodeName("local-q"), "plot[]");

      assert.strictEqual(result.isError, false);
      assert.match(result.content[0].text, /^The result is a PNG image/);
      assert.match(result.content[0].text, /show_in_data_explorer/);
      assert.ok(!result.content[0].text.includes("0x89"));
    });

    it("returns other byte vectors as they are", async () => {
      const conn = addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      sinon.stub(conn, "executeQuery").resolves("0x89504e47");

      const result = await runQ(nodeName("local-q"), "4#0x89504e47");

      assert.strictEqual(result.content[0].text, "0x89504e47");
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
          /exceeded its configured 60-second timeout\. q did not confirm/,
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
        id: "tab-1",
        ran: { ms: 35, at: 0, cached: true },
        result: {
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
        },
      });

      const result = await show(nodeName("local-q"), "t");
      const reply = result.content[0].text;

      assert.strictEqual(result.isError, false);
      assert.ok(
        reply.startsWith(
          [
            "window: test-workspace",
            "id: tab-1",
            "runtime_ms: 35",
            "kind: table",
            "count: 7",
            "paging:",
            "  size: 250",
            "  current: 0",
            "columns[2]{name,type,attribute,key,nested}:",
            "  s,symbols (g),grouped,true,",
            "  n,general,,,true",
            "warnings[1]: cut short",
          ].join("\n"),
        ),
        reply,
      );
      assert.ok(!reply.includes("secret_value"));
    });

    it("tells the agent to sort with update_data_explorer", async () => {
      addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      sinon
        .stub(dataExplorerCommand, "showAgentQuery")
        .resolves({ id: "tab-1", result: { kind: "empty" } });

      const result = await show(nodeName("local-q"), "t");

      assert.match(result.content[0].text, /sort.*update_data_explorer/);
    });

    it("reports a q error as an error result", async () => {
      addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      sinon.stub(dataExplorerCommand, "showAgentQuery").resolves({
        result: { kind: "error", message: `${queryConstants.error}type` },
      });

      const result = await show(nodeName("local-q"), "1+`a");

      assert.strictEqual(result.isError, true);
      assert.strictEqual(result.content[0].text, `${queryConstants.error}type`);
    });

    it("runs the q on the allowed connection, within the query timeout", async () => {
      const conn = addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      const showAgentQuery = sinon
        .stub(dataExplorerCommand, "showAgentQuery")
        .resolves({ result: { kind: "empty" } });

      await show(nodeName("local-q"), "t");
      const [label, code, agent] = showAgentQuery.firstCall.args;
      assert.strictEqual(label, nodeName("local-q"));
      assert.strictEqual(code, "t");

      assert.strictEqual(agent.connection(), conn);
      assert.strictEqual(await agent.bound(Promise.resolve("ok")), "ok");
    });

    it("gives up on the query after the query timeout", async () => {
      addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      const showAgentQuery = sinon
        .stub(dataExplorerCommand, "showAgentQuery")
        .resolves({ result: { kind: "empty" } });
      await show(nodeName("local-q"), "t");
      const agent = showAgentQuery.firstCall.args[2];
      const clock = sinon.useFakeTimers();
      try {
        const pending = agent.bound(new Promise(() => undefined));
        const failed = assert.rejects(pending, /timeout/);
        await clock.tickAsync(62_000);
        await failed;
      } finally {
        clock.restore();
      }
    });

    it("counts the rows the page says the result holds", async () => {
      addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      sinon.stub(dataExplorerCommand, "showAgentQuery").resolves({
        id: "tab-1",
        result: {
          kind: "table",
          table: {
            columns: [],
            rows: [],
            total: 9000,
            truncated: true,
            warnings: [],
            page: { offset: 0, count: 600, rowIds: [] },
          },
        },
      });

      const reply = (await show(nodeName("local-q"), "t")).content[0].text;

      assert.match(reply, /^count: 600$/m);
    });

    describe("with a plot", () => {
      const TABLE_RESULT: ExplorerResult = {
        kind: "table",
        table: {
          columns: [
            {
              field: "px_1",
              name: "price",
              type: "floats",
              isKey: false,
              numeric: true,
              drillable: false,
            },
          ],
          rows: [],
          total: 7,
          truncated: false,
          warnings: [],
        },
      };
      let conn: LocalConnection;
      let update: sinon.SinonStub;
      let tab: sinon.SinonStub;

      beforeEach(async () => {
        conn = addLocal("local-q", true);
        await setMcpAccess(nodeName("local-q"), true);
        sinon
          .stub(dataExplorerCommand, "showAgentQuery")
          .resolves({ id: "tab-1", result: TABLE_RESULT });
        update = sinon.stub(dataExplorerCommand, "updateAgentTab").resolves({
          id: "tab-1",
          result: TABLE_RESULT,
          plot: heatmapTab().plot!.result,
        });
        tab = sinon.stub(dataExplorerCommand, "agentTab").returns(heatmapTab());
      });

      function showPlot(args: Record<string, unknown>): Promise<ToolResult> {
        return tools.get("show_in_data_explorer")!({
          connection: nodeName("local-q"),
          code: "t",
          ...args,
        });
      }

      it("draws the plot over the result, its columns named by field", async () => {
        const result = await showPlot({
          plot: "heatmap",
          settings: {
            x: { column: "price", bins: 10 },
            y: { column: "qty", scale: "log" },
            gradient: "log",
          },
        });

        assert.strictEqual(result.isError, false);
        assert.deepStrictEqual(update.firstCall.args[0], {
          plot: {
            type: "heatmap",
            settings: {
              x: { column: "px_1", bins: 10 },
              y: { column: "qty", scale: "log" },
              gradient: "log",
            },
          },
        });
        const reply = result.content[0].text;
        assert.match(reply, /^plot:\n {2}type: heatmap$/m);
        assert.match(reply, /^ {2}status: drawn$/m);
      });

      it("draws with the defaults when given no settings", async () => {
        await showPlot({ plot: "heatmap" });
        assert.deepStrictEqual(update.firstCall.args[0], {
          plot: { type: "heatmap", settings: undefined },
        });
      });

      it("shows only the table when no plot is asked for", async () => {
        tab.returns(undefined);
        const reply = (await showPlot({})).content[0].text;
        sinon.assert.notCalled(update);
        assert.match(reply, /^plot: table$/m);
      });

      it("draws nothing over a result that isn't a table", async () => {
        (<sinon.SinonStub>dataExplorerCommand.showAgentQuery).resolves({
          id: "tab-1",
          result: { kind: "text", text: "42" },
        });
        await showPlot({ plot: "heatmap" });
        sinon.assert.notCalled(update);
      });

      it("says the table is shown when the plot couldn't be drawn, and why", async () => {
        update.resolves({
          id: "tab-1",
          result: TABLE_RESULT,
          plot: { kind: "error", message: "no module 'matplotlib'" },
        });

        const result = await showPlot({ plot: "heatmap" });

        assert.strictEqual(result.isError, true);
        assert.strictEqual(
          result.content[0].text,
          "The query's result is shown in the Data Explorer as a table, but the heatmap couldn't be drawn:\n\nno module 'matplotlib'",
        );
      });

      it("says why when the update itself failed", async () => {
        update.resolves({ result: { kind: "error", message: "type" } });
        const result = await showPlot({ plot: "heatmap" });
        assert.strictEqual(result.isError, true);
        assert.match(result.content[0].text, /couldn't be drawn:\n\ntype$/);
      });

      it("tells the agent the kxda module is out of date, so it can tell the user", async () => {
        sinon
          .stub(conn, "loadedKxda")
          .returns({ how: "stale", version: "1.0" });

        const drawn = (await showPlot({ plot: "heatmap" })).content[0].text;
        assert.match(
          drawn,
          /^kxda: The q process runs an older copy of the kxda module/m,
        );
        assert.match(drawn, /Reload kxda/);

        update.resolves({
          id: "tab-1",
          result: TABLE_RESULT,
          plot: { kind: "error", message: "'.kxda.bins" },
        });
        const failed = (await showPlot({ plot: "heatmap" })).content[0].text;
        assert.match(
          failed,
          /'\.kxda\.bins\n\nThe q process runs an older copy/,
        );
      });

      it("says nothing of kxda that's up to date", async () => {
        sinon.stub(conn, "loadedKxda").returns({ how: "found", version: "1" });
        const reply = (await showPlot({ plot: "heatmap" })).content[0].text;
        assert.doesNotMatch(reply, /^kxda:/m);
      });

      it("says when the plot wasn't drawn in time, the table still shown", async () => {
        update.returns(new Promise(() => undefined));
        const clock = sinon.useFakeTimers();
        try {
          const pending = showPlot({ plot: "heatmap" });
          await clock.tickAsync(62_000);
          const result = await pending;
          assert.strictEqual(result.isError, true);
          assert.match(
            result.content[0].text,
            /^The table is shown, but the heatmap wasn't drawn within the \d+-second limit/,
          );
        } finally {
          clock.restore();
        }
      });
    });

    it("refuses the connection once access is taken away", async () => {
      addLocal("local-q", true);
      await setMcpAccess(nodeName("local-q"), true);
      const showAgentQuery = sinon
        .stub(dataExplorerCommand, "showAgentQuery")
        .resolves({ result: { kind: "empty" } });
      await show(nodeName("local-q"), "t");
      const agent = showAgentQuery.firstCall.args[2];

      await setMcpAccess(nodeName("local-q"), false);

      assert.throws(() => agent.connection(), /not allowed for MCP/);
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

    function sortBy(
      column: string,
      direction: string,
      id?: string,
    ): Promise<ToolResult> {
      return tools.get("update_data_explorer")!({
        id,
        sort: { column, direction },
      });
    }

    // The tab as the command keeps it on q, when it does
    let agentTab: sinon.SinonStub;

    beforeEach(async () => {
      await setMcpAccess(nodeName("local-q"), true);
      sinon.stub(DataExplorerPanel, "tabId").returns("panel-1");
      sinon.stub(dataExplorerCommand, "shownTabId").returns("tab-1");
      agentTab = sinon.stub(dataExplorerCommand, "agentTab").returns(undefined);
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

        assert.strictEqual(result.isError, false);
        assert.strictEqual(
          result.content[0].text,
          [
            `connection: ${nodeName("local-q")}`,
            "query: select from t",
            "path[1]{row,column}:",
            "  0,price",
            "sort:",
            "  column: price",
            "  direction: descending",
            "paging:",
            "  size: 250",
            "  current: 0",
            "  pages: 1",
            "kind: table",
            "count: 2",
            "columns[2]{name,type}:",
            "  #,",
            "  price,floats",
            "plot: table",
            "focusedRow: 1",
            "selectedCells: 1",
            "selected[1]{row,column,value}:",
            '  1,price,"1.5"',
            "fittedColumns[1]: price",
          ].join("\n"),
        );
      });

      it("gives q expressions for the kept data, not the data", async () => {
        sinon.stub(DataExplorerPanel, "snapshot").returns({
          state: explorer({ ran: { ms: 35, at: 0, cached: true } }),
          view: { ...VIEW, page: 2, pages: 3 },
        });
        agentTab.returns({
          id: "8c6b8b64-6815-6084-0a3e-178401251b68",
          key: "8c6b8b64-6815-6084-0a3e-178401251b68",
          query: "select from t",
          connLabel: nodeName("local-q"),
          path: [],
          step: 1,
          info: {},
          sort: { field: "px_1", direction: "ascending" },
        });

        const reply = (await getState()).content[0].text;

        assert.ok(
          reply.startsWith("id: 8c6b8b64-6815-6084-0a3e-178401251b68\n"),
        );
        assert.match(reply, /^runtime_ms: 35$/m);
        assert.match(reply, /^created: 1970-01-01T00:00:00.000Z$/m);
        assert.match(reply, /^cached: true$/m);
        assert.match(
          reply,
          /^sort:\n {2}column: price\n {2}direction: ascending$/m,
        );
        assert.match(
          reply,
          /^data: \.kxda\.cache\["G"\$"8c6b8b64-6815-6084-0a3e-178401251b68";1\]$/m,
        );
        assert.match(
          reply,
          /^rows: \.kxda\.page\["G"\$"8c6b8b64-6815-6084-0a3e-178401251b68";1;500;250\]$/m,
        );
        assert.ok(!reply.includes("2.5"));
      });

      describe("showing a heatmap", () => {
        beforeEach(() => {
          sinon.stub(DataExplorerPanel, "snapshot").returns({
            state: explorer({
              path: [
                { plotType: "heatmap" },
                { bounds: [{ column: "px_1", minimum: 1, maximum: 2 }] },
              ],
            }),
            view: VIEW,
          });
          (<sinon.SinonStub>dataExplorerCommand.shownTabId).returns(TAB_KEY);
          agentTab.returns(heatmapTab());
        });

        it("gives the path's plot types and bounds, by column name", async () => {
          const reply = (await getState()).content[0].text;
          assert.match(
            reply,
            /^path\[2\]:\n {2}\{"plotType":"heatmap"\}\n {2}\{"bounds":\[\{"column":"price","minimum":1,"maximum":2\}\]\}$/m,
          );
        });

        it("gives the settings, what was drawn, and q for its counts", async () => {
          const reply = (await getState()).content[0].text;
          assert.match(reply, /^plot:\n {2}type: heatmap$/m);
          assert.match(
            reply,
            /^ {2}y:\n {4}column: qty\n {4}scale: log\n {4}width: "0\.5"$/m,
          );
          assert.match(reply, /^ {2}gradient: linear$/m);
          assert.match(reply, /^ {2}bins:\n {4}x: 2\n {4}y: 2$/m);
          assert.match(reply, /^ {2}status: drawn$/m);
          assert.match(reply, /^ {2}rows: 8$/m);
          assert.match(reply, /^ {2}leftOut: 2$/m);
          assert.match(
            reply,
            /^ {2}image:\n {4}width: 900\n {4}height: 560\n/m,
          );
          assert.match(
            reply,
            new RegExp(
              `^ {2}counts: \\.kxda\\.plotted\\["G"\\$"${TAB_KEY}"\\]$`,
              "m",
            ),
          );
          assert.match(reply, /^ {2}note: The user sees the heatmap\./m);
          // Not the image itself
          assert.ok(!reply.includes(PNG_URL.split(",")[1]));
        });

        it("sums up the heatmap's bins and its fullest cells", async () => {
          const reply = (await getState()).content[0].text;
          assert.match(
            reply,
            /^summary:\n {2}x\[2\]:\n {4}\[0,9,4\]\n {4}\[10,19,4\]\n {2}y\[2\]:\n {4}\[1,9,1\]\n {4}\[10,99,7\]\n {2}cellsWithRows: 3\n {2}fullestCells\[3\]:\n {4}\{"x":\[10,19\],"y":\[10,99\],"rows":4\}$/m,
          );
        });

        it("says when the heatmap isn't drawn yet, or why it couldn't be", async () => {
          const tab = heatmapTab();
          agentTab.returns({
            ...tab,
            plot: { ...tab.plot!, result: { kind: "running" } },
          });
          let reply = (await getState()).content[0].text;
          assert.match(reply, /^ {2}status: running$/m);
          assert.doesNotMatch(reply, /^summary:/m);
          assert.doesNotMatch(reply, /^ {2}counts:/m);

          agentTab.returns({
            ...tab,
            plot: { ...tab.plot!, result: { kind: "error", message: "nope" } },
          });
          reply = (await getState()).content[0].text;
          assert.match(reply, /^ {2}status: error\n {2}error: nope$/m);
        });

        it("calls a picture of another plot type idle", async () => {
          const tab = heatmapTab();
          agentTab.returns({
            ...tab,
            plot: {
              ...tab.plot!,
              result: <any>{ ...tab.plot!.result, data: { type: "scatter" } },
            },
          });
          const reply = (await getState()).content[0].text;
          assert.match(reply, /^ {2}status: idle$/m);
        });

        it("says a table is shown as a table", async () => {
          agentTab.returns({ ...heatmapTab(), plotType: "table" });
          const reply = (await getState()).content[0].text;
          assert.match(reply, /^plot: table$/m);
          assert.doesNotMatch(reply, /^summary:/m);
        });
      });

      it("refuses a tab that is closed or replaced", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });

        const result = await tools.get("get_data_explorer_state")!({
          id: "tab-0",
        });

        assert.strictEqual(result.isError, true);
        assert.match(result.content[0].text, /No Data Explorer tab has id/);
      });

      it("says every column is fitted", async () => {
        sinon.stub(DataExplorerPanel, "snapshot").returns({
          state: explorer(),
          view: { ...VIEW, fitted: "all" },
        });

        const reply = (await getState()).content[0].text;

        assert.match(reply, /^fittedColumns: all$/m);
      });

      it("describes a tab whose page has not reported yet", async () => {
        sinon.stub(DataExplorerPanel, "snapshot").returns({
          state: explorer({ result: { kind: "running" } }),
        });

        const reply = (await getState()).content[0].text;

        assert.match(reply, /^kind: running$/m);
        assert.match(reply, /^sort: none$/m);
        assert.doesNotMatch(reply, /selected/);
      });
    });

    describe("get_plot_image", () => {
      let image: sinon.SinonStub;

      function getImage(id?: string): Promise<ToolResult> {
        return tools.get("get_plot_image")!({ id });
      }

      beforeEach(() => {
        image = sinon.stub(dataExplorerCommand, "agentPlotImage");
      });

      it("returns the plot shown as a PNG", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });
        image.returns({ image: PNG_URL });

        const result = <any>await getImage();

        assert.strictEqual(result.isError, undefined);
        assert.deepStrictEqual(result.content, [
          {
            type: "image",
            data: PNG_URL.split(",")[1],
            mimeType: "image/png",
          },
        ]);
      });

      it("says why there's no image", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });
        image.returns({ message: "The heatmap hasn't been drawn yet." });

        const result = await getImage("focused");

        assert.strictEqual(result.isError, true);
        assert.strictEqual(
          result.content[0].text,
          "The heatmap hasn't been drawn yet.",
        );
      });

      it("refuses a tab that is closed or replaced", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });

        const result = await getImage("tab-0");

        assert.strictEqual(result.isError, true);
        assert.match(result.content[0].text, /No Data Explorer tab has id/);
        sinon.assert.notCalled(image);
      });

      it("says when no tab is open", async () => {
        sinon.stub(DataExplorerPanel, "snapshot").returns(undefined);

        const result = await getImage();

        assert.strictEqual(result.isError, true);
        sinon.assert.notCalled(image);
      });

      it("refuses a tab showing a connection that isn't allowed", async () => {
        await setMcpAccess(nodeName("local-q"), false);
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });

        const result = await getImage();

        assert.strictEqual(result.isError, true);
        sinon.assert.notCalled(image);
      });
    });

    describe("update_data_explorer", () => {
      it("sorts by the column's name, and reports what the tab then shows", async () => {
        const state = explorer();
        sinon.stub(DataExplorerPanel, "snapshot").returns({ state });
        const sort = sinon
          .stub(DataExplorerPanel, "sort")
          .resolves({ state, view: VIEW });

        const result = await sortBy("price", "descending");

        sinon.assert.calledWith(sort, "px_1", "descending", state);
        const reply = result.content[0].text;
        assert.strictEqual(
          reply.replace(/^runtime_ms: \d+$/m, "runtime_ms: 0"),
          [
            "id: tab-1",
            "runtime_ms: 0",
            "sort:",
            "  column: price",
            "  direction: descending",
            "kind: table",
            "count: 2",
            "paging:",
            "  size: 250",
            "  current: 0",
            "columns[2]{name,type}:",
            "  #,",
            "  price,floats",
          ].join("\n"),
        );
        assert.ok(!reply.includes("2.5"));
      });

      it("acts on the tab its id or focused names", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });
        const sort = sinon
          .stub(DataExplorerPanel, "sort")
          .resolves({ state: explorer(), view: VIEW });

        await sortBy("price", "ascending", "tab-1");
        await sortBy("price", "ascending", "focused");

        sinon.assert.calledTwice(sort);
      });

      it("refuses a tab that is closed or replaced", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });
        const sort = sinon.stub(DataExplorerPanel, "sort");

        const result = await sortBy("price", "ascending", "tab-0");

        assert.strictEqual(result.isError, true);
        assert.match(result.content[0].text, /No Data Explorer tab has id/);
        sinon.assert.notCalled(sort);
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
            /hasn't sorted within the 60-second limit.*get_data_explorer_state/,
          );
        } finally {
          clock.restore();
        }
      });

      describe("a tab kept in q", () => {
        let update: sinon.SinonStub;
        const KEPT: dataExplorerCommand.AgentTab = {
          id: "tab-1",
          key: "panel-1",
          query: "select from t",
          connLabel: nodeName("local-q"),
          path: [],
          plotType: "table",
          step: 0,
          info: <any>{},
        };

        beforeEach(() => {
          sinon
            .stub(DataExplorerPanel, "snapshot")
            .returns({ state: explorer() });
          agentTab.returns(KEPT);
          update = sinon.stub(dataExplorerCommand, "updateAgentTab").resolves({
            id: "tab-1",
            result: { kind: "table", table: TABLE },
          });
        });

        function updateWith(
          request: Record<string, unknown>,
        ): Promise<ToolResult> {
          return tools.get("update_data_explorer")!(request);
        }

        it("sorts in q, by the column's field, without the webview", async () => {
          const sort = sinon.stub(DataExplorerPanel, "sort");
          agentTab.onSecondCall().returns({
            ...KEPT,
            sort: { field: "px_1", direction: "descending" },
          });

          const result = await sortBy("price", "descending");

          sinon.assert.notCalled(sort);
          assert.deepStrictEqual(update.firstCall.args[0].sort, {
            field: "px_1",
            direction: "descending",
          });
          assert.match(
            result.content[0].text,
            /^sort:\n {2}column: price\n {2}direction: descending$/m,
          );
        });

        it("passes a query, back, drill and page on, with the column's field", async () => {
          addLocal("local-q", true);
          await updateWith({
            query: "select from u",
            back: 1,
            drill: { row: 3, column: "price" },
            page: 2,
          });

          assert.deepStrictEqual(update.firstCall.args[0], {
            query: "select from u",
            back: 1,
            drill: { row: 3, field: "px_1" },
            sort: undefined,
            page: 2,
            plot: undefined,
            plotDrill: undefined,
          });
          // The agent's runs are checked through MCP, on the tab's connection
          const agent = update.firstCall.args[1];
          assert.strictEqual(agent.connection().connLabel, nodeName("local-q"));
        });

        it("names the columns when a drill's column isn't in the table", async () => {
          const result = await updateWith({
            drill: { row: 0, column: "size" },
          });

          assert.strictEqual(result.isError, true);
          assert.match(result.content[0].text, /no column 'size'/);
          sinon.assert.notCalled(update);
        });

        it("leaves a column after a new query for q to check", async () => {
          await updateWith({
            query: "u",
            sort: { column: "size", direction: "ascending" },
          });

          assert.deepStrictEqual(update.firstCall.args[0].sort, {
            field: "size",
            direction: "ascending",
          });
        });

        it("says the page asked for and the drill path", async () => {
          agentTab
            .onSecondCall()
            .returns({ ...KEPT, path: [{ row: 3, field: "n" }] });
          // The page q read: the reply's page is the one the result holds
          update.resolves({
            id: "tab-1",
            result: {
              kind: "table",
              table: {
                ...TABLE,
                page: { offset: 250, count: 600, rowIds: [250, 251] },
              },
            },
          });

          const reply = (await updateWith({ page: 1 })).content[0].text;

          assert.match(reply, /^path\[1\]\{row,column\}:\n {2}3,n$/m);
          assert.match(reply, /^paging:\n {2}size: 250\n {2}current: 1$/m);
          assert.match(reply, /^sort: none$/m);
        });

        it("passes a plot's type and settings on, its columns by field, and a plot drill", async () => {
          await updateWith({
            plot: {
              type: "heatmap",
              x: { column: "price", bins: 10 },
              gradient: "log",
            },
            plot_drill: { x: [0, 1], y: { from: 1, to: "2" } },
          });

          assert.deepStrictEqual(update.firstCall.args[0].plot, {
            type: "heatmap",
            settings: {
              x: { column: "px_1", bins: 10 },
              y: undefined,
              gradient: "log",
            },
          });
          assert.deepStrictEqual(update.firstCall.args[0].plotDrill, {
            x: [0, 1],
            y: { from: 1, to: "2" },
          });
        });

        it("passes a plot type alone with no settings", async () => {
          await updateWith({ plot: { type: "table" } });
          assert.deepStrictEqual(update.firstCall.args[0].plot, {
            type: "table",
            settings: undefined,
          });
        });

        it("says what the plot drew", async () => {
          agentTab.onSecondCall().returns(heatmapTab());
          const reply = (await updateWith({ plot: { type: "heatmap" } }))
            .content[0].text;
          assert.match(reply, /^plot:\n {2}type: heatmap$/m);
          assert.match(reply, /^ {2}status: drawn$/m);
          assert.match(reply, /^path\[1\]\{plotType\}:\n {2}heatmap$/m);
        });

        it("says the tab changed but the plot couldn't be drawn", async () => {
          update.resolves({
            id: "tab-1",
            result: { kind: "table", table: TABLE },
            plot: { kind: "error", message: "no pykx" },
          });

          const result = await updateWith({ plot: { type: "heatmap" } });

          assert.strictEqual(result.isError, true);
          assert.ok(
            result.content[0].text.startsWith(
              "The tab changed, but the plot couldn't be drawn:\n\nno pykx\n\nid: tab-1\n",
            ),
            result.content[0].text,
          );
        });

        it("tells the agent the kxda module is out of date", async () => {
          const conn = addLocal("local-q", true);
          sinon
            .stub(conn, "loadedKxda")
            .returns({ how: "stale", version: "1" });

          const reply = (await updateWith({ page: 0 })).content[0].text;

          assert.match(reply, /^kxda: The q process runs an older copy/m);
        });

        it("reports q's error, and a tab taken meanwhile", async () => {
          update.resolves({ result: { kind: "error", message: "type" } });
          const failed = await updateWith({ page: 0 });
          assert.strictEqual(failed.isError, true);
          assert.strictEqual(failed.content[0].text, "type");

          update.resolves(undefined);
          const taken = await updateWith({ page: 0 });
          assert.strictEqual(taken.isError, true);
          assert.match(taken.content[0].text, /didn't change/);
        });
      });

      it("doesn't plot a tab that doesn't keep its result in q", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });
        const update = sinon.stub(dataExplorerCommand, "updateAgentTab");

        for (const request of [
          { plot: { type: "heatmap" } },
          { plot_drill: { x: 0, y: 0 } },
        ]) {
          const result = await tools.get("update_data_explorer")!(request);
          assert.strictEqual(result.isError, true);
          assert.match(result.content[0].text, /can only be sorted/);
        }
        sinon.assert.notCalled(update);
      });

      it("only sorts a tab that doesn't keep its result in q", async () => {
        sinon
          .stub(DataExplorerPanel, "snapshot")
          .returns({ state: explorer() });
        const update = sinon.stub(dataExplorerCommand, "updateAgentTab");

        const result = await tools.get("update_data_explorer")!({ page: 1 });

        assert.strictEqual(result.isError, true);
        assert.match(result.content[0].text, /can only be sorted/);
        sinon.assert.notCalled(update);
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
