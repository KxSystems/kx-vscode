h:{[z]
  a:z+1;
  b:a*2;
  b+3};
w:1;
g:{[y]
  r:h[y*2];
  r+1};
r:g[5];
-1 "after: ",string r;
