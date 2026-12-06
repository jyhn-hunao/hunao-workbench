# Super-agent 适配设计 · Router / Worker / 工单

> 2026-12-03 · 状态：**P0 影子层已落地**（数据层 / 策略 / 影子触发 / dispatch 双写 / 只读工单台 / 项目解析）；P1 派工与租约 UI 待做
> 对象：[DeepSeek Super-agent 架构](https://deepseekagent.io/zh/guides/deepseek-super-agent-architecture)（2026-11-02）
> 一句话：骨架已经对了六成，缺的不是再做一个 agent，而是把「事件」变成「工单」的那一层。

## 0. 结论先说

| 结论 | 内容 |
|---|---|
| 已符合 | 单入口、授权（Mandate）、回执逐级上浮、重启后能追 |
| 半符合 | Source / Trigger、Ticket、Policy、Subscription |
| 不符合 | Router 不执行、Worker 按工单隔离、observe 模式 |
| 该不该照抄 | 不照抄。文章要求 Router 完全不干活；工作台的价值是「总入口能陪你干活」。只对**事件**分离，**当面指令**仍直接做 |
| 单会话能不能共存 | **能**。冲突的不是「单会话 vs superagent」，是「把 worker 定义成一条专用会话」。改成**工单租约**：一张单同一时刻只有一个持有者，主会话 / 项目会话 / worker 都可以持单，换手写交接 |
| 最小改动 | 一张工单表（合并派发单 + 任务总线）+ Trigger 层 + 工单租约（holder / handoff / history）+ 策略表 + 观察模式 |
| 工期 | P0 1 天 / P1 2 天 / P2 3 天 / P3 2 天 / P4 1 天，共 9 人天（不含回归测试） |

## 1. 逐条对照

十条判据，按文章的定义逐条核，证据只写文件与事实，不写推测。

| # | 文章要求 | 工作台现状 | 判定 |
|---|---|---|---|
| 1 | 用户只面对一个长期在线的主入口 | 八个工位共用一条主会话（`04-场景-会话-项目.md` §3.1），入口是 `pet` 场景的 `pet-ai`，`pet-convs` 是会话列表 | ✅ 符合 |
| 2 | Router 只接事件、判意图、派工，不长时间写代码 | 文档口径已经是「她不干活，只把一句话归到能接的场景」（`12-源码照搬/说明/跨会话派发与回执.md` §8），但**同一条 sessionId 同时在八个工位执行**；主会话跑长活时不能同时路由（`01-系统总览.md` §6 代价 2） | ❌ 名义符合、机制未分离 |
| 3 | 明确配置的 Source，事件转成可审计的 Trigger，带去重与线程 | 有 QQ（`qq-session.js`）、微信（`wechat-channel.js`，默认 `per-chat`）、定时（`pet/定时.json` → `pet.mjs 派`）；飞书是保留档位。**没有 Trigger 记录层**，通道收到消息直接进各自会话 | ◐ 有源，无 Trigger |
| 4 | 一个 Ticket 一个执行上下文，保存授权范围 | 有两套账：`派发单`（`.dsh/派发/*.json`，`pending/done/timeout/closed`，带 `mandate/parent/rootFrom`）与 `任务总线 v1`（`.dsh/任务/收件箱|处理中|状态|取消`，`kind=diary/weekly/review/dispatch/receipt/channel`）。两套互不认识 | ◐ 能力齐，账本分裂 |
| 5 | 每个 Ticket 持有不可随意扩大的 Mandate | `dispatch.mjs` 有默认 Mandate：「只做本条任务、可改项目目录、不动引擎、不提交不推送、越界即停回问」；`receipt.mjs` 收口 | ✅ 符合（缺执行闸门） |
| 6 | Policy：allowed list / admission table 判断谁能发起工作 | 有 `routes`（关键词 → 会话 + `self/read/confirm/never`）、`pet-settings.dispatchPolicy`（通道降级、按动作类型升级）、`待批准.json`、QQ 双开只接指定号、外发闸门。**没有「哪个源、谁能开单」的准入表** | ◐ 有派工规则，无源级准入 |
| 7 | 一个 Ticket 一个 Executor Session + 独立目录 | 执行会话按**项目目录**分（`code-dev` 多目录、`sessionProjectFollow`），派发目标是项目会话。没有 `worker-<ticket>`；两个工单进同一项目 = 同一条会话，上下文互串 | ❌ 不符合 |
| 8 | Subscription：后续评论 / CI / 评审回到正确任务 | 回执按单回派发方；`回信路由` 按来源人回；`rootFrom` 逐级上浮；看门狗能抓「子单 done、外层仍 pending」。**外部 thread 没有订阅关系**：QQ 群里下一句追问不会被认成某张单的后续 | ◐ 回执链有，订阅没有 |
| 9 | 重启后关系仍在，能从「会话」变成「工作成员」 | 派发单、任务状态都落盘；`watchdog.mjs` 可巡检；壳重启后 `lastBeatAt` 可判孤儿 | ✅ 符合（任务级，不是工具调用级） |
| 10 | 先以 `observe` 模式记录「本来会做什么」 | 只有 `dispatch.mjs --dry`（核对会话与单子，不投递）；`workstation-probe` 是注入预演，不是行为预演 | ❌ 不符合 |

小结：3 项符合、4 项半符合、3 项不符合。**骨架是对的**，缺口集中在两处：事件没有统一入口、工单没有统一身份。

> 本表是**改造前快照**（2026-12-03 上午核查）。P0 已补 Trigger 记录层与 observe 影子单，见 §6「P0 落地记录」；判据本身不改，方便以后回看差在哪。

## 2. 为什么不能照抄

| 文章前提 | 本仓现实 | 裁决 |
|---|---|---|
| Router 完全不执行，只保留沟通视角 | 工作台只有一个 agent、一条主会话；人格、记忆、关系全在这条线上（铁律 7 / 10） | 不分离人格，只分离**职责**：事件类任务 Router 不执行，当面指令照常执行 |
| 一 Ticket 一个 Executor Session、独立目录 | 引擎一条会话只能有一个 cwd；建会话要过 `create-session.mjs`，还要 workspaceId 才不进「未分组」；用户还会直接打开项目会话干活 | 改成**租约**：一单同一时刻一个持有者，持有者可以是主会话、项目会话或 worker；隔离的是**写权限与上下文**，不是会话身份 |
| 引擎持久化运行状态、resumeToken | 改引擎 = 违反铁律 3；引擎也拿不到「正在执行那一轮」的内部阶段 | 不追工具级恢复，只做任务级：单子 + 心跳 + 孤儿提示（与 `四道边界` §3.2 一致） |
| 托管产品、多租户 | 单机单用户、数据都在本机 | 不引入数据库 / 队列 / 守护进程，继续 JSON + 壳的 `timerTick` |
| 主动发现符合规则的问题 | 工作台已有「定时触发 + 待批准 + 外发闸门」 | 沿用，不新增「自主扫描互联网」 |

设计原则五条：

1. **事件才开单，当面才动手**。用户在当前工位说的一句话，不绕工单，直接做。
2. **一张单**。派发单、任务总线、工单，最终只留一个真源；旧账双写一周再停。
3. **能判的用代码，判不了的才问模型**。Router 的主体是策略表，不是提示词。
4. **默认观察**。新源先跑 `observe`，确认「本来会开什么单」后再开 `live`。
5. **不改引擎**。worker 会话、工单卡、回执全部走现有 RPC / 文件 / 插件。

## 3. 目标模型

```
Source（QQ / 微信 / 飞书 / 定时 / Git / 本地目录）
   │  ① 读位置、去重、线程、发起人
   ▼
Trigger（工单/触发/<时间>-<源>.json）
   │  ② 过策略表：谁能开、开不开、开给谁
   ▼
Router（总入口会话 · pet-ai）
   │  ③ 能判的直接开单；判不了的调 ticket_open；再不行问人
   ▼
工单（工单/<id>.json · 状态机 · mandate · subs · holder）
   │  ④ 绑定：项目会话空闲就绑它，忙就新建 worker；也可以你自己接手
   ▼
┌───────────────┬────────────────┬─────────────────┐
│ 主会话（明确说）│ 项目会话（你开着）│ worker（默认无人值守）│
└───────────────┴────────────────┴─────────────────┘
   │  同一时刻只有一个 holder
   ▼
回执 → 工单 done → 回原 thread / 派发方 → 执行会话归档（项目会话不归档）
```

与文章的区别只有一处，但要写死：**Router 的「不执行」只对带事件标记的消息生效**。用户当面提的需求，主会话仍然是那双手。

### 3.1 什么时候开单、谁持有（判据表）

| 情况 | 开单？ | 默认持有者 |
|---|---|---|
| 消息来自配置过的 Source（QQ / 微信 / 飞书 / Git / cron）且被判为任务 | 必须 | worker；项目会话空闲可绑 |
| 用户在任意工位说「派给 X / 后台做 / 开个单」 | 必须 | X 会话；没有则 worker |
| 用户在项目会话说「接手 <单号> / 继续这个单」 | 已有单 | 当前项目会话（claim） |
| 用户在项目会话直接提新任务 | 可不单 | 当前项目会话 |
| 用户在主会话说「你直接做」（事件单） | 已有单 | 主会话（claim，需明确指令） |
| 一句话问答、查询、记忆写入、人格闲聊 | 不开 | 当前会话 |
| 外发消息、动钱、删除、改权限 | 开单也要人批准 | 持有者 + 待批准 |

### 3.2 状态机

```
observed ──(转 live)──> queued ──> running ──> done
                          │           │  ├──> failed
                          │           │  └──> waiting（等人）
                          │           └──> timeout（心跳断）
                          └──> cancelled（人工作废）
```

只有 `done / failed / cancelled / timeout` 是终态；`observed` 是影子态，永不投递。

### 3.3 租约：单会话与 superagent 共存的关键

三条不变量：

1. **一张单同一时刻只有一个持有者**（`holder`）。防止两个会话同时改同一件事。
2. **一条会话同一时刻只持一张单**。引擎一轮只能干一件事，持有第二张单必须先 release 第一张。
3. **换手必须写交接**。`release` / `handoff` 不写 `handoff.done / next / traps` 直接拒绝——这是「不静默兜底」。

规则：

| 动作 | 谁调 | 行为 |
|---|---|---|
| `claim` | 任何会话 | 无 holder 或租约过期 → 成为 holder，`state=running`，写 `history`；被活着的 holder 占着 → 拒绝，要「收回」两步确认 |
| `release` | 当前 holder | 必须写交接；清 holder，`state=queued` |
| `handoff` | 当前 holder | 原子换手：先写交接，再把 holder 换成目标会话；旧 holder 立刻变只读 |
| 心跳 | 壳 tick（P1） | P0 只按 `leaseMinutes` 判 `stale`（默认 30 分钟没更新 = 掉线，工单台报警）；P1 壳 tick 再用该会话 transcript 的 mtime 自动刷 `holder.lastBeatAt` |
| 超时 | 壳 tick（P1） | 超过 `leaseMinutes` 释放 holder，回 `queued`；P0 只标 stale，不自动换人 |

角色跟着持有走：主会话持有单时它就是 worker；项目会话持有单时它也是 worker；没人持有就排队。**不需要为「单会话」和「superagent」二选一，它们是同一张单的两种持有方式。**

## 4. 六个新增件

### 4.1 Trigger 层：`工单策略.json` 的 `sources` 段 + `trigger.mjs`

**为什么需要**：现在每条通道各自起会话，系统不知道「今天进来了多少件事、哪些被处理了、哪些漏了」。Trigger 层的唯一职责是把「消息」变成「可审计的事件」，不负责判断任务内容。

`<DSH_HOME>/工单策略.json` 的 `sources` 段（原设计单列 `事件源.json`，P0 已并入策略表：一个文件、一个读点）：

```jsonc
{
  "v": 1,
  "sources": {
    "qq-group-123456": {
      "kind": "qq",
      "enabled": true,
      "admission": { "allow": ["qq:10001"], "deny": [] },   // 空 = 拒绝；"*" = 显式全开
      "auto": "confirm",                                     // auto | confirm | never
      "defaultProject": "mlw",                               // 可选：这个源默认归哪个项目；必须真在项目登记表里，话里点了名以话为准
      "observe": true,
      "quota": { "perDay": 20 }
    },
    "cron-pet": { "kind": "cron", "enabled": true, "admission": { "allow": ["system"] }, "auto": "auto", "observe": true },
    "github-luanyujia": { "kind": "github", "enabled": false, "repo": "ydcy_studio/hunao-workbench", "auto": "confirm", "observe": true }
  }
}
```

`trigger.mjs` 只做五件事，全部确定性：

1. **读**：从各源拿原始消息（QQ / 微信由壳轮询，cron 由 `timerTick`，Git 由 webhook 或定时拉取）。
2. **去重**：`dedupeKey = sha1(sourceId|chat|msgId或正文)` 前 20 位；`工单\去重\<hash>` 存在即丢；标记自带 7 天有效期（读到过期即删，`清理` 再兜一遍）。
3. **准入**：查 `admission.allow`；不在表里 → 记 `rejected` 审计，不回消息（防探测）。
4. **产 Trigger**：写 `工单\触发\<id>.json`，字段 `id / sourceId / kind / thread{chat,msg} / requester{id,name} / text / at / dedupeKey`。
5. **交策略**：走 `ticket-policy` 的 `decide` 判 `auto / confirm / never / observe`；`auto` 直接开单，`confirm` 开 `waiting` 单（P0 只记录；P1 接批准队列），`never` 只审计。

不做的事：不判断「这句话是不是任务」（交给 Router / 策略关键词）、不建会话、不回复。

### 4.2 工单：一张表，两个旧账做视图

**位置**：`<DSH_HOME>/工单/<id>.json`（运行时数据，`.gitignore` 已挡同类目录）。

```jsonc
{
  "v": 1,
  "id": "20261203-142210-a1b2c3",
  "kind": "dispatch",                  // dispatch | channel | cron | git | local
  "state": "queued",
  "source": { "id": "qq-group-123456", "kind": "qq", "thread": { "chat": "group:123456", "msg": "..." } },
  "requester": { "id": "qq:10001", "name": "" },
  "title": "修一下技能面板空列表",
  "prompt": "……",
  "mandate": "只改 工具\\X.mjs，不动引擎、不提交",
  "holder": { "kind": "worker", "sessionId": "", "title": "", "since": 0, "lastBeatAt": 0, "leaseUntil": 0 },
  "handoff": { "from": "", "at": 0, "done": "", "next": "", "traps": "" },
  "history": [{ "sessionId": "", "from": "<上一个持有者会话，或空>", "to": 0, "reason": "claim|release|handoff|timeout" }],
  "cwd": "D:\\codeData\\workData\\workCode\\mlw",
  "project": "mlw",                    // 项目登记名（认不出就空，不拿会话标题冒充）
  "parent": "",
  "root": "",
  "subs": [{ "kind": "qq", "chat": "group:123456", "thread": "msg-789" }],
  "artifacts": [],
  "createdAt": 0, "startedAt": 0, "closedAt": 0, "closedWhy": ""
}
```

> 工单只认 `holder.sessionId`，不存顶层 `sessionId`；旧派发单（`任务` JSON）沿用 `from` / `to`，两张账靠 `dispatchId` 互指。

字段口径：

| 字段 | 含义 | 谁写 |
|---|---|---|
| `state` | 状态机唯一真源 | 壳 `ticket-store`，插件只读 |
| `mandate` | 本次授权，一次一单 | 开单方；holder 不许改 |
| `holder` | 当前持有者（主 / 项目 / worker）+ 租约 | `claim/release/handoff` 原子写 |
| `handoff` | 换手交接（做到哪 / 下一步 / 坑） | 旧 holder 写，`release/handoff` 时必填 |
| `history` | 换手轨迹 | 每次 claim/release/handoff 追加 |
| `subs` | 回哪去（thread 订阅） | Trigger 层；回执后保留 |
| `lastBeatAt` | 心跳：P0 记 claim / handoff 时刻，`stale` 按租约判；P1 再由壳 tick 按持有会话 transcript 的 mtime 刷新 | store 写；壳 tick（P1） |
| `artifacts` | 交付物路径 / 提交号 | `close` 接受 `artifacts` 数组；P0 的 `receipt.mjs` 只回填结论文本，路径回填留到 P1 |

**合并策略**（不推倒）：

- `dispatch.mjs` 改为「先写工单，再投消息」，`派发单` 保留为只读投影：工单用 `dispatchId` 指回派发单（派发单暂不反写 `ticketId`，P1 补），一周后停写派发单。
- P1：`task-client.mjs` 的 `submit` 增加 `ticketId` 可选字段；有单时状态回流到工单。任务总线仍是**执行协议**（收件箱 → 处理中 → 状态），工单是**业务身份**，两者不是竞争关系。
- P1：`watchdog.mjs` 改读工单，判据不变：超时 / 干完没回执 / 子单 done 外层 pending。

### 4.3 执行会话：先绑项目会话，忙才新建 worker

**选会话顺序**（`worker-session.mjs`，不重写 RPC）：

1. 单里写了 `to` → 先 `claim` 那个会话；claim 成功就用它。
2. 工单有 `project`，且该项目已登记会话空闲 ≥ `bind.idleMinutes`（默认 3 分钟）→ `claim` 项目会话。
3. 否则新建 worker：`node 外壳\scripts\create-session.mjs --title "工单 <id后6位>" --cwd "<项目根>"`，再 `claim`。
4. 并发已满（默认 3 条运行中的 worker）→ 停在 `queued`，由 tick 每 30 秒补位。

**写归属**（第 3 档才写；项目会话只加 `ticket` 引用，不改它原来的绑定）：

- `会话归属.json`：`scene=code-dev`、`panel=""`、`dir=CWD`、`project=…`、`primary=false`、`ticket=<工单id>`、`refs=[]`。
- worker 会话不进场景 JSON、不改任何面板绑定、不参与主会话换绑。

**工单卡注入**（`记忆回响` 新增 `ticketBlock`，只对当前 holder 会话生效）：

```
## 工单
20261203-142210 · 来源 QQ群「xx」· 授权：只改 工具\X.mjs，不动引擎
交接：做到哪 / 下一步 / 坑（换手时必读）
交付：结论回执 + 改动文件清单；越界即停回问；收工说「收工 <单号>」。
```

上限 160 字；主会话、通道会话、普通项目会话都不注入，零成本。

**收口**：

- 跑完 → `receipt.mjs --ticket <id>` 回填 `artifacts / state=done / closedAt`，并 `release`；
- 中途要走 → `release --handoff` 写交接，单回 `queued`，下一个 holder 接着做；
- 换人 → `handoff` 原子换手，旧 holder 变只读；
- 失败 → `state=failed` + `closedWhy`；
- 关闭后 7 天只归档 **worker 会话**（`session.js` 归档，不删除）；项目会话不归档；当前正在看的 worker 不许归档。

**并发**：默认 3 条 worker 同时跑，超出的单停在 `queued`，由 `timerTick` 每 30 秒补位。上限写 `工单策略.json`，不写死在代码。绑到项目会话的单不占 worker 并发额度。

### 4.4 策略表：`工单策略.json` + `ticket-policy.mjs`

`<DSH_HOME>/工单策略.json`：

```jsonc
{
  "v": 1,
  "mode": "observe",           // observe | live（全局总闸）
  "concurrency": 3,
  "bind": { "preferProject": true, "idleMinutes": 3, "leaseMinutes": 30 },
  "routing": {
    "keywords": { "修": "code-dev", "记忆": "memory", "清理": "pc-cleanup" },
    "fallback": "ask"          // ask | observe | reject
  },
  "approval": {
    "default": "confirm",
    "actions": { "outbound": "confirm", "memory": "auto", "code": "confirm", "read": "auto" }
  },
  "quota": { "perSourcePerDay": 20, "perDay": 50 }
}
```

三条规矩：

1. **唯一读点**：`外壳\ticket-policy.js`（命令行 front 是 `ticket-policy.mjs`）；`pet.mjs` 的 `routes` 与 `dispatchPolicy` 继续管「当面派活」，但事件类开单一律走这里，不双读。
2. **空 allow = 拒绝**，不是放行；要全开必须显式写 `"*"`。
3. **`mode=observe` 时任何审批都不投递**，只写 `observed` 单；这是「先记录本来会做什么」的硬保证。

### 4.5 项目解析：`project-resolver.mjs`

**要解决的问题**：多项目时，用户经常不点名（「修一下登录」「把这单做了」）。主会话的 cwd 是工作台本体、`当前场景.json` 的 pin 可能滞后，都不能当事实；但每次都问「哪个项目」又会把自动化退化成手动。

**判据（高到低，命中即停）**：

| 顺序 | 证据 | 说明 |
|---|---|---|
| 1 | 话里写了项目名 / 别名 / 路径 | 英文按词边界；中文别名允许「工作台」命中「工作台本体」；路径按目录边界匹配（`D:\...\mlw-old` 不会被认成 `mlw`） |
| 2 | 当前会话 cwd | 落在哪个项目目录下（取最长根）；**工作台本体根不算**（主会话默认在这里） |
| 3 | 当前项目 pin | 先读本会话 seat，再读顶栏 pin；seat 里的 pin 不是已登记项目（如「工作区」）时自动落回顶栏；只当提示，输出必须写「依据：当前项目 pin」 |
| 4 | 最近一张工单的项目 | 只在「继续 / 接着 / 还是 / 刚才 / 这个 / 那张 / 这单 / 同一 / 上一个」时用；没有工单表就跳过 |

**不猜的硬边界**：

- 显式命中多个项目 → `ok:false` + `candidates`，调用方列候选问人；不按「最近活跃」挑一个。
- 事件类（`source=event`）默认不拿 pin / 最近单：外部消息不能因为用户当前开着哪个项目就被塞进那个项目。
- 没有任何证据 → 同样列候选，不默认工作台本体。
- 只认 `场景记忆\_共享记忆\项目.json` 里登记过的项目；没登记的名字不会被自动认出来。

**接入点**：

| 入口 | 行为 |
|---|---|
| `dispatch.mjs` | 不写 `--to` / `--project` 时，先用任务正文跑 resolver；唯一就按项目找会话，歧义直接列候选 `exit 2`，不投递 |
| `trigger.mjs` | 不写 `--project` 时跑 resolver（事件不拿 pin / 最近单）；话里没点名再看该源 `defaultProject`（必须真在登记表里，配错不硬用）；都没有 → live 单强制 `waiting` + `waitReason=project`，候选写进 `source.projectCandidates`，不自动排给任何项目 |
| `ticket-store.mjs 开` | 手工开单不跑 resolver：`--project` 可选，不填就留空（单子不绑项目），要绑就显式写；不替人猜 |

**CLI**：

```
node 12-源码照搬\工具\project-resolver.mjs 列
node 12-源码照搬\工具\project-resolver.mjs 判 --text "把 mlw 的登录修了" --session <sid> --json
node 12-源码照搬\工具\project-resolver.mjs 判 --text "修一下登录" --cwd "D:\codeData\workData\workCode\mlw\src" --json
```

退出码：`0` 唯一；`2` 歧义 / 无证据 / 登记表读不到（`candidates` 里是要问人的列表）。

### 4.6 工单台：改造现有面板，不新增场景

- 入口：人格场景右列 `dispatch-board`（`type: dispatch-board`）升级为「工单台」，标题不变、位置不变。
- 顶部计数条（观察 / 排队 / 在跑 / 待人 / 已结）+ 明细分「未结 / 已结（最近 20）」两段，不按状态分组。
- 每行：状态徽标 / 标题 / 项目（在跑时显示已跑分钟）/ `来源 → 持有者 · 单号`；租约过期标「掉线」。
- 动作（P1，P0 只有只读列表）：`看待批准`（沿用 `待批准.json`）、`补投回执`（沿用 watchdog）、`收回` / `转交`（两步确认）、`作废`（两步确认）。
- 控制台加一张「工单策略」卡（P4）：只读 + `observe/live` 总闸 + 每源开关。P0 已有的是功能台三张 CLI 卡（工单 / 策略 / 试一条）。
- **不新增第九个工位**，不在其它场景加面板。

## 5. 与现有规矩的冲突（必须同批改）

| 规矩 | 现在写的 | 需要补的例外 / 修订 | 理由 |
|---|---|---|---|
| 铁律 7 | 一个 agent 多工位，所有面板共用一条主会话 | 补一句：执行型工单可派生 worker 会话；worker 不进场景 JSON、不改面板绑定、不算工位 | 否则「按单隔离」无处落 |
| 铁律 8 | 一条主会话 · 对话列表 | 改成「一条主会话 + N 条执行上下文」；执行会话由工单租约决定持有者，结束归档，不参与主会话换绑 | 主会话仍唯一，worker 是临时的手，项目会话也能临时接手 |
| 铁律 9 | 程序开发按目录并行 | 扩成「执行会话按目录或工单并行」；目录会话仍只 `code-dev` | 现有例外自然延伸 |
| 铁律 13 | 配置落盘一律走 `database.js` | 工单走 `ticket-store` 单一入口（内部用 `database.js` 的原子写 + `.bak`）；插件只读 | 不能每个脚本自己写 JSON |
| 新增判据 | — | ① **事件只开单、当面才动手**：带 `【事件】` 标记的消息，主会话只允许 `ticket_open / ticket_list / ticket_reply`，不做实现；② **一张单一个写者**：claim 才算持有，release / handoff 必写交接 | 这是 Router 分离与换手不丢状态的硬边界，靠标记 + 工具 + 租约，不靠模型自觉 |

`AGENTS.md` 只回填一句判据 + 指向本文，不复制正文（遵守项目规则「§1 只留规则，论证进档案」）。**P0 已回填铁律 16（工单租约 / 单一写者）；铁律 7 / 8 / 9 / 13 的 worker 例外随 P1 落地再改，避免提前声称还没有的能力。**

## 6. 分期与验收

### P0 影子层（1 天，不改行为）

做：`ticket-store.mjs`、`ticket-policy.mjs`、`trigger.mjs --dry`；`dispatch.mjs` 双写工单；工单台只读；`mode=observe`。

验收：

```
node 12-源码照搬\工具\ticket-store.mjs 列
node 12-源码照搬\工具\trigger.mjs --dry --source qq-group-123456 --text "测试"
node 12-源码照搬\外壳\scripts\test.mjs
```

判据：能回答「今天本来会开几张单、给谁、哪几张会被准入表拒绝」；`watchdog` 读数与改造前一致；没有任何消息被真的投递。

**P0 落地记录（2026-12-03）**

| 件 | 落点 | 状态 |
|---|---|---|
| 工单数据层 | `外壳\ticket-store.js`（CJS；`<DSH_HOME>\工单\<id>.json`；写前自证 `v/id/createdAt` 不动 + `.bak`） | 已落 |
| 策略表 | `外壳\ticket-policy.js`（`<DSH_HOME>\工单策略.json`；默认 `observe`；空 allow = 拒绝） | 已落 |
| 影子触发 | `工具\trigger.mjs`（去重 → 准入 → 写 `工单\触发\` → 按 verdict 开 observed / waiting / queued；不建会话、不投消息） | 已落 |
| 派发双写 | `工具\dispatch.mjs`（`--dry` 记 observed，否则 running；holder=目标项目会话）；`工具\receipt.mjs` 回执同步结单 | 已落 |
| 只读工单台 | `dispatch-board` 顶部「派发台账 / 工单」两个页签；`dispatch:tickets` / `dispatch:ticketOpen`；不提供写按钮 | 已落 |
| 租约 CLI | `工具\ticket-store.mjs` 列 / 查 / 开 / 关 / 持有 / 释放 / 交接 / 巡检 / 清理 | 已落（P0 手动，P1 接界面与派工器） |
| 项目解析（P1 前置） | `工具\project-resolver.mjs`（显式名字/路径 > cwd > pin > 最近单；歧义列候选）；`dispatch.mjs` / `trigger.mjs` 已接 | 已落 |

### P1 派工接通（2 天）

做：`worker-session.mjs`（三档选会话；项目直接用 `project-resolver` 的结果）、`ticket_open / ticket_claim / ticket_release / ticket_handoff / ticket_list` 插件工具、`dispatch.mjs` 走工单、回执回填、并发上限、工单卡注入、归属表 `ticket` 字段。

验收：

1. 一条「派给 mlw」→ 工单 `queued` → 优先绑空闲 mlw 会话（忙则新建 worker）→ 工单卡注入 → 跑完 → 回执 → `done`；
2. **换手**：worker 做一半 `release --handoff` → 打开 mlw 会话说「接手 <单号>」→ `claim` 成功 → 拿到交接 → 做完 → 回执；全程 `ticket-store.mjs 查 <id>` 可追；
3. 同一张单第二个会话再 `claim` 被拒绝，提示当前持有者；
4. 一条会话已持一单时再 `claim` 第二张，被拒绝并要求先 `release`。

### P2 通道接 Router（3 天）

做：QQ / 微信 / 飞书消息先产 Trigger；任务型开单；聊天型留原会话；回执按 `subs` 回原 thread；同 thread 追问追加到开着的单。

验收：

- 群里 @ 一句「把 X 修了」→ 单 → worker → 群里收到结论；
- 普通闲聊仍在原会话，首响时间不变慢（对比改造前后 10 条消息的 P50）；
- 同一 thread 追问「修到哪了」命中同一张单，不新开。

### P3 外部源（2 天）

做：GitHub Source（issue / PR / CI）、git hook、本地目录 watch；线程 = issue / PR；评论事件走 `subs`。默认关闭，需要 token。

验收：给仓库开一个 issue → 单 → worker 改完 → 回 issue 评论；CI 失败事件能开单，成功事件只记录。

### P4 策略灰度（1 天）

做：`observe → live` 按源逐个开；配额；值班时段；控制台策略卡。

验收：连续 3 天无「误开单 / 漏开单」后再开下一个源；任意源可一条配置回滚到 `observe`。

## 7. 明确不做

- 不改引擎、不 fork、不新增 agent preset。
- 不引入数据库、消息队列、常驻守护进程（继续用壳的 `timerTick`）。
- 不做 per-ticket git worktree（第一批只隔离上下文，目录共用；分支由人在单子里写）。
- 不把通道会话并进主会话（聊天连续性优先）。
- 不让 Router 自主动钱、外发、删除、改权限。
- 不做「无限自主」：没有配置 Source，就没有事件。

## 8. 风险

| 风险 | 影响 | 兜法 |
|---|---|---|
| 账本再分裂（工单 / 派发单 / 任务总线） | 同一件事三张单，对不上 | 双写一周；工单为唯一真源后停写派发单；看门狗只读工单 |
| 通道改造拖慢聊天 | 普通消息也走一遍 Trigger | 只对任务型消息开单；聊天路径零改动；灰度按源开关 |
| worker 会话膨胀 | 引擎左侧一屏工单 | 关闭后归档 + 7 天清理 + 并发上限 3 |
| 工单卡污染上下文 | worker 每轮多 160 字 | 只注入当前 holder；主会话 / 通道 / 非持有会话不注 |
| 换手丢上下文 | 新 holder 接不住半截活 | `release/handoff` 强制写 `done/next/traps`；关键决策写进工单，不靠 transcript |
| 绑到你正在用的会话 | 你的消息和工单消息排队互插 | 只在空闲 ≥3 分钟自动绑；你主动「接手」才强制 claim；否则新建 worker |
| 主会话角色过载 | 又路由又干活，回到单会话瓶颈 | 事件单默认不归主会话；只有你明确说「你直接做」才 claim |
| 模型乱开单 | 小事也开单，反而慢 | 先 observe 一周 + 准入表 + 每日配额 + 判据表 |
| 引擎并发上限未知 | 3 条 worker 同时跑可能排队 | 先压测 3 条；超时进 `queued`，不并发硬冲 |
| 事件标记被绕过 | 主会话仍可能直接干活 | 标记 + 工具白名单 + 注入口径；写进 `test.mjs` 的文案检查 |

## 9. 一句话

单会话是入口，工单是活的账本，会话只是当前握着它的那只手；换手写交接，就不用二选一。

---

### 附：与文章五条主动性约束的对应

| 文章约束 | 本仓落点 | 状态 |
|---|---|---|
| 明确哪些 Source 会被读取 | `工单策略.json` 的 `sources[].enabled` | P0 新增 |
| allowed list / admission table | `sources[].admission.allow`，空 = 拒绝 | P0 新增 |
| 先以 `observe` 记录本来会做什么 | `mode=observe` + `state=observed` | P0 新增 |
| 每个 Ticket 持有不可随意扩大的 Mandate | `dispatch.mjs` 默认 Mandate 直接写进工单 `mandate` 字段 | ✅ P0 已继承 |
| 执行结果通过原来的 Channel 返回 | `subs[]` + `回信路由` | P2 新增 |
