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

/**
 * A results column header, `name [type]`, as the KDB Results view, notebook
 * tables and the Data Explorer show it. Free of extension state, so the
 * webviews can use it too.
 */
export function formatColumnHeader(name: string, type?: string): string {
  return type ? `${name} [${type}]` : name;
}

/** Splits a header {@link formatColumnHeader} built back into its parts. */
export function splitColumnHeader(header: string): {
  name: string;
  type?: string;
} {
  const at = header.lastIndexOf(" [");
  return at > 0 && header.endsWith("]")
    ? { name: header.slice(0, at), type: header.slice(at + 2, -1) }
    : { name: header };
}
