# 胡闹的工作台 · 源码版

> 这是**当前可跑的工作台本体**，不是 DSH 模板，也不是上游公开版的复刻。
> 九个 UI 场景共用**一个 agent、一个 preset、一条主会话**；记忆、人格、关系、桌宠身体都在本仓里。

## 它是什么

- **外壳**：Electron 桌面端，负责窗口、顶栏、九块工作面、四十类面板、工具条、设置、桌宠进程、社交通道。
- **引擎**：DSH agent runtime，负责会话、工具、技能、上下文和模型调用；外壳只经 HTTP + token 连接。
- **定制层**：引擎侧 1 个 agent preset `pet` + 4 个零依赖插件；外壳侧 12 个客户端插件。
- **数据层**：场景记忆、项目记忆、人格记忆、技能、配置、聊天档案、需求库，全部是本机文件。

完整架构、与上游的差异、安装器状态见上级 [`README.md`](../README.md) 与 [`AGENTS.md`](../AGENTS.md)。

## 九块工作面

| 场景 id | 名称 | 干什么 |
|---|---|---|
| `pet` | **胡闹的大肥鱼** | 人格本体 + 桌宠 + 对话列表；人格 / 形象 / 关系 / 边界 / 聊天档案 / 派发台账 |
| `life` | **生活** | B站与日常内容：刷内容 / 追更 / 发布节奏 / 生活设置 |
| `code-dev` | **程序开发** | 项目与代码：文件 / Git / 预览 / 需求库 / 项目记忆 / AI |
| `social` | **社交** | 微信 / QQ / 飞书通道、消息流、外发闸门、回信路由、聊天档案 |
| `memory` | **记忆** | 神经元 / 代谢 / 待复核 / 记忆条目 / 注入台账 / 技能进化 / 自动维护 |
| `self-review` | **自我复盘** | 复盘预览 / 文档库（可新建·编辑·回收站） / 自动复盘（变化触发） / 网页版 AI（不挂 AI 对话面板） |
| `pc-cleanup` | **本地电脑** | 分区容量 / 大户排行 / 可清理体检 / 清理台账 |
| `console` | **工作台控制台** | 功能台 / 自动维护 / 工具策略 / 引擎引导与更新 |
| `stock` | **股市** | 自选盯盘 / 持仓收益 / 模拟下单 / K线 / AI；模拟账户照 A 股规则，不连券商 |

- 六块 AI 对话面板（`cd-ai` / `life-ai` / `mem-chat` / `pc-ai` / `pet-ai` / `st-ai`）全部指向同一条主会话「胡闹的大肥鱼」；`self-review` 不挂 AI 面板（只有预览 / 库 / 网页版）。
- 切场景只改 `外壳\data\当前场景.json`，不换会话；人格、记忆、关系、好感不分家。
- 「新对话」是全局换绑：所有场景 JSON、定位卡、身份索引、当前场景一次改完；旧对话留在列表，不自动归档。
- 对话列表每条可导出（md / zip，`外壳\session-manager.js` 走引擎自带的 `/api/session.markdown`、`/api/session.export`）与永久删除（先预览、两步确认、删前自动导 md 备份；清正文目录 + 投影缓存 + `session_projcache` 总表 + `workspace.json` 的三处引用）。当前对话、仍被别的面板绑着的、QQ / 微信 / 飞书路由会话拒删。

## 跑之前

| 检查 | 要求 | 不满足会怎样 |
|---|---|---|
| Node.js | **24.9+（24.x）**；`node -v` 能看到版本 | 引擎起不来或 `npm install` 报错 |
| DSH 引擎 | 把 DSH 引擎目录放到 `引擎\`（本机当前 `0.2.2-rc.5`；引擎目录不入库），或在 `引擎数据\.dsh\机器配置.json` 把 `engineVariant` 设成 `fork` 并指向仓外 fork 目录 | 启动停在「引擎启动失败 100%」 |
| 端口 | `3083`（引擎）/ `31238`（界面）/ `31240`（预览）/ `31239`（网页版 AI 桥）没被别的程序占 | 白屏、一直重试、网页版 AI 不可用 |
| 显示 | Electron 43.x；开发机 `43.4.0`，安装包固定 `43.0.0` | 安装包与源码行为可能不一致 |

> 引擎是**可替换**的：`bundled` 用 `12-源码照搬\引擎\` 目录，`fork` 用仓外 fork 源码。外壳不 import 引擎内部，换引擎只需保证 HTTP + token 接口不变。⛔ 不要手改 `引擎\` 里的上游文件；定制只写 `引擎定制\`。

## 第一次跑

```powershell
# 以下命令在 12-源码照搬 目录下执行
# 0) 先自检（Node / 引擎目录 / 场景 json / 渲染文件）
node 外壳\scripts\selfcheck.mjs

# 1) 安装依赖（只需一次）
cd 外壳
npm install

# 2) 启动（默认端口 3083）
cd ..
双击 启动.vbs

# 3) 核对主会话绑定（各 AI 面板应指向同一条主会话）
node 外壳\scripts\sessions.mjs --check
```

- 首次启动会自动建 / 修复主会话，**不需要给每个场景单独建会话，也不需要手填 `sessionId`**。
- 要换对话：点任一面板工具条的「新对话」；底层由 `外壳\scripts\main-session-bind.mjs` 做全局原子换绑，界面入口已经接好。
- 旧版本的「逐场景 `create-session.mjs` + 手填 sessionId」流程已经退役，只在 [`02-会话定位与跟随/`](../02-会话定位与跟随/) 的历史文档里保留。

## 目录

```
12-源码照搬\
  外壳\                 Electron 外壳（当前实现）
    main.js             主进程装配层；启动、窗口、引擎、定时
    preload.js          预加载桥
    ipc\                按域拆的 IPC：微信 / 社交 / OA / 场景 / 顶栏 / 行情 / 派发 / 窗口
    renderer\           渲染器主文件 + 14 组 renderers-*.js + 23 份 styles-*.css
    scenarios\          9 份场景 JSON + 定位卡 + 身份索引 + 场景能力清单
    data\               场景能力、桌宠设置、社交状态、需求库、自动维护、聊天档案
    pet\                桌宠设置模板与运行时
    桌宠\dsh-pet\       dsh-pet 0.4.9 源码（壳托管独立模式）
  引擎\                 DSH 引擎（外部依赖，整目录替换；不手改）
  引擎定制\              fork 定制层：1 个 preset（pet）+ 4 个零依赖插件 + 部署 / 自检 / 体检
  插件\                 12 个客户端插件（记忆回响 / 社交策略 / 回信路由 / 聊天档案 / 自动开口 / ...）
  工具\                 跨场景脚本：场景记忆、记忆打包、自动维护、桌宠、派发、发布前检查...
  引擎数据\.dsh\        引擎 home：配置、会话、profiles、技能、场景记忆
  说明\                 使用说明、记忆约定、桌宠接入
  发布\                 安装包 / 引擎包产物
  启动.vbs              启动器（端口 3083）
```

## 记忆机制

```
引擎数据\.dsh\场景记忆\
  <场景>\
    决策\ 坑\ 定论\        ← 一条记忆一个文件
    _索引.json             ← 神经元按它画点 / 连边
    _近期.md               ← 每轮注入的近期段
    项目记忆\<项目>.md      ← 项目薄卡
    身份卡.md / 场景画像.md
    学习\ 内容\ 日记\ 归档\
  _共享记忆\回流.md         ← 收工回流的跨场景线索
```

- **每轮注入**：`插件\记忆回响` 在 `agent/pre-step` 注入当前工位 §〇 / 近期 / 命中条目；有项目绑定再召回项目薄卡；人格场景另注入人格卡与个人规范。
- **写入**：`node 工具\scene-memory.mjs 写 --场景 <场景> --类 决策|坑 --标题 "..." --要点 "a|b" --证据 "<路径>::<片段>"`；相似 ≥50% 拒写，拿不准进待确认。
- **收工**：`node 工具\scene-memory.mjs 收工 --场景 <场景>` = 索引 + 近期 + 自动沉淀定论 + check + 待确认计数 + 回流。
- **召回**：`node 工具\scene-memory.mjs 召回 --场景 <场景> --词 "<关键词>"`；标题 ×3 / 标签 ×2 / 正文 ×1 + 牢固度 R ×0.6。
- **会忘**：每条记忆按 FSRS-5 记 S / D；R 低于冻结线 0.5 不再主动注入，搜索仍可见，查到一次自动解冻。
- **项目记忆**：`node 工具\memory.mjs recall --project "<项目根>" "<关键词>"` / `写` / `体检`。
- **可搬**：`node 工具\memory-bundle.mjs 打包` / `核对 --包 <目录>` / `恢复 --包 <目录>` / `升版`。
- **自动维护**：`node 工具\auto-maintain.mjs status`；六项（自动换会话 / 记忆整理 / 巡检 / 清缓存 / 孤儿 staging / 崩溃回滚）在控制台「自动维护」卡改。

## 引擎定制与插件

- `引擎定制\profile\cordis.patch.yml` 只保留 **1 个 agent preset `pet`**；9 个 UI 场景共用它，不要再加回场景 preset。
- 4 个引擎插件：`workbench-capability` / `workbench-persona` / `workbench-memory` / `workbench-tool-policy`。
- 12 个客户端插件：记忆回响 / 社交策略 / 回信路由 / 聊天档案 / 自动开口 / 工作台按钮 / 内容工具 / 技能进化 / 需求工具 / 省 token 守卫 / 命令护栏 / 上下文总线。
- 装 / 重装插件：
  ```powershell
  node 工具\memory-echo.mjs --apply
  node 工具\social-strategy.mjs --apply
  node 工具\reply-route.mjs --apply
  node 工具\auto-speak.mjs --apply
  ```
  插件 apply 到 profile 后**必须重启整壳**才生效。
- 换 fork 引擎：
  ```powershell
  node 引擎定制\deploy.mjs --home "<DSH_HOME>" --profile workbench --verify --fork "<fork根>"
  node 引擎定制\selfcheck.mjs
  node 引擎定制\healthcheck.mjs
  ```
  `机器配置.json` 的 `engineVariant` 决定用 `bundled` 还是 `fork`；不改引擎内核，定制只叠加插件与 patch。

## 二次开发

| 想改 | 改哪里 | 改完必跑 |
|---|---|---|
| 加 / 改场景 | `外壳\scenarios\*.json` + `_场景身份索引.md`；AI 面板统一指主会话，不新建独立会话 | `sessions.mjs --check`、`scene-capability.mjs 生成` |
| 加面板类型 | `外壳\renderer\renderers-<组>.js` 挂 `renderers.<type>`；跨文件全局用 `/* global */` | `test.mjs`、`undefined-check.mjs` |
| 改样式 | 按 `renderer\style-partitions.json` 追加到对应 `styles-<组>.css`；加载顺序就是覆盖关系，⛔ 不重排 | 面板 ⟳ 热更新 / `test.mjs` |
| 加 IPC | `外壳\ipc\<域>.js` 导出 `register(ctx)`；service 实例留在装配层 | `startup-smoke.mjs`（改 `main.js` 必跑） |
| 加工具 | `工具\*.mjs`，头部写 `@功能台` 声明；只读脚本自动进控制台目录 | `feature-console.js --verify`、`pre-release-check.mjs` |
| 加工位清单 | `外壳\scene-capability.js` 的 `MECHANISMS` / `KEYWORDS` / `COMMANDS` / `cardOf`；这里只登记「摆了什么、怎么做」，工具面归 preset，不按工位隔离 | `scene-capability.mjs 生成`、`scene-capability.mjs 核对` |
| 加记忆 | 走 `scene-memory.mjs 写`，不手搓 Markdown | `scene-memory.mjs check --场景 <场景>` |
| 改人格 / 关系 | 人格卡只在人格场景写；社交场景只读 `social-state.js` 的参数 | `pet-selfcheck.mjs`、`社交策略 自检` |

> 分层判据：**大脑决定看什么 / 学什么；手只提供工具与通道；性格只在人格卡；人拍板。** 手不能替大脑挑内容，插件不能另写一份语气，场景不能写别场景的记忆。详见 [`doc/分层设计理念.md`](../doc/分层设计理念.md)。

## 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| 启动后「引擎启动失败 100%」 | `引擎\` 不存在、布局不对，或 `forkEngineDir` 指错 | 确认 `引擎\lib\bin.js`（旧布局 `引擎\apps\cli\lib\bin.js`）存在；或改 `engineVariant` / `forkEngineDir` |
| 界面白屏 / 一直重试 | 端口被占用（常见：同时开了两个壳） | 关掉另一个实例，或先杀 3083 / 31238 端口进程再启动 |
| 场景标签点开是空的 | 主会话没绑上，或 `sessions.mjs --check` 不过 | 跑 `sessions.mjs --check`；点「新对话」重新换绑；看 `外壳\server.log` |
| 右侧 AI 面板「未连接」 | 没配模型 / 账号 | 点右上角「登录」或填 API Key（保存本机） |
| 记忆像没注入 | 插件没 apply、会话不对，或当前工位识别错 | `memory-echo.mjs --check` → `--apply` → 重启整壳；跑 `工具\workstation-probe.mjs` |
| 改了但界面没变化 | 场景配置切场景才重建；渲染器要 ⟳；主进程 / preload 要重启 | 先 ⟳；再切场景；最后重启整壳 |
| 插件改了没生效 | 只改了源码目录，没 apply 进 profile | 跑对应 `--apply`，再重启整壳 |
| 想换端口 | 默认 3083 / 31238 / 31240 / 31239 | 改 `引擎数据\.dsh\机器配置.json` 的 `ports`（或环境变量），重启整壳；⛔ 不改脚本里的数字 |
| 安装器与源码版本对不上 | 安装器是 rc.3，源码已 rc.5 | 用源码跑最新；重出安装包见上级 `08-升级与改造清单/安装包化清单.md` |

## 打包 / 发布

```powershell
# 源码 zip（排除 node_modules / 引擎 / 本机数据）
node 工具\package-app.mjs --out <盘根>:\发布

# Windows 安装器
cd 外壳
npm run build:installer

# 引擎包
node 工具\bundle-engine.mjs

# 发布前检查
node 工具\pre-release-check.mjs
```

## 边界

- 仓库不含密钥、真实账号、聊天原文、运行会话与日志；这些都在 `.gitignore` 的运行时目录里。
- 引擎是外部依赖：升级整目录替换，定制只叠加在 `引擎定制\`。
- 许可：MIT（见 `LICENSE`）；记忆方法论与内部实践文档另有版权，不在本仓库授权范围内。

> 上游只保留为历史基线；当前目录、启动方式、会话模型和上游都不是一套东西。装 / 改以本文件与 `AGENTS.md` 为准。
