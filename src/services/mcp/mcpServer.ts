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
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { randomBytes, timingSafeEqual } from "crypto";
import { createServer, IncomingMessage, Server, ServerResponse } from "http";
import {
  commands,
  Disposable,
  EventEmitter,
  ExtensionContext,
  lm,
  McpHttpServerDefinition,
  Uri,
  window,
  workspace,
} from "vscode";

import {
  AGENT_LABELS,
  findAgentConfigs,
  MCP_SERVER_NAME,
} from "./agentConfigs";
import { syncClaudeHeaders } from "./claudeHeaders";
import {
  getMcpAllowedLabels,
  isMcpEnabled,
  updateMcpContext,
} from "./mcpAccess";
import {
  askForAnotherPort,
  configuredPort,
  folderName,
  HealthProbe,
  healthProof,
  isHealthChallenge,
  isKnownPort,
  MCP_HOST,
  markPortOffered,
  probeHealth,
  saveConfiguredPort,
  windowLabel,
  workspaceKey,
} from "./mcpPorts";
import { checkProcessTimeouts } from "./qTimeout";
import {
  hasUsableConnection,
  isAllowedAndConnected,
  registerTools,
} from "./tools";
import { ext } from "../../extensionVariables";
import { MessageKind, notify } from "../../utils/notifications";

const logger = "mcp";

// A config with an old token is refused, so the agent can't connect until its
// config is generated again. The notice names no agent: the user picks the
// one they use now, and the picker marks the ones with the old token.
async function tellOldToken(port: number): Promise<void> {
  const regenerate = "Regenerate config";
  const picked = await notify(
    `An agent config for port ${port} has an old kdb MCP token, so that agent can't connect. Regenerate the config for the agent you use to connect it again.`,
    MessageKind.WARNING,
    { logger },
    regenerate,
  );
  if (picked === regenerate) {
    await commands.executeCommand("kdb.mcp.generateConfig");
  }
}

const TOKEN_KEY = "kdb.mcp.token";
// Proves on /health that a server is one of the user's windows (see
// healthProof). Unlike the token, no agent is given it, so a program agents
// have sent their token to still can't pose as a window.
const WINDOW_KEY = "kdb.mcp.windowKey";

// Whether what holds the port may have been sent agents' tokens. Agents set up
// for the port send theirs to whatever listens there, whether or not it
// answers /health as kdb-mcp, so anything but a proven kdb window may have it,
// unless it runs as this OS user, who is trusted anyway.
function mayHaveToken(probe: HealthProbe): boolean {
  return (
    probe.kind === "unproven" ||
    (probe.kind === "other" && probe.owner !== "me")
  );
}

// Completes "Port N …" in the one notice that offers another port. replaced:
// the token was regenerated because the holder may have it.
function portTakenReason(probe: HealthProbe, replaced: boolean): string {
  const leaked = replaced
    ? "The kdb MCP token was replaced, so generate their configs again"
    : "Once the server is running, run 'KX: Regenerate MCP token' and generate their configs again";
  if (probe.kind === "unproven") {
    return probe.otherUser
      ? `is held by another user's program that claims to be the kdb MCP server. Agents set up for this port send it their token and queries, so stop them. ${leaked}`
      : `is held by a program that claims to be the kdb MCP server but can't prove it. If it's a VS Code window running an older kdb extension, reload that window. Otherwise agents set up for this port may have sent it their token. ${leaked}`;
  }
  if (!mayHaveToken(probe)) {
    return "is in use by another program";
  }
  return probe.kind === "other" && probe.owner === "other user"
    ? `is held by another user's program. Agents set up for this port send it their token and queries, so stop them. ${leaked}`
    : `is in use by another program. Agents set up for this port may have sent it their token. ${leaked}`;
}

// A window asking the serving window to stop so it can serve. SecretStorage is
// the store whose change event reaches every window, Remote-SSH and WSL ones
// included, so a request names the window it is for by the INSTANCE that
// window reports on /health, and every other window ignores it.
const HANDOVER_KEY = "kdb.mcp.handover";
const INSTANCE = randomBytes(16).toString("hex");
// How long a window that handed over leaves the port alone, so a focus or
// connect there doesn't take it back before the asking window binds
const HANDOVER_GRACE_MS = 10_000;
// How long the asking window watches for the port to come free. The request
// reaches the serving window through SecretStorage's change event, which can
// take several seconds, so it serves as soon as the port is free rather than
// giving up early.
const HANDOVER_WAIT_MS = 60_000;
const SERVE_HERE = "Serve from this window";

const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

// workspace.name carries a remote suffix ("kx-vscode [WSL: Ubuntu-22.04]"), so
// use the .code-workspace file or the first folder, which stay the same
// whether the folder is opened locally or remotely
export function workspaceName(): string {
  const key = workspaceKey();
  return key ? folderName(key) : "no folder";
}

class KdbMcpServer implements Disposable {
  private server?: Server;
  private starting?: { generation: number; promise: Promise<boolean> };
  // Bumped by stop(), so a start still in progress knows to give up
  private generation = 0;
  // The user picked Don't start; cleared by an explicit action
  private declined = false;
  // Said once per window session that the server is running; later starts
  // only log it
  private toldRunning = false;
  // The pid of the serving window the user was last told about; later
  // connects only log it while that window still serves, unless the user
  // allowed access here
  private toldOther?: { pid?: number };
  // Until then, starts the user didn't ask for leave the port to the window
  // this one handed over to
  private yieldUntil = 0;
  // Why the last start didn't serve, for a handover that fails here
  private notStarted?: string;
  // A takeover is waiting for the port, so starts meanwhile don't ask again
  private takingOver = false;
  private port?: number;
  private token?: string;
  private windowKey?: string;
  private readonly changed = new EventEmitter<void>();

  // Fired on start, stop, port change and token change, for the provider
  readonly onDidChange = this.changed.event;

  get running(): boolean {
    return this.server !== undefined;
  }

  get currentPort(): number | undefined {
    return this.port;
  }

  // The token is shared by every window through SecretStorage
  async getToken(): Promise<string> {
    if (!this.token) {
      this.token = await ext.context.secrets.get(TOKEN_KEY);
    }
    if (!this.token) {
      const token = randomBytes(32).toString("base64url");
      await ext.context.secrets.store(TOKEN_KEY, token);
      this.token = token;
      await this.refreshHeaders();
    }
    return this.token;
  }

  // Claude Code reads the token from a file at each connect, so a new one
  // reaches it without setting it up again, and a file that has gone is made
  // again, but only for an entry on a port one of the user's windows serves:
  // this one's, or one whose holder proves it is one of them (see
  // syncClaudeHeaders). Not kdb.mcp.port: when saving a new port failed, it
  // still names the port another program holds.
  // Returns whether the file was written.
  private async refreshHeaders(): Promise<boolean> {
    if (!this.token) {
      return false;
    }
    try {
      return await syncClaudeHeaders(
        this.token,
        async (port) =>
          (this.running && port === this.port) ||
          (await this.probe(port)).kind === "kdb",
      );
    } catch (error) {
      notify(
        "Couldn't update the token file Claude Code reads",
        MessageKind.DEBUG,
        {
          logger,
          params: error,
        },
      );
      return false;
    }
  }

  // The window key is shared by every window through SecretStorage. Two
  // windows that make one at once each keep their own until the store's
  // change event brings the one that was kept (see reloadWindowKey).
  async getWindowKey(): Promise<string> {
    if (!this.windowKey) {
      this.windowKey = await ext.context.secrets.get(WINDOW_KEY);
    }
    if (!this.windowKey) {
      this.windowKey = randomBytes(32).toString("base64url");
      await ext.context.secrets.store(WINDOW_KEY, this.windowKey);
    }
    return this.windowKey;
  }

  async reloadWindowKey(): Promise<void> {
    this.windowKey = await ext.context.secrets.get(WINDOW_KEY);
  }

  // Probes with the window key as stored now, so a key another window has
  // just stored still proves that window is serving
  private async probe(port: number) {
    const key = (await ext.context.secrets.get(WINDOW_KEY)) ?? this.windowKey;
    return probeHealth(port, key ?? (await this.getWindowKey()));
  }

  // Kept only once stored, so a failed store leaves this window on the token
  // every other window, file and agent still has. Returns whether the file
  // Claude Code reads now holds the new token.
  async regenerateToken(): Promise<boolean> {
    const token = randomBytes(32).toString("base64url");
    await ext.context.secrets.store(TOKEN_KEY, token);
    this.token = token;
    const headers = await this.refreshHeaders();
    this.changed.fire();
    return headers;
  }

  // Another window replaced the token. That window already rewrote the file
  // if it shares this one's storage; a remote window's storage is another
  // host's, so it is written here too.
  async reloadToken(): Promise<void> {
    this.token = await ext.context.secrets.get(TOKEN_KEY);
    await this.refreshHeaders();
    this.changed.fire();
  }

  definition(): McpHttpServerDefinition | undefined {
    if (!this.running || !this.port || !this.token) {
      return undefined;
    }
    return new McpHttpServerDefinition(
      `kdb (${workspaceName()})`,
      Uri.parse(`http://${MCP_HOST}:${this.port}/mcp`),
      { Authorization: `Bearer ${this.token}` },
    );
  }

  // retry: an explicit user action, so ask about a taken port again even
  // after Don't start. announce: the user's action started the server, so
  // tell them it's running whether or not that was said before this session
  start(retry = false, announce = false): Promise<boolean> {
    if (retry) {
      this.declined = false;
      this.yieldUntil = 0;
    }
    if (this.server) {
      return Promise.resolve(true);
    }
    if (Date.now() < this.yieldUntil) {
      this.notStarted = "it just handed the server to another window";
      return Promise.resolve(false);
    }
    if (this.starting?.generation !== this.generation) {
      const starting = {
        generation: this.generation,
        promise: this.listen(this.generation, announce).finally(() => {
          if (this.starting === starting) {
            this.starting = undefined;
          }
        }),
      };
      this.starting = starting;
    }
    return this.starting.promise;
  }

  async stop(): Promise<void> {
    // A start in progress sees the new generation and closes what it opened
    this.generation++;
    const server = this.server;
    if (!server) {
      return;
    }
    this.server = undefined;
    this.port = undefined;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    notify("MCP server stopped", MessageKind.DEBUG, { logger });
    this.changed.fire();
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start(true);
  }

  dispose(): void {
    void this.stop();
    this.changed.dispose();
  }

  private async listen(
    generation: number,
    announce: boolean,
  ): Promise<boolean> {
    const cancelled = () => {
      if (!workspace.isTrusted) {
        this.notStarted = "this workspace isn't trusted";
      } else if (!isMcpEnabled()) {
        this.notStarted = "the kdb.mcp.enabled setting is off";
      } else if (generation !== this.generation) {
        this.notStarted = "it was stopped while starting";
      } else {
        return false;
      }
      return true;
    };
    this.notStarted = undefined;
    if (cancelled()) {
      return false;
    }
    if (this.declined) {
      this.notStarted = "you chose not to start it on another port";
      return false;
    }
    // Load the token before serving: until it is, definition() offers Copilot
    // nothing and every request is refused as unauthorized. The window key
    // too, so other windows can tell this one serves.
    await this.getToken();
    await this.getWindowKey();
    const configured = configuredPort();
    let port = configured;
    // Whether this start replaced the token, so a second taken port doesn't
    // replace it again
    let replaced = false;
    // Binds tried again because the port was found free after a failed bind
    let rebinds = 0;

    for (;;) {
      if (cancelled()) {
        return false;
      }
      const result = await this.bind(port);
      if (result instanceof Server) {
        if (cancelled()) {
          result.close();
          return false;
        }
        this.server = result;
        break;
      }
      if (result.code !== "EADDRINUSE") {
        this.notStarted = `port ${port} couldn't be opened (${result.code ?? result.message})`;
        notify(
          `The kdb MCP server couldn't start on port ${port}.`,
          MessageKind.ERROR,
          { logger, params: result },
        );
        return false;
      }

      const probe = await this.probe(port);
      // The holder let the port go between the bind and the probe (say, a
      // window handing over or closing), so bind again rather than offer
      // another port. A port that keeps refusing is treated as in use by a
      // program agents can't reach here, which can't have the token.
      if (probe.kind === "free" && rebinds < 3) {
        rebinds++;
        continue;
      }
      // Another VS Code window already serves. Only one window's connections
      // can be served, so leave it running; the next connect or focus here
      // tries again, and takes over once that window closes.
      if (probe.kind === "kdb" && probe.health.pid !== process.pid) {
        const { health } = probe;
        this.notStarted = `the VS Code window '${health.workspace}' still serves on port ${port}`;
        // Agents reach nothing through a window with no allowed connection
        // connected (access is saved for every window, so the first window to
        // start serves). This window takes over once it has one connected,
        // and until then there's nothing to tell the user unless they asked.
        if (health.connected === false) {
          if (hasUsableConnection()) {
            void this.takeOver(port, health.workspace, true);
            return false;
          }
          if (!announce) {
            notify(
              `MCP server runs in window '${health.workspace}', which has no allowed connection connected; connecting one here moves it`,
              MessageKind.DEBUG,
              { logger },
            );
            return false;
          }
        }
        this.tellOtherWindow(health.workspace, health.pid, port, announce);
        return false;
      }

      notify(
        probe.kind === "unproven"
          ? `MCP port ${port} is held by a program that claims to be a kdb MCP server but can't prove it holds the token (${probe.otherUser ? "another OS user's" : "owner unknown"})`
          : `MCP port ${port} is used by another program`,
        MessageKind.DEBUG,
        {
          logger,
          telemetry:
            probe.kind === "unproven" ? "MCP.UnprovenServer" : undefined,
        },
      );
      // A token the holder may have works on any port, and on this one once
      // the holder lets it go, so replace it whatever port the user picks.
      // A holder that lets the port go before this window binds can't be
      // told apart from the port being free.
      if (mayHaveToken(probe) && !replaced) {
        try {
          await this.regenerateToken();
          replaced = true;
          notify(
            `Replaced the MCP token: port ${port} is held by a program that may have been sent it`,
            MessageKind.DEBUG,
            { logger, telemetry: "MCP.TokenReplaced" },
          );
        } catch (error) {
          notify(`Couldn't replace the MCP token`, MessageKind.DEBUG, {
            logger,
            params: error,
          });
        }
      }
      const next = await askForAnotherPort(
        port,
        portTakenReason(probe, replaced),
      );
      if (next === undefined) {
        this.declined = true;
        this.notStarted = `port ${port} is used by another program`;
        return false;
      }
      port = next;
    }

    this.port = port;
    // Every window then uses the port picked, and agent configs keep working
    // next session. The server is listening by now, so a failed save (say,
    // settings.json has unsaved changes) mustn't stop VS Code hearing of it.
    if (port !== configured) {
      try {
        await saveConfiguredPort(port);
      } catch (error) {
        notify(
          `The kdb MCP server is running on port ${port}, but kdb.mcp.port couldn't be saved, so next session it starts on port ${configured} again. Set kdb.mcp.port to ${port} to keep agent configs made now working.`,
          MessageKind.WARNING,
          { logger, params: error },
        );
      }
    }
    const known = isKnownPort(port);
    if (announce || !this.toldRunning) {
      void this.tellRunning(port, announce, known);
    }
    this.toldRunning = true;
    // Also on each start, so Claude Code can connect again after the file
    // went while VS Code was closed
    void this.refreshHeaders();
    notify(
      `MCP server listening on http://${MCP_HOST}:${port}/mcp for window '${workspaceName()}'`,
      MessageKind.DEBUG,
      { logger },
    );
    this.changed.fire();
    return true;
  }

  // Said each time a different window is found serving, and again when the
  // user allows access in this window, since they then expect the server to
  // start here
  private tellOtherWindow(
    window: string,
    pid: number | undefined,
    port: number,
    announce: boolean,
  ): void {
    const shown = announce || !this.toldOther || this.toldOther.pid !== pid;
    this.toldOther = { pid };
    const message = `The kdb MCP server is already running in another VS Code window ('${window}'), so agents reach only the connections connected there. One window serves it at a time.`;
    if (!shown) {
      notify(message, MessageKind.DEBUG, { logger });
      return;
    }
    void notify(message, MessageKind.INFO, { logger }, SERVE_HERE).then(
      (picked) => {
        if (picked === SERVE_HERE) {
          void this.takeOver(port, window);
        }
      },
    );
  }

  // Asks the window serving on port to stop, then serves from this one once
  // the port is free. from names that window for the notice if it doesn't.
  // auto: the user didn't ask; this window has an allowed connection
  // connected and the serving one has none (see listen).
  async takeOver(port: number, from: string, auto = false): Promise<void> {
    if (auto && this.takingOver) {
      return;
    }
    this.takingOver = true;
    try {
      await this.waitToTakeOver(port, from, auto);
    } finally {
      this.takingOver = false;
    }
  }

  private async waitToTakeOver(
    port: number,
    from: string,
    auto: boolean,
  ): Promise<void> {
    this.yieldUntil = 0;
    // Ask only the window this one finds on the port, not one serving the
    // same port on another host
    const holder = await this.probe(port);
    if (holder.kind === "kdb" && holder.health.pid !== process.pid) {
      // at makes every request a change, so the event fires each time
      await ext.context.secrets.store(
        HANDOVER_KEY,
        JSON.stringify({
          pid: process.pid,
          workspace: workspaceName(),
          target: holder.health.instance,
          auto,
          at: Date.now(),
        }),
      );
    }
    const deadline = Date.now() + HANDOVER_WAIT_MS;
    // Whether the other window was still serving when the wait ended, so
    // the notice blames the window that failed
    let stillServed = false;
    let pid: number | undefined;
    while (Date.now() < deadline) {
      const probe = await this.probe(port);
      stillServed = probe.kind === "kdb" && probe.health.pid !== process.pid;
      if (!stillServed) {
        if (!hasAllowedConnection()) {
          this.notStarted = "no connection has MCP access allowed";
          break;
        }
        await startMcpServerIfNeeded(!auto, !auto);
        if (this.running) {
          notify(
            auto
              ? `MCP server moved from window '${from}', which had no allowed connection connected`
              : `MCP server handed over from window '${from}'`,
            MessageKind.DEBUG,
            { logger, telemetry: auto ? "MCP.AutoTakeOver" : "MCP.TakeOver" },
          );
          return;
        }
        // The port was free and this window still couldn't serve, so waiting
        // longer won't help
        break;
      }
      if (probe.kind === "kdb") {
        pid = probe.health.pid;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    // The serving window kept it, having connected a connection of its own
    // meanwhile: say so as for any window found serving
    if (auto && stillServed) {
      this.tellOtherWindow(from, pid, port, false);
      return;
    }
    notify(
      stillServed
        ? `The VS Code window '${from}' didn't hand over the kdb MCP server. Close that window, then focus this one to serve it here.`
        : `The VS Code window '${from}' stopped serving the kdb MCP server, but it couldn't start in this window${this.notStarted ? `: ${this.notStarted}` : ""}. Check the kdb output for details.`,
      MessageKind.WARNING,
      { logger },
    );
  }

  // Another window asked to serve: stop, and leave the port to it
  async handOver(): Promise<void> {
    let request:
      | { pid?: unknown; workspace?: unknown; target?: unknown; auto?: unknown }
      | undefined;
    try {
      request = JSON.parse((await ext.context.secrets.get(HANDOVER_KEY)) ?? "");
    } catch {
      return;
    }
    const port = this.port;
    if (
      !this.running ||
      port === undefined ||
      typeof request?.pid !== "number" ||
      request.pid === process.pid ||
      request.target !== INSTANCE
    ) {
      return;
    }
    const to =
      typeof request.workspace === "string"
        ? windowLabel(request.workspace)
        : "another window";
    const auto = request.auto === true;
    // Asked only because this window had nothing connected for agents. It
    // has now, so it keeps serving and the asking window says so.
    if (auto && hasUsableConnection()) {
      notify(
        `MCP server kept here: window '${to}' asked for it, but a connection allowed here is now connected`,
        MessageKind.DEBUG,
        { logger },
      );
      return;
    }
    this.yieldUntil = Date.now() + HANDOVER_GRACE_MS;
    // This notice says where it went, so the next failed start here only logs
    // that that window serves
    this.toldOther = { pid: request.pid };
    await this.stop();
    const picked = await notify(
      auto
        ? `The kdb MCP server is now served from the VS Code window '${to}', which has a connection with MCP access connected. None is connected here, so agents reach the connections connected there.`
        : `The kdb MCP server is now served from the VS Code window '${to}', so agents reach the connections connected there.`,
      MessageKind.INFO,
      { logger },
      SERVE_HERE,
    );
    if (picked === SERVE_HERE) {
      await this.takeOver(port, to);
    }
  }

  // Codex and Claude Code need the port in their configs, which Copilot
  // doesn't. Their user-level config files say whether one is set up for this
  // port, so allowing access offers a config only to agents that need one, and
  // a config with an old token is reported whenever the server starts. A start
  // the user didn't ask for (load, folder opened, focus) says nothing more on a
  // port a config was offered for before, so Copilot users aren't asked each
  // time.
  private async tellRunning(
    port: number,
    announce: boolean,
    known: boolean,
  ): Promise<void> {
    const configs = await findAgentConfigs(port, await this.getToken());
    if (configs.some((config) => !config.currentToken)) {
      return tellOldToken(port);
    }
    if (configs.length > 0 && announce) {
      const generate = "Set up another agent";
      const all =
        new Set(configs.map((config) => config.agent)).size ===
        Object.keys(AGENT_LABELS).length;
      const picked = await notify(
        `kdb MCP server is running on port ${port}, and an agent is already set up for it.`,
        MessageKind.INFO,
        { logger },
        ...(all ? [] : [generate]),
      );
      if (picked === generate) {
        await commands.executeCommand("kdb.mcp.generateConfig");
      }
      return;
    }
    if (configs.length > 0 || (known && !announce)) {
      return;
    }
    void markPortOffered(port);
    const generate = "Generate MCP config";
    const picked = await notify(
      `kdb MCP server is running on port ${port}. To connect an AI agent, generate its config.`,
      MessageKind.INFO,
      { logger },
      generate,
    );
    if (picked === generate) {
      await commands.executeCommand("kdb.mcp.generateConfig");
    }
  }

  private async bind(port: number): Promise<Server | NodeJS.ErrnoException> {
    const server = createServer((req, res) => {
      void this.handle(req, res, port);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, MCP_HOST, () => {
          server.off("error", reject);
          resolve();
        });
      });
    } catch (error) {
      return error as NodeJS.ErrnoException;
    }
    server.on("error", (error) =>
      notify("MCP server error", MessageKind.DEBUG, { logger, params: error }),
    );
    return server;
  }

  private async handle(
    req: IncomingMessage,
    res: ServerResponse,
    port: number,
  ): Promise<void> {
    try {
      // The Host check blocks DNS rebinding; the Origin check blocks browsers
      const host = req.headers.host;
      if (host !== `${MCP_HOST}:${port}` && host !== `localhost:${port}`) {
        return reply(res, 403, { error: "Host not allowed" });
      }
      if (!isLocalOrigin(req.headers.origin)) {
        return reply(res, 403, { error: "Origin not allowed" });
      }
      const url = new URL(req.url ?? "/", `http://${MCP_HOST}`);
      const path = url.pathname;

      // Unauthenticated so a port probe never sends the token. It reveals the
      // window's folder name, the pid, a random id and whether it has an
      // allowed connection connected, not the path. A probe's challenge gets
      // the proof that this server is one of the user's windows (see probeHealth).
      if (path === "/health") {
        if (req.method !== "GET") {
          res.setHeader("Allow", "GET");
          return reply(res, 405, { error: "Method not allowed" });
        }
        const challenge = url.searchParams.get("challenge");
        return reply(res, 200, {
          server: "kdb-mcp",
          workspace: workspaceName(),
          pid: process.pid,
          instance: INSTANCE,
          connected: hasUsableConnection(),
          ...(isHealthChallenge(challenge) && this.windowKey
            ? { proof: healthProof(this.windowKey, port, challenge) }
            : {}),
        });
      }

      if (!this.authorized(req.headers.authorization)) {
        res.setHeader("WWW-Authenticate", "Bearer");
        // Agents show this body in their error, so say how to fix it
        return reply(res, 401, {
          error: "Unauthorized",
          hint: req.headers.authorization
            ? "The token doesn't match this kdb MCP server. It may have been regenerated. Run 'KX: Generate MCP config' in VS Code and update the agent's config."
            : "Send the kdb MCP token as 'Authorization: Bearer <token>'. Run 'KX: Generate MCP config' in VS Code to get it.",
        });
      }

      if (path === "/mcp") {
        // Stateless: no sessions, so no GET stream or DELETE
        if (req.method !== "POST") {
          res.setHeader("Allow", "POST");
          return reply(res, 405, { error: "Method not allowed" });
        }
        if (!workspace.isTrusted || !isMcpEnabled()) {
          return reply(res, 503, { error: "MCP access is turned off" });
        }
        await this.serveMcp(req, res);
        return;
      }

      return reply(res, 404, { error: "Not found" });
    } catch (error) {
      notify("MCP request failed", MessageKind.DEBUG, {
        logger,
        params: error,
      });
      if (!res.headersSent) {
        reply(res, 500, { error: "Internal error" });
      }
    }
  }

  private async serveMcp(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const server = new McpServer(
      {
        name: MCP_SERVER_NAME,
        version: ext.context.extension.packageJSON.version ?? "0.0.0",
      },
      {
        instructions:
          "This server is the kdb VS Code extension. It gives access to the user's kdb+ and q processes (kdb+, KDB-X, q). For any request about kdb+ or q processes, servers or data, use these tools rather than other MCP servers or connectors: call list_connections to see the processes available, then run_q to query one. If no processes are listed, or the server can't be reached, check that the kdb+ or q process is running, connected in the kdb VS Code extension, and has MCP access allowed.",
      },
    );
    registerTools(server, workspaceName());
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  }

  private authorized(header: string | undefined): boolean {
    if (!this.token || !header?.startsWith("Bearer ")) {
      return false;
    }
    const given = Buffer.from(header.slice("Bearer ".length).trim());
    const expected = Buffer.from(this.token);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
}

function isLocalOrigin(origin: string | undefined): boolean {
  if (origin === undefined) {
    return true;
  }
  try {
    const url = new URL(origin);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      LOCAL_HOSTNAMES.has(url.hostname)
    );
  } catch {
    return false;
  }
}

function reply(res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

export const kdbMcpServer = new KdbMcpServer();

// Allowing access is the user's opt-in, so the server runs while any
// connection has it, connected or not. An agent then finds the server before
// the user connects, and a q process that stops is reported by the tools as
// that connection, not as the whole server going away.
function hasAllowedConnection(): boolean {
  return getMcpAllowedLabels().length > 0;
}

// Starts the server while MCP is enabled, the workspace is trusted (both
// checked by start()) and a connection is allowed. It never opens a
// connection itself. announce: see start().
export async function startMcpServerIfNeeded(
  retry = false,
  announce = false,
): Promise<void> {
  if (hasAllowedConnection()) {
    await kdbMcpServer.start(retry, announce);
    const connected = ext.connectedConnectionList.filter(isAllowedAndConnected);
    if (kdbMcpServer.running && connected.length > 0) {
      void checkProcessTimeouts(connected);
    }
  }
}

// Frees the port once no connection has access. Disconnecting leaves it
// running.
export async function stopMcpServerIfUnused(): Promise<void> {
  if (!hasAllowedConnection()) {
    await kdbMcpServer.stop();
  }
}

// Editors built on VS Code (Open VSX) may lack the lm MCP API. Without it the
// server still runs for agents configured by URL, it just isn't listed in the
// editor's own MCP servers.
function registerDefinitionProvider(context: ExtensionContext): void {
  if (typeof lm?.registerMcpServerDefinitionProvider !== "function") {
    notify(
      "MCP server definition provider API unavailable in this editor.",
      MessageKind.DEBUG,
      { logger },
    );
    return;
  }
  try {
    context.subscriptions.push(
      lm.registerMcpServerDefinitionProvider("kdb.mcp", {
        onDidChangeMcpServerDefinitions: kdbMcpServer.onDidChange,
        provideMcpServerDefinitions: () => {
          const definition = kdbMcpServer.definition();
          return definition ? [definition] : [];
        },
      }),
    );
  } catch (error) {
    notify(
      "Could not register the MCP server definition provider.",
      MessageKind.DEBUG,
      { logger, params: error },
    );
  }
}

export function registerMcpServer(context: ExtensionContext): void {
  updateMcpContext();
  registerDefinitionProvider(context);

  context.subscriptions.push(
    kdbMcpServer,
    context.secrets.onDidChange((event) => {
      if (event.key === TOKEN_KEY) {
        void kdbMcpServer.reloadToken();
      } else if (event.key === WINDOW_KEY) {
        void kdbMcpServer.reloadWindowKey();
      } else if (event.key === HANDOVER_KEY) {
        void kdbMcpServer.handOver();
      }
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("kdb.mcp.enabled")) {
        // The tree marker only shows while MCP is on
        ext.serverProvider.reload();
        if (isMcpEnabled()) {
          void startMcpServerIfNeeded();
        } else {
          void kdbMcpServer.stop();
        }
      } else if (event.affectsConfiguration("kdb.mcp.port")) {
        // Saving a port picked when the configured one was taken lands here
        // too, with the server already on it
        if (
          kdbMcpServer.running &&
          kdbMcpServer.currentPort === configuredPort()
        ) {
          return;
        }
        // Also retries a start that failed because the port was taken
        void (kdbMcpServer.running
          ? kdbMcpServer.restart()
          : startMcpServerIfNeeded(true));
      }
    }),
    workspace.onDidGrantWorkspaceTrust(() => void startMcpServerIfNeeded()),
    // Access is saved for every window, so another window may have changed it
    // while this one was in the background. Its menus, markers and server
    // only follow its own changes, so catch up when it's focused again.
    window.onDidChangeWindowState((state) => {
      if (state.focused) {
        updateMcpContext();
        ext.serverProvider.reload();
        void stopMcpServerIfUnused().then(() => startMcpServerIfNeeded());
      }
    }),
  );

  void startMcpServerIfNeeded();
}
