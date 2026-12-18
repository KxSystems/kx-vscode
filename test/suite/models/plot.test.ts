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

import { isPngDataUri, parsePlot } from "../../../src/models/plot";

describe("plot", () => {
  const png = "data:image/png;base64,iVBORw0KGgo=";

  describe("isPngDataUri", () => {
    it("should accept a base64 PNG data URI", () => {
      assert.strictEqual(isPngDataUri(png), true);
      assert.strictEqual(isPngDataUri("data:image/png;base64,iVBOR+/0"), true);
    });

    it("should refuse a remote URL", () => {
      assert.strictEqual(isPngDataUri("https://attacker.example/p.png"), false);
      assert.strictEqual(isPngDataUri("http://localhost:8080/x.png"), false);
    });

    it("should refuse other media types and schemes", () => {
      assert.strictEqual(
        isPngDataUri("data:image/svg+xml;base64,PHN2Zz4="),
        false,
      );
      assert.strictEqual(isPngDataUri("data:text/html;base64,PGI+"), false);
      assert.strictEqual(isPngDataUri("javascript:alert(1)"), false);
    });

    it("should refuse a payload that is not base64", () => {
      assert.strictEqual(
        isPngDataUri(`data:image/png;base64,x" onerror="alert(1)`),
        false,
      );
      assert.strictEqual(isPngDataUri("data:image/png;base64,a>b"), false);
      assert.strictEqual(isPngDataUri("data:image/png;base64,"), false);
      assert.strictEqual(isPngDataUri(`${png}\n<script>`), false);
    });

    it("should refuse anything that is not a string", () => {
      assert.strictEqual(isPngDataUri(undefined), false);
      assert.strictEqual(isPngDataUri(42), false);
      assert.strictEqual(isPngDataUri({}), false);
    });
  });

  describe("parsePlot", () => {
    it("should read the charts the extension writes", () => {
      const plot = parsePlot(JSON.stringify({ charts: [{ data: png }] }));
      assert.deepStrictEqual(plot, { charts: [{ data: png }] });
    });

    it("should be empty for a file that is not JSON", () => {
      assert.deepStrictEqual(parsePlot("{not json"), { charts: [] });
      assert.deepStrictEqual(parsePlot(""), { charts: [] });
    });

    it("should be empty for JSON of the wrong shape", () => {
      for (const text of ["null", "5", "[]", "{}", '{"charts":5}']) {
        assert.deepStrictEqual(parsePlot(text), { charts: [] }, text);
      }
    });

    it("should drop a chart that is not a PNG data URI, keeping the rest", () => {
      const plot = parsePlot(
        JSON.stringify({
          charts: [
            { data: "https://attacker.example/pixel.png?x=1" },
            { data: png },
            { data: 5 },
            null,
            {},
          ],
        }),
      );
      assert.deepStrictEqual(plot, { charts: [{ data: png }] });
    });
  });
});
