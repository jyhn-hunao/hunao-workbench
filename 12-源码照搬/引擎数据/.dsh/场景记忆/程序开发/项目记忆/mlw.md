# mlw · 记忆薄卡

> 正文在 `<项目根>\memory\`；本卡只放指针，不放业务知识。

<!-- AUTO:BEGIN -->
- 项目根：`D:\codeData\workData\workCode\mlw`
- 记忆索引：`memory\MEMORY_INDEX.md`（分类见各目录 README）
- 项目规则：`AGENTS.md`（默认不入库）；提交：见项目 `AGENTS.md` / `doc\提交准则.md`
- 最近 5 条：
  - `memory/function_realize/2026-12-06-计划与重大工程改为plan_year.major_project_id一列.md` · 计划与重大工程改为plan_year.major_project_id一列 · 2026-12-06
  - `memory/function_realize/2026-12-04-2026-12-04-计划填报删除补齐关联清理.md` · 2026-12-04 计划填报删除补齐关联清理 · 2026-12-04
  - `memory/function_realize/2026-12-04-检修申请单票面按-Excel-8-列网格重建.md` · 检修申请单票面按 Excel 8 列网格重建 · 2026-12-04
  - `memory/function_realize/2026-12-04-年计划填报导入改造：五页流式解析-+-批量落库-+-重大工程关联.md` · 年计划填报导入改造：五页流式解析 + 批量落库 + 重大工程关联 · 2026-12-04
  - `memory/handoffs/2026-12-04-检修申请单票面改造交接.md` · 检修申请单历史页 + 票面详情改造交接（2026-12-04） · 2026-12-04
- 召回：`node "D:\codeData\myself\luanyujia-workbench\12-源码照搬\工具\memory.mjs" recall --project "D:\codeData\workData\workCode\mlw" "<关键词>"`
<!-- AUTO:END -->

## 当前状态（手写，≤3 行）
- 态势大屏已落地（9 个 `/screen/*` + 前端 9 区域）；窗口 KPI 仍只看所选年。
- 2026-12-01 设备投产已支持关联年度计划并回写计划类型（9 个提交落本地、未 push）；SQL `V2_0_258__prod_device_plan_rel` 待人工执行。
- 未联调（无 Nacos/DB）；前端 build 缺 echarts-gl 是坏的（历史遗留 3294cc4b）；高优仍为互斥恒 0；中优：跨页窗口口径、保电段数、后评估跟随。
