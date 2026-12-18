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

export type ValueView = [string, number];

export interface ShownValue {
  line: string;
  ref: number;
}

export interface EvaluateBody {
  result: string;
  variablesReference: number;
}

export function isValueView(value: unknown): value is ValueView {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "string" &&
    Number.isInteger(value[1])
  );
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

export function lastJson(output: string): unknown {
  const lines = output.trimEnd().split("\n");
  try {
    return JSON.parse(lines[lines.length - 1]);
  } catch {
    return undefined;
  }
}

export function errorLine(output: string): string {
  const lines = output.trim().split("\n");
  return lines.find((line) => line.trimStart().startsWith("'")) ?? lines[0];
}
