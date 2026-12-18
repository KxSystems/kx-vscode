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
import proxyquire from "proxyquire";
import * as sinon from "sinon";
import * as vscode from "vscode";

import { FIXTURES, qAvailable } from "./dapClient";
import { loadQProcess } from "./fakeChild";
import * as setupCommand from "../../../src/commands/setupCommand";
import {
  DebugTerminal,
  getOrCreateDebugTerminal,
  killDebugTerminal,
} from "../../../src/debugger/debugTerminal";
import * as core from "../../../src/utils/core";
import * as replPath from "../../../src/utils/replPath";

const ENTER = "\r";
const BACKSPACE = "\x7f";
const CTRL_C = "\x03";
const ESC = "\x1b";

describe("DebugPty", function () {
  this.timeout(30000);

  let session: DebugTerminal;
  let pty: vscode.Pseudoterminal;
  let output: string;
  let listener: vscode.Disposable;

  async function waitForOutput(substring: string, timeoutMs = 10000) {
    const start = Date.now();
    while (!output.includes(substring)) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(
          `timed out waiting for terminal output to include ${JSON.stringify(
            substring,
          )}; got ${JSON.stringify(output)}`,
        );
      }
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  before(function () {
    if (!qAvailable()) this.skip();
  });

  beforeEach(async () => {
    killDebugTerminal();
    session = getOrCreateDebugTerminal(FIXTURES);
    pty = (session.terminal.creationOptions as vscode.ExtensionTerminalOptions)
      .pty;
    output = "";
    listener = pty.onDidWrite((data) => {
      output += data;
    });
    await session.ready;
    await waitForOutput("q)");
  });

  afterEach(async () => {
    sinon.restore();
    listener.dispose();
    const exit = session.process.exited
      ? Promise.resolve()
      : new Promise<void>((resolve) =>
          session.process.once("exit", () => resolve()),
        );
    killDebugTerminal();
    await exit;
  });

  it("echoes typed input locally and sends the completed line to q", async () => {
    pty.handleInput("1+1" + ENTER);
    await waitForOutput("1+1");
    await waitForOutput("2");
  });

  it("backspace erases the last echoed character before it's sent", async () => {
    pty.handleInput("a:12" + BACKSPACE);
    await waitForOutput("a:12\b \b");
    pty.handleInput(ENTER);

    pty.handleInput("a" + ENTER);
    await waitForOutput("1\r\n");
  });

  it("treats a CRLF paste as one line ending, not a line plus an empty line", () => {
    const sent: string[] = [];
    sinon.stub(session.process, "sendCommand").callsFake((cmd: string) => {
      sent.push(cmd);
      return Promise.resolve({
        output: "",
        depth: 1,
        namespace: "",
        errored: false,
      });
    });

    pty.handleInput("a:1\r\nb:2\r\n");
    assert.deepStrictEqual(sent, ["a:1", "b:2"]);
  });

  it("drops a multi-byte escape sequence without echoing it", async () => {
    pty.handleInput("x");
    await waitForOutput("x");
    const before = output;

    pty.handleInput(ESC + "[A");
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(output, before);
  });

  it("Ctrl+C interrupts without killing the underlying q process", async () => {
    pty.handleInput('system"sleep 20"' + ENTER);
    await new Promise((r) => setTimeout(r, 200));
    pty.handleInput(CTRL_C);
    const start = Date.now();
    while (session.process.busy) {
      if (Date.now() - start > 5000) throw new Error("still busy");
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.strictEqual(session.process.exited, false);
    assert.ok(Date.now() - start < 5000);

    pty.handleInput("21+21" + ENTER);
    await waitForOutput("42");
  });

  it("Ctrl+C at a suspended prompt leaves q answering", async () => {
    pty.handleInput("{x+1}`a" + ENTER);
    await waitForOutput("'type");
    while (session.process.busy) await new Promise((r) => setTimeout(r, 25));
    assert.strictEqual(session.process.suspended, true);
    pty.handleInput(CTRL_C);
    await new Promise((r) => setTimeout(r, 200));
    const result = await session.process.sendCommand("20+22", false);
    assert.strictEqual(result.output, "42");
    await session.process.sendCommand("\\", false);
  });

  it("feeds a line typed mid-execution straight to a blocked read0, instead of deadlocking behind it", async () => {
    pty.handleInput("x:read0 0" + ENTER);
    await new Promise((r) => setTimeout(r, 200));
    assert.strictEqual(session.process.busy, true);

    pty.handleInput("hello world" + ENTER);
    const start = Date.now();
    while (session.process.busy) {
      if (Date.now() - start > 5000) {
        throw new Error("still busy - read0 was never unblocked");
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    pty.handleInput("show x" + ENTER);
    await waitForOutput('"hello world"');
  });

  it("runs a line typed during a long command after it, keeping q in step", async () => {
    pty.handleInput('system"sleep 1"; -1 "done";' + ENTER);
    await new Promise((r) => setTimeout(r, 300));
    pty.handleInput("1+1" + ENTER);
    await waitForOutput("done");
    await waitForOutput("2\r\n");
    const result = await session.process.sendCommand("30+30", false);
    assert.strictEqual(result.output, "60");
  });
});

describe("DebugTerminal without q", () => {
  let loaded: ReturnType<typeof loadQProcess>;
  let terminalModule: typeof import("../../../src/debugger/debugTerminal");
  let environment: sinon.SinonStub;
  let showSetupError: sinon.SinonStub;
  let created: vscode.ExtensionTerminalOptions[];
  let written: string;
  let closed: number[];

  function open(cwd = "/work", executable?: string) {
    const session = terminalModule.getOrCreateDebugTerminal(cwd, executable);
    const options = created[created.length - 1];
    return { session, pty: options.pty, child: loaded.children.at(-1)! };
  }

  function listen(pty: vscode.Pseudoterminal) {
    pty.onDidWrite((text) => (written += text));
    pty.onDidClose!((code) => closed.push(code as number));
  }

  beforeEach(() => {
    loaded = loadQProcess();
    created = [];
    written = "";
    closed = [];
    environment = sinon.stub(core, "getEnvironment").returns({
      qBinPath: "/q/bin/q",
      qBinKdbX: "true",
      QHOME: "/q",
    });
    sinon.stub(replPath, "moduleSearchPath").returns("/mods");
    showSetupError = sinon.stub(setupCommand, "showSetupError").resolves();
    sinon.stub(vscode.window, "createTerminal").callsFake(((
      options: vscode.ExtensionTerminalOptions,
    ) => {
      created.push(options);
      return { show() {}, dispose() {} } as unknown as vscode.Terminal;
    }) as never);
    terminalModule = proxyquire.noPreserveCache()(
      "../../../src/debugger/debugTerminal",
      { "./qProcess": loaded.module },
    );
  });

  afterEach(() => {
    terminalModule.killDebugTerminal();
    sinon.restore();
  });

  it("refuses to start without a q and offers the setup", () => {
    environment.returns({ qBinPath: "", qBinKdbX: "" });
    assert.throws(
      () => terminalModule.getOrCreateDebugTerminal("/work"),
      /no q was found/,
    );
    sinon.assert.calledOnce(showSetupError);
    assert.strictEqual(loaded.spawn.callCount, 0);
  });

  it("starts q in a transient q Debug terminal with the module search path", () => {
    const { session } = open();
    assert.strictEqual(created[0].name, "q Debug (work)");
    assert.strictEqual(created[0].isTransient, true);
    assert.strictEqual(session.cwd, "/work");
    assert.strictEqual(session.executable, "/q/bin/q");
    const [command, options] = loaded.spawn.firstCall.args;
    assert.ok(command.includes("'/q/bin/q'"));
    assert.strictEqual(options.cwd, "/work");
    assert.strictEqual(options.env.QPATH, "/mods");
    assert.strictEqual(options.env.qBinPath, undefined);
  });

  it("leaves the module search path alone for a q that is not KDB-X", () => {
    environment.returns({ qBinPath: "/q/bin/q", qBinKdbX: "", QPATH: "/x" });
    open();
    assert.strictEqual(loaded.spawn.firstCall.args[1].env.QPATH, "/x");
  });

  it("prefers the executable the launch names", () => {
    const { session } = open("/work", "/other/q");
    assert.strictEqual(session.executable, "/other/q");
  });

  it("reuses the running session for the same folder and q", () => {
    const first = open().session;
    const second = open().session;
    assert.strictEqual(first, second);
    assert.strictEqual(loaded.spawn.callCount, 1);
  });

  it("keeps a separate session for each folder", () => {
    const first = open();
    const second = open("/elsewhere");
    assert.notStrictEqual(first.session, second.session);
    assert.deepStrictEqual(first.child.signals, []);
    assert.strictEqual(created[1].name, "q Debug (elsewhere)");
    assert.strictEqual(open().session, first.session);
    assert.strictEqual(open("/elsewhere").session, second.session);
    assert.strictEqual(loaded.spawn.callCount, 2);
  });

  it("replaces the session for the same folder when the q changes", () => {
    const first = open();
    const second = open("/work", "/other/q");
    assert.notStrictEqual(first.session, second.session);
    assert.deepStrictEqual(first.child.signals, ["SIGTERM"]);
  });

  it("names the terminal after the full path for a root folder", () => {
    open("/");
    assert.strictEqual(created[0].name, "q Debug (/)");
  });

  it("runs workspace files in their workspace folder", () => {
    const folder = { uri: vscode.Uri.file("/ws"), name: "ws", index: 0 };
    const lookup = sinon
      .stub(vscode.workspace, "getWorkspaceFolder")
      .returns(folder);
    assert.strictEqual(
      terminalModule.debugWorkingDirectory("/ws/a/b.q"),
      vscode.Uri.file("/ws").fsPath,
    );
    assert.strictEqual(
      terminalModule.debugWorkingDirectory("/ws/a/b.q", "/given"),
      "/given",
    );
    lookup.returns(undefined);
    assert.strictEqual(
      terminalModule.debugWorkingDirectory("/out/a/b.q"),
      "/out/a",
    );
    assert.strictEqual(terminalModule.debugWorkingDirectory("b.q"), ".");
  });

  it("starts a new session once q has exited", () => {
    const first = open();
    first.child.emit("exit", 0);
    const second = open();
    assert.notStrictEqual(first.session, second.session);
  });

  it("forgets every session when killed", () => {
    const first = open();
    const other = open("/elsewhere");
    terminalModule.killDebugTerminal();
    assert.deepStrictEqual(first.child.signals, ["SIGTERM"]);
    assert.deepStrictEqual(other.child.signals, ["SIGTERM"]);
    assert.notStrictEqual(open().session, first.session);
  });

  it("holds output until the terminal opens, then writes it with CRLF", () => {
    const { pty, child } = open();
    listen(pty);
    child.out("hello\nq)");
    assert.strictEqual(written, "");
    pty.open(undefined);
    assert.strictEqual(written, "hello\r\nq)");
    child.out("a\r\nb\n");
    assert.strictEqual(written, "hello\r\nq)a\r\nb\r\n");
  });

  it("closes the terminal with the exit code of q, and kills q when closed", () => {
    const { pty, child } = open();
    listen(pty);
    pty.close();
    assert.deepStrictEqual(child.signals, ["SIGTERM"]);
    child.emit("exit", 2);
    assert.deepStrictEqual(closed, [2]);
  });

  it("echoes typed characters and sends the line on Enter", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open(undefined);
    child.out("q)");
    await session.ready;
    pty.handleInput!("1+1\r");
    assert.strictEqual(written, "q)1+1\r\n");
    assert.deepStrictEqual(child.lines, ["1+1"]);
  });

  it("erases with backspace, but not past the start of the line", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open(undefined);
    child.out("q)");
    await session.ready;
    pty.handleInput!("ab\x7f\x7f\x7f\n");
    assert.strictEqual(written, "q)ab\b \b\b \b\r\n");
    assert.deepStrictEqual(child.lines, [""]);
  });

  it("treats CRLF as a single line ending", async () => {
    const { session, pty, child } = open();
    listen(pty);
    child.out("q)");
    await session.ready;
    pty.handleInput!("a\r\n");
    child.out("q)");
    await new Promise((r) => setImmediate(r));
    pty.handleInput!("b\r\n");
    assert.deepStrictEqual(child.lines, ["a", "b"]);
  });

  it("feeds a line straight to q while a command is running", async () => {
    const { session, pty, child } = open();
    child.out("q)");
    await session.ready;
    void session.process.sendCommand("read0 0").catch(() => undefined);
    pty.handleInput!("typed\r");
    assert.deepStrictEqual(child.stdin.written, ["read0 0\n", "typed\n"]);
  });

  it("interrupts what q is running on Ctrl+C and drops escape sequences", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open(undefined);
    child.out("q)");
    await session.ready;
    void session.process.sendCommand("f[]", false);
    pty.handleInput!("\x03");
    pty.handleInput!("\x1b[A");
    assert.deepStrictEqual(child.signals, ["SIGINT"]);
    assert.strictEqual(written, "q)");
  });

  it("drops the typed line on Ctrl+C at an idle prompt instead of interrupting q", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open(undefined);
    child.out("q)");
    await session.ready;
    const stopped = session.process.sendCommand("f[]", false);
    child.out("'type\nq.foo))");
    await stopped;
    written = "";
    pty.handleInput!("1+");
    pty.handleInput!("\x03");
    assert.deepStrictEqual(child.signals, []);
    assert.strictEqual(written, "1+^C\r\nq.foo))");
    pty.handleInput!("2\r");
    assert.deepStrictEqual(child.lines.slice(-1), ["2"]);
  });

  it("shows the prompt q stopped at on its own line, and only once", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open(undefined);
    child.out("q)");
    await session.ready;
    const stopped = session.process.sendCommand("f[]", false);
    child.out("#1\n>>[1]  /w/a.q:2: f:{x}\n                 ^\nq.foo))");
    await stopped;
    session.process.showPrompt();
    session.process.showPrompt();
    assert.strictEqual(written, "q)\r\nq.foo))");
  });

  it("starts output after a shown prompt on a new line", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open(undefined);
    child.out("q)");
    await session.ready;
    session.process.emit("data", "\n");
    session.process.showPrompt();
    session.process.emit("data", "hello\n");
    session.process.showPrompt();
    session.process.emit("data", "\nworld\n");
    assert.strictEqual(written, "q)\r\nq)\r\nhello\r\nq)\r\nworld\r\n");
  });

  it("does not repeat a prompt q has printed", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open(undefined);
    child.out("q)");
    await session.ready;
    pty.handleInput!("g[]\r");
    child.out("#1\nq))");
    await new Promise((r) => setImmediate(r));
    written = "";
    session.process.showPrompt();
    assert.strictEqual(written, "");
  });

  it("redraws a line typed before a stop after the prompt", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open({ columns: 80, rows: 24 });
    child.out("q)");
    await session.ready;
    session.process.emit("data", "\nout\n");
    pty.handleInput!("ab");
    const stopped = session.process.sendCommand("f[]", false);
    child.out("#1\nq))");
    await stopped;
    written = "";
    session.process.showPrompt();
    assert.strictEqual(written, "\r\x1b[Kq))ab");
    pty.handleInput!("\r");
    assert.deepStrictEqual(child.lines.slice(-1), ["ab"]);
  });

  it("draws a line typed before a stop on a new row while the terminal size is unknown", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open(undefined);
    child.out("q)");
    await session.ready;
    session.process.emit("data", "\nout\n");
    pty.handleInput!("abcdefghijklmnopqrstuvwxy");
    const stopped = session.process.sendCommand("f[]", false);
    child.out("#1\nq))");
    await stopped;
    written = "";
    session.process.showPrompt();
    assert.strictEqual(written, "\r\nq))abcdefghijklmnopqrstuvwxy");
  });

  it("counts a full-width character as two columns when erasing a wrapped line", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open({ columns: 10, rows: 24 });
    child.out("q)");
    await session.ready;
    session.process.emit("data", "\nout\n");
    pty.handleInput!("\u4e2d\u6587\u4e2d\u6587\u4e2d\u6587");
    const stopped = session.process.sendCommand("f[]", false);
    child.out("#1\nq))");
    await stopped;
    written = "";
    session.process.showPrompt();
    assert.strictEqual(
      written,
      "\r\x1b[1A\x1b[Jq))\u4e2d\u6587\u4e2d\u6587\u4e2d\u6587",
    );
  });

  it("erases every row of a typed line that wrapped before redrawing it", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open(undefined);
    pty.setDimensions!({ columns: 10, rows: 24 });
    child.out("q)");
    await session.ready;
    session.process.emit("data", "\nout\n");
    pty.handleInput!("abcdefghijklmnopqrstuvwxy");
    const stopped = session.process.sendCommand("f[]", false);
    child.out("#1\nq))");
    await stopped;
    written = "";
    session.process.showPrompt();
    assert.strictEqual(written, "\r\x1b[2A\x1b[Jq))abcdefghijklmnopqrstuvwxy");
  });

  it("adds a line typed while q ran after the prompt q has printed", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open(undefined);
    child.out("q)");
    await session.ready;
    const stopped = session.process.sendCommand("f[]", false);
    child.out("#1\nq))");
    await stopped;
    session.process.showPrompt();
    pty.handleInput!(":\r");
    pty.handleInput!("ab");
    child.out("\nq))");
    await new Promise((r) => setImmediate(r));
    written = "";
    session.process.showPrompt();
    assert.strictEqual(written, "ab");
    pty.handleInput!("\r");
    assert.deepStrictEqual(child.lines.slice(-1), ["ab"]);
  });

  it("erases a wide character with a single backspace", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open(undefined);
    child.out("q)");
    await session.ready;
    pty.handleInput!("a\u{1F600}\x7f\r");
    assert.strictEqual(written, "q)a\u{1F600}\b\b  \b\b\r\n");
    assert.deepStrictEqual(child.lines, ["a"]);
  });

  it("erases a full-width character with a single backspace", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open(undefined);
    child.out("q)");
    await session.ready;
    pty.handleInput!("a\u4e2d\x7f\r");
    assert.strictEqual(written, "q)a\u4e2d\b\b  \b\b\r\n");
    assert.deepStrictEqual(child.lines, ["a"]);
  });

  it("holds a prompt shown before the terminal opens", async () => {
    const { session, pty, child } = open();
    listen(pty);
    child.out("q)");
    await session.ready;
    session.process.emit("data", "\n");
    session.process.showPrompt();
    assert.strictEqual(written, "");
    pty.open(undefined);
    assert.strictEqual(written, "q)\r\nq)");
  });

  it("hands every typed line to the input handler first, busy or not", async () => {
    const { session, pty, child } = open();
    listen(pty);
    pty.open(undefined);
    child.out("q)");
    await session.ready;
    const handler = sinon.stub().resolves();
    session.process.inputHandler = handler;
    pty.handleInput!("x:1\r");
    void session.process.sendCommand("f[]", false).catch(() => undefined);
    pty.handleInput!("y:2\r");
    assert.deepStrictEqual(handler.args, [["x:1"], ["y:2"]]);
    assert.deepStrictEqual(child.lines, ["f[]"]);
  });

  function stackItems() {
    let changed: ((item: unknown) => void) | undefined;
    const dispose = sinon.spy();
    sinon.stub(vscode.debug, "onDidChangeActiveStackItem").callsFake(((
      listener: (item: unknown) => void,
    ) => {
      changed = listener;
      return { dispose };
    }) as never);
    const frameOf = (type: string) =>
      Object.assign(Object.create(vscode.DebugStackFrame.prototype), {
        session: { type },
        threadId: 1,
        frameId: 3,
      });
    return { change: (item: unknown) => changed!(item), dispose, frameOf };
  }

  it("focuses the terminal once the debugger has shown where it stopped", () => {
    const { change, dispose, frameOf } = stackItems();
    const terminal = { show: sinon.spy() } as unknown as vscode.Terminal;
    terminalModule.focusAfterStop(terminal);
    sinon.assert.notCalled(terminal.show as sinon.SinonSpy);
    change(frameOf("q"));
    change(frameOf("q"));
    sinon.assert.calledOnceWithExactly(terminal.show as sinon.SinonSpy, false);
    sinon.assert.calledOnce(dispose);
  });

  it("waits for a frame of a q session, not any change of stack item", () => {
    const { change, frameOf } = stackItems();
    const terminal = { show: sinon.spy() } as unknown as vscode.Terminal;
    terminalModule.focusAfterStop(terminal);
    change(undefined);
    change({ session: { type: "q" }, threadId: 1 });
    change(frameOf("node"));
    sinon.assert.notCalled(terminal.show as sinon.SinonSpy);
    change(frameOf("q"));
    sinon.assert.calledOnce(terminal.show as sinon.SinonSpy);
  });

  it("stops waiting to focus the terminal once disposed", () => {
    const clock = sinon.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout"],
    });
    try {
      const { change, dispose, frameOf } = stackItems();
      const terminal = { show: sinon.spy() } as unknown as vscode.Terminal;
      terminalModule.focusAfterStop(terminal).dispose();
      sinon.assert.calledOnce(dispose);
      change(frameOf("q"));
      clock.tick(2000);
      sinon.assert.notCalled(terminal.show as sinon.SinonSpy);
    } finally {
      clock.restore();
    }
  });

  it("focuses the terminal anyway when the debugger shows no frame", () => {
    const clock = sinon.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout"],
    });
    try {
      const terminal = { show: sinon.spy() } as unknown as vscode.Terminal;
      terminalModule.focusAfterStop(terminal);
      clock.tick(1999);
      sinon.assert.notCalled(terminal.show as sinon.SinonSpy);
      clock.tick(1);
      sinon.assert.calledOnceWithExactly(
        terminal.show as sinon.SinonSpy,
        false,
      );
    } finally {
      clock.restore();
    }
  });

  it("ignores input once q has exited", () => {
    const { pty, child } = open();
    listen(pty);
    pty.open(undefined);
    child.emit("exit", 0);
    pty.handleInput!("x\r");
    assert.strictEqual(written, "");
    assert.deepStrictEqual(child.stdin.written, []);
  });
});
