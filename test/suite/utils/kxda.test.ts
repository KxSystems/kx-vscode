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
  explainKxdaError,
  explainKxdaNotAllowed,
  explainKxdaNotLoaded,
  isKxdaNotLoaded,
  KXDA_LOAD_ERROR,
  KXDA_LOADER,
  KXDA_NOT_LOADED,
  kxdaCacheCall,
  kxdaLoaderCall,
  kxdaOpenCall,
  kxdaOpenLambda,
  isKxdaMiss,
  kxdaDropCall,
  kxdaPageCall,
  kxdaRowIdsCall,
  kxdaTouchCall,
  kxdaStepsCall,
  parseKxdaInfo,
  parseKxdaLoaded,
  parseKxdaMissing,
  qString,
} from "../../../src/utils/kxda";

describe("kxda", () => {
  describe("KXDA_LOADER", () => {
    it("writes to the q user's own folder, never a shared temp one", () => {
      assert.match(KXDA_LOADER, /getenv v/);
      assert.match(KXDA_LOADER, /`LOCALAPPDATA; `HOME/);
      assert.match(KXDA_LOADER, /"\/\.kx\/vscode\/"/);
      assert.match(KXDA_LOADER, /no private folder to write it to/);
      assert.doesNotMatch(KXDA_LOADER, /TMPDIR|TEMP|\/tmp/);
    });

    it("is one line, as runQQuery's evaluator splits code into lines", () => {
      assert.ok(!KXDA_LOADER.includes("\n"));
      assert.ok(KXDA_LOADER.startsWith("{[ver;src;write]"));
      assert.ok(KXDA_LOADER.endsWith("}"));
    });

    it("looks for every file use would load", () => {
      for (const file of [
        "kxda.q",
        "kxda.k",
        "kxda.q_",
        "kxda.k_",
        "kxda/init.q",
        "kxda/init.k",
        "kxda/init.q_",
        "kxda/init.k_",
      ]) {
        assert.ok(KXDA_LOADER.includes(`"${file}"`), file);
      }
    });

    it("writes under the extension's version, and loads into .kxda", () => {
      assert.ok(
        KXDA_LOADER.includes('$[w; "/kx-vscode/"; "/.kx/vscode/"],ver,"/mod"'),
      );
      assert.ok(KXDA_LOADER.includes(".kxda:@[use; `kxda;"));
    });

    it("writes nothing without the write flag, and says where it would", () => {
      const ask = KXDA_LOADER.indexOf(
        'if[not write; :"missing ",dir,"/kxda/init.q"];',
      );
      assert.ok(ask > 0);
      assert.ok(ask < KXDA_LOADER.indexOf(" 0: "));
    });

    it("labels every error it signals", () => {
      const signals = KXDA_LOADER.match(/'"[^"]*/g) ?? [];
      assert.ok(signals.length > 0);
      for (const signal of signals) {
        assert.ok(signal.startsWith(`'"${KXDA_LOAD_ERROR}`), signal);
      }
    });
  });

  describe("qString", () => {
    it("quotes plain text", () => {
      assert.strictEqual(qString("abc"), '"abc"');
    });

    it("escapes backslashes, quotes and whitespace controls", () => {
      assert.strictEqual(
        qString('a\\b"c\nd\re\tf'),
        '"a\\\\b\\"c\\nd\\re\\tf"',
      );
    });

    it("writes other control characters in octal", () => {
      assert.strictEqual(qString("\x01\x1f"), '"\\001\\037"');
    });

    it("leaves other characters alone", () => {
      assert.strictEqual(qString("`x$é{}"), '"`x$é{}"');
    });
  });

  describe("kxdaLoaderCall", () => {
    it("applies the loader to the version and source as q strings", () => {
      assert.strictEqual(
        kxdaLoaderCall("1.2.3", 'x:"a"\n', true),
        `${KXDA_LOADER}["1.2.3";"x:\\"a\\"\\n";1b]`,
      );
    });

    it("passes 0b to only look", () => {
      assert.strictEqual(
        kxdaLoaderCall("1.2.3", "", false),
        `${KXDA_LOADER}["1.2.3";"";0b]`,
      );
    });
  });

  describe("parseKxdaMissing", () => {
    it("reads the path from the loader's reply, quoted or not", () => {
      assert.strictEqual(
        parseKxdaMissing("missing /h/.kx/vscode/1/mod/kxda/init.q"),
        "/h/.kx/vscode/1/mod/kxda/init.q",
      );
      assert.strictEqual(
        parseKxdaMissing('"missing C:/u/kx-vscode/1/mod/kxda/init.q"\n'),
        "C:/u/kx-vscode/1/mod/kxda/init.q",
      );
    });

    it("is undefined for any other reply", () => {
      assert.strictEqual(parseKxdaMissing("written 1.0"), undefined);
      assert.strictEqual(parseKxdaMissing(1), undefined);
    });
  });

  describe("explainKxdaNotAllowed", () => {
    it("names the connection, the path and the ways to load it", () => {
      const text = explainKxdaNotAllowed("dev", "/p/kxda/init.q");
      assert.match(text, /isn't loaded on dev/);
      assert.match(text, /\/p\/kxda\/init\.q/);
      assert.match(text, /kdb\.dataExplorer\.loadBackend/);
      assert.match(text, /\$QHOME\/mod/);
    });
  });

  describe("parseKxdaLoaded", () => {
    it("reads each way it was loaded", () => {
      assert.deepStrictEqual(parseKxdaLoaded("found 1.0"), {
        how: "found",
        version: "1.0",
      });
      assert.deepStrictEqual(parseKxdaLoaded("installed 2.1"), {
        how: "installed",
        version: "2.1",
      });
      assert.deepStrictEqual(parseKxdaLoaded("written 1.0"), {
        how: "written",
        version: "1.0",
      });
    });

    it("reads runQQuery's quoted text", () => {
      assert.deepStrictEqual(parseKxdaLoaded('"written 1.0"\n'), {
        how: "written",
        version: "1.0",
      });
    });

    it("rejects anything else", () => {
      assert.strictEqual(parseKxdaLoaded("loaded 1.0"), undefined);
      assert.strictEqual(parseKxdaLoaded("found"), undefined);
      assert.strictEqual(parseKxdaLoaded(""), undefined);
      assert.strictEqual(parseKxdaLoaded(undefined), undefined);
      assert.strictEqual(parseKxdaLoaded({ how: "found" }), undefined);
    });
  });

  describe("explainKxdaError", () => {
    it("says a q without a module search path isn't KDB-X", () => {
      const message = explainKxdaError(
        `${KXDA_LOAD_ERROR}no module search path (.Q.m.SP): .Q.m.SP`,
      );
      assert.match(message, /isn't KDB-X/);
      assert.match(message, /as a script/);
      assert.ok(
        message.endsWith(
          "\nq error: 'kxda.load: no module search path (.Q.m.SP): .Q.m.SP",
        ),
      );
    });

    it("points to installing it when its folder can't be written", () => {
      const message = explainKxdaError(
        `${KXDA_LOAD_ERROR}could not write /home/q/.kx/vscode/1.0/mod/kxda/init.q: denied`,
      );
      assert.match(message, /couldn't write it to its user's folder/);
      assert.match(message, /\$QHOME\/mod or on QPATH/);
      assert.match(message, /denied/);
    });

    it("says why it won't write without a folder of the process's own", () => {
      const message = explainKxdaError(
        `${KXDA_LOAD_ERROR}no private folder to write it to: HOME is not set`,
      );
      assert.match(message, /no folder of its own/);
      assert.match(message, /won't use a shared temp folder/);
      assert.match(message, /\$QHOME\/mod or on QPATH/);
      assert.ok(message.endsWith("is not set"));
    });

    it("keeps the q error of any other labelled failure", () => {
      const message = explainKxdaError(
        `${KXDA_LOAD_ERROR}use\`kxda failed: notfound: kxda`,
      );
      assert.match(message, /could not be loaded\.\nq error: '/);
      assert.match(message, /notfound: kxda/);
    });

    it("blames the process for an unlabelled error, without a leading quote", () => {
      const message = explainKxdaError("'Only select statements are allowed");
      assert.match(message, /refused or failed/);
      assert.ok(
        message.endsWith("\nq error: 'Only select statements are allowed"),
      );
    });
  });

  describe("calls into .kxda", () => {
    it("opens with evaluateQ's lambda as the evaluator", () => {
      assert.strictEqual(
        kxdaOpenLambda("{[args] 1}\n"),
        "{[id;code;ctx] evaluateQ: {[args] 1}\n ; .kxda.open[id;code;ctx;evaluateQ]}",
      );
    });

    it("opens on a secured process as one line, its owner's evaluator first", () => {
      const call = kxdaOpenCall("tab", 'a:1\n"x"', ".foo");
      assert.ok(!call.includes("\n"));
      assert.ok(
        call.startsWith(`.kxda.open["tab";${qString('a:1\n"x"')};".foo";{[a] `),
      );
      assert.match(call, /`customQEvaluator in key \.vscode/);
      assert.match(call, /\.vscode\.i\.evaluateQ a\]\}\]$/);
    });

    it("asks for a page, and for a step whole", () => {
      assert.strictEqual(
        kxdaPageCall("tab", 2, 500, 250),
        '.kxda.page["tab";2;500;250]',
      );
      assert.strictEqual(kxdaCacheCall("tab", 0), '.kxda.cache["tab";0]');
      assert.strictEqual(
        kxdaRowIdsCall("tab", 1, 250, 2),
        '.kxda.rowIds["tab";1;250;2]',
      );
    });

    it("drops a tab's result, and touches it", () => {
      assert.strictEqual(kxdaDropCall("tab"), '.kxda.drop["tab"]');
      assert.strictEqual(kxdaTouchCall("tab"), '.kxda.touch["tab"]');
    });

    it("tells a miss from other errors", () => {
      assert.ok(isKxdaMiss("kxda.miss: no cached result for this tab"));
      assert.ok(isKxdaMiss("Error: kxda.miss: no cached result\n  [1] .."));
      assert.ok(isKxdaMiss("'kxda.miss: no cached result"));
      assert.ok(!isKxdaMiss("kxda: not a tab id"));
      assert.ok(!isKxdaMiss("type"));
    });

    it("sets a trail of none, one or several breadcrumbs", () => {
      const sort = (direction: "ascending" | "descending") => ({
        sort: { column: 'a b"c', direction },
      });
      assert.strictEqual(kxdaStepsCall("tab", []), '.kxda.steps["tab";()]');
      assert.strictEqual(
        kxdaStepsCall("tab", [sort("ascending")]),
        '.kxda.steps["tab";enlist (enlist`sort)!enlist `column`direction!(`$"a b\\"c";`asc)]',
      );
      assert.strictEqual(
        kxdaStepsCall("tab", [
          sort("descending"),
          { drill: { row: 17, column: "n" } },
        ]),
        '.kxda.steps["tab";((enlist`sort)!enlist `column`direction!(`$"a b\\"c";`desc);(enlist`drill)!enlist `row`column!(17;`$"n"))]',
      );
    });
  });

  describe("parseKxdaInfo", () => {
    const info = {
      step: 0,
      count: 5,
      kind: "table",
      columns: [
        { name: "a", type: 7, attribute: "s", isKey: true },
        { name: "b", type: 9, attribute: null, isKey: false },
      ],
      total: 9,
      cut: true,
      runtime: 40,
    };

    it("reads .kxda.open's info, a null attribute as none", () => {
      assert.deepStrictEqual(parseKxdaInfo(info), {
        ...info,
        columns: [
          { name: "a", type: 7, attribute: "s", isKey: true },
          { name: "b", type: 9, attribute: "", isKey: false },
        ],
      });
    });

    it("leaves runtime out of info that has none", () => {
      const { runtime, ...rest } = info;
      assert.strictEqual(runtime, 40);
      assert.strictEqual(parseKxdaInfo(rest)?.runtime, undefined);
    });

    it("refuses anything else", () => {
      assert.strictEqual(parseKxdaInfo(null), undefined);
      assert.strictEqual(parseKxdaInfo("info"), undefined);
      assert.strictEqual(parseKxdaInfo({ ...info, kind: "chart" }), undefined);
      assert.strictEqual(parseKxdaInfo({ ...info, total: "9" }), undefined);
      assert.strictEqual(parseKxdaInfo({ ...info, columns: {} }), undefined);
    });
  });

  describe("isKxdaNotLoaded", () => {
    it("is a call into a missing .kxda, named in full", () => {
      assert.ok(isKxdaNotLoaded(".kxda.open", "open"));
      assert.ok(isKxdaNotLoaded("'.kxda.page", "page"));
    });

    it("is a .kxda without the function, named alone", () => {
      assert.ok(isKxdaNotLoaded("open", "open"));
    });

    it("reads only the first line, before a stack trace", () => {
      assert.ok(isKxdaNotLoaded(".kxda.page\n  [1]  .kxda.page[..]", "page"));
    });

    it("isn't another error, or another function's name", () => {
      assert.ok(!isKxdaNotLoaded("type", "open"));
      assert.ok(!isKxdaNotLoaded("page", "open"));
      assert.ok(!isKxdaNotLoaded("kxda.miss: no cached result", "page"));
      assert.ok(!isKxdaNotLoaded("open file", "open"));
    });
  });

  describe("explainKxdaNotLoaded", () => {
    it("says to run the query again, with q's first line", () => {
      assert.strictEqual(
        explainKxdaNotLoaded("open\n  [1] ..", "open"),
        `${KXDA_NOT_LOADED} Run the query again to load it.\nq error: 'open`,
      );
    });

    it("says to run it again after a load that wrote or installed it", () => {
      const message = explainKxdaNotLoaded(".kxda.page", "page", {
        how: "written",
        version: "1.0",
      });
      assert.ok(message.startsWith(KXDA_NOT_LOADED));
    });

    it("says how to reload a different .kxda the loader just found", () => {
      const message = explainKxdaNotLoaded("open", "open", {
        how: "found",
        version: "0.9",
      });
      assert.ok(!message.startsWith(KXDA_NOT_LOADED));
      assert.match(message, /\(version 0\.9\)/);
      assert.match(message, /no \.kxda\.open/);
      assert.match(
        message,
        /Restart the q process to load the extension's version\./,
      );
      assert.match(
        message,
        /If this q has \.Q\.m\.reuse, which KDB-X doesn't document, \.kxda:\.Q\.m\.reuse`kxda reloads it/,
      );
      assert.ok(message.endsWith("\nq error: 'open"));
    });
  });
});
