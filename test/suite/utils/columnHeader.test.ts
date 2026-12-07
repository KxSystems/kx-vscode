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

import {
  formatColumnHeader,
  splitColumnHeader,
} from "../../../src/utils/columnHeader";

describe("columnHeader", () => {
  describe("formatColumnHeader", () => {
    it("puts the type in brackets after the name", () => {
      assert.strictEqual(formatColumnHeader("price", "float"), "price [float]");
    });

    it("leaves a column with no type as its name", () => {
      assert.strictEqual(formatColumnHeader("price"), "price");
      assert.strictEqual(formatColumnHeader("price", ""), "price");
    });
  });

  describe("splitColumnHeader", () => {
    it("splits a header back into its name and type", () => {
      assert.deepStrictEqual(splitColumnHeader("price [float]"), {
        name: "price",
        type: "float",
      });
    });

    it("keeps an attribute with the type", () => {
      assert.deepStrictEqual(splitColumnHeader("sym [symbols (g)]"), {
        name: "sym",
        type: "symbols (g)",
      });
    });

    it("splits at the last bracket, so a name may hold one", () => {
      assert.deepStrictEqual(splitColumnHeader("a [b] [longs]"), {
        name: "a [b]",
        type: "longs",
      });
    });

    it("leaves a header with no type as its name", () => {
      assert.deepStrictEqual(splitColumnHeader("price"), { name: "price" });
      assert.deepStrictEqual(splitColumnHeader("#"), { name: "#" });
    });

    it("does not take a bracket at the start, or one left open, as a type", () => {
      assert.deepStrictEqual(splitColumnHeader(" [x]"), { name: " [x]" });
      assert.deepStrictEqual(splitColumnHeader("a [b"), { name: "a [b" });
    });

    it("round-trips what formatColumnHeader makes", () => {
      const header = formatColumnHeader("time", "timestamps (s)");
      assert.deepStrictEqual(splitColumnHeader(header), {
        name: "time",
        type: "timestamps (s)",
      });
    });
  });
});
