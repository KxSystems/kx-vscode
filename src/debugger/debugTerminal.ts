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
import { assertTrust } from "../utils/trust";

const ENTER = "\r";
const BACKSPACE = "\x7f";
const CTRL_C = "\x03";
const ESC = "\x1b";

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

  public constructor(private readonly qProcess: QProcess) {
    this.qProcess.on("data", (text: string) => this.handleOutput(text));
    this.qProcess.on("exit", (code: number | null) =>
      this.closeEmitter.fire(code ?? 0),
    );
  }

  private handleOutput(text: string): void {
    if (this.opened) {
      this.writeOutput(text);
    } else {
      this.backlog.push(text);
    }
  }

  public open(): void {
    this.opened = true;
    for (const text of this.backlog) this.writeOutput(text);
    this.backlog = [];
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
        this.writeOutput(`^C\n${this.qProcess.prompt}`);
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
        this.writeOutput("\r\n");
        if (this.qProcess.busy) {
          this.qProcess.write(this.lineBuffer + "\n");
        } else {
          void this.qProcess
            .sendCommand(this.lineBuffer)
            .catch(() => undefined);
        }
        this.lineBuffer = "";
      } else if (ch === BACKSPACE) {
        if (this.lineBuffer.length > 0) {
          this.lineBuffer = this.lineBuffer.slice(0, -1);
          this.writeOutput("\b \b");
        }
      } else {
        this.lineBuffer += ch;
        this.writeOutput(ch);
      }
    }
  }

  private writeOutput(text: string): void {
    this.writeEmitter.fire(text.replace(/(?<!\r)\n/g, "\r\n"));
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
  // A workspace's launch.json can set `qExecutable` to a malicious executable,
  // so only allow debugging in trusted workspaces.
  assertTrust("Debugging q", QNotFoundError);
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

export function killDebugTerminal(): void {
  for (const session of terminals.values()) session.process.kill();
  terminals.clear();
}
