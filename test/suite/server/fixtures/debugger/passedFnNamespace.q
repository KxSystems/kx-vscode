double:{
    x * 2
    };
\d .util
double:{
    x * 3
    };
apply:{[fn; argument]
    fn argument
    };
\d .
.util.apply[double; 1];
-1 "done";
