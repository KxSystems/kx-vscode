callFunction:{[fn; argument]
    fn argument
    };
walk:{[n]
    r: $[n > 0; callFunction[walk; n - 1]; n];
    r
    };
walk 2;
-1 "done";
