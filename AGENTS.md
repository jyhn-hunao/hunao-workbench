# luanyujia-workbench · 项目层规则（AI 唯一入口）

> 本文件是本仓**唯一**的项目规则入口，AI 会话开工前先读它，再读对应编号板块的说明。
> 通用规范本体在本仓：`12-源码照搬/引擎数据/.dsh/standards/`（工作台自带副本；上游来源 gitee 仓 `ai-compilation-specifications`，落地基线见 `doc/迁移报告.md`）。
> **本文件只写项目值与差异，不复制通用正文**；冲突裁决顺序：用户当轮指令 > 铁律层 > 项目层 > 个人偏好层 > 技术栈附录默认值。

## 1. 项目定位

- 一套「多场景 AI 工作台」：**目标形态是可安装分发的桌面应用**（安装器 / 首次向导 / 装完能跑）；13 个编号板块讲机制，`12-源码照搬/` 是当前可跑的外壳（Electron + DSH 引擎 + 场景 JSON + 记忆工具），安装器仍在施工（差距与排期见 `08-升级与改造清单/安装包化清单.md`）。
- 定位：**可安装产品**（不是纯文档、不是业务系统）。⛔ 文档不得再自称「不是安装包」「参考模板」；安装器交付前必须写清「目标形态」与「当前源码版」两种用法。壳必须能跑，文档必须对得上壳（`README.md:11`、`12-源码照搬/说明/使用说明.md:3`）。
- 壳与引擎解耦：外壳只经 HTTP + token 认识引擎，不 import 引擎内部代码（`12-源码照搬/外壳/main.js:5`）。
- **引擎可二次开发（2026-11-26）**：fork 源码在仓外 `D:\codeData\myself\dsh-harness-src`（不入库），定制层在本仓 `12-源码照搬/引擎定制/`——4 个零依赖插件 + **1 个 agent preset（pet）** + `部署.mjs` / `自检.mjs`。**规矩：插件优先、patch 层叠加、不改上游内核**（内核要改就记进 `doc/引擎与外壳能力契约.md`）。用哪套引擎由 `机器配置.json` 的 `engineVariant` 决定（`bundled` 默认 / `fork`），一条配置可回滚。
- **场景 = 能力容器**（2026-11-25 定的总口径）：用户分场景不是为了把活推来推去，是为了 ① 每个场景可观测（谁做的、在哪做、哪条命令）② 一眼看清某个场景现在有哪些功能。所以每个场景 = 一组能做的事（面板 / 工具条按钮 / 设置项 / 常用命令），清单由 `外壳\场景能力.js` 现算（`工具\场景能力.mjs 列`、`查 --词 "<原话>"`），面板「能力」按钮（工具条最后一枚 `sparkles`，**永远收尾**：以后新增按钮一律插在它前面；`renderers.rail` 渲染时把 `scene-abil:*` 强制后移，`测试.mjs` 场景契约再核一遍 json 顺序）展示同一份。**跨场景任务当场切到该场景工位，用它的工具 / 面板直接做**（一个 agent 多工位；⛔ 不新建、不派给独立会话，也不回「这不归我管 / 你去那个场景说」）。加面板 / 按钮 / 设置项后跑一次 `工具\场景能力.mjs 生成`。**能力分两面**：界面面（面板 / 按钮 / 设置 / 命令）归壳、执行面（工具 / 技能）归引擎；引擎那一面由 `workbench-capability` 导出到 `外壳\data\引擎能力.json`，壳只读不写、不推断。**2026-11-30 起引擎只剩一个 agent preset（pet），8 个 UI 场景共用它**：`场景能力.mjs 核对` 按「同名优先、没有同名就落默认 preset」校验，不再要求场景 id 与 preset id 一一同名。契约见 `doc/引擎与外壳能力契约.md`。

- **大脑与手要连通**（2026-11-25 增补）：场景隔离的代价是「手各自有机制、大脑不知道」。三处固定连通，新增能力必须补齐：① 机制写进 `外壳\场景能力.js` 的 `MECHANISMS`（唯一真源），改完 `工具\场景能力.mjs 生成` 一次重算 `data\场景能力.json` / `scenarios\_场景能力.md` / 人格 `_场景索引.md`；② 每轮注入靠 `插件\记忆回响` 的 `handsBlock`（手有什么）+ `backflowBlock`（最近回流），改完必须 `记忆回响.mjs --apply` 同步进 profile 再重启整壳（只改源码目录不 apply = 引擎还在跑旧副本）；③ `场景记忆.mjs 收工` 自动往 `_共享记忆\回流.md` 记一行，大脑下一轮就能读到。⛔ 别只加脚本不写机制——大脑看不见的手等于不存在。

- **分层理念 · 新功能先判层**（2026-11-25 定）：整个工作台分四层——**大脑**（人格「胡闹的大肥鱼」：决定看什么 / 学什么 / 派谁做）、**手**（各业务场景：只提供工具与通道、只执行）、**性格**（人格卡唯一真源，别的场景不许写语气）、**人**（用户拍板：多候选 / 动钱动账号走回执，不自主决策）。⭐ 判据表、四条反例、开发完必答三问在 `doc/分层设计理念.md`。⛔ 写错层一律算 bug：手替大脑挑东西、大脑把手推回去说「不管」、手会的能力没进 `MECHANISMS`。

- **一个 agent 多工位**（2026-11-26 落地，2026-11-27 端到端验过）：8 个场景**不再是 8 条独立 agent**——AI 面板全部指向同一条会话（`session-3b4debec-…`「胡闹的大肥鱼」），场景退回「界面分组 + 功能地图」。换场景只换工作面，人格 / 记忆 / 关系不分家。三件实现：① 壳切场景时写 `外壳\data\当前场景.json`（`sceneId`/`sceneDir`/`sessionId`/`panel`/`pin`/`card`，`main.js` 的 `scene:active`，渲染器 `activateStage()` 末尾触发）；② `dsh-memory-recall` 按它的 `sessionId` 认出「当前工位」，注入该工位的 §〇 / 近期 / 工位卡（`sceneOf` 里 `activeSceneState()` 优先，panel 与 pin 也跟着工位走）；③ `AI多项目管理`（`cd-ai-home`）**已于 2026-11-27 下线**——它曾作为路由角色占独立会话（守「只路由不改代码」），但用户判定「同一格两视图、共用同一个 agent，切换不改变任何东西」⇒ 面板块从 `code-dev.json` 删除、`cd-rail` 上「AI项目」「AI多项目管理」两个切换按钮一并撤掉，**code-dev 现在只有 `cd-ai` 一块 AI 面板**。派发 / 回执改走命令行与自动化（`工具\派发.mjs --词` 自动认场景、`看门狗.mjs` 巡检）；会话 `session-e0306764-…`（`程序开发·工作区`）保留但无面板绑定。⇒ **别再加回「一个场景两张 AI 桌子」**：一个场景一块 AI 面板，多视图靠换场景，不靠同格 swap。`renderers-dev.js` 的 `noRotate` / `sessionRail` 字段仍可用（通用能力），只是本仓目前没人写。
  - ⛔ 别再把 `@workbench/dsh-workbench-memory` 挂回 preset：主会话挂在上游 `standard` preset，那边没有 `@workbench/*`，preset 层各挂一份只会让主会话读空（2026-11-26 实测：摘掉前 `memory-recall` 还配了 skip，主会话会整段没记忆）。
  - 判据：改「场景怎么分组」不影响 agent；改「agent 记得什么」只看 `当前场景.json` + `场景记忆`。两件事混在一起就是又退回多 agent。
  - 自检：`node 12-源码照搬\工具\工位探针.mjs`（看清单，exit 1 = 硬问题）。它查三件 `sessions.mjs --check` 查不出来的事：① 除多项目管理外所有对话面板是否指向**同一条**主会话（`--check` 只核每条自己 id/标题自洽）；② 工位状态的 sessionId 是否等于那条主会话（对不上 = 工位卡注不进去）；③ 七个工位各预演一次注入（§〇 / 面板交接 / 工位卡 / 注错桌子 / 预算），再拿 `logs\memory-recall.jsonl` 对账哪些工位真跑过。**工位卡格式的唯一真源是 `外壳\场景能力.js` 的 `cardOf`（写进 `s.card`）**：`main.js` 与探针都只读它，⛔ 别在别处再拼一份。

- **一个 agent 一条主会话 · 对话列表（2026-11-30）**：所有 AI 面板共用同一条主会话后，「换会话」不再按面板轮换（换一个面板只改一份 json，其余场景会指着已归档的旧会话）。入口收在人格场景左栏 `pet-convs`（`type:"conversations"`，3 列）：平铺列出「胡闹的大肥鱼」的对话，不按目录分组，只做新建 / 切换 / 归档；旧对话默认不归档，当前对话不许归档。切换/新建都走唯一换绑实现 `外壳\scripts\主会话绑.mjs`（所有场景 json + 定位卡 + 身份索引 + `data\当前场景.json` 原子改，失败整体回滚，备份在 `data\主会话备份\<时间戳>\`），完成后广播 `harness:rotated {global:true}`：渲染层只重挂**当前场景**的 AI 对话面板（`harness` / `conversations`），后台缓存场景直接作废、切过去时按新 sessionId 冷建，不再 `APP_RELOAD_SCENE()` 整场重画（2026-11-30 用户反馈新建后卡顿）。换会话订阅在 `renderers-dev.js` 脚本加载时装好，不挂在 harness 面板里——console 等没有 AI 面板的场景也能接住广播。自动换会话只评估 `pet-ai` 一条并在成功后全局广播；其余 AI 面板的 `sessionRail` 一律 `false`，面板级会话条退场。QQ/微信/飞书路由会话是「一个聊天一条上下文」，cwd 在 `_临时\QQ对话`，不进这张列表，仍拿人格卡 / 记忆回响（脑+手不失效），别把它们归档或合进主会话。**新建入口不只左栏**：8 个场景右侧 `rail` 的第一枚按钮统一是 `open:"newMainConversation"`（`label:"新对话"`、`icon:"plus"`），任何场景都能新建；走同一个全局换绑，不要给单个场景另写一份新建逻辑。

- **程序开发按目录并行（2026-12-01，用户口径：DSH 原生就是「加一个目录 + 新建会话」）**：一条主会话解决的是「人格 / 记忆不分家」，但把「多项目并行」也一并收了——8 个场景绑同一条，换场景 ≠ 换上下文。恢复原生模型只在**程序开发**破例，三处：① `code-dev.json` 的 `cd-ai` 开 `sessionRail: true`（面板级会话条：新建 / 切换 / 归档；切换走 `app_pin_override` sessionStorage，只影响本面板，⛔ 不写场景 json）；② `scene:sessions` 的归属判定在 `code-dev` 放宽成「**目录即归属**」，只排除 `_临时[\\/]` 下的通道会话（QQ / 微信 / 飞书：一个聊天一条上下文，不属于项目），不再要求标题以场景名开头；③ `scene:new-session` 支持第 5 参 `opt`（`{dir}` 直用该目录 / `{pickDir:true}` 弹目录选择框），指定目录时标题就取目录名（重名加序号）。⇒ 用法：程序开发点「会话 ▾ → ＋ 新建会话 → 目录：选一个目录 → 建」，得到一条挂在该目录的会话，各推各的项目；其余 7 个场景仍全局一条主会话。⛔ 别把这条放宽抄到其他场景——它们的 cwd 是同一个工作区，放宽会把别人的会话全端上来。连带修了派发弹窗：下拉从「场景 → 绑定会话」（8 项全指向同一条，派谁都等于派给自己）改成列**会话**——主会话只出现一次，其余按各场景 `sceneSessions` 合并去重。

- **DSH 只剩一个 agent preset（2026-11-30）**：`引擎定制\profile\cordis.patch.yml` 已删除 7 个「手」preset（`code-dev` / `life` / `social` / `memory` / `console` / `pc-cleanup` / `self-review`）和 `preset-pet` 下的 `delegation` 组（`tool-subagent` / `tool-subagent-fork`），只保留 `pet` 一个自定义 agent preset。8 个 UI 场景仍由壳的 `scenarios\*.json` 提供，共用 `pet` 的全套工具；`workbench-capability` 的 `scenes` 白名单也只写 `pet`。⛔ 不要再加回场景 preset、不要再挂 `tool-subagent*`；`场景能力.mjs 核对` 已改成「同名优先，没有同名就落默认 preset」。上游 `standard` / `ptc` / `minimal` / `cordis` 是 DSH 自带预设，不在本次删除范围；主会话历史若仍挂在 `standard`，新建对话会按 `agent-preset-registry.default: pet` 走 `pet`。base 全局的 `subagent` / `agent-team` / `workflow` 行没关——它们还被上游 `standard` preset 使用，强关会弄坏现有主会话；要连这些一起关，必须另做“换主会话 preset”方案，不能只删 patch。

- **个人规范每轮注入（2026-11-27）**：新项目不用再写 AGENTS.md —— `插件\记忆回响` 每轮 pre-step 注入一段「个人规范」，位置在「当前工位」之后、截断之前，三段拼成：① 铁律直注原文（`引擎数据\.dsh\standards\rules\iron-rules.txt` 的「开发与 AI 协作铁律」，约 1100 字，不写摘要以免漂移）；② 偏好 / 身份 / 提交摘要卡（`standards\cards\常驻卡.md`，591 字，frontmatter 带 `来源指纹`）；③ 按项目清单自动挑的栈纲要（`package.json`→前端 Vue3 / `pom.xml`→Java SpringBoot / `*.sql`→SQL / `requirements.txt` + `main.py`→Python FastAPI，只注节标题纲要，不注 3–5 KB 正文）。人格场景（`胡闹的大肥鱼`）只注铁律；开发工位（`程序开发` / `工作台定制`）三段全注；**其余工位（2026-11-30 期间）曾注铁律纲要 + 常驻卡去「提交」节**（当天又改懒注入，见下一条） —— 单 agent 8 工位共用一条会话，生活 / 社交 / 记忆 / 本地电脑 / 自我复盘原先每轮白背 1895 字开发规范，既挤预算又让「刷视频」的工位动辄说「这个属 M 级」（实测规范段 1895→1129，各工位整段 3900→3100）。预算业务 5800 / 人格 6000 字（`capOf` 已 `export` 给探针复用同一真源）；超预算先砍项目记忆，规范段最后砍。改源文件后 `node 12-源码照搬\工具\规范卡.mjs check` 报漂移，`--fix` 重算指纹（写前留 `.bak`）。验收：`node 12-源码照搬\工具\工位探针.mjs`（每工位有「规范 N」列，缺段 = exit 1）。

- **注入懒加载（2026-11-30 二次改，压过上一版）**：用户口径是「需要再去查询出来作为上下文，而不是一开始就全都注入」。所以「记忆回响」默认 `lazy`（`config.lazy:false` 一步回滚），每轮只注**本轮真会用到的**：身份一行 + 工位卡两行 + 人格卡（语气不能省）+ 面板交接 + 近期 + §〇 尾巴 400 字 + 一段「## 可查上下文」索引。索引只给读法不给正文：`规范卡.mjs show`（铁律 / 提交 / 技术栈）、`场景记忆.mjs 读 --节 §〇` / `召回 --词`、`场景能力.mjs 列`（工位能力）、`记忆.mjs recall`（项目记忆）。规则：**规范正文只在 `DEV_SCENES`（`程序开发` / `code-dev` / `工作台定制` / `console`，已 `export`）注**，人格场景与其余 5 工位一律不注正文；能力边界只报「允许 N 项 / 不做 M 项」，明细回设置弹窗。实测每轮注入：程序开发 4291→3899（规范照留）、胡闹的大肥鱼 5082→3917、生活 3102→1697、记忆 3149→1650、本地电脑 3148→1680、自我复盘 3100→1634、社交 3074→1625。验收 `工位探针`：开发工位必须有「个人规范」段，非开发工位必须有「可查上下文」段且含 `规范卡.mjs`，否则 exit 1。⛔ 别把正文再塞回常驻段——省的不是 token 账单（缓存 99% 命中），是注意力与「在聊天工位突然讲 M 级流程」的串味。

- **切项目只换 pin 不换会话（2026-11-27）**：`scene:switch-project` 的语义从「一个项目一条会话」改成「一个项目一个 pinTarget 定位」——`外壳\项目切换.js` 的 `patchScenario` 只写 `pinTarget`、`patchContextCard` 只改「当前项目」行、`patchIdentityIndex` 只改会话名/pin 那一格，**sessionId / sessionTitle 一个字节不动**（写前自证：动到就 `ok:false` 且不落盘）。`needOnboard` 的语义是「`项目.json` 里没登记」，不是「没会话」；`接入项目.mjs` 默认也**不建会话**（加 `--session` 才建独立会话，且默认不写进面板）。`projectList` 的 current 由 `namesOf`（正名 + aliases）比 `pinTarget` 首项判定；current 项目的会话字段返回面板当前值（主会话），其它项目返回历史独立会话（纯展示）。自检 `node 12-源码照搬\外壳\scripts\项目切换自检.mjs`（48 项，含 8 条 ★ 断言：切前切后面板会话字段一致、定位卡会话 id 一致、索引表会话 id 列没被改写）。

- **数据层是唯一落盘入口（2026-11-27，M2 解耦第一刀）**：`外壳\数据库.js` 把「校验 / 原子写 / 备份 / 改前自证」收成一处，切项目已整体迁过去——三份文件（场景 json / 定位卡 / 身份索引）**先全部预检、再依次落盘**，不再「场景写了、索引没跟上」的半个提交。自证三选一：`allowFields`（JSON：删掉声明字段后语义必须等价，偷动 `sessionId` 当场拦下）、`maxChangedLines`（markdown：按 `\r?\n` 切行比较，所以 CRLF/LF 差异不算改动）、`requireNonEmpty`（空内容拒写，防误删整文件）。写盘自动留 `<file>.bak`；`fsx` 有 `rename` 就走 `tmp → unlink → rename` 的原子写，没有就直写并**明确告警**（不静默）。**纪律**：⛔ 模块里不许再 `fs.writeFileSync('*.json', ...)` 直写配置；⛔ 不许在调用点拼好 `.replace()` 就落盘——正则只许出现在「算新文本」的纯函数里，落盘一律 `db.write(file, text, { 允许动哪些字段 })`。自检 `node 12-源码照搬\外壳\scripts\数据库自检.mjs`（14 项）。

- **渲染器按面板领域拆（2026-11-27，M2 解耦第二刀）**：`renderers.js` 原 30569 行，改一个面板就得通读几万行、diff 也是一整文件。现在按**领域**切到 `外壳\renderer\renderers-<组>.js`：**40 个 type 全拆完，主文件只剩 3282 行共享区**（`el` / `panelHead` / `makePanel` / `flowFindView` / `flowPathParts` / `VIEW_LANG` / `resolveEmbedUA` / 场景图标 / 标签栏 / 装配入口 `decorateShell`）。15 个组：msgflow(505) chan(666) ops(1056) view(1344) flow(3745) social(1152) quote(2476) screen(1613) pc(296) dev(2269) devfiles(2184) neuron(2349) git(3214) feature(2105) memory(2255)。工具 `node 12-源码照搬\工具\渲染拆分.mjs 列|生清单|拆 --types a,b,c --as <组> [--dry]|删 --type x|补全局`：① **边界写进清单 `外壳\renderer\渲染分区.json`**（`starts` 起点 + `ends` 人工订正结束），工具只执行；⛔ 注册行 ≠ 块起点（`flow` 注册行比真 banner 晚 1100 行）；⛔ 渲染器函数体常早于下一个注册行结束（`screen` 真结束 2546、`pc-ledger` 真结束 3578，后面是共享装配代码）——两种都只能人看出来，必须写进清单。② 预检「块内声明被**组外**引用」= 共享 helper，拒切并指名道姓（`/* global */` 行不算引用）。③ 切完自动接三处线：`index.html` 的 `<script id="renderers-part-*">`、`renderer.js` 的 `reloadRendererParts()`（⟳ 热更新）、`测试.mjs` 的注册表合并扫描。④ `补全局` 按「主文件顶层声明 ∩ 本文件用到 − 自有声明」生成 `/* global */`（头部 = 开头连续 `//` 注释行，⛔ 不按 banner 找，正文里也有 `====` 分割线）；拼错的新名字不在集合里仍被 no-undef 抓。⛔ 分区文件不声明 `var renderers = {}`（对象归主文件），只往上挂 type；⛔ 分区顶层声明一律 `function`，不用 const/let（⟳ 带时间戳重复加载会重复声明报错）；⛔ 新加分区只改 `index.html` 一处（热更新的分区清单从 DOM 读）。跨文件全局 `renderers` 已进 `工具\未定义检查.mjs` 的 `GLOBALS`。

- **样式按段拆（2026-11-27，M2 解耦第三刀）**：`renderer\styles.css` 原 **9323 行**，是全仓最大单文件（比 `main.js` 还大 700 行）。它和 JS 不同——**顺序即语义**：这份 CSS 是层层叠加的历史累积（L5318 起三套「设计令牌 / 全局底座」覆盖层，L6172-7979 是 1808 行「光效一律关掉」，L7980 五级表面令牌，L8197-9323 自绘弹窗），同一选择器（`.titlebar` / `.panel`）被反复重定义，后写者胜。⇒ **只能按连续区间切，不能按面板域跨段重组**；切点必须在大括号深度 0 处，否则一条规则被劈成两半、两边语法都错。现在 `styles.css` 只剩 **55 行**（base 51 行 `:root` 令牌 + 4 行指路注释），20 份 `styles-<组>.css` 由 `index.html` 在 `styles.css` 之后按序加载：chrome(173) scene(216) theme(150) skills(112) boot(162) panel(302) widgets(263) harness(439) tools(146) placeholder(509) embed(398) review(712) radar(779) motion(581) stage(324) skin(854) calm(696) social(1112) surface(217) dialogs(1127)（括号里是原 styles.css 的行数，实际文件各多 6 行说明头）。工具 `node 12-源码照搬\工具\样式拆分.mjs 列|拆 [--dry]`：清单真源 `外壳\renderer\样式分区.json`（21 组，`base` 标 `inMain`），校验会拒「区间不首尾相接 / 切点深度非 0 / 全文不配平 / 未覆盖到最后一行」。⛔ 别按「面板域」重排加载顺序——改顺序 = 覆盖关系反转 = 界面直接变样；⛔ 新增样式先判它要压过谁，再决定追加到哪一份（越靠后的文件越能盖住前面的）。`.CodeMirror` 主题覆盖全在 `styles-dialogs.css`（最后一份），所以 `vendor/codemirror` 仍排在所有工作台样式之前。**连带改过的三处热更新**（否则改分区样式点 ⟳「看着没变化」）：`renderer.js` 的 `hotReloadRenderers()` 刷全部 `link[href*="styles"]`、`renderers-devfiles.js` 的 `cssHotReload` 每 3 秒 stat 全部 21 份（任一变了全刷）、`check-gui.mjs` 的 `brand-dot-warn` 检查扫 `styles*.css`。

- **main.js 按 IPC 域拆（2026-11-27，M2 解耦第四刀）**：`main.js` 主体不是「启动链路 + 域模块」，而是**一张巨大的 IPC 注册表平铺**（317 处 `ipcMain.handle/on`、44 个前缀），所以解耦形态只能是「装配层（常量 / 日志 / service 创建 / 窗口 / 引擎 / 定时）+ `外壳\ipc\<域>.js` 各导出 `register(ctx)`」。工具 `node 12-源码照搬\工具\IPC拆分.mjs 列 | 拆 --前缀 a,b --as <名> [--dry]`：**语句边界靠 `new Function(片段)` 能编译来判**（逐行数 `{}` 会被跨行模板串 / 正则骗过，第一版只认出 28 处、第二版 114 处，这版才精确 317）；`拆` 生成 `module.exports = function register(ctx) { … }`，把 main.js 原位换成一行指路注释并**不替你做接入与依赖**（工具只报「还差两步」）。已搬：`ipc/微信.js`（20）、`ipc/社交.js`（52 + 45 行 helper）、`ipc/OA.js`（37 + 采集缓存 + `runSyncTransfer` / `runOaAction` / `runOaShell`）、`ipc/场景.js`（16）、`ipc/顶栏.js`（28 + 10 个更新/记忆包 helper）、`ipc/行情.js`（45）、`ipc/派发.js`（9）、`ipc/窗口.js`（8），main.js **8797 → 7460 行**（215 个通道搬出，剩 102 处 / 27 个前缀）。**三条硬经验**：① **service 实例必须留在装配层**（`wechatService` / `outGateService` / `chatArchiveService` / `petSvc` 在别段仍被引用，退出清理要拿同一个对象），模块只经 ctx 拿现成对象；② **可变状态不能按值传**（`harnessToken` 会被重新赋值、`oaLogsCache` / `oaSyncCache` 被 `collectOaContext` 读、`mainWindow` 窗口创建时才赋值）——要么传 getter（`getMainWindow: function () { return mainWindow; }`），要么像 `oaState = { logs, sync }` 那样传**容器对象**、两边读写同一个属性；③ **`require` 位置必须晚于所有被依赖的声明**——这条踩了五次：OA 域依赖 `agentWriteLines` / `PREVIEW_*`（L4473 后）、场景域依赖 `sceneAbilSvc`（L3811）、行情域依赖 `PYTHON` / `klineCacheFresh`（L4471）；**派发域与场景域是「以为改完了」又崩的两处**——`require('./ipc/派发')` 插在 `APPROVAL_FILE` / `TIMER_*` / `readJsonSafe` 之前、`require('./ipc/场景')` 插在 `ACTIVE_SCENE_FILE` 之前，用户双击启动直接 `ReferenceError: Cannot access 'X' before initialization`（`node --check` 全过、no-undef 全过，因为名字**存在**，只是初始化在 require 之后）。判断方法 = 把所有被依赖名的**最后**一个定义行当插入点；`const/let` 才有 TDZ，`function` 声明会 hoist 不用管。④ **改完 main.js 必跑 `node 12-源码照搬\外壳\scripts\启动冒烟.mjs`**：它用假 `electron`（`whenReady` 永不 resolve，启动后段不跑）真加载 `main.js`，让 8 个 ipc 域的 `require` 各走一遍初始化——这是唯一能抓 TDZ 与「同通道注册两次」的手段，`测试.mjs` 的「IPC 依赖顺序」项只做行号静态核对。⛔ **前缀 ≠ 域边界**：`oa:` 下其实是两簇（OA 运维 + 预览窗口 `oa:appWindow*`，后者依赖 `PREVIEW_ROOT/PORT/APPS/PIDS/PINNED`），`kun:`（27 处）跨 L2896-7967 极散——拆之前先判「这簇自己是否自洽」，不自洽就先换前缀再拆。⛔ 别用 no-undef 之外的猜法列依赖：`未定义检查.mjs` 逐行报 `外壳\ipc\<域>.js:N ← 'x' is not defined`，是唯一权威手段（工具的「依赖清单」只挑全大写常量，跟不上真实 service 依赖）。`check-gui` 的 `ALLOWED_DIRS` 已加 `ipc`、`implSources` 已并入 `ipc/*.js`；`备份清单.mjs` 的 `DIRS` 已加 `ipc`（否则回滚丢整目录）。

## 2. 目录与代码归属

| 路径 | 收什么 | 新东西落哪 |
| --- | --- | --- |
| `00-核心机制/` 至 `13-公开情报/`（编号板块） | 机制说明、改造清单、公开情报 | 先落对应编号板块；没有归属的进 `08-升级与改造清单/` |
| `模板/` | 可直接拷进项目的场景/面板骨架 | 只放骨架，不放本机路径、不放真实会话 id |
| `配图/` | SVG/PNG 拓扑图与截图 | 图随文档同批改，不留「图里还是旧结构」 |
| `总纲.md`、`README.md`、`新手必读.md`、`_索引.md` | 总览与入口 | 改机制时同步这三处入口 |
| `12-源码照搬/外壳/` | Electron 主进程 `main.js`、`preload.js`、`renderer/`、`scenarios/`、`scripts/` | 界面、面板、IPC、场景改动都落这里 |
| `12-源码照搬/外壳/scenarios/` | 每场景一份 JSON + 一份 `<场景>-context.md` 定位卡 | 新场景照 `scenarios/_场景身份索引.md` 登记，id/sessionId/sessionTitle 三字段齐全 |
| `12-源码照搬/插件/` | 随壳分发的 DSH 客户端插件 | 一个插件一个目录，含 `package.json` 与说明 |
| `12-源码照搬/工具/` | 场景记忆、封装、发布前检查、发消息 | 跨场景工具放这里，不塞进 `外壳/scripts/` |
| `12-源码照搬/引擎/` | DSH 引擎（外部搬入的整目录，含依赖） | **不手改**；升级等于整目录替换 |
| `12-源码照搬/引擎定制/` | fork 引擎的定制层：`profile/cordis.patch.yml`（1 个 agent preset pet）+ `plugins/`（4 个零依赖插件）+ 部署/自检/体检脚本 | 加场景能力改 patch；改注入改插件；改完 `部署.mjs` 重装（它同时补装记忆回响与聊天档案 / 社交策略 / 回信路由） |
| `12-源码照搬/引擎数据/.dsh/` | 引擎 home：配置、会话、场景记忆 | 只改配置与 `场景记忆/` 下的 Markdown，不碰会话、日志、缓存 |
| `12-源码照搬/引擎数据/.dsh/standards/` | 工作台自带通用规范副本：正文、技术栈附录、用户层（个人偏好 / 用户画像）、13 条铁律 | 只从这里引用；不读取桌面端宿主目录，不再复制到场景记忆 |
| `11-最小可运行壳/` | 零依赖单文件 demo | 只做演示，不承载正式功能 |
| `doc/` | 项目规则、提交准则、迁移记录 | 规范类改动落这里，不混进编号板块 |

## 3. 命令（可直接复制）

前置：Node 24.9+（`<25`）、PowerShell 7 或 5.1；`12-源码照搬/引擎/` 与 `12-源码照搬/外壳/` 同级。

| 用途 | 命令 | 证据 |
| --- | --- | --- |
| 装依赖 | `cd 12-源码照搬\外壳` 后 `npm install` | `12-源码照搬/外壳/package.json:18` |
| fork 引擎部署（装 1 个 agent preset pet + 4 个插件 + 记忆回响，覆盖前备份 patch） | `node 12-源码照搬\引擎定制\部署.mjs --home "<DSH_HOME>" --profile workbench --verify --fork "<fork根>"` | `12-源码照搬/引擎定制/部署.mjs` |
| fork 定制层自检（人格字数 / 7 场景 §〇 / tool-policy 弃用回归 + 空 allow 硬拒 / 四插件导出面） | `node 12-源码照搬\引擎定制\自检.mjs` | `12-源码照搬/引擎定制/自检.mjs` |
| 场景体检（唯一 pet preset 摊开对账：挂没挂、必填 config、isolate、sceneDir、记忆目录 + 社交通道包·登记；不用起引擎） | `node 12-源码照搬\引擎定制\体检.mjs`（exit 1 = 有硬问题） | `12-源码照搬/引擎定制/体检.mjs` |
| 切 / 回滚引擎 | `机器配置.json` 写 `engineVariant: "fork"` + `forkEngineDir`；env `DSH_ENGINE_VARIANT` 可临时覆盖 | `12-源码照搬/外壳/main.js` 的 `engineLaunch()` |
| 场景能力与引擎对账（同名优先，没有同名就共用一个默认 preset；壳仍可有多个 UI 场景） | `node 12-源码照搬\工具\场景能力.mjs 核对`（exit 1 = 对不上） | `12-源码照搬/工具/场景能力.mjs` `cmdCheck` |
| 启动 | 双击 `12-源码照搬\启动.vbs`（默认端口 3083） | `12-源码照搬/启动.vbs:11` |
| 启动（命令行） | `cd 12-源码照搬\外壳` 后 `npm start` | `12-源码照搬/外壳/package.json:8` |
| 环境自检 | `node 12-源码照搬\外壳\scripts\自检.mjs` | `12-源码照搬/外壳/scripts/自检.mjs:2` |
| 外壳静态测试（端口单一真源 / 静默 catch / IPC 配对 / **IPC 依赖顺序 TDZ** / 场景契约 / 渲染器注册 / 图标唯一 / 分层口径 / 全量语法） | `node 12-源码照搬\外壳\scripts\测试.mjs`（`npm test` 同效；`--json` 给 CI，`--only ports,ipc` 跑单项） | `12-源码照搬/外壳/scripts/测试.mjs` |
| 启动冒烟（用假 electron 真加载 `main.js`：8 个 ipc 域初始化跑一遍，抓 TDZ / 通道重复注册 / 模块级异常；**改 main.js 必跑**） | `node 12-源码照搬\外壳\scripts\启动冒烟.mjs`（`--json`；exit 1 = 启动会崩） | `12-源码照搬/外壳/scripts/启动冒烟.mjs` |
| 场景与会话核对 | `node 12-源码照搬\外壳\scripts\sessions.mjs --check` | `12-源码照搬/外壳/scripts/sessions.mjs:12` |
| 规范卡指纹核对（偏好 / 画像 / 提交摘要与原文是否同步；`--fix` 重算并先留 `.bak`） | `node 12-源码照搬\工具\规范卡.mjs check [--fix] [--json]`；`show` 打印正文与分段 | `12-源码照搬/工具/规范卡.mjs` |
| 工位注入预演（8 工位逐条核：绑没绑同一会话 · §〇 / 规范 / 交接 / 工位卡 / 项目各多长 · 是否被截断） | `node 12-源码照搬\工具\工位探针.mjs`（`--json`；exit 1 = 有硬问题） | `12-源码照搬/工具/工位探针.mjs` |
| 切项目自检（48 项：只换 pinTarget / 会话字段一个字节不动 / 索引与定位卡不被改写 / 未登记才 onboard） | `node 12-源码照搬\外壳\scripts\项目切换自检.mjs`（exit 1 = 有断言失败） | `12-源码照搬/外壳/scripts/项目切换自检.mjs` |
| 数据层自检（14 项：自证能拦 / 空内容拒写 / 自动备份 / 无 tmp 残留 / 退化要告警） | `node 12-源码照搬\外壳\scripts\数据库自检.mjs`（exit 1 = 数据层坏了） | `12-源码照搬/外壳/数据库.js` |
| 场景能力（能接什么任务 / 有哪些面板·按钮·命令） | `node 12-源码照搬\工具\场景能力.mjs 列`；`查 --词 "<原话>"`；`生成`（落 `外壳\data\场景能力.json` + `scenarios\_场景能力.md`） | `12-源码照搬/工具/场景能力.mjs`、`12-源码照搬/外壳/场景能力.js` |
| 建会话 | `node 12-源码照搬\外壳\scripts\建会话.mjs --title "场景名"`（默认不写开场消息；`--seed` 才写） | `12-源码照搬/外壳/scripts/建会话.mjs:13` |
| 换会话（建新 + 归档旧 + 回写绑定；**换前过场景 check + 项目记忆体检**：结构错硬拦，词表空/缺 evidence 只提示，`--strict-memory` 恢复硬拦；**默认不写开场消息，交接由「记忆回响」每轮 pre-step 注入**；零散会话 `--stray` 例外仍 seed） | `node 12-源码照搬\外壳\scripts\换会话.mjs <面板id> --go` | `12-源码照搬/外壳/scripts/换会话.mjs:7` |
| 场景记忆自检（发现定位卡指纹过期、`_索引.json` 缺失/过期会先自动重盖章/重建索引，只留 ⚠） | `node 12-源码照搬\工具\场景记忆.mjs check --场景 <目录名>` | `12-源码照搬/工具/场景记忆.mjs` `cmdCheck` |
| 社交关系与情绪（查/建档/巡检/手设/预览；`check` 同时打印熟悉/好感/情绪三条曲线参数与现在/1/7/30/90 天未来值；真源 `外壳\data\社交关系.json` + `社交情绪.json`，镜像 `_共享记忆`） | `node 12-源码照搬\工具\社交状态.mjs check`；`建档 --all`；`巡检`；`设 --聊天 qq:group:123 --人 何笙 --熟悉 63 --好感 14 --称呼 胡闹 --身份 主人`；`情绪 --设 烦躁 --强度 38 --原因 "被催"`；`预览 --聊天 qq:group:123 --说话人 何笙`；`自检` | `12-源码照搬/工具/社交状态.mjs`；数据面 `12-源码照搬/外壳/社交状态.js` |
| 自动维护（自动换会话 / 记忆整理 / 巡检 / 退出清缓存 / 孤儿 staging / 崩溃回滚：开关、阈值、上次与下次、巡检失败项、清缓存最近结果） | `node 12-源码照搬\工具\自动维护.mjs status [--json]`；`set --rotate on --threshold 88 --turns 20 --idle 10 --cooldown 30`；`set --tidy off --inspect off --cache off --staging off --rollback off`；`set --tidy-days 7 --inspect-hours 12 --cache-mb 800`；`run --tidy` / `run --inspect` | `12-源码照搬/工具/自动维护.mjs`；真源 `外壳\data\自动换会话.json` + `外壳\data\自动维护.json`；控制台「自动维护」卡 |
| 会话体征（主会话现在多肿：窗口 / surface / 引擎压力 / 轮次 / 物理体量 / 每轮注入量；≥40% 偏长、≥60% 留意、≥88% 建议换；只读不换会话） | `node 12-源码照搬\工具\会话体征.mjs [--json]`（读 `storages\session_projcache` 的 contextPressure / sessionStats） | `12-源码照搬/工具/会话体征.mjs` |
| 场景记忆写一条（自动 frontmatter + 索引 + 同轮 check + 静默沉淀，§五 不再追加正文；可选 `--取代/--过期/--相关`） | `node 12-源码照搬\工具\场景记忆.mjs 写 --场景 <场景> --类 决策\|坑 --标题 "x" --要点 "a\|b" --证据 "<路径>::<片段>"` | `12-源码照搬/工具/场景记忆.mjs` `cmdWrite` |
| 场景记忆拆分（存量 §五 条目 → 一条一个文件，先 `--dry` 看计划） | `node 12-源码照搬\工具\场景记忆.mjs 拆 --场景 <场景> [--dry]` | `12-源码照搬/工具/场景记忆.mjs` `cmdSplit` |
| 场景记忆整理（>180 天条目搬 `归档\`；被 定论.sources / 他条 evidence 引用的不搬，`--强搬` 例外） | `node 12-源码照搬\工具\场景记忆.mjs 整理 --场景 <场景> [--days 180] [--dry] [--强搬]` | `12-源码照搬/工具/场景记忆.mjs` `cmdTidy` |
| 场景记忆索引（分条记忆 → `<场景>\_索引.json`，神经元按它画点/连联想边；归档条目也进索引；`写/拆/整理` 已自动刷新；`--all` 另建 `_共享记忆\场景目录.json`，面板少场景时跑它） | `node 12-源码照搬\工具\场景记忆.mjs 索引 --场景 <场景>` ／ `索引 --all` | `12-源码照搬/工具/场景记忆.mjs` `cmdIndex`/`cmdIndexAll` |
| 场景记忆巩固（同主题 ≥3 篇 → `定论\<主题>.md` 草案；evidence 取要点原文第一行并写回 `consolidated_into` 回链；`confirmed` 不被 `--force` 覆盖） | `node 12-源码照搬\工具\场景记忆.mjs 沉淀 --场景 <场景> [--dry] [--force]` | `12-源码照搬/工具/场景记忆.mjs` `cmdDistill` |
| 场景记忆召回（标题 ×3 / 标签 ×2 / 正文 ×1 + 45 天热度，排序给绝对路径；默认排除归档/过期，`--含归档` 时归档 ×0.3 降权） | `node 12-源码照搬\工具\场景记忆.mjs 召回 --场景 <场景>\|--all --词 "<关键词>" [--条 5] [--含归档]` | `12-源码照搬/工具/场景记忆.mjs` `cmdRecall` |
| 每轮记忆注入插件（`agent/pre-step` 注入 §〇/近期/命中条目；有项目绑定的面板再自动召回项目薄卡当前状态 + 命中条目 top 3；装完**重启整壳**） | `node 12-源码照搬\工具\记忆回响.mjs --check`／`--apply`／`--mode shadow`／`--off` | `12-源码照搬/插件/记忆回响/index.js`、`12-源码照搬/工具/记忆回响.mjs` |
| 社交策略插件（DSH 侧给已登记社交会话注入回复卡；飞书绑定事件 + 启动扫描自动登记；装完**重启整壳**） | `node 12-源码照搬\工具\社交策略.mjs --check`／`--apply`／`--mode shadow`／`--off` | `12-源码照搬/插件/社交策略/index.js`、`12-源码照搬/工具/社交策略.mjs` |
| 回信路由闸门（面板来的消息只在面板回；通道发送工具（qq_send 等）只放行通道来源；装完**重启整壳**） | `node 12-源码照搬\工具\回信路由.mjs --check`／`--apply`／`--mode shadow`／`--off`；单测 `node 12-源码照搬\插件\回信路由\自检.mjs` | `12-源码照搬/插件/回信路由/index.js`、`12-源码照搬/工具/回信路由.mjs` |
| 危险命令护栏（`tools/pre-execute` 硬拦：盘格式化 / 递归删系统目录 / 强推 / 关机 / 删系统注册表；默认 enforce，影子模式先看误伤；装完**重启整壳**） | `node 12-源码照搬\工具\护栏开关.mjs --status`／`--on [--mode shadow]`／`--off`；单测 `node 12-源码照搬\插件\命令护栏\自检.mjs` | `12-源码照搬/插件/命令护栏/index.js`、`12-源码照搬/工具/护栏开关.mjs` |
| 上下文总线（把记忆回响 / 回信路由 / 社交策略的每轮注入合并成**一条** user 消息：priority 小 = 重要 = 靠前，总预算 6800 字，核心段 ≤10 永不砍，台账 `logs/context-bus.jsonl`；业务插件 `bus.add()` 返回 true 就不再自己 append，拿不到总线自动走老路；**必须最先注册**——`agent/pre-step` 是瀑布，先注册的最后处理才收得齐） | `node 12-源码照搬\工具\上下文总线.mjs --check`／`--apply --profile workbench`／`--mode shadow`／`--off`；单测 `node 12-源码照搬\插件\上下文总线\自检.mjs` | `12-源码照搬/插件/上下文总线/index.js`、`12-源码照搬/工具/上下文总线.mjs` |
| 场景记忆写入闸门（相似 ≥50% 拒写；拿不准进待确认；词像义不同写 `distinct`） | 写时加 `--不确定 "疑问"` → `待确认 --场景 X` → `确认 --场景 X --序号 N [--放弃]`；消歧加 `--不是同一条 "词：区别"`；收工 `收工 --场景 X`（索引 + 近期 + 自动沉淀定论 + check + 待确认计数） | `12-源码照搬/工具/场景记忆.mjs` `cmdPending`/`cmdConfirm`/`cmdFinish` |
| 近期记忆重建（每场景一份 `_近期.md`，开场注入第三段；人格场景归 人格记忆.mjs） | `node 12-源码照搬\工具\近期记忆.mjs 生成 --场景 <场景>` ／ `生成 --all` | `12-源码照搬/工具/近期记忆.mjs` |
| 读场景 §〇（只取这一节，约 2–4 KB） | `node 12-源码照搬\工具\场景记忆.mjs 读 --场景 程序开发 --节 §〇` | `12-源码照搬/工具/场景记忆.mjs` `cmdRead` |
| 召回项目记忆（默认滤低分 + 记 `memory\_召回.log`） | `node 12-源码照搬\工具\记忆.mjs recall --project "<项目根>" "<关键词>"` | `12-源码照搬/工具/记忆.mjs` `cmdRecall` |
| 写回一条记忆（自动 index + check，check 不过退出 1） | `node 12-源码照搬\工具\记忆.mjs 写 --project "<根>" --类 pitfalls --标题 "x" --正文 <草稿.md> --证据 "<文件>::<片段>"` | `12-源码照搬/工具/记忆.mjs` `cmdWrite` |
| 记忆体检（结构/词表/证据/召回/备份/体量/新鲜度；工作台本体默认带场景层，外部项目默认只验项目层，`--scene` 强制带、`--noscene` 强制跳；**索引过期/备份缺失或超 30 天会自动重建/补备份**；exit 0 才算健康） | `node 12-源码照搬\工具\记忆.mjs 体检 --project "<项目根>"` | `12-源码照搬/工具/记忆.mjs` `cmdDoctor` |
| 项目记忆巡检（遍历 `项目.json` 里所有带 `memory\` 的外部项目；体检会自愈派生文件：索引过期自动重建、备份缺失/超 30 天自动补；已并入自动巡检，工作台本体由上一行单独覆盖） | `node 12-源码照搬\工具\项目记忆巡检.mjs [--json] [--include-workbench]` | `12-源码照搬/工具/项目记忆巡检.mjs` |
| 备份记忆（`memory\` 不入库，默认留 10 份） | `node 12-源码照搬\工具\记忆.mjs 备份 --project "<项目根>" [--keep 10]` | `12-源码照搬/工具/记忆.mjs` `cmdBackup` |
| 建资产包（一次一个资产，一个资产一个目录，模型/贴图/渲染/导出全放里面） | `node 12-源码照搬\工具\资产.mjs new --name "<资产名>" --id "<英文id>" [--ref "<参考图>"]`；`list` 列包、`stage --name X --set "绑定"` 改阶段、`path --name X` 打印路径 | `12-源码照搬/工具/资产.mjs` |
| 资产包自检（缺哪环 / GLB 有没有 skin） | `node 12-源码照搬\工具\资产.mjs check --name "<资产名>"`（缺项与无 skin 都 exit 1） | `12-源码照搬/工具/资产.mjs` `cmdCheck` || 出概念图（**默认 Seedream / 火山方舟**） | `node 12-源码照搬\工具\生图.mjs gen --prompt "<提示词>" --out "<路径.png>" [--ref <参考图>] [--size 2K|4K] [--n 1-4]`；`probe` 认 key、`set-key --key "ark-…"` 写入机器配置 | `12-源码照搬/工具/生图.mjs` |
| 派活给另一个会话（自动等回执；`--parent` 挂外层单，回执自动上浮到根派发方；**`--词 "<原话>"` 按 `场景能力.js` 的 KEYWORDS 自动认场景，不必记会话名**） | `node 12-源码照搬\工具\派发.mjs --to "<会话标题>" "<任务>" [--mandate "本次授权范围"] [--parent "<外层派发单号>"]`；或 `node 12-源码照搬\工具\派发.mjs --词 "<用户原话>"`（认不出列候选退出 2） | `12-源码照搬/工具/派发.mjs:1` |
| 派发单巡检（看门狗：超时 / 干完未回执；默认只读，`--补` 才补投） | `node 12-源码照搬\工具\看门狗.mjs`（`--json` / `--strict` / `--all` 可选） | `12-源码照搬/工具/看门狗.mjs` |
| 干完回执给派发方 | `node 12-源码照搬\工具\回执.mjs --ticket <派发单id> --summary "<结论>"` | `12-源码照搬/工具/回执.mjs:1` |
| 查派发/回执台账 | `12-源码照搬\引擎数据\.dsh\派发\回执日志.md` + 同目录 `*.json` 单子 | `12-源码照搬/工具/派发-公共.mjs:1` |
| 场景改名核对（五处对齐：登记表 owner / 记忆目录 / areas 正文的「场景 id」/ 场景目录 / 记忆地图） | `node 12-源码照搬\外壳\scripts\场景改名核对.mjs`（`--json` 机器读；exit 1 = 有错位） | `12-源码照搬/外壳/scripts/场景改名核对.mjs` |
| 渲染分区（列剩余 type 的块大小 / 按领域把一组 type 整块切到 `renderers-<组>.js`，并自动接好 index.html 加载 + ⟳ 热更新 + 测试合并扫描 + `/* global */`） | `node 12-源码照搬\工具\渲染拆分.mjs 列`；`生清单`（重算起点，**会重置人工 ends**）；`拆 --types a,b,c --as <组> [--dry]`；`删 --type x [--dry]`；`补全局`（重算分区头） | `12-源码照搬/工具/渲染拆分.mjs`、`12-源码照搬/外壳/renderer/渲染分区.json` |
| 样式分区（列区间与行数 / 按原序切到 `styles-<组>.css` 并接好 index.html 的 `<link>`；**加载顺序 = 覆盖关系，不能重排**） | `node 12-源码照搬\工具\样式拆分.mjs 列`；`拆 [--dry]` | `12-源码照搬/工具/样式拆分.mjs`、`12-源码照搬/外壳/renderer/样式分区.json` |
| 发布前检查（红线 + 本机路径 + 可移植性 + **场景记忆闸门** + 桌宠闸门 + 未定义闸） | `node 12-源码照搬\工具\发布前检查.mjs` | `12-源码照搬/工具/发布前检查.mjs:4` |
| 功能台按钮体检（86 条动作逐条核：脚本在 / 开关名在脚本里对得上 / 只读真跑；写与破坏性只核开关名不跑） | `node 12-源码照搬\外壳\功能台.js --verify`（`--json` 机器读；exit 1 = 有坏项） | `12-源码照搬/外壳/功能台.js` `verify` |
| 未定义检查（no-undef：引用不存在的变量/函数；`node --check` 抓不到这类，如换会话回滚的 `body0`；0 命中才算过，缺 eslint 退 2 = 未执行） | `node 12-源码照搬\工具\未定义检查.mjs` | `12-源码照搬\工具\未定义检查.mjs:1` |
| 桌宠策略自检（审批 / 主动闸门 / 人格引用一致性，13 项行为用例） | `node 12-源码照搬\工具\桌宠自检.mjs` | `12-源码照搬/工具/桌宠自检.mjs:1` |
| 桌宠身体（dsh-pet 源码 / 依赖 / 素材的体检与安装；只读写文件，不启动进程） | `node 12-源码照搬\工具\桌宠身体.mjs check [--json]`；`install [--version 0.4.9] [--force]`；`status` | `12-源码照搬/工具/桌宠身体.mjs`、`12-源码照搬/外壳/桌宠进程.js` |
| 待批准队列（`confirm` 级派发落成一条等人点头；界面在总入口「胡闹的大肥鱼」场景的「派发巡检」面板，命令只用于自检） | `node 12-源码照搬\工具\桌宠.mjs 待批准 [--json]` ／ `批准 <id>` ／ `忽略 <id>` | `12-源码照搬/工具/桌宠.mjs` `cmdApprovals`/`cmdApprove`/`cmdDrop` |
| 环境适配（换机器/换盘符后重算本机路径 + 私有插件落位；`--check` 只读、`--apply` 幂等、`--rotate` 重建会话） | `node 12-源码照搬\外壳\scripts\环境适配.mjs --apply` | `12-源码照搬/外壳/scripts/环境适配.mjs:1` |
| 记忆打包/核对/恢复/升版（可移植性安全网：全量快照含 gitignore 掉的归档/登记表 + sha256 清单 + 数据契约 v2；`核对` 缺失 exit 1；`恢复` 先自动快照当前再覆盖） | `node 12-源码照搬\工具\记忆打包.mjs 打包` ／ `核对 --包 <目录>` ／ `恢复 --包 <目录>` ／ `升版` | `12-源码照搬/工具/记忆打包.mjs`；细则 `doc/记忆可移植性与同步规范.md` |
| 内置规范自检（文件齐全 + 入口无外部依赖） | `node 12-源码照搬\外壳\scripts\检查内置规范.mjs` | `12-源码照搬/外壳/scripts/检查内置规范.mjs` |

> 「没跑」不等于「通过」：交付时每条命令写清实际执行结果，或写「未执行 + 原因」（`README.md` 的常见问题一栏说明多数故障先看日志）。
>
> ⚠ 脚本里复制目录**别用 `fs.cpSync`**：2026-11-30 实测本机 Node 24.9 + Windows，递归复制直接让进程 `0xC0000409` 崩掉（连 `try/catch` 都进不去，`护栏开关.mjs` 踩过一次）；用 `mkdirSync` + 逐文件 `copyFileSync`。

## 4. 技术栈与编码约定（项目值）

| 项 | 项目值 | 证据 |
| --- | --- | --- |
| 运行时 | 开发机 Electron 43.4.0；**安装包固定 43.0.0**（`build.electronVersion`，引擎指纹白名单只认 43.0.0 / 44.0.0 / 44.7.0 / 45.0.0-alpha.6）；Node `>=24.9 <25` | `12-源码照搬/外壳/package.json:11`、`:19` |
| 模块制式 | 外壳主进程用 CJS（`require`）；`scripts/`、`工具/` 用 ESM（`.mjs` + `import`） | `12-源码照搬/外壳/main.js:50`、`12-源码照搬/外壳/scripts/建会话.mjs:18` |
| 场景配置 | JSON：`id`/`name`/`panels`，AI 面板带 `sessionId` + `sessionTitle` | `12-源码照搬/外壳/scenarios/_场景身份索引.md:5` |
| 文本编码 | UTF-8，无 BOM；换行统一 CRLF | 本仓全部文本文件的现状 |
| 文件名 | 中文优先且可执行（`建会话.mjs`、`场景记忆.mjs`、`发布前检查.mjs`），不新造拼音/英文别名 | `12-源码照搬/工具/` 现有文件 |
| 注释 | 中文；主流程用 `// 1. xxx` 编号伪代码标业务语义 | `12-源码照搬/外壳/scripts/建会话.mjs:54`、`12-源码照搬/外壳/main.js:503` |
| 界面样式 | **一律用设计令牌 + 组件类**（`--bg`/`--bg-panel`/`--border`/`--text`/`--text-dim`/`--accent`/`--ok`/`--warn`/`--err`/`--sh-*`）；⛔ 禁止内联写死颜色（浅色主题下会白字白底）、禁止裸 `<button>`（渲染成系统灰按钮）；正文 ≥12px、次要文字对比度 ≥4.5:1 |`12-源码照搬/外壳/renderer/styles.css:5016`、`08-升级与改造清单/外观皮肤与设计令牌.md` |
| 操作反馈 | **面板上的操作反馈一律用顶栏通知组件** `window.__tbsToast(msg, bad, ms)`（错误 ≥8 秒、可点关闭，文案要能读全）；⛔ 禁止在面板标题行/小字里放会消失的进度或结果文字 | `12-源码照搬/外壳/renderer/topbar-status.js:150`、`12-源码照搬/外壳/renderer/renderers.js` 换会话按钮 |
| 界面交互 | 通用判据见 `12-源码照搬/引擎数据/.dsh/standards/specs/附录-界面与交互设计.md`；本仓细则见 `doc/界面与交互规范.md`。核心入口必须常驻可见；默认不勾选 / 默认看内容；一次只做一件事；危险操作两步确认；交付附正常 / 边界 / 异常三个交互用例 | `doc/界面与交互规范.md`、`12-源码照搬/引擎数据/.dsh/standards/specs/附录-界面与交互设计.md` |
| 依赖 | 工具脚本只用 Node 内置模块（`fs`/`path`/`node:net`）；新增依赖必须在提交正文说明理由 | `12-源码照搬/外壳/scripts/自检.mjs:3` |
| 功能台登记 | `工具\` 与 `外壳\scripts\` 下的新脚本**头部必写一行** `// @功能台 {"name":"…","group":"…","freq":"…","plain":"…","why":"…","label":"…"}`：只读一条「跑一遍」自动进控制台目录。要参数表单 / 危险等级 / 状态探针的，才在 `外壳\功能台.js` 的 `BASE_FEATURES` 手写。没声明也没手写的会落在「未登记脚本」，`脚本\测试.mjs` 报 warning；壳维护 / 面板按钮 / 调试脚本登记在 `INTERNAL` 清单，免催 | `12-源码照搬/外壳/功能台.js` 的 `AUTO_TAG` / `reloadFeatures` / `INTERNAL`，说明见 `12-源码照搬/外壳/scenarios/console-context.md` |
| 交付入口 | 用户侧只认「工作台控制台 → 功能台」：**交付说明里不许写「你去跑 node …」**。需要用户触发的检查 / 开关，一律先在功能台有卡片（`@功能台` 声明或 `BASE_FEATURES` 手写）；自检类（外壳测试 / 启动冒烟 / 发布前检查 / 探针）由 AI 自己跑完、报结果，不甩给用户。新脚本没卡片 = 用户看不见 = 等于没做 | 回复末尾甩一条命令让用户自己跑（2026-11-30 用户明确：命令都放控制台） |

### 4.1 界面与交互（本仓落地）

通用条款见本仓内置附录，完整项目值与反例库见 `doc/界面与交互规范.md`；这里只列最容易再次踩的七条。

| 项 | 本仓判据 | 反例 |
| --- | --- | --- |
| 核心入口 | 「变更」页签顶部常驻 scope 栏；变更单、不提交、查看模式必须有文字入口，不能只藏在 `⋯` / 右键 / 长弹层 | 只留一个 `◧` 图标，点开才知道有什么 |
| 默认值 | 变更列表默认不勾选任何文件；Git 双击默认看文件内容；默认动作不得提交 / 删除 / 覆盖 | 打开就全选，双击直接弹 diff |
| 一次一件事 | 变更单管理、不参与提交、移动分组各自独立卡片；提交区 sticky 底部 | 一个长弹层同时塞分组、排除、提交 |
| 单击 / 双击 | 单击只选中；双击按当前模式执行；双击功能必须另有右键或按钮的单次入口 | 单击直接弹 diff，双击时先触发两次 click |
| 刷新 / 状态 | 自动刷新保留勾选、提交草稿、选中提交、滚动位置；跨面板定位失败必须 toast | 刷新一次清空输入和勾选 |
| 危险操作 | 删除变更单不删文件；删除变更单两步确认并写清范围；移出只改归属，不碰磁盘 | 一键删组，文件跟着没了 |
| 文案 | 面板 / 弹窗上的提示语、副标题、分组说明、帮助小字只在需求点名时才写；想加先问 | 分组标题后面自己补一句「按高 / 中 / 低压三侧对照填写」 |

## 5. 编码与交付要求（通用铁律在本仓的裁剪）

| 要求 | 本仓判据 | 反例 |
| --- | --- | --- |
| 先思路后代码 | 改面板结构、改会话绑定、动 `main.js` 启动链路属 M 级：先给方案等确认 | 直接重写 `main.js` 启动段 |
| 编号伪代码 | 主流程方法体写 `// 1. xxx` 中文编号注释，标业务语义，不逐行注释，不单独出伪代码文档 | 只在回复里贴伪代码、代码里没有编号 |
| 数据来源可证明 | 场景 JSON 的 `sessionId`/`sessionTitle` 必须来自 `建会话.mjs` 输出，或 `sessions.mjs --check` 通过；不猜、不抄示例 | 手填一个看着像的 id |
| 不静默兜底 | 失败要说清是哪一环（端口 / 引擎 / token / 场景 JSON），错误在归属层抛出 | catch 里吞掉，只留一行空日志 |
| 只改相关 | 不顺手重排 `main.js` 其它段落、不批量格式化、不改既有中文文件名 | 一次提交里夹带全文件缩进调整 |
| 自审阈值 | 单方法 < 80 行、嵌套 ≤ 3 层、入参 < 5 个、无死代码 | 单函数 200 行、五层 if |
| 新对话一步到位 | 用户说「新建对话 / 开新会话」= **一条链做完**：建新主会话 → 全局换绑（scenarios/*.json + 定位卡 + 身份索引 + `data\当前场景.json`）→ 广播 `harness:rotated{global:true}`，渲染层只重挂当前场景 AI 对话面板（后台缓存场景作废、切过去冷建）→ 跑 `sessions.mjs --check`。**旧对话默认保留在列表，不自动归档**；归档是单独动作，当前对话不可归档。⛔ 不许只建会话不换绑 | 只跑 `建会话.mjs` 就回「新会话开好了」，面板还指着旧会话；或新建时顺手把旧对话归档掉；或为图省事又调 `APP_RELOAD_SCENE()` 整场重画 |
| 多项目不另开会话 | 项目只是 `pinTarget` 定位：收到「修 mlw / 提交 mlw」就在当前 agent 的「程序开发」工位直接做（切项目只换 pinTarget，会话不动，项目薄卡 / 项目记忆按 pin 注入）。⛔ 不按项目建独立会话，不 `派发.mjs --project` 把活推给 `mlw` 会话；`派发` 只在用户明确说「让另一个会话做 / 派给 X」时用 | 收到「提交 mlw」就 `派发 --project mlw` 等回执，或为项目新建一条会话 |
| 交付八项 | 缺陷（按严重度）、边界（数据量 / 并发 / 空值）、3 个用例（正常 / 边界 / 异常）、最易误用点，并标注「已验证 / 静态推断 / 未验证」 | 只写「已修好」 |

> 通用正文第 2/3/5/6/7/14 章与 `12-源码照搬/引擎数据/.dsh/standards/rules/iron-rules.txt` 的 13 条不因本表而豁免；本表只补本仓需要落地的判据。

## 6. 提交与远程（硬性）

- **远程**：`origin` 只指向 gitee `https://gitee.com/ydcy_studio/hunao-workbench.git`；原仓 `mashanglinyu/luanyujia-workbench` 保留为 `upstream`，其 push URL 置为 `DISABLED`，**不得**向原仓推送。
- **push 授权**：本仓获用户常驻授权（2026-11-10 明确要求「自主 push」），AI 可直接 `git push origin main`；push 前仍须过提交前 gate，只在 gitee，不 force push，不推其它分支与 tag。
- **粒度与消息**：见 `doc/提交准则.md`——10 类 `type`、本仓 `scope` 词表、理想 ≤ 8 文件 / ≤ 300 行、硬上限 ≤ 12 文件 / ≤ 400 行；消息 `type(scope): 中文摘要`。
- **消息格式只约束 AI**：`type(scope)` 只管 AI 产出/代办的提交；用户在 git 工具里手写的提交信息不受此约束，界面与脚本**不得**校验、改写或拦截（2026-11-12 用户明确）。
- **分支**：主线 `main`；本地实验分支 `custom-local` 留在本机，不推送。
- **不改写已推送历史**：需要修正时新增提交，不 `amend` 已 push 的提交。

## 7. 禁止项

| 禁止 | 原因 |
| --- | --- |
| 提交 `12-源码照搬/引擎数据/.dsh` 下的会话、日志、缓存、`server.log` | 属本机运行时数据，`.gitignore` 已挡；`server.log` 里含引擎 token |
| 提交密钥、真实账号、连接串 | 通用铁律第 9 条；`.env` 已在 `.gitignore` |
| 手改 `12-源码照搬/引擎/` 内文件 | 引擎是外部依赖，升级整目录替换，改了就再也对不上游版本 |
| 改 `场景记忆/` 的历史段落 | 只追加，不修改（`12-源码照搬/说明/记忆约定.md:21`） |
| 把 `13-公开情报/` 的第三方内容当自有内容再分发 | 该目录是外部资料摘要，许可与原文一致 |
| 核心入口只放图标 / 右键 / 长弹层 | 黑盒设计：用户找不到入口，功能等于不存在；必须留常驻文字入口 |
| 默认全选 / 默认提交 / 删除不确认 | 反人类设计：默认值替用户做不可逆决定；批量列表默认不选，危险操作两步确认 |
| 自动刷新清空草稿 / 勾选 / 滚动 | 用户的工作被系统扔掉；刷新必须保留用户状态 |

## 8. 已知风险

- **通道回复状态只走 chat-archive.db，不建 `社交近况.json`**（2026-11-30）：用户问“回我了吗 / 哪些聊天没回 / 昨天怎么不理我”时，按需调用聊天档案插件的新工具 `chat_reply_status`；底层是 `外壳\社交档案库.js` 的 `replyStatus()`，聊天级看“最后一条 in 之后有没有 out”，消息级看每条 in 之后有没有 out，支持 channel / chat_type / date / from / to / limit。⛔ 不另落 JSON、不每轮预注入社交流水；`记忆回响` 只在用户话命中历史 / 回复提示时给一句“可去查”的工具提示（`REPLY_CUE`），查询结果由模型按需拉。`archive:reply-status` 是给界面 / 其它脚本的只读入口。⚠ 插件要注册工具必须在文件头 `export const inject = ['tools']`：0.2.2 里不声明就 `ctx.get('tools')` 为空，工具会静默注册失败（提示注入还在，模型看不到工具，只能退回 pwsh 查脚本）。她「主动说一句」= 引擎插件 `dsh-self-talk`（源 `12-源码照搬\插件\自动开口\`，`node 12-源码照搬\工具\自动开口.mjs --apply` 装进 profile），在主会话 **idle** 时调 `agent.followup()` 排一条 `source.kind='self-talk'` 的 user 消息 —— 引擎与前端都认得出「这不是用户说的」。⛔ 别再回退到「壳里 spawn 脚本、往会话发 prompt 等它回复」：那条消息 `source.kind='user'`，等于伪造用户输入，会污染会话历史、抢人类输入的语义（真人说话时该让行，伪造的不会），而且独白会话拿不到人格卡 / 记忆 / 关系卡，说出来不像她。判定（开关 / 时段 / 劲儿 / 每小时 / 间隔）全在插件里；壳只做投递（轮询 `外壳\data\pet\开口-outbox.json` → `工具\通道发送.mjs`，失败记 `开口-未送出.jsonl`）。参数只改 `外壳\data\pet\设置.json` 的 `speak` 段（插件与 `工具\开口.mjs` 读同一份，不许各写一套默认值）。自检：`node 12-源码照搬\插件\自动开口\自检.mjs`（40 项结构）、`node 12-源码照搬\插件\自动开口\预演.mjs`（假 ctx 真跑一拍，验证真排得出消息）。⛔ 装完必须重启整壳（只重启引擎不算）。

- **切项目不换会话 ⇒ 引擎不再自动读项目 AGENTS.md**（2026-11-27）：会话不换以后 cwd 始终是主会话的 cwd，项目根只由 `pinTarget` 表达，「引擎按 cwd 读 `<项目>\AGENTS.md`」这条老通道断了。已由「个人规范每轮注入」补上（`specBlock()` 先按 pin 命中项目根、再按清单挑栈附录）。⛔ 别再往项目里种 AGENTS.md 当规矩来源；项目记忆只放业务知识（`场景记忆\程序开发\项目记忆\<项目>.md`），规矩归注入层。**新增打卡点**：加一类需要跨项目生效的规矩，改 `standards\` 源文件 + `常驻卡.md` 摘要，不要改每个项目的 AGENTS.md。

- **桌面身体 = dsh-pet 独立模式，壳托管**（2026-11-27）：dsh-pet 0.4.9 源码入仓 `12-源码照搬\桌宠\dsh-pet`（生产依赖本机 `npm install` 生成、不入库，素材随包），由 `外壳\桌宠进程.js` 拉 `lib/standalone.js`；开发态用 `DSH_PET_ELECTRON_PATH` 复用壳的 `electron.exe`，安装版让它自己下载。写操作只认 `x-dsh-pet-token`（`桌宠身体.js` 已补，`?token=` 只有引擎插件模式认）。P0–P2 适配边界：桌面菜单走 `桌宠\patch\工作台菜单.mjs`（工作台模式收起重复的 AI 设置 / 余额 / 待办 / 碎碎念 / 原生对话，再把一个「对话」留成 dsh-pet 本地输入框；dsh-pet 独有的配图 / 天气 / 睡觉 / 动作 / 显示位置 / 重载配置 / 回初始位置全部保留），工作台菜单 9 项 + 顶栏「对话」；**「对话」不再开人格场景窗口**：补丁把输入框的 `baseUrl` 改到 `webAiServer` 的 `127.0.0.1:31239/pet/chat`（`外壳\桌宠对话.js` 投人格主会话、等本轮 turn/end、回复推桌面气泡），`DSH_PET_CHAT_URL` 由 `桌宠进程.js` 注入；`/pet/chat` 必须带 `Access-Control-Allow-Origin: *` 并处理 `OPTIONS`，否则 dsh-pet 的 `file://` 渲染端起 fetch 会被浏览器拦掉；主会话在跑别的活时消息进队列，超时先气泡「这会儿还在忙，等这轮完了再回你。」；「人格会话」才是打开整块场景窗口。人格待办真源 `场景记忆\<人格>\_待办.md`，dsh-pet `/todos` 保持空；通知桥只在 `engine` 模式启；工作台默认把 `main` 当她的皮肤（`body.pet` 可改），dsh-pet 的多宠与 `desktop/both/web` 显示都保留，启动前只校验「至少一只、每只有 id、`body.pet` 指向的宠物存在」；社交通道新消息由 `外壳\桌宠社交回声.js` 只读轮询 `社交.js`，私聊默认冒泡、群聊只 @、去重 / 免打扰 / 6 条每分钟 / 120 字截断，`speak:false` 不让身体 TTS 重念（「已交付通道」≠「已发送」，outgoing 默认关）。⛔ 别把它装回 `profiles\web` 当引擎插件（fork profile 不共用，`dsh plugin add` 还会清掉手拷插件）；⛔ 别在壳外手工起 `standalone.js`（runtime 文件/端口会和壳抢）。换机器/升级先 `node 工具\桌宠身体.mjs install`（自动重打菜单补丁），再 `check`；日志看 `引擎数据\.dsh\dsh-pet\logs.txt` 与 `server.log` 的 `[pet-proc]` / `[pet-social]`。**任务完成气泡说正文（2026-11-27）**：`桌宠状态.js` 记录 `lastText`（该轮最后一条 assistant 正文），成功态 `task` 用清洗后的预览，不再固定「这一轮完成了」；`main.js` 的 `speakPetText` 按 40 码点 / 最多 6 段、优先句读切分串行推 `say`，说话期间暂停 `work-status`；对话回复走同一队列并 `markPetSpoken` 去重。**空闲动作按情绪 / 作息（2026-11-27）**：`外壳\桌宠行为.js` 在 `state=idle` 且无对话 / 气泡时，按 `社交情绪.json` 当前情绪 + `设置.json` 的 `quiet` / `speak` 时段与饭点选动作，经 `桌宠身体.js` 的 `anim()` 调 dsh-pet `POST /anim?pet=main&surface=desktop` 播一次；工作 / 完成 / 出错态仍归 dsh-pet `work-status`，导演不抢；`animationWeights` 用 idle 90 / turn 5 / move 5，随机链不再乱抽分类动作。**上游形象 / 动作监控（2026-11-27）**：`工具\桌宠上游监控.mjs` 读 `PC2005-cloud/dsh-pet` 的 main 与本地 `v0.4.9`，只筛 `assets/webm/**`、`assets/pic/**`、`logo/main-character`、`assets/config.jsonc`，其余代码 / 文档只计数不列；壳在身体启动后 60 秒、之后每 6 小时跑一次 `--auto`，仅 `newRelevant` 非空才弹顶栏；`--stage` 只暂存到 `桌宠\上游更新\<sha8>\`（已 ignore），⛔ 不自动覆盖本地 vendored 源码。**人格 / 好感 / 熟悉 / 情绪同步（2026-11-27）**：`外壳\桌宠人格.js` 在启动 / 保存性格 / 手动按钮时把工作台 `persona` 与 `社交状态.js` 的当前档位 / 熟悉 / 好感 / 情绪写进目标宠物的 `name + whisperPrompt`；⛔ 只改这两字段，`workStatusTexts / sleep*Texts / memes / 字体物理 / 多宠` 一律保留；⛔ 不许走 `PUT /config`（`save.ts` 白名单会丢 pet 级台词），必须读 `main-config.jsonc` → 合并 → 写回（写前留 `.bak`）。关系变化是同步时快照，不会自动追写；设置面板「同步人格与关系」按钮 = `pet:persona-sync`。**形象面板（2026-11-27）**：右侧「设置」竖条新增「形象」按钮（`openPetAppearance`），弹窗经 `pet:appearance-get/set` 把 dsh-pet 的 display / size / sizePercent / position / fixed / font / 点击音效 / 限制当前屏幕 / 多宠 / physics / animationWeights / 原始 JSON 全摊开；基础外观可直接改，保存走 `外壳\桌宠形象.js` 整份读改写（写前留 `main-config.jsonc.before-appearance`，改完重启身体），高级字段只读展示；⛔ 它不碰 `whisperPrompt`，也不走 `PUT /config`。**身体状态 / 动作命令（2026-11-30）**：桌面「对话」输入框里表达“身体状态”或“动作”的短句按类型映射，不再只认单个短语。状态 `歇着 / 休息 / 困了 / 累了 / 躺 / 眯 / 小憩 / 安静 / 别动 / 停` → `rest`；`起来 / 醒 / 起床 / 别睡 / 该干活 / 动起来` → `wake`。动作由 `外壳\桌宠动作.js` 收口：`ACTION_NAMES` 收全 `assets/webm` 的 114 个真实动作名（说全名即可播），`ACTION_INTENTS` 补常用语义别名（`跳个舞 / 给我跳一个 → 轻快摇摆舞`，`唱首歌 → 悠闲哼歌`，`放个烟花 → 放烟花`，`吃西瓜 → 吃西瓜`，`打个哈欠 → 哈欠连天`，`照镜子 → 照镜子`，`变魔术 → 扑克魔术`，`庆祝一下 → 工作状态-雀跃庆祝` 等）；加新动作只改这张表，别在导演里散落 if。`桌宠行为.js` 的 `intentOf()` 先认状态（`BODY_INTENTS`）、再认动作（`actionIntentOf()`，沿用第一人称 / 问句门禁）；`/pet/chat` 直接执行，状态走 `body.sleep()` / `body.wake()`，动作走 `body.anim()`，睡着时先 wake 再 anim。导演先认命令再选动作，`isResting()` 时不再点播，任务进行中也不自动叫醒（只有休息后新用户话 / 桌宠对话才 wake）；休息期间自动任务完成 / 社交回声气泡也跳过；`桌宠状态.js` 的 `lastUserText/lastUserAt` 让主面板最近一句也能命令。睡姿是 `睡觉-循环`，不是完全静止；⛔ 不拿 `/lock` 当长期休息。**手动动作保护（2026-11-30）**：输入框点播动作后，`/pet/chat` 在 `await wake/anim` 之前就 `markCommandHandled()` + `petBehaviorDirector.noteManualAction()`；导演用独立的 `manualUntil`（`MANUAL_HOLD_MS=30000`）压住自动点播，busy / 非 idle 分支改 `nextAt` 不能清掉它；动作失败才 `clearManualAction()`。⛔ 别靠临时改 `nextAt` 做这件事（会被 6/8 秒退避覆盖），也别把手动动作当成随机链的一拍。

- **fork 引擎是可开关的，不是既成事实**（2026-11-26）：`机器配置.json` 写 `engineVariant: "fork"` + `forkEngineDir` 才走 fork，否则仍用随包的 `12-源码照搬/引擎/`。切法：先 `部署.mjs` 把 profile 装好（它会连记忆回响一起补）→ 改配置 → **重启整壳**（⛔ 不要只重启引擎）。回滚：`engineVariant` 改回 `bundled` 再重启。**fork 起不来不会静默回落 bundled**——启动计划只有一条，失败就报错，日志看 `server.log` 的 `[boot] direct(fork)` 与退出码；静默换引擎会让界面跑着 A 而用户以为在用 B，比直接失败更糟。两套引擎的参数不同：bundled 是 `dsh web`，fork 是 `dsh --profile workbench`（`web` 跟在 `--profile` 后会报 `too many arguments`）。
- **preset 开聊后锁死，中途换装不存在**（2026-11-26 源码确认）：`packages/api/session-controller/src/agent.ts` 的 `reuseLive` 只在会话 `isBlank()`（`lastTurn === 0`、没开过回合）时才 `presets.select()`，否则报 `agent-preset/locked`。⇒ 「合并成一个 agent」只能靠「所有面板绑同一条会话 + 外部状态记当前工位」，**不能**靠中途换 preset；谁要加「按场景换工具面」的需求，先回来看这一条。
- **主会话挂的是上游 `standard` preset，不是 `pet`**（2026-11-26 实测）：`pet.json` 那条会话（`session-3b4debec…`）建时用的是 bundle 自带的 `standard`（全量工具，含 `goal` / `plan-mode` / `compaction`，但**没有**任何 `@workbench/*` 插件）。所以「主会话吃不吃得到工作台插件」不能假设——场景记忆注入全靠全局 `dsh-memory-recall`，`preset` 层的 `workbench-memory` 对主会话无效（已摘除）。另：`permission/preset` 是权限档（`danger-full-access` / `workspace-write` / `auto`），别跟 agent preset 混。
- **`memory-recall` 的记忆根要跟着壳的入参走**（2026-11-27 修）：`memRoot()` 曾写死 `DSH_HOME/场景记忆`，测试 home / 安装版对不上时表现是「插件挂载了、日志有、每轮什么都不注入」——最难看的那种空。现在优先 `WORKBENCH_MEMORY_ROOT`，回落 `DSH_HOME/场景记忆`。
- **工位状态里两个字段写错都不报错**（2026-11-27 实测踩到，两个都真发生了）：① `sessionId` 必须是主会话，`sceneOf` 只认 `act.sessionId === sid`；写成空串等于「任何会话都吃这条工位」，`console` 这种没对话面板的场景切过去就会写出空 id，把多项目管理那条独立会话也串成它——`main.js` 的 `scene:active` 对无主会话的工位**直接跳过不写**（第一道门），`sceneOf` 不收空 sessionId（第二道门）。② `panel` 必须是面板 **id**（`cd-ai`），不是标题（`AI·项目`）：`panelHandoff` 按 `<面板id>.md` 找交接文件，写标题就永远读不到，而且不报错、只是那一段静默消失。两处都由 `外壳\场景能力.js` 算（`mainPanel` / `mainPanelTitle` 分开），跑 `工具\工位探针.mjs` 能看到。
- **fork 的 preset 是「新建实例」，不继承 bundle 默认**（2026-11-26 实测，两轮翻车）：`cordis.patch.yml` 里每个 `@deepseek-ai/dsh-agent-preset` 的 `plugins` 都是**独立创建**的行，必填 config 一个都不能省——`tool-fs-search` 要 `sampleOverCapGlobResults`、`tool-todo` 要 `allowParallelInProgress`、`tool-subagent` 要 `provider`；全局已注册的 `compaction` / `toolResultPruner` / `workflowEngine` 在 preset 里再挂必须给组的 `isolate`；`systemPrompt.context()` 必须给 `order`（`workbench-memory` 漏过，害 8 个 preset 全标「加载失败」）。**验收不能只看 `dump-config`**——那只证明 YAML 能拼起来；真判定是起一次引擎后调 `POST /api/agentPresets/list`（body `{"type":"client-request","rpcId":"r1","method":"agentPresets/list","payload":{"args":{}}}`，`args` 必须是对象不能是数组）读 `presets[].broken`，任何一条非空就不算能用。
- **⛔ 不要用 `tools.restrict()` 做场景级工具屏蔽**（2026-11-26 实测）：0.2.2 的 `restrictableNames` 只有 global 层工具（实测只有 `working_directory`），base 的 pwsh / fs / subagent 注册在 agent scope 与 preset scope，restrict 看不见也管不到；`deny` 写这些名字会让 preset 直接 broken，而 `allow: []` 反倒生效——把 preset 自己注册的 pwsh / fs / todo 一起封掉，模型只剩文字协议，DeepSeek 会把 tool call 写成 `<|DSML|invoke name="bash">` 原文漏进用户正文（用户实报「程序开发回了一堆看不懂的代码」）。2026-11-30 起唯一 `pet` preset 也不挂 `workbench-tool-policy`；插件保留但 `allow: []` 改成硬抛错。派活纪律写在人格卡与场景记忆里。
- **fork profile 不继承 `web` 的用户配置**（2026-11-26）：`profiles/workbench` 的 patch 是新文件，`web` 里的 `agent-default-model`（`reasoningEffort: high`）、`memory-recall`、`social-policy`、`chat-archive`、`reply-router`、`skill-evolution` 都不会自动跟过来。`memory-recall` 由 `部署.mjs` 补装；`agent-default-model` 已显式写进 workbench patch；**社交通道 2026-11-26 已补齐**：`@xmanrui/dsh-im` + `dsh-onebot-channel` 用 `dsh plugin --profile workbench add` 装进 node_modules 并写进 `bundles`（pnpm 自动写），聊天档案 / 社交策略 / 回信路由由 `部署.mjs` 转调各自安装脚本拷进 profile 并登记 patch。`skill-evolution` / `ui-settings-general` 仍未带过来。
- **workbench profile 里跑 `dsh plugin add` 会清掉手拷插件**（2026-11-26 实测 `+120 -5`）：pnpm 按 package.json 重算 node_modules，`@workbench/dsh-*`（persona / memory / capability / tool-policy）与 `dsh-memory-recall` / `dsh-chat-archive` / `dsh-social-policy` / `dsh-reply-router` 都是「没写进 package.json 的手拷目录」，会被当 extraneous 删。⛔ 装完任何 npm 包必须重跑 `部署.mjs`；删没删由 `体检.mjs` 的「三个引擎侧社交插件都在 node_modules」报出来。
- **`dsh-onebot-channel` 的数据目录不跟 `DSH_HOME`**（2026-11-26 实测）：插件源码里写死 `join(homedir(), '.dsh')`，`qq-bridge.config.json` / `qq-bridge-state.json` / `qq-bridge-load.log` 固定落在 `~/.dsh`，`profiles/web` 与 `profiles/workbench` 共用同一份配置和**同一个单实例锁**。⛔ 别让两个引擎同时加载它（抢锁 + 抢轮询）；验证完立刻停测试引擎。它的 API 前缀是 `/api/qq-bridge`，工具是 `qq_send` / `qq_emoji_search` / `qq_collect_face` / `qq_face_preview` / `qq_wait` / `qq_pass` / `qq_close`。
- **端口默认值只有两处真源**：`12-源码照搬/外壳/main.js`（`DSH_PORT` / `SITE_PORT` / `PREVIEW_PORT` / `WEB_AI_PORT` 的进程级兜底）和 `12-源码照搬/工具/环境.mjs` 的 `DEFAULT_PORTS`。优先级统一为 **env > `机器配置.json` 的 `ports` > 默认**；`启动.vbs` 不再写死 `DSH_PORT`（2026-11-20 改），否则机器配置的 `ports.dsh` 永远被覆盖。其余脚本**一律**走 `工具\环境.mjs` 的 `port('dsh' | 'site' | 'preview' | 'webAi' | 'wechat')`。`scripts/测试.mjs` 会拦截新出现的 `3083` 字面量。与其它 DSH 实例（常见 3080）冲突时**用 `DSH_PORT` / `SITE_PORT` 环境变量覆盖**，⛔ 不要直接改脚本里的数字（改一处会连到别的引擎），也不要在壳外重启引擎。
- **自动维护默认全开**（2026-11-20）：自动换会话 / 记忆整理 / 巡检 / 退出清缓存 / 孤儿 staging / 崩溃回滚。真源是 `外壳\data\自动换会话.json` 与 `外壳\data\自动维护.json`；控制台「自动维护」卡可改开关、阈值、周期，并看「上次 / 下次 / 巡检失败项 / 清缓存最近结果（`data\自动维护.log`）」。巡检与记忆整理是**常驻链**（2026-11-24 改）：外壳每 30 分钟 / 1 小时查一次是否到期，到期才跑；⛔ 不是开机一次性 `setTimeout`，否则壳长开不重启，「下次」永远不会到。JSON 解析失败时外壳会**按关闭处理并 toast**（不会静默重开）；`staging` 与 `rollback` 的开关下次启动生效。⛔ 不要在运行中手删 `data\自动维护.json` 后不重启就期待状态立刻统一——下次读文件才重建。
- **派生记忆文件自愈**（2026-11-24）：场景 `check` 发现定位卡指纹过期、`_索引.json` 缺失/过期，会先自动 `stamp` / 重建索引，再按新状态验；项目 `记忆.mjs 体检` 发现 `memory\_索引.json` 过期或备份缺失/超 30 天，也会自动 `index` / `备份`。两者都只留一条 ⚠ 并继续，不再让人看到「跑 stamp / 跑 index / 跑 备份」再手动补。卡真丢了、自动写入失败才报 ✗。
- **关机/休眠后的定时补偿**（2026-11-24）：`外壳\pet\定时判定.js` 是纯判定，`main.js` 的 `timerTick` 每 30 秒扫一次，不再按 `HH:MM` 精确匹配。口径：同一任务同一本地日**最多成功一次**（`外壳\data\pet\定时-已跑.json` 的 `id@YYYY-MM-DD`）；今天到点/过点没跑 → 现在补今天；今天还没到点但昨天那格漏了（有历史）→ 开机补一次并把今天记成已跑，避免当天重复；全新任务没历史不凭空补昨天。**状态不只在起进程时写"已跑"**：起进程先写 `{pending,pid}`，子进程 `exit 0/3` 才写 `{ok:true}`，失败写 `{ok:false}` 并 10 分钟后再试；重启时先清掉 pid 已不在的 pending，避免"上次没收尾"被当成已完成。引擎未就绪（`!engineIsForeign && !harnessToken`）先不补，起进程失败/没文本不写状态，下一轮重试；状态只留 45 天。定时任务**不再套 `桌宠.mjs --自动`**（否则默认 `proactive=low` 会把每天任务全挡掉、却仍写成已跑）；`timerTick` 改走 `proactiveGate({ quietOnly: true })`，只尊重免打扰、静默时不写状态，时段结束再补。`powerMonitor` 的 `resume` 事件会补查定时任务、巡检、记忆整理、引擎版本检查；巡检/记忆整理仍按 `巡检.json` / `记忆整理.json` 的 `at` 超期立即补跑**一轮**（不重放关机期间错过的多个周期），并在 `自动维护.log` 写「已超期 Nh/天，立即补跑」。
- **自动维护各机制的恢复语义**（2026-11-24）：① 孤儿 staging 清理、崩溃回滚、首启绑定、社交通道/QQ 路由都在**启动时**重跑，关机后下次启动自然补；② 自动换会话是压力/轮次/空闲触发（每 5 分钟评估），不是时钟任务，重启后重新评估，不存在"错过某个时间点"；③ 退出清缓存**只能在正常退出时**执行（运行中硬删会让面板白屏/分区损坏），硬关机/断电时本次不执行，下一次正常退出会按 `cache-hint.json` 的体积记录补清；④ 引擎版本检查启动后 40 秒查一次、之后每 6 小时一次、24 小时内不重复联网，重启/唤醒都会补查；⑤ 余额/面板刷新/网页版 AI 桥是纯轮询或请求超时，没有"漏跑"语义。
- **自动换会话的 JSON 写坏会停用**：`autoRotateConfig()` 解析失败返回 `enabled:false` 并只提示一次；改好或删掉 `data\自动换会话.json` 后重启恢复默认（88% / 20 轮 / 空闲 10 分 / 冷却 30 分）。
- **换机器/换盘符**：先跑 `node 12-源码照搬\外壳\scripts\环境适配.mjs`（只读体检），再 `--apply`；会话必须在新机器重建（`--rotate` 或逐面板 `换会话.mjs --go`），搬 id 无效。记忆数据：旧机 `工具\记忆打包.mjs 打包` → 新机 `恢复 --包`（可回滚）→ `索引 --all` + `check --all`；双机同步以 git 为主，同一场景同一时段只在一台写。契约见 `doc/机制可移植性规范.md`、`doc/记忆可移植性与同步规范.md`。
- **引擎契约随版本漂移**：`建会话.mjs` 依赖「server.log 取 token → 换 cookie → POST /api/<method>」这套现状（`12-源码照搬/外壳/scripts/建会话.mjs:54`），引擎升级后要重跑一次建会话验证。
- **记忆回响插件升级适配（2026-11-17 补）**：插件只装在 profile 的 `node_modules\dsh-memory-recall`，引擎整目录替换不覆盖；但引擎若改 `agent/pre-step` 契约，插件会静默退回 `next()`（对话不断、记忆不注入）。升级后先搜 `server.log` 的 `[memory-recall] 已挂载`，再在绑定面板发一条消息验证；重装用 `node 12-源码照搬\工具\记忆回响.mjs --apply` + 重启整壳。换会话/建会话默认不写开场消息（`--seed` 回退），交接全靠这个插件。
- **引擎生命周期归壳所有**：引擎必须由壳拉起（`启动.vbs` → `main.js` 的 spawn 计划），token 由壳从引擎 stdout 捕获（`main.js:401-403`）。⛔ 不得在壳外 `Stop-Process`/`Start-Process` 自行重启引擎——外部重启后旧 token 立刻失效，界面报 `dsh web authentication required`（白屏）。要重载插件或换引擎版本，重启整壳，不要只重启引擎。
- **QQ 通道重启后自动注入，且双开只接指定号（2026-11-19）**：SnowLuma 的 `hookAutoLoad` 默认 `false` 且是「发现即全注入」；`外壳\桥接.js` 固定设 `SNOWLUMA_HOOK_AUTOLOAD=0`，改由 `外壳\QQ自动注入.js` 登录 5099 按 `autoLoadUin` 挑进程：命令行带号直接认，认不出按最早启动逐个试注入、非目标立即卸载，目标在线上后只留它。配置在 `外壳\data\桥接.json`（`autoLoadMode` uin/all/off、`autoLoadUin`、`autoLoadProbe`、改过控制台密码要填 `webuiPassword`）；面板入口在社交 → 通道 → QQ 卡片「默认接入 QQ 号」。换号时同步改 `~/.dsh/qq-bridge.config.json` 的 `selfUin`（否则插件会把新号的消息当别人）；双开不要把主号填成 `autoLoadUin`；试注入会短暂挂上非目标号（2–15 秒）后卸载。
- **首启“装完引擎再启动”必须现算 CLI 入口**：`main.js` 的 `CLI_BUILT` 不能是模块加载时的常量。干净机启动时引擎还不存在，常量会钉在 `apps/cli/lib/bin.js`，装好打包版（`lib/bin.js`）后仍走 pnpm 计划并报 `server exited code=1`。统一用 `cliBuiltNow()` 每次现算。安装器侧：`installer.nsh` 把安装器同目录的 `引擎-*.tar.gz` 拷进 `安装目录\引擎包\`，`findLocalPackage()` 找到后自动装载并删副本。
- **安装版数据在 `%LOCALAPPDATA%\胡闹的工作台`**：引擎与数据分家（`engine-data\.dsh` / `data` / `electron-profile` / `工作区` / `server.log`），⛔ 数据不能放回 `resources\引擎\.dsh` 或 `resources\app\data`——引擎升级 / 应用升级都会整目录替换。`main.js` 在加载本地模块**之前**算好 `SHELL_DATA_DIR` 并写回 `DSH_SHELL_DATA`；外壳模块的 data 常量一律 `process.env.DSH_SHELL_DATA || 原路径`。首启由 `外壳\首启数据.js` 建目录 + 不覆盖地写 `机器配置.json` + 种 `skills`；面板会话由 `工具\首启绑定.mjs` 在引擎就绪 2s 后自愈（缺失才建，共用 `sessionTitle` 的归一组）。
- **插件随包 + 首启种子 profile（2026-11-21 补）**：`extraResources` 把整个 `插件\` 带到 `resources\插件`，并把三个引擎插件落到 `种子数据\.dsh\profiles\web\node_modules`；`cordis.patch.yml` 种子只写三条 `insert`（memory-recall / social-policy / chat-archive），`首启数据.js` 的种子清单含 `profiles`，只补缺不覆盖。`main.js` 的 `PLUGINS_DIR` 按「源码同级 `插件` → `resources\插件`」推导；三个安装工具按 `DSH_HOME` / `工具\..\插件` 推导。⛔ 不要把开发机整份 patch 拷进种子（会把模型 provider 与个人界面偏好带进产品）。`外壳\社交状态.js` 的 home 必须调用时读 env，不能在 `require` 时算死（main 的顶部 require 早于 env 写回）。
- **引擎的 Electron 指纹是白名单**：`node-addon-native-custom-loader` 只认 43.0.0 / 44.0.0 / 44.7.0 / 45.0.0-alpha.6，43.4.0 实测报 `unsupported Electron runtime fingerprint`。⛔ 升 Electron 前先核对引擎白名单；安装包用 `build.electronVersion` 固定，不要只改 devDependency。
- **引擎 token 只在壳内存里（2026-11-17 补）**：2026-11-14 起 `server.log` 里的 `?token=` 被打成 `token=***`（防日志外发泄露）。脚本一律走 `12-源码照搬/工具/引擎token.mjs`：壳 spawn 子进程时注入 `DSH_TOKEN`（env 优先），日志只作兜底。⛔ 新脚本别自己正则翻 `server.log` 取 token —— 必然「换不到 cookie」。手工跑 CLI 时没有 `DSH_TOKEN`，只能在壳里点按钮或先设该环境变量。
- **自检认两套引擎布局**（2026-11-12 已修，勿再按旧记忆判断）：`自检.mjs` 同时探 `引擎/lib/bin.js`（打包版，当前本机）与 `引擎/apps/cli/lib/bin.js`（源码版）；两者都不在、且端口上也没有引擎在跑时才会报「缺引擎」，别当自己改坏。
- **sessionId 是本机数据**：换机器后场景面板必然空白，先跑 `sessions.mjs --check` 再怀疑代码。
- **`main.js` 单文件 260 KB**：改动前先定位到行，避免整文件重排产生巨型 diff。
- **回信路由是硬闸，不是语气**（2026-11-24 补）：`qq_send` 等通道工具是全局注册的，描述还写着「只有调了这个工具消息才会出去」；人格主会话历史里留着早期共用会话的 QQ 消息时，模型会把面板对话当成 QQ 聊天直接 `qq_send`，面板这一轮正文为空（实测「早上好，饭团」被发到 QQ）。`插件\回信路由` 在 `agent/pre-step` 按「通道前缀 > 已登记社交会话 > rpcId > local」判断本轮来源，并用 `tools.guard` 拒绝面板来源回合的通道发送工具；通道来源照常放行。⛔ 不能改成「有 rpcId 就判面板」——微信通道 `_callSession` 走引擎 RPC，投进会话的用户消息也带 rpcId（实测 3 条微信消息都有），会把微信正常回信误拦。QQ 入站不带 rpcId，所以 QQ 会话可以区分「面板手打」；微信 / 飞书会话里手打的消息无法区分，按通道处理。新通道加发送工具时把工具名补进 `SEND_TOOLS` / `SEND_PREFIX`。挂硬闸用 `ctx.inject(['tools'])` 等 `tools` 服务就绪后再 `guard`，⛔ 不要退回「`apply` 里一次 `ctx.get('tools')` 拿不到就放弃」——2026-11-24 实测引擎早载时日志会是 `guard registered:false`。改完 `node 12-源码照搬\工具\回信路由.mjs --apply` + 重启整壳，日志看 `DSH_HOME\logs\reply-router.jsonl`（`origin=panel` + `inject` + 被拦时 `deny`；重启后应有 `guard registered:true`）。安装包种子尚未加这个插件：下次打包要把 `插件\回信路由` 补进 `外壳\package.json` 的 `extraResources` 与 `种子数据\profile-web-cordis.patch.yml`。 
- **关系与情绪默认只调表达**（2026-11-20）：真源 `外壳\data\社交关系.json`（people + config）与 `社交情绪.json`，面板「关系与情绪」四页可看可改；新人初始值 60/60 只用于新建档案，不覆盖已有关系，之后仍按消息/互动/冷落变化；60/60 先落在「普通朋友」（`stageClose=70`），不再一建档就「熟」。主人档案默认 100/100，称呼「胡闹」、身份「主人」，按 `config.ownerAliases` / `ownerSenderIds` 认人，提示词和名单都必须用称呼而不是原显示名「静音胡闹」。三条曲线全在 `config.curves`：熟悉度为饱和上升 + 21 天宽限后 120 天半衰期回落（floor 20，单日 +4）；好感为慢涨快跌（+3 在 60 分只算 +2.1，单日 ±6，14 天宽限后正向 180 天 / 负向 240 天回 0）；情绪为饱和上升（正向 60 / 负向 70、单次 ±8、单日 ±20）+ 反向先抵消 + 90 分钟半衰期，低于 15 回平静。`familiarityAt` / `affinityAt` 是独立结算锚点，不能复用 `stats.lastAt`；模型不能直接写分数。⛔ 不要让好感决定「回不回正事」——被 @ / 被直接问仍必须回；好感再低也不许骂人。插件副本改完要 `node 12-源码照搬\工具\社交策略.mjs --apply` + 重启整壳。
- **情绪联动表（2026-11-20 P2.5）**：`config.moodEffects` 是唯一参数表，9 标签 × 6 字段（字数 / 句数 / emoji / 贴纸 / 语音 / 群接话），面板「规则 → 情绪联动表」可改。微信 `_reply/filterReply` 收文字、裁贴纸、删 emoji，并临时改 `voice-send.json` 的主动概率；QQ 群 `decide/parseReply/enqueueReply` 四项全接；QQ 普通 @/私聊由 `外发闸门` 收字、`QQ能力.shouldVoiceDirect` 收语音；飞书 / DSH 只能提示词 + `moodPlan` 元数据。⛔ 不要绕过 `moodPlan` 在通道里另写一套情绪数字；改完通道要重跑 `测试.mjs` + `未定义检查.mjs`。

## 9. 与文档的关系

- 编号板块是机制说明，本文件是执行约束；两者冲突时以壳的实际行为为准，并同批修正文档。
- 规则升级后按 `doc/迁移报告.md` 的迁移矩阵逐条复核，更新其中的规范基线。
- 规范随仓走：通用正文、界面附录、用户层（个人偏好 / 用户画像）与 13 条铁律在 `12-源码照搬/引擎数据/.dsh/standards/`；工作台不读取桌面端宿主目录，更新时手工复制并跑 `node 12-源码照搬\外壳\scripts\检查内置规范.mjs`。用户层含个人资料，仓库公开前需脱敏。
