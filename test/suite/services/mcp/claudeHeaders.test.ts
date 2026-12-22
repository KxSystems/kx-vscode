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
import { execSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import * as sinon from "sinon";

import { fakeContext, TEST_STORAGE } from "./fakeContext";
import { freePort, waitUntil } from "./mcpTestHelpers";
import { ext } from "../../../../src/extensionVariables";
import * as agentConfigs from "../../../../src/services/mcp/agentConfigs";
import {
  claudeHeadersFile,
  claudeHeadersHelper,
  syncClaudeHeaders,
  writeClaudeHeaders,
} from "../../../../src/services/mcp/claudeHeaders";
import * as mcpPorts from "../../../../src/services/mcp/mcpPorts";
import { kdbMcpServer } from "../../../../src/services/mcp/mcpServer";
import * as notifications from "../../../../src/utils/notifications";

describe("the token file Claude Code reads", () => {
  let claudeDir: string;
  let configDir: string | undefined;

  const header = () => JSON.parse(readFileSync(claudeHeadersFile(), "utf8"));
  // A ~/.claude.json with one user-scope kdb-vscode entry
  const claudeEntry = (headersHelper: string, port = 7464) =>
    writeFileSync(
      join(claudeDir, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          "kdb-vscode": {
            type: "http",
            url: `http://127.0.0.1:${port}/mcp`,
            headersHelper,
          },
        },
      }),
    );

  beforeEach(() => {
    ext.context = fakeContext();
    rmSync(TEST_STORAGE, { recursive: true, force: true });
    // Never the real ~/.claude.json
    claudeDir = mkdtempSync(join(tmpdir(), "kdb-claude-config-"));
    configDir = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = claudeDir;
  });

  afterEach(() => {
    if (configDir === undefined) {
      delete process.env.CLAUDE_CONFIG_DIR;
    } else {
      process.env.CLAUDE_CONFIG_DIR = configDir;
    }
    rmSync(claudeDir, { recursive: true, force: true });
  });

  after(() => {
    rmSync(TEST_STORAGE, { recursive: true, force: true });
  });

  it("is kept in the extension's storage", () => {
    assert.strictEqual(
      claudeHeadersFile(),
      join(TEST_STORAGE, "mcp-headers.json"),
    );
  });

  it("holds the Authorization header, readable only by the user", async function () {
    await writeClaudeHeaders("secret-token");

    assert.deepStrictEqual(header(), { Authorization: "Bearer secret-token" });
    if (process.platform !== "win32") {
      assert.strictEqual(statSync(claudeHeadersFile()).mode & 0o777, 0o600);
    }
  });

  const anyPort = async () => true;

  it("isn't created by a token change when Claude Code wasn't set up", async () => {
    assert.strictEqual(await syncClaudeHeaders("new-token", anyPort), false);

    assert.ok(!existsSync(claudeHeadersFile()));
  });

  it("isn't created for a Claude Code entry that reads another file", async () => {
    claudeEntry("cat /somewhere/else/mcp-headers.json");

    assert.strictEqual(await syncClaudeHeaders("new-token", anyPort), false);

    assert.ok(!existsSync(claudeHeadersFile()));
  });

  // Reinstalling the extension or clearing VS Code's storage removes it,
  // folders and all
  it("is made again, folders and all, while Claude Code's entry reads it", async () => {
    claudeEntry(claudeHeadersHelper());

    assert.strictEqual(await syncClaudeHeaders("new-token", anyPort), true);

    assert.deepStrictEqual(header(), { Authorization: "Bearer new-token" });
  });

  it("is made again when the server starts", async () => {
    const port = await freePort();
    claudeEntry(claudeHeadersHelper(), port);
    sinon.stub(mcpPorts, "configuredPort").returns(port);
    sinon.stub(mcpPorts, "saveConfiguredPort").resolves();
    sinon.stub(agentConfigs, "findAgentConfigs").resolves([]);
    sinon.stub(notifications, "notify").resolves(undefined);
    try {
      assert.strictEqual(await kdbMcpServer.start(true), true);
      await waitUntil(() => existsSync(claudeHeadersFile()));

      assert.deepStrictEqual(header(), {
        Authorization: `Bearer ${await kdbMcpServer.getToken()}`,
      });
    } finally {
      await kdbMcpServer.stop();
      sinon.restore();
    }
  });

  it("takes the new token when it is regenerated", async () => {
    await writeClaudeHeaders("old-token");
    claudeEntry(claudeHeadersHelper());
    // One of the user's windows serves the entry's port
    sinon.stub(mcpPorts, "probeHealth").resolves({
      kind: "kdb",
      health: { server: "kdb-mcp", workspace: "other" },
    });
    try {
      assert.strictEqual(await kdbMcpServer.regenerateToken(), true);

      assert.deepStrictEqual(header(), {
        Authorization: `Bearer ${await kdbMcpServer.getToken()}`,
      });
      assert.notStrictEqual(await kdbMcpServer.getToken(), "old-token");
    } finally {
      sinon.restore();
    }
  });

  // Claude Code runs the helper in Node's default shell (shell: true), cmd.exe
  // on Windows and /bin/sh elsewhere, as execSync does, so a path with a space
  // must still print the file in either
  it("prints the file from a shell, even with a space in its path", () => {
    const dir = mkdtempSync(join(tmpdir(), "kdb headers "));
    try {
      mkdirSync(join(dir, "Application Support"));
      const file = join(dir, "Application Support", "mcp-headers.json");
      writeFileSync(file, '{"Authorization":"Bearer x"}');

      const helper = claudeHeadersHelper(file);
      const printed = execSync(helper, { encoding: "utf8" });

      assert.match(helper, process.platform === "win32" ? /^type "/ : /^cat /);
      assert.strictEqual(printed, '{"Authorization":"Bearer x"}');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
