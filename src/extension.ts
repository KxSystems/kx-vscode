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

import { env } from "node:process";
import path from "path";
import * as vscode from "vscode";
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  TransportKind,
} from "vscode-languageclient/node";

import { initActiveTargetTracking } from "./classes/activeTargetTracker";
import { OPEN_RESULTS_HINT } from "./classes/connectionConsole";
import { connectBuildTools, lintCommand } from "./commands/buildToolsCommand";
import { connectClientCommands } from "./commands/clientCommand";
import {
  copyExplorerSelection,
  drillIntoExplorerCell,
  fitAllExplorerColumns,
  fitExplorerColumn,
  openDataExplorer,
  resetBackendPermissions,
  resetExplorerColumnWidths,
} from "./commands/dataExplorerCommand";
import {
  debugFile,
  registerDebugger,
  showValueInConsole,
} from "./commands/debugCommand";
import {
  allowMcpAccess,
  generateMcpConfig,
  regenerateMcpToken,
  removeAllMcpAccessCommand,
  removeMcpAccess,
} from "./commands/mcpCommand";
import { convertDataSources } from "./commands/queryCommand";
import {
  activeConnection,
  addAuthConnection,
  addInsightsConnection,
  addKdbConnection,
  addNewConnection,
  connect,
  copyQuery,
  disconnect,
  editConnection,
  editInsightsConnection,
  editKdbConnection,
  enableTLS,
  executeQuery,
  exportConnections,
  importConnections,
  openMeta,
  refreshGetMeta,
  removeConnection,
  rerunQuery,
  resetScratchpad,
} from "./commands/serverCommand";
import { installKdbX, showWelcome } from "./commands/setupCommand";
import {
  ConnectionLensProvider,
  connectWorkspaceCommands,
  getActiveFileUri,
  pickConnection,
  pickTarget,
  pickTimeout,
  resetScratchpadFromEditor,
  runActiveEditor,
  setServerForUri,
  startRepl,
  startReplInFolder,
} from "./commands/workspaceCommand";
import { ext } from "./extensionVariables";
import { CommandRegistration } from "./models/commandRegistration";
import {
  InsightDetails,
  Insights,
  Server,
  ServerDetails,
} from "./models/connectionsModels";
import { ExecutionTypes } from "./models/execution";
import { createDefaultQueryFile } from "./models/query";
import { QueryResult } from "./models/queryResult";
import { ChartEditorProvider } from "./services/chartEditorProvider";
import { CompletionProvider } from "./services/completionProvider";
import { DataSourceConverterProvider } from "./services/dataSourceConverterProvider";
import { HelpFeedbackProvider } from "./services/helpFeedbackProvider";
import {
  InsightsMetaNode,
  InsightsNode,
  KdbNode,
  KdbTreeProvider,
  MetaObjectPayloadNode,
} from "./services/kdbTreeProvider";
import { kdbMcpServer, registerMcpServer } from "./services/mcp/mcpServer";
import { KxNotebookController } from "./services/notebookController";
import {
  inputVariable,
  KxNotebookTargetActionProvider,
  trackNotebookOnRepl,
  trackNotebookRowLimit,
  pickRowLimit,
  pickRowLimitFrom,
  ROW_LIMIT_PRESETS,
} from "./services/notebookProviders";
import { KxNotebookSerializer } from "./services/notebookSerializer";
import { QueryEditorProvider } from "./services/queryEditorProvider";
import {
  QueryHistoryProvider,
  QueryHistoryTreeItem,
} from "./services/queryHistoryProvider";
import { QuickFixProvider } from "./services/quickFixProvider";
import { KdbResultsViewProvider } from "./services/resultsPanelProvider";
import {
  FileTreeItem,
  WorkspaceTreeProvider,
} from "./services/workspaceTreeProvider";
import {
  createNewLabel,
  deleteLabel,
  getWorkspaceLabels,
  getWorkspaceLabelsConnMap,
  renameLabel,
  setLabelColor,
} from "./utils/connLabel";
import {
  checkLocalInstall,
  checkOpenSslInstalled,
  getInsights,
  getServers,
  hasWorkspaceOrShowOption,
} from "./utils/core";
import { handleFeedbackSurvey } from "./utils/feedbackSurveyUtils";
import { getIconPath } from "./utils/iconsUtils";
import { MessageKind, notify, Runner } from "./utils/notifications";
import { showRegistrationNotification } from "./utils/registration";
import AuthSettings from "./utils/secretStorage";
import { ExtensionTelemetry } from "./utils/telemetryClient";
import { addWorkspaceFile, openWith, setUriContent } from "./utils/workspace";

const logger = "extension";

// Sets where query results are written — the kdb Results View (true) or the
// connection's output console/Terminal (false) — and mirrors it into a context
// key so the editor-toolbar selector reflects the current destination. When
// switching to the Results View, reveal it so results are immediately visible.
function setResultsDestination(showInView: boolean) {
  ext.isResultsTabVisible = showInView;
  vscode.commands.executeCommand(
    "setContext",
    "kdb.showResultsInView",
    showInView,
  );
  if (showInView) {
    vscode.commands.executeCommand(`${KdbResultsViewProvider.viewType}.focus`);
  }
}

let client: LanguageClient;

export async function activate(context: vscode.ExtensionContext) {
  ext.context = context;
  ext.outputChannel = vscode.window.createOutputChannel("kdb", { log: true });
  ext.openSslVersion = await checkOpenSslInstalled();

  const extensionPackage = context.extension.packageJSON;
  const extensionVersion = extensionPackage.version || "unknown";
  const aiConnString = extensionPackage.aiConnString;

  const isRCExtension = extensionVersion.includes("rc");
  const enableTelemetry = isRCExtension
    ? false
    : vscode.workspace.getConfiguration("telemetry").get("telemetryLevel") !==
      "off";

  ext.telemetry = new ExtensionTelemetry(aiConnString, enableTelemetry);

  getWorkspaceLabelsConnMap();
  getWorkspaceLabels();

  // clear necessary contexts
  vscode.commands.executeCommand("setContext", "kdb.connected.active", false);
  vscode.commands.executeCommand("setContext", "kdb.pythonEnabled", false);
  vscode.commands.executeCommand("setContext", "kdb.connected", []);
  vscode.commands.executeCommand("setContext", "kdb.kdbQHCopyList", []);

  // Default query results to the output console (Terminal), not the view.
  setResultsDestination(false);

  const servers: Server | undefined = getServers();
  const insights: Insights | undefined = getInsights();

  ext.serverProvider = new KdbTreeProvider(servers!, insights!);
  ext.queryHistoryProvider = new QueryHistoryProvider();
  ext.resultsViewProvider = new KdbResultsViewProvider(
    ext.context.extensionUri,
  );
  ext.scratchpadTreeProvider = new WorkspaceTreeProvider(
    "**/*.kdb.{q,py,sql}",
    "scratchpad",
  );
  ext.queryTreeProvider = new WorkspaceTreeProvider(
    "**/*.kxquery",
    "datasource",
  );

  vscode.commands.executeCommand("setContext", "kdb.QHOME", env.QHOME);

  vscode.window.registerTreeDataProvider("kdb-servers", ext.serverProvider);

  vscode.window.registerTreeDataProvider(
    "kdb-query-history",
    ext.queryHistoryProvider,
  );
  vscode.window.registerTreeDataProvider(
    "kdb-scratchpad-explorer",
    ext.scratchpadTreeProvider,
  );
  vscode.window.registerTreeDataProvider(
    "kdb-query-explorer",
    ext.queryTreeProvider,
  );

  vscode.window.registerTreeDataProvider(
    "kdb-help-feedback-view",
    new HelpFeedbackProvider(),
  );

  // initialize the secret store
  AuthSettings.init(context);
  ext.secretSettings = AuthSettings.instance;

  registerAllExtensionCommands();
  registerDebugger(context);
  registerMcpServer(context);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      KdbResultsViewProvider.viewType,
      ext.resultsViewProvider,
      { webviewOptions: { retainContextWhenHidden: true } },
    ),

    QueryEditorProvider.register(context),
    DataSourceConverterProvider.register(),
    ChartEditorProvider.register(context),

    vscode.languages.registerCodeLensProvider(
      { pattern: "**/*.{q,quke,py,sql}" },
      new ConnectionLensProvider(),
    ),

    vscode.languages.registerCodeActionsProvider(
      { language: "q" },
      new QuickFixProvider(),
    ),
    ext.diagnosticCollection,
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("kdb.connectionMap")) {
        ext.queryTreeProvider.reload();
        ext.scratchpadTreeProvider.reload();
      }
      if (event.affectsConfiguration("kdb.connectionLabelsMap")) {
        ext.serverProvider.reload();
      }
      if (event.affectsConfiguration("kdb.connectionLabels")) {
        ext.serverProvider.reload();
      }
    }),
  );

  const lastResult: QueryResult | undefined = undefined;
  const resultSchema = "vscode-kdb-q";
  const resultProvider = new (class
    implements vscode.TextDocumentContentProvider
  {
    onDidChangeEmitter = new vscode.EventEmitter<vscode.Uri>();
    onDidChange = this.onDidChangeEmitter.event;

    provideTextDocumentContent(_uri: vscode.Uri): string {
      const result = lastResult!;

      return result.result;
    }
  })();

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(
      resultSchema,
      resultProvider,
    ),
  );

  context.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(
      { language: "q" },
      new CompletionProvider(),
    ),
  );

  context.subscriptions.push(
    vscode.workspace.registerNotebookSerializer(
      "kx-notebook",
      new KxNotebookSerializer(),
    ),
    (ext.notebookController = new KxNotebookController()),
  );

  context.subscriptions.push(
    vscode.notebooks.registerNotebookCellStatusBarItemProvider(
      "kx-notebook",
      new KxNotebookTargetActionProvider(),
    ),
  );

  // Track the last-focused KX target terminal (REPL or connection console) as
  // the active execution target for unassigned files.
  context.subscriptions.push(initActiveTargetTracking());
  context.subscriptions.push(trackNotebookOnRepl());
  context.subscriptions.push(trackNotebookRowLimit());

  // Make the KDB Results view discoverable from a connection console: the
  // console prints an "Open KDB Results View" hint, which this provider turns
  // into a clickable link (terminals disallow command: hyperlinks directly)
  // that reveals the KDB Results view in the bottom panel.
  const resultsLinkProvider: vscode.TerminalLinkProvider = {
    provideTerminalLinks: (linkContext: vscode.TerminalLinkContext) => {
      const index = linkContext.line.indexOf(OPEN_RESULTS_HINT);
      if (index === -1) {
        return [];
      }
      return [
        {
          startIndex: index,
          length: OPEN_RESULTS_HINT.length,
          tooltip: "Open kdb Results View",
        },
      ];
    },
    handleTerminalLink: () => {
      vscode.commands.executeCommand(
        `${KdbResultsViewProvider.viewType}.focus`,
      );
    },
  };
  context.subscriptions.push(
    vscode.window.registerTerminalLinkProvider(resultsLinkProvider),
  );

  //q language server
  const serverModule = path.join(context.extensionPath, "out", "server.js");
  const debugOptions = { execArgv: ["--nolazy", "--inspect=6009"] };
  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: debugOptions,
    },
  };
  const clientOptions: LanguageClientOptions = {
    documentSelector: [
      {
        language: "q",
      },
      {
        language: "q",
        notebook: { notebookType: "kx-notebook" },
      },
    ],
    synchronize: {
      fileEvents: vscode.workspace.createFileSystemWatcher(
        "**/*.{q,quke,k}",
        true,
        true,
      ),
    },
  };

  client = new LanguageClient(
    "kdb LangServer",
    "kdb Language Server",
    serverOptions,
    clientOptions,
  );
  ext.client = client;

  context.subscriptions.push(
    client.onNotification("notify", (params) =>
      notify(params.message, params.kind, params.options),
    ),
  );

  await client.start();
  connectClientCommands(context, client);
  await connectBuildTools();

  const yamlExtension = vscode.extensions.getExtension("redhat.vscode-yaml");
  if (yamlExtension) {
    const actualSchema = await vscode.workspace
      .getConfiguration()
      .get("yaml.schemas");
    const schemaJSON = {
      "https://code.kx.com/insights/enterprise/packaging/schemas/pipeline.json":
        "*pipelines/*.yaml",
      "https://code.kx.com/insights/enterprise/packaging/schemas/table.json":
        "tables/*.yaml",
      "https://code.kx.com/insights/enterprise/packaging/schemas/deploymentconfig.json":
        "deployment_config.yaml",
      "https://code.kx.com/insights/enterprise/packaging/schemas/router.json":
        "router.yaml",
      "https://code.kx.com/insights/enterprise/packaging/schemas/shard.json":
        "*shard.yaml",
    };
    Object.assign(actualSchema ? actualSchema : {}, schemaJSON);
    await yamlExtension.activate().then(() => {
      vscode.workspace
        .getConfiguration()
        .update(
          "yaml.schemas",
          actualSchema,
          vscode.ConfigurationTarget.Global,
        );
    });
  }
  const authExtension = vscode.extensions.getExtension("KX.kdb-auth");
  if (authExtension) {
    const api = await authExtension.activate();
    if ("auth" in api) {
      notify("Custom authentication activated.", MessageKind.DEBUG, {
        logger,
        telemetry: "Extension.CustomAuth.Activated",
      });
      ext.customAuth = api;
    }
  }

  setTimeout(() => {
    checkLocalInstall();
    showRegistrationNotification();
    handleFeedbackSurvey();
  }, 500);

  notify("kdb extension is now active.", MessageKind.DEBUG, {
    logger,
    telemetry: "Extension.Activated",
  });
}

function registerSetupCommands(): CommandRegistration[] {
  const setupCommands: CommandRegistration[] = [
    { command: "kdb.show.welcome", callback: () => showWelcome() },
    { command: "kdb.install.kdbx", callback: () => installKdbX() },
  ];

  return setupCommands;
}

function registerHelpCommands(): CommandRegistration[] {
  const helpCommands: CommandRegistration[] = [
    {
      command: "kdb.help.openDocumentation",
      callback: () => {
        vscode.commands
          .executeCommand(
            "workbench.extensions.action.showExtensionDetails",
            "KX.kdb",
          )
          .then(undefined, () => {
            notify("Help&Feedback documentation selected.", MessageKind.DEBUG, {
              logger,
              telemetry: "Help.Open.Documentation",
            });
            vscode.commands.executeCommand("extension.open", "KX.kdb");
          });
      },
    },
    {
      command: "kdb.help.suggestFeature",
      callback: () => {
        notify("Help&Feedback suggest a feature selected.", MessageKind.DEBUG, {
          logger,
          telemetry: "Help.Open.SuggestFeature",
        });
        vscode.env.openExternal(vscode.Uri.parse(ext.urlLinks.suggestFeature));
      },
    },
    {
      command: "kdb.help.provideFeedback",
      callback: () => {
        notify("Help&Feedback survey selected.", MessageKind.DEBUG, {
          logger,
          telemetry: "Help.Open.Survey",
        });
        vscode.env.openExternal(vscode.Uri.parse(ext.urlLinks.survey));
      },
    },
    {
      command: "kdb.help.reportBug",
      callback: () => {
        notify("Help&Feedback report a bug selected.", MessageKind.DEBUG, {
          logger,
          telemetry: "Help.Open.ReportBug",
        });
        vscode.env.openExternal(vscode.Uri.parse(ext.urlLinks.reportBug));
      },
    },
  ];

  return helpCommands;
}

function registerResultsPanelCommands(): CommandRegistration[] {
  const resultsCommands: CommandRegistration[] = [
    {
      command: "kdb.resultsPanel.update",
      callback: (
        results: any,
        isInsights: boolean,
        connVersion?: string,
        isPython?: boolean,
      ) => {
        ext.resultsViewProvider.updateResults(
          results,
          isInsights,
          connVersion,
          isPython,
        );
      },
    },
    {
      command: "kdb.resultsPanel.clear",
      callback: () => ext.resultsViewProvider.updateResults(""),
    },
    {
      command: "kdb.resultsPanel.export.csv",
      callback: () => ext.resultsViewProvider.exportToCsv(),
    },
    {
      command: "kdb.dataExplorer.open",
      callback: () => openDataExplorer(),
    },
    {
      command: "kdb.dataExplorer.resetBackendPermissions",
      callback: () => resetBackendPermissions(),
    },
    {
      command: "kdb.dataExplorer.drillInto",
      callback: drillIntoExplorerCell,
    },
    {
      command: "kdb.dataExplorer.copy",
      callback: copyExplorerSelection,
    },
    {
      command: "kdb.dataExplorer.fitColumn",
      callback: fitExplorerColumn,
    },
    {
      command: "kdb.dataExplorer.fitAllColumns",
      callback: fitAllExplorerColumns,
    },
    {
      command: "kdb.dataExplorer.resetColumnWidths",
      callback: resetExplorerColumnWidths,
    },
    {
      // Editor-toolbar selector: route query results to the connection's
      // output console (Terminal).
      command: "kdb.results.destination.terminal",
      callback: () => setResultsDestination(false),
    },
    {
      // Editor-toolbar selector: route query results to the kdb Results View.
      command: "kdb.results.destination.view",
      callback: () => setResultsDestination(true),
    },
  ];

  return resultsCommands;
}

function registerQueryCommands(): CommandRegistration[] {
  const queryCommands: CommandRegistration[] = [
    {
      command: "kdb.query.create",
      callback: async (item: FileTreeItem) => {
        if (hasWorkspaceOrShowOption("adding queries")) {
          const uri = await addWorkspaceFile(
            item ? item.resourceUri : undefined,
            "query",
            ".kxquery",
          );
          await vscode.workspace.openTextDocument(uri);
          await setUriContent(
            uri,
            JSON.stringify(createDefaultQueryFile(), null, 2),
          );
          await openWith(uri, QueryEditorProvider.viewType);
          await vscode.commands.executeCommand(
            "workbench.action.files.save",
            uri,
          );
          await setServerForUri(uri, undefined);
        }
      },
    },
    {
      command: "kdb.query.convert",
      callback: async () => await convertDataSources(),
    },
    {
      command: "kdb.query.refresh",
      callback: () => ext.queryTreeProvider.reload(),
    },
  ];

  return queryCommands;
}

function registerScratchpadCommands(): CommandRegistration[] {
  const scratchpadCommands: CommandRegistration[] = [
    {
      command: "kdb.scratchpad.run",
      callback: async () => {
        await runActiveEditor();
      },
    },
    {
      command: "kdb.scratchpad.reset",
      callback: async (viewItem?: InsightsNode) => {
        const connLabel = viewItem ? viewItem.label : undefined;
        await resetScratchpad(connLabel);
      },
    },
    {
      command: "kdb.scratchpad.editor.reset",
      callback: async () => {
        await resetScratchpadFromEditor();
      },
    },
    {
      command: "kdb.scratchpad.create",
      callback: async (item: FileTreeItem) => {
        if (hasWorkspaceOrShowOption("adding workbooks")) {
          const uri = await addWorkspaceFile(
            item ? item.resourceUri : undefined,
            "workbook",
            ".kdb.q",
          );
          await vscode.workspace.openTextDocument(uri);
          await vscode.window.showTextDocument(uri);
          await vscode.commands.executeCommand(
            "workbench.action.files.save",
            uri,
          );
          await setServerForUri(uri, undefined);
        }
      },
    },
    {
      command: "kdb.scratchpad.python.run",
      callback: async () => {
        await runActiveEditor(ExecutionTypes.PythonQuerySelection);
      },
    },
    {
      command: "kdb.scratchpad.python.run.file",
      callback: async () => {
        await runActiveEditor(ExecutionTypes.PythonQueryFile);
      },
    },
    {
      command: "kdb.scratchpad.python.create",
      callback: async (item: FileTreeItem) => {
        if (hasWorkspaceOrShowOption("adding workbooks")) {
          const uri = await addWorkspaceFile(
            item ? item.resourceUri : undefined,
            "workbook",
            ".kdb.py",
          );
          await vscode.workspace.openTextDocument(uri);
          await vscode.window.showTextDocument(uri);
          await vscode.commands.executeCommand(
            "workbench.action.files.save",
            uri,
          );
          await setServerForUri(uri, undefined);
        }
      },
    },
    {
      command: "kdb.scratchpad.sql.create",
      callback: async (item: FileTreeItem) => {
        if (hasWorkspaceOrShowOption("adding workbooks")) {
          const uri = await addWorkspaceFile(
            item ? item.resourceUri : undefined,
            "workbook",
            ".kdb.sql",
          );
          await vscode.workspace.openTextDocument(uri);
          await vscode.window.showTextDocument(uri);
          await vscode.commands.executeCommand(
            "workbench.action.files.save",
            uri,
          );
          await setServerForUri(uri, undefined);
        }
      },
    },
    {
      command: "kdb.scratchpad.explorer.refresh",
      callback: () => {
        ext.scratchpadTreeProvider.reload();
      },
    },
  ];

  return scratchpadCommands;
}

function registerQueryHistoryCommands(): CommandRegistration[] {
  const queryHistoryCommands: CommandRegistration[] = [
    {
      command: "kdb.queryHistory.clear",
      callback: () => {
        ext.kdbQueryHistoryList.length = 0;
        ext.kdbQueryHistoryNodes.length = 0;
        ext.queryHistoryProvider.refresh();
      },
    },
    {
      command: "kdb.queryHistory.rerun",
      callback: async (viewItem: QueryHistoryTreeItem) => {
        rerunQuery(viewItem.details);
      },
    },
    {
      command: "kdb.queryHistory.copyQuery",
      callback: async (viewItem: QueryHistoryTreeItem) => {
        copyQuery(viewItem.details);
      },
    },
  ];

  return queryHistoryCommands;
}

function registerConnectionsCommands(): CommandRegistration[] {
  const connectionCommands: CommandRegistration[] = [
    {
      command: "kdb.connections.connect",
      callback: async (viewItem?: KdbNode | InsightsNode) => {
        if (!viewItem?.label) {
          return;
        }
        await connect(viewItem.label);
      },
    },
    {
      command: "kdb.connections.connect.via.dialog",
      callback: async (connLabel: string) => {
        await connect(connLabel);
      },
    },
    {
      command: "kdb.connections.setActive",
      callback: async (viewItem?: KdbNode) => {
        if (!viewItem) {
          return;
        }
        activeConnection(viewItem);
      },
    },
    {
      command: "kdb.connections.addAuthentication",
      callback: async (viewItem?: KdbNode) => {
        if (!viewItem?.children?.[0]) {
          return;
        }
        const username = await vscode.window.showInputBox({
          prompt: "Username",
          title: "Add Authentication",
        });
        if (username) {
          const password = await vscode.window.showInputBox({
            prompt: "Password",
            title: "Add Authentication",
            password: true,
          });
          if (password) {
            await addAuthConnection(viewItem.children[0], username, password);
          }
        }
      },
    },
    {
      command: "kdb.connections.enableTLS",
      callback: async (viewItem?: KdbNode) => {
        if (!viewItem?.children?.[0]) {
          return;
        }
        await enableTLS(viewItem.children[0]);
      },
    },
    {
      command: "kdb.connections.remove.insights",
      callback: async (viewItem?: InsightsNode) => {
        if (!viewItem) {
          return;
        }
        await removeConnection(viewItem);
      },
    },
    {
      command: "kdb.connections.remove.kdb",
      callback: async (viewItem?: KdbNode) => {
        if (!viewItem) {
          return;
        }
        await removeConnection(viewItem);
      },
    },
    {
      command: "kdb.connections.disconnect",
      callback: async (viewItem?: InsightsNode | KdbNode | string) => {
        const connLabel =
          typeof viewItem === "string" ? viewItem : viewItem?.label;
        if (!connLabel) {
          return;
        }
        await disconnect(connLabel);
      },
    },
    {
      command: "kdb.connections.export.all",
      callback: () => {
        notify("Export all conections.", MessageKind.DEBUG, {
          logger,
          telemetry: "Connection.Export.All",
        });
        exportConnections();
      },
    },
    {
      command: "kdb.connections.export.single",
      callback: async (viewItem?: KdbNode | InsightsNode) => {
        if (!viewItem?.label) {
          return;
        }
        notify("Export single conection.", MessageKind.DEBUG, {
          logger,
          telemetry: "Connection.Export.Single",
        });
        exportConnections(viewItem.label);
      },
    },
    {
      command: "kdb.connections.import",
      callback: async () => {
        notify("Import conections.", MessageKind.DEBUG, {
          logger,
          telemetry: "Connection.Import",
        });
        await importConnections();
      },
    },
    {
      command: "kdb.connections.content.selectView",
      callback: async (viewItem) => {
        const connLabel = viewItem?.connLabel;
        if (connLabel) {
          const executorName = viewItem.coreIcon.substring(2);
          executeQuery(
            viewItem.label,
            connLabel,
            executorName,
            "",
            false,
            false,
            true,
          );
        } else {
          notify("Connection label not found", MessageKind.ERROR, {
            logger,
          });
        }
      },
    },
    {
      command: "kdb.connections.open.meta",
      callback: async (viewItem?: InsightsMetaNode | MetaObjectPayloadNode) => {
        if (!viewItem) {
          return;
        }
        await openMeta(viewItem);
      },
    },
    {
      command: "kdb.connections.add",
      callback: async () => {
        await addNewConnection();
      },
    },
    {
      command: "kdb.connections.edit",
      callback: async (viewItem?: KdbNode | InsightsNode) => {
        if (!viewItem) {
          return;
        }
        await editConnection(viewItem);
      },
    },
    {
      command: "kdb.connections.add.insights",
      callback: async (insightsData: InsightDetails, labels: string[]) => {
        await addInsightsConnection(insightsData, labels);
      },
    },
    {
      command: "kdb.connections.add.kdb",
      callback: async (kdbData: ServerDetails, labels: string[]) => {
        await addKdbConnection(kdbData, labels);
      },
    },
    {
      command: "kdb.connections.edit.insights",
      callback: async (
        insightsData: InsightDetails,
        oldAlias: string,
        labels: string[],
      ) => {
        await editInsightsConnection(insightsData, oldAlias, labels);
      },
    },
    {
      command: "kdb.connections.edit.kdb",
      callback: async (
        kdbData: ServerDetails,
        oldAlias: string,
        editAuth: boolean,
        labels: string[],
      ) => {
        await editKdbConnection(kdbData, oldAlias, editAuth, labels);
      },
    },
    {
      command: "kdb.connections.refresh.serverObjects",
      callback: async () => {
        const runner = Runner.create(() => {
          ext.serverProvider.reload();
          return refreshGetMeta();
        });
        runner.location = vscode.ProgressLocation.Notification;
        runner.title = "Refreshing server objects for all connections.";
        await runner.execute();
      },
    },
    {
      command: "kdb.connections.refresh.meta",
      callback: async (viewItem?: InsightsNode) => {
        const runner = Runner.create(() => refreshGetMeta(viewItem?.label));
        runner.location = vscode.ProgressLocation.Notification;
        runner.title = `Refreshing meta data for ${viewItem?.label || "all connections"}.`;
        await runner.execute();
      },
    },
    {
      command: "kdb.connections.labels.add",
      callback: async (name: string, colorName: string) => {
        await createNewLabel(name, colorName);
      },
    },
    {
      command: "kdb.connections.labels.rename",
      callback: async (item) => {
        if (item) {
          const name = await vscode.window.showInputBox({
            prompt: "Enter label name",
            value: item.label,
          });
          if (name) {
            renameLabel(item.label, name);
          }
        }
      },
    },
    {
      command: "kdb.connections.labels.edit",
      callback: async (item) => {
        if (item) {
          const colors = ext.labelColors.map((color) => ({
            label: color.name,
            iconPath: getIconPath(`label-${color.name.toLowerCase()}.svg`),
          }));
          const picked = await vscode.window.showQuickPick(colors, {
            title: "Select label color",
            placeHolder: item.source.color.name,
          });
          if (picked) {
            setLabelColor(item.label, picked.label);
          }
        }
      },
    },
    {
      command: "kdb.connections.labels.delete",
      callback: (item) => {
        if (item) {
          deleteLabel(item.label);
        }
      },
    },
  ];

  return connectionCommands;
}

function registerExecuteCommands(): CommandRegistration[] {
  const editorCommands: CommandRegistration[] = [
    {
      command: "kdb.execute.selectedQuery",
      callback: async () => {
        const editor = vscode.window.activeTextEditor;
        const cell = ext.notebookController.findCell(editor);
        if (cell) {
          await ext.notebookController.executeSelection(editor, cell);
        } else {
          await runActiveEditor(ExecutionTypes.QuerySelection);
        }
      },
    },
    {
      command: "kdb.execute.fileQuery",
      callback: async () => {
        await runActiveEditor(ExecutionTypes.QueryFile);
      },
    },
  ];

  return editorCommands;
}

function registerFileCommands(): CommandRegistration[] {
  const fileCommands: CommandRegistration[] = [
    {
      command: "kdb.file.rename",
      callback: async (item: FileTreeItem) => {
        if (item && item.resourceUri) {
          if (item.resourceUri.path.endsWith(".kxquery")) {
            await openWith(item.resourceUri, QueryEditorProvider.viewType);
          } else {
            const document = await vscode.workspace.openTextDocument(
              item.resourceUri,
            );
            await vscode.window.showTextDocument(document);
          }
          await vscode.commands.executeCommand("revealInExplorer");
          await vscode.commands.executeCommand("renameFile");
        }
      },
    },
    {
      command: "kdb.file.delete",
      callback: async (item: FileTreeItem) => {
        if (item && item.resourceUri) {
          if (item.resourceUri.path.endsWith(".kxquery")) {
            await openWith(item.resourceUri, QueryEditorProvider.viewType);
          } else {
            const document = await vscode.workspace.openTextDocument(
              item.resourceUri,
            );
            await vscode.window.showTextDocument(document);
          }
          await vscode.commands.executeCommand("revealInExplorer");
          await vscode.commands.executeCommand("deleteFile");
        }
      },
    },
    {
      command: "kdb.file.pickConnection",
      callback: async (context?: unknown) => {
        const uri = getActiveFileUri(context);
        if (uri) {
          await pickConnection(uri);
        }
      },
    },
    {
      command: "kdb.file.pickTarget",
      callback: async (cell?: vscode.NotebookCell) => {
        const uri = cell ? cell.notebook.uri : getActiveFileUri();
        if (uri) {
          await pickTarget(uri, cell);
        }
      },
    },
    {
      command: "kdb.file.pickTimeout",
      callback: async () => {
        const uri = getActiveFileUri();
        if (uri) {
          await pickTimeout(uri);
        }
      },
    },
    {
      command: "kdb.file.inputVariable",
      callback: async (cell: vscode.NotebookCell) => {
        await inputVariable(cell);
      },
    },
    {
      command: "kdb.file.populateScratchpad",
      callback: async () => {
        await runActiveEditor(ExecutionTypes.PopulateScratchpad);
      },
    },
  ];

  return fileCommands;
}

function registerLSCommands(): CommandRegistration[] {
  const lsCommands: CommandRegistration[] = [
    {
      command: "kdb.ls.q.lint",
      callback: async () => {
        const editor = ext.activeTextEditor;
        if (editor) {
          await lintCommand(editor.document);
        }
      },
    },
  ];

  return lsCommands;
}

function registerNotebookCommands(): CommandRegistration[] {
  const notebookCommands: CommandRegistration[] = [
    {
      command: "kdb.createNotebook",
      callback: async () => {
        const notebook = await vscode.workspace.openNotebookDocument(
          "kx-notebook",
          {
            cells: [
              {
                kind: 2,
                value: "",
                languageId: "q",
              },
            ],
          },
        );
        await vscode.window.showNotebookDocument(notebook);
      },
    },
    // The toolbar shows the current setting as the button label, so each
    // value has its own command; they all open the same picker.
    ...["kdb.notebook.rowLimit"]
      .concat(
        ROW_LIMIT_PRESETS.map((limit) => `kdb.notebook.rowLimit.${limit}`),
      )
      .map((command) => ({ command, callback: () => pickRowLimit() })),
    ...["first", "last"].map((from) => ({
      command: `kdb.notebook.rowLimitFrom.${from}`,
      callback: () => pickRowLimitFrom(),
    })),
  ];

  return notebookCommands;
}

function registerReplCommands(): CommandRegistration[] {
  const replCommands: CommandRegistration[] = [
    {
      command: "kdb.repl.start",
      callback: () => {
        startRepl();
      },
    },
    {
      command: "kdb.repl.openFolder",
      callback: (uri?: vscode.Uri) => {
        startReplInFolder(uri);
      },
    },
  ];

  return replCommands;
}

function registerMcpCommands(): CommandRegistration[] {
  return [
    {
      command: "kdb.mcp.regenerateToken",
      callback: () => regenerateMcpToken(),
    },
    {
      command: "kdb.mcp.allowAccess",
      callback: (viewItem?: KdbNode) => allowMcpAccess(viewItem),
    },
    {
      command: "kdb.mcp.removeAccess",
      callback: (viewItem?: KdbNode) => removeMcpAccess(viewItem),
    },
    {
      command: "kdb.mcp.generateConfig",
      callback: () => generateMcpConfig(),
    },
    {
      command: "kdb.mcp.removeAllAccess",
      callback: () => removeAllMcpAccessCommand(),
    },
  ];
}

function registerDebugCommands(): CommandRegistration[] {
  return [
    {
      command: "kdb.debugFile",
      callback: (uri?: vscode.Uri) => debugFile(uri),
    },
    {
      command: "kdb.debug.showValue",
      callback: showValueInConsole,
    },
  ];
}

function registerAllExtensionCommands(): void {
  const allCommands: CommandRegistration[] = [
    ...registerSetupCommands(),
    ...registerHelpCommands(),
    ...registerResultsPanelCommands(),
    ...registerQueryCommands(),
    ...registerScratchpadCommands(),
    ...registerQueryHistoryCommands(),
    ...registerConnectionsCommands(),
    ...registerExecuteCommands(),
    ...registerFileCommands(),
    ...registerLSCommands(),
    ...registerNotebookCommands(),
    ...registerReplCommands(),
    ...registerDebugCommands(),
    ...registerMcpCommands(),
  ];

  allCommands.forEach((command) => {
    ext.context.subscriptions.push(
      vscode.commands.registerCommand(command.command, command.callback),
    );
  });
  connectWorkspaceCommands();
}

export async function deactivate(): Promise<void> {
  await kdbMcpServer.stop();
  await ext.telemetry.dispose();

  if (ext.client) {
    return ext.client.stop();
  }
}
