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

import * as assert from "assert";
import * as sinon from "sinon";
import * as vscode from "vscode";

import { createPanel } from "./provider.utils.test";
import { ChartEditorProvider } from "../../../../src/services/chartEditorProvider";
import * as utils from "../../../../src/utils/uriUtils";

describe("ChartEditorProvider", () => {
  let context: vscode.ExtensionContext;

  beforeEach(() => {
    context = <vscode.ExtensionContext>{};
  });

  afterEach(() => {
    sinon.restore();
  });

  describe("register", () => {
    it("should register the provider", () => {
      let result = undefined;
      sinon
        .stub(vscode.window, "registerCustomEditorProvider")
        .value(() => (result = true));
      ChartEditorProvider.register(context);
      assert.ok(result);
    });
  });

  describe("resolveCustomTextEditor", () => {
    it("should resolve", async () => {
      const provider = new ChartEditorProvider(context);
      const document = await vscode.workspace.openTextDocument({
        language: "kdbplot",
        content: "{}",
      });
      sinon.stub(utils, "getUri").value(() => "");
      const panel = createPanel();
      await assert.doesNotReject(
        provider.resolveCustomTextEditor(document, panel.panel),
      );
      panel.listeners.onDidReceiveMessage({});
      panel.listeners.onDidChangeViewState();
      panel.listeners.onDidDispose();
    });

    describe("content security policy (KXI-75749)", () => {
      async function html() {
        const provider = new ChartEditorProvider(context);
        const document = await vscode.workspace.openTextDocument({
          language: "kdbplot",
          content: "{}",
        });
        sinon.stub(utils, "getUri").value(() => "");
        const panel = createPanel();
        (<any>panel.panel.webview).cspSource = "vscode-webview-resource:";
        await provider.resolveCustomTextEditor(document, panel.panel);
        return panel.panel.webview.html;
      }

      it("should allow images only from data: URIs, and nothing else", async () => {
        const page = await html();
        const csp = /Content-Security-Policy" content="([^"]*)"/.exec(
          page,
        )?.[1];
        assert.ok(csp, "the page has a Content-Security-Policy");
        assert.match(csp, /default-src 'none'/);
        assert.match(csp, /img-src data:(;|$)/);
        assert.ok(!/https?:|\*|unsafe-/.test(csp), csp);
      });

      it("should tie its script and style to the page's one nonce", async () => {
        const page = await html();
        const nonces = [...page.matchAll(/nonce[="-]+([A-Za-z0-9]+)/g)].map(
          (match) => match[1],
        );
        assert.ok(nonces.length >= 4, "csp, style and script each carry one");
        assert.strictEqual(new Set(nonces).size, 1);
      });
    });
  });
});
