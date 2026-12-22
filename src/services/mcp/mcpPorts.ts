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

import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { readFile } from "fs/promises";
import { request } from "http";
import { createServer } from "net";
import { posix } from "path";
import { ConfigurationTarget, Uri, window, workspace } from "vscode";

import { ext } from "../../extensionVariables";

export const MCP_HOST = "127.0.0.1";
// The port used when kdb.mcp.port isn't set
const DEFAULT_MCP_PORT = 7464;
const MIN_PORT = 1024;
const MAX_PORT = 65535;
const SCAN_LIMIT = 100;
// Suggested ports start this far above a taken one, to stay clear of the
// ports next to it that people often use for q (e.g. 7465)
const PORT_GAP = 10;

// The folder the window has open: the .code-workspace file, else the first
// folder. Undefined when no folder is open. Only workspaceName() uses it, for
// the window's display name; it's separate so tests can fake the folder.
export function workspaceKey(): string | undefined {
  const file = workspace.workspaceFile;
  if (file && file.scheme !== "untitled") {
    return file.toString();
  }
  return workspace.workspaceFolders?.[0]?.uri.toString();
}

// The name workspaceName() shows for a workspaceKey()
export function folderName(key: string): string {
  try {
    return posix.basename(Uri.parse(key).path).replace(/\.code-workspace$/, "");
  } catch {
    return key;
  }
}

// Ports the user has been offered an agent config for, or made one for, so a
// start the user didn't ask for doesn't offer it again
const OFFERED_KEY = "kdb.mcp.offeredPorts";

export function isKnownPort(port: number): boolean {
  return (ext.context?.globalState?.get<number[]>(OFFERED_KEY) ?? []).includes(
    port,
  );
}

export async function markPortOffered(port: number): Promise<void> {
  const ports = ext.context?.globalState?.get<number[]>(OFFERED_KEY) ?? [];
  if (!ports.includes(port)) {
    await ext.context.globalState.update(OFFERED_KEY, [...ports, port]);
  }
}

// One port for every window: kdb.mcp.port is machine scoped, so a workspace
// can't give its window a port of its own
export function configuredPort(): number {
  return workspace
    .getConfiguration("kdb")
    .get<number>("mcp.port", DEFAULT_MCP_PORT);
}

// Saves a port picked when the configured one was taken, so agent configs
// made for it keep working next session
export async function saveConfiguredPort(port: number): Promise<void> {
  await workspace
    .getConfiguration("kdb")
    .update("mcp.port", port, ConfigurationTarget.Global);
}

function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, MCP_HOST, () => probe.close(() => resolve(true)));
  });
}

// Scans upwards for a port that binds
export async function nextFreePort(after: number): Promise<number | undefined> {
  const first = after + PORT_GAP;
  const last = Math.min(first + SCAN_LIMIT, MAX_PORT);
  for (let port = first; port <= last; port++) {
    if (await canBind(port)) {
      return port;
    }
  }
  return undefined;
}

type McpHealth = {
  server: "kdb-mcp";
  workspace: string;
  pid?: number;
  // Random per window, unlike pids, which repeat across machines
  instance?: string;
  // Whether agents reach any connection there. Unset by older windows.
  connected?: boolean;
};

export type PortOwner = "me" | "other user" | "unknown";

// What a probe found on the port: one of the user's windows, proved by the
// window key (or run as this OS user), a program that says it's a kdb MCP
// server but couldn't prove it, or neither. otherUser: the port is known to
// belong to another OS user, rather than its owner being unknown. owner: which
// OS user runs the other program, since one that doesn't answer as kdb-mcp may
// still have been sent agents' tokens.
export type HealthProbe =
  | { kind: "kdb"; health: McpHealth }
  | { kind: "unproven"; otherUser: boolean }
  | { kind: "other"; owner: PortOwner }
  // Nothing listened by the time the probe connected: the holder let the
  // port go after the bind failed
  | { kind: "free" };

// Which OS user listens on the port, from /proc/net/tcp and tcp6 on Linux
// (shared servers, SSH hosts and WSL). Elsewhere it's unknown.
export async function portOwner(port: number): Promise<PortOwner> {
  const uid = process.getuid?.();
  if (process.platform !== "linux" || uid === undefined) {
    return "unknown";
  }
  const hexPort = port.toString(16).toUpperCase().padStart(4, "0");
  const uids: number[] = [];
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n").slice(1)) {
      // sl local_address rem_address st tx:rx tr:when retrnsmt uid
      const fields = line.trim().split(/\s+/);
      const listening = fields[3] === "0A";
      if (listening && fields[1]?.endsWith(`:${hexPort}`)) {
        uids.push(Number(fields[7]));
      }
    }
  }
  if (uids.length === 0) {
    return "unknown";
  }
  return uids.every((owner) => owner === uid) ? "me" : "other user";
}

const CHALLENGE = /^[0-9a-f]{64}$/;

export function isHealthChallenge(challenge: unknown): challenge is string {
  return typeof challenge === "string" && CHALLENGE.test(challenge);
}

// The answer to a /health challenge. Only a window holding the window key can
// work it out, and the key itself never leaves. That key is kept in
// SecretStorage, which every one of the user's windows shares and no agent
// is given, unlike the token, which agents send to whatever holds their port.
// The port is part of it, so a program on this port can't pass the challenge
// on to a kdb server on another port and return its answer.
export function healthProof(key: string, port: number, challenge: string) {
  return createHmac("sha256", key)
    .update(`kdb-mcp-health:${port}:${challenge}`)
    .digest("hex");
}

// "refused" when nothing listens on the port; undefined when the holder
// doesn't answer in time or drops the connection
function call(
  port: number,
  path: string,
  timeout: number,
): Promise<{ status: number; body: string } | "refused" | undefined> {
  return new Promise((resolve) => {
    const req = request(
      {
        host: MCP_HOST,
        port,
        path,
        method: "GET",
        timeout,
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: text }),
        );
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", (error: NodeJS.ErrnoException) =>
      resolve(error.code === "ECONNREFUSED" ? "refused" : undefined),
    );
    req.end();
  });
}

// Every OS user shares 127.0.0.1, so on a shared machine another account's
// program can hold the port and claim to be a kdb MCP server. The probe sends
// a fresh random challenge and accepts the answer with the right proof for
// the window key (see healthProof), so the key is never sent and a recorded
// answer can't be replayed. Without the proof it accepts a server this OS user
// runs (see portOwner).
export async function probeHealth(
  port: number,
  key: string,
): Promise<HealthProbe> {
  const challenge = randomBytes(32).toString("hex");
  const other = async (): Promise<HealthProbe> => ({
    kind: "other",
    owner: await portOwner(port),
  });
  const path = `/health?challenge=${challenge}`;
  // A window whose extension host is busy (say, with a large result) can
  // take more than a second to answer, so one that doesn't is asked again
  // and given longer before it counts as another program
  let res = await call(port, path, 1000);
  if (res === undefined) {
    res = await call(port, path, 5000);
  }
  if (res === "refused") {
    return { kind: "free" };
  }
  if (res?.status !== 200) {
    return other();
  }
  let health: (McpHealth & { proof?: unknown }) | undefined;
  try {
    health = JSON.parse(res.body);
  } catch {
    return other();
  }
  if (health?.server !== "kdb-mcp") {
    return other();
  }
  if (typeof health.workspace !== "string") {
    return { kind: "unproven", otherUser: false };
  }
  const expected = Buffer.from(healthProof(key, port, challenge));
  const given = Buffer.from(
    typeof health.proof === "string" ? health.proof : "",
  );
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    // A program run as this OS user is trusted as much as the user, so a
    // window running an older kdb extension (no proof), or one whose key
    // another window has just replaced, still counts as one of the user's
    // windows
    const owner = await portOwner(port);
    if (owner !== "me") {
      return { kind: "unproven", otherUser: owner === "other user" };
    }
  }
  return {
    kind: "kdb",
    health: {
      server: "kdb-mcp",
      workspace: windowLabel(health.workspace),
      pid: typeof health.pid === "number" ? health.pid : undefined,
      instance:
        typeof health.instance === "string" &&
        /^[0-9a-f]{32}$/.test(health.instance)
          ? health.instance
          : undefined,
      connected:
        typeof health.connected === "boolean" ? health.connected : undefined,
    },
  };
}

// Whatever holds the port can claim to be a kdb MCP server, so the window name
// it reports is shown only as plain text: letters, digits, spaces and . _ -,
// cut short. That keeps markdown or command links out of the notices it goes
// into.
export function windowLabel(text: string): string {
  return (
    text
      .replace(/[^\p{L}\p{N} ._-]/gu, "")
      .trim()
      .slice(0, 64) || "unnamed"
  );
}

function validatePort(value: string): string | undefined {
  const port = Number(value);
  return Number.isInteger(port) && port >= MIN_PORT && port <= MAX_PORT
    ? undefined
    : `Enter a whole number from ${MIN_PORT} to ${MAX_PORT}.`;
}

// reason completes "Port N …", e.g. "is used by another program".
// Undefined means Don't start.
export async function askForAnotherPort(
  port: number,
  reason: string,
): Promise<number | undefined> {
  const next = await nextFreePort(port);
  const useNext = next !== undefined ? `Use port ${next}` : undefined;
  const choose = "Choose port…";
  const dontStart = "Don't start";
  const items = [useNext, choose, dontStart].filter(
    (item): item is string => item !== undefined,
  );

  const picked = await window.showWarningMessage(
    `Port ${port} ${reason}. Select another port for the kdb MCP server.`,
    ...items,
  );
  if (picked === useNext) {
    return next;
  }
  if (picked === choose) {
    const value = await window.showInputBox({
      title: "kdb MCP server port",
      prompt: `A port from ${MIN_PORT} to ${MAX_PORT} for the kdb MCP server, saved in kdb.mcp.port`,
      value: String(next ?? port + PORT_GAP),
      validateInput: validatePort,
    });
    return value === undefined ? undefined : Number(value);
  }
  return undefined;
}
