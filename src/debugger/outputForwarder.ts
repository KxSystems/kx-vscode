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

import { bannerStart, isTrapMarker } from "./qBacktrace";
import type { QProcess } from "./qProcess";

function couldBeSuspendPrefix(text: string): boolean {
  return (
    text === "" ||
    /^#\d*\s*$/.test(text) ||
    /^>{1,2}(\[\d*\]?\s?)?$/.test(text) ||
    /^ {1,2}(\[\d*\]?\s?)?$/.test(text)
  );
}

export function emitOnNewLine(driver: QProcess, text: string): void {
  driver.emit("data", (driver.atLineStart ? "" : "\n") + text);
}

export class LiveOutputForwarder {
  private held: string[] = [];
  private partial = "";
  private partialShown = false;
  private shownLine = "";
  private previous: string | undefined;
  private sawContent = false;

  public constructor(
    private readonly hideBanner: boolean,
    private readonly driver: QProcess,
  ) {}

  public push(chunk: string): void {
    const parts = chunk.split("\n");
    const tail = parts.pop() ?? "";
    for (const part of parts) this.pushLine(part);
    this.pushPartial(tail);
  }

  public finish(trapped: boolean): void {
    const lines = this.partial ? [...this.held, this.partial] : this.held;
    if (this.driver.suspended) {
      let start = bannerStart(lines, this.previous);
      if (!trapped && isTrapMarker(lines[start]) && start + 1 < lines.length) {
        start++;
      }
      this.emitLines(lines.slice(0, start));
    } else {
      this.emitLines(this.held);
      this.emit(this.partial);
    }
    this.held = [];
    this.partial = "";
  }

  private pushLine(text: string): void {
    if (this.partialShown) {
      this.partialShown = false;
      this.previous = this.shownLine + text;
      this.shownLine = "";
      this.emit(text + "\n");
      return;
    }
    const line = this.partial + text;
    this.partial = "";
    if (!this.hideBanner) {
      this.emit(line + "\n");
      return;
    }
    this.held.push(line);
    const start = bannerStart(this.held, this.previous);
    this.emitLines(this.held.slice(0, start));
    this.held = this.held.slice(start);
  }

  private pushPartial(text: string): void {
    if (text.length === 0) return;
    if (this.partialShown) {
      this.shownLine += text;
      this.emit(text);
      return;
    }
    this.partial += text;
    if (
      !this.hideBanner ||
      (this.held.length === 0 && !couldBeSuspendPrefix(this.partial))
    ) {
      this.partialShown = true;
      this.shownLine = this.partial;
      this.emit(this.partial);
      this.partial = "";
    }
  }

  private emitLines(lines: string[]): void {
    if (lines.length > 0) this.previous = lines[lines.length - 1];
    this.emit(lines.map((line) => line + "\n").join(""));
  }

  private emit(text: string): void {
    if (text.length === 0) return;
    if (!this.sawContent) {
      const stripped = text.replace(/^\n+/, "");
      if (stripped.length === 0) return;

      this.sawContent = true;
      emitOnNewLine(this.driver, stripped);
      return;
    }
    this.driver.emit("data", text);
  }
}
