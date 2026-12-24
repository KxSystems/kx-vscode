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
import { readFileSync } from "fs";
import { resolve } from "path";
import * as sinon from "sinon";

import { LocalConnection } from "../../../src/classes/localConnection";
import { ext } from "../../../src/extensionVariables";
import {
  explainKxdaNotAllowed,
  KXDA_LOADER,
  kxdaLoaderCall,
  KxdaMode,
  kxdaModuleText,
  kxdaOpenCall,
  kxdaOpenLambda,
  kxdaPeekCall,
  kxdaStamp,
} from "../../../src/utils/kxda";
import * as loggers from "../../../src/utils/loggers";
import * as notifications from "../../../src/utils/notifications";

describe("LocalConnection", () => {
  let localConn: LocalConnection;
  let connectStub: sinon.SinonStub;
  let disconnectStub: sinon.SinonStub;
  let getConnectionStub: sinon.SinonStub;

  beforeEach(() => {
    localConn = new LocalConnection("127.0.0.1:5001", "testLabel", []);
    connectStub = sinon.stub(localConn, "connect");
    disconnectStub = sinon.stub(localConn, "disconnect");
    getConnectionStub = sinon.stub(localConn, "getConnection");
  });

  afterEach(() => {
    connectStub.restore();
    disconnectStub.restore();
    getConnectionStub.restore();
  });

  it("Should create a new connection object", () => {
    const conn = new LocalConnection("server:5001", "server1", []);
    assert.strictEqual(
      conn.connected,
      false,
      "Connection should be created but not connected.",
    );
  });

  it("Should create a new connection object (full options)", () => {
    const conn = new LocalConnection(
      "server:5001",
      "server1",
      [],
      ["username", "password"],
      true,
    );
    assert.strictEqual(
      conn.connected,
      false,
      "Connection should be created but not connected.",
    );
  });

  it("Should create a new connection object", () => {
    const conn = new LocalConnection("server:5001", "server1", []);
    conn.disconnect();
    assert.strictEqual(
      conn.connected,
      false,
      "Connection should be created but not connected.",
    );
  });

  it("should have the correct label", () => {
    assert.strictEqual(localConn.connLabel, "testLabel");
  });

  it("should get connection", () => {
    getConnectionStub.callsFake(() => {
      return "fakeConnection";
    });

    const conn = localConn.getConnection();
    assert.strictEqual(conn, "fakeConnection");
  });

  describe("executeQuery", () => {
    beforeEach(() => {
      // executeQuery() also fires off a trailing updateGlobal() call; stub
      // it away so each test only has to answer the query's own callback.
      sinon.stub(localConn, "updateGlobal" as any);
      // Avoids queryWrapper() reading evaluateQ.q/formatQ.q off disk via
      // ext.context.asAbsolutePath, which isn't available in this suite.
      localConn.useAPI = true;
    });

    it("should resolve (not reject) with an 'Error:'-prefixed message on a syntax error (e.g. a missing bracket)", async () => {
      // A missing closing bracket breaks tokenizing itself, before
      // evalInContext ever runs, so it surfaces as a raw IPC-level error
      // with no stacktrace, not a graceful res.error dict.
      localConn["connection"] = <any>{
        k: sinon.stub().callsArgWith(2, new Error("{")),
      };

      const result = await localConn.executeQuery("f:{[x] x+1");

      assert.strictEqual(result, "Error: {");
    });

    it("should prefix a graceful type error (e.g. char + int) with 'Error:'", async () => {
      localConn["connection"] = <any>{
        k: sinon.stub().callsArgWith(2, null, {
          data: null,
          error: true,
          errorMsg: "type",
        }),
      };

      const result = await localConn.executeQuery('1+"a"');

      assert.strictEqual(result, "Error: type");
    });

    it("should prefix a graceful undefined-variable error with 'Error:' and keep its stacktrace", async () => {
      localConn["connection"] = <any>{
        k: sinon.stub().callsArgWith(2, null, {
          data: null,
          error: true,
          errorMsg: "undefinedFn",
          stacktrace: "  [1]  b:undefinedFn[2];\n         ^\n",
        }),
      };

      const result = await localConn.executeQuery("a:1;b:undefinedFn[2];a+b");

      assert.strictEqual(
        result,
        "Error: undefinedFn\n  [1]  b:undefinedFn[2];\n         ^\n",
      );
    });

    describe("row limit", () => {
      let kStub: sinon.SinonStub;

      beforeEach(() => {
        kStub = sinon
          .stub()
          .callsArgWith(2, null, { data: '"ok"', error: false });
        localConn["connection"] = <any>{ k: kStub };
      });

      it("should send the rowLimit for a q query", async () => {
        await localConn.executeQuery("til 10", undefined, false, false, {
          limit: 10,
          from: "last",
        });

        assert.deepStrictEqual(kStub.firstCall.args[1], {
          ctx: ".",
          code: "til 10",
          returnFormat: "structuredText",
          sampleFn: null,
          sampleSize: null,
          rowLimit: { size: 10, from: "last" },
        });
      });

      it("should send the rowLimit for a python query and keep its sample", async () => {
        await localConn.executeQuery("1+1", undefined, false, true, {
          limit: 1000,
          from: "first",
        });

        assert.deepStrictEqual(kStub.firstCall.args[1], {
          code: "1+1",
          returnFormat: "structuredText",
          sample_fn: "first",
          sample_size: 10000,
          rowLimit: { size: 1000, from: "first" },
        });
      });
    });

    // A custom .z.pg, or a gateway that wraps every result, answers with
    // whatever it likes instead of the wrapper's data/error dictionary.
    for (const [shape, response] of [
      ["a string", "wrapped"],
      ["a dictionary without data", { a: 1, b: 2 }],
      ["nothing", null],
      ["an envelope whose data is not text", { data: { a: 1 }, code: 200 }],
      ["an error flag without a message", { error: true, msg: "timeout" }],
      // Envelopes that reuse the wrapper's key names get past the shape check,
      // but their data is not the structured text asked for.
      ["an envelope whose data is not JSON", { data: "OK", error: false }],
      ["an envelope with no data", { data: null, error: false }],
    ] as const) {
      it(`should resolve with an 'Error:'-prefixed message when the process answers with ${shape}`, async () => {
        localConn["connection"] = <any>{
          k: sinon.stub().callsArgWith(2, null, response),
        };

        const result = await localConn.executeQuery("til 10");

        assert.ok(
          typeof result === "string" &&
            result.startsWith("Error: ") &&
            result.includes("could not read"),
          `not the unreadable-response error: ${JSON.stringify(result)}`,
        );
      });
    }
  });

  describe("loadServerObjects", () => {
    /**
     * What a process answers the memory listing with, in the shape listMem.q
     * reports it: a namespace has a row of its own, marked isNs.
     */
    const listing = [
      { name: ".q", fname: ".q", typeNum: 99, namespace: ".", isNs: true },
      { name: ".s", fname: ".s", typeNum: 99, namespace: ".", isNs: true },
      { name: ".e2e", fname: ".e2e", typeNum: 99, namespace: ".", isNs: true },
      {
        name: "trade",
        fname: "trade",
        typeNum: 98,
        namespace: ".",
        isNs: false,
      },
    ];

    it("should leave out the namespaces a process keeps to itself", async () => {
      localConn["connection"] = <any>{};
      // The process has the .vscode namespace loaded, so the listing is asked
      // for by name rather than by sending listMem.q over.
      localConn.useAPI = true;
      sinon.stub(localConn, "executeQueryRaw").resolves(listing);

      const result = await localConn.loadServerObjects();

      assert.deepStrictEqual(
        result.map((object) => object.name),
        [".e2e", "trade"],
        "an internal namespace was listed",
      );
    });

    describe("when the process does not answer with a table", () => {
      let log: sinon.SinonStub;

      beforeEach(() => {
        localConn["connection"] = <any>{};
        localConn.useAPI = true;
        log = sinon.stub(loggers, "kdbOutputLog");
      });

      afterEach(() => {
        log.restore();
        delete (globalThis as any).evaluatedByListing;
      });

      it("should list nothing and log a warning", async () => {
        sinon.stub(localConn, "executeQueryRaw").resolves("wrapped");

        const result = await localConn.loadServerObjects();

        assert.deepStrictEqual(result, []);
        assert.ok(
          log.calledWithMatch(sinon.match("expected a table"), "WARNING"),
          "no warning was logged",
        );
      });

      it("should not run what the process sends back", async () => {
        sinon
          .stub(localConn, "executeQueryRaw")
          .resolves("globalThis.evaluatedByListing = true; []");

        await localConn.loadServerObjects();

        assert.strictEqual(
          (globalThis as any).evaluatedByListing,
          undefined,
          "the response was evaluated as code",
        );
      });
    });
  });

  describe("updateGlobals", () => {
    let notifyStub: sinon.SinonStub;

    beforeEach(() => {
      notifyStub = sinon.stub(notifications, "notify");
    });

    afterEach(() => {
      sinon.restore();
    });

    for (const [shape, globals] of [
      ["a dictionary", { a: 1 }],
      ["a string", "wrapped"],
      ["null", null],
    ] as const) {
      it(`should log at debug level and empty completions when given ${shape}`, () => {
        ext.variables.push("stale");

        localConn["updateGlobals"](globals);

        assert.strictEqual(ext.variables.length, 0, "completions not cleared");
        sinon.assert.calledOnce(notifyStub);
        assert.strictEqual(
          notifyStub.firstCall.args[1],
          notifications.MessageKind.DEBUG,
          "a non-table answer must not raise a popup",
        );
      });
    }
  });

  describe("ensureKxda", () => {
    const root = resolve(__dirname, "..", "..", "..", "..");
    const source = readFileSync(
      resolve(root, "resources", "q", "mod", "kxda", "init.q"),
    )
      .toString()
      .replace(/\r\n/g, "\n");
    // What the extension at version 1.2.3 stamps and writes
    const stamp = kxdaStamp("1.2.3", source);
    const text = kxdaModuleText(stamp, source);
    let conn: LocalConnection;
    let raw: sinon.SinonStub;
    let context: typeof ext.context;

    beforeEach(() => {
      context = ext.context;
      ext.context = <any>{
        asAbsolutePath: (path: string) => resolve(root, path),
        extension: { packageJSON: { version: "1.2.3" } },
      };
      conn = new LocalConnection("127.0.0.1:5001", "kxdaLabel", []);
      conn["connection"] = <any>{};
      raw = sinon.stub(conn, "executeQueryRaw");
      sinon.stub(notifications, "notify");
    });

    afterEach(() => {
      ext.context = context;
      sinon.restore();
    });

    it("first only looks, sending the loader as a lambda with no source", async () => {
      raw.resolves("installed 1.0");
      const mayWrite = sinon.stub().resolves(true);
      const loaded = await conn.ensureKxda(mayWrite);
      assert.deepStrictEqual(loaded, { how: "installed", version: "1.0" });
      sinon.assert.calledOnceWithExactly(raw, KXDA_LOADER, [
        stamp,
        "",
        KxdaMode.Look,
      ]);
      sinon.assert.notCalled(mayWrite);
    });

    it("asks before writing, then sends the stamped init.q to write and load", async () => {
      const path = "/home/u/.kx/mod/kxda/init.q";
      raw.onFirstCall().resolves(`missing ${path}`);
      raw.onSecondCall().resolves("written 1.0");
      const mayWrite = sinon.stub().resolves(true);
      const loaded = await conn.ensureKxda(mayWrite);
      assert.deepStrictEqual(loaded, { how: "written", version: "1.0" });
      sinon.assert.calledOnceWithExactly(mayWrite, path, false);
      sinon.assert.calledTwice(raw);
      sinon.assert.calledWithExactly(raw.secondCall, KXDA_LOADER, [
        stamp,
        text,
        KxdaMode.Write,
      ]);
    });

    it("asks before updating an older copy of its own, saying it's an update", async () => {
      const path = "/home/u/.kx/mod/kxda/init.q";
      raw.onFirstCall().resolves(`outdated ${path}`);
      raw.onSecondCall().resolves("updated 1.0");
      const mayWrite = sinon.stub().resolves(true);
      const loaded = await conn.ensureKxda(mayWrite);
      assert.deepStrictEqual(loaded, { how: "updated", version: "1.0" });
      sinon.assert.calledOnceWithExactly(mayWrite, path, true);
      sinon.assert.calledWithExactly(raw.secondCall, KXDA_LOADER, [
        stamp,
        text,
        KxdaMode.Write,
      ]);
    });

    it("doesn't update an older copy when that isn't allowed, and says so", async () => {
      const path = "/q/mod/kxda/init.q";
      raw.resolves(`outdated ${path}`);
      const mayWrite = sinon.stub().resolves(false);
      await assert.rejects(conn.ensureKxda(mayWrite), {
        message: explainKxdaNotAllowed("kxdaLabel", path, true),
      });
      sinon.assert.calledOnce(raw);
    });

    for (const how of ["reused", "installed", "found", "stale"]) {
      it(`neither asks nor writes for a copy it ${how}`, async () => {
        raw.resolves(`${how} 1.0`);
        const mayWrite = sinon.stub().resolves(true);
        const loaded = await conn.ensureKxda(mayWrite);
        assert.strictEqual(loaded.how, how);
        sinon.assert.calledOnce(raw);
        sinon.assert.notCalled(mayWrite);
      });
    }

    it("stamps the module with the extension's version and its hash", () => {
      assert.match(stamp, /^kx-vscode 1\.2\.3 sha1:[0-9a-f]{40}$/);
      assert.ok(text.startsWith(`/ ${stamp}: `));
      assert.ok(text.includes(`\nstamp:"${stamp}"\n`));
    });

    it("writes nothing when it isn't allowed, and says why", async () => {
      const path = "/home/u/.kx/mod/kxda/init.q";
      raw.resolves(`missing ${path}`);
      const mayWrite = sinon.stub().resolves(false);
      await assert.rejects(conn.ensureKxda(mayWrite), {
        message: explainKxdaNotAllowed("kxdaLabel", path, false),
      });
      sinon.assert.calledOnce(raw);
    });

    it("writes nothing when no one is asked", async () => {
      raw.resolves("missing /p/kxda/init.q");
      await assert.rejects(
        conn.ensureKxda(),
        /You chose not to allow installing kxda/,
      );
      sinon.assert.calledOnce(raw);
    });

    it("asks again on the next use after a refusal", async () => {
      raw.onFirstCall().resolves("missing /p/kxda/init.q");
      raw.onSecondCall().resolves("missing /p/kxda/init.q");
      raw.onThirdCall().resolves("written 1.0");
      const mayWrite = sinon.stub();
      mayWrite.onFirstCall().resolves(false);
      mayWrite.onSecondCall().resolves(true);
      await assert.rejects(
        conn.ensureKxda(mayWrite),
        /You chose not to allow installing kxda/,
      );
      const loaded = await conn.ensureKxda(mayWrite);
      assert.strictEqual(loaded.how, "written");
      sinon.assert.calledTwice(mayWrite);
    });

    it("sends it as text through runQQuery on a secured process", async () => {
      conn.useAPI = true;
      raw.resolves({ data: '"found 1.0"\n', error: false, errorMsg: "" });
      const loaded = await conn.ensureKxda();
      assert.deepStrictEqual(loaded, { how: "found", version: "1.0" });
      sinon.assert.calledOnceWithExactly(raw, ".vscode.runQQuery", [
        {
          ctx: ".",
          code: kxdaLoaderCall(stamp, "", KxdaMode.Look),
          returnFormat: "text",
          sampleFn: null,
          sampleSize: null,
        },
      ]);
    });

    it("loads once per connection, however often it is asked", async () => {
      raw.resolves("written 1.0");
      await Promise.all([conn.ensureKxda(), conn.ensureKxda()]);
      await conn.ensureKxda();
      sinon.assert.calledOnce(raw);
    });

    it("loads again after a disconnect", async () => {
      raw.onFirstCall().resolves("written 1.0");
      raw.onSecondCall().resolves("found 1.0");
      await conn.ensureKxda();
      conn.disconnect();
      conn["connection"] = <any>{};
      const loaded = await conn.ensureKxda();
      assert.deepStrictEqual(loaded, { how: "found", version: "1.0" });
      sinon.assert.calledTwice(raw);
    });

    it("explains a q error, and tries again on the next use", async () => {
      raw
        .onFirstCall()
        .rejects(new Error("kxda.load: could not write /t/kxda/init.q: no"));
      raw.onSecondCall().resolves("written 1.0");
      await assert.rejects(conn.ensureKxda(), /its module folder/);
      const loaded = await conn.ensureKxda();
      assert.strictEqual(loaded.how, "written");
      sinon.assert.calledTwice(raw);
    });

    it("explains an error runQQuery reports", async () => {
      conn.useAPI = true;
      raw.resolves({
        data: null,
        error: true,
        errorMsg: "Only select statements are allowed",
      });
      await assert.rejects(
        conn.ensureKxda(),
        /refused or failed[^]*\nq error: 'Only select statements are allowed$/,
      );
    });

    it("rejects a reply that isn't the loader's", async () => {
      raw.resolves("something else");
      await assert.rejects(conn.ensureKxda(), /unexpected reply/);
    });
  });

  describe("peekKxda", () => {
    const root = resolve(__dirname, "..", "..", "..", "..");
    const source = readFileSync(
      resolve(root, "resources", "q", "mod", "kxda", "init.q"),
    )
      .toString()
      .replace(/\r\n/g, "\n");
    const stamp = kxdaStamp("1.2.3", source);
    let conn: LocalConnection;
    let raw: sinon.SinonStub;
    let context: typeof ext.context;

    beforeEach(() => {
      context = ext.context;
      ext.context = <any>{
        asAbsolutePath: (path: string) => resolve(root, path),
        extension: { packageJSON: { version: "1.2.3" } },
      };
      conn = new LocalConnection("127.0.0.1:5001", "kxdaLabel", []);
      conn["connection"] = <any>{};
      raw = sinon.stub(conn, "executeQueryRaw");
      sinon.stub(notifications, "notify");
    });

    afterEach(() => {
      ext.context = context;
      sinon.restore();
    });

    it("only asks which copy is loaded, sending no module", async () => {
      raw.resolves("found 1.0");
      const loaded = await conn.peekKxda();
      assert.deepStrictEqual(loaded, { how: "found", version: "1.0" });
      sinon.assert.calledOnceWithExactly(raw, kxdaPeekCall(stamp), []);
    });

    it("stands for the load, which then asks q nothing", async () => {
      raw.resolves("stale 1.0");
      await conn.peekKxda();
      assert.ok(conn.hasKxda());
      assert.deepStrictEqual(await conn.ensureKxda(), {
        how: "stale",
        version: "1.0",
      });
      assert.deepStrictEqual(conn.loadedKxda(), {
        how: "stale",
        version: "1.0",
      });
      sinon.assert.calledOnce(raw);
    });

    it("finds none on a process without kxda, and leaves the load to come", async () => {
      raw.onFirstCall().resolves("none");
      raw.onSecondCall().resolves("written 1.0");
      assert.strictEqual(await conn.peekKxda(), undefined);
      assert.ok(!conn.hasKxda());
      assert.strictEqual(conn.loadedKxda(), undefined);
      await conn.ensureKxda();
      sinon.assert.calledTwice(raw);
    });

    it("finds none when q can't say", async () => {
      raw.rejects(new Error("'access"));
      assert.strictEqual(await conn.peekKxda(), undefined);
      assert.ok(!conn.hasKxda());
    });

    it("gives what a load found, without asking q again", async () => {
      raw.resolves("found 1.0");
      await conn.ensureKxda();
      assert.deepStrictEqual(await conn.peekKxda(), {
        how: "found",
        version: "1.0",
      });
      sinon.assert.calledOnce(raw);
    });

    it("finds none when the load failed", async () => {
      raw.rejects(new Error("kxda.load: could not write /t/kxda/init.q: no"));
      await assert.rejects(conn.ensureKxda());
      raw.resetHistory();
      // A failed load is forgotten, so this asks q again
      raw.rejects(new Error("'access"));
      assert.strictEqual(await conn.peekKxda(), undefined);
    });
  });

  describe("loadedKxda", () => {
    let conn: LocalConnection;
    let raw: sinon.SinonStub;
    let context: typeof ext.context;

    beforeEach(() => {
      context = ext.context;
      const root = resolve(__dirname, "..", "..", "..", "..");
      ext.context = <any>{
        asAbsolutePath: (path: string) => resolve(root, path),
        extension: { packageJSON: { version: "1.2.3" } },
      };
      conn = new LocalConnection("127.0.0.1:5001", "kxdaLabel", []);
      conn["connection"] = <any>{};
      raw = sinon.stub(conn, "executeQueryRaw");
      sinon.stub(notifications, "notify");
    });

    afterEach(() => {
      ext.context = context;
      sinon.restore();
    });

    it("is undefined until a load has finished", async () => {
      assert.strictEqual(conn.loadedKxda(), undefined);
      let answer: (reply: string) => void = () => undefined;
      raw.returns(new Promise((done) => (answer = done)));
      const loading = conn.ensureKxda();
      assert.strictEqual(conn.loadedKxda(), undefined);
      answer("found 1.0");
      await loading;
      assert.deepStrictEqual(conn.loadedKxda(), {
        how: "found",
        version: "1.0",
      });
    });

    it("is forgotten with kxda, and on a disconnect", async () => {
      raw.resolves("stale 1.0");
      await conn.ensureKxda();
      conn.forgetKxda();
      assert.strictEqual(conn.loadedKxda(), undefined);
      await conn.ensureKxda();
      conn.disconnect();
      assert.strictEqual(conn.loadedKxda(), undefined);
    });
  });

  describe("reloadKxda", () => {
    const root = resolve(__dirname, "..", "..", "..", "..");
    const source = readFileSync(
      resolve(root, "resources", "q", "mod", "kxda", "init.q"),
    )
      .toString()
      .replace(/\r\n/g, "\n");
    const stamp = kxdaStamp("1.2.3", source);
    const text = kxdaModuleText(stamp, source);
    let conn: LocalConnection;
    let raw: sinon.SinonStub;
    let context: typeof ext.context;

    beforeEach(() => {
      context = ext.context;
      ext.context = <any>{
        asAbsolutePath: (path: string) => resolve(root, path),
        extension: { packageJSON: { version: "1.2.3" } },
      };
      conn = new LocalConnection("127.0.0.1:5001", "kxdaLabel", []);
      conn["connection"] = <any>{};
      raw = sinon.stub(conn, "executeQueryRaw");
      sinon.stub(notifications, "notify");
    });

    afterEach(() => {
      ext.context = context;
      sinon.restore();
    });

    it("reloads without writing when there is a copy to load", async () => {
      raw.resolves("reloaded 1.1");
      const mayWrite = sinon.stub().resolves(true);
      const loaded = await conn.reloadKxda(mayWrite);
      assert.deepStrictEqual(loaded, { how: "reloaded", version: "1.1" });
      sinon.assert.calledOnceWithExactly(raw, KXDA_LOADER, [
        stamp,
        "",
        KxdaMode.Reload,
      ]);
      sinon.assert.notCalled(mayWrite);
    });

    it("asks before writing the module, then sends it", async () => {
      raw.onFirstCall().resolves("outdated /h/.kx/mod/kxda/init.q");
      raw.onSecondCall().resolves("reloaded 1.1");
      const mayWrite = sinon.stub().resolves(true);
      await conn.reloadKxda(mayWrite);
      sinon.assert.calledOnceWithExactly(
        mayWrite,
        "/h/.kx/mod/kxda/init.q",
        true,
      );
      sinon.assert.calledWithExactly(raw.secondCall, KXDA_LOADER, [
        stamp,
        text,
        KxdaMode.Reload,
      ]);
    });

    it("writes nothing when not allowed", async () => {
      raw.resolves("missing /h/.kx/mod/kxda/init.q");
      await assert.rejects(
        conn.reloadKxda(sinon.stub().resolves(false)),
        /kxda/,
      );
      sinon.assert.calledOnce(raw);
    });

    it("sends it as text through runQQuery on a secured process", async () => {
      conn.useAPI = true;
      raw.resolves({ data: '"reloaded 1.1"\n', error: false, errorMsg: "" });
      await conn.reloadKxda();
      assert.strictEqual(
        raw.firstCall.args[1][0].code,
        kxdaLoaderCall(stamp, "", KxdaMode.Reload),
      );
    });

    it("is what later uses get, so they don't load it again", async () => {
      raw.onFirstCall().resolves("stale 1.0");
      raw.onSecondCall().resolves("reloaded 1.1");
      await conn.ensureKxda();
      await conn.reloadKxda();
      const loaded = await conn.ensureKxda();
      assert.deepStrictEqual(loaded, { how: "reloaded", version: "1.1" });
      sinon.assert.calledTwice(raw);
    });

    it("explains a failure, and loads again on the next use", async () => {
      raw
        .onFirstCall()
        .rejects(
          new Error("kxda.load: this q has no .Q.m.reuse to reload kxda with"),
        );
      raw.onSecondCall().resolves("stale 1.0");
      await assert.rejects(conn.reloadKxda(), /Restart the q process/);
      assert.strictEqual(conn.hasKxda(), false);
      const loaded = await conn.ensureKxda();
      assert.strictEqual(loaded.how, "stale");
      sinon.assert.calledTwice(raw);
    });
  });

  describe("kxdaOpen", () => {
    const root = resolve(__dirname, "..", "..", "..", "..");
    const evaluateQ = readFileSync(
      resolve(root, "resources", "q", "evaluateQ.q"),
    ).toString();
    // .kxda.open's step-0 info, as node-q hands it over
    const info = {
      step: 0,
      count: 3,
      kind: "table",
      columns: [{ name: "a", type: 7, attribute: "s", isKey: false }],
      total: 3,
      cut: false,
      runtime: 12,
    };
    let conn: LocalConnection;
    let raw: sinon.SinonStub;
    let globals: sinon.SinonStub;
    let context: typeof ext.context;

    beforeEach(() => {
      context = ext.context;
      ext.context = <any>{
        asAbsolutePath: (path: string) => resolve(root, path),
      };
      conn = new LocalConnection("127.0.0.1:5001", "kxdaLabel", []);
      conn["connection"] = <any>{};
      raw = sinon.stub(conn, "executeQueryRaw");
      globals = sinon.stub(<any>conn, "updateGlobal");
    });

    afterEach(() => {
      ext.context = context;
      sinon.restore();
    });

    it("sends .kxda.open as a lambda with evaluateQ as its evaluator", async () => {
      raw.resolves({ data: info, error: false, errorMsg: "" });
      const opened = await conn.kxdaOpen("tab", "til 3", ".foo");
      assert.deepStrictEqual(opened, {
        ...info,
        columns: [{ name: "a", type: 7, attribute: "s", isKey: false }],
      });
      sinon.assert.calledOnceWithExactly(raw, kxdaOpenLambda(evaluateQ), [
        "tab",
        "til 3",
        ".foo",
      ]);
      // The query may have defined globals
      sinon.assert.calledOnce(globals);
    });

    it("sends it as text through runQQuery, raw, on a secured process", async () => {
      conn.useAPI = true;
      raw.resolves({
        data: { data: info, error: false, errorMsg: "" },
        error: false,
        errorMsg: "",
      });
      const opened = await conn.kxdaOpen("tab", "til 3", ".");
      assert.strictEqual((<any>opened).total, 3);
      sinon.assert.calledOnceWithExactly(raw, ".vscode.runQQuery", [
        {
          ctx: ".",
          code: kxdaOpenCall("tab", "til 3", "."),
          returnFormat: "raw",
          sampleFn: null,
          sampleSize: null,
        },
      ]);
    });

    it("gives the query's own error with its stack trace", async () => {
      raw.resolves({
        data: null,
        error: true,
        errorMsg: "type",
        stacktrace: "  [1]  1+`a",
      });
      assert.strictEqual(
        await conn.kxdaOpen("tab", "1+`a", "."),
        "Error: type\n  [1]  1+`a",
      );
    });

    it("gives the query's error on a secured process", async () => {
      conn.useAPI = true;
      raw.resolves({
        data: { data: null, error: true, errorMsg: "type" },
        error: false,
        errorMsg: "",
      });
      assert.strictEqual(
        await conn.kxdaOpen("tab", "1+`a", "."),
        "Error: type",
      );
    });

    it("gives the error of a failed call, such as a missing .kxda", async () => {
      raw.rejects(new Error(".kxda.open"));
      assert.strictEqual(
        await conn.kxdaOpen("tab", "t", "."),
        "Error: .kxda.open",
      );
    });

    it("gives runQQuery's own error on a secured process", async () => {
      conn.useAPI = true;
      raw.resolves({ data: null, error: true, errorMsg: ".kxda.open" });
      assert.strictEqual(
        await conn.kxdaOpen("tab", "t", "."),
        "Error: .kxda.open",
      );
    });

    it("says it can't read a reply that isn't .kxda.open's", async () => {
      raw.resolves({ data: "not info", error: false, errorMsg: "" });
      assert.match(
        <string>await conn.kxdaOpen("tab", "t", "."),
        /^Error: The process returned a response the extension could not read/,
      );
    });

    it("calls .kxda with text, for its reply as q data", async () => {
      raw.resolves([3, 1]);
      assert.deepStrictEqual(await conn.kxdaCall(".kxda.rowIds[x]"), [3, 1]);
      sinon.assert.calledOnceWithExactly(raw, ".kxda.rowIds[x]", []);
    });

    it("calls it through runQQuery, raw, on a secured process", async () => {
      conn.useAPI = true;
      raw.resolves({ data: [3, 1], error: false, errorMsg: "" });
      assert.deepStrictEqual(await conn.kxdaCall(".kxda.rowIds[x]"), [3, 1]);
      sinon.assert.calledOnceWithExactly(raw, ".vscode.runQQuery", [
        {
          ctx: ".",
          code: ".kxda.rowIds[x]",
          returnFormat: "raw",
          sampleFn: null,
          sampleSize: null,
        },
      ]);
    });

    it("rejects with runQQuery's error", async () => {
      conn.useAPI = true;
      raw.resolves({ data: null, error: true, errorMsg: "kxda.miss: gone" });
      await assert.rejects(conn.kxdaCall(".kxda.steps[x]"), /kxda\.miss: gone/);
    });

    it("forgets kxda was loaded when asked, so the next use loads it", async () => {
      sinon.stub(notifications, "notify");
      ext.context = <any>{
        asAbsolutePath: (path: string) => resolve(root, path),
        extension: { packageJSON: { version: "1.2.3" } },
      };
      raw.resolves("found 1.0");
      assert.strictEqual(conn.hasKxda(), false);
      await conn.ensureKxda();
      await conn.ensureKxda();
      sinon.assert.calledOnce(raw);
      assert.strictEqual(conn.hasKxda(), true);
      conn.forgetKxda();
      assert.strictEqual(conn.hasKxda(), false);
      await conn.ensureKxda();
      sinon.assert.calledTwice(raw);
    });
  });
});
