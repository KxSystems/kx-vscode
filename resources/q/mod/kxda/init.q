/ kxda: the result cache behind the kdb VS Code extension's Data Explorer.
/ -
/ Load it into .kxda, which the extension and agents call:
/   .kxda:use`kxda
/ -
/ A query's result is kept once per Data Explorer tab, keyed by the tab's GUID,
/ so sorting, paging and drilling read it instead of running the query again.
/ A tab's breadcrumb trail (sort, bounds, plot type, drill) is kept as row
/ indexes into the result, not copies of it. Entries unused for longer than the
/ time to live are swept at the start of each call; the least recently used are
/ evicted past the memory or entry cap.
/ -
/ Functions return q data, not formatted text: the caller formats it.
/ Nothing here needs more of KDB-X than use, so the file can also be loaded as
/ a plain script under \d .kxda, with export's names defined there.

version:"1.0"

/ stamp: "" here. The copy the extension installs on the module search path has
/ "kx-vscode <extension version> sha1:<hash of this file>" here, and the same on
/ its first line, so the extension can tell its own copy, and which build, from
/ any other.
stamp:""

/ ttl: idle time before an entry expires; cap: bytes held in all; count: entries
L:`ttl`cap`count!(0D00:30;1073741824;20)

/ entries: tab GUID -> entry. The null GUID holds (::) so q never collapses the
/ entries into a table, whose typed columns would refuse a differently shaped
/ result; ids[] lists the real ones
E:enlist[0Ng]!enlist(::)

ids:{[] key[E] except 0Ng}

/ --- helpers ---------------------------------------------------------------

/ a tab id as a GUID, from a GUID, a string or a symbol
gid:{[x]
    g:$[-2h=type x; x; 10h=abs type x; "G"$x; -11h=type x; "G"$string x; 0Ng];
    if[null g; '"kxda: not a tab id"];
    g}

toSym:{[x] $[10h=abs type x; `$x; x]}

/ x as the type of the column c, from a number or a string
castTo:{[c;x] t:.Q.t abs type c; $[10h=abs type x; (upper t)$x; t$x]}

/ the entry for g, marked as used now; a miss signals kxda.miss
ent:{[g]
    if[not g in key E; '"kxda.miss: no cached result for this tab"];
    E[g;`lastUsed]:.z.p;
    E g}

/ whether o is a single value, one row as the explorer shows it: an atom, a
/ function (q or k, a primitive, an adverb, a projection, a dynamic load), or
/ a string, which the explorer shows whole rather than a character a row
one:{[o] (0>type o) or (10h=type o) or 100h<=type o}

/ the rows i of o, keeping a keyed table or dictionary keyed
rowsOf:{[o;i]
    $[i~(::); o;
      one o; o;
      99h=type o; (key[o] i)!value[o] i;
      o i]}

/ the bytes x takes serialized. A locked or dynamically loaded function can't
/ be serialized (-22! signals length), at any depth, so where -22! fails the
/ parts are measured one by one and such a function counts as its text.
bytes:{@[-22!; x; {[x;e]
    t:type x;
    $[100h<=t; count .Q.s1 x;
      98h=t; bytes flip x;
      99h=t; bytes[key x] + bytes value x;
      0h=t; sum bytes each x;
      'e]}[x]]}

/ the columns of o as the explorer shows them: a table's, a dictionary's key
/ and values, a list's values
colNames:{[o] $[.Q.qt o; cols o; 99h=type o; `key`values; enlist`values]}

/ signals unless o has column c, as q would otherwise give nulls for it
hasCol:{[o;c]
    if[not c in colNames o;
        '"kxda: no column ",string[c],"; the columns are ",", " sv string colNames o];
    }

/ the values of column c of o: a table's column, a dictionary's key or values,
/ a list itself, or a single value as a list of one
colOf:{[o;c]
    hasCol[o;c];
    $[.Q.qt o; (0!o) c;
      99h=type o; $[c~`key; key o; value o];
      one o; enlist o;
      o]}

/ the row positions a view covers
allRows:{[o;i] $[not i~(::); i; one o; enlist 0; til count o]}

/ the nested value at row i, column c, as the explorer drills today
drillVal:{[o;i;c]
    hasCol[o;c];
    if[(i<0) or i>=count o;
        '"kxda: no row ",string[i],"; there are ",string[count o]," rows, numbered from 0"];
    $[.Q.qt o; (0!o)[i;c];
      99h=type o; $[c~`key; key[o] i; value[o] i];
      o i]}

/ a view is (object; row positions or ::). One breadcrumb step on from v:
applyStep:{[v;s]
    o:v 0;
    i:v 1;
    k:first key s;
    a:s k;
    $[k~`sort;
        [c:toSym a`column;
         ii:allRows[o;i];
         f:$[`desc~toSym a`direction; idesc; iasc];
         (o; ii f colOf[o;c] ii)];
      k~`bounds;
        [bs:$[99h=type a; enlist a; a];
         ii:{[o;ii;b]
             vals:colOf[o;toSym b`column] ii;
             ii where vals within (castTo[vals;b`minimum]; castTo[vals;b`maximum])
             }[o]/[allRows[o;i]; bs];
         (o; ii)];
      k~`drill;
        (drillVal[o;"j"$a`row;toSym a`column]; ::);
      k~`plotType;
        v;
      '"kxda: unknown breadcrumb step ",string k]}

/ bytes an entry holds: its result, plus 8 per row index kept by its steps
sizeOf:{[e]
    idx:e[`views][;1];
    bytes[e`data] + 8*sum {$[x~(::); 0; count x]} each idx}

/ keep only as many rows as fit under the cap; the entry is marked cut
cutTo:{[e]
    d:e`data;
    if[one d; :e];
    m:floor count[d] * L[`cap] % e`size;
    d:m sublist d;
    e[`data]:d;
    e[`views]:enlist (d;::);
    e[`cut]:1b;
    e[`size]:sizeOf e;
    e}

/ drop entries idle for longer than the time to live
sweep:{[]
    k:ids[];
    if[0=count k; :()];
    old:k where (.z.p - E[k;`lastUsed]) > L`ttl;
    if[count old; E::(key[E] except old)#E];
    }

/ evict the least recently used entries, never keep, until under both caps
evict:{[keep]
    while[count k:ids[];
        if[(L[`cap] >= sum E[k;`size]) and L[`count] >= count k; :()];
        c:k except keep;
        if[0=count c; :()];
        lru:c first iasc E[c;`lastUsed];
        E::(key[E] except lru)#E];
    }

/ the view at step s of g's trail (0 is the query's result)
viewAt:{[g;s]
    v:E[g;`views];
    s:"j"$s;
    if[(s<0) or s>=count v; '"kxda: no breadcrumb step ",string s];
    v s}

/ the row positions of the page off..off+n-1 of a view
pick:{[v;off;n]
    ii:allRows . v;
    off:"j"$off;
    ii off+til 0|("j"$n)&count[ii]-off}

/ what describes a view's columns: name, q type, attribute, whether a key
colsInfo:{[o;whole]
    $[.Q.qt o;
        [t:0!o;
         c:cols t;
         flip `name`type`attribute`isKey!(c; type each t c; $[whole; attr each t c; count[c]#`]; c in keys o)];
      99h=type o;
        flip `name`type`attribute`isKey!(`key`values; (type key o; type value o); ``; 10b);
        flip `name`type`attribute`isKey!(enlist`values; enlist type o; enlist`; enlist 0b)]}

infoAt:{[g;s]
    v:viewAt[g;s];
    o:v 0;
    i:v 1;
    e:E g;
    `step`count`kind`columns`total`cut!(
        "j"$s;
        count allRows[o;i];
        $[.Q.qt o; `table; 99h=type o; `dictionary; (0>type o) or 100h<=type o; `atom; `list];
        colsInfo[o; i~(::)];
        e`total;
        e`cut)}

/ the evaluator used when the caller sends none: value the code in its context
defaultEval:{[a]
    cur:string system "d";
    system "d ",$[10h=type a`ctx; a`ctx; "."];
    r:.Q.trp[{`data`error`errorMsg!(value x; 0b; "")}; a`code; {[err;bt] `data`error`errorMsg!(::; 1b; err)}];
    system "d ",cur;
    r}

/ --- exported --------------------------------------------------------------

/ Run expr in ctx with ev (the extension sends evaluateQ.q's lambda; :: uses a
/ plain value) and keep its result for tab id, replacing the tab's old one.
/ Returns ev's result shape: data is the result's info, plus runtime in ms.
open:{[id;expr;ctx;ev]
    sweep[];
    g:gid id;
    E::(key[E] except g)#E;
    ev:$[ev~(::); defaultEval; ev];
    t0:.z.p;
    r:ev `code`ctx!(expr;ctx);
    ms:"j"$1e-6*"j"$.z.p-t0;
    if[r`error; :r];
    if[-1h=type .Q.qp r`data; :`data`error`errorMsg!(::; 1b; "Partitioned and splayed tables cannot be cached; select from them instead")];
    d:r`data;
    e:`expression`ctx`data`trail`views`created`lastUsed`size`total`cut!(expr; ctx; d; (); enlist (d;::); .z.p; .z.p; 0; count allRows[d;::]; 0b);
    e[`size]:sizeOf e;
    if[e[`size] > L`cap; e:cutTo e];
    E[g]:e;
    evict g;
    `data`error`errorMsg!(infoAt[g;0],enlist[`runtime]!enlist ms; 0b; "")}

/ Set tab id's breadcrumb trail: a list of steps, each a dictionary with one of
/ sort (column, direction), bounds (column, minimum, maximum; one or a list),
/ plotType, or drill (row, column). Steps shared with the old trail keep their
/ indexes. Returns the info of the last step.
steps:{[id;trail]
    sweep[];
    g:gid id;
    e:ent g;
    trail:$[99h=type trail; enlist trail; trail];
    old:e`trail;
    k:0;
    while[(k<count old) and (k<count trail) and (old k)~trail k; k+:1];
    vw:(k+1)#e`views;
    vw:{[vw;s] vw,enlist applyStep[last vw;s]}/[vw; k _ trail];
    E[g;`trail]:trail;
    E[g;`views]:vw;
    E[g;`size]:sizeOf E g;
    evict g;
    infoAt[g; count trail]}

/ the row count, kind and columns of step s of tab id
info:{[id;s] sweep[]; g:gid id; ent g; infoAt[g;s]}

/ the rows of one page of step s: n rows from position off
page:{[id;s;off;n] sweep[]; g:gid id; ent g; v:viewAt[g;s]; rowsOf[v 0; pick[v;off;n]]}

/ each row's position in the object of step s, for the same page: the Index
/ column, and the row a drill names
rowIds:{[id;s;off;n] sweep[]; g:gid id; ent g; pick[viewAt[g;s];off;n]}

/ cache[id]: the entry (expression, ctx, data, breadcrumbs, created, lastUsed);
/ cache[id;s]: the data as it stands at step s
cache:('[{[a]
    sweep[];
    g:gid first a;
    e:ent g;
    $[1=count a;
        `expression`ctx`data`breadcrumbs`created`lastUsed!e`expression`ctx`data`trail`created`lastUsed;
        [v:viewAt[g;a 1]; rowsOf[v 0; v 1]]]}; enlist])

/ forget tab id's result
drop:{[id] g:gid id; E::(key[E] except g)#E;}

/ mark tabs (ids) as used now; returns those with no entry (they missed)
touch:{[tabs]
    sweep[];
    g:gid each $[(type tabs) in -2 10 -11h; enlist tabs; tabs];
    have:g inter key E;
    if[count have; E[have;`lastUsed]:.z.p];
    g except have}

limits:{[] L}

/ set any of ttl (timespan), cap (bytes) and count (entries); returns them all
setLimits:{[d]
    if[`ttl in key d; L[`ttl]:"n"$d`ttl];
    if[`cap in key d; L[`cap]:"j"$d`cap];
    if[`count in key d; L[`count]:"j"$d`count];
    sweep[];
    evict 0Ng;
    L}

export:([version;stamp;open;steps;info;page;rowIds;cache;drop;touch;limits;setLimits])
