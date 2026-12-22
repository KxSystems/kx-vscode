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
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import * as sinon from "sinon";
import * as vscode from "vscode";

import {
  allowMcpAccess,
  generateMcpConfig,
  regenerateMcpToken,
  removeAllMcpAccessCommand,
  removeMcpAccess,
} from "../../../src/commands/mcpCommand";
import { ext } from "../../../src/extensionVariables";
import * as agentConfigs from "../../../src/services/mcp/agentConfigs";
import * as claudeHeaders from "../../../src/services/mcp/claudeHeaders";
import {
  claudeHeadersFile,
  claudeHeadersHelper,
} from "../../../src/services/mcp/claudeHeaders";
import * as mcpAccess from "../../../src/services/mcp/mcpAccess";
import * as mcpPorts from "../../../src/services/mcp/mcpPorts";
import { kdbMcpServer } from "../../../src/services/mcp/mcpServer";
import * as notifications from "../../../src/utils/notifications";
import { fakeContext, TEST_STORAGE } from "../services/mcp/fakeContext";
import { kdbNode, LOCAL_NODE_LABEL } from "../services/mcp/mcpTestHelpers";

// The JSON entry the copied Claude Code command passes to claude: the last
// single-quoted argument, undone as PowerShell (Legacy) and the program's own
// command line parsing would on Windows, or as a POSIX shell would elsewhere
function entryIn(command: string): unknown {
  const end = command.lastIndexOf("'");
  const quoted = command.slice(command.lastIndexOf(" '", end - 1) + 2, end);
  return JSON.parse(
    process.platform === "win32"
      ? quoted.replace(/''/g, "'").replace(/(\\*)\1\\"/g, '$1"')
      : quoted.replace(/'\\''/g, "'"),
  );
}

// Whether a notification with this text was shown
function shownIn(notify: sinon.SinonStub, text: string): boolean {
  return notify.args.some(([message]) => String(message).includes(text));
}

describe("MCP commands", () => {
  let reload: sinon.SinonStub;
  let notify: sinon.SinonStub;
  // The real claude and ~/.claude.json are never reached: an empty PATH, no
  // bundled claude and a Claude config folder of the test's own, whatever a
  // test answers to Add to Claude Code
  let isolated: string;
  let realPath: string | undefined;
  let realConfigDir: string | undefined;

  beforeEach(() => {
    isolated = mkdtempSync(join(tmpdir(), "kdb-mcp-command-"));
    realPath = process.env.PATH;
    realConfigDir = process.env.CLAUDE_CONFIG_DIR;
    process.env.PATH = isolated;
    process.env.CLAUDE_CONFIG_DIR = isolated;
    const getExtension = vscode.extensions.getExtension;
    sinon
      .stub(vscode.extensions, "getExtension")
      .callsFake((id: string) =>
        id === "anthropic.claude-code" ? undefined : getExtension(id),
      );
    // The real agent config files aren't read
    sinon.stub(agentConfigs, "findAgentConfigs").resolves([]);
    sinon.stub(agentConfigs, "agentsWithEntry").resolves(new Set());
    ext.context = fakeContext();
    ext.connectionsList.length = 0;
    ext.connectedConnectionList.length = 0;
    reload = sinon.stub();
    ext.serverProvider = { reload } as any;
    notify = sinon.stub(notifications, "notify").resolves(undefined);
  });

  afterEach(async () => {
    // Allowing access starts the server, even with nothing connected
    await kdbMcpServer.stop();
    sinon.restore();
    process.env.PATH = realPath;
    if (realConfigDir === undefined) {
      delete process.env.CLAUDE_CONFIG_DIR;
    } else {
      process.env.CLAUDE_CONFIG_DIR = realConfigDir;
    }
    rmSync(isolated, { recursive: true, force: true });
    rmSync(TEST_STORAGE, { recursive: true, force: true });
  });

  describe("consent dialog", () => {
    beforeEach(function () {
      // Access is only offered in trusted workspaces
      if (!vscode.workspace.isTrusted) {
        this.skip();
      }
      // Allowing access starts the server. These tests are about the dialog,
      // so don't bind a port: one held elsewhere (say by the developer's own
      // VS Code on 7464) would wait on the port-in-use prompt.
      sinon.stub(kdbMcpServer, "start").resolves(true);
    });

    it("asks the first time, with the credentials warning, and allows on accept", async () => {
      const dialog = sinon
        .stub(vscode.window, "showInformationMessage")
        .resolves("Allow" as any);

      await allowMcpAccess(kdbNode("local-q"));

      assert.ok(dialog.calledOnce);
      const [message, options] = dialog.firstCall.args as unknown as [
        string,
        vscode.MessageOptions,
      ];
      assert.match(message, /Allow AI agents to query/);
      assert.strictEqual(options.modal, true);
      assert.match(
        options.detail ?? "",
        /Don't type passwords or other credentials/,
      );
      assert.strictEqual(mcpAccess.isMcpAllowed(LOCAL_NODE_LABEL), true);
      assert.strictEqual(
        ext.context.globalState.get(mcpAccess.EXPLAINED_KEY),
        true,
      );
    });

    it("leaves access off when it is declined", async () => {
      sinon.stub(vscode.window, "showInformationMessage").resolves(undefined);

      await allowMcpAccess(kdbNode("local-q"));

      assert.strictEqual(mcpAccess.isMcpAllowed(LOCAL_NODE_LABEL), false);
      assert.strictEqual(
        ext.context.globalState.get(mcpAccess.EXPLAINED_KEY),
        undefined,
      );
    });

    it("doesn't ask again once it has been accepted", async () => {
      await ext.context.globalState.update(mcpAccess.EXPLAINED_KEY, true);
      const dialog = sinon.stub(vscode.window, "showInformationMessage");

      await allowMcpAccess(kdbNode("local-q"));

      assert.ok(dialog.notCalled);
      assert.strictEqual(mcpAccess.isMcpAllowed(LOCAL_NODE_LABEL), true);
    });

    it("explains that the setting is off and allows nothing when MCP is off", async () => {
      sinon.stub(mcpAccess, "isMcpEnabled").returns(false);
      const dialog = sinon.stub(vscode.window, "showInformationMessage");

      await allowMcpAccess(kdbNode("local-q"));

      assert.ok(dialog.notCalled);
      assert.strictEqual(mcpAccess.isMcpAllowed(LOCAL_NODE_LABEL), false);
      assert.match(notify.firstCall.args[0], /kdb\.mcp\.enabled/);
    });
  });

  describe("removing access", () => {
    it("removes access from one connection and refreshes the menus", async () => {
      await mcpAccess.setMcpAccess(LOCAL_NODE_LABEL, true);

      await removeMcpAccess(kdbNode("local-q"));

      assert.strictEqual(mcpAccess.isMcpAllowed(LOCAL_NODE_LABEL), false);
      assert.ok(reload.calledOnce);
      assert.ok(notify.calledOnce);
    });

    it("does nothing when not given a connection", async () => {
      await removeMcpAccess(undefined);

      assert.ok(reload.notCalled);
    });

    it("removes access from every connection", async () => {
      await mcpAccess.setMcpAccess("dev", true);
      await mcpAccess.setMcpAccess("prod", true);

      await removeAllMcpAccessCommand();

      assert.deepStrictEqual(mcpAccess.getMcpAllowedLabels(), []);
      assert.ok(reload.calledOnce);
      assert.ok(notify.calledOnce);
    });
  });

  describe("regenerateMcpToken", () => {
    it("replaces the token and says the agent configs need updating", async () => {
      const before = await kdbMcpServer.getToken();

      await regenerateMcpToken();

      assert.notStrictEqual(await kdbMcpServer.getToken(), before);
      assert.match(notify.firstCall.args[0], /old one no longer works/);
    });

    it("says Claude Code reads the new token by itself once it was set up", async () => {
      rmSync(TEST_STORAGE, { recursive: true, force: true });
      await claudeHeaders.writeClaudeHeaders("old-token");
      // Claude Code's entry is on a port one of the user's windows serves
      writeFileSync(
        join(isolated, ".claude.json"),
        JSON.stringify({
          mcpServers: {
            "kdb-vscode": {
              type: "http",
              url: "http://127.0.0.1:7464/mcp",
              headersHelper: claudeHeadersHelper(),
            },
          },
        }),
      );
      sinon.stub(mcpPorts, "probeHealth").resolves({
        kind: "kdb",
        health: { server: "kdb-mcp", workspace: "other" },
      });
      try {
        await regenerateMcpToken();

        assert.match(
          notify.firstCall.args[0],
          /Claude Code reads the new token by itself/,
        );
        assert.deepStrictEqual(
          JSON.parse(readFileSync(claudeHeadersFile(), "utf8")),
          { Authorization: `Bearer ${await kdbMcpServer.getToken()}` },
        );
      } finally {
        rmSync(TEST_STORAGE, { recursive: true, force: true });
      }
    });
  });

  describe("generateMcpConfig", () => {
    it("sets tool_timeout_sec in the Codex config", async () => {
      sinon.stub(kdbMcpServer, "running").get(() => true);
      sinon.stub(kdbMcpServer, "currentPort").get(() => 7464);
      sinon.stub(kdbMcpServer, "getToken").resolves("token");
      // Codex has a single config, so only the agent is asked for
      sinon
        .stub(vscode.window, "showQuickPick")
        .callsFake(async (items: any) => {
          const list = await items;
          return list.find((item: any) => item.label === "Codex") ?? list[0];
        });
      // The clipboard can't be stubbed, so the test reads what was copied
      await vscode.env.clipboard.writeText("");
      // Copied only when the notice's Copy button is clicked
      notify.resolves("Copy");

      await generateMcpConfig();

      const toml = await vscode.env.clipboard.readText();
      assert.match(toml, /^\[mcp_servers\.kdb-vscode\]$/m);
      assert.match(toml, /^tool_timeout_sec = 72$/m);
    });

    it("copies a Claude Desktop entry that runs mcp-remote with the token in env", async () => {
      sinon.stub(kdbMcpServer, "running").get(() => true);
      sinon.stub(kdbMcpServer, "currentPort").get(() => 7464);
      sinon.stub(kdbMcpServer, "getToken").resolves("secret-token");
      // Claude Desktop has a single config, so only the agent is asked for
      const pick = sinon
        .stub(vscode.window, "showQuickPick")
        .callsFake(async (items: any) => {
          const list = await items;
          return list.find((item: any) => item.label === "Claude Desktop");
        });
      await vscode.env.clipboard.writeText("");
      notify.resolves("Copy");

      await generateMcpConfig();

      assert.strictEqual(pick.callCount, 1);
      const config = JSON.parse(await vscode.env.clipboard.readText());
      const names = Object.keys(config.mcpServers);
      assert.strictEqual(names.length, 1);
      assert.strictEqual(names[0], "kdb-vscode");
      const entry = config.mcpServers[names[0]];
      assert.strictEqual(entry.command, "npx");
      assert.deepStrictEqual(entry.args.slice(0, 3), [
        "-y",
        "mcp-remote@0.16.6",
        "http://127.0.0.1:7464/mcp",
      ]);
      // No space in the header arg, which Claude Desktop on Windows breaks;
      // the value comes from env
      assert.ok(entry.args.includes("Authorization:${KDB_MCP_AUTH}"));
      assert.ok(entry.args.every((arg: string) => !arg.includes(" ")));
      assert.ok(entry.args.every((arg: string) => !arg.includes("secret")));
      assert.deepStrictEqual(entry.env, {
        KDB_MCP_AUTH: "Bearer secret-token",
      });
      // One notice gives the steps with Copy; copying adds no other notice
      const prompt = notify
        .getCalls()
        .find((call) => call.args.includes("Copy"));
      assert.match(prompt!.args[0], /claude_desktop_config\.json/);
      assert.match(prompt!.args[0], /Add it to mcpServers in that file\./);
      assert.strictEqual(
        notify.lastCall.args[1],
        notifications.MessageKind.DEBUG,
      );
    });

    it("asks the user to allow and connect when the server isn't running", async () => {
      sinon.stub(kdbMcpServer, "running").get(() => false);
      const pick = sinon.stub(vscode.window, "showQuickPick");

      await generateMcpConfig();

      assert.ok(pick.notCalled);
      assert.match(notify.firstCall.args[0], /isn't running/);
    });

    it("says MCP is off when kdb.mcp.enabled is off", async () => {
      sinon.stub(mcpAccess, "isMcpEnabled").returns(false);
      const pick = sinon.stub(vscode.window, "showQuickPick");

      await generateMcpConfig();

      assert.ok(pick.notCalled);
      assert.match(notify.firstCall.args[0], /turned off/);
    });
    it("leaves the clipboard alone until Copy is clicked", async () => {
      sinon.stub(kdbMcpServer, "running").get(() => true);
      sinon.stub(kdbMcpServer, "currentPort").get(() => 7464);
      sinon.stub(kdbMcpServer, "getToken").resolves("token");
      sinon
        .stub(vscode.window, "showQuickPick")
        .callsFake(async (items: any) =>
          (await items).find((item: any) => item.label === "Codex"),
        );
      await vscode.env.clipboard.writeText("something else");

      await generateMcpConfig();

      assert.strictEqual(
        await vscode.env.clipboard.readText(),
        "something else",
      );
      assert.match(notify.lastCall.args[0], /^Copy an entry for ~\/\.codex/);
      assert.deepStrictEqual(notify.lastCall.args.slice(3), [
        "Copy",
        "Copy and open config.toml",
      ]);
    });
  });

  describe("generateMcpConfig on another port", () => {
    it("names the Claude Code entry kdb-vscode and replaces an existing kdb-vscode entry", async () => {
      sinon.stub(kdbMcpServer, "running").get(() => true);
      sinon.stub(kdbMcpServer, "currentPort").get(() => 7500);
      sinon.stub(kdbMcpServer, "getToken").resolves("secret-token");
      (agentConfigs.agentsWithEntry as sinon.SinonStub).resolves(
        new Set(["claude"]),
      );
      sinon
        .stub(vscode.window, "showQuickPick")
        .callsFake(async (items: any) =>
          (await items).find((item: any) => item.label === "Claude Code"),
        );
      await vscode.env.clipboard.writeText("");
      notify.resolves("Copy");

      await generateMcpConfig();

      const copied = await vscode.env.clipboard.readText();
      const commands =
        "claude mcp remove --scope user kdb-vscode; claude mcp add-json --scope user kdb-vscode '";
      assert.ok(
        copied.startsWith(
          process.platform === "win32"
            ? `& { $PSNativeCommandArgumentPassing = 'Legacy'; ${commands}`
            : commands,
        ),
      );
      // Nothing secret goes on the clipboard or into the shell history: the
      // entry reads the token from a file
      assert.ok(!copied.includes("secret-token"));
      assert.deepStrictEqual(entryIn(copied), {
        type: "http",
        url: "http://127.0.0.1:7500/mcp",
        headersHelper: claudeHeadersHelper(),
      });
      assert.deepStrictEqual(
        JSON.parse(readFileSync(claudeHeadersFile(), "utf8")),
        { Authorization: "Bearer secret-token" },
      );
      // Either notice says the existing entry is replaced first, and where
      // the token is kept
      assert.ok(
        shownIn(
          notify,
          "This replaces the 'kdb-vscode' entry already in your Claude Code user configuration (~/.claude.json).",
        ),
      );
      assert.ok(shownIn(notify, "Your MCP token is saved in a file"));
    });
  });

  // A stand-in claude on PATH records each call's arguments, which any user on
  // the host can read, and fails add-json when told to. The script is POSIX
  // sh, so not on Windows.
  describe("Add to Claude Code", () => {
    let dir: string;
    let path: string | undefined;

    // Each call's arguments, one array per call
    const calls = (): string[][] =>
      existsSync(join(dir, "args.log"))
        ? readFileSync(join(dir, "args.log"), "utf8")
            .split("---\n")
            .filter(Boolean)
            .map((call) => call.replace(/\n$/, "").split("\n"))
        : [];
    const shown = (text: string) => shownIn(notify, text);

    beforeEach(function () {
      if (process.platform === "win32") {
        this.skip();
      }
      rmSync(TEST_STORAGE, { recursive: true, force: true });
      dir = mkdtempSync(join(tmpdir(), "kdb-claude-"));
      writeFileSync(
        join(dir, "claude"),
        [
          "#!/bin/sh",
          // The test's PATH holds only this folder
          "PATH=/usr/bin:/bin",
          'd=$(dirname "$0")',
          'printf \'%s\\n\' "$@" >> "$d/args.log"',
          'echo --- >> "$d/args.log"',
          'if [ "$2" = "add-json" ] && [ -f "$d/fail" ]; then',
          '  echo "Error: simulated add-json failure" >&2',
          "  exit 1",
          "fi",
          "",
        ].join("\n"),
      );
      chmodSync(join(dir, "claude"), 0o755);
      // On top of the empty PATH every test gets
      path = process.env.PATH;
      process.env.PATH = dir;
      sinon.stub(kdbMcpServer, "running").get(() => true);
      sinon.stub(kdbMcpServer, "currentPort").get(() => 7500);
      sinon.stub(kdbMcpServer, "getToken").resolves("secret-token");
      sinon
        .stub(vscode.window, "showQuickPick")
        .callsFake(async (items: any) =>
          (await items).find((item: any) => item.label === "Claude Code"),
        );
    });

    afterEach(() => {
      if (dir) {
        process.env.PATH = path;
        rmSync(dir, { recursive: true, force: true });
      }
      rmSync(TEST_STORAGE, { recursive: true, force: true });
    });

    it("passes an entry with no token, saves the token file, and replaces the old entry", async () => {
      (agentConfigs.agentsWithEntry as sinon.SinonStub).resolves(
        new Set(["claude"]),
      );
      notify.onFirstCall().resolves("Add to Claude Code");

      await generateMcpConfig();

      const [remove, add] = calls();
      assert.deepStrictEqual(remove, [
        "mcp",
        "remove",
        "--scope",
        "user",
        "kdb-vscode",
      ]);
      assert.deepStrictEqual(add.slice(0, 5), [
        "mcp",
        "add-json",
        "--scope",
        "user",
        "kdb-vscode",
      ]);
      assert.deepStrictEqual(JSON.parse(add[5]), {
        type: "http",
        url: "http://127.0.0.1:7500/mcp",
        headersHelper: claudeHeadersHelper(),
      });
      assert.ok(
        calls().every((call) => !call.join(" ").includes("secret-token")),
      );
      assert.deepStrictEqual(
        JSON.parse(readFileSync(claudeHeadersFile(), "utf8")),
        { Authorization: "Bearer secret-token" },
      );
      assert.ok(shown("replacing the kdb entry it already had"));
    });

    it("says the old entry was removed when adding fails", async () => {
      (agentConfigs.agentsWithEntry as sinon.SinonStub).resolves(
        new Set(["claude"]),
      );
      writeFileSync(join(dir, "fail"), "");
      notify.onFirstCall().resolves("Add to Claude Code");

      await generateMcpConfig();

      assert.ok(shown("simulated add-json failure"));
      assert.ok(
        shown(
          "The existing 'kdb-vscode' entry was removed, so Claude Code has no kdb MCP server until the server is added again.",
        ),
      );
      assert.ok(shown("Copy the command to run it in a terminal instead."));
      assert.ok(!shown("up to date"));
    });

    it("says nothing was removed when adding fails with no old entry", async () => {
      writeFileSync(join(dir, "fail"), "");
      notify.onFirstCall().resolves("Add to Claude Code");

      await generateMcpConfig();

      assert.ok(calls().every((call) => call[1] !== "remove"));
      assert.ok(shown("simulated add-json failure"));
      assert.ok(!shown("was removed"));
    });

    it("runs nothing, so the old entry stays, when the token file can't be saved", async () => {
      (agentConfigs.agentsWithEntry as sinon.SinonStub).resolves(
        new Set(["claude"]),
      );
      sinon
        .stub(claudeHeaders, "writeClaudeHeaders")
        .rejects(new Error("disk full"));
      notify.onFirstCall().resolves("Add to Claude Code");

      await generateMcpConfig();

      assert.deepStrictEqual(calls(), []);
      assert.ok(shown("Couldn't save the MCP token file Claude Code reads"));
    });

    it("copies the command when Copy is picked after a failure", async () => {
      writeFileSync(join(dir, "fail"), "");
      await vscode.env.clipboard.writeText("");
      notify.onFirstCall().resolves("Add to Claude Code");
      notify.onSecondCall().resolves("Copy");

      await generateMcpConfig();

      const copied = await vscode.env.clipboard.readText();
      assert.ok(
        copied.startsWith("claude mcp add-json --scope user kdb-vscode '"),
      );
      assert.deepStrictEqual(entryIn(copied), {
        type: "http",
        url: "http://127.0.0.1:7500/mcp",
        headersHelper: claudeHeadersHelper(),
      });
    });

    it("offers only Copy when no claude is found", async () => {
      rmSync(join(dir, "claude"));
      const pick = vscode.window.showQuickPick as sinon.SinonStub;

      await generateMcpConfig();

      const items = await pick.firstCall.args[0];
      const item = items.find((entry: any) => entry.label === "Claude Code");
      assert.match(item.description, /copies a command to run in a terminal/);
      assert.ok(
        shown(
          "Copy a command that adds the kdb MCP server to Claude Code for all projects",
        ),
      );
      assert.ok(shown("Your MCP token is saved in a file"));
      assert.ok(!shown("Add the kdb MCP server to Claude Code"));
      // Nothing is written until Copy is picked
      assert.ok(!existsSync(claudeHeadersFile()));
    });
  });
});
