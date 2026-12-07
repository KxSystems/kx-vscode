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

import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

// The folder VS Code is opened on; see test/runE2E.ts.
export const WORKSPACE = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "test",
  "e2e",
  "workspace",
);

export const file = (name: string) =>
  vscode.Uri.file(path.join(WORKSPACE, name));

// The stand-in q records what it is sent next to the directory it runs in, so
// each REPL has its own transcript.
function transcript(folder = WORKSPACE) {
  const target = path.join(folder, ".transcript.log");
  return fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
}

// Where a REPL transcript currently ends, so a test can read only what a
// command adds to it rather than tearing REPLs down.
export const mark = (folder?: string) => transcript(folder).length;

export const since = (from: number, folder?: string) =>
  transcript(folder).slice(from);

// Everything the REPL was sent while `command` ran.
export async function runOnRepl(command: string, folder?: string) {
  const from = mark(folder);
  await vscode.commands.executeCommand(command);
  return since(from, folder);
}

// A KX terminal by name prefix: the REPL's carries the folder it is based in,
// a connection console the connection's short name.
export function terminal(name: string) {
  return vscode.window.terminals.find((found) => found.name.startsWith(name));
}

// Focusing a KX terminal is what makes its target active, so wait for VS Code
// to actually hand it focus before running anything.
export async function reveal(name: string) {
  const found = terminal(name);
  assert.ok(found, `no ${name} terminal is open`);
  found.show();
  await until(
    () => vscode.window.activeTerminal?.name.startsWith(name) === true,
    `${name} to be the active terminal`,
  );
  return found;
}

/**
 * What a terminal is showing. VS Code exposes no API for a terminal's buffer,
 * so this goes the way a user would: select all, copy, read it back. The
 * clipboard is the system one, so whatever was in it is put back afterwards.
 */
export async function terminalText(name: string) {
  const clipboard = await vscode.env.clipboard.readText();
  await reveal(name);
  await vscode.commands.executeCommand("workbench.action.terminal.selectAll");
  await vscode.commands.executeCommand(
    "workbench.action.terminal.copySelection",
  );
  const text = await vscode.env.clipboard.readText();
  await vscode.env.clipboard.writeText(clipboard);
  return text;
}

// Everything a notebook's cells are showing, decoded.
export function outputs(notebook: vscode.NotebookDocument) {
  return notebook
    .getCells()
    .map((cell) =>
      cell.outputs
        .flatMap((output) =>
          output.items.map((item) => Buffer.from(item.data).toString("utf8")),
        )
        .join("\n"),
    );
}

/**
 * What the completion list at a position offers, as plain strings. The
 * language server and the connected process both contribute to it, so this is
 * the merged list a user is shown.
 */
export async function completions(
  uri: vscode.Uri,
  position = new vscode.Position(0, 0),
) {
  const list = await vscode.commands.executeCommand<vscode.CompletionList>(
    "vscode.executeCompletionItemProvider",
    uri,
    position,
  );
  return (list?.items ?? []).map((item) =>
    typeof item.label === "string" ? item.label : item.label.label,
  );
}

/**
 * Long enough for something that should not happen to have happened.
 *
 * A test proving a negative — nothing was sent, nothing connected — has
 * nothing to wait for, so it waits for the command to have been able to do it
 * before deciding it did not.
 */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 250));

// Generous enough for a loaded CI runner; it only costs that long when
// something is actually wrong.
export async function until(
  condition: () => boolean,
  what: string | (() => string),
) {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (condition()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(
    `timed out waiting for ${typeof what === "string" ? what : what()}`,
  );
}

export async function activate() {
  const extension = vscode.extensions.getExtension("KX.kdb");
  assert.ok(extension, "the kdb extension is not installed in this window");
  await extension.activate();
}

/**
 * Opens a file and gives it the requested selection, or selects the whole file
 * when none is given.
 *
 * Both halves have to settle before a command can be run against it: a
 * selection is applied optimistically and then confirmed by the renderer, and
 * the extension only learns which editor is active through
 * onDidChangeActiveTextEditor. Acting too early runs the command against the
 * previous selection.
 */
export async function focus(uri: vscode.Uri, selection?: vscode.Selection) {
  const document = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(document, {
    preview: false,
  });
  const wanted = selection ?? new vscode.Selection(0, 0, document.lineCount, 0);
  editor.selection = wanted;

  await until(
    () => {
      const active = vscode.window.activeTextEditor;
      return (
        active?.document.uri.toString() === uri.toString() &&
        active.selection.isEqual(wanted)
      );
    },
    `${path.basename(uri.fsPath)} to be focused with the requested selection`,
  );

  return editor;
}

function positionOf(document: vscode.TextDocument, text: string) {
  const offset = document.getText().indexOf(text);
  assert.notStrictEqual(offset, -1, `${text} is not in ${document.fileName}`);
  return document.positionAt(offset);
}

export async function caretAt(uri: vscode.Uri, text: string) {
  const document = await vscode.workspace.openTextDocument(uri);
  const caret = positionOf(document, text);
  return focus(uri, new vscode.Selection(caret, caret));
}

export async function selectionOf(uri: vscode.Uri, text: string) {
  const document = await vscode.workspace.openTextDocument(uri);
  const start = positionOf(document, text);
  return focus(
    uri,
    new vscode.Selection(
      start,
      document.positionAt(document.offsetAt(start) + text.length),
    ),
  );
}

export async function lastLineOf(uri: vscode.Uri) {
  const document = await vscode.workspace.openTextDocument(uri);
  const caret = new vscode.Position(document.lineCount - 1, 0);
  return focus(uri, new vscode.Selection(caret, caret));
}

// The q language server runs as its own process, so the first request has to
// wait for it. Symbols are the cheapest proof it is answering.
export async function waitForLanguageServer(uri: vscode.Uri) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const symbols = await vscode.commands.executeCommand<
      vscode.DocumentSymbol[]
    >("vscode.executeDocumentSymbolProvider", uri);
    if (symbols?.length) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail("the language server did not answer");
}

/**
 * Runs every cell of a notebook on the KX kernel, and waits for each to show
 * what came back. The outputs are cleared first, so what is waited for is this
 * run's and not a previous one's.
 */
export async function executeNotebook(notebook: vscode.NotebookDocument) {
  await vscode.window.showNotebookDocument(notebook);
  await vscode.commands.executeCommand("notebook.selectKernel", {
    id: "kx-notebook-1",
    extension: "KX.kdb",
  });
  await vscode.commands.executeCommand("notebook.clearAllCellsOutputs");
  await until(
    () => notebook.getCells().every((cell) => cell.outputs.length === 0),
    "the previous outputs to be cleared",
  );
  await vscode.commands.executeCommand("notebook.execute");
  await until(
    () => notebook.getCells().every((cell) => cell.outputs.length > 0),
    `every cell of ${path.basename(notebook.uri.path)} to show its result`,
  );
  return outputs(notebook);
}

/**
 * Closes a notebook without saving what running it changed, so a fixture is
 * left as committed and closing the window raises no save prompt.
 */
export async function discardNotebook(notebook: vscode.NotebookDocument) {
  if (notebook.isClosed) {
    return;
  }
  await vscode.window.showNotebookDocument(notebook);
  await vscode.commands.executeCommand(
    "workbench.action.revertAndCloseActiveEditor",
  );
}

export const SETTINGS = path.join(WORKSPACE, ".vscode", "settings.json");

export function keepSettings() {
  const original = fs.readFileSync(SETTINGS, "utf8");
  return async () => {
    const current = fs.readFileSync(SETTINGS, "utf8");
    if (current === original) {
      return;
    }
    fs.writeFileSync(SETTINGS, original);
    const expected = JSON.parse(original);
    const changed = JSON.parse(current);
    const keys = Object.keys({ ...changed, ...expected }).filter(
      (key) => JSON.stringify(changed[key]) !== JSON.stringify(expected[key]),
    );
    await until(
      () =>
        keys.every(
          (key) =>
            JSON.stringify(
              vscode.workspace.getConfiguration().inspect(key)?.workspaceValue,
            ) === JSON.stringify(expected[key]),
        ),
      `the workspace settings to be restored: ${keys.join(", ")}`,
    );
  };
}

export const assigned = (map: "connectionMap" | "targetMap" | "timeoutMap") =>
  (vscode.workspace.getConfiguration("kdb").inspect(map)?.workspaceValue ??
    {}) as { [key: string]: string | number };

export async function assign(
  map: "connectionMap" | "targetMap" | "timeoutMap",
  entries: { [key: string]: string | number | undefined },
) {
  await vscode.workspace
    .getConfiguration("kdb")
    .update(
      map,
      { ...assigned(map), ...entries },
      vscode.ConfigurationTarget.Workspace,
    );
}

export function scratch(name: string) {
  const folder = `scratch-${name}`;
  const directory = path.join(WORKSPACE, folder);
  return {
    directory,
    uri: (file: string) => vscode.Uri.file(path.join(directory, file)),
    relative: (file: string) => `${folder}/${file}`,
    write: (file: string, content: string) => {
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, file), content);
      return vscode.Uri.file(path.join(directory, file));
    },
    clear: () => fs.rmSync(directory, { recursive: true, force: true }),
  };
}
