foo:{
    a: 1;
    b: 2;
    c: a + b + x;
    c
    }

bar: {
    foo[1] + foo[2]
    }

quux: {
    bar each til 3
    }

quux[]
