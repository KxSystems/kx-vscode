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

import * as notifications from "../../../src/utils/notifications";
import {
  assertTrust,
  requireTrust,
  untrustedMessage,
} from "../../../src/utils/trust";

describe("trust", () => {
  let notify: sinon.SinonStub;

  beforeEach(() => {
    notify = sinon.stub(notifications, "notify");
  });

  afterEach(() => {
    sinon.restore();
  });

  describe("requireTrust", () => {
    it("should allow the action in a trusted workspace, silently", () => {
      sinon.stub(vscode.workspace, "isTrusted").value(true);
      assert.strictEqual(requireTrust("Starting a REPL"), true);
      sinon.assert.notCalled(notify);
    });

    it("should refuse the action in a restricted workspace, and say so", () => {
      sinon.stub(vscode.workspace, "isTrusted").value(false);
      assert.strictEqual(requireTrust("Starting a REPL"), false);
      sinon.assert.calledOnceWithMatch(
        notify,
        untrustedMessage("Starting a REPL"),
        notifications.MessageKind.WARNING,
      );
    });
  });

  describe("assertTrust", () => {
    class CustomError extends Error {}

    it("should not throw or notify in a trusted workspace", () => {
      sinon.stub(vscode.workspace, "isTrusted").value(true);
      assert.doesNotThrow(() => assertTrust("Starting a REPL", CustomError));
      sinon.assert.notCalled(notify);
    });

    it("should throw the given error in a restricted workspace, and say so", () => {
      sinon.stub(vscode.workspace, "isTrusted").value(false);
      assert.throws(
        () => assertTrust("Starting a REPL", CustomError),
        (error: unknown) =>
          error instanceof CustomError &&
          error.message === untrustedMessage("Starting a REPL"),
      );
      sinon.assert.calledOnce(notify);
    });

    it("should throw a plain Error when none is given", () => {
      sinon.stub(vscode.workspace, "isTrusted").value(false);
      assert.throws(() => assertTrust("Debugging q"), /restricted workspace/);
    });
  });

  describe("untrustedMessage", () => {
    it("should name what was refused", () => {
      assert.match(untrustedMessage("Debugging q"), /^Debugging q is disabled/);
    });
  });
});
