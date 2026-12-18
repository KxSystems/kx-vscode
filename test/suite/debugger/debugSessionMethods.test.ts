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
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import * as sinon from "sinon";

import { QDebugSession } from "../../../src/debugger/debugSession";
import * as debugTerminal from "../../../src/debugger/debugTerminal";
import type { QFrame } from "../../../src/debugger/qBacktrace";

type Handler = string | ((command: string) => string | undefined);

class StubDriver extends EventEmitter {
  public verbose = false;
  public atLineStart = true;
  public exited = false;
  public busy = false;
  public namespace = "";
  public promptDepth = 1;
  public stopReason: "breakpoint" | "exception" | undefined;
  public errorMessage: string | undefined;
  public ready = Promise.resolve();
  public readonly commands: string[] = [];
  public readonly data: string[] = [];
  public readonly restoreStopReason = sinon.spy(
    (reason: "breakpoint" | "exception" | undefined, errorMessage?: string) => {
      this.stopReason = reason;
      this.errorMessage = errorMessage;
    },
  );
  public readonly passInput = sinon.spy(async (_line: string) => undefined);
  public readonly kill = sinon.spy();
  public readonly showPrompt = sinon.spy();
  private readonly handlers: [RegExp, Handler][] = [];

  public constructor() {
    super();
    this.on("data", (text: string) => this.data.push(text));
  }

  public get suspended(): boolean {
    return this.promptDepth >= 2;
  }

  public on2(pattern: RegExp, handler: Handler): this {
    this.handlers.unshift([pattern, handler]);
    return this;
  }

  public async sendCommand(
    command: string,
    _echo?: boolean,
    _echoPrompt?: boolean,
    onChunk?: (text: string) => void,
  ) {
    if (this.exited) throw new Error("q process is not running");
    this.commands.push(command);
    const match = this.handlers.find(([pattern]) => pattern.test(command));
    const handler = match?.[1];
    const output =
      (typeof handler === "function" ? handler(command) : handler) ?? "";
    if (onChunk && output.length > 0) onChunk(output);
    return {
      output,
      depth: this.promptDepth,
      namespace: this.namespace,
      errored: output.startsWith("'"),
    };
  }
}

function response(command = "test"): any {
  return {
    seq: 0,
    type: "response",
    request_seq: 1,
    command,
    success: true,
  };
}

function frame(partial: Partial<QFrame>): QFrame {
  return { index: 0, text: "", current: false, block: [], ...partial };
}

describe("QDebugSession methods", () => {
  const program = join(
    __dirname,
    "../../../../test/suite/server/fixtures/debugger/hello.q",
  );
  let session: QDebugSession;
  let s: any;
  let driver: StubDriver;
  let requests: sinon.SinonStub;
  let client: { sendRequest: sinon.SinonStub } | undefined;
  let messages: any[];
  let show: sinon.SinonSpy;

  function events(name: string) {
    return messages.filter((m) => m.type === "event" && m.event === name);
  }

  function responses() {
    return messages.filter((m) => m.type === "response");
  }

  function answer(method: string, value: unknown) {
    requests.withArgs(method).resolves(value);
  }

  beforeEach(() => {
    requests = sinon
      .stub()
      .callsFake(async (method: string) =>
        method === "kdb.qls.lambdaPath" ? null : [],
      );
    client = { sendRequest: requests };
    session = new QDebugSession(() => client as any, "/helper.q");
    s = session as any;
    messages = [];
    session.onDidSendMessage((m) => messages.push(m));
    driver = new StubDriver();
    show = sinon.spy();
    s.driver = driver;
    s.terminal = { show };
    s.programPath = program;
    s.programCwd = join(program, "..");
    s.tempDir = mkdtempSync(join(tmpdir(), "kdb-debug-"));
    (QDebugSession as any).tempDirPrograms.set(basename(s.tempDir), program);
  });

  afterEach(async () => {
    sinon.restore();
    session.dispose();
  });

  describe("requests", () => {
    it("advertises its capabilities and signals initialized", () => {
      s.initializeRequest(response());
      const [reply] = responses();
      assert.strictEqual(reply.body.supportsConfigurationDoneRequest, true);
      assert.strictEqual(reply.body.supportsClipboardContext, true);
      assert.strictEqual(reply.body.exceptionBreakpointFilters.length, 1);
      assert.strictEqual(events("initialized").length, 1);
    });

    it("reports a single thread and accepts exception filters", () => {
      s.threadsRequest(response());
      s.setExceptionBreakPointsRequest(response());
      assert.strictEqual(responses()[0].body.threads.length, 1);
      assert.strictEqual(responses().length, 2);
    });

    it("answers an error response when a request handler fails", async () => {
      s.respond(response(), () => Promise.reject(new Error("boom")));
      await new Promise((r) => setImmediate(r));
      assert.strictEqual(responses()[0].success, false);
      assert.ok(responses()[0].message.includes("boom"));
    });

    it("verifies breakpoints in functions and on statements only", async () => {
      requests.callsFake(async (method: string, params: any) => {
        if (method === "kdb.qls.lambdaPath") {
          return params.line === 1
            ? { name: "f", path: [0], startLine: 1, rootLine: 0 }
            : null;
        }
        if (method === "kdb.qls.topLevelStatements") {
          return [
            {
              startLine: 4,
              startChar: 0,
              endLine: 4,
              text: "x",
              namespace: "",
            },
          ];
        }
        return null;
      });
      await s.onSetBreakPoints(response(), {
        source: { path: program },
        breakpoints: [{ line: 2 }, { line: 5 }, { line: 9 }],
      });
      const { breakpoints } = responses()[0].body;
      assert.deepStrictEqual(
        breakpoints.map((b: any) => b.verified),
        [true, true, false],
      );
      assert.ok(breakpoints[2].message);
    });

    it("arms new breakpoints straight away while suspended", async () => {
      driver.promptDepth = 2;
      answer("kdb.qls.lambdaPath", {
        name: "f",
        path: [],
        startLine: 0,
        rootLine: 0,
      });
      answer("kdb.qls.topLevelStatements", []);
      await s.onSetBreakPoints(response(), {
        source: { path: "/other.q" },
        breakpoints: [{ line: 1 }],
      });
      await s.pendingOp;
      assert.ok(driver.commands.some((c) => c.startsWith(".dbg.resolveName")));
    });

    it("tolerates a breakpoint request without a source path", async () => {
      await s.onSetBreakPoints(response(), { source: {} });
      assert.deepStrictEqual(responses()[0].body.breakpoints, []);
    });

    it("launches the debug helper in the debug terminal", async () => {
      s.driver = undefined;
      sinon.stub(debugTerminal, "getOrCreateDebugTerminal").returns({
        process: driver as any,
        terminal: { show } as any,
        ready: Promise.resolve(),
        cwd: "/w",
        executable: "q",
      });
      await s.onLaunch(response(), { program, verboseTrace: true });
      assert.ok(driver.commands.includes("\\l /helper.q"));
      assert.strictEqual(driver.verbose, true);
      assert.strictEqual(responses()[0].success, true);
      sinon.assert.calledWith(show, true);

      driver.emit("exit", 3);
      assert.strictEqual(events("terminated").length, 1);
      assert.strictEqual(events("exited")[0].body.exitCode, 3);
      await (QDebugSession as any).releasing;
    });

    it("fails the launch when the terminal cannot start q", async () => {
      sinon
        .stub(debugTerminal, "getOrCreateDebugTerminal")
        .throws(new Error("no q"));
      await s.onLaunch(response(), { program });
      assert.strictEqual(responses()[0].success, false);
      assert.ok(responses()[0].message.includes("no q"));
    });

    it("fails the launch when q has already exited", async () => {
      driver.exited = true;
      sinon.stub(debugTerminal, "getOrCreateDebugTerminal").returns({
        process: driver as any,
        terminal: { show } as any,
        ready: Promise.resolve(),
        cwd: "/w",
        executable: "q",
      });
      await s.onLaunch(response(), { program, cwd: "/w" });
      assert.ok(responses()[0].message.includes("not running"));
    });

    it("cancels the previous session on a new launch", async () => {
      const previous = new QDebugSession(() => undefined, "/helper.q");
      (QDebugSession as any).current = previous;
      sinon
        .stub(debugTerminal, "getOrCreateDebugTerminal")
        .throws(new Error("x"));
      await s.onLaunch(response(), { program });
      assert.strictEqual((previous as any).cancelled, true);
      assert.strictEqual((QDebugSession as any).current, session);
      previous.dispose();
    });

    it("runs once configured", async () => {
      const tryRun = sinon.stub(s, "tryRun").resolves();
      s.configurationDoneRequest(response());
      assert.strictEqual(s.configDone, true);
      sinon.assert.calledOnce(tryRun);
    });

    it("forwards stepping requests", async () => {
      const resume = sinon.stub(s, "resume").resolves();
      const stepStatement = sinon.stub(s.stepper, "stepStatement").resolves();
      const stepInto = sinon.stub(s.stepper, "stepInto").resolves();
      const stepOut = sinon.stub(s.stepper, "stepOut").resolves();
      await s.onContinue(response());
      await s.onNext(response());
      await s.onStepIn(response());
      await s.onStepOut(response());
      sinon.assert.calledOnce(resume);
      sinon.assert.calledOnce(stepStatement);
      sinon.assert.calledOnce(stepInto);
      sinon.assert.calledOnce(stepOut);
      assert.strictEqual(responses().length, 4);
    });

    it("terminates and disconnects by releasing q", async () => {
      const release = sinon.stub(s, "release").resolves();
      s.terminateRequest(response());
      s.disconnectRequest(response());
      assert.strictEqual(events("terminated").length, 1);
      sinon.assert.calledTwice(release);
    });

    it("serves the text of a virtual source", () => {
      s.virtualSourceText.set(4, "{x}");
      s.sourceRequest(response(), { sourceReference: 4 });
      s.sourceRequest(response(), { source: { sourceReference: 9 } });
      assert.strictEqual(responses()[0].body.content, "{x}");
      assert.strictEqual(responses()[1].body.content, "");
    });

    it("offers globals at the top level and locals in a frame", () => {
      s.topLevelPaused = { startLine: 1 };
      s.scopesRequest(response(), { frameId: 0 });
      s.topLevelPaused = undefined;
      s.scopesRequest(response(), { frameId: 2 });
      assert.strictEqual(responses()[0].body.scopes[0].name, "Globals");
      assert.strictEqual(
        responses()[1].body.scopes[0].variablesReference,
        1002,
      );
    });
  });

  describe("stack traces", () => {
    it("shows a single top-level frame while paused between statements", () => {
      s.topLevelPaused = { startLine: 3, startColumn: 0 };
      s.stackTraceRequest(response());
      const [top] = responses()[0].body.stackFrames;
      assert.strictEqual(top.name, "<top level>");
      assert.strictEqual(top.line, 3);
      assert.strictEqual(top.source.path, program);
    });

    it("shows a subtle top-level frame without a program", () => {
      s.programPath = "";
      s.topLevelPaused = { startLine: 3, startColumn: 0 };
      s.stackTraceRequest(response());
      assert.strictEqual(
        responses()[0].body.stackFrames[0].presentationHint,
        "subtle",
      );
    });

    it("maps frames to files, virtual sources and the current column", () => {
      s.currentFrames = [
        frame({
          index: 2,
          text: "f:{x}",
          file: "/a.q",
          line: 4,
          current: true,
        }),
        frame({ index: 1, text: "g:{x}", line: 7 }),
        frame({ index: 0, text: ".dbg.a0:{x}", file: "/b.q", line: 1 }),
        frame({ index: 3, text: "plain" }),
      ];
      s.frameVirtual.set(1, { ref: 5, line: 2 });
      s.currentMarker = { line: 4, col: 3 };
      s.stackTraceRequest(response());
      const frames = responses()[0].body.stackFrames;
      assert.deepStrictEqual(
        frames.map((f: any) => f.name),
        ["f", "g", "<lambda>", "plain"],
      );
      assert.strictEqual(frames[0].column, 4);
      assert.strictEqual(frames[1].source.sourceReference, 5);
      assert.strictEqual(frames[1].line, 2);
      assert.strictEqual(frames[3].presentationHint, "subtle");
    });
  });

  describe("variables and evaluation", () => {
    it("reads the globals at the top level", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver
        .on2(/^\.dbg\.globalNames/, '["a","","b"]')
        .on2(/^\.dbg\.vals/, '{"a":["1",0],"b":["\\"x\\"",0]}');
      await s.onVariables(response(), { variablesReference: 999 });
      assert.deepStrictEqual(
        responses()[0].body.variables.map((v: any) => [
          v.name,
          v.value,
          v.evaluateName,
          v.variablesReference,
        ]),
        [
          ["a", "1", "a", 0],
          ["b", '"x"', "b", 0],
        ],
      );
    });

    it("expands a value that does not fit on one line into the lines held for it", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver
        .on2(/^\.dbg\.globalNames/, '["t"]')
        .on2(/^\.dbg\.vals\[0;/, '{"t":["+`a`b!(1 2;`x`y)",1]}')
        .on2(/^\.dbg\.rows\[0;1\]$/, '["a b","---","1 x","2 y"]');
      await s.onVariables(response(), { variablesReference: 999 });
      const [t] = responses()[0].body.variables;
      assert.strictEqual(t.value, "+`a`b!(1 2;`x`y)");
      assert.strictEqual(t.variablesReference, 100001);
      await s.onVariables(response(), {
        variablesReference: t.variablesReference,
      });
      assert.deepStrictEqual(
        responses()[1].body.variables.map((v: any) => [
          v.name,
          v.value,
          v.evaluateName,
          v.variablesReference,
        ]),
        [
          ["0", "a b", undefined, 0],
          ["1", "---", undefined, 0],
          ["2", "1 x", undefined, 0],
          ["3", "2 y", undefined, 0],
        ],
      );
    });

    it("refuses to copy a line of an expanded value, so it is copied as shown", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver
        .on2(/^\.dbg\.globalNames/, '["t"]')
        .on2(/^\.dbg\.vals/, '{"t":["+`a`b!(1 2;`x`y)",1]}')
        .on2(/^\.dbg\.rows/, '["a b","---","1 x","  "]');
      await s.onVariables(response(), { variablesReference: 999 });
      const [t] = responses()[0].body.variables;
      await s.onVariables(response(), {
        variablesReference: t.variablesReference,
      });
      const rows = responses()[1].body.variables;
      driver.commands.length = 0;
      await s.onEvaluate(response(), {
        expression: rows[2].value,
        frameId: 0,
        context: "clipboard",
      });
      await s.onEvaluate(response(), {
        expression: rows[3].value,
        frameId: 0,
        context: "clipboard",
      });
      assert.deepStrictEqual(
        responses()
          .slice(2)
          .map((r) => [r.success, r.message]),
        [
          [false, "Cannot copy this expression."],
          [false, "Cannot copy this expression."],
        ],
      );
      assert.deepStrictEqual(driver.commands, []);
    });

    it("expands a local from the value held for it, without reading it again", async () => {
      driver.promptDepth = 2;
      s.currentFrames = [
        frame({ index: 0, text: "g:{y}" }),
        frame({ index: 1, text: "f:{x}" }),
      ];
      s.qCurrentIndex = 0;
      driver
        .on2(/^\.dbg\.locals/, '["x"]')
        .on2(/^\.dbg\.vals/, '{"x":["(1 2;3 4)",1]}')
        .on2(/^\.dbg\.rows\[0;1\]$/, '["1 2","3 4"]');
      await s.onVariables(response(), { variablesReference: 1001 });
      const [x] = responses()[0].body.variables;
      s.qCurrentIndex = 0;
      driver.commands.length = 0;
      await s.onVariables(response(), {
        variablesReference: x.variablesReference,
      });
      assert.strictEqual(s.qCurrentIndex, 0);
      assert.deepStrictEqual(driver.commands, [".dbg.rows[0;1]"]);
      assert.deepStrictEqual(
        responses()[1].body.variables.map((v: any) => v.value),
        ["1 2", "3 4"],
      );
    });

    it("expands nothing once the pause has ended or the lines cannot be read", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver
        .on2(/^\.dbg\.globalNames/, '["t","u"]')
        .on2(/^\.dbg\.vals/, '{"t":["t",1],"u":["u",2]}')
        .on2(/^\.dbg\.rows/, "'type");
      await s.onVariables(response(), { variablesReference: 999 });
      const [t, u] = responses()[0].body.variables;
      await s.onVariables(response(), {
        variablesReference: t.variablesReference,
      });
      s.topLevelPaused = undefined;
      await s.onVariables(response(), {
        variablesReference: u.variablesReference,
      });
      assert.deepStrictEqual(responses()[1].body.variables, []);
      assert.deepStrictEqual(responses()[2].body.variables, []);
    });

    it("forgets the values shown and held at the next stop", async () => {
      s.topLevelPaused = { startLine: 1 };
      s.showValue(0, "x", ["(1 2;3 4)", 1]);
      s.reportTopLevelStopped({ startLine: 1, startColumn: 0 });
      assert.strictEqual(s.valueGeneration, 1);
      assert.strictEqual(s.heldValues.size, 0);
      assert.strictEqual(s.shownValues.size, 0);
      s.showValue(0, "x", ["(1 2;3 4)", 1]);
      s.topLevelPaused = undefined;
      await s.reportStopped("step");
      assert.strictEqual(s.valueGeneration, 2);
      assert.strictEqual(s.heldValues.size, 0);
      assert.strictEqual(s.shownValues.size, 0);
      driver.commands.length = 0;
      driver.promptDepth = 2;
      await s.onVariables(response(), { variablesReference: 100001 });
      assert.deepStrictEqual(responses()[0].body.variables, []);
      assert.ok(!driver.commands.some((c) => c.startsWith(".dbg.rows")));
    });

    it("reads no globals once the pause has ended", async () => {
      await s.onVariables(response(), { variablesReference: 999 });
      assert.deepStrictEqual(responses()[0].body.variables, []);
    });

    it("reads the locals of a frame, one by one when they cannot be read together", async () => {
      driver.promptDepth = 2;
      s.currentFrames = [
        frame({ index: 1, text: "f:{x}", file: "/a.q", line: 1 }),
      ];
      s.qCurrentIndex = 1;
      answer("kdb.qls.lambdaPath", {
        name: "f",
        path: [],
        startLine: 0,
        rootLine: 0,
      });
      driver
        .on2(/^\.dbg\.locals/, '["x","y",""]')
        .on2(/^\.dbg\.vals/, "'type")
        .on2(/^\.dbg\.show\[0;x\]$/, '["1",0]')
        .on2(/^\.dbg\.show\[0;y\]$/, "'y");
      await s.onVariables(response(), { variablesReference: 1001 });
      assert.deepStrictEqual(
        responses()[0].body.variables.map((v: any) => v.value),
        ["1", "<error>"],
      );
    });

    it("reads nothing for an unknown frame or a frame with no locals", async () => {
      driver.promptDepth = 2;
      s.currentFrames = [frame({ index: 1, text: "{x}" })];
      await s.onVariables(response(), { variablesReference: 1009 });
      await s.onVariables(response(), { variablesReference: 1001 });
      assert.deepStrictEqual(responses()[0].body.variables, []);
      assert.deepStrictEqual(responses()[1].body.variables, []);
    });

    it("answers an empty expression with nothing", async () => {
      await s.onEvaluate(response(), { expression: "  " });
      assert.strictEqual(responses()[0].body.result, "");
      assert.deepStrictEqual(driver.commands, []);
    });

    it("never evaluates an unsafe hover", async () => {
      await s.onEvaluate(response(), { expression: "f[]", context: "hover" });
      assert.strictEqual(responses()[0].body.result, "");
      assert.deepStrictEqual(driver.commands, []);
    });

    it("hovers a global at the top level, qualified by the namespace", async () => {
      s.topLevelPaused = { startLine: 1 };
      s.currentNamespace = ".foo";
      driver
        .on2(/^\.dbg\.globalNames/, '[".foo.a"]')
        .on2(/^\.dbg\.vals/, '{".foo.a":["7",0]}');
      await s.onEvaluate(response(), { expression: "a", context: "hover" });
      await s.onEvaluate(response(), { expression: "zz", context: "hover" });
      assert.strictEqual(responses()[0].body.result, "7");
      assert.strictEqual(responses()[1].body.result, "");
    });

    it("hovers a local in a frame", async () => {
      driver.promptDepth = 2;
      s.currentFrames = [frame({ index: 0, text: "f:{x}" })];
      driver
        .on2(/^\.dbg\.locals/, '["x"]')
        .on2(/^\.dbg\.globalNames/, "[]")
        .on2(/^\.dbg\.vals/, '{"x":["3",1]}');
      await s.onEvaluate(response(), {
        expression: "x",
        context: "hover",
        frameId: 0,
      });
      await s.onEvaluate(response(), {
        expression: "x",
        context: "hover",
        frameId: 8,
      });
      await s.onEvaluate(response(), { expression: "x", context: "hover" });
      assert.strictEqual(responses()[0].body.result, "3");
      assert.ok(responses()[0].body.variablesReference >= 100000);
      assert.strictEqual(responses()[1].body.result, "");
      assert.strictEqual(responses()[2].body.result, "");
    });

    it("evaluates at the top level", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver.on2(/^1\+1$/, "2\n");
      await s.onEvaluate(response(), { expression: "1+1" });
      assert.strictEqual(responses()[0].body.result, "2");
    });

    it("shows a watch expression on one line, expandable without running it again", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver
        .on2(/^\.dbg\.watchable /, "1b")
        .on2(/^\.dbg\.show\[0;\(\(1 2 3;4 5 6\)\)\]$/, '["(1 2 3;4 5 6)",1]')
        .on2(/^\.dbg\.show\[0;\(\(\)!\(\)\)\]$/, '["()!()",0]')
        .on2(/^\.dbg\.rows\[0;1\]$/, '["1 2 3","4 5 6"]');
      await s.onEvaluate(response(), {
        expression: "(1 2 3;4 5 6) / two rows",
        context: "watch",
      });
      await s.onEvaluate(response(), { expression: "()!()", context: "watch" });
      const [rows, empty] = responses().map((r) => r.body);
      assert.strictEqual(rows.result, "(1 2 3;4 5 6)");
      assert.strictEqual(empty.result, "()!()");
      assert.strictEqual(empty.variablesReference, 0);
      driver.commands.length = 0;
      await s.onVariables(response(), {
        variablesReference: rows.variablesReference,
      });
      assert.deepStrictEqual(driver.commands, [".dbg.rows[0;1]"]);
      assert.deepStrictEqual(
        responses()[2].body.variables.map((v: any) => v.value),
        ["1 2 3", "4 5 6"],
      );
    });

    it("copies the value already shown for an expression, without running it again", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver
        .on2(/^\.dbg\.watchable /, "1b")
        .on2(/^\.dbg\.show\[0;\(t\)\]$/, '["+(,`a)!,,1",1]')
        .on2(/^\.dbg\.show\[0;\(n\)\]$/, '["42",0]')
        .on2(/^\.dbg\.rows\[0;1\]$/, '["a","-","1"]');
      await s.onEvaluate(response(), { expression: "t", context: "watch" });
      await s.onEvaluate(response(), { expression: "n", context: "watch" });
      driver.commands.length = 0;
      await s.onEvaluate(response(), {
        expression: "t",
        frameId: 0,
        context: "clipboard",
      });
      await s.onEvaluate(response(), {
        expression: "n",
        frameId: 0,
        context: "clipboard",
      });
      assert.strictEqual(responses()[2].body.result, "a\n-\n1");
      assert.strictEqual(responses()[3].body.result, "42");
      assert.deepStrictEqual(driver.commands, [".dbg.rows[0;1]"]);
    });

    it("copies a local from the frame it was shown in", async () => {
      driver.promptDepth = 2;
      s.currentFrames = [
        frame({ index: 0, text: "f:{x}" }),
        frame({ index: 1, text: "f:{x}" }),
      ];
      s.qCurrentIndex = 0;
      let held = 0;
      driver
        .on2(/^\.dbg\.locals/, '["x"]')
        .on2(/^\.dbg\.vals/, () => `{"x":["x${++held}",${held}]}`)
        .on2(/^\.dbg\.rows\[0;(\d)\]$/, (c) => `["frame ${c.at(-2)}"]`);
      await s.onVariables(response(), { variablesReference: 1000 });
      await s.onVariables(response(), { variablesReference: 1001 });
      await s.onEvaluate(response(), {
        expression: "x",
        frameId: 0,
        context: "clipboard",
      });
      await s.onEvaluate(response(), {
        expression: "x",
        frameId: 1,
        context: "clipboard",
      });
      assert.deepStrictEqual(
        responses()
          .slice(2)
          .map((r) => r.body.result),
        ["frame 1", "frame 2"],
      );
    });

    it("shows only the error of a failing watch expression", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver
        .on2(/^\.dbg\.watchable /, "1b")
        .on2(/^\.dbg\.show\[/, "'zz\n  [3]  .dbg.show[0;(zz)]\n             ^");
      await s.onEvaluate(response(), { expression: "zz", context: "watch" });
      assert.strictEqual(responses()[0].body.result, "'zz");
    });

    it("evaluates a watch expression at the console when it cannot be wrapped", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver
        .on2(/^\.dbg\.watchable /, "0b")
        .on2(/^a:1$/, "")
        .on2(/^\\c$/, "25 80\n")
        .on2(/^\.dbg\.show\[/, "[]");
      await s.onEvaluate(response(), { expression: "a:1", context: "watch" });
      await s.onEvaluate(response(), { expression: "\\c", context: "watch" });
      await s.onEvaluate(response(), {
        expression: "/ note",
        context: "watch",
      });
      assert.deepStrictEqual(
        responses().map((r) => r.body.result),
        ["", "25 80", ""],
      );
      assert.ok(!driver.commands.some((c) => c.startsWith(".dbg.show")));
      assert.strictEqual(
        driver.commands.filter((c) => c.startsWith(".dbg.watchable")).length,
        1,
      );
    });

    it("runs a watch expression that prints once, showing its value", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver
        .on2(/^\.dbg\.watchable /, "1b")
        .on2(/^\.dbg\.show\[0;\(0N!x\)\]$/, '42\n["42",0]\n')
        .on2(/^\.dbg\.show\[0;\(g x\)\]$/, "42\n'boom\n  [4]  g:{0N!x;'`boom}")
        .on2(/^\.dbg\.show\[0;\(h x\)\]$/, "42\nnot json");
      for (const expression of ["0N!x", "g x", "h x"]) {
        await s.onEvaluate(response(), { expression, context: "watch" });
      }
      assert.deepStrictEqual(
        responses().map((r) => r.body.result),
        ["42", "'boom", "42"],
      );
      assert.deepStrictEqual(
        driver.commands.filter((c) => !c.startsWith(".dbg.watchable")),
        [".dbg.show[0;(0N!x)]", ".dbg.show[0;(g x)]", ".dbg.show[0;(h x)]"],
      );
    });

    it("refuses to copy what it has not shown as a value, without running anything", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver
        .on2(/^\.dbg\.watchable /, "0b")
        .on2(/^x\+:1$/, "")
        .on2(/^`t insert 1$/, ",3\n");
      await s.onEvaluate(response(), { expression: "x+:1", context: "watch" });
      await s.onEvaluate(response(), {
        expression: "`t insert 1",
        context: "repl",
      });
      driver.commands.length = 0;
      for (const expression of ["x+:1", "`t insert 1", "\\c", "x", ""]) {
        await s.onEvaluate(response(), {
          expression,
          frameId: 0,
          context: "clipboard",
        });
      }
      assert.deepStrictEqual(
        responses()
          .slice(2)
          .map((r) => [r.success, r.message]),
        Array(5).fill([false, "Cannot copy this expression."]),
      );
      assert.deepStrictEqual(driver.commands, []);
    });

    it("keeps a quoted slash in a watch expression", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver
        .on2(/^\.dbg\.watchable /, "1b")
        .on2(/^\.dbg\.show\[/, '["\\"a /b\\"",0]');
      await s.onEvaluate(response(), {
        expression: '"a /b" / \\" quoted',
        context: "watch",
      });
      assert.strictEqual(driver.commands.at(-1), '.dbg.show[0;("a /b")]');
    });

    it("refuses to evaluate when not paused", async () => {
      await s.onEvaluate(response(), { expression: "1+1" });
      assert.strictEqual(responses()[0].success, false);
    });

    it("refuses to evaluate when q fails at the top level", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver.exited = true;
      await s.onEvaluate(response(), { expression: "1+1" });
      assert.strictEqual(responses()[0].success, false);
    });

    it("evaluates in a frame, and ends the session if that unwound it", async () => {
      driver.promptDepth = 2;
      s.qCurrentIndex = 1;
      driver.on2(/^`$/, "").on2(/^x$/, () => {
        driver.promptDepth = 1;
        return "5";
      });
      await s.onEvaluate(response(), { expression: "x", frameId: 0 });
      assert.strictEqual(responses()[0].body.result, "5");
      assert.ok(driver.commands.includes("`"));
      assert.strictEqual(events("terminated").length, 1);
    });

    it("keeps the Debug Console in the frame it moved to", async () => {
      driver.promptDepth = 2;
      s.qCurrentIndex = 4;
      s.qExecIndex = 4;
      driver
        .on2(/^`$/, () => `  [${s.qCurrentIndex - 1}]  /lib.q:9: f:{x}`)
        .on2(/^\.$/, () => `  [${s.qCurrentIndex + 1}]  /lib.q:2: f:{x}`);
      const repl = (expression: string, frameId: number) =>
        s.onEvaluate(response(), { expression, frameId, context: "repl" });
      await repl("`", 4);
      await repl("x", 4);
      assert.deepStrictEqual(driver.commands, ["`", "x"]);
      assert.strictEqual(s.qCurrentIndex, 3);

      await s.resetFramePointer();
      await repl("x", 4);
      assert.deepStrictEqual(driver.commands, ["`", "x", ".", "`", "x"]);

      driver.commands.length = 0;
      await repl("x", 2);
      await repl("x", 4);
      assert.deepStrictEqual(driver.commands, ["`", "x", ".", ".", "x"]);
    });

    it("refuses to evaluate in a frame when q fails", async () => {
      driver.promptDepth = 2;
      sinon.stub(driver, "sendCommand").rejects(new Error("x"));
      await s.onEvaluate(response(), { expression: "x" });
      assert.strictEqual(responses()[0].success, false);
    });

    it("pops back and restores the stop reason after a nested suspension", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "breakpoint";
      driver.on2(/^boom$/, () => {
        driver.promptDepth = 3;
        return "'err";
      });
      driver.on2(/^\\$/, () => {
        driver.promptDepth--;
        return "";
      });
      await s.evaluate("boom");
      assert.strictEqual(driver.promptDepth, 2);
      sinon.assert.calledWith(driver.restoreStopReason, "breakpoint");
    });

    it("restores the error message of the stop after a nested suspension", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "exception";
      driver.errorMessage = "type";
      driver.on2(/^boom$/, () => {
        driver.promptDepth = 3;
        driver.errorMessage = "err";
        return "'err";
      });
      driver.on2(/^\\$/, () => {
        driver.promptDepth--;
        return "";
      });
      await s.evaluate("boom");
      assert.strictEqual(driver.stopReason, "exception");
      assert.strictEqual(driver.errorMessage, "type");
    });

    it("steps off a fresh trap before the console aborts or throws from it", async () => {
      driver.stopReason = "breakpoint";
      driver.on2(/^\.dbg\.atTrap\[\]$/, "true");
      for (const expression of ["\\", "'boom"]) {
        driver.promptDepth = 2;
        driver.commands.length = 0;
        await s.evaluateLines(expression);
        assert.deepStrictEqual(driver.commands, [
          ".dbg.atTrap[]",
          ">",
          expression,
        ]);
      }
    });

    it("leaves out a console abort once stepping off the trap has finished the call", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "breakpoint";
      driver.on2(/^\.dbg\.atTrap\[\]$/, "true");
      driver.on2(/^>$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      await s.evaluateLines("\\\n1+1");
      assert.deepStrictEqual(driver.commands, [".dbg.atTrap[]", ">"]);
    });

    it("tells the console a throw was not signalled once stepping off the trap finished the call", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "breakpoint";
      driver.on2(/^\.dbg\.atTrap\[\]$/, "true");
      driver.on2(/^>$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      const result = await s.evaluateLines("'boom");
      assert.deepStrictEqual(driver.commands, [".dbg.atTrap[]", ">"]);
      assert.match(result.output, /^'boom not signalled/);
    });

    it("throws when there is no driver", async () => {
      s.driver = undefined;
      await assert.rejects(s.evaluate("1"), /no active debug session/);
      await assert.rejects(s.continueFromBreakpoint(), /no active/);
      await assert.rejects(s.loadStatement({}), /no active/);
    });
  });

  describe("running statements", () => {
    const statements = [
      { startLine: 1, startChar: 0, endLine: 0, text: "x:6*7", namespace: "" },
      {
        startLine: 1,
        startChar: 0,
        endLine: 1,
        text: '-1 "answer=",string x;',
        namespace: ".foo",
      },
      { startLine: 2, startChar: 0, endLine: 2, text: "x", namespace: "" },
    ];

    it("loads each statement from a temp file and terminates", async () => {
      answer("kdb.qls.topLevelStatements", statements);
      s.launchArgs = { program };
      s.started = true;
      s.configDone = true;
      driver
        .on2(/^\.dbg\.wraps/, "1b")
        .on2(/^\.dbg\.pop\[\]$/, "42")
        .on2(/s\d+\.q$/, "hello\n");
      await s.tryRun();
      assert.ok(driver.commands.includes("\\d .foo"));
      const loads = driver.commands.filter((c) => /^\\l .*s\d+\.q$/.test(c));
      assert.strictEqual(loads.length, 3);
      assert.ok(driver.data.some((d) => d.includes("hello")));
      assert.ok(driver.data.includes("42\n"));
      assert.strictEqual(events("terminated").length, 1);
      await s.tryRun();
      assert.strictEqual(events("terminated").length, 1);
    });

    it("follows a namespace a statement changes at run time", async () => {
      answer("kdb.qls.topLevelStatements", [
        {
          startLine: 1,
          startChar: 0,
          endLine: 1,
          text: '{system "d .foo"}[]',
          namespace: "",
        },
        {
          startLine: 2,
          startChar: 0,
          endLine: 2,
          text: "r:bar*10",
          namespace: "",
        },
        { startLine: 3, startChar: 0, endLine: 3, text: "x:1", namespace: "" },
      ]);
      s.launchArgs = { program };
      s.started = true;
      s.configDone = true;
      const namespaces = ['""', '".foo"', '".foo"', '".bar"'];
      driver.on2(/^\.dbg\.popNs\[\]$/, () => namespaces.shift() ?? '""');
      await s.tryRun();
      const switches = driver.commands.filter((c) => c.startsWith("\\d "));
      assert.deepStrictEqual(switches, ["\\d .", "\\d .foo", "\\d .bar"]);
      assert.strictEqual(s.currentNamespace, ".bar");
      const load = driver.commands.find((c) => /^\\l .*s\d+\.q$/.test(c));
      const file = load!.slice(3);
      assert.ok(
        readFileSync(file, "utf8").endsWith('\n.dbg.ns:string system"d"'),
      );
      assert.strictEqual(events("terminated").length, 1);
    });

    it("leaves the namespace alone while suspended or without q", async () => {
      driver.promptDepth = 2;
      await s.syncNamespace();
      s.driver = undefined;
      await s.syncNamespace();
      assert.deepStrictEqual(driver.commands, []);
      assert.strictEqual(s.runtimeNamespace, false);
    });

    it("waits until launched and configured", async () => {
      await s.tryRun();
      assert.deepStrictEqual(driver.commands, []);
    });

    it("terminates when the program cannot be read", async () => {
      s.launchArgs = { program: "/missing/prog.q" };
      s.started = true;
      s.configDone = true;
      await s.tryRun();
      assert.ok(events("output")[0].body.output.includes("Cannot read"));
      assert.strictEqual(events("terminated").length, 1);
    });

    it("reports a debugger error and terminates", async () => {
      s.statements = [
        { startLine: 1, startColumn: 0, endLine: 1, text: "x", namespace: "" },
      ];
      sinon.stub(s, "loadStatement").rejects(new Error("bad"));
      await s.runStatements();
      assert.ok(events("output")[0].body.output.includes("bad"));
      assert.strictEqual(events("terminated").length, 1);
    });

    it("stops when cancelled", async () => {
      s.statements = [
        { startLine: 1, startColumn: 0, endLine: 1, text: "x", namespace: "" },
      ];
      s.cancelled = true;
      await s.runStatements();
      assert.strictEqual(events("terminated").length, 0);
      s.driver = undefined;
      await s.runStatements();
    });

    it("reports nothing for a statement interrupted by a stop", async () => {
      s.statements = [
        { startLine: 1, startColumn: 0, endLine: 1, text: "x", namespace: "" },
      ];
      sinon.stub(s, "loadStatement").callsFake(async () => {
        s.cancelled = true;
        driver.promptDepth = 2;
        driver.stopReason = "exception";
        throw new Error("q process exited");
      });
      await s.runStatements();
      assert.strictEqual(events("output").length, 0);
      assert.strictEqual(events("stopped").length, 0);
      assert.strictEqual(events("terminated").length, 0);
    });

    it("does not report a stop once cancelled", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "exception";
      s.cancelled = true;
      await s.reportStopped("exception");
      assert.strictEqual(events("stopped").length, 0);
      assert.deepStrictEqual(driver.commands, []);
    });

    it("reads the backtrace once per stop", async () => {
      driver.promptDepth = 2;
      driver.on2(/^\.Q\.bt\[\]$/, `>>[1]  ${program}:1: x\n   ^`);
      await s.reportStopped("step");
      assert.strictEqual(events("stopped").length, 1);
      assert.strictEqual(
        driver.commands.filter((c) => c === ".Q.bt[]").length,
        1,
      );
    });

    it("shows the prompt in the terminal right before reporting a stop", async () => {
      driver.promptDepth = 2;
      driver.on2(/^\.Q\.bt\[\]$/, `>>[1]  ${program}:1: x\n   ^`);
      const stopped = sinon.spy();
      session.onDidSendMessage((m: any) => {
        if (m.event === "stopped") stopped();
      });
      await s.reportStopped("breakpoint");
      sinon.assert.callOrder(driver.showPrompt, stopped);

      driver.promptDepth = 1;
      s.reportTopLevelStopped({
        startLine: 1,
        startColumn: 0,
        endLine: 1,
        text: "x",
        namespace: "",
      });
      sinon.assert.calledTwice(driver.showPrompt);
      assert.ok(driver.showPrompt.secondCall.calledBefore(stopped.secondCall));
      assert.ok(stopped.firstCall.calledBefore(driver.showPrompt.secondCall));
    });

    it("pauses on a top-level breakpoint, then steps over it", async () => {
      s.statements = [
        { startLine: 1, startColumn: 0, endLine: 1, text: "a", namespace: "" },
        { startLine: 2, startColumn: 0, endLine: 2, text: "b", namespace: "" },
      ];
      s.requestedBreakpoints.set(program, [1]);
      await s.runStatements();
      assert.strictEqual(events("stopped")[0].body.reason, "breakpoint");
      assert.strictEqual(s.topLevelPaused, s.statements[0]);

      await s.stepper.stepStatement();
      assert.strictEqual(events("stopped")[1].body.reason, "step");
      assert.strictEqual(s.topLevelPaused, s.statements[1]);

      await s.stepper.stepOut();
      assert.strictEqual(events("terminated").length, 1);
    });

    it("steps into a top-level statement", async () => {
      s.statements = [
        {
          startLine: 1,
          startColumn: 0,
          endLine: 1,
          text: "f 1",
          namespace: "",
        },
        { startLine: 2, startColumn: 0, endLine: 2, text: "b", namespace: "" },
      ];
      s.topLevelPaused = s.statements[0];
      answer("kdb.qls.identifiersOnLines", [{ name: "f", canon: ".f" }]);
      driver.on2(/^\.dbg\.trappable/, "1b").on2(/^\.dbg\.traceName/, '"..f"');
      await s.stepper.stepInto();
      assert.ok(driver.commands.includes(".dbg.bs[`.f;`long$()]"));
      assert.strictEqual(events("stopped")[0].body.reason, "step");
    });

    it("steps into a top-level statement that suspends", async () => {
      s.statements = [
        {
          startLine: 1,
          startColumn: 0,
          endLine: 1,
          text: "f 1",
          namespace: "",
        },
      ];
      s.topLevelPaused = s.statements[0];
      driver.on2(/s\d+\.q$/, () => {
        driver.promptDepth = 2;
        driver.stopReason = "breakpoint";
        return "";
      });
      await s.stepper.stepInto();
      assert.strictEqual(events("stopped")[0].body.reason, "step");
    });

    it("reads the backtrace once before a step-into stop", async () => {
      s.statements = [
        {
          startLine: 1,
          startColumn: 0,
          endLine: 1,
          text: "f 1",
          namespace: "",
        },
      ];
      s.topLevelPaused = s.statements[0];
      answer("kdb.qls.identifiersOnLines", [{ name: "f", canon: ".f" }]);
      driver.on2(/^\.dbg\.trappable/, "1b").on2(/^\.dbg\.traceName/, '"..f"');
      driver.on2(/s\d+\.q$/, () => {
        driver.promptDepth = 2;
        driver.stopReason = "breakpoint";
        return "";
      });
      driver.on2(/^\.Q\.bt\[\]$/, `>>[1]  ${program}:1: f:{x}\n   ^`);
      await s.stepper.stepInto();
      assert.ok(s.traps.stepIn.size > 0);
      assert.strictEqual(events("stopped")[0].body.reason, "step");
      assert.strictEqual(
        driver.commands.filter((c) => c === ".Q.bt[]").length,
        2,
      );
    });

    it("reads the backtrace once when a step stops", async () => {
      driver.promptDepth = 2;
      s.traps.stepIn.set("f#", { name: "f", descentPath: [] });
      driver.on2(/^\.Q\.bt\[\]$/, `>>[1]  ${program}:1: f:{x}\n   ^`);
      assert.strictEqual(await s.stepper.stepUntil(() => true, false), true);
      assert.strictEqual(events("stopped")[0].body.reason, "step");
      assert.deepStrictEqual([...s.traps.stepIn.keys()], ["f#"]);
      assert.strictEqual(
        driver.commands.filter((c) => c === ".Q.bt[]").length,
        1,
      );
    });

    it("steps into a top-level statement that raises", async () => {
      s.statements = [
        {
          startLine: 1,
          startColumn: 0,
          endLine: 1,
          text: "f 1",
          namespace: "",
        },
      ];
      s.topLevelPaused = s.statements[0];
      driver.on2(/s\d+\.q$/, () => {
        driver.promptDepth = 2;
        driver.stopReason = "exception";
        driver.errorMessage = "type";
        return "";
      });
      await s.stepper.stepInto();
      assert.strictEqual(events("stopped")[0].body.reason, "exception");
    });

    it("steps into a top-level statement that hits a breakpoint", async () => {
      s.statements = [
        {
          startLine: 1,
          startColumn: 0,
          endLine: 1,
          text: "f 1",
          namespace: "",
        },
      ];
      s.topLevelPaused = s.statements[0];
      s.traps.armed.set("f#", { name: "f", descentPath: [] });
      s.requestedBreakpoints.set("/lib.q", [3]);
      answer("kdb.qls.lambdaPath", {
        name: "f",
        path: [],
        startLine: 2,
        rootLine: 0,
      });
      driver.on2(/s\d+\.q$/, () => {
        driver.promptDepth = 2;
        driver.stopReason = "breakpoint";
        return "";
      });
      driver.on2(/^\.Q\.bt\[\]$/, ">>[1]  /lib.q:3: f:{x}");
      driver.on2(/^\.dbg\.resolveName/, '"f"');
      await s.stepper.stepInto();
      assert.strictEqual(events("stopped")[0].body.reason, "breakpoint");
    });

    it("stops on an exception raised by a statement", async () => {
      s.statements = [
        {
          startLine: 1,
          startColumn: 0,
          endLine: 1,
          text: "f 1",
          namespace: "",
        },
      ];
      driver.on2(/s\d+\.q$/, () => {
        driver.promptDepth = 2;
        driver.stopReason = "exception";
        driver.errorMessage = "type";
        return "'type\n  [1]  /a.q:1: f\n";
      });
      driver.on2(
        /^\.Q\.bt\[\]$/,
        `>>[1]  ${program}:1: f:{x}\n         ^\n  [0]  \\l ${s.tempDir}/s0.q`,
      );
      driver.atLineStart = false;
      await s.runStatements();
      assert.strictEqual(events("stopped")[0].body.reason, "exception");
      assert.strictEqual(s.currentFrames.length, 1);
      const report = driver.data.find((d) => d.includes(">>[1]"));
      assert.ok(report?.startsWith("\n"));

      s.exceptionInfoRequest(response());
      const { stackTrace } = responses()[0].body.details;
      assert.ok(stackTrace.startsWith("'type"));
    });

    it("advances to a breakpoint after a statement suspends", async () => {
      s.statements = [
        {
          startLine: 1,
          startColumn: 0,
          endLine: 1,
          text: "f 1",
          namespace: "",
        },
      ];
      s.requestedBreakpoints.set("/lib.q", [5]);
      driver.on2(/s\d+\.q$/, () => {
        driver.promptDepth = 2;
        driver.stopReason = "breakpoint";
        return "";
      });
      driver.on2(/^\.Q\.bt\[\]$/, ">>[1]  /lib.q:4: f:{x}");
      driver.on2(/^>$/, ">>[1]  /lib.q:5: f:{x}");
      await s.runStatements();
      assert.strictEqual(events("stopped")[0].body.reason, "breakpoint");
    });

    it("hoists root lambdas into aliases before loading a statement", async () => {
      const file = join(s.tempDir, "prog.q");
      writeFileSync(file, "r:{x}[1]+{y}[2]\n");
      s.programPath = file;
      s.stepIntoRoots = true;
      answer("kdb.qls.rootLambdas", [
        { line: 0, column: 2, endLine: 0, endColumn: 5 },
        { line: 0, column: 9, endLine: 0, endColumn: 12 },
      ]);
      driver.on2(/a1\.q$/, "'nyi");
      const text = await s.hoistRootLambdas({
        startLine: 1,
        startColumn: 0,
        endLine: 1,
        text: "r:{x}[1]+{y}[2]",
        namespace: "",
      });
      assert.strictEqual(text, "r:{x}[1]+(.dbg.a0)[2]");
      assert.strictEqual(s.anonAliases.get("1:9"), ".dbg.a0");
      assert.strictEqual(s.anonAliases.get("1:2"), undefined);
      assert.ok(driver.commands.includes(".dbg.bs[`.dbg.a0;`long$()]"));
    });

    it("hoists a lambda that spans lines", async () => {
      const file = join(s.tempDir, "prog.q");
      writeFileSync(file, "r:{\n  x\n  }[1]\n");
      s.programPath = file;
      answer("kdb.qls.rootLambdas", [
        { line: 0, column: 2, endLine: 2, endColumn: 3 },
      ]);
      const text = await s.hoistRootLambdas({
        startLine: 1,
        startColumn: 0,
        endLine: 3,
        text: "r:{\n  x\n  }[1]",
        namespace: "",
      });
      assert.strictEqual(text, "r:(.dbg.a0\n   \n  )[1]");
    });

    it("keeps the statement when there is nothing to hoist", async () => {
      const stmt = { startLine: 1, text: "a" };
      assert.strictEqual(await s.hoistRootLambdas(stmt), "a");
      s.programPath = "/missing.q";
      assert.strictEqual(await s.hoistRootLambdas(stmt), "a");
    });

    it("does not capture the value of a statement that cannot have one", async () => {
      assert.strictEqual(await s.capturesValue("a:1;"), false);
      assert.strictEqual(await s.capturesValue("\\l x"), false);
      assert.strictEqual(await s.capturesValue("k)1"), false);
    });

    let atTrap = "true";

    function chunks(...parts: string[]) {
      return sinon
        .stub(driver, "sendCommand")
        .callsFake(async (...args: any[]) => {
          const asked = args[0] === ".dbg.atTrap[]";
          if (!asked) for (const part of parts) args[3]?.(part);
          return {
            output: asked ? atTrap : parts.join(""),
            depth: driver.promptDepth,
            namespace: "",
            errored: false,
          };
        });
    }

    it("forwards live output until a suspension marker", async () => {
      driver.promptDepth = 2;
      chunks("\n\nhel", "lo\n#", "0\n>>[1] f\n", "more\n");
      await s.loadStatement({
        startLine: 1,
        startColumn: 0,
        endLine: 1,
        text: "a;",
        namespace: "",
      });
      assert.deepStrictEqual(driver.data, ["hel", "lo\n"]);
    });

    it("forwards everything when the command returns to the top level", async () => {
      chunks("hello\n#", "0\n>>[1] f\n", "more");
      await s.continueFromBreakpoint();
      assert.strictEqual(driver.data.join(""), "hello\n#0\n>>[1] f\nmore");
    });

    it("forwards printed lines shaped like a suspension before the real one", async () => {
      driver.promptDepth = 2;
      chunks(
        "Add function #3\n#3\n  [1]  printed, not a frame\n",
        "  [1]  /lib.q:8: caller:{[x]\n    r:printer x;\n    ^\n    r};",
      );
      await s.continueFromBreakpoint();
      assert.strictEqual(
        driver.data.join(""),
        "Add function #3\n#3\n  [1]  printed, not a frame\n",
      );
    });

    it("forwards a printed marker that comes right before a step", async () => {
      driver.promptDepth = 2;
      chunks("#3\n", '  [2]  /lib.q:4: printer:\n    -1 "#3";\n    ^');
      await s.stepPosition();
      assert.strictEqual(driver.data.join(""), "#3\n");
    });

    it("forwards a printed trap marker that q does not confirm", async () => {
      driver.promptDepth = 2;
      atTrap = "false";
      chunks("#0\n", "  [1]  /lib.q:6: caller:\n    b:a+1;\n    ^");
      await s.stepPosition();
      assert.strictEqual(driver.data.join(""), "#0\n");
      atTrap = "true";
      driver.data.length = 0;
      await s.stepPosition();
      assert.deepStrictEqual(driver.data, []);
    });

    it("forwards printed lines once they cannot start a suspension", async () => {
      driver.promptDepth = 2;
      chunks("#3\n  [1]  printed\n", "a\n", "b\n", "c\n");
      await s.continueFromBreakpoint();
      assert.strictEqual(driver.data.join(""), "#3\n  [1]  printed\na\nb\nc\n");
    });

    it("forwards an error and hides the backtrace after it", async () => {
      driver.promptDepth = 2;
      chunks(
        "tried\n'notfound: m\n  [5]  (.Q.m.mn)\n",
        "\n  [3]  /a.q:1: use `m\n  ^",
      );
      await s.continueFromBreakpoint();
      assert.strictEqual(driver.data.join(""), "tried\n'notfound: m\n");
    });

    it("forwards held output at the end", async () => {
      driver.promptDepth = 2;
      chunks("#0");
      await s.continueFromBreakpoint();
      assert.deepStrictEqual(driver.data, []);
      s.verboseTrace = true;
      (driver.sendCommand as sinon.SinonStub).callsFake(
        async (...args: any[]) => {
          args[3]?.("a");
          args[3]?.("b");
          args[3]?.("  [x");
          return { output: "", depth: 1, namespace: "", errored: false };
        },
      );
      await s.continueFromBreakpoint();
      assert.deepStrictEqual(driver.data, ["a", "b", "  [x"]);
    });

    it("hides suspend markers while stepping unless verbose", async () => {
      driver.promptDepth = 2;
      sinon.stub(driver, "sendCommand").callsFake(async (...args: any[]) => {
        args[3]?.("#0\n");
        return { output: "", depth: 1, namespace: "", errored: false };
      });
      await s.stepPosition();
      assert.deepStrictEqual(driver.data, []);
      s.verboseTrace = true;
      await s.stepPosition();
      assert.deepStrictEqual(driver.data, ["#0\n"]);
    });
  });

  describe("resuming", () => {
    it("continues from the top level", async () => {
      s.topLevelPaused = { startLine: 1 };
      const run = sinon.stub(s, "runStatements").resolves();
      await s.resume();
      sinon.assert.calledOnce(run);
    });

    it("aborts an exception and ends the run", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "exception";
      driver.on2(/^\\$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      const run = sinon.stub(s, "runStatements").resolves();
      await s.resume();
      assert.ok(driver.commands.includes("\\"));
      sinon.assert.notCalled(run);
      assert.strictEqual(events("terminated").length, 1);
    });

    it("aborts an exception without ending a cancelled run", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "exception";
      driver.on2(/^\\$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      s.cancelled = true;
      await s.resume();
      assert.ok(driver.commands.includes("\\"));
      assert.strictEqual(events("terminated").length, 0);
    });

    it("aborts a stop with no reason and continues", async () => {
      driver.promptDepth = 2;
      driver.stopReason = undefined;
      driver.on2(/^\\$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      const run = sinon.stub(s, "runStatements").resolves();
      await s.resume();
      assert.ok(driver.commands.includes("\\"));
      sinon.assert.calledOnce(run);
    });

    it("continues from a breakpoint outside a function", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "breakpoint";
      driver.on2(/^:$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      const run = sinon.stub(s, "runStatements").resolves();
      await s.resume();
      assert.ok(driver.commands.includes(":"));
      sinon.assert.calledOnce(run);
    });

    it("continues from a breakpoint in a function to the next one", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "breakpoint";
      s.requestedBreakpoints.set("/lib.q", [3]);
      answer("kdb.qls.lambdaPath", {
        name: "f",
        path: [],
        startLine: 1,
        rootLine: 0,
      });
      driver.on2(/^\.Q\.bt\[\]$/, ">>[1]  /lib.q:3: f:{x}");
      const positions = ["/lib.q:3", "/lib.q:4", "/lib.q:3"];
      driver.on2(/^>$/, () => `>>[1]  ${positions.shift()}: f:{x}`);
      await s.resume();
      assert.strictEqual(events("stopped")[0].body.reason, "breakpoint");
    });

    it("runs on when continuing a function leaves it", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "breakpoint";
      answer("kdb.qls.lambdaPath", {
        name: "f",
        path: [],
        startLine: 1,
        rootLine: 0,
      });
      driver.on2(/^\.Q\.bt\[\]$/, ">>[1]  /lib.q:3: f:{x}");
      driver.on2(/^>$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      const run = sinon.stub(s, "runStatements").resolves();
      await s.resume();
      sinon.assert.calledOnce(run);
    });

    it("gives up searching for a breakpoint after too many steps", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "breakpoint";
      let steps = 0;
      driver.on2(/^>$/, () => {
        steps++;
        return `>>[1]  /lib.q:${steps}: f`;
      });
      sinon.stub(s, "programCounter").resolves(undefined);
      const clock = { steps: 0 };
      sinon.stub(s, "stepPosition").callsFake(async () => {
        clock.steps++;
        return { pos: { file: "/lib.q", line: 1 }, trapped: false };
      });
      const outcome = await s.stepper.advanceToBreakpoint();
      assert.strictEqual(outcome, "pause");
      assert.ok(events("output")[0].body.output.includes("Stopped searching"));
      assert.strictEqual(clock.steps, 100000);
    });

    it("reports an exception when stepping loses the position", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "breakpoint";
      sinon
        .stub(s, "stepPosition")
        .resolves({ pos: undefined, trapped: false });
      assert.strictEqual(await s.stepper.advanceToBreakpoint(), "exception");
      driver.stopReason = "exception";
      assert.strictEqual(await s.stepper.advanceToBreakpoint(), "exception");
      s.driver = undefined;
      assert.strictEqual(await s.stepper.advanceToBreakpoint(), "exited");
    });

    it("stops searching for a breakpoint once the call returns to an outer stop", async () => {
      driver.promptDepth = 3;
      driver.stopReason = "breakpoint";
      sinon.stub(s, "stepPosition").callsFake(async () => {
        driver.promptDepth = 2;
        return { pos: undefined, trapped: false };
      });
      assert.strictEqual(await s.stepper.advanceToBreakpoint(), "returned");
      const outer = sinon.stub(s, "reportOuterStop").resolves();
      driver.promptDepth = 3;
      assert.strictEqual(await s.stepper.handleSuspension(), true);
      sinon.assert.calledOnce(outer);
    });
  });

  describe("stepping", () => {
    function suspendedAt(file: string, line: number, index = 1) {
      driver.promptDepth = 2;
      driver.stopReason = "breakpoint";
      driver.on2(/^\.Q\.bt\[\]$/, `>>[${index}]  ${file}:${line}: f:{x}`);
    }

    beforeEach(() => {
      answer("kdb.qls.lambdaPath", {
        name: "f",
        path: [],
        startLine: 0,
        rootLine: 0,
      });
      answer("kdb.qls.statementSeparators", [{ line: 2, column: 4 }]);
    });

    it("steps over to the next line", async () => {
      suspendedAt("/lib.q", 2);
      const lines = [1, 2, 3];
      driver.on2(/^>$/, () => `>>[1]  /lib.q:${lines.shift()}: f:{x}`);
      await s.stepper.stepStatement();
      assert.strictEqual(events("stopped")[0].body.reason, "step");
    });

    it("steps over, skipping phantom steps", async () => {
      suspendedAt("/lib.q", 2);
      const pcs = ["[0,9,2,1]", "[6,9,2,1]", "[1,9,2,-1]", "[2,9,2,1]"];
      driver.on2(/^\.dbg\.pc\[\]$/, () => pcs.shift() ?? "[3,9,2,1]");
      driver.on2(/^>$/, () => ">>[1]  /lib.q:3: f:{x}");
      await s.stepper.stepStatement();
      assert.strictEqual(events("stopped")[0].body.reason, "step");
    });

    it("stops stepping over at an exception", async () => {
      suspendedAt("/lib.q", 2);
      driver.on2(/^>$/, () => {
        driver.stopReason = "exception";
        return "";
      });
      await s.stepper.stepStatement();
      assert.strictEqual(events("stopped")[0].body.reason, "exception");
    });

    it("stops at a breakpoint line reached through a trap", async () => {
      suspendedAt("/lib.q", 3);
      s.requestedBreakpoints.set("/lib.q", [3]);
      sinon.stub(s, "stepPosition").resolves({
        pos: { file: "/lib.q", line: 3 },
        trapped: true,
      });
      assert.strictEqual(await s.stepper.stepUntil(() => false, false), true);
      assert.strictEqual(events("stopped")[0].body.reason, "breakpoint");
    });

    it("runs through an armed trap to its breakpoint", async () => {
      suspendedAt("/lib.q", 5);
      s.traps.armed.set("f#", { name: "f", descentPath: [] });
      s.requestedBreakpoints.set("/lib.q", [3]);
      const stepPosition = sinon.stub(s, "stepPosition");
      stepPosition.onFirstCall().resolves({
        pos: { file: "/lib.q", line: 2, index: 2 },
        trapped: true,
      });
      stepPosition.resolves({
        pos: { file: "/lib.q", line: 3, index: 2 },
        trapped: false,
      });
      assert.strictEqual(
        await s.stepper.stepUntil(() => true, false, "out"),
        true,
      );
      sinon.assert.calledTwice(stepPosition);
      assert.strictEqual(events("stopped")[0].body.reason, "breakpoint");
    });

    it("returns to the caller when an armed trap misses its breakpoint", async () => {
      suspendedAt("/main.q", 5);
      s.traps.armed.set("f#", { name: "f", descentPath: [] });
      s.requestedBreakpoints.set("/lib.q", [9]);
      const stepPosition = sinon.stub(s, "stepPosition");
      stepPosition.onCall(0).resolves({
        pos: { file: "/lib.q", line: 2, index: 2 },
        trapped: true,
      });
      stepPosition.onCall(1).resolves({
        pos: { file: "/lib.q", line: 3, index: 2 },
        trapped: false,
      });
      stepPosition.resolves({
        pos: { file: "/main.q", line: 6, index: 1 },
        trapped: false,
      });
      const advance = sinon.spy(s.stepper, "advanceToBreakpoint");
      assert.strictEqual(await s.stepper.stepUntil(() => true, false), true);
      sinon.assert.calledThrice(stepPosition);
      sinon.assert.notCalled(advance);
      assert.strictEqual(events("stopped").length, 1);
      assert.strictEqual(events("stopped")[0].body.reason, "step");
    });

    it("ends stepping when an armed trap runs to the end", async () => {
      suspendedAt("/lib.q", 5);
      s.traps.armed.set("f#", { name: "f", descentPath: [] });
      const stepPosition = sinon.stub(s, "stepPosition");
      stepPosition.onFirstCall().resolves({
        pos: { file: "/lib.q", line: 2, index: 2 },
        trapped: true,
      });
      stepPosition.callsFake(async () => {
        driver.promptDepth = 1;
        return { pos: undefined, trapped: false };
      });
      assert.strictEqual(
        await s.stepper.stepUntil(() => true, false, "out"),
        false,
      );
      assert.strictEqual(events("stopped").length, 0);
    });

    it("stops at the first line of an armed trap when stepping in", async () => {
      suspendedAt("/lib.q", 5);
      s.traps.armed.set("f#", { name: "f", descentPath: [] });
      s.requestedBreakpoints.set("/lib.q", [3]);
      sinon.stub(s, "stepPosition").resolves({
        pos: { file: "/lib.q", line: 2, index: 2 },
        trapped: true,
      });
      assert.strictEqual(
        await s.stepper.stepUntil(() => false, false, "into"),
        true,
      );
      assert.strictEqual(events("stopped")[0].body.reason, "step");
    });

    it("keeps a trap that fired on a phantom step", async () => {
      suspendedAt("/lib.q", 5);
      const pcs = sinon.stub(s, "programCounter");
      pcs.onCall(0).resolves({ index: 0, length: 9, depth: 2, position: 1 });
      pcs.onCall(1).resolves({ index: 6, length: 9, depth: 2, position: 1 });
      pcs.resolves({ index: 1, length: 9, depth: 3, position: 1 });
      const stepPosition = sinon.stub(s, "stepPosition");
      stepPosition.onFirstCall().resolves({
        pos: { file: "/lib.q", line: 2, index: 2 },
        trapped: true,
      });
      stepPosition.resolves({
        pos: { file: "/lib.q", line: 3, index: 2 },
        trapped: false,
      });
      assert.strictEqual(
        await s.stepper.stepUntil(() => false, true, "into"),
        true,
      );
      sinon.assert.calledTwice(stepPosition);
      assert.strictEqual(events("stopped")[0].body.reason, "step");
    });

    it("does not stop at a trap without a position", async () => {
      suspendedAt("/lib.q", 4);
      const stepPosition = sinon.stub(s, "stepPosition");
      stepPosition.onFirstCall().resolves({ pos: undefined, trapped: true });
      stepPosition.resolves({
        pos: { file: "/lib.q", line: 5 },
        trapped: false,
      });
      const stops = (pos: any) => pos?.line === 5;
      assert.strictEqual(await s.stepper.stepUntil(stops, false, "into"), true);
      sinon.assert.calledTwice(stepPosition);
      assert.strictEqual(events("stopped").length, 1);
    });

    it("tells a trap from printed output that looks like its marker", async () => {
      suspendedAt("/lib.q", 2);
      const replies = [
        "#3\nmore\n>>[1]  /lib.q:3: f:{x}",
        "#0\n  [2]  /lib.q:2: g:{x}\n       ^",
      ];
      driver.on2(/^>$/, () => replies.shift() ?? "");
      driver.on2(/^\.dbg\.atTrap\[\]$/, "true");
      assert.strictEqual((await s.stepPosition()).trapped, false);
      assert.strictEqual((await s.stepPosition()).trapped, true);
    });

    it("tells a trap from a printed trap marker by asking q", async () => {
      suspendedAt("/lib.q", 2);
      driver.on2(/^>$/, "#0\n  [1]  /lib.q:3: f:\n    a:1;\n    ^");
      driver.on2(/^\.dbg\.atTrap\[\]$/, "false");
      assert.strictEqual((await s.stepPosition()).trapped, false);
      driver.on2(/^\.dbg\.atTrap\[\]$/, "true");
      assert.strictEqual((await s.stepPosition()).trapped, true);
    });

    it("asks q about a trap only when its marker was printed", async () => {
      suspendedAt("/lib.q", 2);
      driver.on2(/^>$/, "#3\n  [1]  /lib.q:3: f:\n    a:1;\n    ^");
      await s.stepPosition();
      assert.ok(!driver.commands.includes(".dbg.atTrap[]"));
    });

    it("tells a trap from printed lines that precede a step", async () => {
      suspendedAt("/lib.q", 7);
      const replies = [
        "#3\n  [1]  printed, not a frame\n  [1]  /lib.q:8: caller:\n    r:printer x;\n    ^\n    r};",
        '#3\n  [2]  /lib.q:3: printer:\n    -1 "#3";\n    ^',
      ];
      driver.on2(/^>$/, () => replies.shift() ?? "");
      const { pos, trapped } = await s.stepPosition();
      assert.deepStrictEqual([pos.file, pos.line, pos.index], ["/lib.q", 8, 1]);
      assert.strictEqual(trapped, false);
      assert.strictEqual((await s.stepPosition()).trapped, false);
    });

    it("stops in a call trapped for stepping in when stepping over", async () => {
      suspendedAt("/lib.q", 3);
      sinon.stub(s, "stepPosition").resolves({
        pos: { file: "/lib.q", line: 3 },
        trapped: true,
      });
      assert.strictEqual(await s.stepper.stepUntil(() => false, false), true);
      assert.strictEqual(events("stopped")[0].body.reason, "step");
    });

    it("steps over a call trapped for stepping in only when it is nested", async () => {
      suspendedAt("/lib.q", 5);
      s.traps.stepIn.set("f#", { name: "..f", descentPath: [] });
      const stepPosition = sinon.stub(s, "stepPosition");
      stepPosition.onCall(0).resolves({
        pos: { file: "/lib.q", line: 2, index: 3 },
        trapped: true,
      });
      stepPosition.onCall(1).resolves({
        pos: { file: "/lib.q", line: 6, index: 2 },
        trapped: false,
      });
      stepPosition.onCall(2).resolves({
        pos: { file: "/lib.q", line: 2, index: 2 },
        trapped: true,
      });
      assert.strictEqual(
        await s.stepper.stepUntil(() => false, false, "over", 2),
        true,
      );
      sinon.assert.calledThrice(stepPosition);
      assert.strictEqual(events("stopped").length, 1);
      assert.strictEqual(events("stopped")[0].body.reason, "step");
    });

    it("steps past a trapped call when stepping out", async () => {
      suspendedAt("/lib.q", 4);
      const stepPosition = sinon.stub(s, "stepPosition");
      stepPosition.onFirstCall().resolves({ pos: undefined, trapped: true });
      stepPosition.resolves({
        pos: { file: "/lib.q", line: 4 },
        trapped: false,
      });
      const stops = (pos: any) => pos?.line === 4;
      assert.strictEqual(await s.stepper.stepUntil(stops, false, "out"), true);
      sinon.assert.calledTwice(stepPosition);
      assert.strictEqual(events("stopped").length, 1);
      assert.strictEqual(events("stopped")[0].body.reason, "step");
    });

    it("pauses after the function returns while stepping over", async () => {
      suspendedAt("/lib.q", 2);
      s.statements = [{ startLine: 4, startColumn: 0, endLine: 4, text: "b" }];
      driver.on2(/^>$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      await s.stepper.stepStatement();
      assert.strictEqual(events("stopped")[0].body.reason, "step");
      assert.strictEqual(s.topLevelPaused, s.statements[0]);
    });

    it("runs on when stepping over while not suspended", async () => {
      const run = sinon.stub(s, "runStatements").resolves();
      await s.stepper.stepStatement();
      await s.stepper.stepInto();
      await s.stepper.stepOut();
      sinon.assert.calledThrice(run);
    });

    it("steps into a call on the line", async () => {
      suspendedAt("/lib.q", 2, 1);
      answer("kdb.qls.identifiersOnLines", [
        { name: "g", canon: ".g" },
        { name: "f", canon: "f" },
      ]);
      answer("kdb.qls.statementLambdas", [
        { name: "f", path: [0], rootLine: 0 },
        { name: "", path: [1], rootLine: 0 },
      ]);
      driver.on2(/^\.dbg\.childIndex/, "0");
      driver.on2(/^>$/, () => ">>[2]  /lib.q:7: g:{x}");
      await s.stepper.stepInto();
      assert.ok(driver.commands.some((c) => c.startsWith(".dbg.bs[`f;")));
      assert.strictEqual(events("stopped")[0].body.reason, "step");
    });

    it("steps into, stopping on the next line of the same function", async () => {
      suspendedAt("/lib.q", 2, 1);
      driver.on2(/^>$/, () => ">>[1]  /lib.q:3: f:{x}");
      await s.stepper.stepInto();
      assert.strictEqual(events("stopped")[0].body.reason, "step");
    });

    it("stops stepping into at an exception", async () => {
      suspendedAt("/lib.q", 2);
      driver.on2(/^>$/, () => {
        driver.stopReason = "exception";
        return "";
      });
      await s.stepper.stepInto();
      assert.strictEqual(events("stopped")[0].body.reason, "exception");
    });

    it("pauses after the function returns while stepping into", async () => {
      suspendedAt("/lib.q", 2);
      driver.on2(/^>$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      await s.stepper.stepInto();
      assert.strictEqual(events("terminated").length, 1);
    });

    it("steps out to the caller", async () => {
      suspendedAt("/lib.q", 2, 2);
      driver.on2(/^>$/, () => ">>[1]  /lib.q:9: g:{x}");
      await s.stepper.stepOut();
      assert.strictEqual(events("stopped")[0].body.reason, "step");
    });

    it("stops stepping out at an exception", async () => {
      suspendedAt("/lib.q", 2, 2);
      driver.on2(/^>$/, () => {
        driver.stopReason = "exception";
        return "";
      });
      await s.stepper.stepOut();
      assert.strictEqual(events("stopped")[0].body.reason, "exception");
    });

    for (const [command, index] of [
      ["stepStatement", 1],
      ["stepInto", 1],
      ["stepOut", 2],
    ] as const) {
      it(`pauses with a message when ${command} reaches the step limit`, async () => {
        suspendedAt("/lib.q", 2, index);
        sinon.stub(s, "programCounter").resolves(undefined);
        const stepPosition = sinon.stub(s, "stepPosition").resolves({
          pos: { file: "/lib.q", line: 2, index },
          trapped: false,
        });
        await s.stepper[command]();
        sinon.assert.callCount(stepPosition, 100000);
        assert.ok(
          events("output").some((e: any) =>
            e.body.output.includes("Stopped stepping after 100000 steps"),
          ),
        );
        assert.deepStrictEqual(
          events("stopped").map((e: any) => e.body.reason),
          ["pause"],
        );
        assert.ok(!driver.commands.includes(":"));
      });
    }

    it("pauses after stepping out of the last function", async () => {
      suspendedAt("/lib.q", 2, 2);
      driver.on2(/^>$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      await s.stepper.stepOut();
      assert.strictEqual(events("terminated").length, 1);
    });

    it("steps a function with no source file through its virtual source", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "breakpoint";
      driver.on2(/^\.Q\.bt\[\]$/, ">>[1]  g@:{x}\n  a:1\n  ^");
      driver.on2(/^\.dbg\.src/, '"{x}\\n  a:1\\n  b:2"');
      driver.on2(/^>$/, () => ">>[1]  g@:{x}\n  b:2\n  ^");
      await s.stepper.stepStatement();
      assert.strictEqual(events("stopped")[0].body.reason, "step");
      assert.strictEqual(s.virtualSourceText.size, 1);
    });
  });

  describe("traps", () => {
    it("arms, keeps and disarms breakpoints as they change", async () => {
      s.requestedBreakpoints.set(program, [2, 3, 4]);
      requests.callsFake(async (method: string, params: any) => {
        if (method !== "kdb.qls.lambdaPath") return null;
        if (params.line === 1) {
          return { name: "f", path: [0], startLine: 1, rootLine: 0 };
        }
        if (params.line === 2) {
          return { name: "", path: [], startLine: 1, rootLine: 0 };
        }
        return { name: "late", path: [], startLine: 3, rootLine: 3 };
      });
      await s.traps.syncBreakpoints(2);
      assert.ok(s.traps.armed.has("f#0"));
      assert.ok(!s.traps.armed.has("late#"));

      driver.on2(/^\.dbg\.trapped/, "0b");
      await s.traps.syncBreakpoints(2);
      assert.strictEqual(
        driver.commands.filter((c) => c.startsWith(".dbg.bs[`f;")).length,
        2,
      );

      s.traps.armed.set("gone#", { name: "gone", descentPath: [] });
      await s.traps.syncBreakpoints(2);
      assert.ok(driver.commands.includes(".dbg.bu[`gone;`long$()]"));
    });

    it("keeps a step-in trap as the breakpoint trap instead of setting it again", async () => {
      s.requestedBreakpoints.set(program, [2]);
      requests.callsFake(async (method: string) =>
        method === "kdb.qls.lambdaPath"
          ? { name: "f", path: [0], startLine: 1, rootLine: 0 }
          : null,
      );
      s.traps.stepIn.set("f#0", { name: "f", descentPath: [0] });
      await s.traps.syncBreakpoints(2);
      assert.ok(s.traps.armed.has("f#0"));
      assert.strictEqual(s.traps.stepIn.size, 0);
      assert.ok(!driver.commands.some((c) => c.startsWith(".dbg.bs")));
    });

    it("keeps a step-in trap as the breakpoint trap while its function is on the stack", async () => {
      s.requestedBreakpoints.set(program, [2]);
      requests.callsFake(async (method: string) =>
        method === "kdb.qls.lambdaPath"
          ? { name: "f", path: [0], startLine: 1, rootLine: 0 }
          : null,
      );
      s.traps.stepIn.set("f#0", { name: "f", descentPath: [0] });
      await s.traps.syncBreakpoints(2, {
        armOnly: true,
        skipKeys: new Set(["f#0"]),
      });
      assert.ok(s.traps.armed.has("f#0"));
      assert.strictEqual(s.traps.stepIn.size, 0);
      assert.ok(!driver.commands.some((c) => c.startsWith(".dbg.bs")));
    });

    it("leaves a breakpoint trap alone when stepping in by its backtrace name", async () => {
      s.traps.armed.set("f#", { name: "f", descentPath: [] });
      await s.traps.armStepInTrap({ name: "..f", descentPath: [] });
      assert.deepStrictEqual(driver.commands, []);
      assert.strictEqual(s.traps.stepIn.size, 0);
    });

    it("keeps a step-in trap set by its backtrace name as the breakpoint trap", async () => {
      s.requestedBreakpoints.set(program, [2]);
      requests.callsFake(async (method: string) =>
        method === "kdb.qls.lambdaPath"
          ? { name: "g", path: [], startLine: 1, rootLine: 0 }
          : null,
      );
      await s.traps.armStepInTrap({ name: "..g", descentPath: [] });
      await s.traps.syncBreakpoints(2, { armOnly: true });
      assert.ok(s.traps.armed.has("g#"));
      assert.strictEqual(s.traps.stepIn.size, 0);
      assert.deepStrictEqual(driver.commands, [".dbg.bs[`..g;`long$()]"]);
    });

    it("skips breakpoints on the stack and in unknown external files", async () => {
      s.requestedBreakpoints.set("/lib.q", [1, 2]);
      requests.callsFake(async (method: string, params: any) =>
        method === "kdb.qls.lambdaPath"
          ? {
              name: params.line === 0 ? "a" : "b",
              path: [],
              startLine: 0,
              rootLine: 0,
            }
          : null,
      );
      driver.on2(/^\.dbg\.resolveName\[.*"a"\]$/, '".m.a"');
      driver.on2(/^\.dbg\.resolveName\[.*"b"\]$/, "not json");
      await s.traps.syncBreakpoints(0, { skipKeys: new Set(["m.a#"]) });
      assert.strictEqual(s.traps.armed.size, 0);
      assert.ok(!driver.commands.some((c) => c.startsWith(".dbg.bs")));
    });

    it("drops step-in traps for functions no longer on the stack", async () => {
      driver.promptDepth = 2;
      s.traps.stepIn.set("f#", { name: "f", descentPath: [] });
      s.traps.stepIn.set("g#", {
        name: "g",
        descentPath: [],
        backtraceName: "..g",
      });
      s.traps.stepIn.set("h#", { name: "h", descentPath: [] });
      await s.traps.recoverStepIn([
        frame({ text: "f:{x}" }),
        frame({ text: "..g:{x}" }),
      ]);
      assert.deepStrictEqual([...s.traps.stepIn.keys()], ["f#", "g#"]);
      driver.promptDepth = 1;
      await s.traps.recoverStepIn();
      assert.strictEqual(s.traps.stepIn.size, 0);
    });

    it("resolves step-in targets and their backtrace names", async () => {
      driver.on2(/^\.dbg\.childIndex/, "x");
      assert.strictEqual(await s.traps.resolveLocalTarget("f", "g"), undefined);
      assert.strictEqual(
        await s.traps.resolveLocalTarget(undefined, "g"),
        undefined,
      );
      driver.on2(/^\.dbg\.traceName/, "'err");
      assert.strictEqual(
        await s.evaluateName(".dbg.traceName[`f;()]"),
        undefined,
      );
      driver.on2(/^\.dbg\.traceName/, "bad");
      assert.strictEqual(
        await s.evaluateName(".dbg.traceName[`f;()]"),
        undefined,
      );
      driver.on2(/^\.dbg\.traceName/, '""');
      assert.strictEqual(
        await s.evaluateName(".dbg.traceName[`f;()]"),
        undefined,
      );
      driver.on2(/^\.dbg\.traceName/, "[1]");
      assert.strictEqual(
        await s.evaluateName(".dbg.traceName[`f;()]"),
        undefined,
      );
      driver.on2(/^\.dbg\.traceName/, '"..f"');
      assert.strictEqual(await s.evaluateName(".dbg.traceName[`f;()]"), "..f");
    });

    it("resolves a local holding a global function to that function", async () => {
      assert.strictEqual(
        await s.traps.resolveBoundTarget(undefined, "fn"),
        undefined,
      );
      assert.deepStrictEqual(driver.commands, []);
      driver.on2(/^\.dbg\.trappable/, "1b").on2(/^\.dbg\.traceName/, '"..f"');
      driver.on2(/^\.dbg\.bound/, '""');
      assert.strictEqual(
        await s.traps.resolveBoundTarget("g", "fn"),
        undefined,
      );
      driver.on2(/^\.dbg\.bound/, '"..g"');
      assert.strictEqual(
        await s.traps.resolveBoundTarget("g", "fn"),
        undefined,
      );
      driver.on2(/^\.dbg\.bound/, '"..f"');
      assert.deepStrictEqual(await s.traps.resolveBoundTarget("g", "fn"), {
        name: "..f",
        descentPath: [],
        backtraceName: "..f",
      });
      assert.ok(driver.commands.includes(".dbg.bound[fn]"));
    });

    it("steps into what a local holds rather than a global of the same name", async () => {
      answer("kdb.qls.identifiersOnLines", [{ name: "f", canon: "f" }]);
      driver
        .on2(/^\.dbg\.bound\[f\]$/, '"..g"')
        .on2(/^\.dbg\.trappable/, "1b")
        .on2(/^\.dbg\.traceName/, '"..g"');
      await s.traps.armStepIn(program, 2, 2, "apply");
      assert.deepStrictEqual([...s.traps.stepIn.keys()], ["g#"]);
      assert.ok(driver.commands.includes(".dbg.bs[`..g;`long$()]"));
    });

    it("arms nothing to step into without a position", async () => {
      await s.traps.armStepIn(undefined, 1, 1, undefined);
      await s.traps.armStepIn("/a.q", undefined, 1, undefined);
      assert.deepStrictEqual(driver.commands, []);
    });

    it("collects the trap keys of the frames on the stack", async () => {
      s.currentFrames = [frame({ text: "f:{x}" }), frame({ text: "{x}" })];
      assert.deepStrictEqual([...(await s.onStackTrapKeys())], ["f#"]);
    });
  });

  describe("evaluating several lines", () => {
    it("sends each line on its own and joins the results", async () => {
      s.topLevelPaused = { startLine: 1 };
      driver
        .on2(/^a:1$/, "")
        .on2(/^b:2$/, "")
        .on2(/^a\+b$/, "3");
      driver.on2(/^show a$/, "1");
      await s.onEvaluate(response("evaluate"), {
        expression: "a:1\r\nb:2\n\n  \nshow a\na+b",
        context: "repl",
      });
      assert.deepStrictEqual(driver.commands, ["a:1", "b:2", "show a", "a+b"]);
      assert.strictEqual(responses()[0].body.result, "1\n3");
    });
  });

  describe("release", () => {
    it("aborts, disarms traps, leaves the namespace and removes the temp dir", async () => {
      driver.promptDepth = 2;
      driver.stopReason = "breakpoint";
      driver.on2(/^\.dbg\.atTrap\[\]$/, "true");
      driver.on2(/^>$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      s.onExited = () => undefined;
      s.traps.armed.set("f#", { name: "f", descentPath: [] });
      s.traps.stepIn.set("g#1", { name: "g", descentPath: [1] });
      (QDebugSession as any).current = session;
      const temp = s.tempDir;
      await s.release();
      await s.release();
      assert.ok(driver.commands.includes(">"));
      assert.ok(driver.commands.includes(".dbg.bu[`f;`long$()]"));
      assert.ok(driver.commands.includes(".dbg.bu[`g;`long$(1)]"));
      assert.ok(driver.commands.includes("\\d ."));
      assert.strictEqual(existsSync(temp), false);
      assert.strictEqual((QDebugSession as any).current, undefined);
    });

    it("interrupts a running statement and waits for it before cleaning up", async () => {
      const order: string[] = [];
      let finish!: () => void;
      s.pendingOp = new Promise<void>((resolve) => (finish = resolve)).then(
        () => order.push("statement"),
      );
      driver.busy = true;
      (driver as any).interrupt = sinon.spy(() => {
        order.push("interrupt");
        setImmediate(finish);
      });
      driver.on2(/^\\d \.$/, () => {
        order.push("cleanup");
        return "";
      });
      await s.release();
      assert.deepStrictEqual(order, ["interrupt", "statement", "cleanup"]);
      sinon.assert.notCalled(driver.kill);
    });

    it("kills a q that does not come back from the interrupt", async () => {
      const clock = sinon.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
      });
      try {
        s.pendingOp = new Promise(() => undefined);
        driver.busy = true;
        (driver as any).interrupt = sinon.spy();
        (driver as any).kill = sinon.spy(() => (driver.exited = true));
        const released = s.release();
        await clock.tickAsync(2000);
        await released;
        sinon.assert.calledOnce((driver as any).interrupt);
        sinon.assert.calledOnce(driver.kill);
        assert.ok(!driver.commands.includes("\\d ."));
      } finally {
        clock.restore();
      }
    });

    it("waits for a killed q to exit before it is released", async () => {
      const clock = sinon.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
      });
      try {
        s.pendingOp = new Promise(() => undefined);
        driver.busy = true;
        (driver as any).interrupt = sinon.spy();
        let released = false;
        const releasing = s.release().then(() => (released = true));
        await clock.tickAsync(2000);
        sinon.assert.calledOnce(driver.kill);
        assert.strictEqual(released, false);
        driver.exited = true;
        driver.emit("exit", 0);
        await releasing;
        assert.strictEqual(released, true);
      } finally {
        clock.restore();
      }
    });

    it("does not interrupt a q that is idle", async () => {
      (driver as any).interrupt = sinon.spy();
      await s.release();
      sinon.assert.notCalled((driver as any).interrupt);
    });

    it("releases a session whose q has exited", async () => {
      driver.exited = true;
      s.tempDir = undefined;
      await s.release();
      assert.deepStrictEqual(driver.commands, []);
    });
  });

  describe("sources and positions", () => {
    it("maps temp files back to the program, also from an earlier session", () => {
      const name = basename(s.tempDir);
      assert.strictEqual(s.mapToProgram(`${s.tempDir}/s0.q`), program);
      (QDebugSession as any).tempDirPrograms.set("kdb-debug-old", "/old.q");
      assert.strictEqual(s.mapToProgram("/t/kdb-debug-old/s1.q"), "/old.q");
      assert.strictEqual(s.mapToProgram("/x.q"), "/x.q");
      assert.strictEqual(s.mapToProgram(undefined), undefined);
      assert.ok(name.startsWith("kdb-debug-"));
    });

    it("maps only files directly inside a temp folder", () => {
      const name = basename(s.tempDir);
      for (const file of [
        `/src/${name}x/s0.q`,
        `/src/${name}.q`,
        `/src/${name}-notes/s0.q`,
        `${s.tempDir}/sub/s0.q`,
      ]) {
        assert.strictEqual(s.mapToProgram(file), file);
      }
    });

    it("recognises only a loader of a file in its own temp folder", () => {
      const name = basename(s.tempDir);
      for (const file of [
        `/src/${name}.q`,
        `/src/${name}x/s0.q`,
        `${s.tempDir}/sub/s0.q`,
      ]) {
        assert.strictEqual(
          s.isTempLoaderFrame(frame({ text: `\\l ${file}` })),
          false,
        );
      }
    });

    it("recognises the frame that loaded a temp file", () => {
      assert.strictEqual(
        s.isTempLoaderFrame(frame({ text: `\\l ${s.tempDir}/s0.q` })),
        true,
      );
      assert.strictEqual(
        s.isTempLoaderFrame(frame({ text: "\\l /x.q" })),
        false,
      );
      assert.strictEqual(s.isTempLoaderFrame(frame({ text: "f" })), false);
    });

    it("shows paths relative to the program folder when it can", () => {
      assert.strictEqual(s.relPath(program), "hello.q");
      assert.strictEqual(s.relPath(s.programCwd), s.programCwd);
      s.programCwd = "";
      assert.strictEqual(s.relPath(program), program);
    });

    it("builds the exception report with carets and block lines", () => {
      s.currentFrames = [
        frame({
          index: 1,
          text: ".dbg.a0:{x}",
          file: program,
          line: 1,
          column: 2,
          current: true,
          block: ["{x}", "  y"],
        }),
        frame({ index: 0, text: "f[]", block: ["more"] }),
      ];
      assert.deepStrictEqual(s.backtraceReportLines(), [
        ">>[1]  hello.q:1:         {x}",
        "                    ^",
        "  y",
        "  [0]  f[]",
        "more",
      ]);
      s.exceptionInfoRequest(response());
      assert.ok(responses()[0].body.details.stackTrace.startsWith("'error"));
    });

    it("does not print an exception report in verbose mode or without frames", () => {
      s.emitExceptionReport();
      s.verboseTrace = true;
      s.currentFrames = [frame({ text: "f" })];
      s.emitExceptionReport();
      assert.deepStrictEqual(driver.data, []);
    });

    it("gives functions without a source file a virtual source", async () => {
      s.currentFrames = [
        frame({ index: 1, text: "g@:{x}", sourceLine: "  b" }),
        frame({ index: 2, text: "g@:{x}", file: "/gone.q", line: 3 }),
        frame({ index: 3, text: "h@:{x}" }),
        frame({ index: 4, text: "{x}" }),
        frame({ index: 5, text: "f:{x}", file: program, line: 1 }),
      ];
      driver.on2(/^\.dbg\.src\[`g/, '"{x}\\n  b"');
      driver.on2(/^\.dbg\.src\[`h/, "'nyi");
      await s.resolveVirtualSources();
      assert.deepStrictEqual(s.frameVirtual.get(1), { ref: 1, line: 2 });
      assert.deepStrictEqual(s.frameVirtual.get(2), { ref: 1, line: 1 });
      assert.strictEqual(s.frameVirtual.has(3), false);

      await s.ensureVirtualSource("g");
      await s.ensureVirtualSource(undefined);
      driver.on2(/^\.dbg\.src\[`k/, "not json");
      await s.ensureVirtualSource("k");
      driver.on2(/^\.dbg\.src\[`n/, "1");
      await s.ensureVirtualSource("n");
      assert.strictEqual(s.virtualSourceRef.size, 1);
    });

    it("finds the line of a position in a virtual source", () => {
      s.virtualSourceRef.set("g", 1);
      s.virtualSourceText.set(1, "{x}\n  b");
      assert.strictEqual(s.lineOf(undefined), undefined);
      assert.strictEqual(s.lineOf({ file: "/a.q", line: 4 }), 4);
      assert.strictEqual(s.lineOf({ line: 4 }), 4);
      assert.strictEqual(s.lineOf({ name: "z", line: 4 }), 4);
      assert.strictEqual(s.lineOf({ name: "g", sourceLine: "b", line: 9 }), 2);
      assert.strictEqual(s.lineOf({ name: "g", sourceLine: "?", line: 9 }), 9);
    });

    it("captures the statement start of the current position", async () => {
      s.tempStatements.set("s0.q", { startLine: 1, startColumn: 4 });
      answer("kdb.qls.statementSeparators", [{ line: 1, column: 2 }]);
      driver.on2(/^\.Q\.bt\[\]$/, `>>[1]  ${s.tempDir}/s0.q:1: x\n   ^`);
      await s.captureMarker(await s.position());
      assert.deepStrictEqual(s.currentMarker, { line: 1, col: 0 });

      driver.on2(/^\.Q\.bt\[\]$/, ">>[1]  /missing.q:1: x\n   ^");
      await s.captureMarker(await s.position());
      assert.strictEqual(s.currentMarker, undefined);
    });

    it("maps a position column to program coordinates", () => {
      s.tempStatements.set("s0.q", { startLine: 2, startColumn: 5 });
      assert.strictEqual(s.programColumn(undefined), undefined);
      assert.strictEqual(s.programColumn({ col: 1 }), 1);
      assert.strictEqual(
        s.programColumn({ file: "/t/s0.q", line: 2, col: 1 }),
        6,
      );
      assert.strictEqual(
        s.programColumn({ file: "/t/s0.q", line: 3, col: 1 }),
        1,
      );
    });

    it("cleans captured values and hoisted aliases out of a backtrace", () => {
      const file = join(s.tempDir, "prog.q");
      writeFileSync(file, "r:{x}[1]\n");
      s.programPath = file;
      s.sourceCache.clear();
      s.tempStatements.set("s0.q", {
        startLine: 1,
        startColumn: 0,
        endLine: 1,
      });
      s.capturedFiles.add("s0.q");
      const text = [
        `>>[1]  ${s.tempDir}/s0.q:1: .dbg.v::((.dbg.a0)[1])`,
        "                                             ^",
        "  [0]  other",
      ].join("\n");
      const cleaned = s.cleanBacktrace(text).split("\n");
      assert.strictEqual(cleaned[0], `>>[1]  ${s.tempDir}/s0.q:1: r:{x}[1]`);
      assert.ok(cleaned[1].trimEnd().endsWith("^"));
    });

    it("reads no program counter when q is not suspended or answers badly", async () => {
      assert.strictEqual(await s.programCounter(), undefined);
      driver.promptDepth = 2;
      driver.on2(/^\.dbg\.pc\[\]$/, "[1,2]");
      assert.strictEqual(await s.programCounter(), undefined);
      driver.on2(/^\.dbg\.pc\[\]$/, "[1,2,3,4]");
      assert.deepStrictEqual(await s.programCounter(), {
        index: 1,
        length: 2,
        depth: 3,
        position: 4,
      });
    });

    it("answers nothing without a driver", async () => {
      s.driver = undefined;
      assert.deepStrictEqual(await s.stepPosition(), {
        pos: undefined,
        trapped: false,
      });
      assert.deepStrictEqual(await s.frames(), []);
      assert.strictEqual(await s.position(), undefined);
      assert.strictEqual(await s.stepper.handleSuspension(), false);
      await s.abortToTop();
      await s.popTo(1);
      await s.enterNamespace(".x");
      await s.stepper.stepOverTopLevel({});
      await s.stepper.stepIntoTopLevel({});
    });

    it("moves the frame pointer up and down", async () => {
      driver.promptDepth = 2;
      s.qCurrentIndex = 2;
      s.qExecIndex = 4;
      await s.resetFramePointer();
      await s.navigateTo(3);
      assert.deepStrictEqual(driver.commands, [".", ".", "`"]);
    });

    it("abandons nested suspensions on the way to the top", async () => {
      driver.promptDepth = 3;
      driver.stopReason = "exception";
      driver.on2(/^\\$/, () => {
        driver.promptDepth--;
        return "";
      });
      await s.abortToTop();
      assert.strictEqual(driver.promptDepth, 1);
    });

    it("steps off a fresh trap instead of aborting it on the way to the top", async () => {
      driver.promptDepth = 3;
      driver.stopReason = "exception";
      let fresh = false;
      driver.on2(/^\.dbg\.atTrap\[\]$/, () => String(fresh));
      driver.on2(/^\\$/, () => {
        driver.promptDepth--;
        fresh = driver.promptDepth === 2;
        return "";
      });
      driver.on2(/^>$/, () => {
        fresh = false;
        return "";
      });
      await s.abortToTop();
      assert.deepStrictEqual(driver.commands, [
        ".dbg.atTrap[]",
        "\\",
        ".dbg.atTrap[]",
        ">",
        ".dbg.atTrap[]",
        "\\",
      ]);
      assert.strictEqual(driver.promptDepth, 1);
    });

    it("follows the frame q moves to, without going past the one asked for", async () => {
      driver.promptDepth = 3;
      s.qCurrentIndex = 7;
      driver.on2(/^`$/, "  [4]  /lib.q:2: h:{x}");
      await s.navigateTo(5);
      assert.strictEqual(s.qCurrentIndex, 4);
      await s.navigateTo(2);
      assert.strictEqual(s.qCurrentIndex, 4);
      assert.deepStrictEqual(driver.commands, ["`", "`"]);
    });

    it("marks the frame of the innermost stop as current from three levels deep", async () => {
      driver.promptDepth = 3;
      driver.on2(
        /^\.Q\.bt\[\]$/,
        "  [4]  /lib.q:5: g:{x}\n  [3]  g[]\n>>[1]  /lib.q:3: h:{x}",
      );
      driver.on2(/^\.dbg\.current\[\]$/, "4");
      const current = (await s.frames()).filter((f: QFrame) => f.current);
      assert.deepStrictEqual(
        current.map((f: QFrame) => f.index),
        [4],
      );
      driver.promptDepth = 2;
      driver.commands.length = 0;
      await s.backtrace();
      assert.deepStrictEqual(driver.commands, [".Q.bt[]"]);
    });

    it("prints a captured value on its own line", async () => {
      s.pendingValue = true;
      driver.atLineStart = false;
      driver.on2(/^\.dbg\.pop\[\]$/, "7");
      await s.flushValue();
      assert.deepStrictEqual(driver.data, ["\n7\n"]);
    });
  });

  describe("language server requests", () => {
    it("answers empty without a client", async () => {
      client = undefined;
      assert.strictEqual(await s.structure.lambdaPathAt("/a.q", 1), undefined);
      assert.deepStrictEqual(
        await s.structure.statementLambdas("/a.q", 1, 0),
        [],
      );
      assert.deepStrictEqual(await s.structure.rootLambdas("/a.q", 1, 1), []);
      assert.deepStrictEqual(await s.structure.topLevelStatements("/a.q"), []);
      assert.deepStrictEqual(
        await s.structure.statementSeparators("/a.q", 1),
        [],
      );
      assert.deepStrictEqual(
        await s.structure.identifiersOnLines("/a.q", 1, 1),
        [],
      );
    });

    it("answers empty when the server fails", async () => {
      requests.rejects(new Error("down"));
      assert.strictEqual(await s.structure.lambdaPathAt("/a.q", 1), undefined);
      assert.deepStrictEqual(
        await s.structure.statementLambdas("/a.q", 1, 0),
        [],
      );
      assert.deepStrictEqual(await s.structure.rootLambdas("/a.q", 1, 1), []);
      assert.deepStrictEqual(await s.structure.topLevelStatements("/a.q"), []);
      assert.deepStrictEqual(
        await s.structure.statementSeparators("/a.q", 1),
        [],
      );
      assert.deepStrictEqual(
        await s.structure.identifiersOnLines("/a.q", 1, 1),
        [],
      );
    });

    it("names an anonymous lambda by its hoisted alias", async () => {
      s.anonAliases.set("3:4", ".dbg.a7");
      answer("kdb.qls.lambdaPath", {
        name: "",
        path: [],
        startLine: 2,
        rootLine: 2,
        rootColumn: 4,
      });
      assert.strictEqual(
        (await s.structure.lambdaPathAt(program, 3)).name,
        ".dbg.a7",
      );
      assert.strictEqual(
        (await s.structure.lambdaPathAt("/other.q", 3)).name,
        "",
      );
      answer("kdb.qls.statementLambdas", [
        { name: "", path: [0], rootLine: 2, rootColumn: 4 },
        { name: "", path: [1], rootLine: 0 },
      ]);
      assert.deepStrictEqual(
        await s.structure.statementLambdas(program, 3, 0),
        [{ name: ".dbg.a7", descentPath: [0] }],
      );
    });

    it("converts spans and statements to one-based lines", async () => {
      answer("kdb.qls.rootLambdas", [
        { line: 0, column: 1, endLine: 2, endColumn: 3 },
      ]);
      answer("kdb.qls.statementSeparators", [{ line: 0, column: 5 }]);
      assert.deepStrictEqual(await s.structure.rootLambdas("/a.q", 1, 1), [
        { line: 1, column: 1, endLine: 3, endColumn: 3 },
      ]);
      assert.deepStrictEqual(await s.structure.statementSeparators("/a.q", 1), [
        { line: 1, column: 5 },
      ]);
    });
  });

  describe("lines typed in the terminal", () => {
    const stmt = {
      startLine: 1,
      startColumn: 0,
      endLine: 1,
      text: "a",
      namespace: "",
    };
    let focus: sinon.SinonStub;

    function stoppedIn(trace: string) {
      let current = trace;
      driver.promptDepth = 2;
      driver.stopReason = "breakpoint";
      driver.on2(/^\.Q\.bt\[\]$/, () => current);
      return (next: string) => {
        current = next;
      };
    }

    beforeEach(() => {
      focus = sinon.stub(debugTerminal, "focusAfterStop");
      s.invalidates = true;
    });

    it("passes a line straight to q before anything has stopped", async () => {
      await s.runTyped("1+1");
      assert.deepStrictEqual(driver.commands, ["1+1"]);
      assert.strictEqual(messages.length, 0);
    });

    it("passes a line straight to q once the run has ended", async () => {
      s.reportTopLevelStopped(stmt);
      s.terminate();
      messages.length = 0;
      await s.runTyped("1+1");
      assert.deepStrictEqual(driver.commands, ["1+1"]);
      assert.strictEqual(messages.length, 0);
    });

    it("learns from the client whether it takes invalidated events", () => {
      s.initializeRequest(response(), { supportsInvalidatedEvent: true });
      assert.strictEqual(s.invalidates, true);
      s.initializeRequest(response(), {});
      assert.strictEqual(s.invalidates, false);
    });

    it("refreshes the globals and follows the namespace after a line typed at a top-level pause", async () => {
      s.reportTopLevelStopped(stmt);
      const generation = s.valueGeneration;
      driver.on2(/^\\d \.foo$/, () => {
        driver.namespace = ".foo";
        return "";
      });
      await s.runTyped("\\d .foo");
      assert.deepStrictEqual(events("invalidated")[0].body.areas, [
        "variables",
      ]);
      assert.strictEqual(events("stopped").length, 1);
      assert.ok(s.valueGeneration > generation);
      assert.strictEqual(s.currentNamespace, ".foo");
      assert.strictEqual(s.topLevelPaused, stmt);
    });

    it("leaves the banner of an error a line typed at a top-level pause raises to q", async () => {
      s.reportTopLevelStopped(stmt);
      driver.on2(/^\.Q\.bt\[\]$/, `>>[1]  ${program}:1: f:{x}`);
      driver.on2(/^f\[\]$/, () => {
        driver.promptDepth = 2;
        driver.stopReason = "exception";
        return "'type";
      });
      const report = sinon.spy(s, "emitExceptionReport");
      const advance = sinon.spy(s.stepper, "handleSuspension");
      await s.runTyped("f[]");
      sinon.assert.notCalled(report);
      sinon.assert.notCalled(advance);
      assert.strictEqual(events("stopped").at(-1).body.reason, "exception");
    });

    it("refreshes values without telling a client that cannot take it", async () => {
      s.invalidates = false;
      s.reportTopLevelStopped(stmt);
      await s.runTyped("x:1");
      assert.strictEqual(events("invalidated").length, 0);
    });

    it("keeps the stop through a mistyped name and follows the frame pointer", async () => {
      const move = stoppedIn(
        `>>[2]  ${program}:3: h:{x}\n  [1]  ${program}:2: g:{x}`,
      );
      await s.reportStopped("breakpoint");
      driver.on2(/^nosuchname$/, () => {
        driver.stopReason = "exception";
        return "'nosuchname";
      });
      await s.runTyped("nosuchname");
      assert.strictEqual(driver.stopReason, "breakpoint");

      driver.on2(/^`$/, () => {
        move(`  [2]  ${program}:3: h:{x}\n>>[1]  ${program}:2: g:{x}`);
        return "";
      });
      await s.runTyped("`");
      assert.strictEqual(s.qCurrentIndex, 1);
      assert.strictEqual(events("stopped").length, 1);
      assert.strictEqual(events("continued").length, 0);
      assert.strictEqual(events("invalidated").length, 2);
      sinon.assert.notCalled(focus);
    });

    it("follows a step typed in the terminal and gives it back the focus", async () => {
      const move = stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^>$/, () => {
        move(`>>[1]  ${program}:2: f:{x}`);
        return "";
      });
      await s.runTyped(">");
      const [continued] = events("continued");
      const stopped = events("stopped")[1];
      assert.strictEqual(continued.body.allThreadsContinued, true);
      assert.strictEqual(stopped.body.reason, "step");
      assert.ok(messages.indexOf(continued) < messages.indexOf(stopped));
      sinon.assert.calledOnceWithExactly(focus, s.terminal);
    });

    it("reports a typed step as a step, on a breakpoint line too", async () => {
      const move = stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      s.requestedBreakpoints.set(program, [1, 2]);
      await s.reportStopped("breakpoint");
      driver.on2(/^>$/, () => {
        move(`>>[1]  ${program}:2: f:{x}`);
        return "";
      });
      await s.runTyped(">");
      assert.strictEqual(events("stopped")[1].body.reason, "step");
    });

    it("steps off a trap it has just reached before passing on a typed abort", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^\.dbg\.atTrap\[\]$/, "true");
      driver.on2(/^\\$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      await s.runTyped("\\");
      assert.deepStrictEqual(driver.commands.slice(-3), [
        ".dbg.atTrap[]",
        ">",
        "\\",
      ]);
      assert.strictEqual(events("terminated").length, 1);
    });

    it("drops a typed abort once stepping off the trap has finished the call", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^\.dbg\.atTrap\[\]$/, "true");
      driver.on2(/^>$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      await s.runTyped("\\");
      assert.deepStrictEqual(driver.commands.slice(-2), [".dbg.atTrap[]", ">"]);
      assert.strictEqual(events("terminated").length, 1);
    });

    it("reports a typed throw it could not apply and pauses after the step that finished the call", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^\.dbg\.atTrap\[\]$/, "true");
      driver.on2(/^>$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      const pause = sinon.stub(s, "pauseAfterStep").resolves();
      const run = sinon.stub(s, "runStatements").resolves();
      await s.runTyped("'boom");
      assert.deepStrictEqual(driver.commands.slice(-2), [".dbg.atTrap[]", ">"]);
      assert.ok(driver.data.some((t) => t.includes("'boom not signalled")));
      sinon.assert.calledOnce(pause);
      sinon.assert.notCalled(run);
      assert.strictEqual(events("terminated").length, 0);
    });

    it("steps off a trap it has just reached before passing on a typed throw", async () => {
      const move = stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^\.dbg\.atTrap\[\]$/, "true");
      driver.on2(/^'boom$/, () => {
        driver.stopReason = "exception";
        move(`>>[0]  ${program}:1: f:{x}`);
        return "'boom";
      });
      await s.runTyped("'boom");
      const at = driver.commands.indexOf(".dbg.atTrap[]");
      assert.deepStrictEqual(driver.commands.slice(at, at + 3), [
        ".dbg.atTrap[]",
        ">",
        "'boom",
      ]);
      assert.strictEqual(events("stopped")[1].body.reason, "exception");
    });

    it("passes a spaced abort or step to q as an ordinary line", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^\.dbg\.atTrap\[\]$/, "true");
      await s.runTyped(" \\");
      await s.runTyped(" >");
      assert.ok(!driver.commands.includes(".dbg.atTrap[]"));
      assert.ok(!driver.commands.includes(">"));
      assert.strictEqual(events("continued").length, 0);
      assert.strictEqual(events("stopped").length, 1);
    });

    it("takes a typed > at an exception stop as the expression q sees there", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      driver.stopReason = "exception";
      await s.reportStopped("exception");
      driver.on2(/^>$/, ">");
      await s.runTyped(">");
      assert.strictEqual(events("continued").length, 0);
      assert.strictEqual(events("stopped").length, 1);
    });

    it("hides the banner of a typed step the way the toolbar does", async () => {
      const move = stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      const forwarded = sinon.spy(s, "sendForwarded");
      driver.on2(/^>$/, () => {
        move(`>>[1]  ${program}:2: f:{x}`);
        return "";
      });
      await s.runTyped(">");
      sinon.assert.calledWith(forwarded, ">");
      await s.runTyped("1+1");
      sinon.assert.neverCalledWith(forwarded, "1+1");
    });

    it("reports where q is when a typed line finds the stack has moved", async () => {
      const move = stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      move(`>>[1]  ${program}:2: f:{x}`);
      const advance = sinon.stub(s.stepper, "handleSuspension").resolves(true);
      await s.runTyped("a");
      sinon.assert.notCalled(advance);
      assert.strictEqual(events("stopped")[1].body.reason, "step");
    });

    it("runs on when a typed continue prints a line that starts with a quote", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^:$/, () => {
        driver.promptDepth = 1;
        return "'done";
      });
      const run = sinon.stub(s, "runStatements").resolves();
      await s.runTyped(":");
      sinon.assert.calledOnce(run);
      assert.strictEqual(events("terminated").length, 0);
    });

    it("goes back to the frame typed in the terminal before the next typed line", async () => {
      const move = stoppedIn(
        `>>[2]  ${program}:3: h:{x}\n  [1]  ${program}:2: g:{x}`,
      );
      await s.reportStopped("breakpoint");
      driver.on2(/^`$/, () => {
        move(`  [2]  ${program}:3: h:{x}\n>>[1]  ${program}:2: g:{x}`);
        return `  [1]  ${program}:2: g:{x}`;
      });
      driver.on2(/^\.$/, () => {
        move(`>>[2]  ${program}:3: h:{x}\n  [1]  ${program}:2: g:{x}`);
        return `  [2]  ${program}:3: h:{x}`;
      });
      await s.runTyped("`");
      await s.navigateTo(2);
      driver.commands.length = 0;
      await s.runTyped("y");
      assert.deepStrictEqual(driver.commands.slice(0, 2), ["`", "y"]);
    });

    it("passes lines typed before a typed line reaches q straight after it", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      let passed = -1;
      driver.on2(/^x:read0 0$/, () => {
        passed = driver.passInput.callCount;
        return "";
      });
      const typed = s.onInput("x:read0 0");
      const next = s.onInput("hello");
      assert.ok(next);
      await Promise.all([typed, next]);
      assert.strictEqual(passed, 0);
      sinon.assert.calledOnceWithExactly(driver.passInput, "hello");
      assert.ok(!driver.commands.includes("hello"));
    });

    it("ends the run when an abort pasted after another line unwinds q", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      sinon.replace(
        driver,
        "passInput",
        sinon.fake(async (line: string) => {
          if (line === "\\") driver.promptDepth = 1;
        }),
      );
      const run = sinon.stub(s, "runStatements").resolves();
      const typed = s.onInput("x:1");
      const next = s.onInput("\\");
      await Promise.all([typed, next]);
      assert.strictEqual(events("continued").length, 1);
      assert.strictEqual(events("terminated").length, 1);
      sinon.assert.notCalled(run);
    });

    it("stops again where it was when a resume pasted after another line does not move", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      const typed = s.onInput("x:1");
      const next = s.onInput(":42");
      await Promise.all([typed, next]);
      assert.ok(!driver.commands.includes(":42"));
      assert.strictEqual(events("continued").length, 1);
      assert.strictEqual(events("stopped").length, 2);
    });

    it("leaves lines typed during a console evaluation to q, then shows the prompt", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      const stop = s.reported;
      let during: unknown = "unset";
      driver.on2(/^x:read0 0$/, () => {
        during = s.onInput("hello");
        return "";
      });
      driver.showPrompt.resetHistory();
      await s.onEvaluate(response(), {
        expression: "x:read0 0",
        context: "repl",
      });
      assert.strictEqual(during, undefined);
      assert.strictEqual(s.reported, stop);
      sinon.assert.calledOnce(driver.showPrompt);
    });

    it("keeps the stop while a watch expression is evaluated", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      const stop = s.reported;
      let during: unknown;
      driver.on2(/^\.dbg\.watchable /, () => {
        during = s.reported;
        return "0b";
      });
      await s.onEvaluate(response(), { expression: "x", context: "watch" });
      assert.strictEqual(during, stop);
    });

    it("stops waiting to focus the terminal once the stop is left", async () => {
      const waiting = { dispose: sinon.spy() };
      focus.returns(waiting);
      const move = stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^>$/, () => {
        move(`>>[1]  ${program}:2: f:{x}`);
        return "";
      });
      await s.runTyped(">");
      sinon.assert.calledOnce(focus);
      sinon.assert.notCalled(waiting.dispose);
      await s.leaveStop(async () => undefined);
      sinon.assert.calledOnce(waiting.dispose);
    });

    it("stops again where it was when a typed resume does not move", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      await s.runTyped(":42");
      assert.strictEqual(events("continued").length, 1);
      assert.strictEqual(events("stopped").length, 2);
      assert.strictEqual(events("stopped")[1].body.reason, "breakpoint");
    });

    it("takes typed lines only while it is stopped", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      assert.strictEqual(s.onInput("x"), undefined);
      await s.reportStopped("breakpoint");
      const typed = s.onInput("1+1");
      assert.ok(typed);
      await typed;
      assert.ok(driver.commands.includes("1+1"));
      s.terminate();
      assert.strictEqual(s.onInput("y"), undefined);
    });

    it("leaves lines typed while a resume runs to q, then takes them at the stop again", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      const stop = s.reported;
      const seen: unknown[] = [];
      const typeDuring = async () => {
        seen.push(s.onInput("x"));
      };
      sinon.stub(s, "resume").callsFake(typeDuring);
      sinon.stub(s.stepper, "stepStatement").callsFake(typeDuring);
      sinon.stub(s.stepper, "stepInto").callsFake(typeDuring);
      sinon.stub(s.stepper, "stepOut").callsFake(typeDuring);
      await s.onContinue(response());
      await s.onNext(response());
      await s.onStepIn(response());
      await s.onStepOut(response());
      assert.deepStrictEqual(seen, [
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
      assert.strictEqual(s.reported, stop);
    });

    it("leaves lines typed while a typed line runs to q", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      let during: unknown = "unset";
      driver.on2(/^x:read0 0$/, () => {
        during = s.onInput("hello");
        return "";
      });
      await s.runTyped("x:read0 0");
      assert.strictEqual(during, undefined);
      const again = s.onInput("x");
      assert.ok(again);
      await again;
    });

    it("reports an exception a typed line raises", async () => {
      const move = stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^'boom$/, () => {
        driver.stopReason = "exception";
        move(`>>[0]  ${program}:1: f:{x}`);
        return "'boom";
      });
      await s.runTyped("'boom");
      assert.strictEqual(events("stopped")[1].body.reason, "exception");
    });

    it("advances to the breakpoint a typed continue reaches, or runs on", async () => {
      const move = stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^:$/, () => {
        move(`>>[1]  ${program}:5: g:{x}`);
        return "#0";
      });
      const handled = sinon.stub(s.stepper, "handleSuspension").resolves(true);
      const run = sinon.stub(s, "runStatements").resolves();
      await s.runTyped(":");
      sinon.assert.calledOnce(handled);
      sinon.assert.notCalled(run);

      move(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      handled.resolves(false);
      await s.runTyped(":");
      sinon.assert.calledOnce(run);
    });

    it("runs the rest of the program when a typed continue ends the statement", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^:5$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      const run = sinon.stub(s, "runStatements").resolves();
      await s.runTyped(":5");
      sinon.assert.calledOnce(run);
      assert.strictEqual(events("terminated").length, 0);
    });

    it("pauses after a typed step that ends the statement", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^>$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      const pause = sinon.stub(s, "pauseAfterStep").resolves();
      await s.runTyped(">");
      sinon.assert.calledOnce(pause);
    });

    it("ends the run when a typed abort leaves the stop", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^\\$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      await s.runTyped("\\");
      assert.strictEqual(events("terminated").length, 1);
      await s.runTyped("x");
      assert.strictEqual(events("stopped").length, 1);
      assert.strictEqual(events("terminated").length, 1);
    });

    it("ends the run when a typed throw unwinds the stop", async () => {
      stoppedIn(`>>[1]  ${program}:1: f:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^'boom$/, () => {
        driver.promptDepth = 1;
        return "'boom";
      });
      await s.runTyped("'boom");
      assert.strictEqual(events("terminated").length, 1);
    });

    it("reports a stop nested in a typed call, then the outer one again", async () => {
      const move = stoppedIn(`>>[1]  ${program}:3: h:{x}`);
      await s.reportStopped("breakpoint");
      driver.on2(/^g\[\]$/, () => {
        driver.promptDepth = 3;
        driver.stopReason = "exception";
        move(
          `>>[3]  ${program}:5: g:{x}\n  [2]  g[]\n  [1]  ${program}:3: h:{x}`,
        );
        return "'type";
      });
      await s.runTyped("g[]");
      assert.strictEqual(events("stopped")[1].body.reason, "exception");

      driver.on2(/^\\$/, () => {
        driver.promptDepth = 2;
        move(`>>[1]  ${program}:3: h:{x}`);
        return "";
      });
      await s.runTyped("\\");
      assert.strictEqual(driver.stopReason, "breakpoint");
      assert.strictEqual(events("stopped")[2].body.reason, "breakpoint");
      assert.deepStrictEqual(s.outerStops, []);
    });

    function typedInto(
      move: (next: string) => void,
      output: string,
      reason?: "breakpoint" | "exception",
    ) {
      driver.on2(/^g\[\]$/, () => {
        driver.promptDepth = 3;
        if (reason) driver.stopReason = reason;
        move(
          `>>[3]  ${program}:5: g:{x}\n  [2]  g[]\n  [1]  ${program}:3: h:{x}`,
        );
        return output;
      });
    }

    function backOut(move: (next: string) => void, command: RegExp) {
      driver.on2(command, () => {
        driver.promptDepth = 2;
        move(`>>[1]  ${program}:3: h:{x}`);
        return "";
      });
    }

    it("prints q's banner for an error raised by a typed call only once", async () => {
      const move = stoppedIn(`>>[1]  ${program}:3: h:{x}`);
      await s.reportStopped("breakpoint");
      const report = sinon.spy(s, "emitExceptionReport");
      typedInto(move, "'type", "exception");
      await s.runTyped("g[]");
      assert.strictEqual(events("stopped")[1].body.reason, "exception");
      sinon.assert.notCalled(report);
    });

    it("advances a call typed at a stop to the breakpoint it reaches", async () => {
      const move = stoppedIn(`>>[1]  ${program}:3: h:{x}`);
      await s.reportStopped("breakpoint");
      typedInto(move, "#0");
      const advance = sinon.stub(s.stepper, "handleSuspension").resolves(true);
      await s.runTyped("g[]");
      sinon.assert.calledOnce(advance);
      assert.deepStrictEqual(
        s.outerStops.map((stop: { depth: number }) => stop.depth),
        [2],
      );
    });

    it("continues an error nested in a typed call back to the outer stop", async () => {
      const move = stoppedIn(`>>[1]  ${program}:3: h:{x}`);
      await s.reportStopped("breakpoint");
      typedInto(move, "'type", "exception");
      await s.runTyped("g[]");
      backOut(move, /^\\$/);
      const run = sinon.stub(s, "runStatements").resolves();
      await s.onContinue(response());
      assert.strictEqual(events("stopped")[2].body.reason, "breakpoint");
      assert.strictEqual(driver.stopReason, "breakpoint");
      assert.strictEqual(s.reported.depth, 2);
      sinon.assert.notCalled(run);
      assert.strictEqual(events("terminated").length, 0);
    });

    it("continues a breakpoint nested in a typed call back to the outer stop", async () => {
      const move = stoppedIn(`>>[1]  ${program}:3: h:{x}`);
      await s.reportStopped("breakpoint");
      typedInto(move, "#0");
      sinon.stub(s.stepper, "handleSuspension").callsFake(async () => {
        await s.reportStopped("breakpoint");
        return true;
      });
      await s.runTyped("g[]");
      backOut(move, /^:$/);
      const run = sinon.stub(s, "runStatements").resolves();
      await s.onContinue(response());
      assert.strictEqual(events("stopped").length, 3);
      assert.strictEqual(s.reported.depth, 2);
      assert.deepStrictEqual(s.outerStops, []);
      sinon.assert.notCalled(run);
    });

    it("steps out of a stop nested in a typed call back to the outer stop", async () => {
      const move = stoppedIn(`>>[1]  ${program}:3: h:{x}`);
      await s.reportStopped("breakpoint");
      typedInto(move, "#0");
      sinon.stub(s.stepper, "handleSuspension").callsFake(async () => {
        await s.reportStopped("breakpoint");
        return true;
      });
      await s.runTyped("g[]");
      backOut(move, /^>$/);
      await s.onNext(response());
      const stopped = events("stopped");
      assert.strictEqual(stopped.length, 3);
      assert.strictEqual(stopped[2].body.reason, "breakpoint");
      assert.strictEqual(s.reported.depth, 2);
    });

    it("goes back to the outer stop when the console leaves a nested one", async () => {
      const move = stoppedIn(`>>[1]  ${program}:3: h:{x}`);
      await s.reportStopped("breakpoint");
      typedInto(move, "'type", "exception");
      await s.runTyped("g[]");
      backOut(move, /^\\$/);
      await s.onEvaluate(response(), { expression: "\\", context: "repl" });
      assert.strictEqual(events("stopped")[2].body.reason, "breakpoint");
      assert.strictEqual(s.reported.depth, 2);
    });

    it("restores the error of the outer stop once a nested error is aborted", async () => {
      const move = stoppedIn(`>>[1]  ${program}:3: h:{x}`);
      driver.stopReason = "exception";
      driver.errorMessage = "type";
      await s.reportStopped("exception");
      driver.on2(/^g\[\]$/, () => {
        driver.promptDepth = 3;
        driver.errorMessage = "oops";
        move(
          `>>[3]  ${program}:5: g:{x}\n  [2]  g[]\n  [1]  ${program}:3: h:{x}`,
        );
        return "'oops";
      });
      await s.runTyped("g[]");
      backOut(move, /^\\$/);
      await s.runTyped("\\");
      assert.strictEqual(driver.stopReason, "exception");
      assert.strictEqual(driver.errorMessage, "type");
      assert.strictEqual(events("stopped").at(-1).body.reason, "exception");
    });

    it("debugs a call typed at a top-level pause, then pauses there again", async () => {
      s.statements = [stmt];
      s.reportTopLevelStopped(stmt);
      driver.on2(/^f 1$/, () => {
        driver.promptDepth = 2;
        driver.stopReason = "breakpoint";
        return "#0";
      });
      driver.on2(/^\.Q\.bt\[\]$/, `>>[1]  ${program}:1: f:{x}\n  [0]  f 1`);
      sinon.stub(s.stepper, "handleSuspension").callsFake(async () => {
        await s.reportStopped("breakpoint");
        return true;
      });
      await s.runTyped("f 1");
      assert.strictEqual(s.topLevelPaused, undefined);
      assert.strictEqual(events("stopped").length, 2);

      driver.on2(/^:$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      await s.runTyped(":");
      assert.strictEqual(events("stopped").length, 3);
      assert.strictEqual(events("stopped")[2].body.reason, "breakpoint");
      assert.strictEqual(s.topLevelPaused, stmt);
      assert.strictEqual(s.adhoc, undefined);
      assert.strictEqual(s.stmtIndex, 0);
      sinon.assert.calledTwice(focus);
    });

    it("goes back to the top-level pause when an exception in a typed call is continued", async () => {
      s.statements = [stmt];
      s.reportTopLevelStopped(stmt);
      driver.on2(/^f 1$/, () => {
        driver.promptDepth = 2;
        driver.stopReason = "exception";
        return "'type";
      });
      driver.on2(/^\.Q\.bt\[\]$/, `>>[1]  ${program}:1: f:{x}\n  [0]  f 1`);
      await s.runTyped("f 1");
      assert.strictEqual(events("stopped")[1].body.reason, "exception");

      driver.on2(/^\\$/, () => {
        driver.promptDepth = 1;
        return "";
      });
      await s.resume();
      assert.strictEqual(events("stopped").length, 3);
      assert.strictEqual(s.topLevelPaused, stmt);
      assert.strictEqual(events("terminated").length, 0);
    });

    it("takes typed lines from q only while it runs", async () => {
      s.driver = undefined;
      sinon.stub(debugTerminal, "getOrCreateDebugTerminal").returns({
        process: driver as any,
        terminal: { show } as any,
        ready: Promise.resolve(),
        cwd: "/w",
        executable: "q",
      });
      await s.onLaunch(response(), { program });
      assert.strictEqual((driver as any).inputHandler, s.onInput);
      await s.release();
      assert.strictEqual((driver as any).inputHandler, undefined);
    });

    it("leaves a newer session's input handler alone when released", async () => {
      const other = sinon.stub();
      (driver as any).inputHandler = other;
      await s.release();
      assert.strictEqual((driver as any).inputHandler, other);
    });
  });
});
