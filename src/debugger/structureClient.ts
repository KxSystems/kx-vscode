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

import type { LanguageClient } from "vscode-languageclient/node";

import type { QLambdaTarget } from "./qText";
import type {
  LambdaSpan,
  LineIdentifier,
  StatementSeparator,
  StructureRequests,
} from "../../server/src/protocol";

export interface QStatement {
  startLine: number;
  startColumn: number;
  endLine: number;
  text: string;

  namespace: string;
}

export interface QLambdaPath extends QLambdaTarget {
  startLine: number;
  rootLine: number;
}

export type AnonymousName = (
  file: string,
  line: number,
  column: number,
) => string | undefined;

export interface ProgramStructure {
  lambdaPathAt(
    file: string,
    line1Based: number,
    column?: number,
    body?: boolean,
  ): Promise<QLambdaPath | undefined>;
  breakpointLambdaAt(
    file: string,
    line1Based: number,
  ): Promise<QLambdaPath | undefined>;
  statementLambdas(
    file: string,
    line1Based: number,
    column: number,
  ): Promise<QLambdaTarget[]>;
  rootLambdas(
    file: string,
    startLine1Based: number,
    endLine1Based: number,
  ): Promise<LambdaSpan[]>;
  topLevelStatements(file: string): Promise<QStatement[]>;
  statementSeparators(
    file: string,
    line1Based: number,
  ): Promise<StatementSeparator[]>;
  identifiersOnLines(
    file: string,
    startLine1Based: number,
    endLine1Based: number,
  ): Promise<LineIdentifier[]>;
}

export function statementAt(
  statements: QStatement[],
  line: number,
): QStatement | undefined {
  return statements.find((s) => line >= s.startLine && line <= s.endLine);
}

export function statementId(
  seps: StatementSeparator[],
  line: number | undefined,
  col: number | undefined,
): number {
  if (line === undefined) return 0;
  let id = 0;
  for (const s of seps) {
    if (s.line < line || (s.line === line && s.column <= (col ?? 0))) id++;
  }
  return id;
}

export function statementStart(
  seps: StatementSeparator[],
  lineText: string,
  line: number,
  col: number,
): number {
  let start = 0;
  for (const s of seps) {
    const before = s.line < line || (s.line === line && s.column < col);
    if (!before) continue;
    start = s.line === line ? s.column + 1 : 0;
  }
  while (
    start < lineText.length &&
    (lineText[start] === " " || lineText[start] === "\t")
  ) {
    start++;
  }
  return start;
}

export class StructureClient implements ProgramStructure {
  public constructor(
    private readonly getClient: () => LanguageClient | undefined,
    private readonly anonymousName: AnonymousName,
  ) {}

  public breakpointLambdaAt(
    file: string,
    line1Based: number,
  ): Promise<QLambdaPath | undefined> {
    return this.lambdaPathAt(file, line1Based, undefined, true);
  }

  public async lambdaPathAt(
    file: string,
    line1Based: number,
    column?: number,
    body?: boolean,
  ): Promise<QLambdaPath | undefined> {
    const result = await this.request(
      "kdb.qls.lambdaPath",
      { path: file, line: line1Based - 1, anonymous: true, column, body },
      null,
    );
    if (!result) return undefined;
    return {
      name: this.resolveName(
        file,
        result.name,
        result.rootLine,
        result.rootColumn,
      ),
      descentPath: result.path,
      startLine: result.startLine + 1,
      rootLine: result.rootLine + 1,
    };
  }

  public async statementLambdas(
    file: string,
    line1Based: number,
    column: number,
  ): Promise<QLambdaTarget[]> {
    const result = await this.request(
      "kdb.qls.statementLambdas",
      { path: file, line: line1Based - 1, column },
      [],
    );
    return result
      .map((target) => ({
        name: this.resolveName(
          file,
          target.name,
          target.rootLine,
          target.rootColumn,
        ),
        descentPath: target.path,
      }))
      .filter((target) => target.name !== "");
  }

  public async rootLambdas(
    file: string,
    startLine1Based: number,
    endLine1Based: number,
  ): Promise<LambdaSpan[]> {
    const result = await this.request(
      "kdb.qls.rootLambdas",
      {
        path: file,
        startLine: startLine1Based - 1,
        endLine: endLine1Based - 1,
      },
      [],
    );
    return result.map((span) => ({
      ...span,
      line: span.line + 1,
      endLine: span.endLine + 1,
    }));
  }

  public async topLevelStatements(file: string): Promise<QStatement[]> {
    const result = await this.request(
      "kdb.qls.topLevelStatements",
      { path: file },
      [],
    );
    return result.map((s) => ({
      startLine: s.startLine + 1,
      startColumn: s.startChar,
      endLine: s.endLine + 1,
      text: s.text,
      namespace: s.namespace,
    }));
  }

  public async statementSeparators(
    file: string,
    line1Based: number,
  ): Promise<StatementSeparator[]> {
    const result = await this.request(
      "kdb.qls.statementSeparators",
      { path: file, line: line1Based - 1 },
      [],
    );
    return result.map((s) => ({ line: s.line + 1, column: s.column }));
  }

  public identifiersOnLines(
    file: string,
    startLine1Based: number,
    endLine1Based: number,
  ): Promise<LineIdentifier[]> {
    return this.request(
      "kdb.qls.identifiersOnLines",
      {
        path: file,
        startLine: startLine1Based - 1,
        endLine: endLine1Based - 1,
      },
      [],
    );
  }

  private async request<M extends keyof StructureRequests>(
    method: M,
    params: StructureRequests[M][0],
    fallback: StructureRequests[M][1],
  ): Promise<StructureRequests[M][1]> {
    const client = this.getClient();
    if (!client) return fallback;
    try {
      return await client.sendRequest<StructureRequests[M][1]>(method, params);
    } catch {
      return fallback;
    }
  }

  private resolveName(
    file: string,
    name: string,
    rootLine: number,
    rootColumn: number | undefined,
  ): string {
    if (name !== "") return name;
    return this.anonymousName(file, rootLine + 1, rootColumn ?? 0) ?? "";
  }
}
