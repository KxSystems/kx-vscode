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

import { commands } from "vscode";

import { setActiveTarget } from "../classes/activeTarget";
import { ConnectionConsole } from "../classes/connectionConsole";
import { LocalConnection } from "../classes/localConnection";
import { checkKxdaOnConnect } from "../commands/dataExplorerCommand";
import { ext } from "../extensionVariables";
import { InsightsNode, KdbNode } from "./kdbTreeProvider";
import { setBackendAllowed } from "./kxdaAccess";
import { setMcpAccess } from "./mcp/mcpAccess";
import { startMcpServerIfNeeded, stopMcpServerIfUnused } from "./mcp/mcpServer";
import { InsightsConnection } from "../classes/insightsConnection";
import {
  ExportedConnections,
  Insights,
  kdbAuthMap,
  Server,
} from "../models/connectionsModels";
import { MetaInfoType } from "../models/meta";
import { RowLimit } from "../models/notebook";
import { retrieveConnLabelsNames } from "../utils/connLabel";
import {
  isBaseVersionGreaterOrEqual,
  getInsights,
  getKeyForServerName,
  getServers,
  updateInsights,
  updateServers,
  isQuickAlias,
} from "../utils/core";
import { MessageKind, notify } from "../utils/notifications";
import { resetScratchpadStarted, sanitizeQuery } from "../utils/queryUtils";

const logger = "connectionManagerService";

export class ConnectionManagementService {
  public retrieveConnection(
    connLabel: string,
  ): KdbNode | InsightsNode | undefined {
    return ext.connectionsList.find(
      (connections: KdbNode | InsightsNode) => connLabel === connections.label,
    );
  }

  public retrieveConnectedConnection(
    connLabel: string,
  ): LocalConnection | InsightsConnection | undefined {
    return ext.connectedConnectionList.find(
      (connection: LocalConnection | InsightsConnection) => {
        if (!connLabel) {
          return false;
        }
        const escapedConnLabel = connLabel.replace(
          /[-[\]{}()*+?.,\\^$|#\s]/g,
          "\\$&",
        );
        const regex = new RegExp(
          `\\d+\\.\\d+\\.\\d+\\.\\d+:\\d+ \\[${escapedConnLabel}\\]`,
        );
        return (
          connLabel === connection.connLabel || regex.test(connection.connLabel)
        );
      },
    );
  }

  public retrieveListOfConnectionsNames(): Set<string> {
    return new Set(
      ext.connectionsList.map((conn) => {
        if (conn instanceof KdbNode) {
          return conn.details.serverAlias;
        } else {
          return conn.details.alias;
        }
      }),
    );
  }

  public checkConnAlias(
    alias: string,
    isInsights: boolean,
    localAlreadyExists?: boolean,
  ): string {
    if (isInsights) {
      return alias !== "local" ? alias : "localInsights";
    } else {
      return localAlreadyExists && alias === "local" ? alias + "KDB" : alias;
    }
  }

  public isKdbConnection(connection: KdbNode | InsightsNode): boolean {
    return connection instanceof KdbNode;
  }

  public isConnected(connLabel: string): boolean {
    const escapedConnLabel = connLabel.replace(
      /[-[\]{}()*+?.,\\^$|#\s]/g,
      "\\$&",
    );
    const regex = new RegExp(
      `\\d+\\.\\d+\\.\\d+\\.\\d+:\\d+ \\[${escapedConnLabel}\\]`,
    );
    return (
      ext.connectedContextStrings.includes(connLabel) ||
      ext.connectedContextStrings.some((context) => regex.test(context))
    );
  }

  public retrieveLocalConnectionString(connection: KdbNode): string {
    return connection.details.serverName + ":" + connection.details.serverPort;
  }

  public removeConnectionFromContextString(connLabel: string): void {
    const index = ext.connectedContextStrings.indexOf(connLabel);
    if (index > -1) {
      ext.connectedContextStrings.splice(index, 1);
    }
  }

  public async connect(connLabel: string): Promise<void> {
    /* c8 ignore start */
    try {
      const connection = this.retrieveConnection(connLabel);
      if (!connection) {
        this.connectFailBehaviour(
          connLabel,
          new Error(`Connection ${connLabel} not found.`),
        );
        return;
      }
      if (connection instanceof KdbNode) {
        const connectionString = this.retrieveLocalConnectionString(connection);
        const authCredentials = connection.details.auth
          ? await ext.secretSettings.getAuthData(connection.children[0])
          : undefined;
        const localConnection = new LocalConnection(
          connectionString,
          connLabel,
          retrieveConnLabelsNames(connection),
          authCredentials ? authCredentials.split(":") : undefined,
          connection.details.tls,
        );
        const conn = await localConnection.connect();
        if (conn) {
          notify(
            `Connection established successfully to: ${connLabel}`,
            MessageKind.DEBUG,
            { logger },
          );

          ext.connectedConnectionList.push(localConnection);
          void checkKxdaOnConnect(localConnection);

          this.connectSuccessBehaviour(connection);
        }
      } else {
        ext.context.secrets.delete(connection.details.alias);
        const insightsConn: InsightsConnection = new InsightsConnection(
          connLabel,
          connection,
        );
        await insightsConn.connect();
        if (insightsConn.connected) {
          notify(
            `Connection established successfully to: ${connLabel}`,
            MessageKind.DEBUG,
            {
              logger,
              params: { insightsVersion: insightsConn.insightsVersion },
            },
          );
          ext.connectedConnectionList.push(insightsConn);
          this.connectSuccessBehaviour(connection);
        } else {
          this.connectFailBehaviour(connLabel);
        }
      }
    } catch (error) {
      this.connectFailBehaviour(connLabel, error);
    }
    /* c8 ignore stop */
  }

  public setActiveConnection(node: KdbNode | InsightsNode): void {
    const connection = this.retrieveConnectedConnection(node.label);
    if (!connection) {
      return;
    }
    commands.executeCommand("setContext", "kdb.connected.active", [
      `${node.label}`,
    ]);
    notify("Connection activated.", MessageKind.DEBUG, { logger });
    commands.executeCommand("setContext", "kdb.pythonEnabled", true);

    if (ext.activeConnection) {
      ext.activeConnection.setInactive();
    }

    ext.activeConnection = connection;
    ext.connectionNode = node;
    ext.serverProvider.reload();

    ext.activeConnection.setActive();
    setActiveTarget({ kind: "connection", connLabel: node.label });
  }

  // Clears the active connection without disconnecting it — used when a REPL
  // becomes the active target, so no connection shows as active (green).
  public clearActiveConnection(): void {
    if (!ext.activeConnection) {
      return;
    }
    ext.activeConnection.setInactive();
    ext.activeConnection = undefined;
    ext.connectionNode = undefined;
    commands.executeCommand("setContext", "kdb.connected.active", false);
    commands.executeCommand("setContext", "kdb.pythonEnabled", false);
    ext.serverProvider.reload();
  }

  public disconnect(connLabel: string): void {
    const connection = this.retrieveConnectedConnection(connLabel);
    if (!connection) {
      return;
    }
    connection.disconnect();
    this.disconnectBehaviour(connection);
  }

  public async removeConnection(
    connNode: KdbNode | InsightsNode,
  ): Promise<void> {
    const isConnected = this.isConnected(connNode.label);
    if (isConnected) {
      this.removeConnectionFromContextString(connNode.label);
      this.disconnect(connNode.label);
    }
    // A deleted connection loses its MCP access, and leave to load the Data
    // Explorer's backend, even if re-added later
    await setMcpAccess(connNode.label, false);
    await setBackendAllowed(connNode.label, false);
    await stopMcpServerIfUnused();
    let kind = ".kdb";
    if (connNode instanceof InsightsNode) {
      const insights = getInsights();
      const key = getKeyForServerName(connNode.details.alias);
      if (insights && insights[key]) {
        const uInsights = Object.keys(insights).filter((insight) => {
          return insight !== key;
        });

        const updatedInsights: Insights = {};
        uInsights.forEach((insight) => {
          updatedInsights[insight] = insights[insight];
        });

        await updateInsights(updatedInsights);
        ext.serverProvider.refreshInsights(updatedInsights);

        kind = ".ie";
      }
    } else {
      const servers: Server | undefined = getServers();

      const key = getKeyForServerName(connNode.details.serverAlias || "");
      if (servers != undefined && servers[key]) {
        const uServers = Object.keys(servers).filter((server) => {
          return server !== key;
        });

        const updatedServers: Server = {};
        uServers.forEach((server) => {
          updatedServers[server] = servers[server];
        });

        await updateServers(updatedServers);
        ext.serverProvider.refresh(updatedServers);
      }
    }
    notify(`Connection ${connNode.label} removed`, MessageKind.DEBUG, {
      logger,
      telemetry: "Connection.Delete" + kind,
    });
  }

  public connectSuccessBehaviour(connNode: KdbNode | InsightsNode): void {
    ext.latestLblsChanged.length = 0;
    ext.latestLblsChanged.push(...retrieveConnLabelsNames(connNode));
    ext.connectedContextStrings.push(connNode.label);
    commands.executeCommand(
      "setContext",
      "kdb.connected",
      ext.connectedContextStrings,
    );
    this.createConnectionConsole(connNode.label);
    this.setActiveConnection(connNode);
    ext.connectionNode = connNode;
    ext.serverProvider.reload();
    // Connecting an MCP-allowed connection starts the MCP server
    if (connNode instanceof KdbNode) {
      void startMcpServerIfNeeded();
    }
  }

  private createConnectionConsole(connLabel: string): void {
    ext.connectionConsoles.get(connLabel)?.dispose();
    const console = new ConnectionConsole(connLabel, () =>
      this.disconnect(connLabel),
    );
    ext.connectionConsoles.set(connLabel, console);
    // Reveal the new console, leaving the caret where it is.
    console.reveal();
  }

  public connectFailBehaviour(connLabel: string, error?: unknown): void {
    notify(`Connection to ${connLabel} failed.`, MessageKind.ERROR, {
      logger,
      params: error,
    });
  }

  public disconnectBehaviour(
    connection: LocalConnection | InsightsConnection,
  ): void {
    const connType = connection instanceof LocalConnection ? "KDB" : "Insights";
    ext.connectionConsoles.get(connection.connLabel)?.dispose();
    ext.connectionConsoles.delete(connection.connLabel);
    ext.connectedConnectionList.splice(
      ext.connectedConnectionList.indexOf(connection),
      1,
    );
    void stopMcpServerIfUnused();
    ext.connectedContextStrings.splice(
      ext.connectedContextStrings.indexOf(connection.connLabel),
      1,
    );
    commands.executeCommand(
      "setContext",
      "kdb.connected",
      ext.connectedContextStrings,
    );
    if (ext.activeConnection === connection) {
      ext.activeConnection.setInactive();
      ext.activeConnection = undefined;
      ext.connectionNode = undefined;
      commands.executeCommand("setContext", "kdb.connected.active", false);
      commands.executeCommand("setContext", "kdb.pythonEnabled", false);
    }
    notify(`Connection closed: ${connection.connLabel}`, MessageKind.DEBUG, {
      logger,
    });
    ext.serverProvider.reload();
  }

  public async executeQuery(
    command: string,
    connLabel?: string,
    context?: string,
    stringify?: boolean,
    isPython?: boolean,
    timeout?: number,
    requestID?: string,
    rowLimit?: RowLimit,
  ): Promise<any> {
    let selectedConn;
    if (connLabel) {
      selectedConn = this.retrieveConnectedConnection(connLabel);
    } else {
      if (!ext.activeConnection) {
        return;
      }
      selectedConn = ext.activeConnection;
    }
    if (!selectedConn) {
      return;
    }
    command = sanitizeQuery(command);
    if (selectedConn instanceof LocalConnection) {
      return await selectedConn.executeQuery(
        command,
        context,
        stringify,
        isPython,
        rowLimit,
      );
    } else {
      return await selectedConn.getScratchpadQuery(
        command,
        context,
        isPython,
        !stringify,
        timeout,
        requestID,
        rowLimit,
      );
    }
  }

  public async resetScratchpad(connLabel?: string): Promise<void> {
    let conn: InsightsConnection | undefined;
    if (connLabel) {
      const retrievedConn = this.retrieveConnectedConnection(connLabel);
      if (retrievedConn instanceof InsightsConnection) {
        conn = retrievedConn;
      } else {
        notify(
          "Please connect to an Insights connection to use this feature.",
          MessageKind.ERROR,
          { logger },
        );
        return;
      }
    }
    if (!conn) {
      if (
        !ext.activeConnection ||
        !(ext.activeConnection instanceof InsightsConnection)
      ) {
        notify(
          "Please activate an Insights connection to use this feature.",
          MessageKind.ERROR,
          { logger },
        );
        return;
      }
      conn = ext.activeConnection;
    }

    if (
      conn.insightsVersion &&
      isBaseVersionGreaterOrEqual(conn.insightsVersion, "1.13")
    ) {
      const confirmationPrompt = `Reset Scratchpad? All data in the ${conn.connLabel} Scratchpad will be lost, and variables will be reset.`;
      const selection = await notify(
        confirmationPrompt,
        MessageKind.INFO,
        {},
        "Yes",
        "No",
      );

      if (selection === "Yes") {
        await conn.resetScratchpad();
        resetScratchpadStarted(conn.connLabel);
      } else {
        notify("The user canceled the scratchpad reset.", MessageKind.DEBUG, {
          logger,
        });
        return;
      }
    } else {
      notify(
        "Please connect to an Insights connection with version 1.13 or higher.",
        MessageKind.ERROR,
        { logger },
      );
    }
  }

  public async refreshAllGetMetas(): Promise<void> {
    if (ext.connectedConnectionList.length > 0) {
      const promises = ext.connectedConnectionList.map(async (connection) => {
        if (connection instanceof InsightsConnection) {
          await connection.getMeta();
        }
      });
      await Promise.all(promises);
    }
  }

  public async refreshGetMeta(connLabel: string): Promise<void> {
    const connection = this.retrieveConnectedConnection(connLabel);
    if (connection instanceof InsightsConnection) {
      await connection.getMeta();
    }
  }

  public getMetaInfoType(value: string): MetaInfoType | undefined {
    return MetaInfoType[value as keyof typeof MetaInfoType];
  }

  public retrieveMetaContent(
    connLabel: string,
    metaTypeString: string,
  ): string {
    const metaType = this.getMetaInfoType(metaTypeString.toUpperCase());
    if (!metaType) {
      notify(
        "The meta info type that you try to open is not valid",
        MessageKind.ERROR,
        { logger },
      );
      return "";
    }
    const connection = this.retrieveConnectedConnection(connLabel);
    if (!connection) {
      notify(
        "The connection that you try to open meta info is not connected",
        MessageKind.ERROR,
        { logger },
      );
      return "";
    }
    if (connection instanceof LocalConnection) {
      notify(
        "The connection that you try to open meta info is not an Insights connection",
        MessageKind.ERROR,
        { logger },
      );
      return "";
    }

    return connection.returnMetaObject(metaType);
  }

  public async retrieveUserPass() {
    for (const connection of ext.connectionsList) {
      if (connection instanceof KdbNode) {
        const authCredentials = await ext.secretSettings.getAuthData(
          connection.children[0],
        );
        if (authCredentials) {
          const [username, password] = authCredentials.split(":");
          const authMap: kdbAuthMap = {
            [connection.children[0]]: {
              username,
              password,
            },
          };
          ext.kdbAuthMap.push(authMap);
        }
      }
    }
  }

  public async retrieveInsightsConnVersion(connLabel: string): Promise<string> {
    const connection = this.retrieveConnectedConnection(connLabel);
    if (!connection || !(connection instanceof InsightsConnection)) {
      return "0";
    }
    return connection.insightsVersion ? connection.insightsVersion : "0";
  }

  public async retrieveInsightsConnQEEnabled(
    connLabel: string,
  ): Promise<string | undefined> {
    const connection = this.retrieveConnectedConnection(connLabel);

    if (
      connection instanceof InsightsConnection &&
      connection.apiConfig?.queryEnvironmentsEnabled !== undefined
    ) {
      return connection.apiConfig.queryEnvironmentsEnabled
        ? "Enabled"
        : "Disabled";
    }

    return undefined;
  }

  public exportConnection(connLabel?: string, includeAuth?: boolean): string {
    const exportedContent: ExportedConnections = {
      connections: {
        Insights: [],
        KDB: [],
      },
    };
    if (connLabel) {
      const connection = this.retrieveConnection(connLabel);
      if (!connection) {
        return "";
      }
      if (connection instanceof KdbNode) {
        if (!isQuickAlias(connection.details.serverAlias))
          exportedContent.connections.KDB.push(connection.details);
      } else {
        exportedContent.connections.Insights.push(connection.details);
      }
    } else {
      ext.connectionsList.forEach((connection) => {
        if (connection instanceof KdbNode) {
          if (!isQuickAlias(connection.details.serverAlias))
            exportedContent.connections.KDB.push(connection.details);
        } else {
          exportedContent.connections.Insights.push(connection.details);
        }
      });
    }

    if (exportedContent.connections.KDB.length > 0) {
      for (const kdbConn of exportedContent.connections.KDB) {
        if (!includeAuth) {
          kdbConn.auth = false;
          kdbConn.username = undefined;
          kdbConn.password = undefined;
        } else {
          const auth = ext.kdbAuthMap.find((auth) => {
            return Object.keys(auth)[0] === kdbConn.serverAlias;
          });
          if (auth) {
            kdbConn.auth = true;
            kdbConn.username = auth[kdbConn.serverAlias].username;
            kdbConn.password = auth[kdbConn.serverAlias].password;
          }
        }
      }
    }
    ext.kdbAuthMap.length = 0;
    return exportedContent.connections.Insights.length === 0 &&
      exportedContent.connections.KDB.length === 0
      ? ""
      : JSON.stringify(exportedContent, null, 2);
  }
}
