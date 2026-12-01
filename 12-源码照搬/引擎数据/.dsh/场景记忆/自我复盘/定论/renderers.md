---
kind: 定论
topic: renderers
date: 2026-11-13
status: confirmed
generated_by: 工具/scene-memory.mjs 沉淀
tags:
  - 定论
  - renderers
sources:
  - 决策/2026-11-11-刷新面板-mjs-只热更-renderers-js-改.md
  - 决策/2026-11-11-fs-writeFileSync-直接对-1-1MB-的.md
  - 坑/2026-11-11-renderers-js-的-blob-是-CRLF-为主.md
evidence:
  - D:/codeData/myself/luanyujia-workbench/12-源码照搬/引擎数据/.dsh/场景记忆/自我复盘/决策/2026-11-11-刷新面板-mjs-只热更-renderers-js-改.md::2026-11-11（新增 `<script>` 标签必须重启）：`refresh-panel.mjs` / ⟳ 只热更 `rendere
  - D:/codeData/myself/luanyujia-workbench/12-源码照搬/引擎数据/.dsh/场景记忆/自我复盘/决策/2026-11-11-fs-writeFileSync-直接对-1-1MB-的.md::2026-11-11（写盘要原子）：`fs.writeFileSync` 直接对 1.1MB 的 `renderers.
---
# renderers

> 由 3 条同主题记忆自动汇总的**草案**：`## 摘要` 每条来源一句，方便一页看完全貌。
> AI/用户归纳后请写进 `## 结论` 并把 `status` 改成 `confirmed`（confirmed 不会被 `沉淀 --force` 覆盖）；`sources/topic` 由工具维护。

## 摘要

- 2026-11-11 `refresh-panel.mjs` / ⟳ 只热更 `renderers.js`，改 `index.html` 的标签不算"热更"，要：2026-11-11（新增 `<script>` 标签必须重启）：`refresh-panel.mjs` / ⟳ 只热更 `renderers.js`，改 `index.html` 的标签不算"热更"，要重启一次工作台；所以"我改了但界面没变"要区分是没生效 · `决策\2026-11-11-刷新面板-mjs-只热更-renderers-js-改.md`
- 2026-11-11 `fs.writeFileSync` 直接对 1.1MB 的 `renderers.js` 截断重写，正在运行的工作台若：2026-11-11（写盘要原子）：`fs.writeFileSync` 直接对 1.1MB 的 `renderers.js` 截断重写，正在运行的工作台若此时重载就会读到半截。改法：写 `<file>.tmp` → `rename`（仓里 · `决策\2026-11-11-fs-writeFileSync-直接对-1-1MB-的.md`
- 2026-11-11 `renderers.js` 的 blob 是 CRLF 为主 + 242 行 LF：2026-11-11（混合行尾又踩）：`renderers.js` 的 blob 是 CRLF 为主 + 242 行 LF；`git add`（autocrlf=true）会把整文件规范化成 LF ⇒ diff 从 66 行变 19276 · `坑\2026-11-11-renderers-js-的-blob-是-CRLF-为主.md`

## 结论

1. 热更只覆盖 `renderers.js`；改 `index.html` 的 `<script>` 标签必须重启整壳。「改了但界面没变」先区分是没生效还是写错。
2. 对运行中的大文件写盘必须原子：写 `<file>.tmp` → `rename`，禁止 `fs.writeFileSync` 直接截断重写（壳正跑着重载会读到半截）。
3. 混合行尾的大文件（如 1.1MB 的 renderers.js）用 `git -c core.autocrlf=false add` 暂存，再 `diff --cached --numstat` 复核，防止 66 行 diff 膨胀成上万行。

## 来源

- 2026-11-11 `refresh-panel.mjs` / ⟳ 只热更 `renderers.js`，改 `index.html` 的标签不算"热更"，要 · `决策\2026-11-11-刷新面板-mjs-只热更-renderers-js-改.md`
- 2026-11-11 `fs.writeFileSync` 直接对 1.1MB 的 `renderers.js` 截断重写，正在运行的工作台若 · `决策\2026-11-11-fs-writeFileSync-直接对-1-1MB-的.md`
- 2026-11-11 `renderers.js` 的 blob 是 CRLF 为主 + 242 行 LF · `坑\2026-11-11-renderers-js-的-blob-是-CRLF-为主.md`
