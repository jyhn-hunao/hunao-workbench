---
title: sheet-grid 支持多 sheet
date: 2026-12-04
tags: [决策]
---

# sheet-grid 支持多 sheet

## 要点
- sheet-grid.mjs 已支持多 sheet：xlsx 按 workbook.xml + workbook.xml.rels 定位每个 worksheet（名字、行列数、合并数都进 sheetIndex）；SpreadsheetML 按多个 <Worksheet> 逐个解析
- 用法：不给 --sheet 就全部 sheet 都出（控制台先列 sheet 清单再逐段打印）；--sheet 2 或 --sheet 母线 只取一个；--json 输出 {source, format, sheetIndex, sheets:[…]}，sheetIndex 恒含全部 sheet 供索引；--sheet 匹配不到时 exit 2 并列出可选清单
- 验证：二次模型配置空项原因统计.xlsx（3 sheet 主变/母线/输电线）列清单与选择均正确；昭通票面单 sheet 回归正常；功能台自检 run-ok
