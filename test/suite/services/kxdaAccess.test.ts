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

import { fakeContext } from "./mcp/fakeContext";
import { ext } from "../../../src/extensionVariables";
import {
  isBackendAllowed,
  LOAD_BACKEND,
  loadBackendSetting,
  mayWriteBackend,
  removeAllBackendAccess,
  setBackendAllowed,
  UPDATE_BACKEND,
  updateBackendAccessOnEdit,
} from "../../../src/services/kxdaAccess";

describe("kxdaAccess", () => {
  let setting: string | undefined;
  let ask: sinon.SinonStub;
  let context: typeof ext.context;

  beforeEach(() => {
    context = ext.context;
    ext.context = fakeContext();
    setting = undefined;
    sinon.stub(vscode.workspace, "getConfiguration").returns(<any>{
      get: (_key: string, fallback: string) => setting ?? fallback,
    });
    ask = sinon.stub(vscode.window, "showInformationMessage");
  });

  afterEach(() => {
    ext.context = context;
    sinon.restore();
  });

  describe("loadBackendSetting", () => {
    it("is ask by default and for an unknown value", () => {
      assert.strictEqual(loadBackendSetting(), "ask");
      setting = "sometimes";
      assert.strictEqual(loadBackendSetting(), "ask");
    });

    it("reads always and never", () => {
      setting = "always";
      assert.strictEqual(loadBackendSetting(), "always");
      setting = "never";
      assert.strictEqual(loadBackendSetting(), "never");
    });
  });

  describe("mayWriteBackend", () => {
    it("allows it without asking when set to always", async () => {
      setting = "always";
      assert.strictEqual(await mayWriteBackend("dev", "/p"), true);
      sinon.assert.notCalled(ask);
    });

    it("refuses it without asking when set to never, even if saved", async () => {
      await setBackendAllowed("dev", true);
      setting = "never";
      assert.strictEqual(await mayWriteBackend("dev", "/p"), false);
      sinon.assert.notCalled(ask);
    });

    it("asks in a modal naming the connection and the path", async () => {
      ask.resolves(undefined);
      await mayWriteBackend("dev", "/h/.kx/mod/kxda/init.q");
      sinon.assert.calledOnce(ask);
      const [message, options, button] = ask.firstCall.args;
      assert.match(message, /^Install and load the kxda module on dev\?$/);
      assert.strictEqual(options.modal, true);
      assert.match(
        options.detail,
        /^The Data Explorer needs the kxda q module to work\./,
      );
      assert.match(options.detail, /installs it at/);
      assert.match(options.detail, /\/h\/\.kx\/mod\/kxda\/init\.q/);
      assert.doesNotMatch(options.detail, /none of your data|remembered/);
      assert.strictEqual(button, LOAD_BACKEND);
    });

    it("asks to update an older copy of its own, saying so", async () => {
      ask.resolves(undefined);
      await mayWriteBackend("dev", "/h/.kx/mod/kxda/init.q", true);
      const [message, options, button] = ask.firstCall.args;
      assert.match(message, /^Update and load the kxda module on dev\?$/);
      assert.match(options.detail, /needs the kxda q module to work/);
      assert.match(options.detail, /replaces the older copy at/);
      assert.match(options.detail, /\/h\/\.kx\/mod\/kxda\/init\.q/);
      assert.strictEqual(button, UPDATE_BACKEND);
    });

    it("doesn't ask about an update once Load is saved", async () => {
      await setBackendAllowed("dev", true);
      assert.strictEqual(await mayWriteBackend("dev", "/p", true), true);
      sinon.assert.notCalled(ask);
    });

    it("refuses an update without asking when set to never", async () => {
      setting = "never";
      assert.strictEqual(await mayWriteBackend("dev", "/p", true), false);
      sinon.assert.notCalled(ask);
    });

    it("saves a Load for the connection, and doesn't ask again", async () => {
      ask.resolves(LOAD_BACKEND);
      assert.strictEqual(await mayWriteBackend("dev", "/p"), true);
      assert.strictEqual(isBackendAllowed("dev"), true);
      assert.strictEqual(await mayWriteBackend("dev", "/p"), true);
      sinon.assert.calledOnce(ask);
    });

    it("saves nothing when the dialog is closed, and asks again", async () => {
      ask.resolves(undefined);
      assert.strictEqual(await mayWriteBackend("dev", "/p"), false);
      assert.strictEqual(isBackendAllowed("dev"), false);
      await mayWriteBackend("dev", "/p");
      sinon.assert.calledTwice(ask);
    });

    it("asks for each connection", async () => {
      ask.resolves(LOAD_BACKEND);
      await mayWriteBackend("dev", "/p");
      await mayWriteBackend("prod", "/p");
      sinon.assert.calledTwice(ask);
    });
  });

  describe("saved answers", () => {
    it("doesn't treat inherited object properties as saved", () => {
      assert.strictEqual(isBackendAllowed("toString"), false);
    });

    it("skips the write when nothing changes", async () => {
      const update = sinon.spy(ext.context.globalState, "update");
      await setBackendAllowed("dev", false);
      sinon.assert.notCalled(update);
    });

    it("follows a rename on the same host and port", async () => {
      await setBackendAllowed("dev", true);
      await updateBackendAccessOnEdit("dev", "research", true);
      assert.strictEqual(isBackendAllowed("research"), true);
      assert.strictEqual(isBackendAllowed("dev"), false);
    });

    it("is dropped when the host or port changes", async () => {
      await setBackendAllowed("dev", true);
      await updateBackendAccessOnEdit("dev", "dev2", false);
      assert.strictEqual(isBackendAllowed("dev2"), false);
      assert.strictEqual(isBackendAllowed("dev"), false);
    });

    it("keeps the answer when neither the label nor the address changes", async () => {
      await setBackendAllowed("dev", true);
      await updateBackendAccessOnEdit("dev", "dev", true);
      assert.strictEqual(isBackendAllowed("dev"), true);
    });

    it("is dropped when the address changes under the same label", async () => {
      await setBackendAllowed("dev", true);
      await updateBackendAccessOnEdit("dev", "dev", false);
      assert.strictEqual(isBackendAllowed("dev"), false);
    });

    it("forgets every answer on reset", async () => {
      await setBackendAllowed("dev", true);
      await setBackendAllowed("prod", true);
      await removeAllBackendAccess();
      assert.strictEqual(isBackendAllowed("dev"), false);
      assert.strictEqual(isBackendAllowed("prod"), false);
    });
  });
});
