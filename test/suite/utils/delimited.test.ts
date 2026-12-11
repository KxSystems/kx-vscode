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

import { quoteField } from "../../../src/utils/delimited";

describe("quoteField", () => {
  it("leaves a plain value as it is", () => {
    assert.strictEqual(quoteField("abc", ","), "abc");
    assert.strictEqual(quoteField("", "\t"), "");
  });

  it("quotes a value holding the separator", () => {
    assert.strictEqual(quoteField("a,b", ","), '"a,b"');
    assert.strictEqual(quoteField("a\tb", "\t"), '"a\tb"');
  });

  it("leaves another separator unquoted", () => {
    assert.strictEqual(quoteField("a,b", "\t"), "a,b");
    assert.strictEqual(quoteField("a\tb", ","), "a\tb");
  });

  it("quotes a value holding a line break", () => {
    assert.strictEqual(quoteField("a\nb", ","), '"a\nb"');
    assert.strictEqual(quoteField("a\rb", "\t"), '"a\rb"');
  });

  it("quotes a value holding a quote, doubling it", () => {
    assert.strictEqual(quoteField('say "hi"', "\t"), '"say ""hi"""');
  });
});
