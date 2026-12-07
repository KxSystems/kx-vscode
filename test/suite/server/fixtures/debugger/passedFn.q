callFunction:{[fn; argument]
    fn argument
    };
double:{
    x * 2
    };
callFunction2:{[fn; arguments]
    fn . arguments
    };
add:{
    x + y
    };
callFunction[double; 1];
callFunction2[add; 1 2];
callFunction[add[10]; 1];
-1 "done";
