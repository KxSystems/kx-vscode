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

import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";

import { activate, keepSettings, scratch, settle, until } from "./utils";
import * as prompt from "./utils/prompt";

const KX = path.join(os.homedir(), ".kx");
const Q = path.join(KX, "bin", "q");
const files = scratch("debugger");

const MAIN = ["f:{[x]", "  y:x+1;", "  y*2}", "a:f 3", "b:a+1", ""].join("\n");
const ERROR = ["g:{[x] x+`a}", "g 1", ""].join("\n");

interface Message {
  type: string;
  command?: string;
  event?: string;
  success?: boolean;
  arguments?: any;
  body?: any;
}

interface Frame {
  id: number;
  name: string;
  line: number;
  source?: { path?: string };
}

interface Variable {
  name: string;
  value: string;
  evaluateName?: string;
}

const sent: Message[] = [];
const received: Message[] = [];

const events = (name: string, from = 0) =>
  sent.slice(from).filter((message) => message.event === name);

const session = () => {
  const active = vscode.debug.activeDebugSession;
  assert.ok(active, "no debug session is running");
  return active;
};

async function stopped(from: number) {
  await until(() => events("stopped", from).length > 0, "the debugger to stop");
  return events("stopped", from)[0].body;
}

async function ended(from: number) {
  await until(
    () => events("terminated", from).length > 0,
    "the debug session to end",
  );
}

async function frames(): Promise<Frame[]> {
  const trace = await session().customRequest("stackTrace", { threadId: 1 });
  return trace.stackFrames;
}

async function locals(frame: Frame): Promise<Variable[]> {
  const { scopes } = await session().customRequest("scopes", {
    frameId: frame.id,
  });
  const { variables } = await session().customRequest("variables", {
    variablesReference: scopes[0].variablesReference,
  });
  return variables;
}

const valueOf = (variables: Variable[], name: string) =>
  variables.find((variable) => variable.name === name)?.value;

const at = (name: string, line: number) =>
  new vscode.SourceBreakpoint(
    new vscode.Location(files.uri(name), new vscode.Position(line - 1, 0)),
  );

async function debug(name: string) {
  const from = sent.length;
  await vscode.commands.executeCommand("kdb.debugFile", files.uri(name));
  return from;
}

async function stop() {
  if (vscode.debug.activeDebugSession) {
    await vscode.debug.stopDebugging();
  }
  await until(
    () => !vscode.debug.activeDebugSession,
    "the debug session to go away",
  );
}

async function focused() {
  await until(
    () =>
      vscode.debug.activeStackItem instanceof vscode.DebugStackFrame &&
      vscode.debug.activeStackItem.session.id === session().id,
    "the debugger to focus the frame it stopped in",
  );
}

async function step(command: string) {
  await focused();
  const from = sent.length;
  await vscode.commands.executeCommand(command);
  return stopped(from);
}

describe("Debugging q", function () {
  let restore: (() => Promise<void>) | undefined;
  let tracker: vscode.Disposable | undefined;

  before(async function () {
    if (
      process.platform === "win32" ||
      !fs.existsSync(Q) ||
      !fs.readdirSync(KX).some((name) => name.endsWith(".lic"))
    ) {
      this.skip();
    }
    await activate();
    restore = keepSettings();
    files.clear();
    files.write("main.q", MAIN);
    files.write("error.q", ERROR);
    await vscode.workspace
      .getConfiguration("kdb")
      .update(
        "qHomeDirectoryWorkspace",
        KX,
        vscode.ConfigurationTarget.Workspace,
      );
    await until(
      () =>
        vscode.workspace
          .getConfiguration("kdb")
          .get("qHomeDirectoryWorkspace") === KX,
      "q home to point at KDB-X",
    );
    tracker = vscode.debug.registerDebugAdapterTrackerFactory("q", {
      createDebugAdapterTracker: () => ({
        onDidSendMessage: (message: Message) => sent.push(message),
        onWillReceiveMessage: (message: Message) => received.push(message),
      }),
    });
  });

  beforeEach(() => prompt.clear());

  afterEach(async () => {
    await stop();
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
  });

  after(async () => {
    if (!restore) {
      return;
    }
    tracker?.dispose();
    prompt.clear();
    for (const terminal of vscode.window.terminals) {
      if (terminal.name.startsWith("q Debug")) {
        terminal.dispose();
      }
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    files.clear();
    await restore();
  });

  describe("a breakpoint", () => {
    it("stops inside the function it is set in, with its arguments", async () => {
      vscode.debug.addBreakpoints([at("main.q", 2)]);

      const reason = await stopped(await debug("main.q"));

      assert.strictEqual(reason.reason, "breakpoint");
      assert.strictEqual(session().name, "q: Debug File");
      const [top] = await frames();
      assert.strictEqual(top.line, 2);
      assert.strictEqual(top.source?.path, files.uri("main.q").fsPath);
      assert.strictEqual(valueOf(await locals(top), "x"), "3");
      assert.ok(
        vscode.window.terminals.some((terminal) =>
          terminal.name.startsWith("q Debug"),
        ),
        "the q Debug terminal is not open",
      );
    });

    it("is refused on a line that holds no statement", async () => {
      vscode.debug.addBreakpoints([at("main.q", 6), at("main.q", 4)]);

      await stopped(await debug("main.q"));

      const reply = sent
        .filter(
          (message) =>
            message.type === "response" && message.command === "setBreakpoints",
        )
        .at(-1);
      assert.deepStrictEqual(
        reply?.body.breakpoints.map(
          (breakpoint: {
            line: number;
            verified: boolean;
            message?: string;
          }) => [breakpoint.line, breakpoint.verified, breakpoint.message],
        ),
        [
          [4, true, undefined],
          [
            6,
            false,
            "Breakpoint must be inside a function or on a top-level statement.",
          ],
        ],
      );
    });

    it("evaluates an expression in the frame it stopped in", async () => {
      vscode.debug.addBreakpoints([at("main.q", 2)]);
      await stopped(await debug("main.q"));
      const [top] = await frames();

      const reply = await session().customRequest("evaluate", {
        expression: "x+10",
        frameId: top.id,
        context: "repl",
      });

      assert.strictEqual(reply.result, "13");
    });
  });

  describe("stepping", () => {
    beforeEach(async () => {
      vscode.debug.addBreakpoints([at("main.q", 2)]);
      await stopped(await debug("main.q"));
    });

    it("steps over to the next line of the function", async () => {
      await step("workbench.action.debug.stepOver");

      const [top] = await frames();
      assert.strictEqual(top.line, 3);
      assert.strictEqual(valueOf(await locals(top), "y"), "4");
    });

    it("steps out of the function back to the line that called it", async () => {
      await step("workbench.action.debug.stepOut");

      const [top, ...rest] = await frames();
      assert.strictEqual(rest.length, 0);
      assert.ok([4, 5].includes(top.line), `stopped at line ${top.line}`);
    });

    it("runs to the end of the program on continue", async () => {
      await focused();
      const from = sent.length;

      await vscode.commands.executeCommand("workbench.action.debug.continue");

      await ended(from);
    });
  });

  describe("an uncaught error", () => {
    it("stops where it is signalled and says what it was", async () => {
      const reason = await stopped(await debug("error.q"));

      assert.strictEqual(reason.reason, "exception");
      const [top] = await frames();
      assert.strictEqual(top.line, 1);
      const info = await session().customRequest("exceptionInfo", {
        threadId: 1,
      });
      assert.strictEqual(info.breakMode, "unhandled");
      assert.match(info.details.stackTrace, /^'type/);
    });
  });

  describe("debugging again while a session runs", () => {
    beforeEach(async () => {
      vscode.debug.addBreakpoints([at("main.q", 2)]);
      await stopped(await debug("main.q"));
    });

    it("restarts the same program once asked to", async () => {
      const first = session().id;
      prompt.answer("main.q is being debugged. Restart it?", "Restart");

      const from = await debug("main.q");

      await stopped(from);
      assert.notStrictEqual(session().id, first);
      assert.strictEqual(prompt.raised("Restart it?")[0].kind, "warning");
    });

    it("keeps the running session when switching programs is turned down", async () => {
      const first = session().id;
      prompt.answer("Stop it and debug error.q instead?", "Cancel");

      await debug("error.q");
      await settle();

      assert.strictEqual(session().id, first);
      assert.strictEqual((await frames())[0].line, 2);
    });

    it("debugs the other program once the running one may be stopped", async () => {
      prompt.answer("Stop it and debug error.q instead?", "Stop and Debug");

      const from = await debug("error.q");

      assert.strictEqual((await stopped(from)).reason, "exception");
      assert.strictEqual(
        session().configuration.program,
        files.uri("error.q").fsPath,
      );
    });
  });

  describe("lines typed in the q Debug terminal", () => {
    const terminal = () => {
      const found = vscode.window.terminals.find((candidate) =>
        candidate.name.startsWith("q Debug"),
      );
      assert.ok(found, "the q Debug terminal is not open");
      return found;
    };

    async function typed(line: string, answer: string) {
      await focused();
      const from = sent.length;
      terminal().sendText(line);
      await until(
        () => events(answer, from).length > 0,
        `the debugger to answer ${line} with ${answer}`,
      );
      return from;
    }

    it("follows a step typed in the terminal", async () => {
      vscode.debug.addBreakpoints([at("main.q", 3)]);
      await stopped(await debug("main.q"));

      const from = await typed(">", "stopped");

      assert.strictEqual(events("continued", from).length, 1);
      assert.strictEqual(events("stopped", from)[0].body.reason, "step");
      const [top] = await frames();
      assert.strictEqual(top.line, 3);
    });

    it("keeps the stop through a mistyped name, and runs on from it", async () => {
      vscode.debug.addBreakpoints([at("main.q", 2), at("main.q", 5)]);
      await stopped(await debug("main.q"));
      await typed("nosuchname", "invalidated");
      const from = sent.length;

      await vscode.commands.executeCommand("workbench.action.debug.continue");

      assert.strictEqual((await stopped(from)).reason, "breakpoint");
      assert.strictEqual((await frames())[0].line, 5);
    });

    it("shows the locals of the frame it stopped in after moving up a frame", async () => {
      vscode.debug.addBreakpoints([at("main.q", 2)]);
      await stopped(await debug("main.q"));

      await typed("`", "invalidated");

      const [top] = await frames();
      assert.strictEqual(valueOf(await locals(top), "x"), "3");
    });

    it("debugs a call typed at a top-level pause, then pauses there again", async () => {
      vscode.debug.addBreakpoints([at("main.q", 4), at("main.q", 2)]);
      await stopped(await debug("main.q"));
      assert.strictEqual((await frames())[0].line, 4);

      await typed("f 10", "stopped");
      const [inCall] = await frames();
      assert.strictEqual(inCall.line, 2);
      assert.strictEqual(valueOf(await locals(inCall), "x"), "10");
      await focused();
      const from = sent.length;
      await vscode.commands.executeCommand("workbench.action.debug.continue");

      await stopped(from);
      const [back] = await frames();
      assert.strictEqual(back.name, "<top level>");
      assert.strictEqual(back.line, 4);
    });

    it("ends the session when the terminal aborts the stop", async () => {
      vscode.debug.addBreakpoints([at("main.q", 3)]);
      await stopped(await debug("main.q"));

      const from = await typed("\\", "terminated");

      assert.strictEqual(events("continued", from).length, 1);
      assert.strictEqual(events("stopped", from).length, 0);
    });
  });

  describe("Show Value in Console", () => {
    it("evaluates the variable in full for the console", async () => {
      vscode.debug.addBreakpoints([at("main.q", 3)]);
      await stopped(await debug("main.q"));
      const [top] = await frames();
      const y = (await locals(top)).find((variable) => variable.name === "y");
      assert.ok(y, "y is not among the locals");
      const from = received.length;

      await vscode.commands.executeCommand("kdb.debug.showValue", {
        sessionId: session().id,
        variable: y,
      });

      const asked = received
        .slice(from)
        .find((message) => message.command === "evaluate");
      assert.strictEqual(asked?.arguments.expression, y.evaluateName ?? "y");
      assert.strictEqual(asked?.arguments.context, "clipboard");
    });
  });
});
