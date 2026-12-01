double: {
    result: x*2;
    result
    }
square: {x*x}
cube: {square square x}
export:([double; square; cube])
