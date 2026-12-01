# 工作台 fork DSH 全面改造设计

> 状态：设计稿 v3（外壳定位修正）。基于 DSH 源码仓库 `deepseek-ai/deepseek-harness`（tag `dsh-v0.2.2-rc.5`）源码级核查。
> 本文取代 2026-11-26 的适配版设计稿（已删，那版是「不改引擎、只拆外壳插件」的三期方案）；`doc/引擎扩展点登记.md` 的契约清单降级为 fork 后的上游契约基线，仍可复用。
> v3 修正：v2 曾建议「外壳降级为 DSH 自带 desktop」，是错的。外壳保留工作台自建的，理由见第四节。

## 结论

工作台与 DSH 的「差异」不在理念，在**载体**。DSH 是**全插件 harness**，工作台的四层理念（大脑/手/性格/人）在 DSH 里每一层都有原生 package 承载；工作台却把 DSH 当黑盒 LLM 引擎，在外壳上用文本注入（`agent/pre-step`）模拟这套分层。

**改造方向 = fork DSH 引擎（把四层落成引擎插件结构）+ 保留工作台自建外壳（界面与场景面板个性化）。两边契约不变：外壳仍只经 HTTP + token 认识引擎。** 依赖包做不了引擎侧这件事，fork 才能做；外壳侧不需要换，因为工作台本来就是壳引擎解耦的。

## 一、诊断：现在别扭在哪

三层错位：

1. **载体错位**：场景=能力容器，但容器是「JSON + SKILL 文本 + `MECHANISMS` 文字清单」，全靠每轮注入的 prompt 文本维持，没有代码级结构。
2. **分层靠自觉**：大脑/手的分界靠「测试扫句式」（扫"我挑了 / 这不归我管"）+ `exit 3`，是文本纪律，不是机制。
3. **能力不可见**：手会什么靠 `MECHANISMS` 文字清单，大脑靠读文本知道手会什么，会漏、会漂移。

## 二、源码级认知：DSH 已备好四层的原生承载

DSH 是 Cordis 微内核：**没有特权核心，一切皆插件**（模型适配器、工具注册表、会话日志、agent loop 本身都是插件，可替换），profile/bundle 组合成插件树。

| 工作台层 | DSH 原生承载 | 机制（源码确认） |
|---|---|---|
| 性格（人格卡） | `dsh-persona` | preset 挂 persona row，prefix/suffix 段遮蔽部署默认，`complete` 可独占 prompt |
| 手（场景能力） | `dsh-skill` + `ctx.tools` | SKILL.md 能力容器，provider 分层，model/user-invocable；工具 scoped 注册 |
| 场景（隔离） | `dsh-agent-preset` + `dsh-scope` | per-agent scoped 分层注册；preset=能力组合（YAML 定义 child plugins） |
| 大脑（决定） | `tools/restrict` + `tools/pre-execute` | 命令白名单 allow-list；执行前策略 waterfall（allow/deny/ask） |
| 大脑（派手） | `dsh-agent-team` + subagent | 任务 DAG（createTask / owner / blockedBy / revision CAS） |
| 人（拍板） | `dsh-user-approval` | approval/request waterfall，ask/never，审计对 |

关键机制（源码确认）：

- **scope 分层**：`ctx.tools` / `ctx.skills` / `ctx.systemPrompt` 都是 host+per-scope layered，全局层 + scope 层合并，nearest wins。**场景=一个 scope，能力注册进该 scope 层。**
- **persona 唯一真源**：`deployment:persona-prefix/suffix` 段全局只有一个，preset 挂 `dsh-persona` row 遮蔽它。**人格卡 = 人格场景 preset 的 persona row。** 但 DSH **不内置**「只有人格场景能挂 persona」的约束——per-scope persona 是每个 preset 都可用的能力。工作台要机制化「性格唯一真源」，得自写加载期守卫：非人格场景 preset 挂 persona row 即 fail loud。
- **工具白名单**：`tools.restrict({allow})` 对 scope 继承的工具做交集；deny-only 放行未列出的，allow-list 排除它们；scope 自己的注册豁免。**场景能力 = 该 scope 的 allow-list。**
- **守卫三道闸**：`tools/pre-execute` waterfall（allow/deny/ask）→ `ctx.tools.guard()`（单调 deny）→ approval（ask 未授予则 deny）。注意：上游 `packages/guard/` 现有实现只是 loop-hygiene（重复调用提醒、超时策略），**不是命令白名单**；工作台的「大脑决定」守卫要自写，挂在这三道闸上。
- **派发**：`dsh-base` 自带 subagent + agent-team（Team mode 默认 off，root session 开启）。任务 DAG，owner 认领，blockedBy 依赖，revision 比较交换。

## 三、核心映射：四层如何落成引擎结构

对照真源 `doc/分层设计理念.md`：

| 工作台现状 | fork 后落法 |
|---|---|
| `scenarios/*.json`（id/panels/sessionId） | 每场景一个 `agent-preset`，plugins=能力清单 |
| `scene-capability.js` 的 `MECHANISMS` 文字清单 | 删除，能力=preset 的 plugins（代码即清单） |
| 人格卡 `pet/设置.json` persona 文本 | 人格场景 preset 挂 `dsh-persona` row（prefix=人格真源）+ 加载期守卫禁其它场景挂 persona |
| 记忆回响插件（`agent/pre-step` 注入） | `systemPrompt.context()`（动态 context，cache-safe，scoped） |
| `dispatch.mjs --to` 跨场景派活 | `agent-team` 任务 DAG + subagent（`dsh-base` 现成） |
| 派发回执（手干完回大脑） | agent-team task `completed` + `send_message` 回报 |
| 人拍板（exit 3 等人点头） | `approval/request`（ask→未授予则 deny） |
| 社交通道（QQ/微信/飞书） | 通道 adapter plugin（工作台自写，挂社交场景 preset） |
| 场景记忆 MD + 索引 | `skill`（SKILL.md provider）或 session 事件日志 |

关键转变：**能力不再写进文本清单，而是写进 preset 的 plugins**。大脑「知道手会什么」从读 `MECHANISMS` 文本，变成读 preset 的插件树——代码级、不会漂移。

**「回执」必须拆成两义**，之前混为一条是错的：

- **派发回执**（手干完回大脑）= agent-team 的 task `completed` 状态 + `send_message`。
- **人拍板**（拿不准交回人）= `approval/request`，未授予则 deny。

## 四、fork 策略与边界

### 仓库

- fork `deepseek-ai/deepseek-harness` 到自有 gitee（origin）
- `upstream` 指向 deepseek-ai，跟踪上游发版
- 分支：`main` 只跟踪上游；`workbench` 放工作台定制

### 边界（纠正一个可能的误解）

fork ≠ 大改引擎内核。DSH 的设计哲学是 **「Plugins, not loop changes」**——新行为走扩展点，改 agent-loop 才要动内核。

fork 的正确姿势：

1. **默认全做插件**：工作台四层全部落成新 plugin/bundle/profile，放在 fork 的 monorepo 里，**不手改上游 packages**。
2. **只动内核当例外**：确需改 agent-loop/session/tools 内核时，单列 patch 清单，每次 rebase 上游逐条复核。
3. fork 的意义 = 拥有源码、可改内核、控制版本；不是「必须改内核」。

### 组合策略

`dsh-base` 是共享第一层（模型连接、完整工具集、持久会话、sandbox、approval 默认、subagent、agent-team）。工作台 profile = **`dsh-base`（第一层）+ `dsh-workbench` bundle（后续层）+ profile patch**，不改 dsh-base、不替换它。场景的工具收窄靠 scope 层 `tools.restrict({allow})`，不是删 dsh-base。

### 外壳归谁（v3 修正）

**外壳保留工作台自建的 `12-源码照搬/外壳/`，不换成 DSH 的 `apps/desktop`。** 理由三条：

1. **外壳的价值恰恰在个性化**：场景面板、桌宠 Live2D、控制台、记忆/社交/关系面板，这些 DSH desktop 都不提供，改造它成本极高（TS + Cordis client plugin + slots 体系），每次上游 rebase 还要重合。
2. **工作台早已壳引擎解耦**：`main.js:5` 明写「壳与 Harness 解耦——只通过 HTTP+token 认识它」。因为解耦了，引擎换成 fork 后，**外壳一行不用改**。这是原设计留下的红利。
3. **两种集成方式本就不同**：DSH desktop 是 Electron 内嵌自己的 Web 前端（走 IPC）；工作台是外部壳 + HTTP 连独立引擎。混用只会同时丢掉两边的优势。

所以分工是：

| 仓库 | 收什么 | 动不动 |
|---|---|---|
| fork（`dsh-harness-src`） | 引擎源码 + `packages/workbench/*` 定制插件 + `workbench` profile | 改 |
| 工作台（`luanyujia-workbench`） | Electron 外壳、场景面板 UI、桌宠、控制台、工具脚本 | 基本不动，只改引擎启动指向 fork 构建产物 |

**唯一要守的契约**：fork 引擎必须保住 `dsh web`（现在用 `web` profile）的启动行为与 `?token=` URL 输出，因为外壳 `captureToken()` 靠解析这行。fork 里改这块要同步改外壳。

## 五、目标目录结构

```
dsh-harness-src/             # fork 后的仓库（引擎侧）
├── packages/
│   ├── core/…               # 上游，不手改
│   ├── workbench/           # 工作台定制（新增）
│   │   ├── bundle/          # dsh-workbench bundle（profile 组合，叠 dsh-base 之上）
│   │   ├── scene/           # 场景 preset 定义（各业务场景 → preset）
│   │   ├── persona/         # 人格卡（胡闹的大肥鱼）+ 加载期守卫
│   │   ├── memory/          # 记忆回响 → systemPrompt.context
│   │   ├── channel/         # 社交通道 adapter（QQ/微信/飞书）
│   │   ├── dispatch/        # agent-team 派发语义
│   │   └── guard/           # 命令白名单 + 大脑决定守卫（自写）
│   └── …
└── …

luanyujia-workbench/         # 工作台仓库（外壳侧，基本不动）
├── 12-源码照搬/
│   ├── 外壳/                # Electron 壳 + 场景面板 UI（保留）
│   ├── 插件/                # 现有 DSH 客户端插件（逐步迁进 fork）
│   └── 工具/                # 脚本
└── doc/
```

（具体包名待实施阶段定，此为方向。）

## 六、分阶段迁移路线

**期一：装配层（把文本注入换成原生机制）**
- 人格卡 → 人格场景 preset 挂 `dsh-persona` + 加载期守卫（非人格场景禁挂 persona）
- 记忆注入 → `systemPrompt.context()`
- 场景能力清单 → 每场景 preset 的 skill/tool 注册
- 验证：人格、能力、记忆都从「文本」变成「结构」，大脑读到的是插件树

**期二：观测层（事件流 + 场景认领）**
- `session/event` 作为唯一权威结果，回放可重建
- `agent/created` 认领场景（preset 决定 scope）

**期三：控制层（命令白名单 + 人拍板）**
- 每场景 preset 用 `tools.restrict({allow})` 只暴露自己的工具
- 自写「大脑决定」守卫挂 `tools/pre-execute` / `guard`
- 动钱动账号 → `approval/request`
- 先 shadow（只记录不拦截），再 enforce

**期四：派发层（大脑派手）**
- `dispatch.mjs` → `agent-team` 任务 DAG（`dsh-base` 现成，开启 Team mode + 定制语义）
- 大脑 createTask，手认领 owner，blockedBy 依赖；派发回执 = task completed

## 七、关键设计决策（需你拍板）

| 冲突/决策点 | 现状 | fork 后建议 |
|---|---|---|
| AGENTS.md「引擎不手改、整目录替换」 | 依赖包时代铁律 | 改为「插件优先、内核例外、patch 清单」；引擎换成本仓 fork 的构建产物 |
| 偏好「引擎为基础、外壳为定制层，不得绕过外壳自行启停」 | 外壳 spawn 引擎进程、token 由壳捕获 | **不变，且更贴合**：fork 后外壳仍 spawn 引擎、仍由壳管启停、token 仍由壳捕获；只是被 spawn 的对象从外部依赖包变成自建 fork 产物 |
| 外壳归属 | 工作台自建 Electron 壳 + 场景面板 | **保留**（v3 已改）；不换 DSH desktop |
| **大脑/手是平级还是树形** | 工作台现状：平级常驻场景 + 消息派发 | DSH 原生：root+subagent 树。需定：场景是否作为大脑的常驻 subagent/team 成员 |
| 场景记忆 MD 体系 | 工作台自建 | 迁移为 skill/session 事件，保留读能力过渡 |

## 八、风险与取舍

1. **上游 rebase 成本**：fork 后每次 deepseek-ai 发版要 merge/rebase，内核 patch 逐条复核。缓解：默认插件化，内核 patch 压到最少。
2. **契约漂移**：DSH 是 pre-stable API，改一处要更新所有 consumer。fork 后我们就是 consumer，必须跟上。
3. **HTTP 契约必须守住**：外壳靠解析引擎启动行里的 `?token=` URL。fork 若改 `dsh web` 启动输出，外壳会立刻白屏。缓解：这条列为 fork 的守线，改则同步改外壳。
4. **构建链被占**：本机默认 node 是 v22.23.2，DSH 要求 `>=24.9.0`；构建须用 `nvm/v24.22.2` 的 node，pnpm 也要对齐 `pnpm@11.28.5`。不解决跑不起来。
5. **能力清单从文本到代码**：短期要重写各场景 preset 定义，工作量集中在期一。
6. **大脑/手树形化**：工作台「平级常驻场景」是既有心智模型，改成 root+subagent 树可能改变「常驻」语义，需要期四前验证。

## 九、待实施前核实（不阻塞本设计）

- `goal` / `plan` 包精确 API（大脑「要不要办 / 先做哪件」的机制化落点）
- 大脑/手树形模型的可行性：常驻场景能否作为 team 成员/常驻 subagent（而非每次派发临时 spawn）
- 工作台 13 场景现有 SKILL 资产迁移到 DSH skill 形态的映射表
- 社交通道 adapter（QQ/Napcat、微信/SnowLuma、飞书）在 DSH 里的接入点（webhook / remote-access / acp 哪个合适）
- fork 构建产物如何让外壳的 `spawn` 指向它（复用 `12-源码照搬/引擎/` 位置，还是新增 `引擎-fork/`）
