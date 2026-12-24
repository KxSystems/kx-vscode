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
import { readFileSync } from "fs";
import { resolve } from "path";

import {
  explainKxdaError,
  explainKxdaNotAllowed,
  explainKxdaNotLoaded,
  explainKxdaStale,
  isKxdaNotLoaded,
  KXDA_LOAD_ERROR,
  KXDA_LOADER,
  KXDA_NOT_LOADED,
  kxdaCacheCall,
  kxdaLoaderCall,
  KxdaMode,
  kxdaModuleText,
  kxdaOpenCall,
  kxdaOpenLambda,
  isKxdaMiss,
  kxdaDropCall,
  kxdaBinsCall,
  kxdaPageCall,
  kxdaPeekCall,
  kxdaPlottedCall,
  kxdaRowIdsCall,
  kxdaTouchCall,
  kxdaStamp,
  kxdaStepsCall,
  parseKxdaInfo,
  parseKxdaLoaded,
  parseKxdaWrite,
  qString,
} from "../../../src/utils/kxda";

describe("kxda", () => {
  describe("KXDA_LOADER", () => {
    it("installs in ~/.kx/mod when it is on the search path, else its first folder", () => {
      assert.match(KXDA_LOADER, /getenv \$\[w; `USERPROFILE; `HOME\]/);
      assert.ok(KXDA_LOADER.includes('m:(n each sp)~\\:n h,"/.kx/mod";'));
      assert.ok(
        KXDA_LOADER.includes(
          '$[any m; sp first where m; first sp],"/kxda/init.q"',
        ),
      );
    });

    it("never writes to a temp folder or the old versioned one", () => {
      assert.doesNotMatch(KXDA_LOADER, /TMPDIR|TEMP|\/tmp/);
      assert.doesNotMatch(KXDA_LOADER, /\.kx\/vscode|kx-vscode\//);
      assert.doesNotMatch(KXDA_LOADER, /LOCALAPPDATA/);
    });

    it("doesn't add to the search path, as it writes to a folder on it", () => {
      assert.doesNotMatch(KXDA_LOADER, /\.Q\.m\.SP:/);
    });

    it("is one line, as runQQuery's evaluator splits code into lines", () => {
      assert.ok(!KXDA_LOADER.includes("\n"));
      assert.ok(KXDA_LOADER.startsWith("{[stamp;src;mode]"));
      assert.ok(KXDA_LOADER.endsWith("}"));
    });

    it("looks for every file use would load, in use's order", () => {
      const files = [
        "kxda.k",
        "kxda.q",
        "kxda.k_",
        "kxda.q_",
        "kxda/init.k",
        "kxda/init.q",
        "kxda/init.k_",
        "kxda/init.q_",
      ];
      assert.ok(
        KXDA_LOADER.includes(`fs:(${files.map((f) => `"${f}"`).join(";")});`),
      );
    });

    it("uses a .kxda already loaded, unless asked to reload it", () => {
      assert.ok(KXDA_LOADER.includes('if[has[] and mode<2; :state "found"];'));
    });

    it("calls a loaded copy stale only when another kx-vscode stamp is no newer", () => {
      assert.ok(
        KXDA_LOADER.includes(
          'older:{[a;b] v:{3#("J"$"." vs first "-" vs x),0 0 0}; a:v a; b:v b; i:first where a<>b; $[null i; 0b; a[i]<b[i]]};',
        ),
      );
      assert.ok(
        KXDA_LOADER.includes(
          '$[10h<>type s; how; not s like "kx-vscode *"; how; s~stamp; how; older[(" " vs stamp)1; (" " vs s)1]; how; "stale"]',
        ),
      );
    });

    it("tells its own copy by a kx-vscode stamp on kxda/init.q's first line", () => {
      assert.ok(
        KXDA_LOADER.includes(
          'mine:$[count c; (first[c] like "*/kxda/init.q") and l like "/ kx-vscode *"; 0b];',
        ),
      );
      assert.ok(
        KXDA_LOADER.includes(
          'how:$[0=count c; `written; not mine; `installed; p~(count p) sublist l; `reused; older[(" " vs p)2; (" " vs l)2]; `reused; `updated];',
        ),
      );
    });

    it("writes nothing in look mode, or with no text, and says where it would", () => {
      const ask = KXDA_LOADER.indexOf(
        'if[(how in `written`updated) and (mode=0) or 0=count src; :$[how=`written; "missing "; "outdated "],f];',
      );
      assert.ok(ask > 0);
      assert.ok(ask < KXDA_LOADER.indexOf(" 0: "));
    });

    it("loads into .kxda with use, or .Q.m.reuse to reload", () => {
      assert.ok(KXDA_LOADER.includes("@[value; `.Q.m.reuse;"));
      assert.ok(KXDA_LOADER.includes("; use];"));
      assert.ok(KXDA_LOADER.includes(".kxda:@[ld; `kxda;"));
      assert.ok(
        KXDA_LOADER.includes('state $[mode=2; "reloaded"; string how]}'),
      );
    });

    it("labels every error it signals", () => {
      const signals = KXDA_LOADER.match(/'"[^"]*/g) ?? [];
      assert.ok(signals.length > 0);
      for (const signal of signals) {
        assert.ok(signal.startsWith(`'"${KXDA_LOAD_ERROR}`), signal);
      }
    });
  });

  describe("kxdaStamp", () => {
    it("names the extension's version and the module's sha1", () => {
      assert.match(
        kxdaStamp("1.22.0-rc", "x:1\n"),
        /^kx-vscode 1\.22\.0-rc sha1:[0-9a-f]{40}$/,
      );
    });

    it("is the same for the same module and version", () => {
      assert.strictEqual(kxdaStamp("1.0.0", "x:1"), kxdaStamp("1.0.0", "x:1"));
    });

    it("changes with the module, even at the same version", () => {
      assert.notStrictEqual(
        kxdaStamp("1.0.0", "x:1"),
        kxdaStamp("1.0.0", "x:2"),
      );
    });

    it("changes with the version", () => {
      assert.notStrictEqual(
        kxdaStamp("1.0.0", "x:1"),
        kxdaStamp("1.0.1", "x:1"),
      );
    });
  });

  describe("kxdaModuleText", () => {
    const source =
      '/ kxda\nversion:"1.0"\nstamp:""\nexport:([version;stamp])\n';
    const stamp = "kx-vscode 1.0.0 sha1:abc";

    it("puts the stamp on the first line, as a comment", () => {
      const [first] = kxdaModuleText(stamp, source).split("\n");
      assert.ok(
        first.startsWith(`/ ${stamp}: written by the kdb VS Code extension`),
      );
    });

    it("sets the stamp variable, and leaves the rest as it is", () => {
      const lines = kxdaModuleText(stamp, source).split("\n");
      assert.deepStrictEqual(lines.slice(1), [
        "/ kxda",
        'version:"1.0"',
        `stamp:"${stamp}"`,
        "export:([version;stamp])",
        "",
      ]);
    });

    it("refuses a module with no stamp line", () => {
      assert.throws(
        () => kxdaModuleText(stamp, 'version:"1.0"\n'),
        /no stamp line/,
      );
    });

    it("finds the stamp line in the module the extension ships", () => {
      const root = resolve(__dirname, "..", "..", "..", "..");
      const shipped = readFileSync(
        resolve(root, "resources", "q", "mod", "kxda", "init.q"),
      ).toString();
      const text = kxdaModuleText(stamp, shipped);
      assert.ok(text.includes(`\nstamp:"${stamp}"\n`));
      assert.match(shipped, /^export:\(\[version;stamp;/m);
    });
  });

  describe("explainKxdaStale", () => {
    it("names the connection, both ways out, and what a reload costs", () => {
      const text = explainKxdaStale("dev");
      assert.ok(text.startsWith("The kxda module on dev is out of date: "));
      assert.match(text, /Restart the q process/);
      assert.match(text, /reload it now/);
      assert.match(text, /clears every result/);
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
    it("applies the loader to the stamp, module and mode as q", () => {
      assert.strictEqual(
        kxdaLoaderCall("kx-vscode 1.2.3", 'x:"a"\n', KxdaMode.Write),
        `${KXDA_LOADER}["kx-vscode 1.2.3";"x:\\"a\\"\\n";1]`,
      );
    });

    it("passes 0 to only look, and 2 to reload", () => {
      assert.strictEqual(
        kxdaLoaderCall("s", "", KxdaMode.Look),
        `${KXDA_LOADER}["s";"";0]`,
      );
      assert.strictEqual(
        kxdaLoaderCall("s", "", KxdaMode.Reload),
        `${KXDA_LOADER}["s";"";2]`,
      );
    });
  });

  describe("parseKxdaWrite", () => {
    it("reads a missing copy's path, quoted or not", () => {
      assert.deepStrictEqual(parseKxdaWrite("missing /h/.kx/mod/kxda/init.q"), {
        path: "/h/.kx/mod/kxda/init.q",
        update: false,
      });
      assert.deepStrictEqual(
        parseKxdaWrite('"missing C:/u/.kx/mod/kxda/init.q"\n'),
        { path: "C:/u/.kx/mod/kxda/init.q", update: false },
      );
    });

    it("reads an outdated copy's path as an update", () => {
      assert.deepStrictEqual(parseKxdaWrite("outdated /q/mod/kxda/init.q"), {
        path: "/q/mod/kxda/init.q",
        update: true,
      });
    });

    it("is undefined for any other reply", () => {
      assert.strictEqual(parseKxdaWrite("written 1.0"), undefined);
      assert.strictEqual(parseKxdaWrite("stale 1.0"), undefined);
      assert.strictEqual(parseKxdaWrite(1), undefined);
    });
  });

  describe("explainKxdaNotAllowed", () => {
    it("says the install was declined and how to load it", () => {
      const text = explainKxdaNotAllowed("dev", "/p/kxda/init.q");
      assert.ok(
        text.startsWith(
          "The Data Explorer needs the kxda q module, which isn't loaded on dev. ",
        ),
      );
      assert.match(
        text,
        /You chose not to allow installing kxda at \/p\/kxda\/init\.q/,
      );
      assert.match(text, /Run the query again and choose Install and load/);
      assert.match(text, /module search path \(\.Q\.m\.SP\)/);
    });

    it("says an update of its own older copy was declined", () => {
      const text = explainKxdaNotAllowed("dev", "/p/kxda/init.q", true);
      assert.match(
        text,
        /updating the older copy of kxda at \/p\/kxda\/init\.q/,
      );
      assert.match(text, /choose Update and load/);
    });

    it("names the setting when it turns installing off", () => {
      const text = explainKxdaNotAllowed("dev", "/p/kxda/init.q", false, true);
      assert.match(
        text,
        /Installing kxda at \/p\/kxda\/init\.q .* is turned off by the kdb\.dataExplorer\.loadBackend setting/,
      );
      assert.match(text, /Set it to ask or always/);
      assert.doesNotMatch(text, /You chose/);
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
      for (const how of ["stale", "reused", "updated", "reloaded"]) {
        assert.deepStrictEqual(parseKxdaLoaded(`${how} 1.0`), {
          how,
          version: "1.0",
        });
      }
    });

    it("reads runQQuery's quoted text", () => {
      assert.deepStrictEqual(parseKxdaLoaded('"written 1.0"\n'), {
        how: "written",
        version: "1.0",
      });
    });

    it("rejects anything else", () => {
      assert.strictEqual(parseKxdaLoaded("loaded 1.0"), undefined);
      assert.strictEqual(parseKxdaLoaded("missing /p"), undefined);
      assert.strictEqual(parseKxdaLoaded("found"), undefined);
      assert.strictEqual(parseKxdaLoaded(""), undefined);
      assert.strictEqual(parseKxdaLoaded(undefined), undefined);
      assert.strictEqual(parseKxdaLoaded({ how: "found" }), undefined);
    });
  });

  describe("explainKxdaError", () => {
    it("says the Data Explorer needs kxda, which could not be loaded", () => {
      for (const error of [
        `${KXDA_LOAD_ERROR}no module search path (.Q.m.SP): .Q.m.SP`,
        `${KXDA_LOAD_ERROR}could not write /p/kxda/init.q: denied`,
        `${KXDA_LOAD_ERROR}the module search path (.Q.m.SP) is empty`,
        "'Only select statements are allowed",
      ]) {
        assert.ok(
          explainKxdaError(error).startsWith(
            "The Data Explorer needs the kxda q module, which could not be loaded",
          ),
          error,
        );
      }
    });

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
        `${KXDA_LOAD_ERROR}could not write /home/q/.kx/mod/kxda/init.q: denied`,
      );
      assert.match(message, /couldn't write it to its module folder/);
      assert.match(message, /module search path \(\.Q\.m\.SP\)/);
      assert.match(message, /denied/);
    });

    it("says to restart a q that can't reload a module", () => {
      const message = explainKxdaError(
        `${KXDA_LOAD_ERROR}this q has no .Q.m.reuse to reload kxda with`,
      );
      assert.ok(message.startsWith("The kxda module could not be reloaded: "));
      assert.match(message, /Restart the q process/);
      assert.ok(message.endsWith("reload kxda with"));
    });

    it("explains an empty search path with q's error", () => {
      const message = explainKxdaError(
        `${KXDA_LOAD_ERROR}the module search path (.Q.m.SP) is empty`,
      );
      assert.match(message, /could not be loaded\.\nq error: '/);
      assert.match(message, /is empty$/);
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

    it("sets a plot type as a breadcrumb", () => {
      assert.strictEqual(
        kxdaStepsCall("tab", [{ plotType: "heatmap" }]),
        '.kxda.steps["tab";enlist (enlist`plotType)!enlist `$"heatmap"]',
      );
    });

    it("sets one bound as a table of one row, its values as q text", () => {
      assert.strictEqual(
        kxdaStepsCall("tab", [
          {
            bounds: [
              {
                column: "t",
                minimum: "2026.01.01D00:00:00.000000001",
                maximum: "2026.01.02D00:00:00.000000000",
              },
            ],
          },
        ]),
        '.kxda.steps["tab";enlist (enlist`bounds)!enlist enlist `column`minimum`maximum!(`$"t";"2026.01.01D00:00:00.000000001";"2026.01.02D00:00:00.000000000")]',
      );
    });

    it("sets several bounds as a table, numbers as text to keep every digit", () => {
      assert.strictEqual(
        kxdaStepsCall("tab", [
          { plotType: "heatmap" },
          {
            bounds: [
              { column: "a", minimum: 0.1234567890123, maximum: 2 },
              { column: 'b"c', minimum: -1, maximum: 1e-7 },
            ],
          },
        ]),
        '.kxda.steps["tab";((enlist`plotType)!enlist `$"heatmap";(enlist`bounds)!enlist (`column`minimum`maximum!(`$"a";"0.1234567890123";"2");`column`minimum`maximum!(`$"b\\"c";"-1";"1e-7")))]',
      );
    });

    it("bins a step by each axis's count or width", () => {
      assert.strictEqual(
        kxdaBinsCall(
          "tab",
          1,
          { column: "a", scale: "linear", bins: 20 },
          { column: "t", scale: "log", width: "0D00:05" },
        ),
        '.kxda.bins["tab";1;`x`y!(`column`scale`bins!(`$"a";`linear;20);`column`scale`width!(`$"t";`log;"0D00:05"))]',
      );
    });

    it("bins by 50 with no count, and by at least one whole bin", () => {
      const bins = (count?: number) =>
        kxdaBinsCall(
          "tab",
          0,
          { column: "a", scale: "linear", bins: count },
          { column: "a", scale: "linear", bins: count },
        ).match(/`bins!\(`\$"a";`linear;(\d+)\)/)?.[1];
      assert.strictEqual(bins(), "50");
      assert.strictEqual(bins(0), "1");
      assert.strictEqual(bins(-3), "1");
      assert.strictEqual(bins(7.9), "7");
    });

    it("sends a width as text, whatever it holds", () => {
      assert.ok(
        kxdaBinsCall(
          "tab",
          0,
          { column: "a", scale: "linear", width: '1";exit 0;"' },
          { column: "a", scale: "linear", bins: 2 },
        ).includes(`\`width!(\`$"a";\`linear;${qString('1";exit 0;"')})`),
      );
    });

    it("asks for the data of the plot last made", () => {
      assert.strictEqual(kxdaPlottedCall("tab"), '.kxda.plotted["tab"]');
    });
  });

  describe("kxdaPeekCall", () => {
    it("asks the loader to only look, and only where there is a .kxda", () => {
      assert.strictEqual(
        kxdaPeekCall("kx-vscode 1.0 abc"),
        `$[99h=type @[value;\`.kxda;()]; ${KXDA_LOADER}["kx-vscode 1.0 abc";"";0]; "none"]`,
      );
    });

    it("sends no module text, so nothing can be written", () => {
      assert.ok(
        kxdaPeekCall("s").includes(`[${qString("s")};"";${KxdaMode.Look}]`),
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

  describe("KXDA_NOT_LOADED", () => {
    it("says the Data Explorer needs kxda, which isn't loaded", () => {
      assert.strictEqual(
        KXDA_NOT_LOADED,
        "The Data Explorer needs the kxda q module, which isn't loaded on this process.",
      );
    });
  });

  describe("the messages a user sees", () => {
    it("call it the kxda module, not the Data Explorer's backend or cache", () => {
      const messages = [
        explainKxdaNotAllowed("dev", "/p"),
        explainKxdaNotAllowed("dev", "/p", true),
        explainKxdaStale("dev"),
        explainKxdaError(`${KXDA_LOAD_ERROR}could not write /p: no`),
        explainKxdaError(
          `${KXDA_LOAD_ERROR}this q has no .Q.m.reuse to reload kxda with`,
        ),
        explainKxdaError("'refused"),
        explainKxdaNotLoaded(".kxda.open", "open"),
        explainKxdaNotLoaded("open", "open", { how: "found", version: "1" }),
        explainKxdaNotLoaded("bins", "bins", { how: "stale", version: "1" }),
        KXDA_NOT_LOADED,
      ];
      for (const message of messages) {
        assert.doesNotMatch(message, /backend|Data Explorer's cache/, message);
      }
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
        /Restart the q process to load the extension's version,/,
      );
      assert.match(
        message,
        /reload it without a restart with \.kxda:\.Q\.m\.reuse`kxda where this q has \.Q\.m\.reuse/,
      );
      assert.doesNotMatch(message, /doesn't document/);
      assert.ok(message.endsWith("\nq error: 'open"));
    });

    it("says an older copy of its own lacks the function, and how to reload it", () => {
      const message = explainKxdaNotLoaded("bins", "bins", {
        how: "stale",
        version: "1.0",
      });
      assert.ok(!message.startsWith(KXDA_NOT_LOADED));
      assert.match(
        message,
        /^The kxda module on this process is an older copy than this extension ships, without \.kxda\.bins, which this needs\./,
      );
      assert.match(message, /Restart the q process, or choose Reload kxda/);
      assert.match(message, /every cached Data Explorer result/);
      assert.doesNotMatch(message, /\.Q\.m\.reuse|version 1\.0/);
      assert.ok(message.endsWith("\nq error: 'bins"));
    });
  });
});
