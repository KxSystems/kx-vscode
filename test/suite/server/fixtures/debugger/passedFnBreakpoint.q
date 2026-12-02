prep:{
    x + 1
    };
double:{
    x * 2
    };
callFunction:{[fn; argument]
    r: fn prep argument;
    r
    };
callFunction[double; 1];
-1 "done";
