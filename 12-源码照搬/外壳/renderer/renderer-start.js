// renderer 分区 · start（2026-12-07 · 超线拆分）
//
// 原来 renderer.js 末尾直接 init()；现在 init 依赖 panels / drawer 两个 part，
// 必须等它们加载完再跑，所以单独成文件，放在两个 part 之后。

/* global bootFail, init */

// 顶层调用兜底：init 抛错也要在界面上留痕（否则表现为空白窗口）
init().catch((err) => bootFail('初始化主流程', err));
