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

import { isDrillPath, isDrillStep } from "../../../src/models/dataExplorer";

describe("dataExplorer model", () => {
  describe("isDrillStep", () => {
    it("accepts a row number and a field", () => {
      assert.strictEqual(isDrillStep({ row: 0, field: "a" }), true);
      assert.strictEqual(isDrillStep({ row: 12, field: "" }), true);
    });

    it("refuses a row that is not a whole, non-negative number", () => {
      assert.strictEqual(isDrillStep({ row: -1, field: "a" }), false);
      assert.strictEqual(isDrillStep({ row: 1.5, field: "a" }), false);
      assert.strictEqual(isDrillStep({ row: NaN, field: "a" }), false);
      assert.strictEqual(isDrillStep({ row: Infinity, field: "a" }), false);
      assert.strictEqual(
        isDrillStep({ row: Number.MAX_SAFE_INTEGER + 1, field: "a" }),
        false,
      );
    });

    it("refuses a row given as q code, or as text", () => {
      assert.strictEqual(isDrillStep({ row: "0;exit 0", field: "a" }), false);
      assert.strictEqual(isDrillStep({ row: "1", field: "a" }), false);
    });

    it("refuses a field that is not text", () => {
      assert.strictEqual(isDrillStep({ row: 0, field: 1 }), false);
      assert.strictEqual(isDrillStep({ row: 0 }), false);
    });

    it("refuses what is not an object", () => {
      assert.strictEqual(isDrillStep(undefined), false);
      assert.strictEqual(isDrillStep(null), false);
      assert.strictEqual(isDrillStep(3), false);
    });
  });

  describe("isDrillPath", () => {
    it("accepts an empty path and a path of steps", () => {
      assert.strictEqual(isDrillPath([]), true);
      assert.strictEqual(
        isDrillPath([
          { row: 0, field: "a" },
          { row: 2, field: "values" },
        ]),
        true,
      );
    });

    it("refuses a path with one bad step", () => {
      assert.strictEqual(
        isDrillPath([
          { row: 0, field: "a" },
          { row: -2, field: "b" },
        ]),
        false,
      );
    });

    it("refuses what is not an array", () => {
      assert.strictEqual(isDrillPath(undefined), false);
      assert.strictEqual(isDrillPath({ row: 0, field: "a" }), false);
    });
  });
});
