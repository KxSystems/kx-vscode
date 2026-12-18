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

import * as path from "path";
import * as vscode from "vscode";

import { QProcess } from "./qProcess";
import { QNotFoundError } from "../classes/replConnection";
import { showSetupError } from "../commands/setupCommand";
import { getEnvironment } from "../utils/core";
import { moduleSearchPath } from "../utils/replPath";

const ENTER = "\r";
const BACKSPACE = "\x7f";
const CTRL_C = "\x03";
const ESC = "\x1b";

const FOCUS_FALLBACK_MS = 2000;

const ASTRAL_START = 0x10000;

export const DEBUG_TYPE = "q";

const WIDE_BMP: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x2329, 0x232a],
  [0x2e80, 0x303e],
  [0x3040, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
];

function widthOf(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code >= ASTRAL_START) return 2;
  return WIDE_BMP.some(([low, high]) => code >= low && code <= high) ? 2 : 1;
}

function columnsOf(text: string): number {
  let columns = 0;
  for (const ch of text) columns += widthOf(ch);
  return columns;
}

export interface DebugTerminal {
  process: QProcess;
  terminal: vscode.Terminal;
  ready: Promise<void>;
  cwd: string;
  executable: string;
}

class DebugPty implements vscode.Pseudoterminal {
  private readonly writeEmitter = new vscode.EventEmitter<string>();
  private readonly closeEmitter = new vscode.EventEmitter<number>();
  public readonly onDidWrite = this.writeEmitter.event;
  public readonly onDidClose = this.closeEmitter.event;

  private lineBuffer = "";
  private opened = false;
  private backlog: string[] = [];
  private prevCharWasCR = false;
  private tail = "";
  private promptShown = false;
  private columns = 0;

  public constructor(private readonly qProcess: QProcess) {
    this.qProcess.on("data", (text: string) => this.handleOutput(text));
    this.qProcess.on("prompt", () => this.showPrompt());
    this.qProcess.on("exit", (code: number | null) =>
      this.closeEmitter.fire(code ?? 0),
    );
  }

  private handleOutput(text: string): void {
    if (text.length === 0) return;
    const start = this.promptShown && !/^[\r\n]/.test(text) ? "\n" : "";
    this.promptShown = false;
    this.writeOutput(start + text);
  }

  private showPrompt(): void {
    const prompt = this.qProcess.prompt;
    const line = prompt + this.lineBuffer;
    if (this.tail !== line) {
      this.emit(this.redraw(prompt, line));
      this.tail = line;
    }
    this.promptShown = true;
  }

  private redraw(prompt: string, line: string): string {
    if (this.tail === prompt) return this.lineBuffer;
    if (this.tail === "") return line;
    if (this.tail === this.lineBuffer && this.columns > 0) {
      return this.eraseTail() + line;
    }
    return "\n" + line;
  }

  private eraseTail(): string {
    const rows = Math.floor((columnsOf(this.tail) - 1) / this.columns);
    return rows > 0 ? `\r\x1b[${rows}A\x1b[J` : "\r\x1b[K";
  }

  public open(dimensions?: vscode.TerminalDimensions): void {
    this.opened = true;
    if (dimensions) this.setDimensions(dimensions);
    for (const text of this.backlog) this.writeEmitter.fire(text);
    this.backlog = [];
  }

  public setDimensions(dimensions: vscode.TerminalDimensions): void {
    this.columns = dimensions.columns;
  }

  public close(): void {
    this.qProcess.kill();
  }

  public handleInput(data: string): void {
    if (this.qProcess.exited) return;

    if (data === CTRL_C) {
      if (this.qProcess.busy) {
        this.qProcess.interrupt();
      } else {
        this.lineBuffer = "";
        this.writeOutput("^C\n");
        this.showPrompt();
      }
      return;
    }

    if (data.startsWith(ESC)) return;

    for (const ch of data) {
      if (ch === "\n" && this.prevCharWasCR) {
        this.prevCharWasCR = false;
        continue;
      }
      this.prevCharWasCR = ch === ENTER;

      if (ch === ENTER || ch === "\n") {
        this.promptShown = false;
        this.writeOutput("\r\n");
        void this.qProcess.sendInput(this.lineBuffer).catch(() => undefined);
        this.lineBuffer = "";
      } else if (ch === BACKSPACE) {
        const last = Array.from(this.lineBuffer).at(-1);
        if (last !== undefined) {
          this.lineBuffer = this.lineBuffer.slice(0, -last.length);
          this.tail = this.tail.slice(0, -last.length);
          const back = "\b".repeat(columnsOf(last));
          this.emit(back + " ".repeat(back.length) + back);
        }
      } else {
        this.lineBuffer += ch;
        this.writeOutput(ch);
      }
    }
  }

  private writeOutput(text: string): void {
    const end = text.lastIndexOf("\n");
    this.tail = end < 0 ? this.tail + text : text.slice(end + 1);
    this.emit(text);
  }

  private emit(text: string): void {
    const converted = text.replace(/(?<!\r)\n/g, "\r\n");
    if (this.opened) {
      this.writeEmitter.fire(converted);
    } else {
      this.backlog.push(converted);
    }
  }
}

const terminals = new Map<string, DebugTerminal>();

function debugEnvironment(cwd: string) {
  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(cwd));
  const { qBinPath, qBinKdbX, ...env } = getEnvironment(folder);
  if (qBinKdbX) {
    env.QPATH = moduleSearchPath(cwd, env.QPATH, env.QHOME);
  }
  return { qBinPath, env, folder };
}

export function debugWorkingDirectory(program: string, cwd?: string): string {
  if (cwd) return cwd;
  const folder = path.isAbsolute(program)
    ? vscode.workspace.getWorkspaceFolder(vscode.Uri.file(program))
    : undefined;
  return folder?.uri.fsPath ?? path.dirname(program);
}

export function getOrCreateDebugTerminal(
  cwd: string,
  qExecutable?: string,
): DebugTerminal {
  const { qBinPath, env, folder } = debugEnvironment(cwd);
  const executable = qExecutable || qBinPath;
  if (!executable) {
    void showSetupError(folder);
    throw new QNotFoundError("no q was found.");
  }

  const existing = terminals.get(cwd);
  if (
    existing &&
    !existing.process.exited &&
    existing.executable === executable
  ) {
    return existing;
  }
  existing?.process.kill();

  const qProcess = new QProcess(executable, [], cwd, env);
  const terminal = vscode.window.createTerminal({
    name: `q Debug (${path.basename(cwd) || cwd})`,
    pty: new DebugPty(qProcess),
    isTransient: true,
  });
  const session: DebugTerminal = {
    process: qProcess,
    terminal,
    ready: qProcess.ready,
    cwd,
    executable,
  };
  terminals.set(cwd, session);
  qProcess.on("exit", () => {
    if (terminals.get(cwd) === session) terminals.delete(cwd);
  });
  return session;
}

export function focusAfterStop(terminal: vscode.Terminal): vscode.Disposable {
  let done = false;
  const cancel = () => {
    done = true;
    listener.dispose();
    clearTimeout(timer);
  };
  const focus = () => {
    if (done) return;
    cancel();
    terminal.show(false);
  };
  const listener = vscode.debug.onDidChangeActiveStackItem((item) => {
    if (
      item instanceof vscode.DebugStackFrame &&
      item.session.type === DEBUG_TYPE
    ) {
      focus();
    }
  });
  const timer = setTimeout(focus, FOCUS_FALLBACK_MS);
  timer.unref?.();
  return new vscode.Disposable(cancel);
}

export function killDebugTerminal(): void {
  for (const session of terminals.values()) session.process.kill();
  terminals.clear();
}
