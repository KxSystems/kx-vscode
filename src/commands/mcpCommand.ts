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

import { env, window, workspace } from "vscode";

import { ext } from "../extensionVariables";
import { KdbNode } from "../services/kdbTreeProvider";
import {
  EXPLAINED_KEY,
  isMcpEnabled,
  removeAllMcpAccess,
  setMcpAccess,
} from "../services/mcp/mcpAccess";
import {
  claimName,
  DEFAULT_MCP_PORT,
  forgetPortClaim,
  getPortClaims,
  markPortOffered,
  MCP_HOST,
  workspaceKey,
} from "../services/mcp/mcpPorts";
import {
  kdbMcpServer,
  startMcpServerIfNeeded,
  stopMcpServerIfUnused,
} from "../services/mcp/mcpServer";
import { agentToolTimeoutSeconds } from "../services/mcp/qTimeout";
import { MessageKind, notify } from "../utils/notifications";

const logger = "mcpCommand";

// The old token stops working at once, in every window, so configs made with it
// are refused until they're generated again
export async function regenerateMcpToken(): Promise<void> {
  await kdbMcpServer.regenerateToken();
  const generate = "Generate MCP config";
  const picked = await notify(
    "A new kdb MCP token was generated, and the old one no longer works. Agents set up with Generate MCP config need their config generated again.",
    MessageKind.INFO,
    { logger, telemetry: "MCP.RegenerateToken" },
    generate,
  );
  if (picked === generate) {
    await generateMcpConfig();
  }
}

// Tells the user MCP is turned off, and returns true when it is
function reportIfMcpOff(): boolean {
  if (isMcpEnabled()) {
    return false;
  }
  notify(
    "MCP access is turned off. Turn on the kdb.mcp.enabled setting first.",
    MessageKind.INFO,
    { logger },
  );
  return true;
}

// Shown once, the first time any connection is allowed
async function confirmFirstAllow(label: string): Promise<boolean> {
  if (ext.context.globalState.get<boolean>(EXPLAINED_KEY)) {
    return true;
  }
  const allow = "Allow";
  const choice = await window.showInformationMessage(
    `Allow AI agents to query '${label}'?`,
    {
      modal: true,
      detail:
        "AI agents such as Copilot, Codex and Claude Code, in VS Code or a terminal, will be able to run q on this connection through the kdb extension's MCP server, while it's connected in this window. The q they run can change data, write files and run system commands on that process.\n\nYour agent will also ask you to approve the server, and to approve each query unless you set it to always allow them. You can remove access at any time.\n\nDon't type passwords or other credentials into the agent's chat, and don't have it write them into q. What the agent runs and gets back stays in its chat history. The extension doesn't log the q text.",
    },
    allow,
  );
  if (choice !== allow) {
    return false;
  }
  await ext.context.globalState.update(EXPLAINED_KEY, true);
  return true;
}

export async function allowMcpAccess(viewItem?: KdbNode): Promise<void> {
  if (!(viewItem instanceof KdbNode)) {
    return;
  }
  if (reportIfMcpOff()) {
    return;
  }
  if (!workspace.isTrusted) {
    notify(
      "MCP access is only available in trusted workspaces.",
      MessageKind.WARNING,
      { logger },
    );
    return;
  }
  if (!(await confirmFirstAllow(viewItem.label))) {
    return;
  }

  await setMcpAccess(viewItem.label, true);
  ext.serverProvider.reload();
  notify(`MCP access allowed on ${viewItem.label}`, MessageKind.DEBUG, {
    logger,
    telemetry: "MCP.AllowAccess",
  });
  // Starts the server if it isn't running. The server stays up while any
  // connection is allowed, connected or not. If it starts here, the user is
  // told it's running.
  await startMcpServerIfNeeded(true, true);
}

export async function removeMcpAccess(viewItem?: KdbNode): Promise<void> {
  if (!(viewItem instanceof KdbNode)) {
    return;
  }
  await setMcpAccess(viewItem.label, false);
  ext.serverProvider.reload();
  await stopMcpServerIfUnused();
  notify(`MCP access removed from ${viewItem.label}`, MessageKind.DEBUG, {
    logger,
    telemetry: "MCP.RemoveAccess",
  });
}

export async function removeAllMcpAccessCommand(): Promise<void> {
  await removeAllMcpAccess();
  ext.serverProvider.reload();
  await stopMcpServerIfUnused();
  notify("MCP access removed from all connections.", MessageKind.INFO, {
    logger,
    telemetry: "MCP.RemoveAllAccess",
  });
}

// The agent-side server name follows the port, not the folder: every
// workspace shares the token, so a config made for a port works for whichever
// workspace serves on it. One window on the default port needs one entry,
// named kdb, however many folders it opens.
export function mcpServerName(port: number): string {
  return port === DEFAULT_MCP_PORT ? "kdb" : `kdb-${port}`;
}

export async function generateMcpConfig(): Promise<void> {
  if (reportIfMcpOff()) {
    return;
  }

  // Only hand out the port this window is listening on: guessing the setting
  // could point the agent at another window's server, which shares the token
  const port = kdbMcpServer.currentPort;
  if (!kdbMcpServer.running || port === undefined) {
    notify(
      "The kdb MCP server isn't running in this window. Allow MCP access on a connection and connect to it, then generate the config.",
      MessageKind.INFO,
      { logger },
    );
    return;
  }
  await copyMcpConfig(port, await kdbMcpServer.getToken());
}

// Asks for the agent, then copies the config for the server at that port.
// Every config has the token written in, applies to every project, and goes
// only into files in the user's home directory, never a project folder.
async function copyMcpConfig(port: number, token: string): Promise<void> {
  const name = mcpServerName(port);
  const url = `http://${MCP_HOST}:${port}/mcp`;
  const bearer = `Bearer ${token}`;
  // User scope: stored in ~/.claude.json, never in the project folder, so the
  // token can't be committed, and seen in every project
  const claudeAdd = `claude mcp add --scope user --transport http ${name} ${url} --header "Authorization: ${bearer}"`;
  // tool_timeout_sec outlasts the extension's own deadline, which Codex's
  // default of 60 seconds would cut short
  const codexToml = (...lines: string[]) =>
    [
      `[mcp_servers.${name}]`,
      `url = ${JSON.stringify(url)}`,
      ...lines,
      `tool_timeout_sec = ${agentToolTimeoutSeconds()}`,
    ].join("\n");
  // Claude Desktop's config only starts local commands, so mcp-remote bridges
  // to the HTTP server; it needs Node.js. The header has no space after the
  // colon, and the value comes from env, because Claude Desktop on Windows
  // breaks args that contain spaces (mcp-remote README). --allow-http because
  // the server is plain HTTP on 127.0.0.1.
  const desktopJson = JSON.stringify(
    {
      mcpServers: {
        [name]: {
          command: "npx",
          args: [
            "-y",
            "mcp-remote",
            url,
            "--allow-http",
            "--transport",
            "http-only",
            "--header",
            "Authorization:${KDB_MCP_AUTH}",
          ],
          env: { KDB_MCP_AUTH: bearer },
        },
      },
    },
    null,
    2,
  );

  const agent = await window.showQuickPick(
    [
      {
        label: "Claude Code",
        description: "Copies a claude mcp add command to run in a terminal",
        agent: "claude" as const,
      },
      {
        label: "Claude Desktop",
        description: "Copies an entry for claude_desktop_config.json",
        agent: "desktop" as const,
      },
      {
        label: "Codex",
        description: "Copies an entry for ~/.codex/config.toml",
        agent: "codex" as const,
      },
    ],
    { title: "Generate MCP config", placeHolder: "Which agent?" },
  );
  if (!agent) {
    return;
  }

  const configs = {
    claude: {
      text: claudeAdd,
      copied: `Copied a claude mcp add command. Run it in any terminal to add the kdb MCP server to Claude Code for all projects, then restart Claude Code or run /mcp. The token is saved in ~/.claude.json, outside your projects.`,
    },
    desktop: {
      text: desktopJson,
      copied: `Copied an entry for claude_desktop_config.json. Add it to mcpServers in that file to add the kdb MCP server to Claude Desktop, then quit and reopen Claude Desktop. It needs Node.js, and contains your MCP token, so keep that file out of source control.`,
    },
    codex: {
      text: codexToml(
        `http_headers = { Authorization = ${JSON.stringify(bearer)} }`,
      ),
      copied: `Copied an entry for ~/.codex/config.toml. Paste it into that file to add the kdb MCP server to Codex, then restart Codex. It contains your MCP token, so keep that file out of source control.`,
    },
  };
  const picked = configs[agent.agent];

  await env.clipboard.writeText(picked.text);
  await markPortOffered(port);
  notify(picked.copied, MessageKind.INFO, {
    logger,
    telemetry: "MCP.GenerateConfig",
  });
}

// Lists the port each workspace has saved, with a config to copy or the port
// to forget. Config for another workspace works without its server running:
// it's the same token, on the port that workspace keeps.
export async function showMcpServers(): Promise<void> {
  const claims = Object.entries(getPortClaims());
  if (claims.length === 0) {
    notify(
      "No workspace has a kdb MCP server port saved yet. A port is saved the first time a workspace's server starts.",
      MessageKind.INFO,
      { logger },
    );
    return;
  }

  const current = workspaceKey();
  const server = await window.showQuickPick(
    claims.map(([key, port]) => ({
      label: claimName(key),
      description: `port ${port}${key === current ? " · this window" : ""}`,
      key,
      port,
    })),
    { title: "kdb MCP servers", placeHolder: "Which workspace?" },
  );
  if (!server) {
    return;
  }

  const action = await window.showQuickPick(
    [
      { label: "Generate MCP config", action: "copy" as const },
      {
        label: "Forget port",
        description: "the next start picks a port again",
        action: "forget" as const,
      },
    ],
    { title: `kdb MCP server: ${server.label}` },
  );
  if (!action) {
    return;
  }

  if (action.action === "copy") {
    await copyMcpConfig(server.port, await kdbMcpServer.getToken());
    return;
  }
  // This window's own port is in use, so it stays saved
  if (server.key === current) {
    notify(
      "This window is using that port, so it can't be forgotten here. Open the other workspace to forget it.",
      MessageKind.INFO,
      { logger },
    );
    return;
  }
  await forgetPortClaim(server.key);
  notify(`Forgot the MCP port for ${server.label}`, MessageKind.INFO, {
    logger,
  });
}
