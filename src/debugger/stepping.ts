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
  parseBacktrace,
  parseCurrentPosition,
  type QPosition,
} from "./qBacktrace";
import type { QProcess } from "./qProcess";
import { trapKeyOf } from "./qText";
import {
  statementId,
  type ProgramStructure,
  type QStatement,
} from "./structureClient";
import type { Traps } from "./traps";

export const MAX_STEPS = 100000;

export type StepMode = "over" | "into" | "out";

export type StopKind = "breakpoint" | "step" | "exception" | "pause";

export type AdvanceOutcome =
  "breakpoint" | "exception" | "pause" | "exited" | "returned";

export interface ProgramCounter {
  index: number;
  length: number;
  depth: number;
  position: number;
}

export interface StepPosition {
  pos: QPosition | undefined;
  trapped: boolean;
}

export function isPhantomStep(
  prev: ProgramCounter | undefined,
  next: ProgramCounter | undefined,
): boolean {
  return (
    prev !== undefined &&
    next !== undefined &&
    prev.depth === next.depth &&
    next.length > 3 &&
    next.index === next.length - 3 &&
    next.index - prev.index > 2
  );
}

export interface StepContext {
  driver(): QProcess | undefined;
  topLevelPaused(): QStatement | undefined;
  programPath(): string;
  position(): Promise<QPosition | undefined>;
  stepPosition(): Promise<StepPosition>;
  programCounter(): Promise<ProgramCounter | undefined>;
  backtrace(): Promise<string>;
  resetFramePointer(): Promise<void>;
  mapToProgram(file?: string): string | undefined;
  programColumn(pos: QPosition | undefined): number | undefined;
  lineOf(pos: QPosition | undefined): number | undefined;
  ensureVirtualSource(name: string | undefined): Promise<void>;
  isBreakpointLine(file: string | undefined, line?: number): boolean;
  advanceStatement(stmt: QStatement, stepInto?: boolean): Promise<void>;
  pauseAfterStep(): Promise<void>;
  runStatements(): Promise<void>;
  reportStopped(reason: StopKind): Promise<void>;
  reportOuterStop(): Promise<void>;
  notify(message: string): void;
}

export class Stepper {
  public constructor(
    private readonly ctx: StepContext,
    private readonly structure: ProgramStructure,
    private readonly traps: Traps,
  ) {}

  private get driver(): QProcess | undefined {
    return this.ctx.driver();
  }

  public async stepOverTopLevel(stmt: QStatement): Promise<void> {
    if (!this.driver) return;
    await this.ctx.advanceStatement(stmt);

    if (this.driver.suspended) {
      if (await this.handleSuspension()) return;
    }
    await this.ctx.pauseAfterStep();
  }

  public async stepIntoTopLevel(stmt: QStatement): Promise<void> {
    if (!this.driver) return;
    await this.traps.armStepIn(
      this.ctx.programPath(),
      stmt.startLine,
      stmt.endLine,
      undefined,
    );
    await this.ctx.advanceStatement(stmt, true);

    if (this.driver.suspended) {
      if (this.driver.stopReason === "exception") {
        await this.ctx.reportStopped("exception");
        return;
      }

      const trace = await this.ctx.backtrace();
      await this.traps.recoverStepIn(parseBacktrace(trace));
      const pos = parseCurrentPosition(trace);
      await this.ctx.reportStopped(
        this.ctx.isBreakpointLine(this.ctx.mapToProgram(pos?.file), pos?.line)
          ? "breakpoint"
          : "step",
      );
      return;
    }

    await this.traps.recoverStepIn();
    await this.ctx.pauseAfterStep();
  }

  public async stepStatement(): Promise<void> {
    if (!(await this.beginStep((stmt) => this.stepOverTopLevel(stmt)))) return;
    const { start, leftStatement } = await this.stepOrigin();
    if (await this.stepUntil(leftStatement, true, "over", start?.index)) return;
    await this.ctx.pauseAfterStep();
  }

  public async stepInto(): Promise<void> {
    if (!(await this.beginStep((stmt) => this.stepIntoTopLevel(stmt)))) return;
    const { start, startLine, file, lambda, leftStatement } =
      await this.stepOrigin();
    await this.traps.armStepIn(
      file,
      startLine,
      startLine,
      lambda?.name || undefined,
      this.ctx.programColumn(start),
    );
    const startIndex = start?.index;
    const descended = (pos: QPosition | undefined) =>
      pos?.index !== undefined &&
      startIndex !== undefined &&
      pos.index > startIndex;
    if (
      await this.stepUntil(
        (pos) => descended(pos) || leftStatement(pos),
        true,
        "into",
      )
    ) {
      return;
    }
    await this.traps.recoverStepIn();
    await this.ctx.pauseAfterStep();
  }

  public async stepOut(): Promise<void> {
    if (!(await this.beginStep((stmt) => this.stepOverTopLevel(stmt)))) return;
    const startIndex = (await this.ctx.position())?.index;
    const returned = (pos: QPosition | undefined) =>
      pos?.index !== undefined &&
      startIndex !== undefined &&
      pos.index < startIndex;
    if (await this.stepUntil(returned, false, "out")) return;
    await this.traps.recoverStepIn();
    await this.ctx.pauseAfterStep();
  }

  public async handleSuspension(): Promise<boolean> {
    if (!this.driver) return false;
    if (this.driver.stopReason === "exception") {
      await this.ctx.reportStopped("exception");
      return true;
    }

    const outcome = await this.advanceToBreakpoint();
    if (outcome === "exited") return false;
    if (outcome === "returned") await this.ctx.reportOuterStop();
    else await this.ctx.reportStopped(outcome);
    return true;
  }

  public async advanceToBreakpoint(
    resumeLine?: number,
  ): Promise<AdvanceOutcome> {
    if (!this.driver) return "exited";
    const depth = this.driver.promptDepth;
    let leftResumeLine = false;
    let pos: QPosition | undefined;
    if (resumeLine === undefined) {
      pos = await this.ctx.position();
    } else {
      ({ pos, trapped: leftResumeLine } = await this.ctx.stepPosition());
    }
    let pc = await this.ctx.programCounter();
    let prevPc: ProgramCounter | undefined;
    const step = async () => {
      const next = await this.ctx.stepPosition();
      prevPc = pc;
      pc = await this.ctx.programCounter();
      if (next.trapped) leftResumeLine = true;
      return next.pos;
    };
    let guard = 0;
    while (this.driver.suspended && guard++ < MAX_STEPS) {
      if (this.driver.promptDepth < depth) return "returned";
      if (this.driver.stopReason === "exception") return "exception";
      if (resumeLine !== undefined && pos?.line === resumeLine) {
        if (!leftResumeLine) {
          pos = await step();
          continue;
        }
      } else if (resumeLine !== undefined) {
        leftResumeLine = true;
      }
      if (
        this.ctx.isBreakpointLine(
          this.ctx.mapToProgram(pos?.file),
          pos?.line,
        ) &&
        !isPhantomStep(prevPc, pc)
      ) {
        return "breakpoint";
      }
      pos = await step();
      if (
        pos === undefined &&
        this.driver.suspended &&
        this.driver.promptDepth >= depth
      ) {
        return "exception";
      }
    }
    if (this.driver.suspended) {
      this.ctx.notify(
        `Stopped searching for a breakpoint after ${MAX_STEPS} steps.\n`,
      );
      return "pause";
    }
    return "exited";
  }

  private async beginStep(
    topLevel: (stmt: QStatement) => Promise<void>,
  ): Promise<boolean> {
    const paused = this.ctx.topLevelPaused();
    if (paused) {
      await topLevel(paused);
      return false;
    }
    if (!this.driver?.suspended) {
      await this.ctx.runStatements();
      return false;
    }
    await this.ctx.resetFramePointer();
    return true;
  }

  private async stepOrigin() {
    const start = await this.ctx.position();
    if (start?.file === undefined) {
      await this.ctx.ensureVirtualSource(start?.name);
    }
    const startLine = this.ctx.lineOf(start);
    const file = this.ctx.mapToProgram(start?.file);
    const lambda =
      file && startLine !== undefined
        ? await this.structure.lambdaPathAt(
            file,
            startLine,
            this.ctx.programColumn(start),
          )
        : undefined;
    const separators =
      file && startLine !== undefined
        ? await this.structure.statementSeparators(file, startLine)
        : [];
    let prevId = statementId(separators, startLine, start?.col);
    const leftStatement = (pos: QPosition | undefined): boolean => {
      const line = this.ctx.lineOf(pos);
      if (line === undefined || line === lambda?.startLine) return false;
      const id = statementId(separators, line, pos?.col);
      if (line !== startLine || id !== prevId) return true;
      prevId = id;
      return false;
    };
    return { start, startLine, file, lambda, leftStatement };
  }

  private async enterTrap(
    pos: QPosition,
    mode: StepMode,
    startIndex?: number,
  ): Promise<"stopped" | "ignored" | number> {
    const file = this.ctx.mapToProgram(pos.file);
    if (this.ctx.isBreakpointLine(file, pos.line)) {
      await this.ctx.reportStopped("breakpoint");
      return "stopped";
    }
    if (mode !== "into") {
      const lambda =
        file !== undefined && pos.line !== undefined
          ? await this.structure.lambdaPathAt(file, pos.line)
          : undefined;
      if (
        lambda &&
        pos.index !== undefined &&
        (this.traps.armed.has(trapKeyOf(lambda)) ||
          (this.traps.stepIn.has(trapKeyOf(lambda)) &&
            startIndex !== undefined &&
            pos.index > startIndex))
      ) {
        return pos.index;
      }
      if (mode === "out") return "ignored";
    }
    await this.ctx.reportStopped("step");
    return "stopped";
  }

  private async stepUntil(
    stops: (pos: QPosition | undefined) => boolean,
    skipPhantoms = true,
    mode: StepMode = "over",
    startIndex?: number,
  ): Promise<boolean> {
    if (!this.driver) return false;
    const depth = this.driver.promptDepth;
    let pc = skipPhantoms ? await this.ctx.programCounter() : undefined;
    let pendingTrap = false;
    let trapIndex: number | undefined;
    let guard = 0;
    while (this.driver.suspended && guard++ < MAX_STEPS) {
      const { pos, trapped } = await this.ctx.stepPosition();
      if (!this.driver.suspended) break;
      if (this.driver.promptDepth < depth) {
        await this.ctx.reportOuterStop();
        return true;
      }
      if (this.driver.stopReason === "exception") {
        await this.ctx.reportStopped("exception");
        return true;
      }
      if (trapped) pendingTrap = true;
      if (skipPhantoms) {
        const prevPc = pc;
        pc = await this.ctx.programCounter();
        if (isPhantomStep(prevPc, pc) || (pc && pc.position < 0)) continue;
      }
      const trap = pendingTrap;
      pendingTrap = false;
      if (trapIndex !== undefined) {
        if (pos?.index === undefined || pos.index >= trapIndex) {
          if (
            this.ctx.isBreakpointLine(
              this.ctx.mapToProgram(pos?.file),
              pos?.line,
            )
          ) {
            await this.ctx.reportStopped("breakpoint");
            return true;
          }
          continue;
        }
        trapIndex = undefined;
      } else if (trap && pos) {
        const outcome = await this.enterTrap(pos, mode, startIndex);
        if (outcome === "stopped") return true;
        if (typeof outcome === "number") {
          trapIndex = outcome;
          continue;
        }
      }
      if (stops(pos)) {
        await this.ctx.reportStopped("step");
        return true;
      }
    }
    if (!this.driver.suspended) return false;
    this.ctx.notify(`Stopped stepping after ${MAX_STEPS} steps.\n`);
    await this.ctx.reportStopped("pause");
    return true;
  }
}
