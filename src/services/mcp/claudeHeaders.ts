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

import { existsSync } from "fs";
import { mkdir, rename, writeFile } from "fs/promises";
import { dirname, join } from "path";

import { claudeCodeHelpers } from "./agentConfigs";
import { ext } from "../../extensionVariables";

// Claude Code's entry has no token: its headersHelper prints this file each
// time Claude Code connects. So the token never has to reach claude, as an
// argument any user on the host could read or on stdin, which older versions
// don't read, and isn't kept in ~/.claude.json. The extension keeps the file
// in its own storage, readable only by the user, and rewrites it when the
// token changes, so Claude Code needs no new setup after a regenerate.

export function claudeHeadersFile(): string {
  return join(ext.context.globalStorageUri.fsPath, "mcp-headers.json");
}

// The headersHelper command. Claude Code runs it in a shell: on Windows that
// is cmd.exe, which has no cat, so the file is printed with type and its path
// double-quoted, which also works in PowerShell, where type is Get-Content.
// Elsewhere every character but letters, digits and / . _ - : is
// backslash-escaped.
export function claudeHeadersHelper(file = claudeHeadersFile()): string {
  if (process.platform === "win32") {
    return `type "${file.replace(/\//g, "\\")}"`;
  }
  return `cat ${file.replace(/[^\w/.:-]/g, (char) => `\\${char}`)}`;
}

// Written to a new file that then replaces the old one, so Claude Code never
// reads half of it, and so it is created readable only by the user
export async function writeClaudeHeaders(token: string): Promise<void> {
  const file = claudeHeadersFile();
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify({ Authorization: `Bearer ${token}` }), {
    mode: 0o600,
  });
  await rename(temp, file);
}

// Keeps the file in step with the token: rewritten when it exists, and made
// again when it has gone (the extension reinstalled, its storage cleared) while
// a Claude Code entry still reads it. Otherwise nothing is written, so the
// token isn't put on disk for users who don't use Claude Code. Returns whether
// the file was written.
export async function syncClaudeHeaders(token: string): Promise<boolean> {
  if (
    !existsSync(claudeHeadersFile()) &&
    !(await claudeCodeHelpers()).includes(claudeHeadersHelper())
  ) {
    return false;
  }
  await writeClaudeHeaders(token);
  return true;
}
