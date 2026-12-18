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

import { workspace } from "vscode";

import { MessageKind, notify } from "./notifications";

const logger = "trust";

/**
 * The message shown when and action is refused because workspace is not trusted.
 * @param action What was refused, e.g. "Starting a REPL"
 * @returns The message
 */
export function untrustedMessage(action: string) {
  return `${action} is disabled in a restricted workspace. Trust this workspace to use it.`;
}

/**
 * Gate for anything that starts a local process, or runs a program a workspace
 * can choose: a q binary, a debugger, a shell. A restricted workspace is
 * opened to read, not to run, so the extension must not do these for it.
 * @param action What is about to happen, for the message shown when refused
 * @returns Whether the workspace is trusted and the action may go ahead
 */
export function requireTrust(action: string): boolean {
  if (workspace.isTrusted) {
    return true;
  }
  notify(untrustedMessage(action), MessageKind.WARNING, { logger });
  return false;
}

/**
 * {@link requireTrust} for code that cannot just return: throws when the
 * workspace is not trusted.
 * @param action What is about to happen, for the message shown when refused
 * @param error The error to throw, so callers can keep their own handling of it
 */
export function assertTrust(
  action: string,
  error: new (message: string) => Error = Error,
): void {
  if (!requireTrust(action)) {
    throw new error(untrustedMessage(action));
  }
}
