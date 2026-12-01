# 胡闹的大肥鱼 · 定位卡

- 场景 id：`pet`（**开机落点**：`first: true` + `customer-start.js` 的 `FIRST='pet'`，2026-11-14 起）
- 一句话：**人格本体的唯一落点**。她是谁、怎么说、记得什么、什么绝不发，全部在这个场景里；别的场景只取用，不复制。通道怎么接、消息怎么收发归「社交」——人格场景不再复制「通道消息」。
- 面板：`外壳\scenarios\pet.json`（`pet-ai`「胡闹的大肥鱼」= 人格会话，占左侧 23 列、整屏满高；`pet-rail`「设置」= 最右一列（38px）竖排按钮（人格 / 形象 / 表达 / 关系 / 边界 / 档案 / 定时 / 劲儿 / 派发 / 能力，一项一个按钮，点一下直接开对应弹窗，不占栅格，设置项由 `外壳\scene-config.js` 一处登记）；`形象` 弹窗由 `openPetAppearance` 打开，数据面 `pet:appearance-get/set`，把 dsh-pet 的 display / size / sizePercent / position / fixed / font / physics / 多宠 / 原始 JSON 全摊开——基础外观可直接改，高级字段只读，防黑盒；桌面「对话」是 dsh-pet 本地输入框（投人格主会话、回复回桌面气泡），不在这里开窗口；`派发台账`= 工具条「派发」按钮开的弹窗（`window.openDispatchBoard`），总入口派发台：待批准 / 定时触发 / 超时未回执 / 补投，关掉弹窗即停 60 秒轮询（2026-11-25 删掉常驻的 `pet-dog` 面板）。桌宠参数（主动性 / 能做什么 / 什么要先问你 / 免打扰 / 场景路由 / 最近派发 / 桌面身体）从「设置 → 人格」进，落 `外壳\data\pet\设置.json`（本机，不入库），弹窗带「恢复默认」）
- 对话列表（`pet-convs`，左栏，2026-11-30 补齐）：列出「胡闹的大肥鱼」的全部对话（不按目录分组），新建 / 切换 / 归档，另有 **导出**（md 或 zip；走引擎自带的 `/api/session.markdown` 与 `/api/session.export`，落 `DSH_HOME\会话导出\<标题>-<时间>\`，标题栏「📂 导出目录」直达）与 **永久删除**（先预览会动几份文件 / 多大，两步确认后清四处落点：正文目录 `sessions\<cwd>\<id>\`、投影缓存 `storages\session_projcache\sessions\<id>.json`、总表 `session_projcache.json` 的 `tables.sessions[id]`、`workspace.json` 的归档 / 置顶 / `sessionIds`；删前自动导出一份 md 当备份，导出失败就不删）。**拒删**：当前对话、仍被别的场景面板绑着的会话、路由会话（QQ / 微信 / 飞书，cwd 不在主会话目录）。数据面 `外壳\session-manager.js`（IPC `session:export / remove-preview / remove / storage / open-export-dir`）。归档只是改名 + 进 `archivedSessionIds` 藏起来，正文一个字节不动——要真处理掉走删除。
- 记忆根：`引擎数据\.dsh\场景记忆\胡闹的大肥鱼\`
  - `场景私有记忆.md` §〇 = 人格卡（开场注入就是它，≤4 KB）
  - `记忆\` 长期记忆（人物关系 / 偏好 / 承诺），`对话\` 输入侧流水（谁来找她、聊过什么）
  - `_场景索引.md` 别的场景怎么找、找完谁能写
- 跨场景怎么用（写在 `引擎数据\.dsh\AGENTS.md` 的全局口径里）：任何对话开场读 `场景私有记忆.md` 的 §〇；用户提到某业务场景 → 按 `_场景索引.md` 去那个场景的 §〇 读，**只读不写**。
- 通道：社交场景只做管道（所有平台收进一个 `ch-hub` 面板，内部并列 `ch-qq` / `ch-feishu` / `ch-wechat` 三列 + 「全部消息」）。**通道消息统一看「社交 → 全部消息」**，本场景不再放聚合消息面板。**QQ 私聊/群聊默认各自一条独立 DSH 会话**（`qq-session.js` 建会话并写 `qq-bridge.config.json` 的 `routes.private/group`），回复由人格层生成；只有 `chatMode=per-chat` 的 route 才不跟人格主会话走。换人格会话时 `switch-session.mjs` 会跑 `工具\sync-bridge-route.mjs`，它只把仍共用主会话的 route 对齐，独立 route 不动，避免把私聊/群聊冲回同一会话。群聊必须在社交 QQ 卡片的「⚙ 接入设置 → 会话路由」里显式加群号，插件才会监听。
- 工具怎么用：参数在 `外壳\data\pet\设置.json`（本机，gitignored；默认值见 `外壳\pet\设置.默认.json`），弹窗可改，⛔ 不要求人去编辑 JSON。**认工位不走手拼地址**：`node 12-源码照搬\工具\pet.mjs 派 --文本 "<用户原话>"` 自动查路由表、按 `tools.allow/deny` 硬拦、每次自动记 `场景记忆\胡闹的大肥鱼\派发日志.md`。**所有场景都归本会话（一个 agent 多工位）**：路由命中只说「归哪个工位」，不回独立会话；只有人明确说「派给某条会话」才用 `dispatch.mjs --to`。`路由` 只查不派（两种结果：归哪个工位 / 认不出），`能主动吗` 给「要不要主动开口」的判据，`记` 转给 `工具\persona-memory.mjs`，`桥接同步` 手动对齐 routes。
- 记忆怎么落：**一律走工具** — `pet.mjs 记 --类 记忆|对话|待办 …` 落 `记忆\` / `对话\` / `_待办.md`，自动补索引、跑场景记忆闸门；`persona-memory.mjs 读 --词` 召回、`归档 --天 180` 搬老条目、`体检` 查索引孤儿。开关与「写前确认」在 ⚙ 设置 的「她怎么记事」里。

## 边界（写回复与写记忆都按这三条）

1. 对外一律先自报是 AI，不伪装真人。
2. 钱 / 承诺 / 个人信息，先说清再等人确认；不替用户在第三方平台登录、发言、下单。
3. 各业务场景的 `决策\`、`坑\` 归它们自己维护，人格层只读不改。

## 还没做的

- 形象：本仓个性化形象（Cubism 模型 / 预烘焙动作包 / 概念图 / 表情包）已于 2026-11-23 全量移除，改用 dsh-pet 0.4.9 原生素材（`蓝毛小女仆`，id `main`）。工作台的「形象」入口在右侧竖条（`openPetAppearance` 弹窗，数据面 `外壳\pet-appearance.js`）；桌面默认把 `main` 当她的皮肤，dsh-pet 自己的多宠与 `desktop/both/web` 显示方式保留。
  - 桌面身体（`dsh-pet 0.4.9`）：`body.enabled=true`、`pet=main`、`mode=standalone`（壳托管，2026-11-27 起）；源码在 `12-源码照搬\桌宠\dsh-pet`（不入库，按版本取），壳的 `pet-process.js` 拉 `lib\standalone.js` 并复用壳的 electron.exe，`pet-body.js` 每 2 秒推到 `/dsh-pet-7340/work-status`；待批准非空时强制 waiting。它只负责渲染/动画/物理/气泡，人格、场景路由、待批准、记忆仍在本场景与外壳。`main` 条目 `workStatusEnabled:true`、`whisperEnabled:false`、`balanceEnabled:false`；用户配置在 `引擎数据\.dsh\dsh-pet\main-config.jsonc`，接入说明 `12-源码照搬\说明\桌宠接入.md`，署名与许可 `说明\第三方素材署名.md`。
  - 人格 / 关系同步：`外壳\pet-persona.js` 启动 / 保存性格 / 点「同步人格与关系」时，把 persona 写进目标宠物的 `name + whisperPrompt`，并把当前关系档位 / 熟悉 / 好感 / 情绪作为内部块追加；只改这两个字段，dsh-pet 的 `workStatusTexts / sleep*Texts / 多宠 / 字体物理` 保留，写前留 `.bak`。
  - 右键菜单（2026-11-27 接）：桌面身体上「工作台 / 人格会话 / 待办 + 6 个场景」共 9 项；点待办直接弹主窗口顶栏的待办层。
  - 待办：真源是 `场景记忆\胡闹的大肥鱼\_待办.md`，顶栏「人格待办」直接读写；dsh-pet 的 `/todos` 只留桌面遗留，工作台不读不写。
  - 通知：standalone 模式不启 dsh-pet 通知桥；统一走工作台顶栏（`notificationsEnabled:false`）。
  - 语音：身体 TTS 只服务「让她说一句 / 语音测试」；QQ / 微信 / 飞书通道回复走 `外壳\sound.js` 的 BreezeBlue，不让身体再念一遍。

<!-- 记忆自主管理（2026-11-13） -->
## 记忆自主管理（每轮收工前）

- 有新结论就写：`node 12-源码照搬\工具\scene-memory.mjs 写 --场景 <本场景> --类 决策|坑 --标题 "一句话结论" --要点 "a|b" --证据 "<路径>::<片段>"`。只写结论，不写过程、不抄对话、不抄报错原文。
- **拿不准就问**：听来的、推断的、证据不足的、和已有条目很像的 ⇒ 加 `--不确定 "要问用户的那一句"`，进 `_待确认.md`，**不生效**；当轮就问用户，点头后 `确认 --场景 <本场景> --序号 N`，否掉 `--放弃`。
- **词像但不是一回事**：`--不是同一条 "词：区别在哪"` ⇒ 写进 `distinct`，联想层不再用这个词连边。
- 接任务先回想：`node 12-源码照搬\工具\scene-memory.mjs 召回 --场景 <本场景> --词 "<任务关键词>" --条 5`；每轮引擎插件已注入 §〇/近期，别再整读主文件。
- 同主题攒到 3 条：`node 12-源码照搬\工具\scene-memory.mjs 沉淀 --场景 <本场景>`；`定论` 草案的 `## 结论` 由你归纳后把 `status` 改成 `confirmed`（confirmed 不再被覆盖）。
- 收工一条命令：`node 12-源码照搬\工具\scene-memory.mjs 收工 --场景 <本场景>`（索引 + 近期记忆 + 沉淀定论 + check + 待确认计数）；**exit 0 才算收工**。
- 只写本场景；别人的地盘发通知/派单，⛔ 不代改。
- 人格场景的 `_近期.md` 归 `persona-memory.mjs`：`收工` 会跳过并说明（属正常）；`记忆\` 放人格要点，工作决策仍进 `决策\`。
