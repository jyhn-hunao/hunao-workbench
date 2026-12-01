# main.js 拆分执行计划

> 起于 2026-12-01。目标：`main.js` < 1500 行（V1 M2-④ 红线），当前 **4188 行**（起手 8352，已减 49.9%）。
> 这份文档只写「还剩什么、按什么顺序搬、每批怎么验」。机制来历见 `doc/决策日志.md`，依赖顺序的坑见 `doc/已知风险档案.md` 第 32 条。

## 1. 为什么会有这份计划

11-27 已经按 IPC 域拆过一轮（8797 → 7460 行，215 个通道搬进 `外壳\ipc\`）。之后 4 天 8 次提交，每次都在装配层加 20–180 行（原生侧栏 +183 / 布局注入 +112 / 会话归属 +74 / 记忆条目 +94…），**没有一次往回拆**——于是涨回 8352，比拆完还多。

所以现在两道一起上：

- **闸门**：`shell\scripts\test.mjs` 的 `MAIN_BUDGET`，涨一行就 fail。每拆完一批，把数字改小。
- **批次**：按「自洽 + 低依赖 + 不改行为」排序，一次只搬一个簇，每批跑冒烟。

## 2. 已拆（28 个 ipc 域 + 8 个服务模块）

`appwin` / `balance` / `channel-priority` / `dispatch` / `feature` / `fs-panel` / `git` / `life` / `market` / `memory-entries` / `memory-panels` / `OA` / `office-pdf` / `pet` / `prefs` / `remote-access` / `requirement` / `review` / `scene` / `session` / `skills` / `social` / `topbar` / `wechat` / `window` / `host-tools` / `plugins` / `sysinfo`

服务/域模块（无通道或只带少量通道，都放 外壳 根不在 ipc/ 下）：`auto-maintenance.js`（后台自动维护 13 个入口）/ `engine-update.js`（环境适配 + 记忆包 + 更新检查 12 个入口）/ `preview-window.js`（手机预览包装页与钉住）/ `topbar-service.js`（人格待办 + 顶栏跑脚本 + 最近文件夹）/ `orphan-partitions.js`（孤儿 harness 分区回收）/ `external-links.js`（webview 外链分三分区策略接管）/ `session-rotate.js`（换会话全套 + `harness:rotate` 通道 + 到期自动换 tick）/ `pet-body-service.js`（桌面身体连接 / ticker / 说话 / 右键菜单 / 通知 / 上游检查）/ `webai-bridge.js`（本地网页版 AI 桥 + `/pet/chat` 对话入口）

本计划期间新搬的二十五批（2026-12-01）：

| 批 | 域 | 通道 | 结果 |
| --- | --- | --- | --- |
| 1 | `remoteAccess` → `ipc/remote-access.js` | 4 | 8352 → 8303 |
| 2 | `feature` → `ipc/feature.js` | 6（纯转发） | 8303 → 8299 |
| 3 | 记忆三抽屉 → `ipc/memory-panels.js` | 7 | 8299 → 8190 |
| 4 | `mem-entries` → `ipc/memory-entries.js` | 8 | 8190 → 8099 |
| 5 | `life` + `channel` → `ipc/life.js` + `ipc/channel-priority.js` | 3 + 3 | 8099 → 8006 |
| 6 | `review` → `ipc/review.js` | 11 | 8006 → 7742 |
| 7 | `settings` + `theme` + `models` → `ipc/prefs.js` | 2 + 1 + 1 | 7742 → 7603 |
| 8 | `balance` → `ipc/balance.js`（导出 `startPoll`） | 3 | 7603 → 7491 |
| 9 | `appwin` → `ipc/appwin.js`（导出 `scheduleFollow`，窗口事件不动） | 5 | 7491 → 7400 |
| 10 | **git 族 19 个** → `ipc/git.js`（整段切，仅加缩进） | 19 | 7400 → 6631 |
| 11 | `kun:file:*` + pick + disks + probe → `ipc/fs-panel.js` | 9 | 6631 → 6484 |
| 12 | **桌宠设置与身体控制** → `ipc/pet.js`（5 个 let 改 getter） | 15 | 6484 → 6343 |
| 13 | **后台自动维护**（总开关 / 巡检 / 整理 / 日记 / 周记 / 采集 / 两个自愈）→ `auto-maintenance.js` | 0 | 6343 → 5550 |
| 14 | **技能清单 + 技能进化** → `ipc/skills.js`（两段在 main.js 相隔 700 行，合并成一个模块） | 3 | 5550 → 5317 |
| 15 | **环境适配 + 记忆包 + 引擎更新检查** → `engine-update.js` | 0 | 5317 → 5179 |
| 16 | **「手机预览」包装页** → `preview-window.js` | 0 | 5179 → 4982 |
| 17 | **人格待办 + 顶栏跑脚本 + 最近文件夹** → `topbar-service.js` | 0 | 4982 → 4749 |
| 18 | **孤儿 harness 分区回收** → `orphan-partitions.js` | 0 | 4749 → 4650 |
| 19 | **webview 外链接管** → `external-links.js`（6 个符号段外 0 引用） | 0 | 4650 → 4559 |
| 20 | **Office / WPS → PDF** → `ipc/office-pdf.js` | 1 | 4559 → 4472 |
| 21 | **换会话全套**（交接/建会话/换绑/归档 + 到期自动换）→ `session-rotate.js`（`toolNode` / `killTree` 留在 main.js：`mainSessionSvc` 更早按值传参） | 1 | 4472 → 4188 |
| 22 | **桌面身体全套**（连接/重连 · 状态 ticker · 说话队列 · 右键菜单 · 通知长轮询 · 上游形象检查）→ `pet-body-service.js`（568 行，`petBodyClient` / `petBodyRunId` / `petBehaviorDirector` / 队列 / 计数器全归模块，外面走 6 个 getter） | 0 | 4188 → 3634 |
| 23 | **网页版 AI 桥 + `/pet/chat` 对话入口** → `webai-bridge.js`（292 行，IPC + HTTP + 对话入口整体搬，共用状态不切断；`lastFocusedWin` 留给 main.js 的窗口员维护，模块经 getter 读） | 0 | 3634 → 3348 |
| 24 | **宿主通用工具**（打开 / 定位 / 删到回收站 / 外链 / 网站探活 / 手机尺寸窗口）→ `ipc/host-tools.js`（102 行，两段切：中间夹着一条 `fs-panel` 的 require 不能连带） | 5 | 3348 → 3249 |
| 25 | **插件清单 + 工具清单** → `ipc/plugins.js`（65 行）/ **负载胶囊 CPU·GPU·内存** → `ipc/sysinfo.js`（51 行）/ 剪贴板 + `shell:open-path` → `ipc/host-tools.js`（10 行） | 4 | 3249 → 3130 |

> **整段切的威力（批 10）**：git 族 772 行原样切走，只做「整体加两格缩进 + 头部 ctx 解构」，
> 一行实现都没改。前提是先用脚本扫段内用到的外部标识符（`fs/path/execFile/log/warnOnce/SHELL_DATA_DIR`），
> 确认没有窗口/启动期状态。这类段最安全也最省事——比手抄可靠，且不会漏。

## 3. 剩余批次（按顺序做）

| 批 | 目标簇 | 通道 | 位置 | 依赖 | 风险 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| 16 | 零散剩余 | 29 | 全散 | `webai` 6 / `app` 4 / `harness` 4 / `engine` 3 / `site` 3 / `boot` 2 / `kun` 2 / clipboard·code·plugins·shell·tools 各 1 | — | **不拆**（见下方红框）；纯转发类的可随时处理，但收益已进入个位数 |

> ⛔ **明确不拆的簇**：`boot`（启动页进度/重试）、`engine`（首启下载/安装）、`harness`（url/ready/token 等待/注入诊断）、`site:base`、`app:version`。
> 它们依赖 `lastBoot` / `harnessToken` / `engineIsForeign` / `startServer` 等启动期可变状态，属于装配层本体；搬走只会把状态传递搞成意大利面，且是在改启动链路（M 级）。
>
> ⛔ **`webai` 不拆（2026-12-01 判定）**：6 个 IPC 与 `webAiServer`（HTTP）共用 `webAiPending` / `webAiWinVer` / `WEB_AI_WANT`；而这个 HTTP 服务同时承载 `/pet/chat`（桌面身体对话桥）。只搬 IPC = 把共享状态切断；整体搬 = 把桌宠链路一起搬进 webai 域，边界更差。要动它必须连带桌宠 chat 服务一起设计，不属于「搬通道」范畴。
>
> **天花板判断**（2026-12-01 更新，已到 **3348**）：两块硬骨头已干掉一块（桌面身体桥 + 右键菜单，批 22 整段搬走，测试的 3 条字面检查改成合并 `main + ipc/pet.js + pet-body-service.js` 源）。剩最后一块——**启动进度 364**（绑 `lastBoot` / `sendBoot` / `bootRunning`，被 `startServer` 全链调用）与**首启下载引擎 ~300 行**（`engine:download` / `installEngineThenStart` 直接调 `startServer`）。这两块是同一个病灶：**启动链路本身的时序**，搬走必然要把 `startServer` / `sendBoot` 当参数传进去，属于改启动链路（M 级），按项目规则要先出方案再动手，不在「搬通道」范畴。
>
> ⛔ **多窗口段不能整体搬**：`broadcast` / `windowOfEvent` 是全仓核心函数（几百处调用），只能把「布局持久化」那一小簇拆出去，收益不到 100 行。
>
> **2026-12-01 批 23 推翻了原先「webai 不拆」的判断**：当时担心「只搬 IPC = 切断共享状态，整体搬 = 把桌宠链路拖进 webai 域」。实际做法是**整体搬**（IPC 6 个 + HTTP 服务 + `/pet/chat` 对话入口 + 队列/窗口版本表全进同一个模块），结果边界反而更清楚了——它们本来就是「一个本地 HTTP 入口的两副面孔」。留下的唯一外部绑定是 `lastFocusedWin`（窗口员在 `createWindow` 的 focus 事件里写），改成 main.js 持有 + 模块 getter 读，没有时序问题。
>
> 再往下压就不是搬通道了：**窗口管理**（`createWindow` / 布局）、**引擎启停**（`startServer` 全链）、**内联服务装配**（各 `createService` 按铁律 14 必须留装配层）——三块独立工程，要做得另开计划。

## 2.1 搬迁时顺手发现并修掉的真 bug

| 日期 | 位置 | 现象 | 处置 |
| --- | --- | --- | --- |
| 2026-12-01 | `renderer\renderers-social.js` | `startBiliTrack` / `startBiliProbe` 全仓无定义（实现随 45fc204 渲染器分区拆分丢失），但调用还在。一抛 `ReferenceError`，后面挂 `did-finish-load` / `did-fail-load` 的那一串监听就全执行不到 ⇒ **webview 面板永远卡在加载态** | 改成 `window.xxx` + `typeof` guard，不丢将来恢复的空间；原实现约 120 行待补回 |
| 2026-12-01 | `renderer\renderers-ops.js` | 分区文件单独 lint 看不见 `renderers.js:29` 的共享 `el`，`no-undef` 误报 4 处 | 文件头加 `/* global el */` |
| 2026-12-01 | `外壳\scripts\test.mjs` | 桌宠检查按字面在 `main.js` 里搜 `pet:persona-sync` 等通道名，通道一搬就误报 3 条 | 改成 `petChSrc = mainSrc + ipc/pet.js` 合并文本再查 |

> ⚠ 教训 1：`no-undef` 对 `typeof 未声明变量` 也会报，想让 lint 放行且运行时安全，用 `window.xxx` 取属性最稳。
> ⚠ 教训 2：**凡是「按字面搜 main.js」的结构检查，拆通道后都会误报**。搬家前先 grep `scripts\test.mjs` 里有没有同名字符串，有就一并改成「合并 main + ipc 源」。
> ⚠ 教训 3：`undefined-check.mjs` 走 npx eslint 缓存，并发写文件时会扫到中间态给出假报错；报错行号与源码对不上时，等一秒复跑一次再判。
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
