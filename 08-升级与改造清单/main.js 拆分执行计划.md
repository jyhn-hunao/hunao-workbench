# main.js 拆分执行计划

> 起于 2026-12-01。目标：`main.js` < 1500 行（V1 M2-④ 红线），当前 **7742 行**（起手 8352）。
> 这份文档只写「还剩什么、按什么顺序搬、每批怎么验」。机制来历见 `doc/决策日志.md`，依赖顺序的坑见 `doc/已知风险档案.md` 第 32 条。

## 1. 为什么会有这份计划

11-27 已经按 IPC 域拆过一轮（8797 → 7460 行，215 个通道搬进 `外壳\ipc\`）。之后 4 天 8 次提交，每次都在装配层加 20–180 行（原生侧栏 +183 / 布局注入 +112 / 会话归属 +74 / 记忆条目 +94…），**没有一次往回拆**——于是涨回 8352，比拆完还多。

所以现在两道一起上：

- **闸门**：`shell\scripts\test.mjs` 的 `MAIN_BUDGET`，涨一行就 fail。每拆完一批，把数字改小。
- **批次**：按「自洽 + 低依赖 + 不改行为」排序，一次只搬一个簇，每批跑冒烟。

## 2. 已拆（17 个域）

`channel-priority` / `dispatch` / `feature` / `life` / `market` / `memory-entries` / `memory-panels` / `OA` / `remote-access` / `requirement` / `review` / `scene` / `session` / `social` / `topbar` / `wechat` / `window`

本计划期间新搬的六批（2026-12-01）：

| 批 | 域 | 通道 | 结果 |
| --- | --- | --- | --- |
| 1 | `remoteAccess` → `ipc/remote-access.js` | 4 | 8352 → 8303 |
| 2 | `feature` → `ipc/feature.js` | 6（纯转发） | 8303 → 8299 |
| 3 | 记忆三抽屉 → `ipc/memory-panels.js` | 7 | 8299 → 8190 |
| 4 | `mem-entries` → `ipc/memory-entries.js` | 8 | 8190 → 8099 |
| 5 | `life` + `channel` → `ipc/life.js` + `ipc/channel-priority.js` | 3 + 3 | 8099 → 8006 |
| 6 | `review` → `ipc/review.js` | 11 | 8006 → 7742 |

## 3. 剩余批次（按顺序做）

| 批 | 目标簇 | 通道 | 位置 | 依赖 | 风险 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| 7 | `appwin` | 5 | ~3610-3706 | 6 个可变状态 + `spawn` | 中高 | ⚠ `scheduleAppwFollow` 被 2599/2600 的窗口事件回调引用，搬它必须先改那两处注册；状态传容器对象 |
| 8 | 零散前缀 | ~25 | 全散 | 各自 | 低 | life / channel 已在批 5 做掉；剩 skills / site / engine / boot / settings / balance / models / theme / plugins / shell / code / tools / clipboard |
| 9 | `webai` | 6 | | webai 服务 | 中 | |
| 10 | `pet` | 15 | | `petSvc` / `petBodyClient` / 3 个定时器状态 | 高 | 与身体生命周期耦合最深，放后面 |
| 11 | `kun` | 30 | | 横跨 5000 行 | 高 | ⛔ 前缀≠域边界，拆前先判簇（`oa:` 混预览窗口的前车之鉴） |

> 批 8 看着碎，实际最省事：这些前缀大多只有 1–3 个通道、几行转发，可以一次搬 5–6 个进一个 `ipc/misc.js`。
> ⚠ **搬完记得查场景记忆里的证据指针**：`决策\*.md` 会写 `12-源码照搬\外壳\main.js::通道名`，通道搬走以后发布前检查的「记忆闸门」会报证据失效（批 5 踩过：`决策\2026-11-25-生活配置面板.md`）。改成新的 `ipc\<域>.js::通道名` 即可。

## 4. 每批的五步（不许跳）

1. **判簇**：这簇通道是否只依赖「本轮之前已声明」的常量 / 服务？`require` 位置必须晚于最后一个依赖（`const/let` 有 TDZ，`node --check` 与 no-undef 都抓不到）。
2. **建模块**：`ipc/<域>.js`，`module.exports = function register(ctx)`；头部写清「搬出哪几个通道 + 一起搬出的私有件 + 为什么是这一批」。
3. **改装配层**：删段 → 换成 `require('./ipc/<域>')({ ... })`；service 实例留在 `main.js`（退出清理要拿同一个对象）。
4. **验**：`node shell\scripts\startup-smoke.mjs`（抓 TDZ / 通道重复注册）+ `node shell\scripts\test.mjs`（IPC 配对 / 依赖顺序 / 体量）。
5. **落水位**：`MAIN_BUDGET` 改成新行数。

## 5. 验收（每批都必须满足）

- `startup-smoke.mjs`：注册 handler 总数 **390 不变**、无通道重复注册、8+ 个域 require 都走过初始化。
- `test.mjs`：`IPC 配对 392 / 392`、`IPC 依赖顺序` 域数递增、`main.js 体量 = 基线`。
- `MAIN_BUDGET` 只有往下调，没有往上调——除了「新增功能确实必须进装配层」，那种情况要在提交正文写清为什么不能进 ipc 域。

## 6. 已知的坑（动手前必读）

1. **`__dirname` 不是同一个**：`ipc/` 里的 `__dirname` 是 `外壳\ipc`，原 `main.js` 的是 `外壳`。凡是 `path.join(__dirname, '..', '工具', ...)` 的，必须改成 `path.join(ctx.shellDir, '..', '工具', ...)`（批 3 踩过）。
2. **可变状态只能传容器**：`petBodyClient` / `appwProc` / `appwSeq` 这类会在运行期被重新赋值的，传值快照等于搬了个死的。
3. **前缀不等于域**：`oa:` 混过预览窗口、`kun:` 跨 5000 行。判簇看「它们共不共用同一批状态」，不看名字。
4. **`ctx` 少一项就是运行期 undefined**：`ipc/` 模块没有静态检查，漏传一个 `fs` 只在某个按钮点下去时才炸。搬完按通道逐个点一遍（或读一遍依赖清单）。
