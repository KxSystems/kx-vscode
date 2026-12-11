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
 * A reply to an agent in fewer tokens than JSON, after TOON: a field per line
 * as `key: value`, an object's fields indented under its key, and a list of
 * records as one header naming their fields, `key[n]{a,b}:`, then one
 * comma-separated line per record. A list of plain values goes on one line,
 * `key[n]: a,b`. Undefined fields are left out.
 */
export type CompactValue =
  | string
  | number
  | boolean
  | undefined
  | CompactValue[]
  | { [key: string]: CompactValue };

type Fields = { [key: string]: CompactValue };

// A value that would read as something else is quoted, as JSON quotes it:
// empty, a line break, space at an edge, or a number or boolean's look; and
// in a comma-separated row, a comma or quote. On its own line a value keeps
// its quotes and commas, so q code reads as it is.
function scalar(value: string | number | boolean, inRow = false): string {
  if (typeof value !== "string") return String(value);
  const quote =
    value === "" ||
    /[\n\r]|^\s|\s$|^(true|false|-?\d+(\.\d+)?([eE][-+]?\d+)?)$/.test(value) ||
    (inRow && /[,"]/.test(value));
  return quote ? JSON.stringify(value) : value;
}

function isFields(value: CompactValue): value is Fields {
  return typeof value === "object" && !Array.isArray(value);
}

// A list of records: every item an object of plain values
function recordFields(items: CompactValue[]): string[] | undefined {
  if (!items.length || !items.every(isFields)) return undefined;
  const keys: string[] = [];
  for (const item of items as Fields[]) {
    for (const [key, value] of Object.entries(item)) {
      if (value !== undefined && typeof value === "object") return undefined;
      if (value !== undefined && !keys.includes(key)) keys.push(key);
    }
  }
  return keys;
}

function lines(fields: Fields, indent: string): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      const keys = recordFields(value);
      if (keys) {
        out.push(`${indent}${key}[${value.length}]{${keys.join(",")}}:`);
        for (const item of value as Fields[]) {
          const cells = keys.map((k) => {
            const cell = item[k];
            return cell === undefined ? "" : scalar(cell as string, true);
          });
          out.push(`${indent}  ${cells.join(",")}`);
        }
      } else if (
        value.every((item) => !isFields(item) && !Array.isArray(item))
      ) {
        const items = value.filter((item) => item !== undefined);
        out.push(
          `${indent}${key}[${items.length}]: ${items
            .map((item) => scalar(item as string, true))
            .join(",")}`,
        );
      } else {
        // Mixed or nested: rare enough that an item a line as JSON serves
        out.push(`${indent}${key}[${value.length}]:`);
        for (const item of value) {
          out.push(`${indent}  ${JSON.stringify(item)}`);
        }
      }
    } else if (isFields(value)) {
      out.push(`${indent}${key}:`, ...lines(value, `${indent}  `));
    } else {
      out.push(`${indent}${key}: ${scalar(value)}`);
    }
  }
  return out;
}

/** `fields` as a compact reply, a line each */
export function compact(fields: Fields): string {
  return lines(fields, "").join("\n");
}
