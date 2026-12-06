---
title: 表格取证工具 sheet-grid：照搬界面先抽网格事实
date: 2026-12-04
tags: [决策]
consolidated_into: 定论/webview.md
---

# 表格取证工具 sheet-grid：照搬界面先抽网格事实

## 要点
- 工具：12-源码照搬\工具\sheet-grid.mjs（功能台已登记，@功能台 自检 run-ok）
- 能力：SpreadsheetML 2003 XML 与 xlsx 都能读；输出列宽、全宽比例、段内比例（去掉首列，直接当 grid-template-columns）、合并跨度、每格文本与对齐（h/v/wrap）；支持 --json / --pairs（标签→值列候选）/ --rows a-b / --help
- 用法：照搬票面或报表时先 node sheet-grid.mjs <原件> --json g.json，再按 g.json 写布局表；不再手工数格子、不再靠截图猜列宽
- 限制：pairs 只是候选提示需人工确认；xlsx 只读第一个 sheet；不支持 xls（97-2003 二进制）；xlsx 缺列宽时按已知宽度中位数补并标 estimated
