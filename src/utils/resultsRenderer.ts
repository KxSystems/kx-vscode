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

import { ext } from "../extensionVariables";
import { formatColumnHeader } from "./columnHeader";
import { isBaseVersionGreaterOrEqual } from "./core";
import { decodeQUTF } from "./decode";
import { quoteField } from "./delimited";
import { StructuredTextResults } from "../models/queryResult";

export function convertToGrid(
  results: any,
  isInsights: boolean,
  connVersion?: string,
  isPython?: boolean,
  // A notebook cell output is not what the results panel exports
  updateResultsPanelCSV = true,
): any {
  let rowData = [];
  let columnDefs = [];

  if (
    (!isInsights && !isPython) ||
    /* TODO: Workaround for Python structuredText bug */
    (!isPython &&
      connVersion &&
      isBaseVersionGreaterOrEqual(connVersion, "1.12")) ||
    results.columns
  ) {
    rowData = updatedExtractRowData(results);
    columnDefs = updatedExtractColumnDefs(results);
  } else {
    results = isInsights ? (results.data ?? results) : results;
    const queryResult = isInsights ? results.rows : results;
    if (Array.isArray(queryResult[0])) {
      if (typeof queryResult[0][0] === "object") {
        rowData = queryResult[0].map((_, index) => {
          const row: any = {};
          queryResult.forEach((subArray: any[]) => {
            Object.assign(row, subArray[index]);
          });
          return row;
        });
      } else {
        rowData = queryResult.map((element: any) => ({ value: element }));
      }
    } else {
      rowData = queryResult;
    }

    rowData = rowData.map((row: any) => {
      const newRow = { ...row };
      Object.keys(newRow).forEach((key) => {
        if (typeof newRow[key] === "object" && newRow[key] !== null) {
          newRow[key] = newRow[key].toString();
        }
      });
      return newRow;
    });

    if (isInsights) {
      results.rows = rowData;
    }

    columnDefs = generateCoumnDefs(results, isInsights);
  }

  if (
    !columnDefs.some(
      (col: any) => col.field.toString().toLowerCase() === "index",
    )
  ) {
    rowData = rowData.map((row: any, index: any) => ({
      index,
      ...row,
    }));
    columnDefs.unshift({
      field: "index",
      headerName: "Index",
      cellDataType: "number",
      pinned: "left",
    });
  }

  if (updateResultsPanelCSV && rowData.length > 0) {
    ext.resultPanelCSV = convertToCsv(rowData).join("\n");
  }

  const gridOptions: any = {
    rowData: rowData,
    columnDefs: columnDefs,
  };

  return gridOptions;
}

export function updatedExtractRowData(results: StructuredTextResults) {
  const { columns } = results;
  const columnsArray = Array.isArray(columns) ? columns : [columns];

  let dataLength = 0;
  if (columnsArray.length > 0) {
    const firstColumnValues = columnsArray[0].values;
    if (Array.isArray(firstColumnValues)) {
      dataLength = firstColumnValues.length;
    } else {
      dataLength = 1;
    }
  }

  const rowData: { [key: string]: any }[] = Array.from(
    { length: dataLength },
    () => ({}),
  );

  columnsArray.forEach((column) => {
    const { name, values } = column;
    const valuesArray = Array.isArray(values) ? values.flat() : [values];
    valuesArray.forEach((value, index) => {
      rowData[index][name] = decodeQUTF(value);
    });
  });

  return rowData;
}

export function updatedExtractColumnDefs(results: StructuredTextResults) {
  const { columns } = results;

  const columnsArray = Array.isArray(columns) ? columns : [columns];

  const columnDefs = columnsArray.map((column) => {
    const sanitizedKey = sanitizeString(column.name);
    const cellDataType = kdbToAgGridCellType(column.type);
    // An attribute belongs with the type it qualifies: `s#1 2 3 arrives as a
    // plain longs column carrying `attributes: "s"`, which never reached the
    // header (KXI-73276).
    const type = column.attributes
      ? `${column.type} (${column.attributes})`
      : column.type;
    const headerName = formatColumnHeader(
      sanitizedKey,
      column.type ? type : undefined,
    );

    return {
      field: column.name,
      headerName: headerName,
      cellDataType,
      isKey: !!column.isKey,
    };
  });

  return columnDefs;
}

export function sanitizeString(value: any): any {
  if (value instanceof Array) {
    value = value.join(" ");
  }
  if (!isNaN(value)) {
    return value;
  }
  value = value.toString();
  value = value.trim();
  value = value.replace(/['"`]/g, "");
  value = value.replace(/\$\{/g, "");
  return value;
}

export function kdbToAgGridCellType(kdbType: string): string {
  const typeMapping: { [key: string]: string } = {
    boolean: "text",
    booleans: "text",
    guid: "text",
    byte: "number",
    short: "number",
    real: "number",
    float: "number",
    char: "text",
    symbol: "text",
    string: "text",
    date: "text",
    time: "time",
    timestamp: "datetime",
    timespan: "text",
    minute: "text",
    second: "text",
    month: "text",
  };

  return typeMapping[kdbType.toLowerCase()] || "text";
}

export function generateCoumnDefs(results: any, isInsights: boolean): any {
  if (isInsights) {
    if (results.rows.length === 0) {
      return Object.keys(results.meta).map((key: string) => {
        const sanitizedKey = sanitizeString(key);
        const type = results.meta[key];
        const headerName = formatColumnHeader(sanitizedKey, type);
        const cellDataType = kdbToAgGridCellType(type);
        return {
          field: sanitizedKey,
          headerName,
          cellDataType,
        };
      });
    } else {
      return Object.keys(results.rows[0]).map((key: string) => {
        const sanitizedKey = sanitizeString(key);
        const type = results.meta[key];
        const headerName = formatColumnHeader(sanitizedKey, type);
        const cellDataType =
          type != undefined ? kdbToAgGridCellType(type) : undefined;
        return {
          field: sanitizedKey,
          headerName,
          cellDataType,
        };
      });
    }
  } else {
    if (typeof results[0] === "string") {
      return results.map((key: string) => {
        const sanitizedKey = sanitizeString(key);
        const cellDataType = "text";
        return {
          field: sanitizedKey,
          headerName: sanitizedKey,
          cellDataType,
        };
      });
    }
    return Object.keys(results[0]).map((key: string) => {
      const sanitizedKey = sanitizeString(key);
      const cellDataType = "text";
      return { field: sanitizedKey, headerName: sanitizedKey, cellDataType };
    });
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function formatResult(queryResult: string | number): string {
  return queryResult !== ""
    ? `<p class="results-txt">${escapeHtml(queryResult.toString()).replace(/\n/g, "<br/>")}</p>`
    : "<p>No results to show</p>";
}

export function convertToCsv(data: any[]): string[] {
  const keys = Object.keys(data[0]);
  const header = keys.map((k) => normalize(k)).join(",");
  const rows = data.map((obj) =>
    keys.map((key) => normalize(obj[key])).join(","),
  );
  return [header, ...rows];
}

const Q_ESCAPES: Record<string, string> = {
  n: "\n",
  r: "\r",
  t: "\t",
  "\\": "\\",
  '"': '"',
};
const UTF8 = new TextDecoder("utf-8", { fatal: true });

function decodeOctal(octal: string) {
  try {
    return UTF8.decode(
      Uint8Array.from(octal.slice(1).split("\\"), (byte) =>
        Number.parseInt(byte, 8),
      ),
    );
  } catch {
    return octal;
  }
}

function unquote(text: string) {
  const match = /^"((?:[^"\\]|\\.)*)"$/s.exec(text);
  if (!match) return text;
  return match[1].replace(
    /((?:\\[0-7]{3})+)|\\(.)/gs,
    (matched, octal: string | undefined, escape: string) =>
      octal ? decodeOctal(octal) : (Q_ESCAPES[escape] ?? matched),
  );
}

function normalize(obj: any) {
  return quoteField(unquote(`${obj}`), ",");
}
