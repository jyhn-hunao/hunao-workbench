---
title: engine-skin：场景0静态 webview 是假元素
date: 2026-12-03
tags: [坑, 界面, 引擎]
evidence:
  - 12-源码照搬\外壳\renderer\engine-skin.js::function isEngine(wv)
  - 12-源码照搬\外壳\renderer\index.html::harness-webview
  - 12-源码照搬\外壳\server.log::注入成功
consolidated_into: 定论/webview.md
---

# engine-skin：场景0静态 webview 是假元素

## 要点
- index.html:86 的 `<webview id="harness-webview">` 在当前 Electron 下只是 HTMLElement（ctor=HTMLElement、insertCSS 为 undefined），加载不了内容；真引擎面板是 `persist:harness-panel-<面板>-<会话后8位>`
- isEngine() 除 partition 前缀外必须再判 `typeof wv.insertCSS === 'function'`，否则 paint 在假元素上同步抛 insertCSS is not a function，日志每轮刷一条像故障
- insertCSS 在 webview 未 attached / 未 dom-ready 时是同步抛（The WebView must be attached to the DOM…），paint 要 catch + 300ms×N 退避，再靠 1.5s 扫描与 4s 对账续命
- 排障只看 外壳\server.log 的 tag engine-skin：`扫描到 …✓引擎/·跳过` 看元素能力，`注入成功 <皮肤>/<深浅> <分区>` 确认生效
