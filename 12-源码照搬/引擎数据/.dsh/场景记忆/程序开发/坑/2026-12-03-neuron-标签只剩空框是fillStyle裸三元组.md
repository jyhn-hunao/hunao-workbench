---
title: neuron：标签只剩空框、字完全不显示，是 fillStyle 收到裸三元组
date: 2026-12-03
tags: [坑, 界面, 画布]
evidence:
  - 12-源码照搬\外壳\renderer\renderers-neuron.js::function kpal()
  - 12-源码照搬\外壳\renderer\renderers-neuron.js::function drawLabels(items, list)
  - 12-源码照搬\外壳\renderer\renderers-neuron.js::function hexA(hex, a)
consolidated_into: 定论/agent-preset.md
---

# neuron：标签只剩空框、字完全不显示，是 fillStyle 收到裸三元组

## 要点
- 现象：记忆神经元的节点标签只剩一圈描边的空白圆角框，标签文字完全消失（用户连着两次反馈「字看不清」，截图里全是空框）
- 真因：kpal() 里 `labelFg: text` / `labelFgForce: text`，而 text 是 `cssRgb('--text')` 返回的裸三元组 `"36,49,42"`。Canvas 的 ctx.fillStyle 收到非法颜色字符串时不报错、不抛异常，静默保留上一次赋值——上一次刚 fill 完标签底色（近白），于是变成白字写白卡
- 同一类错误还有项目节点的 `C.delivery` / `C.archived`：裸三元组进 `hexA()` 被当 hex 解析，产出 `rgba(NaN,...)`，等于没上色
- 修法：所有喂给 canvas 的颜色必须完整。`labelFg` / `labelFgForce` 拼成 `'rgb(' + text + ')'`；`hexA()` 顶部先判 `h.indexOf(',') >= 0` 就走 `rgba(h,a)`，不再按 hex 解析
- 判据：canvas 上「有框没字 / 有节点没色」→ 先去查那个颜色字符串是不是 `"r,g,b"` 裸三元组。浏览器不会告诉你错，只会静默沿用它前一个值
- 排障入口：drawLabels 开头有一次性的 `wbWarn('标签色 fg=… bg=… lbl=…', 'neuron')`，server.log 搜 `(neuron)` 就能看到本轮实际用的 fg/bg/alpha 和第一个标签文本

## 验证
- `node --check renderer\renderers-neuron.js` 过；`node scripts\test.mjs` 237 文件全过
- 真机：切到记忆场景后 server.log 出现 `(neuron) 标签色 fg=rgb(36,49,42) … lbl=记忆`，截图标签文字清晰可读
