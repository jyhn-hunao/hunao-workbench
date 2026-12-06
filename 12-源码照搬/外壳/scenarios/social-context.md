# 社交 · 定位卡

- 场景 id：`social`
- 一句话：**她自己的号在这儿**——QQ / 微信 / 飞书都是她自己在聊、自己在发；这个场景只管通道开关与排障，不替任何人管号。这个场景没有 AI 会话；消息流的来源是「胡闹的大肥鱼」人格场景的会话，QQ / 飞书的回复也由那边生成。QQ 每个私聊/群聊可各自绑一条独立 DSH 会话，避免多聊天串上下文。
- 面板：`外壳\scenarios\social.json` —— **一个「通道」面板收所有平台**（`ch-hub`, `type:"channels"`）：内部 `ch-qq`（`channel:"qq"`，标题行「设置 → QQ」「设置 → QQ 群聊与语音」，动作行「控制台」）、`ch-feishu`、`ch-wechat`（`selfCheck:true`，标题行「设置 → 微信」+ 动作行 启动/停止/自检/发测试）、`ch-bili`（`key:"bilibili"`，只读入站：账号 / 评论待回 / 私信待回 / 自动回；动作行「立即检查」「生活设置」；状态来自 `外壳\bili-inbox.js` 的 `channelStateOf`，数据是 `外壳\data\B站收件.json`，抓取与回复在 `工具\bili-inbox.mjs`；私信读 `session_svr` + `svr_sync`，只自动回主人与 `dmAllow` 名单，其他人只收不回）。每张卡只分七段：头部 → 概览（账号/运行/今日/更新）→ 标签 → 问题 → 动作 → 最近一条 → 详情折叠（默认收起，有红项自动展开一次）；**参数与自检清单不进面板**。**人格表达（回复风格 / 关系与情绪 / 安全闸门 / 聊天档案库）不在这里**，统一在「胡闹的大肥鱼 → 设置」；本场景只留只读「闸门 开/今日拦 N」状态。右侧 `so-msg`「全部消息」是唯一消息总览（人格场景不再有「通道消息」）；SnowLuma 控制台不再占常驻面板（2026-11-25 删掉 `sl-console`），改成最右工具条「控制台」按钮 → `window.openSnowLumaConsole` 网页弹窗（弹窗顶行给 admin / 密码 + 一键复制）。加平台 = 在 `ch-hub.channels` 数组加一项（`key` 写新 key，并在 `外壳\social.js` 的 `channelStates` 里补一条状态来源）。`ch-hub` 标题栏有「收起/展开」。
- 设置弹窗（2026-11-24 起参数统一收口）：QQ「设置 → QQ」= 默认接哪个 QQ 号 + 会话路由（`renderer\qq-channel-settings.js`）；QQ「设置 → QQ 群聊与语音」= 群旁听/随机接话/语音/表情/合成（`renderer\qq-reply-settings.js`）；微信「设置 → 微信」= 账号/群聊/功能/回复/高级（`renderer\wechat-settings.js`）；桥接「设置 → 桥接」= 运行时目录 / node / 端口 / 随壳启动（场景设置弹窗，`scene-cfg:social:bridge`）。面板卡片不再出现任何配置输入框。**跨通道的人格表达**（回复风格 / 关系与情绪 / 安全闸门 / 聊天档案库）在「胡闹的大肥鱼 → 设置」，本场景不重复放入口。
- 桥接控制台：SnowLuma（QQ 个人号协议端）随工作台一起启动、一起退出；入口 = 最右工具条「控制台」按钮（`openSnowLumaConsole`）+ QQ 卡动作行「控制台」，两者都开同一个弹窗：webview 走 `persist:webai-snowluma`（与旧浮动窗共用登录态），弹窗顶行直接给 `admin` 与可复制的控制台密码（优先用本次启动日志抓到的 credentials，退回 `bootstrapPassword`），下一行「自动注入」只写不回显（改过控制台密码就存这里，`webuiPassword`）；关窗即销毁 guest、不留轮询。桥接运行时（目录 / node / 端口 / 随壳启动）在「设置 → 桥接」改（`scene-cfg:social:bridge`，写 `外壳\data\桥接.json`）；换 QQ 号后「设置 → QQ」会提示并给「同步 selfUin」按钮，不用手改 `qq-bridge.config.json`
- 聊天档案库：入口在「胡闹的大肥鱼 → 设置 → 档案」，不再挂在社交「通道」标题行（它归人格/记忆，不归管道）。面板是 **SQLite 库视图**：库规模、存储结构、最近入库、原文查询、按天浏览、记忆表，另有「管理」页（导出 md/json 到 `引擎数据\.dsh\社交档案\导出`、按范围删除前自动备份到 `…\备份` 并记墓碑、按天数保留策略）。不发消息；删掉的时段之后同步也不会再灌回来。
- 记忆：`引擎数据\.dsh\场景记忆\社交\` 只放**通道参数与排障口径**；人格与对话记忆在 `场景记忆\胡闹的大肥鱼\`（`记忆\` 长期、`对话\` 流水）
- 通道：`@xmanrui/dsh-im 5.10.0`（飞书，装在本机 web profile）+ `dsh-onebot-channel 0.15.2`（QQ 个人号，协议端用 SnowLuma 自建、已随壳启停），接法与验证清单见 `插件\社交通道\说明.md` §6.1

## 边界（写代码和写提示词时都按这三条）

1. **通道层不生成内容**：`so-msg` 只读 transcript，不写会话、不建第二个人格。要改人格去 `场景记忆\胡闹的大肥鱼\`。
2. **路由绑定**：`%USERPROFILE%\.dsh\qq-bridge.config.json` 的 `routes.private["<对方QQ>"]` / `routes.group["<群号>"]` 的 `sessionId` 决定消息投给哪个 DSH 会话。入口统一在「⚙ 接入设置 → 会话路由」：显示每条 route 是**独立会话**还是**共用人格主会话**；「接入并建独立会话」会用 `create-session.mjs` 建新会话并写回 route，群号加进去后插件才会监听该群。换人格会话后只同步仍共用主会话的 route；`chatMode=per-chat` 的独立 route 不动。不要手改 id，也不要让多个聊天共用一条会话。
3. **三类必审仍在人格层**：涉及钱、承诺、个人信息的回复，等用户确认再发（口径见人格卡 §〇）。
4. **QQ 群旁听 / 随机接话**：只对已绑定到独立 DSH 群会话的群生效；`外壳\data\QQ群聊\旁听\<群号>.jsonl` 存最近 600 条群上下文。参数在「⚙ 群聊与语音 → 群聊接话」；通道卡只显示「群接话 开/关」标签，以及详情折叠里的已连/未连、已绑定群数、最近跳过原因。随机接话默认关，打开后仍受接话窗口、静默重置、冷却、每分钟上限、群地址保护约束；普通 @ 回复仍由 `dsh-onebot-channel` 处理，二者不抢。
5. **QQ 媒体层**：`外壳\qq-capability.js` 负责群语音转写（DeepSeek ASR）与群随机语音回复。语音合成在「⚙ 群聊与语音 → 语音 / 表情」里选 **Windows SAPI** 或 **BreezeBlue**：Breeze 走 `wav_24000`，再交给现有 pysilk 编 SILK；Key/音色/演绎指令都在同一页配置，Key 只显示末尾四位。配置落 `外壳\data\QQ能力.json`，日志在 `外壳\data\QQ能力\通道.log`。普通 @ / 私聊的语音出站由 `outbound-gate.js` 的 3100 代理在正文成功后补发（`voiceReplyMentions` / `voiceReplyPrivate`，默认关）；群随机由 `qq-group.js` 发，代理用 `x-wb-voice-skip` 跳过，避免两条语音。微信原生语音不重写鲸鲸合成器：同一份 Breeze 配置通过「同步到微信原生语音」写入 `D:\whale-girl\data\settings.json`，鲸鲸自己的 `voice-send.json` 策略决定何时发。

## 还没做的

- 飞书一侧：凭据与白名单还没在「设置 → IM机器人」绑（`so-msg` 通道状态显示 `[warn]` 就是它）。
- `so-msg` 的 `describeConversation`（补渠道 / 群 / 发言人字段）等飞书真通了再补。
