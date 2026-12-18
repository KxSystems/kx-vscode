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

import { funcName, type QFrame } from "./qBacktrace";
import type { QCommandResult } from "./qProcess";
import {
  dbgCall,
  qText,
  stripLeadingDots,
  trapKeyOf,
  type QLambdaTarget,
} from "./qText";
import type { ProgramStructure } from "./structureClient";

export interface TrapContext {
  suspended(): boolean;
  programPath(): string;
  evaluate(expr: string): Promise<QCommandResult>;
  evaluateName(expr: string): Promise<string | undefined>;
  frames(): Promise<QFrame[]>;
}

export interface SyncOptions {
  armOnly?: boolean;
  skipKeys?: Set<string>;
}

export class Traps {
  public readonly armed = new Map<string, QLambdaTarget>();

  public readonly stepIn = new Map<string, QLambdaTarget>();

  public constructor(
    private readonly ctx: TrapContext,
    private readonly structure: ProgramStructure,
    private readonly breakpoints: ReadonlyMap<string, number[]>,
  ) {}

  public all(): QLambdaTarget[] {
    return [...this.armed.values(), ...this.stepIn.values()];
  }

  public clear(): void {
    this.armed.clear();
    this.stepIn.clear();
  }

  public async syncBreakpoints(
    throughLine: number,
    opts: SyncOptions = {},
  ): Promise<void> {
    const programPath = this.ctx.programPath();
    const wanted = new Set<string>();
    for (const [file, lines] of this.breakpoints) {
      const isProgram = file === programPath;
      for (const line of lines) {
        const lambda = await this.structure.breakpointLambdaAt(file, line);
        if (!lambda || lambda.name === "") continue;

        let name = lambda.name;
        if (!isProgram) {
          const resolved = await this.ctx.evaluateName(
            `.dbg.resolveName[${qText(file)};${qText(lambda.name)}]`,
          );
          if (resolved === undefined) continue;
          name = resolved;
        }
        const target = { name, descentPath: lambda.descentPath };
        const key = trapKeyOf(target);
        wanted.add(key);

        if (isProgram && lambda.rootLine > throughLine) continue;
        if (this.armed.has(key)) {
          const stillTrapped = await this.ctx.evaluate(
            dbgCall("trapped", target),
          );
          if (!stillTrapped.errored && stillTrapped.output.trim() === "1b") {
            continue;
          }
          this.armed.delete(key);
        }

        if (this.stepIn.delete(key)) {
          this.armed.set(key, target);
          continue;
        }
        if (opts.skipKeys?.has(key)) continue;
        const res = await this.ctx.evaluate(dbgCall("bs", target));
        if (!res.errored) this.armed.set(key, target);
      }
    }

    if (opts.armOnly) return;
    for (const [key, target] of [...this.armed]) {
      if (wanted.has(key)) continue;
      await this.disarm(target);
      this.armed.delete(key);
    }
  }

  public async armStepIn(
    file: string | undefined,
    startLine: number | undefined,
    endLine: number | undefined,
    enclosingFn: string | undefined,
    column?: number,
  ): Promise<void> {
    if (file === undefined || startLine === undefined) return;

    const names = await this.structure.identifiersOnLines(
      file,
      startLine,
      endLine ?? startLine,
    );
    for (const { name, canon } of names) {
      if (canon === enclosingFn) continue;
      const target =
        (await this.resolveLocalTarget(enclosingFn, name)) ??
        (await this.resolveBoundTarget(enclosingFn, name)) ??
        (await this.resolveGlobalTarget(canon));
      if (target) await this.armStepInTrap(target);
    }
    if (enclosingFn === undefined || column === undefined) return;
    for (const target of await this.structure.statementLambdas(
      file,
      startLine,
      column,
    )) {
      await this.armStepInTrap(target);
    }
  }

  public async armStepInTrap(target: QLambdaTarget): Promise<void> {
    const key = trapKeyOf(target);
    if (this.stepIn.has(key) || this.armed.has(key)) return;
    const res = await this.ctx.evaluate(dbgCall("bs", target));
    if (!res.errored) this.stepIn.set(key, target);
  }

  public async recoverStepIn(frames?: QFrame[]): Promise<void> {
    if (this.stepIn.size === 0) return;
    const onStack = new Set<string>();
    if (this.ctx.suspended()) {
      for (const f of frames ?? (await this.ctx.frames())) {
        const name = funcName(f.text);
        if (name) onStack.add(stripLeadingDots(name));
      }
    }
    for (const [key, target] of [...this.stepIn]) {
      if (
        onStack.has(stripLeadingDots(target.name)) ||
        (target.backtraceName !== undefined &&
          onStack.has(stripLeadingDots(target.backtraceName)))
      ) {
        continue;
      }
      await this.disarm(target);
      this.stepIn.delete(key);
    }
  }

  private async disarm(target: QLambdaTarget): Promise<void> {
    await this.ctx.evaluate(dbgCall("bu", target));
  }

  private async resolveLocalTarget(
    enclosingFn: string | undefined,
    name: string,
  ): Promise<QLambdaTarget | undefined> {
    if (enclosingFn === undefined) return undefined;
    const res = await this.ctx.evaluate(
      `.dbg.childIndex[\`${enclosingFn};${name}]`,
    );
    if (res.errored || !/^\d+$/.test(res.output.trim())) return undefined;
    return { name: enclosingFn, descentPath: [Number(res.output.trim())] };
  }

  private async resolveBoundTarget(
    enclosingFn: string | undefined,
    name: string,
  ): Promise<QLambdaTarget | undefined> {
    if (enclosingFn === undefined) return undefined;
    const bound = await this.ctx.evaluateName(`.dbg.bound[${name}]`);
    if (
      bound === undefined ||
      stripLeadingDots(bound) === stripLeadingDots(enclosingFn)
    ) {
      return undefined;
    }
    return this.resolveGlobalTarget(bound);
  }

  private async resolveGlobalTarget(
    name: string,
  ): Promise<QLambdaTarget | undefined> {
    const res = await this.ctx.evaluate(
      `.dbg.trappable ${dbgCall("nested", { name, descentPath: [] })}`,
    );
    if (res.errored || res.output.trim() !== "1b") return undefined;

    const backtraceName = await this.ctx.evaluateName(
      dbgCall("traceName", { name, descentPath: [] }),
    );
    if (backtraceName && backtraceName !== name) {
      const same = await this.ctx.evaluate(
        `(get\`${name})~@[get;\`${backtraceName};::]`,
      );
      if (!same.errored && same.output.trim() === "1b") {
        return { name: backtraceName, descentPath: [], backtraceName };
      }
    }
    return { name, descentPath: [], backtraceName };
  }
}
