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
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";

import {
  agentsWithEntry,
  codexFile,
  findAgentConfigs,
} from "../../../../src/services/mcp/agentConfigs";

const PORT = 6464;
const TOKEN = "current-token";
const URL = `http://127.0.0.1:${PORT}/mcp`;

describe("agentConfigs", () => {
  const saved: { [key: string]: string | undefined } = {};
  const keys = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "HOME", "APPDATA"];
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "kdb-agent-configs-"));
    for (const key of keys) saved[key] = process.env[key];
    process.env.CLAUDE_CONFIG_DIR = join(home, "claude");
    process.env.CODEX_HOME = join(home, "codex");
    // Claude Desktop's config is under the home folder, or APPDATA on Windows
    process.env.HOME = home;
    process.env.APPDATA = join(home, "AppData");
  });

  afterEach(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(home, { recursive: true, force: true });
  });

  function write(file: string, text: string) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }

  function claudeCode(config: unknown) {
    write(join(home, "claude", ".claude.json"), JSON.stringify(config));
  }

  function desktop(config: unknown) {
    const file =
      process.platform === "darwin"
        ? join(
            home,
            "Library",
            "Application Support",
            "Claude",
            "claude_desktop_config.json",
          )
        : process.platform === "win32"
          ? join(home, "AppData", "Claude", "claude_desktop_config.json")
          : join(home, ".config", "Claude", "claude_desktop_config.json");
    write(file, JSON.stringify(config));
  }

  function codex(text: string) {
    write(join(home, "codex", "config.toml"), text);
  }

  it("finds nothing when no agent has a config", async () => {
    assert.deepStrictEqual(await findAgentConfigs(PORT, TOKEN), []);
    assert.deepStrictEqual(await agentsWithEntry("kdb-vscode"), new Set());
  });

  it("puts Codex's config under CODEX_HOME", () => {
    assert.strictEqual(codexFile(), join(home, "codex", "config.toml"));
  });

  describe("Claude Code", () => {
    it("finds an entry for the port, with the current token", async () => {
      claudeCode({
        mcpServers: {
          "kdb-vscode": {
            type: "http",
            url: URL,
            headers: { Authorization: `Bearer ${TOKEN}` },
          },
        },
      });

      assert.deepStrictEqual(await findAgentConfigs(PORT, TOKEN), [
        { agent: "claude", name: "kdb-vscode", currentToken: true },
      ]);
    });

    it("says when the entry's token is not the current one", async () => {
      claudeCode({
        mcpServers: {
          mine: { url: URL, headers: { authorization: "bearer old" } },
        },
      });

      assert.deepStrictEqual(await findAgentConfigs(PORT, TOKEN), [
        { agent: "claude", name: "mine", currentToken: false },
      ]);
    });

    it("counts an entry with no token it can read as current", async () => {
      claudeCode({
        mcpServers: {
          env: { url: URL, headers: { Authorization: "${KDB_TOKEN}" } },
        },
      });

      const [found] = await findAgentConfigs(PORT, TOKEN);
      assert.strictEqual(found.currentToken, true);
    });

    it("leaves out entries for another port, host or path", async () => {
      claudeCode({
        mcpServers: {
          port: { url: `http://127.0.0.1:${PORT + 1}/mcp` },
          host: { url: `http://example.com:${PORT}/mcp` },
          path: { url: `http://127.0.0.1:${PORT}/other` },
          https: { url: `https://127.0.0.1:${PORT}/mcp` },
          bad: { url: "not a url" },
          localhost: { url: `http://localhost:${PORT}/mcp/` },
        },
      });

      const found = await findAgentConfigs(PORT, TOKEN);
      assert.deepStrictEqual(
        found.map((entry) => entry.name),
        ["localhost"],
      );
    });

    it("reads user scope only, not a project's entries", async () => {
      claudeCode({
        projects: { "/work": { mcpServers: { project: { url: URL } } } },
      });

      assert.deepStrictEqual(await findAgentConfigs(PORT, TOKEN), []);
    });

    it("ignores a config that is not JSON", async () => {
      write(join(home, "claude", ".claude.json"), "{ not json");

      assert.deepStrictEqual(await findAgentConfigs(PORT, TOKEN), []);
    });
  });

  describe("Claude Desktop", () => {
    it("finds the mcp-remote bridge to the port, its token filled from env", async () => {
      desktop({
        mcpServers: {
          "kdb-vscode": {
            command: "npx",
            args: [
              "mcp-remote@0.1.0",
              URL,
              "--header",
              "Authorization:Bearer ${KDB_TOKEN}",
            ],
            env: { KDB_TOKEN: TOKEN },
          },
        },
      });

      assert.deepStrictEqual(await findAgentConfigs(PORT, TOKEN), [
        { agent: "desktop", name: "kdb-vscode", currentToken: true },
      ]);
    });

    it("says when the bridge's token is not the current one", async () => {
      desktop({
        mcpServers: {
          old: {
            args: [URL, "--header", "Authorization: Bearer stale"],
          },
        },
      });

      const [found] = await findAgentConfigs(PORT, TOKEN);
      assert.strictEqual(found.currentToken, false);
    });
  });

  describe("Codex", () => {
    it("finds an entry with its token in http_headers", async () => {
      codex(
        [
          "[mcp_servers.kdb-vscode]",
          `url = "${URL}"`,
          "",
          "[mcp_servers.kdb-vscode.http_headers]",
          `Authorization = "Bearer ${TOKEN}"`,
        ].join("\n"),
      );

      assert.deepStrictEqual(await findAgentConfigs(PORT, TOKEN), [
        { agent: "codex", name: "kdb-vscode", currentToken: true },
      ]);
    });

    it("finds an entry with an inline http_headers table", async () => {
      codex(
        [
          '[mcp_servers."kdb vscode"]',
          `url = '${URL}'`,
          `http_headers = { "Authorization" = "Bearer stale" }`,
        ].join("\r\n"),
      );

      assert.deepStrictEqual(await findAgentConfigs(PORT, TOKEN), [
        { agent: "codex", name: "kdb vscode", currentToken: false },
      ]);
    });

    it("leaves out keys of other tables", async () => {
      codex(
        [
          "[mcp_servers.kdb]",
          `url = "http://127.0.0.1:${PORT + 1}/mcp"`,
          "[profiles.x]",
          `url = "${URL}"`,
        ].join("\n"),
      );

      assert.deepStrictEqual(await findAgentConfigs(PORT, TOKEN), []);
    });
  });

  describe("agentsWithEntry", () => {
    it("names each agent with an entry of that name, wherever it points", async () => {
      claudeCode({
        mcpServers: { "kdb-vscode": { url: "http://127.0.0.1:1/mcp" } },
      });
      codex('[mcp_servers.kdb-vscode]\nurl = "http://elsewhere/mcp"\n');
      desktop({ mcpServers: { other: { args: [URL] } } });

      assert.deepStrictEqual(
        await agentsWithEntry("kdb-vscode"),
        new Set(["claude", "codex"]),
      );
    });
  });

  it("finds entries in every agent's config at once", async () => {
    claudeCode({ mcpServers: { a: { url: URL } } });
    desktop({ mcpServers: { b: { args: [URL] } } });
    codex(`[mcp_servers.c]\nurl = "${URL}"\n`);

    const found = await findAgentConfigs(PORT, TOKEN);
    assert.deepStrictEqual(
      found.map((entry) => `${entry.agent}:${entry.name}`).sort(),
      ["claude:a", "codex:c", "desktop:b"],
    );
  });
});
