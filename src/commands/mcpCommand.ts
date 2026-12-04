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

import { execFile } from "child_process";
import { existsSync, statSync } from "fs";
import { delimiter, join } from "path";
import { env, extensions, Uri, window, workspace } from "vscode";

import { ext } from "../extensionVariables";
import { KdbNode } from "../services/kdbTreeProvider";
import {
  AgentId,
  agentsWithEntry,
  codexFile,
  findAgentConfigs,
  MCP_SERVER_NAME,
} from "../services/mcp/agentConfigs";
import {
  claudeHeadersFile,
  claudeHeadersHelper,
  writeClaudeHeaders,
} from "../services/mcp/claudeHeaders";
import {
  EXPLAINED_KEY,
  isMcpEnabled,
  removeAllMcpAccess,
  setMcpAccess,
} from "../services/mcp/mcpAccess";
import { markPortOffered, MCP_HOST } from "../services/mcp/mcpPorts";
import {
  kdbMcpServer,
  startMcpServerIfNeeded,
  stopMcpServerIfUnused,
} from "../services/mcp/mcpServer";
import { agentToolTimeoutSeconds } from "../services/mcp/qTimeout";
import { MessageKind, notify } from "../utils/notifications";
import { errorMessage } from "../utils/shared";

const logger = "mcpCommand";

// The old token stops working at once, in every window, so configs made with it
// are refused until they're generated again
export async function regenerateMcpToken(): Promise<void> {
  await kdbMcpServer.regenerateToken();
  // Only the window serving the server knows its port is in use, so only it
  // can say which agents now have an old token
  const port = kdbMcpServer.running ? kdbMcpServer.currentPort : undefined;
  // Configs are read after the new token is saved, so every one counts as old
  const stale =
    port === undefined
      ? []
      : await findAgentConfigs(port, await kdbMcpServer.getToken());
  // The server has rewritten the file Claude Code reads, if it was set up
  const claudeKeeps = existsSync(claudeHeadersFile())
    ? " Claude Code reads the new token by itself."
    : "";
  const generate =
    stale.length > 0 ? "Regenerate config" : "Generate MCP config";
  const picked = await notify(
    stale.length > 0
      ? `A new kdb MCP token was generated, and the old one no longer works. An agent is set up for port ${port} with the old token, so regenerate the config for the agent you use to connect it again.${claudeKeeps}`
      : claudeKeeps
        ? `A new kdb MCP token was generated, and the old one no longer works.${claudeKeeps} Claude Desktop and Codex, if set up with Generate MCP config, need their config generated again.`
        : "A new kdb MCP token was generated, and the old one no longer works. Agents set up with Generate MCP config need their config generated again.",
    MessageKind.INFO,
    { logger, telemetry: "MCP.RegenerateToken" },
    generate,
  );
  // Always asks which agent: the stale config may belong to an agent the user
  // no longer uses, and the picker marks the ones with the old token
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
        "AI agents such as Copilot, Codex and Claude Code, in VS Code or a terminal, will be able to run q on this connection through the kdb extension's MCP server, while it's connected in this window. The q they run can change data, write files and run system commands on that process.\n\nYour agent will also ask you to approve the server, and to approve each query unless you set it to always allow them. You can remove access at any time.\n\nDon't type passwords or other credentials into the agent's chat, and don't have it write them into q. What the agent runs and gets back stays in its chat history. The extension doesn't log the q text.\n\nAgents can also read what the Data Explorer shows for an allowed connection, even a query you opened yourself: the query text and up to 100 selected cells.",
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

// Pinned, so Claude Desktop doesn't fetch and run whatever is newest on npm,
// with the token in its environment, each time it starts. Bump it on purpose.
const MCP_REMOTE = "mcp-remote@0.16.6";

export async function generateMcpConfig(): Promise<void> {
  if (reportIfMcpOff()) {
    return;
  }

  // Only the window serving the server hands out a config, so the port is
  // one a server is listening on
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
  const name = MCP_SERVER_NAME;
  // Entries already set up for this port are replaced, not added beside, and
  // so is an entry named kdb-vscode for another port: claude mcp add-json
  // refuses a name that exists, and an older entry may have another name
  const existing = await findAgentConfigs(port, token);
  const named = await agentsWithEntry(name);
  const namesFor = (agent: AgentId) => [
    ...new Set([
      ...existing
        .filter((config) => config.agent === agent)
        .map((config) => config.name),
      ...(named.has(agent) ? [name] : []),
    ]),
  ];
  const url = `http://${MCP_HOST}:${port}/mcp`;
  const bearer = `Bearer ${token}`;
  // User scope: stored in ~/.claude.json, never in the project folder, and
  // seen in every project. The entry holds no token: Claude Code runs its
  // headersHelper to read it from a file at each connect (see claudeHeaders),
  // so the entry can go to claude as an argument, which every version takes,
  // and the copied command has nothing secret in it.
  const claudeEntry = JSON.stringify({
    type: "http",
    url,
    headersHelper: claudeHeadersHelper(),
  });
  const claudeAddArgs = [
    "mcp",
    "add-json",
    "--scope",
    "user",
    name,
    claudeEntry,
  ];
  // Only plain names go into the command, so nothing read from a config file
  // reaches the shell unchecked; any other is left for the user to remove
  const [removable, unremovable] = partition(namesFor("claude"), isPlainName);
  // Where the copied command runs: on Windows it's for PowerShell alone
  const terminal = process.platform === "win32" ? "PowerShell" : "a terminal";
  const claudeCommand = claudeShellCommand([
    ...removable.map((old) => `claude mcp remove --scope user ${old}`),
    `claude mcp add-json --scope user ${name} ${shellQuote(claudeEntry)}`,
  ]);
  // Said before either choice, as both remove the entry first
  const claudeReplaces =
    removable.length > 0
      ? ` This replaces the ${removable.map((old) => `'${old}'`).join(" and ")} ${removable.length > 1 ? "entries" : "entry"} already in your Claude Code user configuration (~/.claude.json).`
      : "";
  const claudeLeft =
    unremovable.length > 0
      ? ` It doesn't remove ${unremovable.map((old) => `'${old}'`).join(" and ")}, which also ${unremovable.length > 1 ? "point" : "points"} at port ${port}: remove ${unremovable.length > 1 ? "them" : "it"} from mcpServers in ~/.claude.json yourself.`
      : "";
  // Said wherever the token file is made, without its path, which the docs
  // give
  const claudeTokenNote =
    "Your MCP token is saved in a file only you can read, in VS Code's storage for the kdb extension, and Claude Code reads it each time it connects.";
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
            MCP_REMOTE,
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

  const status = (agent: AgentId) => {
    const found = existing.filter((config) => config.agent === agent);
    if (found.length === 0) {
      return "";
    }
    return found.every((config) => config.currentToken)
      ? ` · set up for port ${port}`
      : " · old token, regenerate";
  };
  const claude = findClaude();
  const choices = [
    {
      label: "Claude Code",
      description: `CLI or VS Code extension · ${claude ? "adds the server for you" : `copies a command to run in ${terminal}`}${status("claude")}`,
      agent: "claude" as const,
    },
    {
      label: "Claude Desktop",
      description: `Copies an entry for claude_desktop_config.json${status("desktop")}`,
      agent: "desktop" as const,
    },
    {
      label: "Codex",
      description: `CLI, VS Code extension or app · copies an entry for ~/.codex/config.toml${status("codex")}`,
      agent: "codex" as const,
    },
  ];
  const agent = await window.showQuickPick(choices, {
    title: "Generate MCP config",
    placeHolder: "Which agent?",
  });
  if (!agent) {
    return;
  }

  // Says which entry to swap the copied one for
  const replacing = (agent: AgentId, where: string) => {
    const names = namesFor(agent);
    return names.length === 0
      ? undefined
      : `Replace the ${names.join(" and ")} ${names.length > 1 ? "entries" : "entry"} in ${where} with it`;
  };
  const desktopReplace = replacing("desktop", "mcpServers in that file");
  const codexReplace = replacing("codex", "that file");

  const configs = {
    claude: {
      text: claudeCommand,
      steps: `Copy a command that adds the kdb MCP server to Claude Code for all projects, and run it in ${terminal} where claude is installed.${claudeReplaces} ${claudeTokenNote} Then restart Claude Code or run /mcp.${claudeLeft}`,
      copied: "Copied the claude mcp add-json command",
    },
    desktop: {
      text: desktopJson,
      steps: `Copy an entry for claude_desktop_config.json. ${desktopReplace ?? "Add it to mcpServers in that file"}. It contains your MCP token, so keep that file out of source control.`,
      copied: "Copied the Claude Desktop entry",
    },
    codex: {
      text: codexToml(
        `http_headers = { Authorization = ${JSON.stringify(bearer)} }`,
      ),
      steps: `Copy an entry for ~/.codex/config.toml. ${codexReplace ?? "Paste it into that file"}, then restart Codex. It contains your MCP token, so keep that file out of source control.`,
      copied: "Copied the Codex entry",
    },
  };
  const picked = configs[agent.agent];

  await markPortOffered(port);
  // Copied only when asked, so whatever the user has on the clipboard isn't
  // overwritten by choosing an agent. The notice with Copy already gave the
  // steps, so copying only says so in the status bar.
  const copy = "Copy";
  // The file Claude Code's entry reads the token from. Made only once the
  // user picks Add or Copy, so choosing the agent writes nothing.
  const saveClaudeToken = async () => {
    try {
      await writeClaudeHeaders(token);
      return true;
    } catch (error) {
      notify(
        `Couldn't save the MCP token file Claude Code reads: ${errorMessage(error)}`,
        MessageKind.ERROR,
        { logger },
      );
      return false;
    }
  };
  const copyIt = async () => {
    if (agent.agent === "claude" && !(await saveClaudeToken())) {
      return;
    }
    await env.clipboard.writeText(picked.text);
    window.setStatusBarMessage(`$(check) ${picked.copied}`, 5000);
    notify(picked.copied, MessageKind.DEBUG, {
      logger,
      telemetry: "MCP.GenerateConfig",
      properties: { agent: agent.agent, method: "copy" },
    });
  };

  if (agent.agent === "claude" && claude) {
    const add = "Add to Claude Code";
    const action = await notify(
      `Add the kdb MCP server to Claude Code for all projects? This works for the CLI and the VS Code extension.${claudeReplaces} ${claudeTokenNote} Alternatively, copy a command to run in ${terminal} where claude is installed.`,
      MessageKind.INFO,
      {},
      add,
      copy,
    );
    if (action === copy) {
      return copyIt();
    }
    // Saved before anything is removed, so a failure leaves the old entry
    if (action !== add || !(await saveClaudeToken())) {
      return;
    }
    const error = await addToClaudeCode(claude, removable, claudeAddArgs);
    if (error === undefined) {
      notify(
        `Added the kdb MCP server to Claude Code for all projects${removable.length > 0 ? ", replacing the kdb entry it already had" : ""}. Start a new conversation in Claude Code, or run /mcp, to use it.${claudeLeft}`,
        MessageKind.INFO,
        {
          logger,
          telemetry: "MCP.GenerateConfig",
          properties: { agent: "claude", method: "add" },
        },
      );
      return;
    }
    // The token isn't given to claude, but never show it all the same
    const reason = error.split(token).join("***");
    // The entries were removed before the add failed, so say Claude Code has
    // none until it is added
    const removed =
      removable.length > 0
        ? ` The existing ${removable.map((old) => `'${old}'`).join(" and ")} ${removable.length > 1 ? "entries were" : "entry was"} removed, so Claude Code has no kdb MCP server until the server is added again.`
        : "";
    const retry = await notify(
      `Couldn't add the kdb MCP server to Claude Code: ${reason}.${removed} Copy the command to run it in ${terminal} instead.`,
      MessageKind.ERROR,
      { logger },
      copy,
    );
    if (retry === copy) {
      return copyIt();
    }
    return;
  }

  const open = "Copy and open config.toml";
  const action = await notify(
    picked.steps,
    MessageKind.INFO,
    {},
    copy,
    ...(agent.agent === "codex" ? [open] : []),
  );
  if (action === copy) {
    return copyIt();
  }
  if (action === open) {
    await copyIt();
    await openCodexConfig();
  }
}

// Opens ~/.codex/config.toml to paste into, or, when it doesn't exist yet, a
// new file that saves there
async function openCodexConfig(): Promise<void> {
  const path = codexFile();
  const uri = isFile(path)
    ? Uri.file(path)
    : Uri.file(path).with({ scheme: "untitled" });
  try {
    await window.showTextDocument(await workspace.openTextDocument(uri));
  } catch (error) {
    notify(
      `Couldn't open ${path}: ${error instanceof Error ? error.message : error}`,
      MessageKind.ERROR,
      { logger },
    );
  }
}

// The Claude Code extension's own claude, so users with only the extension
// can be set up: it doesn't put claude on PATH. The extension and the CLI
// share ~/.claude.json, so either one adds the server for both. The bundled
// binary's place isn't documented, so it's only used when it's there.
function findClaude(): string | undefined {
  const exe = process.platform === "win32" ? "claude.exe" : "claude";
  const bundled = extensions.getExtension("anthropic.claude-code");
  if (bundled) {
    const path = join(bundled.extensionPath, "resources", "native-binary", exe);
    if (isFile(path)) {
      return path;
    }
  }
  // Only a native binary: claude.cmd can't be run without a shell. npm on
  // Windows puts a claude.cmd on PATH that runs the package's claude.exe, so
  // that is looked for beside it. Under WSL, Windows folders on PATH are
  // skipped, as their claude would set up the Windows side rather than this
  // one.
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir || (process.platform === "linux" && dir.startsWith("/mnt/"))) {
      continue;
    }
    const path = join(dir, exe);
    if (isFile(path)) {
      return path;
    }
    if (process.platform === "win32" && isFile(join(dir, "claude.cmd"))) {
      const npm = join(
        dir,
        "node_modules",
        "@anthropic-ai",
        "claude-code",
        "bin",
        exe,
      );
      if (isFile(npm)) {
        return npm;
      }
    }
  }
  return undefined;
}

// The copied Claude Code command: for PowerShell on Windows, its terminal by
// default, and for POSIX shells elsewhere. ; rather than && so it runs in
// both, and the add still runs when the remove finds no entry. PowerShell
// passes arguments to programs one way before 7.3 and another after, so the
// command sets the older, Legacy, way for itself alone, in a script block, and
// shellQuote quotes for that.
function claudeShellCommand(commands: string[]): string {
  return process.platform === "win32"
    ? `& { $PSNativeCommandArgumentPassing = 'Legacy'; ${commands.join("; ")} }`
    : commands.join("; ");
}

// One argument for claudeShellCommand. POSIX: single-quoted, with any ' in it
// closed and escaped. PowerShell, Legacy way: an argument reaches the program
// as it is, so its " would be read as quoting by the program's own parsing of
// its command line, and its whitespace would split it. Each " goes as \", with
// any \ before it doubled, and JSON whitespace, only ever inside a string, as
// its \u escape, so there's none for PowerShell to put quotes around. Inside
// PowerShell's single quotes only ' is special, written ''.
function shellQuote(json: string): string {
  if (process.platform !== "win32") {
    return `'${json.replace(/'/g, "'\\''")}'`;
  }
  const arg = json
    .replace(
      /\s/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
    )
    .replace(/(\\*)"/g, '$1$1\\"');
  return `'${arg.replace(/'/g, "''")}'`;
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

// Runs claude with no shell, so nothing in the arguments is read by one.
// Returns why it failed, or undefined when it worked.
function runClaude(
  claude: string,
  args: string[],
): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(claude, args, { timeout: 30_000 }, (error, _stdout, stderr) => {
      if (!error) {
        resolve(undefined);
        return;
      }
      const reason = `${stderr}`.trim().split(/\r?\n/)[0] || error.message;
      resolve(reason);
    });
  });
}

// Removes the entries the new one replaces first, as claude mcp add-json
// refuses a name that exists; a remove that fails because the entry is gone is
// fine
async function addToClaudeCode(
  claude: string,
  removable: string[],
  add: string[],
): Promise<string | undefined> {
  for (const old of removable) {
    await runClaude(claude, ["mcp", "remove", "--scope", "user", old]);
  }
  return runClaude(claude, add);
}

// A name the shell passes through as is, in POSIX shells and PowerShell, and
// not read as an option: letters, digits, _ . and -, not starting with -
function isPlainName(name: string): boolean {
  return /^\w[\w.-]*$/.test(name);
}

function partition<T>(items: T[], test: (item: T) => boolean): [T[], T[]] {
  return [items.filter(test), items.filter((item) => !test(item))];
}
