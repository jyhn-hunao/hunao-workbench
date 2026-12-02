// boot-recover.js —— 启动期崩溃恢复（2026-12-02 · P2-1）
//
// 为什么要有它：`database.write()` 的顺序是「写 .tmp-write → unlink 目标 → rename」。
//   Windows 上不能直接 rename 覆盖已存在文件（EEXIST），所以必须先 unlink；而 unlink 之后、
//   rename 之前崩掉，目标文件就消失了 —— 只剩 .tmp-write（完整的新内容）和 .bak（旧内容）。
//   如果没人收拾，下一次启动读到的就是「文件不存在」，切项目 / 台账 / 场景 json 会静默回默认值。
//
// 谁调：main.js 在 rotateLog() 之后、任何人读数据之前，一行 require。
// 判据与日志都在 database.js 的 recoverDirs（零依赖、能用内存 fsx 自检），这里只管「扫哪几个目录」。

module.exports = function bootRecover(ctx) {
  const path = require('path');
  // 只扫三个平铺目录，不递归：这些 json 都在同一层
  const dirs = [
    path.join(ctx.dshHome, 'storages'),
    path.join(ctx.shellDir, 'data'),
    ctx.scenariosDir,
  ];
  return require('./database').recoverDirs(ctx.fsx, dirs, ctx.log, ctx.warnOnce);
};
