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

import { readFile } from "fs/promises";
import { homedir } from "os";
import { join } from "path";

// Reads the user-level config files Generate MCP config writes for, to tell
// whether an agent is already set up for a port. Read only: nothing here
// writes to them or logs what they hold, and only their MCP sections are
// looked at. Under WSL or SSH remote these are the remote's files, so Claude
// Desktop on the local machine isn't seen.

export type AgentId = "claude" | "desktop" | "codex";

// One fixed name for the agent-side entry, and the name the server reports:
// only one window serves at a time, so an agent needs one entry, whatever
// folder is open or none
export const MCP_SERVER_NAME = "kdb-vscode";

export const AGENT_LABELS: { [agent in AgentId]: string } = {
  claude: "Claude Code",
  desktop: "Claude Desktop",
  codex: "Codex",
};

type AgentConfig = {
  agent: AgentId;
  // The entry's name in the agent's config. Entries are matched by URL, so
  // this needn't be MCP_SERVER_NAME: one added by hand can have any name.
  name: string;
  // False when the entry's token isn't the current one, so it's refused
  currentToken: boolean;
};

// An entry with no token it could read (e.g. one taken from an environment
// variable) counts as current, so it isn't reported as broken
type Entry = { name: string; urls: string[]; token?: string };

function claudeCodeFile(): string {
  return join(process.env.CLAUDE_CONFIG_DIR ?? homedir(), ".claude.json");
}

export function codexFile(): string {
  return join(
    process.env.CODEX_HOME ?? join(homedir(), ".codex"),
    "config.toml",
  );
}

function claudeDesktopFile(): string {
  switch (process.platform) {
    case "darwin":
      return join(
        homedir(),
        "Library",
        "Application Support",
        "Claude",
        "claude_desktop_config.json",
      );
    case "win32":
      return join(
        process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"),
        "Claude",
        "claude_desktop_config.json",
      );
    default:
      return join(homedir(), ".config", "Claude", "claude_desktop_config.json");
  }
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

async function readJson(file: string): Promise<any> {
  const text = await readText(file);
  if (text === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function bearer(value: unknown): string | undefined {
  return typeof value === "string"
    ? /^\s*Bearer\s+(\S+)/i.exec(value)?.[1]
    : undefined;
}

function servers(config: any): [string, any][] {
  const found = config?.mcpServers;
  return found && typeof found === "object" ? Object.entries(found) : [];
}

// Top-level mcpServers is user scope, the only scope the generated command
// uses; project-scoped entries reach one folder only
async function claudeCodeEntries(): Promise<Entry[]> {
  return servers(await readJson(claudeCodeFile())).map(([name, server]) => {
    const headers = server?.headers ?? {};
    const auth = Object.keys(headers).find(
      (key) => key.toLowerCase() === "authorization",
    );
    return {
      name,
      urls: typeof server?.url === "string" ? [server.url] : [],
      token: auth ? bearer(headers[auth]) : undefined,
    };
  });
}

// The ports of Claude Code's user-scope entries whose headersHelper is this
// command, undefined for an entry whose URL isn't a local /mcp one. Undefined
// when ~/.claude.json can't be read, so a file Claude Code is part way through
// writing isn't taken as having no entries.
export async function claudeCodePortsFor(
  helper: string,
): Promise<(number | undefined)[] | undefined> {
  const config = await readJson(claudeCodeFile());
  if (config === undefined) {
    return undefined;
  }
  return servers(config)
    .filter(([, server]) => server?.headersHelper === helper)
    .map(([, server]) => localMcpPort(server?.url));
}

// The mcp-remote bridge: the URL is one of the args, and the header is an
// arg, with ${VAR} filled from env
async function claudeDesktopEntries(): Promise<Entry[]> {
  return servers(await readJson(claudeDesktopFile())).map(([name, server]) => {
    const env: { [key: string]: unknown } = server?.env ?? {};
    const args: string[] = Array.isArray(server?.args)
      ? server.args.filter((arg: unknown) => typeof arg === "string")
      : [];
    const filled = args.map((arg) =>
      arg.replace(/\$\{(\w+)\}/g, (_, key) => String(env[key] ?? "")),
    );
    const header = filled.find((arg) => /^\s*Authorization\s*:/i.test(arg));
    return {
      name,
      urls: args,
      token: header ? bearer(header.replace(/^[^:]*:/, "")) : undefined,
    };
  });
}

// A TOML string value, basic ("…") or literal ('…')
function tomlString(text: string): string | undefined {
  const basic = /^"((?:[^"\\]|\\.)*)"/.exec(text);
  if (basic) {
    try {
      return JSON.parse(`"${basic[1]}"`);
    } catch {
      return undefined;
    }
  }
  return /^'([^']*)'/.exec(text)?.[1];
}

// Not a TOML parser: reads only url and an Authorization header from
// [mcp_servers.<name>] and its [mcp_servers.<name>.http_headers] table,
// which covers the entry Generate MCP config makes
function parseCodexEntries(text: string): Entry[] {
  const entries = new Map<string, Entry>();
  let current: Entry | undefined;
  let inHeaders = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const table =
      /^\[\s*mcp_servers\.("[^"]+"|'[^']+'|[\w-]+)(\.http_headers)?\s*\]/.exec(
        line,
      );
    if (table) {
      const name = table[1].replace(/^["']|["']$/g, "");
      current = entries.get(name) ?? { name, urls: [] };
      entries.set(name, current);
      inHeaders = table[2] !== undefined;
      continue;
    }
    if (line.startsWith("[")) {
      current = undefined;
      continue;
    }
    if (!current) {
      continue;
    }
    const pair = /^([\w-]+|"[^"]+")\s*=\s*(.*)$/.exec(line);
    if (!pair) {
      continue;
    }
    const key = pair[1].replace(/"/g, "");
    if (!inHeaders && key === "url") {
      const url = tomlString(pair[2]);
      if (url !== undefined) {
        current.urls.push(url);
      }
    } else if (!inHeaders && key === "http_headers") {
      const auth = /["']?Authorization["']?\s*=\s*(.*)$/i.exec(pair[2]);
      current.token = auth ? bearer(tomlString(auth[1])) : current.token;
    } else if (inHeaders && key.toLowerCase() === "authorization") {
      current.token = bearer(tomlString(pair[2]));
    }
  }
  return [...entries.values()];
}

async function codexEntries(): Promise<Entry[]> {
  const text = await readText(codexFile());
  return text === undefined ? [] : parseCodexEntries(text);
}

// The port of a local http://…/mcp URL, else undefined
function localMcpPort(url: unknown): number | undefined {
  if (typeof url !== "string") {
    return undefined;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") &&
      parsed.port !== "" &&
      parsed.pathname.replace(/\/$/, "") === "/mcp"
      ? Number(parsed.port)
      : undefined;
  } catch {
    return undefined;
  }
}

function servesPort(url: string, port: number): boolean {
  return localMcpPort(url) === port;
}

const READERS: { [agent in AgentId]: () => Promise<Entry[]> } = {
  claude: claudeCodeEntries,
  desktop: claudeDesktopEntries,
  codex: codexEntries,
};

// The entries in each agent's config that point at the kdb MCP server on this
// port. A missing or unreadable file means not set up.
export async function findAgentConfigs(
  port: number,
  token: string,
): Promise<AgentConfig[]> {
  const found = await Promise.all(
    (Object.keys(READERS) as AgentId[]).map(async (agent) => {
      try {
        return (await READERS[agent]())
          .filter((entry) => entry.urls.some((url) => servesPort(url, port)))
          .map((entry) => ({
            agent,
            name: entry.name,
            currentToken: entry.token === undefined || entry.token === token,
          }));
      } catch {
        return [];
      }
    }),
  );
  return found.flat();
}

// The agents whose config has an entry with this name, whatever it points at,
// so a new entry replaces it rather than clashing with it
export async function agentsWithEntry(name: string): Promise<Set<AgentId>> {
  const found = await Promise.all(
    (Object.keys(READERS) as AgentId[]).map(async (agent) => {
      try {
        return (await READERS[agent]()).some((entry) => entry.name === name)
          ? [agent]
          : [];
      } catch {
        return [];
      }
    }),
  );
  return new Set(found.flat());
}
