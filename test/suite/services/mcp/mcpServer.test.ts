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
import * as sinon from "sinon";
import * as vscode from "vscode";

import { fakeContext } from "./fakeContext";
import {
  connectedLocal,
  freePort,
  httpRequest,
  isolateClaudeConfig,
  serveHttp,
  TOKEN_KEY,
  waitUntil,
} from "./mcpTestHelpers";
import { ext } from "../../../../src/extensionVariables";
import * as agentConfigs from "../../../../src/services/mcp/agentConfigs";
import * as mcpAccess from "../../../../src/services/mcp/mcpAccess";
import * as mcpPorts from "../../../../src/services/mcp/mcpPorts";
import * as mcpServer from "../../../../src/services/mcp/mcpServer";
import * as qTimeout from "../../../../src/services/mcp/qTimeout";
import * as notifications from "../../../../src/utils/notifications";

const { kdbMcpServer } = mcpServer;
const WORKSPACE = "file:///home/me/sales.code-workspace";
const disposable = { dispose: () => undefined };

describe("kdb MCP server", () => {
  let port: number;
  let reload: sinon.SinonStub;
  let notify: sinon.SinonStub;
  let save: sinon.SinonStub;
  let checkTimeouts: sinon.SinonStub;

  // Whether a notification with this text was shown
  function said(pattern: RegExp): boolean {
    return notify.args.some(([message]) => pattern.test(String(message)));
  }

  beforeEach(async () => {
    // The server reads the extension's version when it answers /mcp
    ext.context = Object.assign(fakeContext(), {
      extension: { packageJSON: { version: "0.0.0-test" } },
    }) as any;
    ext.connectedConnectionList.length = 0;
    reload = sinon.stub();
    ext.serverProvider = { reload } as any;
    notify = sinon.stub(notifications, "notify").resolves(undefined);
    checkTimeouts = sinon.stub(qTimeout, "checkProcessTimeouts").resolves();
    // The real agent config files aren't read
    sinon.stub(agentConfigs, "findAgentConfigs").resolves([]);
    port = await freePort();
    sinon.stub(mcpPorts, "configuredPort").returns(port);
    // The real user settings aren't written
    save = sinon.stub(mcpPorts, "saveConfiguredPort").resolves();
    // start(true) rather than start(): the server remembers a Don't start
    // choice across tests, and only an explicit retry clears it
    assert.strictEqual(
      await kdbMcpServer.start(true),
      true,
      "the server did not start; check that the test workspace is trusted",
    );
  });

  afterEach(async () => {
    await kdbMcpServer.stop();
    ext.connectedConnectionList.length = 0;
    sinon.restore();
  });

  isolateClaudeConfig();

  describe("requests", () => {
    it("answers /health without a token and leaks no folder path", async () => {
      const reply = await httpRequest(port, "GET", "/health");
      const body = JSON.parse(reply.body);

      assert.strictEqual(reply.status, 200);
      assert.strictEqual(body.server, "kdb-mcp");
      assert.ok(!reply.body.includes("file:"));
    });

    it("proves itself on /health with the window key, not the token", async () => {
      const challenge = "ab".repeat(32);
      const reply = await httpRequest(
        port,
        "GET",
        `/health?challenge=${challenge}`,
      );
      const body = JSON.parse(reply.body);
      const key = await kdbMcpServer.getWindowKey();
      const token = await kdbMcpServer.getToken();

      assert.strictEqual(
        body.proof,
        mcpPorts.healthProof(key, port, challenge),
      );
      assert.notStrictEqual(
        body.proof,
        mcpPorts.healthProof(token, port, challenge),
      );
      assert.ok(!reply.body.includes(key));
      assert.ok(!reply.body.includes(token));
    });

    it("refuses /mcp without a token", async () => {
      const reply = await httpRequest(port, "GET", "/mcp");

      assert.strictEqual(reply.status, 401);
      assert.strictEqual(reply.headers["www-authenticate"], "Bearer");
    });

    it("refuses /mcp with a wrong token", async () => {
      const reply = await httpRequest(port, "GET", "/mcp", {
        Authorization: "Bearer not-the-token",
      });

      assert.strictEqual(reply.status, 401);
    });

    it("accepts the token on /mcp, and still rejects GET there", async () => {
      const token = await kdbMcpServer.getToken();

      const reply = await httpRequest(port, "GET", "/mcp", {
        Authorization: `Bearer ${token}`,
      });

      assert.strictEqual(reply.status, 405);
    });

    it("refuses a Host header for another name (DNS rebinding)", async () => {
      const reply = await httpRequest(port, "GET", "/health", {
        Host: `evil.example:${port}`,
      });

      assert.strictEqual(reply.status, 403);
    });

    it("refuses a browser origin that is not local", async () => {
      const reply = await httpRequest(port, "GET", "/health", {
        Origin: "https://evil.example",
      });

      assert.strictEqual(reply.status, 403);
    });

    it("returns 404 for unknown paths with a token", async () => {
      const token = await kdbMcpServer.getToken();

      const reply = await httpRequest(port, "GET", "/nothing", {
        Authorization: `Bearer ${token}`,
      });

      assert.strictEqual(reply.status, 404);
    });

    it("refuses POST to /health and says which method it allows", async () => {
      const reply = await httpRequest(port, "POST", "/health");

      assert.strictEqual(reply.status, 405);
      assert.strictEqual(reply.headers.allow, "GET");
    });

    it("answers the MCP initialize request on POST /mcp", async () => {
      const token = await kdbMcpServer.getToken();
      const initialize = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        },
      });

      const reply = await httpRequest(
        port,
        "POST",
        "/mcp",
        {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        initialize,
      );

      assert.strictEqual(reply.status, 200);
      assert.match(reply.body, /"serverInfo"/);
      assert.match(reply.body, /"name":"kdb-vscode"/);
    });

    it("refuses POST /mcp while kdb.mcp.enabled is off", async () => {
      const token = await kdbMcpServer.getToken();
      sinon.stub(mcpAccess, "isMcpEnabled").returns(false);

      const reply = await httpRequest(port, "POST", "/mcp", {
        Authorization: `Bearer ${token}`,
      });

      assert.strictEqual(reply.status, 503);
    });
  });

  describe("token and definition", () => {
    it("offers the URL and bearer token once a token exists", async () => {
      const token = await kdbMcpServer.getToken();

      const definition = kdbMcpServer.definition();

      assert.ok(definition, "expected a definition while running");
      assert.strictEqual(
        definition.uri.toString(),
        `http://127.0.0.1:${port}/mcp`,
      );
      assert.strictEqual(definition.headers.Authorization, `Bearer ${token}`);
    });

    it("stores a new token and tells listeners when it is regenerated", async () => {
      const before = await kdbMcpServer.getToken();
      const listener = sinon.spy();
      const subscription = kdbMcpServer.onDidChange(listener);

      await kdbMcpServer.regenerateToken();
      const after = await kdbMcpServer.getToken();
      subscription.dispose();

      assert.notStrictEqual(after, before);
      assert.strictEqual(await ext.context.secrets.get(TOKEN_KEY), after);
      assert.ok(listener.calledOnce);
    });

    it("picks up a token another window stored", async () => {
      await kdbMcpServer.getToken();
      await ext.context.secrets.store(TOKEN_KEY, "from-another-window");

      await kdbMcpServer.reloadToken();

      assert.strictEqual(await kdbMcpServer.getToken(), "from-another-window");
    });

    it("keeps a window key apart from the token, in secret storage", async () => {
      // The server outlives each test's secret storage, so drop the key it
      // holds from an earlier one and make a new one here
      await kdbMcpServer.reloadWindowKey();
      const key = await kdbMcpServer.getWindowKey();

      assert.notStrictEqual(key, await kdbMcpServer.getToken());
      assert.strictEqual(
        await ext.context.secrets.get("kdb.mcp.windowKey"),
        key,
      );
    });

    it("keeps the window key when the token is regenerated", async () => {
      const key = await kdbMcpServer.getWindowKey();

      await kdbMcpServer.regenerateToken();

      assert.strictEqual(await kdbMcpServer.getWindowKey(), key);
    });

    it("picks up a window key another window stored", async () => {
      await kdbMcpServer.getWindowKey();
      await ext.context.secrets.store(
        "kdb.mcp.windowKey",
        "from-another-window",
      );

      await kdbMcpServer.reloadWindowKey();

      assert.strictEqual(
        await kdbMcpServer.getWindowKey(),
        "from-another-window",
      );
    });
  });

  describe("start and stop", () => {
    it("stops listening on stop(), then starts again on the same port", async () => {
      const token = await kdbMcpServer.getToken();

      await kdbMcpServer.stop();
      assert.strictEqual(kdbMcpServer.running, false);
      assert.strictEqual(kdbMcpServer.currentPort, undefined);
      await assert.rejects(httpRequest(port, "GET", "/health"));

      assert.strictEqual(await kdbMcpServer.start(), true);
      assert.strictEqual(kdbMcpServer.currentPort, port);
      assert.strictEqual(
        (
          await httpRequest(port, "GET", "/mcp", {
            Authorization: `Bearer ${token}`,
          })
        ).status,
        405,
      );
    });

    it("keeps the running server when start() is called again", async () => {
      assert.strictEqual(await kdbMcpServer.start(), true);

      assert.strictEqual(kdbMcpServer.currentPort, port);
    });

    it("names the workspace after its .code-workspace file", () => {
      sinon.stub(mcpPorts, "workspaceKey").returns(WORKSPACE);

      assert.strictEqual(mcpServer.workspaceName(), "sales");
    });

    it("says no folder when none is open", () => {
      sinon.stub(mcpPorts, "workspaceKey").returns(undefined);

      assert.strictEqual(mcpServer.workspaceName(), "no folder");
    });
  });

  describe("handover", () => {
    // What a window asking to serve stores; every window sees it
    async function requestHandover(target: string, auto = false) {
      await ext.context.secrets.store(
        "kdb.mcp.handover",
        JSON.stringify({
          pid: process.pid + 1,
          workspace: "other",
          target,
          auto,
          at: Date.now(),
        }),
      );
    }

    async function instance(): Promise<string> {
      return JSON.parse((await httpRequest(port, "GET", "/health")).body)
        .instance;
    }

    it("reports a random instance id on /health", async () => {
      const body = JSON.parse((await httpRequest(port, "GET", "/health")).body);

      assert.match(body.instance, /^[0-9a-f]{32}$/);
    });

    it("stops when a window asks this one to hand over", async () => {
      const body = JSON.parse((await httpRequest(port, "GET", "/health")).body);
      await requestHandover(body.instance);

      await kdbMcpServer.handOver();

      assert.strictEqual(kdbMcpServer.running, false);
      assert.ok(said(/now served from the VS Code window 'other'/));
    });

    it("says on /health whether an allowed connection is connected", async () => {
      const health = async () =>
        JSON.parse((await httpRequest(port, "GET", "/health")).body);
      assert.strictEqual((await health()).connected, false);

      await mcpAccess.setMcpAccess("local-q", true);
      ext.connectedConnectionList.push(connectedLocal("local-q"));

      assert.strictEqual((await health()).connected, true);
    });

    it("stops for a window that asked because none is connected here, and says why", async () => {
      await requestHandover(await instance(), true);

      await kdbMcpServer.handOver();

      assert.strictEqual(kdbMcpServer.running, false);
      assert.ok(
        said(
          /now served from the VS Code window 'other', which has a connection with MCP access connected/,
        ),
      );
    });

    // The asking window found nothing connected here, but one connected
    // before its request arrived
    it("keeps serving when a window asks because none is connected here and one now is", async () => {
      await mcpAccess.setMcpAccess("local-q", true);
      ext.connectedConnectionList.push(connectedLocal("local-q"));
      await requestHandover(await instance(), true);

      await kdbMcpServer.handOver();

      assert.strictEqual(kdbMcpServer.running, true);
      assert.ok(!said(/now served from/));
    });

    // SecretStorage reaches Remote-SSH and WSL windows too, which may serve
    // the same port on their own host
    it("keeps serving when the request is for another window", async () => {
      await requestHandover("0".repeat(32));

      await kdbMcpServer.handOver();

      assert.strictEqual(kdbMcpServer.running, true);
      assert.strictEqual(
        (await httpRequest(port, "GET", "/health")).status,
        200,
      );
    });
  });

  describe("starting when the port is taken", () => {
    beforeEach(async () => {
      await kdbMcpServer.stop();
      sinon.stub(mcpPorts, "workspaceKey").returns(WORKSPACE);
    });

    it("stays off and says multiple windows aren't supported when another window holds the port", async () => {
      const key = await kdbMcpServer.getWindowKey();
      const other = await serveHttp((req, res) => {
        const challenge = new URL(req.url ?? "/", "http://x").searchParams.get(
          "challenge",
        )!;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            server: "kdb-mcp",
            workspace: "sales",
            pid: 1,
            proof: mcpPorts.healthProof(key, port, challenge),
          }),
        );
      }, port);

      try {
        assert.strictEqual(await kdbMcpServer.start(true), false);

        assert.strictEqual(kdbMcpServer.running, false);
        assert.ok(
          said(/already running in another VS Code window \('sales'\)/),
        );
        assert.ok(said(/One window serves it at a time/));
      } finally {
        await other.close();
      }
    });

    // Another window serving on the port, which says whether it has an
    // allowed connection connected
    async function otherWindow(connected: boolean) {
      const key = await kdbMcpServer.getWindowKey();
      return serveHttp((req, res) => {
        const challenge = new URL(req.url ?? "/", "http://x").searchParams.get(
          "challenge",
        )!;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            server: "kdb-mcp",
            workspace: "sales",
            pid: 1,
            instance: "a".repeat(32),
            connected,
            proof: mcpPorts.healthProof(key, port, challenge),
          }),
        );
      }, port);
    }

    it("takes over from a window with nothing connected once one is connected here", async () => {
      await mcpAccess.setMcpAccess("local-q", true);
      ext.connectedConnectionList.push(connectedLocal("local-q"));
      const other = await otherWindow(false);
      const store = sinon.spy(ext.context.secrets, "store");
      let closed = false;

      try {
        assert.strictEqual(await kdbMcpServer.start(), false);

        // It asks the window it found, and serves once that one stops
        await waitUntil(() => store.calledWith("kdb.mcp.handover"));
        const request = JSON.parse(
          String(store.withArgs("kdb.mcp.handover").firstCall.args[1]),
        );
        assert.strictEqual(request.target, "a".repeat(32));
        assert.strictEqual(request.auto, true);
        assert.ok(!said(/already running in another VS Code window/));

        await other.close();
        closed = true;
        await waitUntil(() => kdbMcpServer.running);
        assert.ok(said(/MCP server moved from window 'sales'/));
      } finally {
        if (!closed) {
          await other.close();
        }
      }
    });

    it("says nothing when the serving window has nothing connected and neither has this one", async () => {
      await mcpAccess.setMcpAccess("local-q", true);
      const other = await otherWindow(false);

      try {
        assert.strictEqual(await kdbMcpServer.start(true), false);

        assert.ok(!said(/already running in another VS Code window/));
        assert.strictEqual(
          await ext.context.secrets.get("kdb.mcp.handover"),
          undefined,
        );
      } finally {
        await other.close();
      }
    });

    it("says another window serves when the user just allowed access here, though it has nothing connected", async () => {
      await mcpAccess.setMcpAccess("local-q", true);
      const other = await otherWindow(false);

      try {
        assert.strictEqual(await kdbMcpServer.start(true, true), false);

        assert.ok(
          said(/already running in another VS Code window \('sales'\)/),
        );
      } finally {
        await other.close();
      }
    });

    it("leaves a window that has a connection connected, and says it serves", async () => {
      await mcpAccess.setMcpAccess("local-q", true);
      ext.connectedConnectionList.push(connectedLocal("local-q"));
      const other = await otherWindow(true);

      try {
        assert.strictEqual(await kdbMcpServer.start(true), false);

        assert.ok(
          said(/already running in another VS Code window \('sales'\)/),
        );
        assert.strictEqual(
          await ext.context.secrets.get("kdb.mcp.handover"),
          undefined,
        );
      } finally {
        await other.close();
      }
    });

    it("uses the port the user picks when another program holds this one", async () => {
      const other = await serveHttp(
        (_req, res) => res.writeHead(404).end(),
        port,
      );
      const next = await freePort();
      const ask = sinon.stub(mcpPorts, "askForAnotherPort").resolves(next);

      try {
        assert.strictEqual(await kdbMcpServer.start(true), true);

        assert.strictEqual(kdbMcpServer.currentPort, next);
        assert.ok(ask.calledOnce);
        assert.ok(save.calledOnceWithExactly(next));
        assert.ok(said(/is used by another program/));
      } finally {
        await other.close();
      }
    });

    it("still tells VS Code it is running when the picked port can't be saved", async () => {
      const other = await serveHttp(
        (_req, res) => res.writeHead(404).end(),
        port,
      );
      const next = await freePort();
      sinon.stub(mcpPorts, "askForAnotherPort").resolves(next);
      save.rejects(new Error("settings.json has unsaved changes"));
      const listener = sinon.stub();
      const subscription = kdbMcpServer.onDidChange(listener);

      try {
        assert.strictEqual(await kdbMcpServer.start(true), true);

        assert.strictEqual(kdbMcpServer.currentPort, next);
        assert.ok(listener.called, "Copilot was not told the server runs");
        assert.ok(said(/kdb\.mcp\.port couldn't be saved/));
      } finally {
        subscription.dispose();
        await other.close();
      }
    });

    it("stays off when the user picks Don't start", async () => {
      const other = await serveHttp(
        (_req, res) => res.writeHead(404).end(),
        port,
      );
      sinon.stub(mcpPorts, "askForAnotherPort").resolves(undefined);

      try {
        assert.strictEqual(await kdbMcpServer.start(true), false);

        assert.strictEqual(kdbMcpServer.running, false);
      } finally {
        await other.close();
      }
    });

    // portOwner then finds the test's own listeners run by another OS user.
    // Off Linux the owner is unknown whatever this does.
    function asAnotherUser() {
      const uid = process.getuid?.();
      if (uid !== undefined) {
        sinon.stub(process, "getuid").returns(uid + 1);
      }
    }

    // A program that isn't a kdb MCP server, holding the port
    function notMcp(on: number) {
      return serveHttp((_req, res) => res.writeHead(404).end(), on);
    }

    it("replaces the token before offering another port when another user's program holds this one", async () => {
      asAnotherUser();
      const before = await kdbMcpServer.getToken();
      const other = await notMcp(port);
      const next = await freePort();
      const ask = sinon.stub(mcpPorts, "askForAnotherPort").resolves(next);

      try {
        assert.strictEqual(await kdbMcpServer.start(true), true);

        const after = await kdbMcpServer.getToken();
        assert.notStrictEqual(after, before);
        assert.strictEqual(await ext.context.secrets.get(TOKEN_KEY), after);
        assert.strictEqual(kdbMcpServer.currentPort, next);
        assert.match(ask.firstCall.args[1], /token was replaced/);
        if (process.platform === "linux") {
          assert.match(ask.firstCall.args[1], /another user's program/);
        }
      } finally {
        await other.close();
      }
    });

    it("replaces the token even when the user picks Don't start", async () => {
      asAnotherUser();
      const before = await kdbMcpServer.getToken();
      const other = await notMcp(port);
      sinon.stub(mcpPorts, "askForAnotherPort").resolves(undefined);

      try {
        assert.strictEqual(await kdbMcpServer.start(true), false);

        assert.notStrictEqual(await kdbMcpServer.getToken(), before);
      } finally {
        await other.close();
      }
    });

    it("keeps the token when the user's own program holds the port", async function () {
      // Only Linux can tell the program is the user's own
      if (process.platform !== "linux") {
        this.skip();
      }
      const before = await kdbMcpServer.getToken();
      const other = await notMcp(port);
      const next = await freePort();
      const ask = sinon.stub(mcpPorts, "askForAnotherPort").resolves(next);

      try {
        assert.strictEqual(await kdbMcpServer.start(true), true);

        assert.strictEqual(await kdbMcpServer.getToken(), before);
        assert.strictEqual(
          ask.firstCall.args[1],
          "is in use by another program",
        );
      } finally {
        await other.close();
      }
    });

    it("doesn't take a program that agents sent the token to for another window", async () => {
      asAnotherUser();
      const token = await kdbMcpServer.getToken();
      // It answers the challenge with the token it was sent
      const other = await serveHttp((req, res) => {
        const challenge = new URL(req.url ?? "/", "http://x").searchParams.get(
          "challenge",
        )!;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            server: "kdb-mcp",
            workspace: "sales",
            pid: 1,
            connected: true,
            proof: mcpPorts.healthProof(token, port, challenge),
          }),
        );
      }, port);
      const next = await freePort();
      const ask = sinon.stub(mcpPorts, "askForAnotherPort").resolves(next);

      try {
        assert.strictEqual(await kdbMcpServer.start(true), true);

        assert.ok(!said(/already running in another VS Code window/));
        assert.ok(ask.calledOnce);
        assert.match(ask.firstCall.args[1], /claims to be the kdb MCP server/);
        assert.notStrictEqual(await kdbMcpServer.getToken(), token);
      } finally {
        await other.close();
      }
    });

    it("replaces the token once when the port picked is taken too", async () => {
      asAnotherUser();
      const first = await notMcp(port);
      const taken = await freePort();
      const second = await notMcp(taken);
      const next = await freePort();
      const ask = sinon.stub(mcpPorts, "askForAnotherPort");
      ask.onFirstCall().resolves(taken);
      ask.onSecondCall().resolves(next);
      const regenerate = sinon.spy(kdbMcpServer, "regenerateToken");

      try {
        assert.strictEqual(await kdbMcpServer.start(true), true);

        assert.strictEqual(kdbMcpServer.currentPort, next);
        assert.ok(ask.calledTwice);
        assert.ok(regenerate.calledOnce);
      } finally {
        await first.close();
        await second.close();
      }
    });

    it("says the server is running once per window, with the agent config", async () => {
      await kdbMcpServer.stop();
      (kdbMcpServer as unknown as { toldRunning: boolean }).toldRunning = false;

      assert.strictEqual(await kdbMcpServer.start(true), true);

      await waitUntil(() => said(new RegExp(`is running on port ${port}\\.`)));
    });
  });

  describe("startMcpServerIfNeeded", () => {
    it("does nothing while no connection is allowed, even if one is connected", async () => {
      await kdbMcpServer.stop();
      ext.connectedConnectionList.push(connectedLocal("local-q"));

      await mcpServer.startMcpServerIfNeeded();

      assert.strictEqual(kdbMcpServer.running, false);
    });

    it("starts the server for an allowed connection that isn't connected, with no timeout check", async () => {
      await kdbMcpServer.stop();
      await mcpAccess.setMcpAccess("other", true);
      ext.connectedConnectionList.push(connectedLocal("local-q"));

      await mcpServer.startMcpServerIfNeeded();

      assert.strictEqual(kdbMcpServer.running, true);
      assert.ok(checkTimeouts.notCalled);
    });

    it("starts the server for an allowed, connected connection and checks q's timeouts", async () => {
      await kdbMcpServer.stop();
      await mcpAccess.setMcpAccess("local-q", true);
      const connection = connectedLocal("local-q");
      ext.connectedConnectionList.push(connection);
      await mcpServer.startMcpServerIfNeeded();

      assert.strictEqual(kdbMcpServer.running, true);
      assert.ok(checkTimeouts.calledOnceWithExactly([connection]));
    });
  });

  describe("stopMcpServerIfUnused", () => {
    it("keeps the server while a connection is allowed, even if none is connected", async () => {
      await mcpAccess.setMcpAccess("local-q", true);

      await mcpServer.stopMcpServerIfUnused();

      assert.strictEqual(kdbMcpServer.running, true);
    });

    it("stops the server when no connection is allowed", async () => {
      await mcpServer.stopMcpServerIfUnused();

      assert.strictEqual(kdbMcpServer.running, false);
    });
  });

  describe("registerMcpServer", () => {
    let provider: any;
    let configListener: (event: vscode.ConfigurationChangeEvent) => void;
    let focusListener: (state: vscode.WindowState) => void;
    let trustListener: () => void;

    beforeEach(() => {
      sinon
        .stub(vscode.lm, "registerMcpServerDefinitionProvider")
        .callsFake((_id, registered) => {
          provider = registered;
          return disposable;
        });
      sinon
        .stub(vscode.workspace, "onDidChangeConfiguration")
        .callsFake((listener: any) => {
          configListener = listener;
          return disposable;
        });
      sinon
        .stub(vscode.window, "onDidChangeWindowState")
        .callsFake((listener: any) => {
          focusListener = listener;
          return disposable;
        });
      sinon
        .stub(vscode.workspace, "onDidGrantWorkspaceTrust")
        .callsFake((listener: any) => {
          trustListener = listener;
          return disposable;
        });
      const context = Object.assign(fakeContext(), { subscriptions: [] });
      mcpServer.registerMcpServer(
        context as unknown as vscode.ExtensionContext,
      );
    });

    // The config event for one setting, as VS Code sends it
    function changed(setting: string): vscode.ConfigurationChangeEvent {
      return {
        affectsConfiguration: (key: string) => key === setting,
      } as vscode.ConfigurationChangeEvent;
    }

    it("offers Copilot the definition while the server runs", async () => {
      await kdbMcpServer.getToken();

      assert.strictEqual(provider.provideMcpServerDefinitions().length, 1);
    });

    it("offers Copilot nothing while the server is stopped", async () => {
      await kdbMcpServer.stop();

      assert.strictEqual(provider.provideMcpServerDefinitions().length, 0);
    });

    it("stops the server when kdb.mcp.enabled is turned off", async () => {
      sinon.stub(mcpAccess, "isMcpEnabled").returns(false);

      configListener(changed("kdb.mcp.enabled"));

      await waitUntil(() => !kdbMcpServer.running);
      assert.ok(reload.calledOnce);
    });

    it("starts the server when kdb.mcp.enabled is turned on with an allowed connection", async () => {
      await kdbMcpServer.stop();
      sinon.stub(mcpAccess, "isMcpEnabled").returns(true);
      await mcpAccess.setMcpAccess("local-q", true);

      configListener(changed("kdb.mcp.enabled"));

      await waitUntil(() => kdbMcpServer.running);
    });

    it("restarts the server when kdb.mcp.port changes", async () => {
      const restart = sinon.spy(kdbMcpServer, "restart");
      const next = await freePort();
      (mcpPorts.configuredPort as sinon.SinonStub).returns(next);

      configListener(changed("kdb.mcp.port"));

      await waitUntil(() => restart.calledOnce && kdbMcpServer.running);
      assert.strictEqual(kdbMcpServer.currentPort, next);
    });

    it("keeps running when kdb.mcp.port is saved as the port it's on", async () => {
      const restart = sinon.spy(kdbMcpServer, "restart");

      configListener(changed("kdb.mcp.port"));

      assert.ok(restart.notCalled);
      assert.strictEqual(kdbMcpServer.running, true);
    });

    it("starts the server when the workspace is trusted", async () => {
      await kdbMcpServer.stop();
      await mcpAccess.setMcpAccess("local-q", true);

      trustListener();

      await waitUntil(() => kdbMcpServer.running);
    });

    it("refreshes the menus and stops an unused server when the window gains focus", async () => {
      focusListener({ focused: true } as vscode.WindowState);

      await waitUntil(() => !kdbMcpServer.running);
      assert.ok(reload.calledOnce);
    });

    it("starts the server when the window gains focus after another window allowed a connection", async () => {
      await kdbMcpServer.stop();
      await mcpAccess.setMcpAccess("local-q", true);

      focusListener({ focused: true } as vscode.WindowState);

      await waitUntil(() => kdbMcpServer.running);
    });

    it("starts the server on registration when a connection is allowed", async () => {
      await kdbMcpServer.stop();
      await mcpAccess.setMcpAccess("local-q", true);
      const context = Object.assign(fakeContext(), { subscriptions: [] });

      mcpServer.registerMcpServer(
        context as unknown as vscode.ExtensionContext,
      );

      await waitUntil(() => kdbMcpServer.running);
    });

    it("does nothing when the window loses focus", () => {
      focusListener({ focused: false } as vscode.WindowState);

      assert.ok(reload.notCalled);
      assert.strictEqual(kdbMcpServer.running, true);
    });
  });
});
