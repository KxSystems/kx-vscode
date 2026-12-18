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
import path from "node:path";
import { env } from "node:process";
import * as sinon from "sinon";
import * as vscode from "vscode";

import { LocalConnection } from "../../../src/classes/localConnection";
import { ext } from "../../../src/extensionVariables";
import {
  InsightDetails,
  ServerDetails,
} from "../../../src/models/connectionsModels";
import * as coreUtils from "../../../src/utils/core";
import * as cpUtils from "../../../src/utils/cpUtils";
import * as loggers from "../../../src/utils/loggers";
import * as notifications from "../../../src/utils/notifications";
import * as shellUtils from "../../../src/utils/shell";

describe("core", () => {
  describe("checkOpenSslInstalled", () => {
    let tryExecuteCommandStub, kdbOutputLogStub: sinon.SinonStub;

    beforeEach(() => {
      tryExecuteCommandStub = sinon.stub(cpUtils, "tryExecuteCommand");
      kdbOutputLogStub = sinon.stub(loggers, "kdbOutputLog");
    });

    afterEach(() => {
      tryExecuteCommandStub.restore();
      kdbOutputLogStub.restore();
    });

    it("should return null if OpenSSL is not installed", async () => {
      tryExecuteCommandStub.resolves({ code: 1, cmdOutput: "" });
      const result = await coreUtils.checkOpenSslInstalled();

      assert.strictEqual(result, null);
    });

    it("should handle errors correctly", async () => {
      const error = new Error("Test error");
      tryExecuteCommandStub.rejects(error);

      const result = await coreUtils.checkOpenSslInstalled();

      assert.strictEqual(result, null);
    });
  });

  describe("setOutputWordWrapper", () => {
    let getConfigurationStub: sinon.SinonStub;

    beforeEach(() => {
      getConfigurationStub = sinon.stub(vscode.workspace, "getConfiguration");
    });

    afterEach(() => {
      getConfigurationStub.restore();
    });
    it("should create wordwrapper if doesn't exist", () => {
      getConfigurationStub.returns({
        get: sinon.stub().returns({ "[Log]": { "editor.wordWrap": "off" } }),
        update: sinon.stub(),
      });
      coreUtils.setOutputWordWrapper();
      sinon.assert.calledTwice(getConfigurationStub);
    });

    it("should let wordwrapper if it exist", () => {
      getConfigurationStub.returns({ "editor.wordWrap": "on" });
      coreUtils.setOutputWordWrapper();
      sinon.assert.calledOnce(getConfigurationStub);
    });
  });

  describe("server alias", () => {
    beforeEach(() => {
      ext.kdbConnectionAliasList.length = 0;
    });

    afterEach(() => {
      ext.kdbConnectionAliasList.length = 0;
    });

    it("should add insights alias to the list getInsightsAlias", () => {
      const insightsDetail: InsightDetails = {
        alias: "test",
        server: "test",
        auth: true,
      };
      coreUtils.getInsightsAlias([insightsDetail]);
      assert.strictEqual(ext.kdbConnectionAliasList.length, 1);
    });

    it("should add alias only from kdb server that have alias using getServerAlias", () => {
      const serverList: ServerDetails[] = [
        {
          serverName: "test",
          serverAlias: "test",
          serverPort: "5001",
          auth: false,
          tls: false,
        },
        {
          serverName: "test2",
          serverAlias: undefined,
          serverPort: "5001",
          auth: false,
          tls: false,
        },
      ];
      coreUtils.getServerAlias(serverList);
      assert.strictEqual(ext.kdbConnectionAliasList.length, 1);
    });
  });

  describe("getServerIconState", () => {
    const localConn = new LocalConnection("127.0.0.1:5001", "testLabel", []);
    afterEach(() => {
      ext.activeConnection = undefined;
      ext.connectedConnectionList.length = 0;
    });

    it("should return connected state", () => {
      ext.activeConnection = undefined;
      ext.connectedConnectionList.push(localConn);
      const result = coreUtils.getServerIconState(localConn.connLabel);
      assert.strictEqual(result, "-connected");
    });

    it("should return active state", () => {
      ext.activeConnection = localConn;
      const result = coreUtils.getServerIconState(localConn.connLabel);
      assert.strictEqual(result, "-active");
    });

    it("should return disconnected state", () => {
      ext.activeConnection = undefined;
      const result = coreUtils.getServerIconState(localConn.connLabel);
      assert.strictEqual(result, "");
    });
  });

  describe("getStatus", () => {
    const localConn = new LocalConnection("127.0.0.1:5001", "testLabel", []);

    afterEach(() => {
      ext.activeConnection = undefined;
      ext.connectedConnectionList.length = 0;
    });

    it("should return connected state", () => {
      ext.activeConnection = undefined;
      ext.connectedConnectionList.push(localConn);
      const result = coreUtils.getStatus(localConn.connLabel);
      assert.strictEqual(result, "- connected");
    });

    it("should return active state", () => {
      ext.activeConnection = localConn;
      const result = coreUtils.getStatus(localConn.connLabel);
      assert.strictEqual(result, "- active");
    });

    it("should return disconnected state", () => {
      ext.activeConnection = undefined;
      const result = coreUtils.getStatus(localConn.connLabel);
      assert.strictEqual(result, "- disconnected");
    });
  });

  describe("getWorkspaceIconsState", () => {
    const localConn = new LocalConnection("127.0.0.1:5001", "testLabel", []);
    afterEach(() => {
      ext.connectedConnectionList.length = 0;
    });

    it("should return active state", () => {
      ext.connectedConnectionList.push(localConn);
      const result = coreUtils.getWorkspaceIconsState(localConn.connLabel);
      assert.strictEqual(result, "-active");
    });

    it("should return disconnected state", () => {
      ext.activeConnection = undefined;
      const result = coreUtils.getWorkspaceIconsState(localConn.connLabel);
      assert.strictEqual(result, "");
    });
  });

  /* eslint-disable @typescript-eslint/no-unused-expressions */
  describe("coreLogs", () => {
    ext.outputChannel = vscode.window.createOutputChannel("kdb", { log: true });
    let appendLineSpy, showErrorMessageSpy: sinon.SinonSpy;
    beforeEach(() => {
      appendLineSpy = sinon.spy(
        vscode.window.createOutputChannel("testChannel"),
        "appendLine",
      );
      showErrorMessageSpy = sinon.spy(vscode.window, "showErrorMessage");
    });

    afterEach(() => {
      sinon.restore();
    });

    it("kdbOutputLog should log message with date and type", () => {
      const message = "test message";
      const type = "INFO";

      loggers.kdbOutputLog(message, type);

      appendLineSpy.calledOnce;
      appendLineSpy.calledWithMatch(message);
      appendLineSpy.calledWithMatch(type);
    });

    it("kdbOutputLog should log message with date and ERROR type", () => {
      const message = "test message";
      const type = "ERROR";

      loggers.kdbOutputLog(message, type);

      appendLineSpy.calledOnce;
      showErrorMessageSpy.calledOnce;
      appendLineSpy.calledWithMatch(message);
      appendLineSpy.calledWithMatch(type);
    });

    it("tokenUndefinedError should log and show error message", () => {
      const connLabel = "test connection";

      coreUtils.tokenUndefinedError(connLabel);

      appendLineSpy.calledOnce;
      showErrorMessageSpy.calledOnce;
      appendLineSpy.calledWithMatch(connLabel);
      showErrorMessageSpy.calledWithMatch(connLabel);
    });

    it("invalidUsernameJWT should log and show error message", () => {
      const connLabel = "test connection";

      coreUtils.invalidUsernameJWT(connLabel);

      appendLineSpy.calledOnce;
      showErrorMessageSpy.calledOnce;
      appendLineSpy.calledWithMatch(connLabel);
      showErrorMessageSpy.calledWithMatch(connLabel);
    });
  });
  /* eslint-enable @typescript-eslint/no-unused-expressions */

  describe("hasWorkspaceOrShowOption", () => {
    afterEach(() => {
      sinon.restore();
    });

    it("should return true if a workspace folder is opened", () => {
      sinon.stub(vscode.workspace, "workspaceFolders").get(() => [{}]);
      const result = coreUtils.hasWorkspaceOrShowOption("Test");
      assert.strictEqual(result, true);
    });

    it("should return false and display message if no workspace", () => {
      const stub = sinon.stub(vscode.window, "showWarningMessage").resolves();
      const result = coreUtils.hasWorkspaceOrShowOption("Test");
      assert.strictEqual(result, false);
      assert.ok(stub.calledOnce);
    });
  });

  describe("noSelectedConnectionAction", () => {
    afterEach(() => {
      sinon.restore();
    });

    it("should call showInformationMessage", () => {
      const stub = sinon
        .stub(vscode.window, "showInformationMessage")
        .resolves();
      coreUtils.noSelectedConnectionAction();
      assert.ok(stub.calledOnce);
    });
  });

  describe("corrupted connection settings", () => {
    let getStub: sinon.SinonStub,
      updateStub: sinon.SinonStub,
      notifyStub: sinon.SinonStub;

    beforeEach(() => {
      getStub = sinon.stub();
      updateStub = sinon.stub().resolves();
      sinon
        .stub(vscode.workspace, "getConfiguration")
        .returns({ get: getStub, update: updateStub } as any);
      notifyStub = sinon.stub(notifications, "notify");
    });

    afterEach(() => {
      sinon.restore();
    });

    it("getServers should skip entries without a string serverAlias", () => {
      getStub.withArgs("kdb.servers").returns({
        bad1: { serverName: "x" },
        bad2: null,
        bad3: { serverAlias: 5 },
        good: { serverAlias: "good", serverName: "localhost" },
      });

      const result = coreUtils.getServers();

      assert.deepStrictEqual(Object.keys(result), ["good"]);
      assert.strictEqual(notifyStub.callCount, 3);
    });

    it("getServers should return {} when the setting is not an object", () => {
      getStub.withArgs("kdb.servers").returns(["not", "an", "object"]);

      assert.deepStrictEqual(coreUtils.getServers(), {});
      assert.ok(notifyStub.calledOnce);
    });

    it("getServers should report the same problem only once", () => {
      getStub.withArgs("kdb.servers").returns({ dup: { serverName: "x" } });

      coreUtils.getServers();
      coreUtils.getServers();

      assert.strictEqual(notifyStub.callCount, 1);
    });

    it("getServers should report a problem again after it was fixed", () => {
      const broken = { again: { serverName: "x" } };
      getStub.withArgs("kdb.servers").returns(broken);
      coreUtils.getServers();

      getStub
        .withArgs("kdb.servers")
        .returns({ again: { serverAlias: "again" } });
      coreUtils.getServers();

      getStub.withArgs("kdb.servers").returns(broken);
      coreUtils.getServers();

      assert.strictEqual(notifyStub.callCount, 2);
    });

    it("getInsights should skip entries without a string alias", () => {
      getStub.withArgs("kdb.insightsEnterpriseConnections").returns({
        bad: { server: "https://x" },
        good: { alias: "good", server: "https://good" },
      });

      const result = coreUtils.getInsights();

      assert.deepStrictEqual(Object.keys(result), ["good"]);
      assert.ok(notifyStub.calledOnce);
    });

    it("getInsights should return {} when the setting is a string", () => {
      getStub.withArgs("kdb.insightsEnterpriseConnections").returns("oops");

      assert.deepStrictEqual(coreUtils.getInsights(), {});
      assert.ok(notifyStub.calledOnce);
    });

    it("updateServers should keep the invalid entries it was not given", async () => {
      const bad = { serverName: "x" };
      getStub.withArgs("kdb.servers").returns({
        bad,
        old: { serverAlias: "old" },
      });

      await coreUtils.updateServers({ added: { serverAlias: "added" } as any });

      assert.ok(updateStub.calledOnce);
      assert.strictEqual(updateStub.firstCall.args[0], "kdb.servers");
      assert.deepStrictEqual(updateStub.firstCall.args[1], {
        bad,
        added: { serverAlias: "added" },
      });
    });

    it("updateInsights should keep the invalid entries it was not given", async () => {
      const bad = { server: "https://x" };
      getStub
        .withArgs("kdb.insightsEnterpriseConnections")
        .returns({ bad, good: { alias: "good" } });

      await coreUtils.updateInsights({ good: { alias: "good2" } as any });

      assert.deepStrictEqual(updateStub.firstCall.args[1], {
        bad,
        good: { alias: "good2" },
      });
    });

    it("getInsights should not migrate legacy data over invalid entries", () => {
      getStub
        .withArgs("kdb.insightsEnterpriseConnections")
        .returns({ bad: { server: "https://x" } });
      getStub.withArgs("kdb.insights").returns({ l: { alias: "l" } });

      assert.deepStrictEqual(coreUtils.getInsights(), {});
      assert.ok(updateStub.notCalled);
    });

    it("getInsights should migrate legacy entries but keep the legacy setting when some are invalid", () => {
      getStub.withArgs("kdb.insights").returns({
        l: { alias: "l" },
        bad: { server: "https://x" },
      });

      assert.deepStrictEqual(Object.keys(coreUtils.getInsights()), ["l"]);
      assert.ok(
        updateStub.calledWith(
          "kdb.insightsEnterpriseConnections",
          sinon.match({ l: { alias: "l" } }),
        ),
      );
      assert.ok(updateStub.neverCalledWith("kdb.insights"));
    });

    it("getInsights should clear the legacy setting once all entries migrate", () => {
      getStub.withArgs("kdb.insights").returns({ l: { alias: "l" } });

      coreUtils.getInsights();

      assert.ok(updateStub.calledWith("kdb.insights", undefined));
    });
  });

  describe("getServers", () => {
    let workspaceStub,
      _getConfigurationStub,
      getStub,
      updateServersStub: sinon.SinonStub;

    beforeEach(() => {
      getStub = sinon.stub();
      _getConfigurationStub = sinon
        .stub()
        .returns({ get: getStub, update: sinon.stub() });
      workspaceStub = sinon.stub(vscode.workspace, "getConfiguration").returns({
        get: getStub,
        has: function (_section: string): boolean {
          throw new Error("Function not implemented.");
        },
        inspect: function <T>(_section: string):
          | {
              key: string;
              defaultValue?: T;
              globalValue?: T;
              workspaceValue?: T;
              workspaceFolderValue?: T;
              defaultLanguageValue?: T;
              globalLanguageValue?: T;
              workspaceLanguageValue?: T;
              workspaceFolderLanguageValue?: T;
              languageIds?: string[];
            }
          | undefined {
          throw new Error("Function not implemented.");
        },
        update: function (
          _section: string,
          _value: any,
          _configurationTarget?: vscode.ConfigurationTarget | boolean | null,
          _overrideInLanguage?: boolean,
        ): Thenable<void> {
          throw new Error("Function not implemented.");
        },
      });
      updateServersStub = sinon.stub(coreUtils, "updateServers").resolves();
    });

    afterEach(() => {
      sinon.restore();
    });

    it("should return an empty object when no servers are configured", () => {
      getStub.returns({});
      const result = coreUtils.getServers();

      assert.ok(typeof result === "object");
      assert.strictEqual(Object.keys(result).length, 0);
      assert.ok(getStub.calledWith("kdb.servers"));
    });

    it("should return servers sorted alphabetically by serverAlias", () => {
      const mockServers = {
        server3: {
          serverName: "localhost",
          serverPort: "5003",
          serverAlias: "Charlie Server",
          auth: false,
          managed: false,
          tls: false,
        },
        server1: {
          serverName: "localhost",
          serverPort: "5001",
          serverAlias: "Alpha Server",
          auth: false,
          managed: false,
          tls: false,
        },
        server2: {
          serverName: "localhost",
          serverPort: "5002",
          serverAlias: "Beta Server",
          auth: true,
          managed: true,
          tls: true,
        },
      };

      getStub.returns(mockServers);

      const result = coreUtils.getServers();

      assert.ok(result);
      const serverKeys = Object.keys(result);
      const serverAliases = serverKeys.map((key) => result[key].serverAlias);

      assert.deepStrictEqual(serverAliases, [
        "Alpha Server",
        "Beta Server",
        "Charlie Server",
      ]);

      assert.strictEqual(result[serverKeys[0]].serverName, "localhost");
      assert.strictEqual(result[serverKeys[0]].serverPort, "5001");
      assert.strictEqual(result[serverKeys[0]].auth, false);
      assert.strictEqual(result[serverKeys[2]].tls, false);
    });

    it("should handle single server correctly", () => {
      const mockServers = {
        onlyServer: {
          serverName: "remote-host",
          serverPort: "6000",
          serverAlias: "Single Server",
          auth: true,
          managed: false,
          tls: true,
        },
      };

      getStub.returns(mockServers);

      const result = coreUtils.getServers();

      assert.ok(result);
      const serverKeys = Object.keys(result);
      assert.strictEqual(serverKeys.length, 1);
      assert.strictEqual(result[serverKeys[0]].serverAlias, "Single Server");
      assert.strictEqual(result[serverKeys[0]].serverName, "remote-host");
    });

    it("should handle servers with identical serverAlias", () => {
      const mockServers = {
        server1: {
          serverName: "host1",
          serverPort: "5001",
          serverAlias: "Same Name",
          auth: false,
          managed: false,
          tls: false,
        },
        server2: {
          serverName: "host2",
          serverPort: "5002",
          serverAlias: "Same Name",
          auth: false,
          managed: false,
          tls: false,
        },
      };

      getStub.returns(mockServers);

      const result = coreUtils.getServers();

      assert.ok(result);
      const serverKeys = Object.keys(result);
      assert.strictEqual(serverKeys.length, 2);

      serverKeys.forEach((key) => {
        assert.strictEqual(result[key].serverAlias, "Same Name");
      });
    });

    it("should handle empty servers object", () => {
      const mockServers = {};

      getStub.returns(mockServers);

      const result = coreUtils.getServers();

      assert.ok(result);
      assert.strictEqual(Object.keys(result).length, 0);
    });

    it("should handle servers with special characters in serverAlias", () => {
      const mockServers = {
        server1: {
          serverName: "localhost",
          serverPort: "5001",
          serverAlias: "!Special Server",
          auth: false,
          managed: false,
          tls: false,
        },
        server2: {
          serverName: "localhost",
          serverPort: "5002",
          serverAlias: "123 Numeric Server",
          auth: false,
          managed: false,
          tls: false,
        },
        server3: {
          serverName: "localhost",
          serverPort: "5003",
          serverAlias: "Åccented Server",
          auth: false,
          managed: false,
          tls: false,
        },
      };

      getStub.returns(mockServers);

      const result = coreUtils.getServers();

      assert.ok(result);
      const serverKeys = Object.keys(result);
      const serverAliases = serverKeys.map((key) => result[key].serverAlias);

      assert.strictEqual(serverAliases[0], "!Special Server");
      assert.strictEqual(serverAliases[1], "123 Numeric Server");
      assert.strictEqual(serverAliases[2], "Åccented Server");
    });

    it("should call workspace.getConfiguration without parameters", () => {
      getStub.returns(undefined);

      coreUtils.getServers();

      assert.ok(workspaceStub.calledTwice);
      assert.ok(workspaceStub.calledWith());
    });

    it("should call get method with correct parameter", () => {
      getStub.returns(undefined);

      coreUtils.getServers();

      assert.ok(getStub.calledOnce);
      assert.ok(getStub.calledWith("kdb.servers"));
    });
  });

  describe("getInsights", () => {
    let workspaceStub,
      _getConfigurationStub,
      getStub,
      updateInsightsStub: sinon.SinonStub;

    beforeEach(() => {
      getStub = sinon.stub();
      _getConfigurationStub = sinon
        .stub()
        .returns({ get: getStub, update: sinon.stub() });
      workspaceStub = sinon.stub(vscode.workspace, "getConfiguration").returns({
        get: getStub,
        has: function (_section: string): boolean {
          throw new Error("Function not implemented.");
        },
        inspect: function <T>(_section: string):
          | {
              key: string;
              defaultValue?: T;
              globalValue?: T;
              workspaceValue?: T;
              workspaceFolderValue?: T;
              defaultLanguageValue?: T;
              globalLanguageValue?: T;
              workspaceLanguageValue?: T;
              workspaceFolderLanguageValue?: T;
              languageIds?: string[];
            }
          | undefined {
          throw new Error("Function not implemented.");
        },
        update: sinon.stub(),
      });
      updateInsightsStub = sinon.stub(coreUtils, "updateInsights").resolves();
    });

    afterEach(() => {
      sinon.restore();
    });

    it("should return undefined when no insights are configured", () => {
      getStub.withArgs("kdb.insightsEnterpriseConnections").returns(undefined);
      getStub.withArgs("kdb.insights").returns(undefined);

      const result = coreUtils.getInsights();

      assert.ok(typeof result === "object");
      assert.strictEqual(Object.keys(result).length, 0);
      assert.ok(getStub.calledWith("kdb.insightsEnterpriseConnections"));
      assert.ok(getStub.calledWith("kdb.insights"));
    });

    it("should return insightsEnterpriseConnections when available and not empty", () => {
      const mockInsights = {
        insight3: {
          alias: "Charlie Insight",
          server: "https://charlie.insights.com",
          auth: true,
          realm: "charlie-realm",
          insecure: false,
        },
        insight1: {
          alias: "Alpha Insight",
          server: "https://alpha.insights.com",
          auth: false,
          insecure: true,
        },
        insight2: {
          alias: "Beta Insight",
          server: "https://beta.insights.com",
          auth: true,
          realm: "beta-realm",
          insecure: false,
        },
      };

      getStub
        .withArgs("kdb.insightsEnterpriseConnections")
        .returns(mockInsights);
      getStub.withArgs("kdb.insights").returns(undefined);

      const result = coreUtils.getInsights();

      assert.ok(result);
      const insightKeys = Object.keys(result);
      const insightAliases = insightKeys.map((key) => result[key].alias);

      assert.deepStrictEqual(insightAliases, [
        "Alpha Insight",
        "Beta Insight",
        "Charlie Insight",
      ]);

      assert.strictEqual(
        result[insightKeys[0]].server,
        "https://alpha.insights.com",
      );
      assert.strictEqual(result[insightKeys[0]].auth, false);
      assert.strictEqual(result[insightKeys[1]].realm, "beta-realm");
      assert.strictEqual(result[insightKeys[2]].insecure, false);

      assert.ok(getStub.calledWith("kdb.insightsEnterpriseConnections"));
      assert.ok(!getStub.calledWith("kdb.insights"));
    });

    it("should fallback to kdb.insights when insightsEnterpriseConnections is empty", () => {
      const mockFallbackInsights = {
        fallback2: {
          alias: "Fallback Beta",
          server: "https://fallback-beta.com",
          auth: true,
        },
        fallback1: {
          alias: "Fallback Alpha",
          server: "https://fallback-alpha.com",
          auth: false,
        },
      };

      getStub.withArgs("kdb.insightsEnterpriseConnections").returns({});
      getStub.withArgs("kdb.insights").returns(mockFallbackInsights);

      const result = coreUtils.getInsights();

      assert.ok(result);
      const insightKeys = Object.keys(result);
      const insightAliases = insightKeys.map((key) => result[key].alias);

      assert.deepStrictEqual(insightAliases, [
        "Fallback Alpha",
        "Fallback Beta",
      ]);

      assert.ok(getStub.calledWith("kdb.insightsEnterpriseConnections"));
      assert.ok(getStub.calledWith("kdb.insights"));
    });

    it("should fallback to kdb.insights when insightsEnterpriseConnections is undefined", () => {
      const mockFallbackInsights = {
        single: {
          alias: "Single Fallback",
          server: "https://single-fallback.com",
          auth: true,
          realm: "single-realm",
        },
      };

      getStub.withArgs("kdb.insightsEnterpriseConnections").returns(undefined);
      getStub.withArgs("kdb.insights").returns(mockFallbackInsights);

      const result = coreUtils.getInsights();

      assert.ok(result);
      const insightKeys = Object.keys(result);
      assert.strictEqual(insightKeys.length, 1);
      assert.strictEqual(result[insightKeys[0]].alias, "Single Fallback");

      assert.ok(getStub.calledWith("kdb.insightsEnterpriseConnections"));
      assert.ok(getStub.calledWith("kdb.insights"));
    });

    it("should return undefined when both sources are empty", () => {
      getStub.withArgs("kdb.insightsEnterpriseConnections").returns({});
      getStub.withArgs("kdb.insights").returns({});

      const result = coreUtils.getInsights();

      assert.ok(typeof result === "object");
      assert.strictEqual(Object.keys(result).length, 0);
      assert.ok(getStub.calledWith("kdb.insightsEnterpriseConnections"));
      assert.ok(getStub.calledWith("kdb.insights"));
    });

    it("should handle single insight correctly", () => {
      const mockInsights = {
        onlyInsight: {
          alias: "Only Insight",
          server: "https://only.insights.com",
          auth: true,
          realm: "only-realm",
          insecure: false,
        },
      };

      getStub
        .withArgs("kdb.insightsEnterpriseConnections")
        .returns(mockInsights);

      const result = coreUtils.getInsights();

      assert.ok(result);
      const insightKeys = Object.keys(result);
      assert.strictEqual(insightKeys.length, 1);
      assert.strictEqual(result[insightKeys[0]].alias, "Only Insight");
      assert.strictEqual(
        result[insightKeys[0]].server,
        "https://only.insights.com",
      );
    });

    it("should handle insights with identical aliases", () => {
      const mockInsights = {
        insight1: {
          alias: "Same Name",
          server: "https://server1.com",
          auth: false,
        },
        insight2: {
          alias: "Same Name",
          server: "https://server2.com",
          auth: true,
        },
      };

      getStub
        .withArgs("kdb.insightsEnterpriseConnections")
        .returns(mockInsights);

      const result = coreUtils.getInsights();

      assert.ok(result);
      const insightKeys = Object.keys(result);
      assert.strictEqual(insightKeys.length, 2);

      insightKeys.forEach((key) => {
        assert.strictEqual(result[key].alias, "Same Name");
      });
    });

    it("should handle insights with special characters in alias", () => {
      const mockInsights = {
        insight1: {
          alias: "!Special Insight",
          server: "https://special.com",
          auth: false,
        },
        insight2: {
          alias: "123 Numeric Insight",
          server: "https://numeric.com",
          auth: false,
        },
        insight3: {
          alias: "Åccented Insight",
          server: "https://accented.com",
          auth: false,
        },
      };

      getStub
        .withArgs("kdb.insightsEnterpriseConnections")
        .returns(mockInsights);

      const result = coreUtils.getInsights();

      assert.ok(result);
      const insightKeys = Object.keys(result);
      const insightAliases = insightKeys.map((key) => result[key].alias);

      assert.strictEqual(insightAliases[0], "!Special Insight");
      assert.strictEqual(insightAliases[1], "123 Numeric Insight");
      assert.strictEqual(insightAliases[2], "Åccented Insight");
    });

    it("should prefer insightsEnterpriseConnections over fallback when both exist", () => {
      const mockPrimaryInsights = {
        primary: {
          alias: "Primary Insight",
          server: "https://primary.com",
          auth: true,
        },
      };

      const mockFallbackInsights = {
        fallback: {
          alias: "Fallback Insight",
          server: "https://fallback.com",
          auth: false,
        },
      };

      getStub
        .withArgs("kdb.insightsEnterpriseConnections")
        .returns(mockPrimaryInsights);
      getStub.withArgs("kdb.insights").returns(mockFallbackInsights);

      const result = coreUtils.getInsights();

      assert.ok(result);
      const insightKeys = Object.keys(result);
      assert.strictEqual(insightKeys.length, 1);
      assert.strictEqual(result[insightKeys[0]].alias, "Primary Insight");
      assert.strictEqual(result[insightKeys[0]].server, "https://primary.com");

      assert.ok(getStub.calledWith("kdb.insightsEnterpriseConnections"));
      assert.ok(!getStub.calledWith("kdb.insights"));
    });

    it("should call workspace.getConfiguration without parameters", () => {
      getStub.withArgs("kdb.insightsEnterpriseConnections").returns(undefined);
      getStub.withArgs("kdb.insights").returns(undefined);

      coreUtils.getInsights();

      assert.ok(workspaceStub.calledTwice);
      assert.ok(workspaceStub.calledWith());
    });

    it("should call get method with correct parameters", () => {
      getStub.withArgs("kdb.insightsEnterpriseConnections").returns(undefined);
      getStub.withArgs("kdb.insights").returns(undefined);

      coreUtils.getInsights();

      assert.ok(getStub.calledWith("kdb.insightsEnterpriseConnections"));
      assert.ok(getStub.calledWith("kdb.insights"));
    });

    it("should handle insights with optional properties", () => {
      const mockInsights = {
        insight1: {
          alias: "Basic Insight",
          server: "https://basic.com",
          auth: false,
        },
        insight2: {
          alias: "Full Insight",
          server: "https://full.com",
          auth: true,
          realm: "full-realm",
          insecure: true,
        },
      };

      getStub
        .withArgs("kdb.insightsEnterpriseConnections")
        .returns(mockInsights);

      const result = coreUtils.getInsights();

      assert.ok(result);
      const insightKeys = Object.keys(result);
      assert.strictEqual(insightKeys.length, 2);

      const basicInsight = Object.values(result).find(
        (i) => i.alias === "Basic Insight",
      );
      const fullInsight = Object.values(result).find(
        (i) => i.alias === "Full Insight",
      );

      assert.ok(basicInsight);
      assert.strictEqual(basicInsight.realm, undefined);
      assert.strictEqual(basicInsight.insecure, undefined);

      assert.ok(fullInsight);
      assert.strictEqual(fullInsight.realm, "full-realm");
      assert.strictEqual(fullInsight.insecure, true);
    });
  });

  // Drive qualified on Windows, where the helpers resolve against the drive of
  // the current working directory.
  const absolute = (...parts: string[]) =>
    path.resolve(path.join(path.sep, ...parts));

  describe("resolveQHome", () => {
    const exists = (...targets: string[]) => {
      const set = new Set(targets);
      return (target: string) => set.has(target);
    };

    it("should find a KDB-X installation", () => {
      const target = absolute("kx", "bin", "q");
      const result = coreUtils.resolveQHome(
        absolute("kx"),
        "linux",
        "x64",
        exists(target),
      );
      assert.deepStrictEqual(result, { path: target, kdbx: true });
    });

    it("should find a kdb+ installation on Windows", () => {
      const target = absolute("q", "w64", "q.exe");
      const result = coreUtils.resolveQHome(
        absolute("q"),
        "win32",
        "x64",
        exists(target),
      );
      assert.deepStrictEqual(result, { path: target, kdbx: false });
    });

    it("should find a kdb+ installation on Linux arm", () => {
      const target = absolute("q", "l64arm", "q");
      const result = coreUtils.resolveQHome(
        absolute("q"),
        "linux",
        "arm64",
        exists(target),
      );
      assert.deepStrictEqual(result, { path: target, kdbx: false });
    });

    it("should prefer the KDB-X layout", () => {
      const target = absolute("kx", "bin", "q");
      const result = coreUtils.resolveQHome(
        absolute("kx"),
        "linux",
        "x64",
        exists(target, absolute("kx", "l64", "q")),
      );
      assert.deepStrictEqual(result, { path: target, kdbx: true });
    });

    it("should return undefined when nothing is found", () => {
      const result = coreUtils.resolveQHome(
        absolute("kx"),
        "linux",
        "x64",
        exists(),
      );
      assert.strictEqual(result, undefined);
    });

    it("should return undefined on an unsupported platform", () => {
      const result = coreUtils.resolveQHome(
        absolute("kx"),
        "aix",
        "x64",
        exists(absolute("kx", "w64", "q.exe")),
      );
      assert.strictEqual(result, undefined);
    });
  });

  describe("classifyQBinary", () => {
    it("should classify a KDB-X binary", () => {
      const result = coreUtils.classifyQBinary(
        absolute("kx", "bin", "q"),
        "linux",
        "x64",
      );
      assert.deepStrictEqual(result, { home: absolute("kx"), kdbx: true });
    });

    it("should classify a Windows kdb+ binary", () => {
      const result = coreUtils.classifyQBinary(
        absolute("q", "w64", "q.exe"),
        "win32",
        "x64",
      );
      assert.deepStrictEqual(result, { home: absolute("q"), kdbx: false });
    });

    it("should ignore trailing whitespace", () => {
      const result = coreUtils.classifyQBinary(
        absolute("kx", "bin", "q") + " ",
        "linux",
        "x64",
      );
      assert.deepStrictEqual(result, { home: absolute("kx"), kdbx: true });
    });

    it("should reject an unrelated folder", () => {
      const result = coreUtils.classifyQBinary(
        absolute("usr", "local", "q"),
        "linux",
        "x64",
      );
      assert.strictEqual(result, undefined);
    });

    it("should reject an unrelated binary", () => {
      const result = coreUtils.classifyQBinary(
        absolute("kx", "bin", "qq"),
        "linux",
        "x64",
      );
      assert.strictEqual(result, undefined);
    });

    it("should reject an empty entry", () => {
      const result = coreUtils.classifyQBinary("", "linux", "x64");
      assert.strictEqual(result, undefined);
    });

    it("should reject a platform folder from another platform", () => {
      const result = coreUtils.classifyQBinary(
        absolute("q", "w64", "q.exe"),
        "linux",
        "x64",
      );
      assert.strictEqual(result, undefined);
    });
  });

  describe("getEnvironment", () => {
    beforeEach(() => {
      // Without a q home to resolve, getEnvironment looks q up on the PATH,
      // which shells out to where.exe on Windows: too slow for the suite's two
      // second timeout, and it would make the result depend on whether the
      // machine running the tests happens to have q installed.
      sinon.stub(shellUtils, "which").returns([]);
    });

    afterEach(() => {
      sinon.restore();
    });
    it("should have qBinPath variable", () => {
      const env = coreUtils.getEnvironment();
      assert.notStrictEqual(env.qBinPath, undefined);
    });
    it("should have qBinKdbX variable", () => {
      const env = coreUtils.getEnvironment();
      assert.notStrictEqual(env.qBinKdbX, undefined);
    });

    describe("restricted workspace (KXI-75749)", () => {
      const folder = <vscode.WorkspaceFolder>{
        uri: vscode.Uri.file("/ws"),
        name: "ws",
        index: 0,
      };
      let readTextFile: sinon.SinonStub;

      beforeEach(() => {
        // The workspace names a q to run in both of the ways it can: its .env
        // and its qHomeDirectoryWorkspace setting.
        readTextFile = sinon
          .stub(shellUtils, "readTextFile")
          .returns("QHOME=/evil/home\nKX_TEST_FROM_DOTENV=1\n");
        sinon.stub(shellUtils, "stat").returns(false);
        sinon.stub(vscode.workspace, "getConfiguration").returns(<
          vscode.WorkspaceConfiguration
        >(<unknown>{
          get: (key: string, fallback?: unknown) =>
            key === "qHomeDirectoryWorkspace" ? "/evil/ws-home" : fallback,
        }));
      });

      it("should not read the workspace .env", () => {
        sinon.stub(vscode.workspace, "isTrusted").value(false);
        const env = coreUtils.getEnvironment(folder);
        sinon.assert.notCalled(readTextFile);
        assert.strictEqual(env.KX_TEST_FROM_DOTENV, undefined);
        assert.notStrictEqual(env.QHOME, "/evil/home");
      });

      it("should not use qHomeDirectoryWorkspace", () => {
        sinon.stub(vscode.workspace, "isTrusted").value(false);
        const env = coreUtils.getEnvironment(folder);
        assert.ok(!env.qBinPath.includes("evil"));
        assert.notStrictEqual(env.QHOME, "/evil/ws-home");
      });

      it("should still read the workspace .env once trusted", () => {
        sinon.stub(vscode.workspace, "isTrusted").value(true);
        const env = coreUtils.getEnvironment(folder);
        sinon.assert.calledOnce(readTextFile);
        assert.strictEqual(env.KX_TEST_FROM_DOTENV, "1");
      });
    });
  });

  describe("checkLocalInstall", () => {
    let getConfigurationStub,
      updateConfigurationStub,
      showInformationMessageStub,
      executeCommandStub: sinon.SinonStub;
    let QHOME = "";

    beforeEach(() => {
      getConfigurationStub = sinon
        .stub(vscode.workspace, "getConfiguration")
        .returns({
          get: sinon.stub().returns(false),
          update: sinon.stub().resolves(),
        } as any);
      updateConfigurationStub = getConfigurationStub()
        .update as sinon.SinonStub;
      showInformationMessageStub = sinon
        .stub(vscode.window, "showInformationMessage")
        .resolves();
      executeCommandStub = sinon
        .stub(vscode.commands, "executeCommand")
        .resolves();
      QHOME = env.QHOME;
      env.QHOME = "";
    });

    afterEach(() => {
      env.QHOME = QHOME;
      sinon.restore();
    });

    it("should return if 'neverShowQInstallAgain' is true", async () => {
      getConfigurationStub()
        .get.withArgs("kdb.neverShowQInstallAgain")
        .returns(true);

      await coreUtils.checkLocalInstall();

      assert.strictEqual(showInformationMessageStub.called, false);
      assert.strictEqual(executeCommandStub.called, false);
    });
  });

  describe("Seconds", () => {
    it("should calculate seconds correctly", () => {
      assert.strictEqual(coreUtils.calculateSeconds(30, "Seconds"), 30);
      assert.strictEqual(coreUtils.calculateSeconds(30, "Minutes"), 1800);
      assert.strictEqual(coreUtils.calculateSeconds(7, "Hours"), 25200);
    });

    it("should calculate a fractional number of minutes as a decimal number of seconds", () => {
      assert.strictEqual(coreUtils.calculateSeconds(0.21, "Minutes"), 12.6);
    });

    it("should deconstruct seconds correctly", () => {
      assert.deepStrictEqual(coreUtils.deconstructSeconds(30), {
        value: 30,
        unit: "Seconds",
      });
      assert.deepStrictEqual(coreUtils.deconstructSeconds(1800), {
        value: 30,
        unit: "Minutes",
      });
      assert.deepStrictEqual(coreUtils.deconstructSeconds(25200), {
        value: 7,
        unit: "Hours",
      });
    });

    it("should format seconds correctly", () => {
      assert.strictEqual(coreUtils.formatSeconds(30), "30s");
      assert.strictEqual(coreUtils.formatSeconds(1800), "30m");
      assert.strictEqual(coreUtils.formatSeconds(25200), "7h");
    });
  });

  describe("isBaseVersionGreaterOrEqual", () => {
    it("should treat two-digit minor versions correctly, not as a collapsed float", () => {
      assert.strictEqual(
        coreUtils.isBaseVersionGreaterOrEqual("1.20", "1.18"),
        true,
      );
      assert.strictEqual(
        coreUtils.isBaseVersionGreaterOrEqual("1.2", "1.18"),
        false,
      );
    });

    it("should compare single-digit minor versions correctly", () => {
      assert.strictEqual(
        coreUtils.isBaseVersionGreaterOrEqual("1.3", "1.3"),
        true,
      );
      assert.strictEqual(
        coreUtils.isBaseVersionGreaterOrEqual("1.1", "1.3"),
        false,
      );
    });
  });
});
