modulePath: system"cd";
if [not modulePath in .Q.m.SP;
  .Q.m.SP,: enlist modulePath]

.foo:use`math
.foo.cube 10
.foo.cube 3
1+1
