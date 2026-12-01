# mlw · 记忆薄卡

> 正文在 `<项目根>\memory\`；本卡只放指针，不放业务知识。

<!-- AUTO:BEGIN -->
- 项目根：`D:\codeData\workData\workCode\mlw`
- 记忆索引：`memory\MEMORY_INDEX.md`（分类见各目录 README）
- 项目规则：`AGENTS.md`（默认不入库）；提交：见项目 `AGENTS.md` / `doc\提交准则.md`
- 最近 5 条：
  - `memory/function_realize/2026-11-25-态势大屏改版：删漏斗与就绪、右下三卡、云南-3D-地图.md` · 态势大屏改版：删漏斗与就绪、右下三卡、云南 3D 地图 · 2026-11-25
  - `memory/pitfalls/2026-11-25-大屏-3D-地图-0-值边界发黑且颜色被误读为告警.md` · 大屏 3D 地图 0 值边界发黑且颜色被误读为告警 · 2026-11-25
  - `memory/decisions/2026-11-24-前端浏览器基线必须兼容搜狗旧-Chromium.md` · 前端浏览器基线必须兼容搜狗旧 Chromium · 2026-11-24
  - `memory/pitfalls/2026-11-24-搜狗旧-Chromium-不认-inset-导致大屏圆环压到左上角.md` · 搜狗旧 Chromium 不认 inset 导致大屏圆环压到左上角 · 2026-11-24
  - `memory/function_realize/2026-11-23-态势大屏顶栏改为原型-viz-header-三列版式.md` · 态势大屏顶栏改为原型 viz-header 三列版式 · 2026-11-23
- 召回：`node "D:\codeData\myself\luanyujia-workbench\12-源码照搬\工具\memory.mjs" recall --project "D:\codeData\workData\workCode\mlw" "<关键词>"`
<!-- AUTO:END -->

## 当前状态（手写，≤3 行）
- 态势大屏已落地（9 个 `/screen/*` + 前端 9 区域）；窗口 KPI 仍只看所选年。
- 2026-12-01 设备投产已支持关联年度计划并回写计划类型（9 个提交落本地、未 push）；SQL `V2_0_258__prod_device_plan_rel` 待人工执行。
- 未联调（无 Nacos/DB）；前端 build 缺 echarts-gl 是坏的（历史遗留 3294cc4b）；高优仍为互斥恒 0；中优：跨页窗口口径、保电段数、后评估跟随。
