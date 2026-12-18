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

import type { LambdaSpan } from "../../server/src/protocol";

export interface QLambdaTarget {
  name: string;
  descentPath: number[];

  backtraceName?: string;
}

export const ANON_PREFIX = ".dbg.a";

export const CAPTURE = ".dbg.v::(";

export const NAMESPACE_PROBE = '.dbg.ns:string system"d"';

const SAFE_LOOKUP_RE = /^[.a-zA-Z][\w.]*$/;

export function isSafeLookup(expression: string): boolean {
  return SAFE_LOOKUP_RE.test(expression.trim());
}

export function isConsoleCommand(text: string): boolean {
  return text.endsWith(";") || text.startsWith("\\") || /^[kps]\)/.test(text);
}

export function withoutComment(text: string): string {
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') {
      quoted = true;
    } else if (c === "/" && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text;
}

export function qText(value: string): string {
  return `(),"${value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")}"`;
}

export function anonKey(line: number, column: number): string {
  return `${line}:${column}`;
}

export function offsetIn(
  stmt: { startLine: number; startColumn: number; text: string },
  line: number,
  column: number,
): number {
  const lines = stmt.text.split("\n");
  const row = line - stmt.startLine;
  let offset = 0;
  for (let i = 0; i < row; i++) offset += lines[i].length + 1;
  return offset + (row === 0 ? column - stmt.startColumn : column);
}

export function sliceLines(lines: string[], span: LambdaSpan): string {
  if (span.line === span.endLine) {
    return lines[span.line - 1].slice(span.column, span.endColumn);
  }
  return [
    lines[span.line - 1].slice(span.column),
    ...lines.slice(span.line, span.endLine - 1),
    lines[span.endLine - 1].slice(0, span.endColumn),
  ].join("\n");
}

export function blankOut(text: string, alias: string): string {
  const parts = text.split("\n");
  const last = parts.length - 1;
  return parts
    .map((part, i) => {
      const open = i === 0 ? `(${alias}` : "";
      const close = i === last ? ")" : "";
      const gap = Math.max(0, part.length - open.length - close.length);
      return open + " ".repeat(gap) + close;
    })
    .join("\n");
}

export function qLongList(nums: number[]): string {
  return `\`long$(${nums.join(";")})`;
}

export function qSymbolVector(names: string[]): string {
  if (names.length === 0) return "`symbol$()";
  if (names.length === 1) return `enlist \`${names[0]}`;
  return "`" + names.join("`");
}

export function qIdentVector(names: string[]): string {
  if (names.length === 1) return `enlist ${names[0]}`;
  return `(${names.join(";")})`;
}

export function stripLeadingDots(name: string): string {
  return name.replace(/^\.+/, "");
}

export function trapKeyOf(target: QLambdaTarget): string {
  return `${stripLeadingDots(target.name)}#${target.descentPath.join(",")}`;
}

export function dbgCall(fn: string, target: QLambdaTarget): string {
  return `.dbg.${fn}[\`${target.name};${qLongList(target.descentPath)}]`;
}
