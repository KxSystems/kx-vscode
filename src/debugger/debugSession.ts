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

import {
  DebugSession,
  InitializedEvent,
  StoppedEvent,
  ContinuedEvent,
  InvalidatedEvent,
  TerminatedEvent,
  ExitedEvent,
  OutputEvent,
  Thread,
  StackFrame,
  Scope,
  Source,
  Variable,
} from "@vscode/debugadapter";
import type { DebugProtocol } from "@vscode/debugprotocol";
import { once } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";

import {
  debugWorkingDirectory,
  focusAfterStop,
  getOrCreateDebugTerminal,
} from "./debugTerminal";
import { emitOnNewLine, LiveOutputForwarder } from "./outputForwarder";
import {
  frameDisplayName,
  funcName,
  HEADER_RE,
  isTrapMarker,
  markCurrent,
  parseBacktrace,
  parseCurrentPosition,
  shiftCaret,
  suspendBanner,
  wrapLine,
  type QFrame,
  type QPosition,
} from "./qBacktrace";
import { QProcess, type QCommandResult, type StopReason } from "./qProcess";
import {
  ANON_PREFIX,
  anonKey,
  blankOut,
  CAPTURE,
  dbgCall,
  isConsoleCommand,
  isSafeLookup,
  NAMESPACE_PROBE,
  offsetIn,
  qIdentVector,
  qSymbolVector,
  qText,
  sliceLines,
  trapKeyOf,
  withoutComment,
  type QLambdaTarget,
} from "./qText";
import {
  errorLine,
  isStringArray,
  isValueView,
  lastJson,
  type EvaluateBody,
  type ShownValue,
  type ValueView,
} from "./qValues";
import {
  Stepper,
  type ProgramCounter,
  type StepPosition,
  type StopKind,
} from "./stepping";
import {
  statementAt,
  statementStart,
  StructureClient,
  type ProgramStructure,
  type QStatement,
} from "./structureClient";
import { Traps } from "./traps";

const THREAD_ID = 1;

const VAR_REF_BASE = 1000;

const GLOBALS_VAR_REF = 999;

const VALUE_REF_BASE = 100000;

const MAX_FRAME_MOVES = 128;

const MAX_POPS = 64;

const STOP_GRACE_MS = 2000;

const EXCEPTION_WIDTH = 100;

const RETURN_RE = /^[:']/;

const UNWIND_RE = /^(?:\\$|')/;

interface QLaunchRequestArguments extends DebugProtocol.LaunchRequestArguments {
  program: string;
  cwd?: string;
  qExecutable?: string;

  verboseTrace?: boolean;
}

interface ForwardedResult extends QCommandResult {
  trapped: boolean;
}

interface ReportedStop {
  depth: number;
  reason: StopKind;
  stopReason: StopReason | undefined;
  errorMessage: string | undefined;
  trace: string;
  topLevel?: QStatement;
}

interface TypedBatch {
  command: string;
  errored: boolean;
  continued: boolean;
  forwarded: boolean;
}

function resumes(line: string, exception: boolean): boolean {
  return line === "\\" || RETURN_RE.test(line) || (!exception && line === ">");
}

function movesFrame(line: string): boolean {
  return line === "`" || line === ".";
}

function controls(line: string): boolean {
  return line === "\\" || line === ">" || RETURN_RE.test(line);
}

function unthrown(line: string): string {
  return `${line} not signalled: the call returned on leaving the trap`;
}

function sameStack(a: string, b: string): boolean {
  const unmarked = (trace: string) => trace.replace(/^>>/gm, "  ");
  return unmarked(a) === unmarked(b);
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

class QDebugSession extends DebugSession {
  private static current?: QDebugSession;
  private static releasing?: Promise<void>;

  private driver: QProcess | undefined;
  private terminal: vscode.Terminal | undefined;

  private verboseTrace = false;
  private onExited: ((code: number) => void) | undefined;
  private cancelled = false;
  private released = false;
  private configDone = false;
  private started = false;
  private launched = false;
  private launchArgs: QLaunchRequestArguments | undefined;

  private programPath = "";

  private programCwd = "";

  private statements: QStatement[] = [];
  private stmtIndex = 0;

  private loadedThroughLine = 0;

  private readonly requestedBreakpoints = new Map<string, number[]>();

  private topLevelPaused: QStatement | undefined;

  private static readonly tempDirPrograms = new Map<string, string>();

  private tempDir: string | undefined;
  private tempSeq = 0;

  private readonly tempStatements = new Map<string, QStatement>();

  private currentNamespace = ".";

  private runtimeNamespace = false;

  private currentFrames: QFrame[] = [];

  private qCurrentIndex = 0;

  private qExecIndex = 0;

  private qTypedIndex = 0;

  private consoleFrame: { selected?: number; index: number } | undefined;

  private currentMarker: { line: number; col: number } | undefined;
  private readonly sourceCache = new Map<string, string>();

  private readonly virtualSourceText = new Map<number, string>();
  private readonly virtualSourceRef = new Map<string, number>();
  private nextSourceRef = 1;
  private frameVirtual = new Map<number, { ref: number; line: number }>();

  private lastExceptionMessage: string | undefined;

  private pendingValue = false;

  private valueGeneration = 0;
  private readonly heldValues = new Set<number>();
  private readonly shownValues = new Map<string, ShownValue>();

  private readonly anonAliases = new Map<string, string>();
  private readonly capturedFiles = new Set<string>();
  private anonSeq = 0;
  private stepIntoRoots = false;

  private pendingOp: Promise<unknown> = Promise.resolve();

  private ended = false;

  private reported: ReportedStop | undefined;

  private readonly outerStops: ReportedStop[] = [];

  private adhoc:
    { stmt: QStatement; reason: "breakpoint" | "step" } | undefined;

  private typedStop = false;

  private following: string[] | undefined;

  private focusing: vscode.Disposable | undefined;

  private invalidates = false;

  private readonly onInput = (line: string) => {
    if (this.following) {
      this.following.push(line);
      return Promise.resolve();
    }
    if (!this.reported) return undefined;
    this.following = [];
    return this.settle(async () => {
      try {
        await this.runTyped(line);
      } finally {
        this.sendFollowing();
      }
    });
  };

  private readonly structure: ProgramStructure;

  private readonly traps: Traps;

  private readonly stepper: Stepper;

  public constructor(
    getClient: () => LanguageClient | undefined,
    private readonly debugHelperScript: string,
  ) {
    super();
    this.setDebuggerLinesStartAt1(true);
    this.setDebuggerColumnsStartAt1(false);
    this.structure = new StructureClient(getClient, (file, line, column) =>
      file === this.programPath
        ? this.anonAliases.get(anonKey(line, column))
        : undefined,
    );
    this.traps = new Traps(
      {
        suspended: () => this.driver?.suspended === true,
        programPath: () => this.programPath,
        evaluate: (expr) => this.evaluate(expr),
        evaluateName: (expr) => this.evaluateName(expr),
        frames: () => this.frames(),
      },
      this.structure,
      this.requestedBreakpoints,
    );
    this.stepper = new Stepper(
      {
        driver: () => this.driver,
        topLevelPaused: () => this.topLevelPaused,
        programPath: () => this.programPath,
        position: () => this.position(),
        stepPosition: () => this.stepPosition(),
        programCounter: () => this.programCounter(),
        backtrace: () => this.backtrace(),
        resetFramePointer: () => this.resetFramePointer(),
        mapToProgram: (file) => this.mapToProgram(file),
        programColumn: (pos) => this.programColumn(pos),
        lineOf: (pos) => this.lineOf(pos),
        ensureVirtualSource: (name) => this.ensureVirtualSource(name),
        isBreakpointLine: (file, line) => this.isBreakpointLine(file, line),
        advanceStatement: (stmt, stepInto) =>
          this.advanceStatement(stmt, stepInto),
        pauseAfterStep: () => this.pauseAfterStep(),
        runStatements: () => this.runStatements(),
        reportStopped: (reason) => this.reportStopped(reason),
        reportOuterStop: () => this.reportOuterStop(),
        notify: (message) =>
          this.sendEvent(new OutputEvent(message, "console")),
      },
      this.structure,
      this.traps,
    );
  }

  protected initializeRequest(
    response: DebugProtocol.InitializeResponse,
    args?: DebugProtocol.InitializeRequestArguments,
  ): void {
    this.invalidates = args?.supportsInvalidatedEvent === true;
    response.body = response.body ?? {};
    response.body.supportsConfigurationDoneRequest = true;
    response.body.supportsEvaluateForHovers = true;
    response.body.supportsClipboardContext = true;
    response.body.supportsTerminateRequest = true;

    response.body.supportsExceptionInfoRequest = true;
    response.body.exceptionBreakpointFilters = [
      { filter: "uncaught", label: "Uncaught Errors", default: true },
    ];
    this.sendResponse(response);
    this.sendEvent(new InitializedEvent());
  }

  protected setExceptionBreakPointsRequest(
    response: DebugProtocol.SetExceptionBreakpointsResponse,
  ): void {
    this.sendResponse(response);
  }

  protected setBreakPointsRequest(
    response: DebugProtocol.SetBreakpointsResponse,
    args: DebugProtocol.SetBreakpointsArguments,
  ): void {
    this.respond(response, () => this.onSetBreakPoints(response, args));
  }

  private async onSetBreakPoints(
    response: DebugProtocol.SetBreakpointsResponse,
    args: DebugProtocol.SetBreakpointsArguments,
  ): Promise<void> {
    const file = args.source.path ?? "";
    const lines = (args.breakpoints ?? []).map((b) => b.line);
    this.requestedBreakpoints.set(file, lines);

    const [lambdas, statements] = await Promise.all([
      Promise.all(
        lines.map((line) => this.structure.breakpointLambdaAt(file, line)),
      ),
      this.structure.topLevelStatements(file),
    ]);
    response.body = {
      breakpoints: lines.map((line, i) =>
        lambdas[i] || statementAt(statements, line)
          ? { verified: true, line }
          : {
              verified: false,
              line,
              message:
                "Breakpoint must be inside a function or on a top-level statement.",
            },
      ),
    };
    this.sendResponse(response);

    if (this.driver?.suspended) {
      await this.settle(async () => {
        if (!this.driver?.suspended) return;
        const onStack = await this.onStackTrapKeys();
        await this.traps.syncBreakpoints(this.loadedThroughLine, {
          armOnly: true,
          skipKeys: onStack,
        });
      });
    }
  }

  protected threadsRequest(response: DebugProtocol.ThreadsResponse): void {
    response.body = { threads: [new Thread(THREAD_ID, "q")] };
    this.sendResponse(response);
  }

  protected launchRequest(
    response: DebugProtocol.LaunchResponse,
    args: QLaunchRequestArguments,
  ): void {
    this.respond(response, () => this.onLaunch(response, args));
  }

  private async onLaunch(
    response: DebugProtocol.LaunchResponse,
    args: QLaunchRequestArguments,
  ): Promise<void> {
    this.launchArgs = args;

    const previous = QDebugSession.current;
    QDebugSession.current = this;
    if (previous && previous !== this) previous.cancelled = true;
    await QDebugSession.releasing?.catch(() => undefined);

    try {
      const cwd = debugWorkingDirectory(args.program, args.cwd);
      this.programCwd = cwd;

      const session = getOrCreateDebugTerminal(cwd, args.qExecutable);
      this.terminal = session.terminal;
      this.driver = session.process;

      this.verboseTrace = args.verboseTrace === true;
      this.driver.verbose = this.verboseTrace;

      session.terminal.show(true);
      await session.ready;
      if (this.driver.exited) {
        throw new Error("the q session is not running");
      }

      await this.abortToTop();
      await this.driver.sendCommand(`\\l ${this.debugHelperScript}`, false);
    } catch (err) {
      this.sendErrorResponse(response, {
        id: 1001,
        format: `Failed to start q debugger: ${errText(err)}`,
      });
      return;
    }

    this.onExited = (code: number) => {
      this.terminate();
      this.sendEvent(new ExitedEvent(code));

      QDebugSession.releasing = this.release();
    };
    this.driver.on("exit", this.onExited);
    this.driver.inputHandler = this.onInput;

    this.started = true;
    this.sendResponse(response);
    await this.tryRun();
  }

  protected configurationDoneRequest(
    response: DebugProtocol.ConfigurationDoneResponse,
  ): void {
    this.sendResponse(response);
    this.configDone = true;
    void this.tryRun();
  }

  protected stackTraceRequest(
    response: DebugProtocol.StackTraceResponse,
  ): void {
    if (this.topLevelPaused) {
      const stmt = this.topLevelPaused;
      const src =
        this.programPath.length > 0
          ? new Source(path.basename(this.programPath), this.programPath)
          : undefined;
      const frame = new StackFrame(
        0,
        "<top level>",
        src,
        stmt.startLine,
        this.convertDebuggerColumnToClient(stmt.startColumn),
      );
      frame.presentationHint = src ? "normal" : "subtle";
      response.body = { stackFrames: [frame], totalFrames: 1 };
      this.sendResponse(response);
      return;
    }
    const stackFrames: DebugProtocol.StackFrame[] = this.currentFrames.map(
      (f) => {
        const file = this.mapToProgram(f.file);

        const virtual = this.frameVirtual.get(f.index);
        let src: Source | undefined;
        let line = f.line ?? 0;
        if (virtual) {
          src = new Source(
            `${funcName(f.text) ?? "source"}.q`,
            undefined,
            virtual.ref,
          );
          line = virtual.line;
        } else if (file !== undefined) {
          src = new Source(path.basename(file), file);
        }
        const frame = new StackFrame(
          f.index,
          frameDisplayName(f, file),
          src,
          line,
        );
        const marker = this.currentMarker;
        if (!virtual && f.current && marker && marker.line === f.line) {
          frame.column = this.convertDebuggerColumnToClient(marker.col);
        }
        frame.presentationHint = src ? "normal" : "subtle";
        return frame;
      },
    );
    response.body = { stackFrames, totalFrames: stackFrames.length };
    this.sendResponse(response);
  }

  protected sourceRequest(
    response: DebugProtocol.SourceResponse,
    args: DebugProtocol.SourceArguments,
  ): void {
    const ref = args.sourceReference ?? args.source?.sourceReference;
    const content =
      ref !== undefined ? this.virtualSourceText.get(ref) : undefined;
    response.body = { content: content ?? "", mimeType: "text/x-q" };
    this.sendResponse(response);
  }

  protected scopesRequest(
    response: DebugProtocol.ScopesResponse,
    args: DebugProtocol.ScopesArguments,
  ): void {
    response.body = {
      scopes: this.topLevelPaused
        ? [new Scope("Globals", GLOBALS_VAR_REF, false)]
        : [new Scope("Locals", VAR_REF_BASE + args.frameId, false)],
    };
    this.sendResponse(response);
  }

  protected variablesRequest(
    response: DebugProtocol.VariablesResponse,
    args: DebugProtocol.VariablesArguments,
  ): void {
    this.respond(response, () => this.onVariables(response, args));
  }

  private async onVariables(
    response: DebugProtocol.VariablesResponse,
    args: DebugProtocol.VariablesArguments,
  ): Promise<void> {
    if (this.heldValues.has(args.variablesReference)) {
      const ref = args.variablesReference;
      const lines = (await this.settle(() => this.heldLines(ref))) ?? [];
      response.body = {
        variables: lines.map(
          (line, index) => new Variable(String(index), line),
        ),
      };
      this.sendResponse(response);
      return;
    }
    if (args.variablesReference === GLOBALS_VAR_REF) {
      const variables =
        (await this.settle(async () => {
          if (!this.topLevelPaused) return [];
          return this.readGlobals();
        })) ?? [];
      response.body = { variables };
      this.sendResponse(response);
      return;
    }
    let variables: DebugProtocol.Variable[] = [];
    const frameIndex = args.variablesReference - VAR_REF_BASE;
    const frame = this.currentFrames.find((f) => f.index === frameIndex);
    if (frame) {
      variables =
        (await this.settle(async () => {
          if (!this.driver?.suspended) return [];
          const names = await this.localNamesForFrame(frame);
          if (names.length === 0) return [];
          await this.navigateTo(frameIndex);
          return this.readValues(names, frameIndex);
        })) ?? [];
    }
    response.body = { variables };
    this.sendResponse(response);
  }

  protected evaluateRequest(
    response: DebugProtocol.EvaluateResponse,
    args: DebugProtocol.EvaluateArguments,
  ): void {
    this.respond(response, () => this.onEvaluate(response, args));
  }

  private async onEvaluate(
    response: DebugProtocol.EvaluateResponse,
    args: DebugProtocol.EvaluateArguments,
  ): Promise<void> {
    const expression = args.expression.trim();
    if (args.context === "clipboard") {
      const copied = await this.settle(() =>
        this.copiedValue(expression, args.frameId),
      );
      if (copied === undefined) {
        this.sendErrorResponse(response, {
          id: 1002,
          format: "Cannot copy this expression.",
        });
        return;
      }
      response.body = { result: copied, variablesReference: 0 };
      this.sendResponse(response);
      return;
    }

    if (expression.length === 0) {
      response.body = { result: "", variablesReference: 0 };
      this.sendResponse(response);
      return;
    }

    if (args.context === "hover") {
      const variable = isSafeLookup(expression)
        ? await this.settle(() => this.hoverValue(expression, args.frameId))
        : undefined;
      response.body = {
        result: variable?.value ?? "",
        variablesReference: variable?.variablesReference ?? 0,
      };
      this.sendResponse(response);
      return;
    }

    const topLevel = this.topLevelPaused !== undefined;
    let depth = 0;
    const body =
      topLevel || this.driver?.suspended
        ? await this.settle(() => {
            depth = this.reported?.depth ?? 0;
            const run = () => this.evaluateBody(expression, args);
            return args.context === "watch" ? run() : this.leaveStop(run);
          })
        : undefined;
    if (body === undefined) {
      this.sendErrorResponse(response, {
        id: 1002,
        format: "Not paused: cannot evaluate.",
      });
      return;
    }
    response.body = body;
    this.sendResponse(response);

    if (!topLevel && !this.driver?.suspended && !this.topLevelPaused) {
      if (this.adhoc) await this.settle(() => this.runStatements());
      else this.terminate();
    } else if (this.driver?.suspended && this.driver.promptDepth < depth) {
      await this.settle(() => this.reportOuterStop());
    }
  }

  protected continueRequest(response: DebugProtocol.ContinueResponse): void {
    this.respond(response, () => this.onContinue(response));
  }

  private async onContinue(
    response: DebugProtocol.ContinueResponse,
  ): Promise<void> {
    response.body = { allThreadsContinued: true };
    this.sendResponse(response);
    await this.settle(() => this.leaveStop(() => this.resume()));
  }

  protected nextRequest(response: DebugProtocol.NextResponse): void {
    this.respond(response, () => this.onNext(response));
  }

  private async onNext(response: DebugProtocol.NextResponse): Promise<void> {
    this.sendResponse(response);
    await this.settle(() => this.leaveStop(() => this.stepper.stepStatement()));
  }

  protected stepInRequest(response: DebugProtocol.StepInResponse): void {
    this.respond(response, () => this.onStepIn(response));
  }

  private async onStepIn(
    response: DebugProtocol.StepInResponse,
  ): Promise<void> {
    this.sendResponse(response);
    await this.settle(() => this.leaveStop(() => this.stepper.stepInto()));
  }

  protected stepOutRequest(response: DebugProtocol.StepOutResponse): void {
    this.respond(response, () => this.onStepOut(response));
  }

  private async onStepOut(
    response: DebugProtocol.StepOutResponse,
  ): Promise<void> {
    this.sendResponse(response);
    await this.settle(() => this.leaveStop(() => this.stepper.stepOut()));
  }

  protected terminateRequest(response: DebugProtocol.TerminateResponse): void {
    this.sendResponse(response);
    this.terminate();
    QDebugSession.releasing = this.release();
  }

  protected disconnectRequest(
    response: DebugProtocol.DisconnectResponse,
  ): void {
    this.sendResponse(response);
    QDebugSession.releasing = this.release();
  }

  private async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    this.cancelled = true;
    this.adhoc = undefined;
    this.reported = undefined;
    this.following = undefined;
    this.cancelFocus();
    if (this.driver?.inputHandler === this.onInput) {
      this.driver.inputHandler = undefined;
    }
    if (QDebugSession.current === this) QDebugSession.current = undefined;
    if (this.onExited && this.driver) {
      this.driver.off("exit", this.onExited);
      this.onExited = undefined;
    }
    if (this.driver && !this.driver.exited) {
      await this.interruptRunning(this.driver);
    }
    if (this.driver && !this.driver.exited) {
      const driver = this.driver;
      await this.abortToTop().catch(() => undefined);

      for (const target of this.traps.all()) {
        await driver
          .sendCommand(dbgCall("bu", target), false)
          .catch(() => undefined);
      }

      await driver.sendCommand("\\d .", false).then(
        () => {
          this.currentNamespace = ".";
          this.runtimeNamespace = false;
        },
        () => undefined,
      );

      driver.emit("data", "\n");
      await driver.sendCommand("").catch(() => undefined);
    }

    if (this.driver) this.driver.verbose = false;
    this.traps.clear();
    if (this.tempDir) {
      await rm(this.tempDir, { recursive: true, force: true }).catch(
        () => undefined,
      );
      this.tempDir = undefined;
    }
  }

  private async interruptRunning(driver: QProcess): Promise<void> {
    if (!driver.busy) return;
    driver.interrupt();
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), STOP_GRACE_MS);
    });
    const idle = Promise.all([
      this.pendingOp,
      driver.sendCommand("", false, false).catch(() => undefined),
    ]).then(() => false);
    const timedOut = await Promise.race([idle, expired]);
    clearTimeout(timer);
    if (!timedOut) return;
    driver.kill();
    if (!driver.exited) await once(driver, "exit");
  }

  private respond(
    response: DebugProtocol.Response,
    op: () => Promise<void>,
  ): void {
    op().catch((err) =>
      this.sendErrorResponse(response, { id: 1003, format: errText(err) }),
    );
  }

  private serialized<T>(op: () => Promise<T>): Promise<T> {
    const result = this.pendingOp.then(op);
    this.pendingOp = result.catch(() => undefined);
    return result;
  }

  private async settle<T>(op: () => Promise<T>): Promise<T | undefined> {
    try {
      return await this.serialized(op);
    } catch {
      return undefined;
    }
  }

  private async tryRun(): Promise<void> {
    if (
      this.launched ||
      !this.started ||
      !this.configDone ||
      this.launchArgs === undefined ||
      this.driver === undefined
    ) {
      return;
    }
    this.launched = true;

    this.driver.emit("data", "\n");

    const args = this.launchArgs;
    const programPath = path.resolve(this.programCwd, args.program);
    const text = this.readSource(programPath);
    if (text === undefined) {
      this.sendEvent(
        new OutputEvent(`Cannot read program: ${programPath}\n`, "stderr"),
      );
      this.terminate();
      return;
    }
    this.programPath = programPath;
    this.tempDir = mkdtempSync(path.join(tmpdir(), "kdb-debug-"));

    QDebugSession.tempDirPrograms.set(path.basename(this.tempDir), programPath);
    this.statements = await this.structure.topLevelStatements(programPath);
    this.stmtIndex = 0;

    this.currentNamespace = ".";
    this.runtimeNamespace = false;
    await this.driver.sendCommand("\\d .", false);

    await this.serialized(() => this.runStatements());
  }

  private async runStatements(): Promise<void> {
    if (!this.driver) return;
    if (this.adhoc) {
      this.reportTopLevelStopped(this.adhoc.stmt, this.adhoc.reason);
      return;
    }
    try {
      while (this.stmtIndex < this.statements.length) {
        if (this.cancelled) return;
        await this.flushValue();
        const stmt = this.statements[this.stmtIndex];

        if (
          this.topLevelPaused !== stmt &&
          (await this.hasRequestedTopLevelBreakpoint(stmt))
        ) {
          this.reportTopLevelStopped(stmt);
          return;
        }
        await this.advanceStatement(stmt);
        if (this.cancelled) return;

        if (this.driver.suspended) {
          if (await this.stepper.handleSuspension()) return;
        }
      }
      await this.flushValue();
      this.terminate();
    } catch (err) {
      if (this.cancelled) return;
      this.sendEvent(
        new OutputEvent(`Debugger error: ${errText(err)}\n`, "stderr"),
      );
      this.terminate();
    }
  }

  private async hasRequestedTopLevelBreakpoint(
    stmt: QStatement,
  ): Promise<boolean> {
    const lines = (
      this.requestedBreakpoints.get(this.programPath) ?? []
    ).filter((line) => line >= stmt.startLine && line <= stmt.endLine);
    for (const line of lines) {
      if (!(await this.structure.breakpointLambdaAt(this.programPath, line)))
        return true;
    }
    return false;
  }

  private reportTopLevelStopped(
    stmt: QStatement,
    reason: "breakpoint" | "step" = "breakpoint",
  ): void {
    this.topLevelPaused = stmt;
    this.adhoc = undefined;
    this.outerStops.length = 0;
    this.reported = {
      depth: 1,
      reason,
      stopReason: undefined,
      errorMessage: undefined,
      trace: "",
      topLevel: stmt,
    };
    this.currentFrames = [];
    this.forgetValues();
    this.qCurrentIndex = 0;
    this.currentMarker = { line: stmt.startLine, col: stmt.startColumn };

    this.terminal?.show(true);
    this.driver?.showPrompt();
    this.sendEvent(new StoppedEvent(reason, THREAD_ID));
    if (this.typedStop) this.focusTerminal();
  }

  private async pauseAfterStep(): Promise<void> {
    await this.flushValue();
    if (this.stmtIndex < this.statements.length) {
      this.reportTopLevelStopped(this.statements[this.stmtIndex], "step");
    } else {
      await this.runStatements();
    }
  }

  private async advanceStatement(
    stmt: QStatement,
    stepInto = false,
  ): Promise<void> {
    this.topLevelPaused = undefined;
    this.stmtIndex++;
    await this.traps.syncBreakpoints(this.loadedThroughLine);
    if (!stepInto) await this.traps.recoverStepIn();
    this.stepIntoRoots = stepInto;
    try {
      await this.loadStatement(stmt);
    } finally {
      this.stepIntoRoots = false;
    }
    this.loadedThroughLine = Math.max(this.loadedThroughLine, stmt.endLine);
  }

  private async loadStatement(stmt: QStatement): Promise<QCommandResult> {
    if (!this.driver || !this.tempDir) {
      return Promise.reject(new Error("no active debug session"));
    }
    if (!this.runtimeNamespace) await this.enterNamespace(stmt.namespace);
    this.runtimeNamespace = false;
    const text = await this.hoistRootLambdas(stmt);
    const capture = await this.capturesValue(text);
    const body = capture ? `${CAPTURE}${text})` : text;
    const padded =
      "\n".repeat(stmt.startLine - 1) + body + `\n${NAMESPACE_PROBE}`;
    this.pendingValue = capture;
    const file = path.join(this.tempDir, `s${this.tempSeq++}.q`);
    if (capture) this.capturedFiles.add(path.basename(file));
    writeFileSync(file, padded, "utf-8");

    this.tempStatements.set(path.basename(file), stmt);

    return this.sendForwarded(`\\l ${file}`);
  }

  private async sendForwarded(command: string): Promise<ForwardedResult> {
    if (!this.driver) throw new Error("no active debug session");
    const forwarder = new LiveOutputForwarder(!this.verboseTrace, this.driver);
    const result = await this.driver.sendCommand(
      command,
      false,
      true,
      (chunk) => forwarder.push(chunk),
    );
    const trapped =
      this.driver.suspended &&
      isTrapMarker(suspendBanner(result.output)?.marker) &&
      (await this.atTrap());
    forwarder.finish(trapped);
    return { ...result, trapped };
  }

  private async hoistRootLambdas(stmt: QStatement): Promise<string> {
    const source = this.readSource(this.programPath);
    if (!this.driver || !this.tempDir || source === undefined) {
      return stmt.text;
    }
    const spans = await this.structure.rootLambdas(
      this.programPath,
      stmt.startLine,
      stmt.endLine,
    );
    if (spans.length === 0) return stmt.text;
    const lines = source.replace(/\r\n/g, "\n").split("\n");
    const aliases: string[] = [];
    let text = stmt.text;
    for (const span of [...spans].reverse()) {
      const alias = `${ANON_PREFIX}${this.anonSeq++}`;
      const assign = `${alias}:`;
      const head =
        assign.length <= span.column
          ? assign + " ".repeat(span.column - assign.length)
          : assign;
      const file = path.join(this.tempDir, `a${this.tempSeq++}.q`);
      writeFileSync(
        file,
        "\n".repeat(span.line - 1) + head + sliceLines(lines, span),
        "utf-8",
      );
      const res = await this.driver.sendCommand(`\\l ${file}`, false);
      if (this.driver.suspended || res.errored) {
        await this.abortToTop();
        continue;
      }
      this.anonAliases.set(anonKey(span.line, span.column), alias);
      aliases.push(alias);
      const from = offsetIn(stmt, span.line, span.column);
      const to = offsetIn(stmt, span.endLine, span.endColumn);
      text =
        text.slice(0, from) +
        blankOut(text.slice(from, to), alias) +
        text.slice(to);
    }
    await this.traps.syncBreakpoints(stmt.endLine, { armOnly: true });
    if (this.stepIntoRoots) {
      for (const alias of aliases) {
        await this.traps.armStepInTrap({ name: alias, descentPath: [] });
      }
    }
    return text;
  }

  private async capturesValue(statement: string): Promise<boolean> {
    const text = statement.trimEnd();
    if (isConsoleCommand(text)) return false;
    const res = await this.evaluate(`.dbg.wraps ${qText(text)}`);
    return !res.errored && res.output.trim() === "1b";
  }

  private async flushValue(): Promise<void> {
    await this.syncNamespace();
    if (!this.pendingValue || !this.driver || this.driver.suspended) return;
    this.pendingValue = false;
    const res = await this.driver.sendCommand(".dbg.pop[]", false);
    if (!res.errored && res.output.length > 0) {
      emitOnNewLine(this.driver, `${res.output}\n`);
    }
  }

  private async syncNamespace(): Promise<void> {
    if (!this.driver || this.driver.suspended) return;
    const ns = await this.evaluateJson(".dbg.popNs[]");
    if (typeof ns !== "string" || !ns.startsWith(".")) return;
    if (ns !== this.currentNamespace) {
      await this.driver.sendCommand(`\\d ${ns}`, false);
      this.currentNamespace = ns;
    }
    this.runtimeNamespace = true;
  }

  private async enterNamespace(ns: string): Promise<void> {
    if (!this.driver) return;
    const target = ns.length > 0 ? ns : ".";
    if (target === this.currentNamespace) return;
    await this.driver.sendCommand(`\\d ${target}`, false);
    this.currentNamespace = target;
  }

  private async resume(): Promise<void> {
    if (!this.driver) return;
    if (this.topLevelPaused) {
      await this.runStatements();
      return;
    }
    await this.resetFramePointer();
    const reason = this.driver.stopReason;
    if (reason === "breakpoint") {
      await this.resumeFromBreakpoint();
      return;
    }
    if (this.outerStops.length > 0) {
      await this.popTo(this.driver.promptDepth - 1);
      if (this.driver.suspended) {
        await this.reportOuterStop();
        return;
      }
    }
    await this.abortToTop();
    if (reason !== "exception" || this.adhoc) await this.runStatements();
    else if (!this.cancelled) this.terminate();
  }

  private async resumeFromBreakpoint(): Promise<void> {
    const resumeLine = await this.pausedLambdaLine();
    if (resumeLine !== undefined) {
      const outcome = await this.stepper.advanceToBreakpoint(resumeLine);
      if (outcome === "exited") {
        await this.runStatements();
      } else if (outcome === "returned") {
        await this.reportOuterStop();
      } else {
        await this.reportStopped(outcome);
      }
      return;
    }

    const depth = this.driver?.promptDepth ?? 0;
    await this.continueFromBreakpoint();
    if (!this.driver?.suspended) await this.runStatements();
    else if (this.driver.promptDepth < depth) await this.reportOuterStop();
    else await this.continueFromSuspension();
  }

  private async continueFromSuspension(): Promise<void> {
    if (!(await this.stepper.handleSuspension())) await this.runStatements();
  }

  private async pausedLambdaLine(): Promise<number | undefined> {
    const pos = await this.position();
    const file = this.mapToProgram(pos?.file);
    if (file === undefined || pos?.line === undefined) return undefined;
    const here = await this.structure.lambdaPathAt(file, pos.line);
    if (!here) return undefined;
    return pos.line;
  }

  private programColumn(pos: QPosition | undefined): number | undefined {
    if (pos?.col === undefined) return undefined;
    const owner = pos.file
      ? this.tempStatements.get(path.basename(pos.file))
      : undefined;
    return owner && pos.line === owner.startLine
      ? pos.col + owner.startColumn
      : pos.col;
  }

  private async evaluateJson(expr: string): Promise<unknown> {
    const res = await this.evaluate(expr);
    if (res.errored) return undefined;
    try {
      return JSON.parse(res.output);
    } catch {
      return undefined;
    }
  }

  private async evaluateName(expr: string): Promise<string | undefined> {
    const name = await this.evaluateJson(expr);
    return typeof name === "string" && name.length > 0 ? name : undefined;
  }

  private async evaluateNames(expr: string): Promise<string[]> {
    const names = await this.evaluateJson(expr);
    return Array.isArray(names)
      ? names.filter((n): n is string => typeof n === "string" && n !== "")
      : [];
  }

  private isBreakpointLine(file: string | undefined, line?: number): boolean {
    if (file === undefined || line === undefined) return false;
    return (this.requestedBreakpoints.get(file) ?? []).includes(line);
  }

  private mapToProgram(file?: string): string | undefined {
    if (file === undefined) return undefined;
    return (
      QDebugSession.tempDirPrograms.get(path.basename(path.dirname(file))) ??
      file
    );
  }

  private isTempLoaderFrame(f: QFrame): boolean {
    const m = /^\\l\s+(\S+)/.exec(f.text);
    if (!m || this.tempDir === undefined) return false;
    return path.basename(path.dirname(m[1])) === path.basename(this.tempDir);
  }

  private async reportStopped(
    reason: StopKind,
    printed = false,
  ): Promise<void> {
    if (this.cancelled) return;
    const exceptionText =
      reason === "exception" ? this.driver?.errorMessage : undefined;
    this.lastExceptionMessage = exceptionText;
    const trace = await this.backtrace();
    const allFrames = parseBacktrace(trace);
    const depth = this.driver?.promptDepth ?? 0;
    this.reported = {
      depth,
      reason,
      stopReason: this.driver?.stopReason,
      errorMessage: exceptionText,
      trace,
    };
    while ((this.outerStops.at(-1)?.depth ?? 0) >= depth) {
      this.outerStops.pop();
    }

    this.currentFrames = allFrames.filter((f) => !this.isTempLoaderFrame(f));
    this.forgetValues();
    this.qCurrentIndex =
      this.currentFrames.find((f) => f.current)?.index ??
      this.currentFrames[0]?.index ??
      0;

    this.qExecIndex = this.qCurrentIndex;
    this.qTypedIndex = this.qCurrentIndex;
    this.consoleFrame = undefined;

    await this.traps.recoverStepIn(this.currentFrames);
    await this.captureMarker(parseCurrentPosition(trace));
    await this.resolveVirtualSources();
    if (reason === "exception" && !printed) this.emitExceptionReport();

    this.terminal?.show(true);
    this.driver?.showPrompt();
    this.sendEvent(new StoppedEvent(reason, THREAD_ID));
    if (this.typedStop) this.focusTerminal();
  }

  private async reportOuterStop(): Promise<void> {
    const driver = this.driver;
    if (!driver) return;
    const outer = this.outerStops.find(
      (stop) => stop.depth === driver.promptDepth,
    );
    if (outer) {
      driver.restoreStopReason(outer.stopReason, outer.errorMessage);
      await this.reportStopped(outer.reason, true);
    } else {
      await this.reportStopped(
        driver.stopReason === "exception" ? "exception" : "step",
      );
    }
  }

  private focusTerminal(): void {
    this.cancelFocus();
    if (this.terminal) this.focusing = focusAfterStop(this.terminal);
  }

  private cancelFocus(): void {
    this.focusing?.dispose();
    this.focusing = undefined;
  }

  private terminate(): void {
    this.ended = true;
    this.adhoc = undefined;
    this.reported = undefined;
    this.outerStops.length = 0;
    this.sendEvent(new TerminatedEvent());
  }

  private async leaveStop<T>(op: () => Promise<T>): Promise<T> {
    const stop = this.reported;
    this.reported = undefined;
    this.cancelFocus();
    try {
      return await op();
    } finally {
      if (stop && !this.reported && !this.ended && !this.cancelled) {
        this.reported = stop;
        this.driver?.showPrompt();
      }
    }
  }

  private async runTyped(line: string): Promise<void> {
    const driver = this.driver;
    if (!driver) return;
    const before = this.cancelled || this.ended ? undefined : this.reported;
    if (!before) {
      const sent = driver.sendCommand(line);
      this.sendFollowing();
      await sent;
      return;
    }
    if (before.topLevel) {
      await this.traps.syncBreakpoints(this.loadedThroughLine);
    } else {
      await this.navigateTo(this.qTypedIndex);
    }
    await this.leaveStop(async () => {
      const batch = await this.sendTyped(line, before);
      if (this.cancelled) return;
      this.typedStop = true;
      try {
        await this.syncWithQ(before, batch);
      } finally {
        this.typedStop = false;
      }
    });
  }

  private async sendTyped(
    line: string,
    before: ReportedStop,
  ): Promise<TypedBatch> {
    const driver = this.driver;
    if (!driver) throw new Error("no active debug session");
    const finished = await this.leaveFreshTrap(line, before.depth);
    const first = finished && line !== "\\" ? ">" : line;
    const lines = [first, ...(this.following ?? [])];
    const exception = before.stopReason === "exception";
    const resumed = (l: string) => before.depth >= 2 && resumes(l, exception);
    const continued = lines.some(resumed);
    const forwarded = resumed(first);
    if (continued) this.sendEvent(new ContinuedEvent(THREAD_ID, true));
    if (first !== line) emitOnNewLine(driver, unthrown(line) + "\n");
    const sent = finished
      ? Promise.resolve(finished)
      : forwarded
        ? this.sendForwarded(line)
        : driver.sendCommand(line);
    this.sendFollowing();
    const result = await sent;
    const command = [...lines].reverse().find(controls) ?? first;
    return {
      command,
      errored: command !== lines[0] || result.errored,
      continued,
      forwarded,
    };
  }

  private sendFollowing(): void {
    const lines = this.following ?? [];
    this.following = undefined;
    for (const line of lines) {
      void this.driver?.passInput(line).catch(() => undefined);
    }
  }

  private async syncWithQ(
    before: ReportedStop,
    { command, errored, continued, forwarded }: TypedBatch,
  ): Promise<void> {
    const driver = this.driver;
    if (!driver) return;
    const depth = driver.promptDepth;

    if (before.topLevel) {
      if (!driver.suspended) {
        this.currentNamespace = driver.namespace || ".";
        this.refreshValues();
        return;
      }
      this.topLevelPaused = undefined;
      this.adhoc = {
        stmt: before.topLevel,
        reason: before.reason === "step" ? "step" : "breakpoint",
      };
      if (driver.stopReason === "exception") {
        await this.reportStopped("exception", true);
      } else {
        await this.continueFromSuspension();
      }
      return;
    }

    if (!driver.suspended) {
      const unwound = command === "\\" || (command.startsWith("'") && errored);
      if (this.adhoc) await this.runStatements();
      else if (unwound) this.terminate();
      else if (command === ">") await this.pauseAfterStep();
      else await this.runStatements();
      return;
    }

    if (depth < before.depth) {
      await this.reportOuterStop();
      return;
    }

    const trace = await this.backtrace();
    if (depth === before.depth && sameStack(trace, before.trace)) {
      driver.restoreStopReason(before.stopReason, before.errorMessage);
      if (continued) {
        await this.reportStopped(before.reason, true);
        return;
      }
      const current = parseBacktrace(trace).find((f) => f.current);
      if (current) this.qCurrentIndex = current.index;
      this.qTypedIndex = this.qCurrentIndex;
      this.refreshValues();
      return;
    }

    if (depth > before.depth) {
      this.outerStops.push(before);
      if (driver.stopReason === "exception") {
        await this.reportStopped("exception", !forwarded);
      } else {
        await this.continueFromSuspension();
      }
    } else if (driver.stopReason === "exception") {
      await this.reportStopped("exception", !forwarded);
    } else if (RETURN_RE.test(command)) {
      await this.continueFromSuspension();
    } else {
      await this.reportStopped("step");
    }
  }

  private refreshValues(): void {
    this.forgetValues();
    if (this.invalidates) {
      this.sendEvent(new InvalidatedEvent(["variables"], THREAD_ID));
    }
  }

  private emitExceptionReport(): void {
    if (!this.driver || this.verboseTrace) return;
    const lines = this.backtraceReportLines();
    if (lines.length === 0) return;

    emitOnNewLine(this.driver, lines.join("\n") + "\n");
  }

  private backtraceReportLines(): string[] {
    const lines: string[] = [];
    for (const f of this.currentFrames) {
      const head = `${f.current ? ">>" : "  "}[${f.index}]  `;
      const mapped = this.mapToProgram(f.file);
      const loc =
        mapped !== undefined ? `${this.relPath(mapped)}:${f.line ?? 0}: ` : "";
      const text = f.text.replace(/^\.dbg\.a\d+:/, (alias) =>
        " ".repeat(alias.length),
      );
      lines.push(`${head}${loc}${text}`);
      if (f.column !== undefined) {
        lines.push(" ".repeat(head.length + loc.length + f.column) + "^");
        lines.push(...f.block.slice(1));
      } else {
        lines.push(...f.block);
      }
    }
    return lines;
  }

  private relPath(abs: string): string {
    if (this.programCwd === "") return abs;
    const rel = path.relative(this.programCwd, abs);

    if (rel === "" || path.isAbsolute(rel)) return abs;
    return rel;
  }

  protected exceptionInfoRequest(
    response: DebugProtocol.ExceptionInfoResponse,
  ): void {
    const signal = this.lastExceptionMessage ?? "error";

    const report = [
      ...wrapLine("'" + signal, EXCEPTION_WIDTH),
      ...this.backtraceReportLines(),
    ];
    response.body = {
      exceptionId: "",
      breakMode: "unhandled",
      details: {
        stackTrace: report.join("\n"),
      },
    };
    this.sendResponse(response);
  }

  private async resolveVirtualSources(): Promise<void> {
    this.frameVirtual = new Map();
    for (const f of this.currentFrames) {
      const mapped = this.mapToProgram(f.file);
      if (mapped !== undefined && this.readSource(mapped) !== undefined)
        continue;
      const name = funcName(f.text);
      if (name === undefined) continue;
      const text = await this.fetchSource(name);
      if (text === undefined || text.length === 0) continue;
      let ref = this.virtualSourceRef.get(name);
      if (ref === undefined) {
        ref = this.nextSourceRef++;
        this.virtualSourceRef.set(name, ref);
      }

      this.virtualSourceText.set(ref, text);
      this.frameVirtual.set(f.index, {
        ref,
        line: this.matchSourceLine(text, f),
      });
    }
  }

  private async fetchSource(name: string): Promise<string | undefined> {
    const text = await this.evaluateJson(
      dbgCall("src", { name, descentPath: [] }),
    );
    return typeof text === "string" ? text : undefined;
  }

  private matchSourceLine(source: string, frame: QFrame): number {
    const raw = frame.file !== undefined ? frame.text : frame.sourceLine;
    return this.lineInSource(source, raw) ?? 1;
  }

  private lineInSource(
    source: string,
    rawLine: string | undefined,
  ): number | undefined {
    const needle = rawLine?.trim();
    if (!needle) return undefined;
    const idx = source.split("\n").findIndex((l) => l.trim() === needle);
    return idx >= 0 ? idx + 1 : undefined;
  }

  private lineOf(pos: QPosition | undefined): number | undefined {
    if (!pos || pos.file !== undefined) return pos?.line;
    if (pos.name === undefined) return pos.line;
    const ref = this.virtualSourceRef.get(pos.name);
    const text =
      ref !== undefined ? this.virtualSourceText.get(ref) : undefined;
    if (text === undefined) return pos.line;
    return this.lineInSource(text, pos.sourceLine) ?? pos.line;
  }

  private async ensureVirtualSource(name: string | undefined): Promise<void> {
    if (name === undefined || this.virtualSourceRef.has(name)) return;
    const text = await this.fetchSource(name);
    if (text === undefined || text.length === 0) return;
    const ref = this.nextSourceRef++;
    this.virtualSourceRef.set(name, ref);
    this.virtualSourceText.set(ref, text);
  }

  private async captureMarker(pos: QPosition | undefined): Promise<void> {
    this.currentMarker = undefined;
    const col = this.programColumn(pos);
    if (pos?.line === undefined || col === undefined) return;

    const file = this.mapToProgram(pos.file);
    const text = file !== undefined ? this.readSource(file) : undefined;
    if (text === undefined || file === undefined) return;
    const separators = await this.structure.statementSeparators(file, pos.line);
    const lineText = text.split("\n")[pos.line - 1] ?? "";
    this.currentMarker = {
      line: pos.line,
      col: statementStart(separators, lineText, pos.line, col),
    };
  }

  private async onStackTrapKeys(): Promise<Set<string>> {
    const keys = new Set<string>();
    for (const frame of this.currentFrames) {
      const lambda = await this.frameLambda(frame);
      if (lambda) keys.add(trapKeyOf(lambda));
    }
    return keys;
  }

  private async navigateTo(index: number): Promise<void> {
    let guard = 0;
    while (this.qCurrentIndex !== index && guard++ < MAX_FRAME_MOVES) {
      const up = this.qCurrentIndex > index;
      const moved =
        (await this.moveFrame(up)) ?? this.qCurrentIndex + (up ? -1 : 1);
      if (moved === this.qCurrentIndex) return;
      this.qCurrentIndex = moved;
      if (up ? moved < index : moved > index) return;
    }
  }

  private async resetFramePointer(): Promise<void> {
    if (this.driver?.suspended && this.qCurrentIndex !== this.qExecIndex) {
      await this.navigateTo(this.qExecIndex);
    }
  }

  private async localNamesForFrame(frame: QFrame): Promise<string[]> {
    const target = await this.frameLambda(frame);
    if (!target) return [];
    return this.evaluateNames(dbgCall("locals", target));
  }

  private async frameLambda(frame: QFrame): Promise<QLambdaTarget | undefined> {
    const file = this.mapToProgram(frame.file);
    if (file !== undefined && frame.line !== undefined) {
      const lam = await this.structure.lambdaPathAt(file, frame.line);
      if (lam && lam.name !== "") {
        return { name: lam.name, descentPath: lam.descentPath };
      }
    }
    const name = funcName(frame.text);
    return name ? { name, descentPath: [] } : undefined;
  }

  private async readValues(
    names: string[],
    frameId?: number,
  ): Promise<DebugProtocol.Variable[]> {
    if (names.length === 0) return [];
    const gen = this.valueGeneration;
    const expr = `.dbg.vals[${gen};(${qSymbolVector(names)})!(${qIdentVector(names)})]`;
    const values = (await this.evaluateJson(expr)) as
      Record<string, unknown> | undefined;
    if (values) {
      return names.map((name) => this.variableOf(name, values[name], frameId));
    }
    const variables: DebugProtocol.Variable[] = [];
    for (const name of names) {
      const view = await this.evaluateJson(`.dbg.show[${gen};${name}]`);
      variables.push(this.variableOf(name, view, frameId));
    }
    return variables;
  }

  private variableOf(
    name: string,
    view: unknown,
    frameId: number | undefined,
  ): DebugProtocol.Variable {
    let variable: DebugProtocol.Variable;
    if (isValueView(view)) {
      const ref = this.showValue(frameId, name, view);
      variable = new Variable(name, view[0], ref);
    } else {
      variable = new Variable(name, "<error>");
    }
    variable.evaluateName = name;
    return variable;
  }

  private shownKey(frameId: number | undefined, expression: string): string {
    const frame = this.topLevelPaused ? "top" : String(frameId);
    return `${frame} ${expression}`;
  }

  private showValue(
    frameId: number | undefined,
    expression: string,
    view: ValueView,
  ): number {
    const ref = view[1] > 0 ? VALUE_REF_BASE + view[1] : 0;
    if (ref) this.heldValues.add(ref);
    this.shownValues.set(this.shownKey(frameId, expression), {
      line: view[0],
      ref,
    });
    return ref;
  }

  private forgetValues(): void {
    this.valueGeneration++;
    this.heldValues.clear();
    this.shownValues.clear();
  }

  private async enterFrame(frameId: number | undefined): Promise<boolean> {
    if (this.topLevelPaused) return true;
    if (!this.driver?.suspended) return false;
    if (frameId !== undefined) await this.navigateTo(frameId);
    return true;
  }

  private async heldLines(ref: number): Promise<string[]> {
    if (!this.topLevelPaused && !this.driver?.suspended) return [];
    const index = ref - VALUE_REF_BASE;
    const lines = await this.evaluateJson(
      `.dbg.rows[${this.valueGeneration};${index}]`,
    );
    return isStringArray(lines) ? lines : [];
  }

  private async copiedValue(
    expression: string,
    frameId: number | undefined,
  ): Promise<string | undefined> {
    const shown = this.shownValues.get(this.shownKey(frameId, expression));
    if (!shown) return undefined;
    if (!shown.ref) return shown.line;
    const lines = await this.heldLines(shown.ref);
    return lines.length > 0 ? lines.join("\n") : undefined;
  }

  private async evaluateBody(
    expression: string,
    args: DebugProtocol.EvaluateArguments,
  ): Promise<EvaluateBody | undefined> {
    const repl = args.context === "repl";
    if (repl && this.consoleFrame?.selected !== args.frameId) {
      this.consoleFrame = undefined;
    }
    const kept = repl ? this.consoleFrame?.index : undefined;
    if (!(await this.enterFrame(kept ?? args.frameId))) return undefined;
    const watched =
      args.context === "watch"
        ? await this.watchValue(expression, args.frameId)
        : undefined;
    if (watched) return watched;
    const result = await this.evaluateLines(expression);
    if (repl && result.moved) {
      this.consoleFrame = {
        selected: args.frameId,
        index: this.qCurrentIndex,
      };
    }
    return { result: result.output.trim(), variablesReference: 0 };
  }

  private async watchable(text: string): Promise<boolean> {
    if (text === "" || text.includes("\n") || isConsoleCommand(text)) {
      return false;
    }
    const res = await this.evaluate(`.dbg.watchable ${qText(text)}`);
    return !res.errored && res.output.trim() === "1b";
  }

  private async watchValue(
    expression: string,
    frameId: number | undefined,
  ): Promise<EvaluateBody | undefined> {
    const text = withoutComment(expression);
    if (!(await this.watchable(text))) return undefined;
    const res = await this.evaluate(
      `.dbg.show[${this.valueGeneration};(${text})]`,
    );
    const view = res.errored ? undefined : lastJson(res.output);
    if (!isValueView(view)) {
      return { result: errorLine(res.output), variablesReference: 0 };
    }
    return {
      result: view[0],
      variablesReference: this.showValue(frameId, expression, view),
    };
  }

  private async readGlobals(): Promise<DebugProtocol.Variable[]> {
    return this.readValues(await this.globalNames());
  }

  private globalNames(): Promise<string[]> {
    return this.evaluateNames(
      `.dbg.globalNames[${qText(this.currentNamespace)}]`,
    );
  }

  private async hoverValue(
    name: string,
    frameId: number | undefined,
  ): Promise<DebugProtocol.Variable | undefined> {
    if (this.topLevelPaused) {
      const target = this.inScopeSpelling(name, await this.globalNames());
      if (target === undefined) return undefined;
      return (await this.readValues([target]))[0];
    }
    if (!this.driver?.suspended || frameId === undefined) return undefined;
    const frame = this.currentFrames.find((f) => f.index === frameId);
    if (!frame) return undefined;
    await this.navigateTo(frameId);
    const target = this.inScopeSpelling(name, [
      ...(await this.localNamesForFrame(frame)),
      ...(await this.globalNames()),
    ]);
    if (target === undefined) return undefined;
    return (await this.readValues([target], frameId))[0];
  }

  private inScopeSpelling(name: string, inScope: string[]): string | undefined {
    const names = new Set(inScope);
    if (names.has(name)) return name;
    if (this.currentNamespace === "." || name.startsWith(".")) return undefined;
    const qualified = `${this.currentNamespace}.${name}`;
    return names.has(qualified) ? qualified : undefined;
  }

  private readSource(file: string): string | undefined {
    const cached = this.sourceCache.get(file);
    if (cached !== undefined) return cached;
    try {
      const text = readFileSync(file, "utf-8");
      this.sourceCache.set(file, text);
      return text;
    } catch {
      return undefined;
    }
  }

  private async abortToTop(): Promise<void> {
    await this.popTo(1);
  }

  private async atFreshTrap(): Promise<boolean> {
    return this.driver?.suspended === true && (await this.atTrap());
  }

  private async leaveFreshTrap(
    line: string,
    depth: number,
  ): Promise<QCommandResult | undefined> {
    const driver = this.driver;
    if (!driver || !UNWIND_RE.test(line) || !(await this.atFreshTrap())) {
      return undefined;
    }
    const stepped = await driver.sendCommand(">", false);
    return driver.promptDepth < depth ? stepped : undefined;
  }

  private async popTo(target: number): Promise<void> {
    if (!this.driver) return;
    let guard = 0;
    while (
      this.driver.promptDepth > target &&
      !this.driver.exited &&
      guard++ < MAX_POPS
    ) {
      const fresh = await this.atFreshTrap();
      await this.driver.sendCommand(fresh ? ">" : "\\", false);
    }
  }

  private async evaluate(expr: string): Promise<QCommandResult> {
    if (!this.driver) throw new Error("no active debug session");
    const before = this.driver.promptDepth;
    const reason = this.driver.stopReason;
    const message = this.driver.errorMessage;
    const result = await this.driver.sendCommand(expr, false);
    if (result.depth >= before) {
      if (result.depth > before) await this.popTo(before);
      this.driver.restoreStopReason(reason, message);
    }
    return result;
  }

  private async evaluateLines(
    text: string,
  ): Promise<QCommandResult & { moved: boolean }> {
    const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
    const outputs: string[] = [];
    let result: QCommandResult | undefined;
    let moved = false;
    for (const line of lines) {
      const finished = await this.leaveFreshTrap(
        line,
        this.driver?.promptDepth ?? 0,
      );
      if (finished) {
        if (line !== "\\") outputs.push(unthrown(line));
        result = finished;
        break;
      }
      result = await this.evaluate(line);
      if (result.output.length > 0) outputs.push(result.output);
      const frame = movesFrame(line) && parseBacktrace(result.output)[0];
      if (frame && this.driver?.suspended) {
        this.qCurrentIndex = frame.index;
        moved = true;
      }
    }
    return { ...result!, output: outputs.join("\n"), moved };
  }

  private cleanBacktrace(text: string): string {
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const m = HEADER_RE.exec(lines[i]);
      if (!m) continue;
      const [, head, file, lineText] = m;
      let body = m[4];
      const start = head.length + file.length + lineText.length + 3;
      const line = Number(lineText);
      const name = path.basename(file);
      const owner = this.tempStatements.get(name);
      if (owner && this.capturedFiles.has(name)) {
        if (line === owner.startLine && body.startsWith(CAPTURE)) {
          body = body.slice(CAPTURE.length);
          shiftCaret(lines, i, CAPTURE.length, start);
        }
        if (line === owner.endLine && body.endsWith(")")) {
          body = body.slice(0, -1);
        }
      }
      if (owner && body.includes(`(${ANON_PREFIX}`)) {
        const source = this.readSource(this.programPath)?.split("\n");
        const original = source?.[line - 1];
        if (original !== undefined) {
          body =
            line === owner.startLine
              ? original.slice(owner.startColumn)
              : original;
        }
      }
      lines[i] = `${head}${file}:${lineText}: ${body}`;
    }
    return lines.join("\n");
  }

  private async programCounter(): Promise<ProgramCounter | undefined> {
    if (!this.driver?.suspended) return undefined;
    const value = (await this.evaluateJson(".dbg.pc[]")) as
      number[] | undefined;
    if (!value || value.length !== 4 || value[0] < 0) return undefined;
    return {
      index: value[0],
      length: value[1],
      depth: value[2],
      position: value[3],
    };
  }

  private async stepPosition(): Promise<StepPosition> {
    if (!this.driver) return { pos: undefined, trapped: false };
    const result = await this.sendForwarded(">");
    if (!this.driver.suspended) return { pos: undefined, trapped: false };
    const banner = suspendBanner(result.output);
    return {
      pos: parseCurrentPosition(
        this.cleanBacktrace(banner?.lines.join("\n") ?? result.output),
      ),
      trapped: result.trapped,
    };
  }

  private async atTrap(): Promise<boolean> {
    return (await this.evaluateJson(".dbg.atTrap[]")) === true;
  }

  private async moveFrame(up: boolean): Promise<number | undefined> {
    const result = await this.evaluate(up ? "`" : ".");
    return parseBacktrace(result.output)[0]?.index;
  }

  private async backtrace(): Promise<string> {
    if (!this.driver) return "";
    const result = await this.driver.sendCommand(".Q.bt[]", false);
    const trace = this.cleanBacktrace(result.output);
    if (this.driver.promptDepth < 3) return trace;
    const current = await this.evaluateJson(".dbg.current[]");
    return typeof current === "number" && current >= 0
      ? markCurrent(trace, current)
      : trace;
  }

  private async frames(): Promise<QFrame[]> {
    return parseBacktrace(await this.backtrace());
  }

  private async position(): Promise<QPosition | undefined> {
    return parseCurrentPosition(await this.backtrace());
  }

  private continueFromBreakpoint(): Promise<QCommandResult> {
    return this.sendForwarded(":");
  }
}

export { QDebugSession };
