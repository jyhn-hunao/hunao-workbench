// 渲染分区 · ops（从 renderers.js 拆出 · 2026-11-27 · M2）
//
// 本组面板：reserved（预留占位；其余旧面板 2026-12-01 已删）
// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；
//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。

/* global el -- 共享 helper，定义在 renderers.js:29（分区文件单独 lint 时看不见） */

// ============ reserved：预留占位面板 ============
renderers.reserved = (body, meta) => {
  const box = el('div', 'reserved-box');
  box.appendChild(el('div', 'reserved-icon', '🕐'));
  box.appendChild(el('div', 'reserved-title', '预留'));
  box.appendChild(el('div', 'reserved-sub', meta.reserveNote || '待规划功能，敬请期待。'));
  body.appendChild(box);
};

