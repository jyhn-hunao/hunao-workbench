// 渲染分区 · boot（2026-12-07 · 超线拆分）
//
// 原来这段在 renderers.js 末尾：DOM 就绪后跑 decorateShell()。
// 现在 decorateShell 依赖 webai / topbar 两个 part，必须等它们加载完再跑，所以单独成文件，
// 放在所有 renderers-part-* 之后、renderer.js 之前。

/* global decorateShell */

// 脚本在 </body> 前加载 → DOM 已就绪；万一以后挪进 head，这里也能补上
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', decorateShell, { once: true });
} else {
  decorateShell();
}
