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
import * as sinon from "sinon";
import * as vscode from "vscode";

import { fakeContext } from "./fakeContext";
import { freePort, serveHttp } from "./mcpTestHelpers";
import { ext } from "../../../../src/extensionVariables";
import {
  askForAnotherPort,
  folderName,
  healthProof,
  nextFreePort,
  probeHealth,
} from "../../../../src/services/mcp/mcpPorts";

describe("MCP ports", () => {
  beforeEach(() => {
    ext.context = fakeContext();
  });

  afterEach(() => {
    sinon.restore();
  });

  describe("folderName", () => {
    it("uses the .code-workspace file name without its extension", () => {
      assert.strictEqual(
        folderName("file:///home/user/proj/team.code-workspace"),
        "team",
      );
    });

    it("uses the folder name for a folder key", () => {
      assert.strictEqual(folderName("file:///home/user/proj"), "proj");
    });
  });

  describe("probeHealth", () => {
    it("accepts a kdb MCP server that proves the token, without sending it", async () => {
      let authorization: string | undefined = "unset";
      let url = "";
      const server = await serveHttp((req, res) => {
        authorization = req.headers.authorization;
        url = req.url ?? "";
        const challenge = new URL(url, "http://x").searchParams.get(
          "challenge",
        )!;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            server: "kdb-mcp",
            workspace: "team",
            pid: 1,
            proof: healthProof("secret", server.port, challenge),
          }),
        );
      });
      try {
        const probe = await probeHealth(server.port, "secret");

        assert.strictEqual(probe.kind, "kdb");
        assert.strictEqual(authorization, undefined);
        assert.ok(!url.includes("secret"));
      } finally {
        await server.close();
      }
    });

    it("says unproven when another user's kdb MCP server can't prove the token", async () => {
      // Any program in the test runs as this OS user, which is trusted, so
      // pretend to be a different one
      if (process.getuid) {
        sinon.stub(process, "getuid").returns(process.getuid() + 1);
      }
      const server = await serveHttp((_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            server: "kdb-mcp",
            workspace: "team",
            pid: 1,
            proof: healthProof("other-token", server.port, "0".repeat(64)),
          }),
        );
      });
      try {
        const probe = await probeHealth(server.port, "secret");

        assert.strictEqual(probe.kind, "unproven");
      } finally {
        await server.close();
      }
    });

    it("returns undefined when another program holds the port", async () => {
      const server = await serveHttp((_req, res) => {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<html>not mcp</html>");
      });
      try {
        assert.strictEqual(
          (await probeHealth(server.port, "secret")).kind,
          "other",
        );
      } finally {
        await server.close();
      }
    });

    it("says the port is free when nothing is listening", async () => {
      // As when the holder lets the port go between the bind and the probe
      const server = await serveHttp((_req, res) => res.end());
      const port = server.port;
      await server.close();

      assert.strictEqual((await probeHealth(port, "secret")).kind, "free");
    });

    // The instance names the window a handover is for, so only the id format
    // gets through from whatever holds the port
    for (const [instance, kept] of [
      ["ab".repeat(16), true],
      ["not-an-id", false],
      [42, false],
    ] as const) {
      it(`${kept ? "keeps" : "drops"} the instance ${JSON.stringify(instance)}`, async () => {
        const server = await serveHttp((req, res) => {
          const challenge = new URL(
            req.url ?? "/",
            "http://localhost",
          ).searchParams.get("challenge")!;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              server: "kdb-mcp",
              workspace: "team",
              pid: 1,
              instance,
              proof: healthProof("secret", server.port, challenge),
            }),
          );
        });
        try {
          const probe = await probeHealth(server.port, "secret");

          assert.strictEqual(probe.kind, "kdb");
          assert.strictEqual(
            probe.kind === "kdb" && probe.health.instance,
            kept ? instance : undefined,
          );
        } finally {
          await server.close();
        }
      });
    }

    it("accepts a valid proof from another OS user's process, since only the user's windows hold the key", async () => {
      // A window on the same host run as another OS user shares the key
      const uid = process.getuid?.();
      if (uid !== undefined) {
        sinon.stub(process, "getuid").returns(uid + 1);
      }
      const server = await serveHttp((req, res) => {
        const challenge = new URL(
          req.url ?? "/",
          "http://localhost",
        ).searchParams.get("challenge")!;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            server: "kdb-mcp",
            workspace: "team",
            pid: 1,
            proof: healthProof("window-key", server.port, challenge),
          }),
        );
      });
      try {
        assert.strictEqual(
          (await probeHealth(server.port, "window-key")).kind,
          "kdb",
        );
      } finally {
        await server.close();
      }
    });

    it("says unproven for another user's program that answers the challenge with another key", async () => {
      // As a program agents have sent their token to could: the token isn't
      // the window key
      const uid = process.getuid?.();
      if (uid !== undefined) {
        sinon.stub(process, "getuid").returns(uid + 1);
      }
      const server = await serveHttp((req, res) => {
        const challenge = new URL(
          req.url ?? "/",
          "http://localhost",
        ).searchParams.get("challenge")!;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            server: "kdb-mcp",
            workspace: "team",
            pid: 1,
            proof: healthProof("agent-token", server.port, challenge),
          }),
        );
      });
      try {
        const probe = await probeHealth(server.port, "window-key");

        assert.strictEqual(probe.kind, "unproven");
        assert.strictEqual(
          probe.kind === "unproven" && probe.otherUser,
          process.platform === "linux",
        );
      } finally {
        await server.close();
      }
    });

    it("says which OS user runs a program that isn't a kdb MCP server", async function () {
      // Only Linux can tell who listens on a port
      if (process.platform !== "linux") {
        this.skip();
      }
      const server = await serveHttp((_req, res) => res.writeHead(404).end());
      try {
        const mine = await probeHealth(server.port, "window-key");
        sinon.stub(process, "getuid").returns(process.getuid!() + 1);
        const theirs = await probeHealth(server.port, "window-key");

        assert.deepStrictEqual(mine, { kind: "other", owner: "me" });
        assert.deepStrictEqual(theirs, { kind: "other", owner: "other user" });
      } finally {
        await server.close();
      }
    });

    it("says the owner of a program that isn't a kdb MCP server is unknown off Linux", async function () {
      if (process.platform === "linux") {
        this.skip();
      }
      const server = await serveHttp((_req, res) => res.writeHead(404).end());
      try {
        assert.deepStrictEqual(await probeHealth(server.port, "window-key"), {
          kind: "other",
          owner: "unknown",
        });
      } finally {
        await server.close();
      }
    });
  });

  describe("nextFreePort", () => {
    // A port nothing is using, with the ten below it as the "taken" port
    async function freeBase(): Promise<number> {
      return (await freePort()) - 10;
    }

    it("starts ten above the taken port", async () => {
      const taken = await freeBase();

      assert.strictEqual(await nextFreePort(taken), taken + 10);
    });

    it("skips a port that is already bound", async () => {
      const server = await serveHttp((_req, res) => res.end());
      try {
        const port = await nextFreePort(server.port - 10);

        assert.ok(port !== undefined && port > server.port);
      } finally {
        await server.close();
      }
    });

    it("returns undefined when there is no room above the taken port", async () => {
      assert.strictEqual(await nextFreePort(65530), undefined);
    });
  });

  describe("askForAnotherPort", () => {
    it("returns the suggested free port when the user picks it", async () => {
      sinon
        .stub(vscode.window, "showWarningMessage")
        .callsFake(((_message: string, ...items: string[]) =>
          Promise.resolve(
            items.find((item) => item.startsWith("Use port")),
          )) as any);

      const next = await askForAnotherPort(7460, "is used by another program");

      assert.strictEqual(typeof next, "number");
      assert.ok(
        next! >= 7470,
        "the suggestion starts ten above the taken port",
      );
    });

    it("returns undefined when the user picks Don't start", async () => {
      sinon
        .stub(vscode.window, "showWarningMessage")
        .resolves("Don't start" as any);

      assert.strictEqual(
        await askForAnotherPort(7460, "is used by another program"),
        undefined,
      );
    });

    it("returns the port typed in when the user chooses one", async () => {
      sinon
        .stub(vscode.window, "showWarningMessage")
        .resolves("Choose port…" as any);
      sinon.stub(vscode.window, "showInputBox").resolves("7777");

      assert.strictEqual(
        await askForAnotherPort(7460, "is used by another program"),
        7777,
      );
    });

    it("returns undefined when the typed port is cancelled", async () => {
      sinon
        .stub(vscode.window, "showWarningMessage")
        .resolves("Choose port…" as any);
      sinon.stub(vscode.window, "showInputBox").resolves(undefined);

      assert.strictEqual(
        await askForAnotherPort(7460, "is used by another program"),
        undefined,
      );
    });

    it("rejects a port outside the allowed range", async () => {
      sinon
        .stub(vscode.window, "showWarningMessage")
        .resolves("Choose port…" as any);
      const input = sinon
        .stub(vscode.window, "showInputBox")
        .resolves(undefined);

      await askForAnotherPort(7460, "is used by another program");

      const validate = input.firstCall.args[0]!.validateInput!;
      assert.ok(validate("80"), "a privileged port is refused");
      assert.ok(validate("65536"), "a port above 65535 is refused");
      assert.strictEqual(validate("7777"), undefined);
    });
  });
});
