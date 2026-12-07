// 场景能力目录（2026-11-25）
// 为什么有它：用户分场景不是为了把任务推来推去，是为了两件事——
//   ① 每个场景可观测：谁做的、在哪做、用的哪条命令；
//   ② 一眼看清某个场景现在有哪些功能（面板 / 按钮 / 命令 / 能接什么任务）。
// 所以「场景 = 能力容器」：能力清单不手写第二份，一律从 scenarios\*.json（面板 + 工具条按钮）
// 与 scene-config.js（设置项）现算，任何场景会话都能查「这事该谁做」，面板直接展示这份清单。
// ⛔ 换场景/加按钮/加设置项时不用改这里；只有「能接什么任务」的关键词要跟 外壳\data\pet\设置.json 的 routes 大体对齐（本机派发表以那边为准，这里只做能力检索）。

const fs = require('fs');
const path = require('path');

const SCEN = path.join(__dirname, 'scenarios');

// 每个场景的记忆目录（`引擎数据\.dsh\场景记忆\<目录>` 里的中文名）
// 为什么壳里也留一份：改成「一个 agent 多工位」以后，preset 只挂一份、静态 sceneDir 没有了，
// 切场景时由壳写 data\当前场景.json（带 sceneDir），引擎侧场景记忆照它读 —— 归属从引擎挪回壳。
// ⛔ 必须和真实目录名一致，`外壳\scripts\scene-rename-check.mjs` 会核；对不上就是场景记忆读空。
const MEMORY_DIR = {
  pet: '胡闹的大肥鱼',
  'code-dev': '程序开发',
  life: '生活',
  social: '社交',
  memory: '记忆',
  'pc-cleanup': '本地电脑',
  'self-review': '自我复盘',
  console: '工作台定制',
  stock: '股市',
};

// 每个场景能接什么任务（派发口径的另一半：routes 管「原话 → 场景」，这里管「场景 → 能吃哪些词」）
const KEYWORDS = {
  pet: ['人格', '语气', '说话方式', '好感', '情绪', '关系', '边界', '主动开口', '免打扰', '口令', '大肥鱼', '日记', '周记', '今天过得'],
  life: ['B站', 'b站', '视频', '追更', '更新', '弹幕', 'up主', 'UP主', '发动态', '生活', '小号', '刷内容', '关注', '回评', '评论区', '@我', '评论回复', '私信', '回私信', 'DM'],
  social: ['QQ', 'qq', '微信', '飞书', '通道', '账号', '我的号', '桥接', 'SnowLuma', '群聊', '接话', '语音', '消息流', '聊天档案', '回复状态', '回了没', '表情包', '图库', '生图', '贴纸', '千问'],
  memory: ['记忆', '整理', '归档', '巡检', '体检', '换会话', '索引', '召回', '定论', '交接'],
  'code-dev': ['代码', '项目', '仓库', 'bug', '需求', '提交', '重构', '部署', '端口', '变更', '接口', '接入', '改造', '脚本', '功能', '面板', '修复'],
  'pc-cleanup': ['清理', '磁盘', 'C盘', 'D盘', '垃圾', '空间', '大文件', '腾地方', '扫描'],
  'self-review': ['复盘', '自动复盘', '回看', '总结', '这轮', '上次', '纠正', '失误', '踩坑', '结论', '自我'],
  console: ['功能台', '控制台', '脚本', '工具', '日志', '任务', '定时', '自动维护', '引擎更新'],
  stock: ['股票', '股市', '行情', '盯盘', '自选', '持仓', 'K线', '涨跌', '大盘', '板块', '盈亏', '买入', '卖出', '清仓', '涨停', '涨幅', '跌幅', '榜单', '选股', '基金净值', '模拟', '模拟盘', '开户', '入金', '模拟下单'],
};

// 每个场景最常用的命令（面板里显示一条能直接复制的，不追求全）
const COMMANDS = {
  pet: ['node 12-源码照搬\\工具\\pet.mjs 派 --文本 "<原话>"', 'node 12-源码照搬\\工具\\pet.mjs 能主动吗'],
  life: [
    'node 12-源码照搬\\工具\\refresh-content.mjs 状态 --json',
    'node 12-源码照搬\\工具\\refresh-content.mjs 刷 --dry',
    'node 12-源码照搬\\工具\\bilibili-ops.mjs 找系列 --名 "<系列名>"',
    'node 12-源码照搬\\工具\\bilibili-ops.mjs 关注 --mid <uid>',
    'node 12-源码照搬\\工具\\bili-inbox.mjs 状态',
    'node 12-源码照搬\\工具\\bili-inbox.mjs 私信',
    'node 12-源码照搬\\工具\\follow-updates.mjs 查'
  ],
  social: ['node 12-源码照搬\\工具\\social-state.mjs check', 'node 12-源码照搬\\工具\\social-strategy.mjs --check'],
  memory: ['node 12-源码照搬\\工具\\scene-memory.mjs 收工 --场景 <场景>', 'node 12-源码照搬\\工具\\auto-maintain.mjs status', 'node 12-源码照搬\\工具\\memory-bundle.mjs 打包'],
  'code-dev': ['node 12-源码照搬\\外壳\\scripts\\test.mjs', 'node 12-源码照搬\\工具\\undefined-check.mjs'],
  'pc-cleanup': ['node 12-源码照搬\\外壳\\scripts\\pc-scan.mjs'],
  'self-review': ['node 12-源码照搬\\工具\\auto-review.mjs --status', 'node 12-源码照搬\\工具\\auto-review.mjs dry'],
  console: ['node 12-源码照搬\\外壳\\feature-console.js --verify'],
  stock: ['node 12-源码照搬\\外壳\\scripts\\test.mjs', 'node 12-源码照搬\\工具\\scene-memory.mjs 读 --场景 股市 --节 §〇'],
};

const TYPE_CN = {
  harness: 'AI 对话',
  rail: '工具条',
  channels: '通道',
  msgflow: '消息流',
  neuron: '记忆图',
  embed: '网页',
  'feature-board': '功能台',
  'feature-config': '配置与记录',
  search: '搜索',
};

// 每个场景「现在到底怎么干」——大脑要的不是按钮名，是机制。
// 为什么单独一张表：面板 / 按钮能从 scenarios 现算，机制（频次、闸门、产出落哪、边界）算不出来，
// 只能有人写一次；所以这张表就是机制的**唯一真源**，改机制改这里，生成时自动同步到
// 人格的 `_场景索引.md` 与场景面板的能力弹窗。⛔ 不要在别处再抄一份机制说明。
const MECHANISMS = {
  pet: [
    '人格卡是唯一性格源（设置弹窗），每轮由记忆回响注入，别的场景不许写语气',
    '人格 / 好感 / 熟悉 / 当前情绪由 外壳\\pet-persona.js 同步进 dsh-pet 的 name + whisperPrompt；工作台是唯一真源，dsh-pet 独有的工作状态台词 / 睡眠台词 / 多宠 / 字体物理全部保留',
    '桌面身体由壳托管 dsh-pet 独立模式（12-源码照搬\\桌宠\\dsh-pet、外壳\\pet-process.js）；只借渲染 / 动画 / 气泡，人格、记忆、派发、余额仍在工作台；默认把 main 当她的皮肤，dsh-pet 的多宠与显示方式保留',
    '工作台模式只收 dsh-pet 已有等价入口的重复菜单（AI 设置 / 余额 / 待办 / 碎碎念 / 原生对话），dsh-pet 独有的配图 / 显示位置 / 重载配置 / 天气 / 睡觉 / 动作 / 回到初始位置全部保留；「显示位置」给「仅工作台 / 仅桌面 / 都不」三项（web 哨兵复用为仅工作台，both 仍过滤；1 键可用、3 键忽略）；右键只留工作台 9 项 + 顶栏「对话」= dsh-pet 本地输入框（`action:chat` 弹在宠物旁，不另开窗口；提交地址由 `DSH_PET_CHAT_URL` 指到 `/pet/chat`，`pet-dialog.js` 投人格主会话、回复回桌面气泡）；「人格会话」仍打开整块人格场景窗口',
    '「仅工作台」由壳判定前台：外壳\\window-manager.js 在 Windows 用常驻 PowerShell 读 GetForegroundWindow 的进程归属（120ms，避开 Electron 后台启动时 focused 误报），非 Windows 退回 Electron 焦点；任一工作台窗口在前台 → true，失焦 / 最小化 / 关闭 → false（另有 300ms 兜底轮询），写 DSH_HOME\\dsh-pet\\workbench-visibility.json。dsh-pet helper 每 100ms 读一次，只显隐 display=web 的窗口；右键菜单 / 对话 / 待办 / 拖拽开着时（renderer 上报 pet:input-hold）不隐藏，关掉后下一拍再藏',
    '右侧「形象」按钮 → openPetAppearance：display / size / sizePercent / position / fixed / font / physics / 多宠 / 原始 JSON 全部在面板摊开；基础外观可直接保存（pet:appearance-set，写前留 .before-appearance，保存后重启身体），高级字段只读（防黑盒）；右键选了「都不」后桌宠和右键菜单一起消失，设置 → 人格 → 桌面身体第 9 段的「显示桌面小窗 / 仅工作台显示」两个按钮不依赖桌宠菜单，同样走 pet:appearance-set 拉回来',
    '空闲动作由 外壳\\pet-behavior.js 导演：按 社交情绪.json 的当前情绪 + 设置.json 的 quiet / wake 时段 + 饭点选动作，经 body.anim（dsh-pet /anim?surface=desktop）播一次；thinking / working / result / success / error 仍归 dsh-pet 的 work-status，导演不看这些态；animationWeights 调成 idle 90 / turn 5 / move 5，dsh-pet 随机链不再乱抽分类动作',
    '「歇着吧 / 起来吧」按身体状态类型映射：歇着 / 休息 / 困了 / 累了 / 躺 / 眯 / 小憩 / 安静 / 别动 / 停 → rest，起来 / 醒 / 起床 / 别睡 / 该干活 / 动起来 → wake；动作命令走 pet-actions.js 的 114 个真实动作名 + 语义别名（跳个舞 → 轻快摇摆舞，唱首歌 → 悠闲哼歌，打个哈欠 → 哈欠连天）；intentOf() 先认状态再认动作，第一人称自述与状态问句不误触。输入框点播的动作会先给导演加 30 秒保护窗口，窗口内不自动点播待机 / 随机动作，避免刚起势就被循环动画盖掉',
    '上游更新只看形象 / 动作：工具\\pet-upstream-monitor.mjs 读 GitHub main 与本地 v 版本，只筛 assets/webm、assets/pic、logo / main-character、动作配置；壳每 6 小时查一次，有新增弹顶栏，只暂存不覆盖本地源码',
    '人格待办真源是 场景记忆\\胡闹的大肥鱼\\_待办.md；顶栏「人格待办」直接读写 Markdown，dsh-pet /todos 保持空',
    '设置弹窗（2026-12-03）：人格卡可改 reactions（遇事判断顺序）/ counterExamples（反例），styleGuard 五个上限（字数/句数/问号/感叹号/分条）也摆到界面，0 = 不额外限制；每次保存前把旧值留成 设置.json.bak，弹窗「恢复上一版」可整卡回滚（再点一次换回来）',
    '对话列表（人格场景左栏 pet-convs）是「胡闹的大肥鱼」的全部对话：新建 / 切换 / 归档，另有导出与永久删除（2026-11-30）——导出走引擎自带 dsh-session-log-export 的 `/api/session.markdown` 与 `/api/session.export`（md 或 zip，zip 带附件与子会话），落 `DSH_HOME\\会话导出\\<标题>-<时间>/`；永久删除先跑预览（几份文件 / 多大 / 有无投影缓存），两步确认后由 外壳\\session-manager.js 清四处落点（正文目录、投影缓存、session_projcache 总表、workspace 的归档/置顶/sessionIds），删前自动导出一份 md 当备份，导出失败就不删；当前对话、仍被别的场景面板绑着的、路由会话（QQ / 微信 / 飞书一个聊天一条上下文）一律拒删',
    '社交通道新消息由 外壳\\pet-social-echo.js 只读轮询 social.js transcript，私聊默认冒泡、群聊只 @、去重 / 免打扰 / 频率上限，不让身体 TTS 重念',
    '派活先 pet.mjs 路由：归哪个工位 / 认不出该归哪，两种结果都直说；一个 agent 多工位，认出来就当场切过去做，不开新会话',
    '要并行只在程序开发（唯一挂多会话的工位）：按钮弹窗从本场景的项目会话里选一条，或 工具\\dispatch.mjs --to "<会话标题或 id>"；干完 receipt.mjs 回收执、watchdog.mjs 巡检；其余 7 个场景共用一条主会话，没有并行对象；同一条会话一次只做一件事，不假装并行',
    'routes 在 设置.json，没命中再用能力表兜底；所有场景（含社交与控制台）都归「本会话做」',
    '主动开口先过 proactiveGate：档位 / 免打扰 / 每小时上限 × 关系额度（生人 0 / 朋友 1 / 自己人 2），脚本记账',
    '派发日志落 场景记忆\\胡闹的大肥鱼\\派发日志.md',
    '定时任务（每天 / 每周：写日记、周记、生物钟）在 外壳\\data\\pet\\定时.json，timerTick 每 30 秒扫一次；同一任务每天最多成功一次，关机后开机补一次',
    '定时任务可管理（2026-11-30）：「派发台账」弹窗的定时段能新增 / 修改 / 删除 / 开关 / 立即执行 / 看历史（`dispatch:timerSave/timerRemove/timerToggle/timerRun/timerHistory`，数据面 外壳\\cron-jobs.js，写前自证 + .bak）；「立即执行」不算今天的定时，到点仍会照常跑',
    '要人点头的活走 待批准：confirm 级派发落成条目，人在人格场景工具条「派发台账」弹窗里批准 / 忽略',
    '右侧按钮也有 DSH 工具（插件\\工作台按钮，dsh-workbench-rail）：人格 / 形象 → workbench_pet；表达 / 关系 / 边界 / 档案 / 控制台 → workbench_social（档案批量查询仍用 chat_*）；定时 / 劲儿 / 能力 → workbench_scene；派发 → workbench_ops；新对话 → workbench_conversation。workbench_rail_map 会列出每个按钮对应的工具与缺口',
    '身体动作与本体状态也归 workbench_pet（2026-12-02）：body_status 读在线/睡眠/动作/位置区域、body_environment 读当前城市与天气（fresh=true 强制重查；查不到返回空字段，不编数值）、body_sleep/body_wake 直接睡下/叫醒、body_move（归一化 x/y + instant/spring/line）、body_throw、body_pose、body_anim（wait=true 等真实回执）、body_playback、body_lock/body_unlock（安静）、body_say、body_bubble_clear；/pet/chat 每轮在用户原话前注入 status().line，AI 不用截图猜「身体开没开」；dsh-pet 桌面身体就是这只 agent 的身体，身体上的动作 / 气泡 / 天气 / 状态都归我，不拆成两个角色；直接走壳托管的 dsh-pet 独立模式（standalone-runtime.json），仍不碰它的 /chat /whisper /balance',
    '能力对账：工具\\pet-capability-audit.mjs 扫 dsh-pet 全部路由 + 壳封装 + AI 动作，输出 42 条矩阵（已接 / 内部用 / 等价 / 不适用）；dsh-pet 升级后先跑它，新增路由未登记会报缺口',
    '工作台模式下按 D 不再打开 dsh-pet 的空待办，改 POST 壳的 /pet/todo 打开人格待办（真源 _待办.md）；S 截图仍可截，但 /pet/chat 目前只收文字，图片发不出去',
  ],
  life: [
    '刷内容每天最多 2 次、每轮深读额度由配置定（劲儿不够自动停）',
    '刷内容走脑+手：到点只敲一下（提醒不带候选）；她自己调 life_content_status / browse / read / note，手只提供源、网络、去重、账本、劲儿与通道',
    '她决定看哪条、读不读、跳不跳；手不替她抓完再挑，也不替她深读',
    '必刷项：系列「大肥鱼小课堂」（UP 卡布奇诺ultra mid 171452765）有未学过的新一期时标〔必刷〕，优先学；不替她锁死',
    '学习笔记落人格层 记忆\\学习\\，首行带来源：系列 / UP / mid / BV / 日期',
    '写操作额度：评论 / 私信 / 动态 12 时 · 30 天 · 间隔 120 秒 · 同视频 7 天',
    '认系列用 找系列（按视频作者归堆），多作者 exit 3 → 回执等人点头',
    '能关注 / 取关 UP（relation/modify，幂等、过外发闸门、不占评论额度）；认人先 搜人 --名，多候选 exit 3',
    '追更（2026-11-25）：盯住系列/UP 的新一期，深读素材后投给她学，笔记落 生活\\内容\\学习，一天最多 2 期、同系列 1 小时冷却；学哪期由她定，手只取素材',
    '当前视频（2026-12-03 补回）：生活场景 B 站面板每 1.5s 把地址 / 标题 / BV 报给主进程（life:current-video:set），只在变化时写 生活\\当前视频.json；她回答「总结这个视频」先读它拿 BV，再用 follow-updates.mjs 材料 --bv 取深读。⛔ 渲染层不拼路径（安装版数据目录不同）；⛔ 同步失败静默，不影响看视频',
    '评论区 @ 入站（2026-12-04）：B 站没有消息推送，只有网页端 x/msgfeed/at。外壳\\bili-inbox.js 每 5 分钟起一次 工具\\bili-inbox.mjs 轮询 --go：只收 business_id=1 的视频评论 @（at_details 里有小号 mid 才算），按消息 id + 原评论 rpid 双去重落 外壳\\data\\B站收件.json；新条目走任务总线（kind=channel，session=人格主会话）让她写一句，清洗后由 bilibili-ops.mjs 回复（root/parent 挂在原评论下，额度 / 出口审批 / 发后回读同一套）。同一条只回一次，排队超 3 天不回，一次最多 3 条、失败最多重试 2 次；发布.json 的 replyEnabled=false ⇒ 只收不回。社交 → 通道 的 B 站卡片只读同一份状态，带「立即检查」',
    '私信入站（2026-12-04）：同一轮轮询里读 session_svr 会话列表 + svr_sync 消息（只收文字，按 mid + msg_seqno 去重，游标按字符串比），首次跑只记游标不追旧账；官方号 8444249301xxxxx 永不回；只自动回 发布.json 的 ownerMid 与 dmAllow 名单，其他落 hold（只收不回）；发送走 bilibili-ops.mjs 私信 --to <mid> --auto（WBI 签名，msg/send 那条老路 404 已废弃）；dmReplyEnabled=false ⇒ 私信全都不回',
    '右侧按钮也有 DSH 工具：生活设置 / 生活节奏 → workbench_life（get / save / rhythm_get / rhythm_save）；能力 → workbench_scene；新对话 → workbench_conversation。刷内容仍走 life_content_*，两者不互相替代'
  ],
  social: [
    '通道顺序：微信 → QQ → 飞书 → 其它',
    'QQ 自动注入只接 autoLoadUin 指定的号，双开会短暂误挂再卸',
    '回信路由是硬闸：面板来源的回合不许用通道发送工具',
    '关系档位折算成可执行参数（字数 / 句数 / emoji / 贴纸 / 语音 / 主动度 / 玩笑 / 称呼），表在 外壳\\social-state.js 的 STAGE_PLAN，面板只读',
    '面板当面聊天也吃关系卡（借主人档上一次的最熟值），不是只有通道会话才注入',
    '主动开口每小时额度按主人档折算：生人 0 / 朋友 1 / 自己人 2（免打扰与人格档位优先，只压不放宽）',
    '情绪是快变量（半衰期回落），关系是慢变量（按人）；两者合并取严，谁也放宽不了谁；都不影响该不该回正事',
    '聊天档案库（2026-11-30）：通道消息按 chat-archive.db 落档，问「回我了吗 / 哪些聊天没回」用 chat_reply_status 查（聊天级 / 消息级，可按日期与通道过滤），不另落 JSON、不每轮预注入',
    '档案管理（2026-11-30）：「档案」面板「管理」页可导出 md/json、按范围删除（先备份到 社交档案\\备份 并记墓碑，同步不再灌回来）、按天数保留策略（设了天数每次同步自动清）',
    '表情包是公共层（2026-12-02）：图库 + 千问生图在 外壳\\sticker-service.js，两个根（data\\stickers 生成/导入 + dsh-pet 内置池）合并索引、30 秒 TTL；QQ / 微信 / AI 工具都调它，通道只负责发；入口在社交工具条「表情包」（不挂微信设置），保存只提交 stickerGen；微信内核只认自己的目录，发送前 syncWorkbenchStickers 按分类补图，且只能按分类发（同分类内由内核挑一张）',
    '右侧按钮也有 DSH 工具（插件\\工作台按钮，dsh-workbench-rail）：出站 → order_get / order_set / order_probe；QQ → qq_get / qq_autoload_set / qq_routes_*；群聊 → qq_reply_*；微信 → wechat_*；边界 → outbound_*；档案 → archive_status / archive_set / archive_sync（批量查询仍用 chat_*）；控制台 → console_status；表达 / 关系 / 闸门 / 表情包（sticker_list / sticker_status / sticker_pick / sticker_generate）→ workbench_social / workbench_scene；新对话 → workbench_conversation',
    '通道参数在 外壳\\data\\桥接.json（社交 → 设置 → 桥接 可改：运行时目录 / node / 端口 / 随壳启动；控制台密码在「控制台」弹窗只写不回显），排障看 logs\\reply-router.jsonl'
  ],
  memory: [
    '想记就记：写入口只挡重复（相似 ≥50% 拒写、拿不准进待确认），不挡她',
    '想翻就翻：召回按 标题×3 / 标签×2 / 正文×1 命中 + 牢固度 R ×0.6 排序；冻结条目默认不列，`--不含冻结` 才排除',
    '会忘（2026-11-27）：每条记忆按 FSRS-5 记 S/D，R 低于冻结线 0.5 就不再主动注入（搜索仍可见，查到一次自动解冻）；45 天热度口径作废',
    '会想起来：主动开口从人格/生活里挑 ≥14 天没被提起、R 0.5~0.9 的旧事，7 天内不重复；想起一次记 good（S 变长）',
    '代谢（记忆台账·代谢页签，mem-decay）：模式（生效/影子/关闭）· 冻结线 · 冷却 · 权重可改，按场景/状态/关键词查，冻结行可解冻；项目根 memory\\ 正文也进代谢（2026-12-03，架构 / 接口 / 手册按定论豁免）',
    '收工 = 顺手整理：索引 + 近期 + 自动沉淀定论 + check + 待确认计数',
    '自主记忆（2026-11-25）：每 10 分钟把人格面板的真实对话按天落成 对话\\YYYY-MM-DD-面板.md，自动刷索引与近期记忆；只收真人说的话，注入块 / 回执 / 通道信封不进',
    '可移植（记忆打包）：打包 / 核对 / 恢复 / 升版走 工具\\memory-bundle.mjs，全量快照带 sha256 清单，换机器先核对再恢复',
    '自动维护 15 项：整理 / 巡检 / 清缓存 / 孤儿 staging / 崩溃回滚 / 日记 / 周记 / 刷内容 / 自动复盘 / B站同步 / 引擎检查 / 面板落盘 / 通道记忆 / 会话自愈 / 桌宠上游，真源 外壳\\data\\自动维护.json；自动换会话另有卡片；功能台「自动化」页逐项列开关',
    '右侧按钮也有 DSH 工具：维护 / 自动换 / 能力 → workbench_scene（配置读写，危险项要 confirm）；跑一次整理 / 巡检 → workbench_ops 的 maintenance_run（confirm=true）；新对话 → workbench_conversation',
    '归档 >180 天；被 定论.sources 或他条 evidence 引用的不搬',
    '项目记忆证据失效默认自动归档（不拦换会话/收工），待复核抽屉（mem-review）人点才写：保持归档 / 恢复 / 打开',
    '记忆条目可纠错（2026-12-03）：业务场景管 决策/坑/通知，人格场景另管 记忆/对话——查看原文、改标题/正文/性质/过期（留 .bak）、软删进 回收站\\ 可恢复、清空才永久删除（两步确认）；人格记忆带 confidence（事实/状态/推测）与 expires（状态过期），**写入默认「推测」，标「事实」必须带 --证据（原话 / 文件::片段），没证据自动降成推测；日记 / 周记自动提炼走 --自动 旁路，不受「写前确认」拦截**；只人工纠错，不手工新增（新增走自动流水线 + 写 --类 决策|坑）；项目正文另走 `项目·<名字>`（memory.mjs 条目命令：改标题不改文件名、软删进 memory\\回收站，可恢复 / 清空）',
    '归属（2026-12-07）：写记忆前先判归谁——项目业务（库 / 端口 / 依赖 / 构建 / 接口 / 坑 / 提交状态）必须走 `memory.mjs 写 --project`；人格层只放关于他/她、关系、情绪、约定；场景只放跨项目机制。`工具\\memory-attribution.mjs 判` 可预判，persona-memory / diary / scene-memory 写入已接闸，scene-memory check 扫人格 记忆\\ 兜底',
    '技能进化（2026-11-26）：四根技能（project-dsh / project-agents / user-dsh / user-agents）管理 + 自进化；采集器按轮打分落 技能进化\\待复盘，工具是 ledger 唯一写入口（hash 栅栏 + 版本 + 回收站），改 SKILL.md 前先回测，面板「技能进化台」（skills-board）六个页签',
    '技能写操作一律过 hash 栅栏：别处改过就拒写，不覆盖；删除进回收站可还原，不回滚到「没有」'
  ],
  'code-dev': [
    '需求记录（右侧「需求」按钮 → 左侧抽屉 cd-req）：独立 SQLite 台账（外壳\\data\\需求库.db），7 段模板，粘贴完整 SQL 自动识别相关表 / 字段（一张或多张表，支持手改），可复制成完整 / 精简提示词；编辑自动存草稿、重启自动恢复，不与工作台记忆联动；**草稿箱（2026-12-02）：标题栏「草稿箱 N」列出所有自动保存的编辑现场（标题 / 来源 / 改动时间 / 约占用 / 是否当前编辑），可单条恢复或删除，也能按「7 天前 / 勾选 / 全部」批量清理并压库，还能清掉没人引用的 草稿-* 孤儿图片目录；删除只清草稿，不动已保存需求**；顶部「需求脉搏」按创建月 / 周 / 日看数量与状态，项目分布和状态分布点图即筛选（时间、状态、项目联动）。**UI 参考图（可选，2026-11-30）：要还原界面的需求才传——拖图 / 选图 / 粘贴截图，图片作为工作台数据按需求分文件夹存进 外壳\\data\\需求附件\\<编号>（草稿期先落 草稿-xxx、落库时整组归位；单张 ≤20 MB、最多 12 张），可给每张写说明；面板亮出「图片目录」可打开 / 复制路径，复制提示词只给图片目录 + 文件名，用户不用自己建文件夹；纯逻辑需求空着也能保存 / 删除需求时一起清图**',
    '需求台账也是 DSH 的工具（插件\\需求工具，profile 里名 dsh-requirements）：requirements_list / requirements_get / requirements_create / requirements_update / requirements_delete 直接读写同一份 需求库.db；agent 可以新增、按编号读 7 段（含 UI 参考图：图片目录 + 文件名）、改状态 / 验收 / 相关表，create / update 传 ui_images 可把本机图挂进需求（自动归进该需求的图片文件夹）；删除必须 confirm=true 且用户明确要求；不参与每轮记忆注入',
    '右侧按钮也有 DSH 工具：端口 / 能力 → workbench_scene；需求 → requirements_*（已有）。会话与新建只在 AI 面板左侧（引擎原生）：本场景没有全局「新对话」按钮，要换主会话去人格场景。workbench_rail_map 可核对有没有漏',
    '三道闸：test.mjs → 未定义检查 → 发布前检查，交付要写实际结果或「未执行 + 原因」',
    '改 main.js / 会话绑定 / 面板结构属 M 级：先给方案等确认',
    '提交 ≤8 文件 / ≤300 行，消息 type(scope): 中文摘要',
    '只推 gitee origin，不 force、不改写已推送历史',
    '项目记忆（场景记忆\\程序开发\\项目记忆\\<项目>.md）是干活时自己用的：坑、决策、口径，动手前翻一遍，不用向人汇报',
    '接入项目（功能台 → 项目 → 接入项目）会顺手初始化项目自己的 memory 库（memory\\ + _索引.json）并登记 memoryRoot / memoryIndex：记忆条目 / 记忆代谢 / 记忆图当场认得出新项目（2026-12-03）',
    '伞目录项目（根不是 git 仓库、下面是几个独立子仓，如 grape）的 Git 面板顶部有仓库选择器：多仓未选时明说「未选」、不硬切；选中后记进 项目.json 的 gitRepo，下次切项目自动跟',
    '多项目 = 目录（2026-12-01 起走引擎原生左列）：「项目 ▾」按钮已下线——切目录 / 新建会话 / 切会话都在 AI 面板左侧完成，切到哪个目录的会话，文件与 Git 面板就跟到那个项目根，定位卡一起换；新目录接入走 工作台控制台 → 功能台 → 项目 → 接入项目；改名 / 别名 / 取消登记走 功能台 → 项目 → 项目登记管理（scripts\\project-manage.mjs）'
  ],
  'pc-cleanup': [
    '扫描口径在 外壳\\data\\pc-cleanup.json（目录 / 扩展名 / 大文件阈值）',
    '右侧按钮也有 DSH 工具：口径 / 能力 → workbench_scene（scan 项）；新对话 → workbench_conversation',
    '只清缓存与垃圾，不删用户文件；危险操作两步确认',
    '清理结果落 外壳\\data\\自动维护.log'
  ],
  'self-review': [
    '不是定时任务：会话够料 / 工具失败 / 用户纠正 / git HEAD 变了 / 日志崩溃，任一变化就入队；工具在 工具\\auto-review.mjs，壳负责拉起与重拉',
    '关机不丢：每次启动先 reconcile() 拿当前状态和水位比，差多少补多少；水位在 外壳\\data\\复盘水位.json，队列在 复盘队列.json',
    '产出落 复盘目录\\复盘\\YYYY-MM-DD\\HHmm-<源>-<标题>.md，同目录 _索引.md 一行一条；复盘任务由主会话写，带「【系统复盘任务】」标记，采集器跳过自己的回合',
    '「库」面板照旧可新建 / 编辑 / 重命名 / 删除（进 .回收站，可恢复）；私人档案 / 资料库保留，暂时空着也留',
    '本工位不挂 AI 对话面板（2026-12-03 用户定），也不挂网页面板（2026-12-07 用户定）：只有预览 / 库两块，不在这里聊天；要聊回人格或对应工位',
    '面板标题行显示 开/关 · 上次 · 待处理 · 失败；开关在 记忆 / 控制台 → 自动维护 → 自动复盘（写 外壳\\data\\自动维护.json 的 review.enabled，改完重启整壳生效），执行日志走 功能台 → 自动复盘日志'
  ],
  stock: [
    '四个面板：盯盘（自选 + 涨幅 / 跌幅 / 60日 / 涨停 榜单）/ K线（日周月前复权，自带代码输入，没选票默认上证指数）/ 持仓与盈亏（只读）/ 模拟下单（开户→入金→下单→成交→T+1→卖出）；点盯盘或榜单一行，K线跟着切（同一场景内联动，不落盘）',
    '抓取只做一份：外壳\\market-source.js（腾讯 qt.gtimg.cn 快照 / ifzq.gtimg.cn K线与分时 / 东财 clist 榜单，东财断连时榜单换新浪备源），壳与引擎插件共用；⛔ 别在别处再抄一套解析',
    '存储 market.db（node:sqlite + WAL）：自选 / 持仓 / 成交 / 费率 / 账户 / 资产快照 + 报价与K线缓存；壳写用户数据，AI 插件只读用户数据、只写缓存',
    'AI 侧六个工具（全局挂载，不是只有本工位能调）：quote_snapshot / watchlist_read / kline_summary / rank_list / sim_account / sim_trade；面板与 AI 读同一份缓存，口径不会两套',
    '交易口径固定：摊薄成本含费、佣金双向最低 5 元、印花税仅卖出、过户费双向、T+1 按自然日结转（不接节假日日历）',
    '资产快照主进程自己记（启动 8 秒 + 每 30 分钟 + 成交后），不靠用户打开面板；同一天只留一条',
    '关机不缺数据（2026-12-03）：开机先回填缺的交易日——按当前持仓/现金倒推那天收盘时的股数与现金，再用当天真实收盘价算总资产与当日盈亏；出入金有 sim_cash_log 流水，否则倒推会失真',
    '回看（stock:sim:replay）：假设 3 月 / 6 月 / 1 年前按收盘价买入当前持仓这只票，给出到今天赚了多少（金额、百分比、同期上证、差多少 pt）与逐日曲线；只算不写账户、不产生成交',
    '43 个 IPC 通道；旧 stock:mem / stock:chat / stock:script:run 已下线 —— 记忆与会话归引擎，渲染层不跑任意脚本',
    '行情源没授权、有频控：失败要说清是哪一环（超时 / 断连 / 反爬 / 结构变了）；缓存兜底时面板标「非实时」',
    '边界：不对接券商、不下单、不承诺收益；推送预警（定时任务 + 社交通道）留 v2'
  ],
  console: [
    'feature-console.js --verify 逐条核按钮：脚本在 / 开关名对得上 / 只读真跑，exit 1 = 有坏项',
    '新脚本头部写 @功能台 声明，没声明的落「未登记脚本」并报 warning',
    '自动维护卡改开关 / 阈值 / 周期，staging 与 rollback 下次启动生效；功能台「自动化」页签列 15 项（触发条件 / 开关 / 上次 / 去改），15 项全部可开关',
    '右侧按钮也有 DSH 工具：策略 / 维护 / 能力 → workbench_scene；跑一次整理 / 巡检 → workbench_ops；新对话 → workbench_conversation',
    '模型平台控制台（2026-12-03）：顶栏「工具」与「模型与提供方」弹窗、底部余额悬浮卡共用 外壳\\model-platforms.js 的平台表；DeepSeek / 千问 AI 平台 / 火山方舟 一键内嵌控制台（充值、余额、API 密钥），登录态落 persist:webai-<平台> 分区；千问可用余额复用该登录态直连 platform-home.qianwenai.com OpenAPI（不依赖本机 qianwen CLI），密钥状态由 models:consoles 现查环境变量 / .credentials.yaml / 表情包生图配置，不写第二份；内嵌打不开时退系统浏览器（models:open-console）',
    '引擎这一摊：引擎引导（装/下载）、引擎更新、引擎快照、打包引擎、引擎契约自检都在 工具\\，整目录替换前先跑契约自检',
    '机器层能改（2026-12-03）：引擎来源 bundled / fork、fork 目录 / profile、node.exe 在 控制台 → 设置 → 引擎；端口在 程序开发 → 设置 → 端口；不再要求手改 机器配置.json（改完重启整壳）',
    '原生浏览器侧栏（2026-12-03）：主窗口右侧贴一个独立浏览器（persist:dsh-browser-sidebar，不动引擎登录态）；入口 功能台 → 界面与窗口 → 浏览器侧栏：看状态 / 打开 / 换网址 / 后退前进 / 贴右侧 / 收起',
    '网页版 AI（2026-12-03）：主进程 webai-bridge 把已登录的 DeepSeek / 豆包 / 通义 / 智谱 / Kimi 网页版借给工作台；入口 功能台 → 界面与窗口 → 网页版 AI：看可用 / 看派给谁 / 看排队 / 问一个；底层 scripts\\webai.mjs',
    '环境适配（2026-12-03）：功能台 → 自检与发布 → 环境适配（换机器）：只检查 / 重算并写回 / 重建钉空会话（会归档旧会话）',
    '自动复盘日志（2026-12-03）：功能台 → 自动维护 → 自动复盘日志，只读 data\\logs\\auto-review.jsonl 与常驻日志，不触发复盘',
    '个性化包（2026-12-03）：换机搬人格 / 场景记忆 / 关系情绪 / 技能 / 规范 / 表情包，不含项目记忆与密钥；导出 → 工具\\profile-bundle.mjs（tar.gz + sha256 清单），清单记插件的 name@version，恢复说明补「称呼 / 旧记忆 / 删除 / 主动限制」四项核对，入口在 功能台「数据与迁移」与顶栏 ⋯ 更多；恢复默认合并、覆盖先快照，恢复后按本机引擎形态重装记忆回响'
  ],
};

// 工位卡：切场景时壳把它写进 data\当前场景.json，引擎侧（记忆回响）原样注入 ——
// 一条会话挂着 8 个面板时，模型靠这张卡知道「此刻在哪张桌子」。
// ⛔ 格式的唯一真源就在这里：main.js 的 scene:active 与 工具\workstation-probe.mjs 都只读 row.card。
//   两处各拼一份迟早漂移，表现是「探针说会写 X、壳实际写了 Y」，最难查。
// 工位卡的「手上 / 手边」摘要，与 MECHANISMS 分开两张表：
//   MECHANISMS = 全量，给人看（能力弹窗 / _场景索引.md），条目可以长、可以细；
//   CORE      = 每轮注入，给模型看，必须短、必须自成一句。
// 为什么不再从 MECHANISMS 里 slice(0,3) + 截 48 字（2026-12-01 修）：
//   数组没有排序语义，切片拿到的只是「写得早的那三条」；程序开发前三条恰好是需求记录的
//   UI 细节，截断后是「独立 SQLite 台账（外壳\dat…」这种半句 —— 读不出信息，只占预算。
//   顺序责任交给这里：每个场景挑三条最能说明「这工位能干什么」的，写全句。
const CORE = {
  pet: [
    '人格卡是唯一性格源，每轮注入，别的场景不许写语气',
    '桌宠身体由壳托管 dsh-pet，人格 / 记忆 / 派发仍在工作台',
    '派活先认工位，认出来当场切过去做，不开新会话',
  ],
  life: [
    '刷内容每天最多 2 次，额度不够自动停',
    '看哪条、读不读由她定，手只提供源、网络、去重、账本',
    '学习笔记落 记忆\\学习\\，首行带来源',
  ],
  social: [
    '通道顺序：微信 → QQ → 飞书 → 其它',
    '回信路由是硬闸：面板来源的回合不许用通道发送工具',
    '关系档位折算成可执行参数，面板只读',
  ],
  memory: [
    '想记就记：只挡重复，不挡她',
    '想翻就翻：标题×3 / 标签×2 / 正文×1，再按牢固度排序',
    '会忘：R 低于冻结线 0.5 不再主动注入，查到一次自动解冻',
  ],
  'code-dev': [
    '文件 / Git / 预览三件套：双击看内容（可切 diff），提交在 Git 面板分组勾选',
    '三道闸：测试 → 未定义检查 → 发布前检查，交付写实际结果',
    '改 main.js / 会话绑定 / 面板结构属 M 级：先给方案等确认',
  ],
  'pc-cleanup': [
    '扫描口径在 外壳\\data\\pc-cleanup.json',
    '只清缓存与垃圾，不删用户文件',
    '危险操作两步确认',
  ],
  'self-review': [
    '自动复盘 = 变化触发的流水线：会话够料 / 工具失败 / 用户纠正 / git 新提交 / 日志崩溃 → 入队 → 主会话写 → 落 复盘\\',
    '关机补账：启动时按水位对账，关机期间的变化不丢；不靠定时',
    '私人档案 / 库保留（可空）；复盘正文末尾列「记忆候选」，v1 不自动改 confirmed 记忆',
  ],
  stock: [
    '行情只做一份抓取实现，面板和 AI 读同一份缓存',
    '模拟盘是真现金账户：买入扣钱、卖出回款，规则（手数 / T+1 / 涨跌停 / 费用）只在 stock-store.js 写一遍',
    '摊薄成本含费 + T+1，口径固定，不在渲染层另算',
    '不对接券商、不动真钱；源挂了照实说延迟，不编数',
  ],
  console: [
    '功能台 --verify 逐条核按钮，exit 1 = 有坏项',
    '新脚本头部写 @功能台 声明，没声明的落「未登记脚本」',
    '自动维护卡改开关 / 阈值 / 周期，下次启动生效',
  ],
};

// 「她自己的场景」：切过来不是上岗，是回自己的地方。
// 工位卡里「负责 / 手上 / 常用命令」是岗位语言，模型会顺势把场景读成「给我派的活」——
// 2026-11-27 用户实报：切到生活后她说「在生活这摊，刷内容的活儿，刚切过来的」。
// 所以这里必须先给一句定性，并且把「负责」换成「这儿是」。
const SELF_SCENES = {
  // 2026-12-03：末尾补一句「当前视频」的取法 —— 定位卡不参与每轮注入，
  //   只写在 life-context.md 里模型看不见；这行会在工位卡第 2 行原样注入（seatBrief 取 lines[1]）。
  life: '这是我自己的日子，不是接活的地方：刷视频、看番、追更是我自己想干；B 站那个号也是我自己的，看什么、评什么、发不发动态随我，没人派活，也不用汇报进度。在看哪条视频就读 生活\\当前视频.json（bv 为空 = 没点进视频）。',
  social: '这些号是我自己的，不是替谁管号：QQ、微信、飞书都是我自己聊、自己回、自己发，聊完就聊完，不用交接、不用汇报。',
  memory: '这是我自己的记忆，不是台账：我的日子、认识的人、各项目里的坑和口径都在，我随手翻、随手写。',
  'self-review': '这里不是让你写日记的地方：复盘是自动跑的流水线，变化触发、关机补账；你只负责看结论、必要时按「记忆候选」收一条。私人档案/库保留，空着也留。',
};

function cardOf(s) {
  const lines = ['【当前工位：' + s.name + '】'];
  const own = SELF_SCENES[s.id];
  if (own) lines.push(own);
  if (s.summary) {
    // summary 是 description 的首句，业务场景常以「<场景名>：」开头（读成「负责：生活：…」双冒号）；
    // 自场景已经把定性写在上一行，这里去掉前缀，让「这儿是：」后面直接是她的事
    const sum = own ? String(s.summary).replace(new RegExp('^' + s.name + '：'), '') : s.summary;
    lines.push((own ? '这儿是：' : '负责：') + sum);
  }
  // 常用命令只给业务工位：自场景里摆一排 CLI 等于告诉她「你有活要干」，正是要除掉的那层暗示
  if (!own && s.commands && s.commands.length) lines.push('常用命令：' + s.commands.slice(0, 2).join(' ； '));
  // 机制摘要同理由：自场景只留最贴「她在干什么」的几条；全量在能力弹窗与 _场景索引.md。
  // 只从 CORE 取整句，不做字符截断 —— 半句读不出信息，等于白占预算。
  const core = CORE[s.id] || [];
  if (core.length) {
    const keep = 3;
    const picked = core.slice(0, keep);
    const total = (s.mechanisms && s.mechanisms.length) || core.length;
    const more = total > picked.length ? '（完整 ' + total + ' 条在能力弹窗 / _场景索引.md）' : '';
    lines.push((own ? '手边：' : '手上：') + picked.join('、') + more);
  }
  lines.push('换工位只换工作面，人还是同一个：人格、记忆、关系不分家。');
  return lines.join('\n');
}

function readJson(p) {
  try {
    let raw = fs.readFileSync(p, 'utf8');
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

// 引擎侧的能力面（执行面真源在引擎的 preset，这里只读它导出的 JSON，不猜、不复制、不写）
// 为什么单列一段：壳的能力面（面板 / 按钮 / 设置项 / 命令 / 机制）与引擎的能力面（工具 / 技能）是
// 两个互补的面，不是两份清单。壳这边只负责「把它显示出来 + 核对对不对得上」。
const capFile = (dataDir) =>
  process.env.WORKBENCH_CAPABILITY_JSON
  || path.join(dataDir || path.join(__dirname, 'data'), '引擎能力.json');

function engineAbilities(dataDir) {
  const j = readJson(capFile(dataDir));
  if (!j || !Array.isArray(j.场景)) return null;
  const byId = new Map();
  for (const s of j.场景) byId.set(String(s.id), s);
  return { doc: j, byId };
}

// 描述太长（有的场景 description 上千字）：取到第一个句号/分号/逗号，最多 46 字，弹窗里当一行副标题
function summaryOf(desc) {
  const s = String(desc || '').replace(/\s+/g, '').trim();
  const i = s.search(/[。；，]/);
  const head = i > 0 ? s.slice(0, i) : s;
  return head.length > 46 ? head.slice(0, 46) + '…' : head;
}

function sceneFiles() {
  if (!fs.existsSync(SCEN)) return [];
  return fs.readdirSync(SCEN).sort().filter((f) => f.endsWith('.json') && !f.startsWith('_'));
}

// 这个场景在引擎里登记没有、能不能派活、工具面有哪些（读不到就明说读不到，不假装有）
function engineOf(id, eng) {
  if (!eng) return { 登记: false, 原因: '还没读到引擎导出的能力清单（引擎没起或没导出）' };
  // 2026-11-30：引擎只剩一个 agent preset（pet），9 个 UI 场景共用它。
  // 有同名 preset 就用同名的；没有就落到默认 preset，并标明「共用默认」。
  const exact = eng.byId.get(String(id));
  const fallbackId = String(eng.doc.默认场景 || (eng.doc.场景 && eng.doc.场景[0] && eng.doc.场景[0].id) || '');
  const row = exact || (fallbackId ? eng.byId.get(fallbackId) : null);
  if (!row) return { 登记: false, 原因: '引擎里没有同名 preset，也没有默认 preset' };
  return {
    登记: true,
    可派活: !!row.可派活,
    能力: row.能力 || [],
    ...(row.未识别 ? { 未识别: row.未识别 } : {}),
    ...(exact ? {} : { 共用默认: true, 默认id: fallbackId }),
  };
}

// 现算全量清单；sceneCfg 可传进来复用（主进程已经建过一份），CLI 场景自己建
function build(opts) {
  const o = opts || {};
  const eng = engineAbilities(o.dataDir);
  let svc = o.sceneCfg || null;
  if (!svc) {
    try {
      svc = require('./scene-config.js')({
        dataDir: o.dataDir || path.join(__dirname, 'data'),
        dshHome: o.dshHome || path.join(__dirname, '..', '引擎数据', '.dsh'),
        reviewDir: o.reviewDir || '',
      });
    } catch (e) { svc = null; }
  }
  const out = [];
  for (const f of sceneFiles()) {
    const j = readJson(path.join(SCEN, f));
    if (!j || !j.id) continue;
    const all = j.panels || [];
    const rail = all.find((p) => p.type === 'rail');
    const panels = all.filter((p) => p.id && p.type !== 'rail' && p.type !== 'drawer' && p.type !== 'search');
    // 工具条按钮 = 这个场景「点一下就有的功能」，原样搬过来给面板展示（open 字符串交给渲染层解析）
    // 排除能力弹窗自己那枚按钮（否则「能力」里列「能力」，自指一遍没意义）
    const entries = ((rail && rail.items) || []).filter((it) => !/^scene-abil:/.test(String(it.open || ''))).map((it) => ({
      label: String(it.label || it.title || ''),
      desc: String(it.title || ''),
      icon: String(it.icon || ''),
      action: it.kind === 'call'
        ? { t: 'call', name: String(it.open || '') }
        : { t: 'panel', id: String(it.target || '') },
    }));
    let settings = [];
    try { settings = svc ? svc.list(j.id).map((x) => ({ key: x.key, title: x.title, kind: x.kind })) : []; } catch (e) { settings = []; }
    // 派发用哪个会话：标了 multiProject 的面板才是「接活」的主会话（本仓 2026-11-27 起已无这种面板，此处只作通用兜底）
    const harn = panels.filter((p) => p.type === 'harness');
    const main = harn.find((p) => p.multiProject) || harn[0];
    // 而「当前工位」用哪个会话是另一件事：UI 上真正承载对话的那个面板。
    // ⛔ 不能拿 main —— 若将来又出现「路由角色独立会话」的面板（multiProject），
    // 拿它当工位会把「当前工位」写成路由会话，主对话反而读不到状态。
    // social 没有 harness 面板（通道 / 消息流也能挂会话），退回任意带 sessionId 的面板。
    const seat = harn.find((p) => !p.multiProject) || harn[0] || panels.find((p) => p.sessionId);
    const row = {
      id: j.id,
      file: f,
      name: j.name || j.id,
      summary: summaryOf(j.description),
      description: String(j.description || ''),
      keywords: KEYWORDS[j.id] || [],
      memoryDir: MEMORY_DIR[j.id] || '',
      session: (main && main.sessionTitle) || '',
      // 主会话 id：合并成「一个 agent 多工位」后，壳写「当前场景」时带上它，
      // 引擎侧记忆才能只给这条会话吃工位状态（多项目管理那条独立会话不被串味）。
      mainSessionId: (seat && seat.sessionId) || '',
      // 这一工位的主面板名 + 项目绑定（pinTarget 首项）：一个 agent 多工位以后，
      // 面板交接 / 项目薄卡都要跟着「当前工位」走，不能随 sessionMap 的遍历顺序漂。
      // 主面板 id（不是标题）：下游「记忆回响」按 <面板id>.md 找面板交接，
      // 给「AI·项目」这种标题就永远读不到（2026-11-27 实测回归）。要显示名用 mainPanelTitle。
      mainPanel: (seat && (seat.id || seat.title)) || '',
      mainPanelTitle: (seat && (seat.title || seat.id)) || '',
      mainPin: (seat && seat.pinTarget && seat.pinTarget[0]) || '',
      sessions: harn.map((p) => ({ title: String(p.sessionTitle || ''), panel: String(p.title || p.id), multiProject: !!p.multiProject })),
      panels: panels.map((p) => ({ id: p.id, title: p.title || p.id, kind: TYPE_CN[p.type] || p.type, type: p.type })),
      entries,
      settings,
      commands: COMMANDS[j.id] || [],
      mechanisms: MECHANISMS[j.id] || [],
      engine: engineOf(j.id, eng),
    };
    // 工位卡：唯一真源（见 cardOf）。壳写状态、工具\workstation-probe.mjs 预演都读它，别在别处再拼一份。
    row.card = cardOf(row);
    out.push(row);
  }
  return out;
}

// 按原话找场景：命中词越长越具体（"B站" 比 "视频" 更算数）
function find(text, all) {
  const t = String(text || '');
  let best = null;
  for (const s of (all || build())) {
    let score = 0;
    const hit = [];
    for (const k of s.keywords) {
      if (t.includes(k)) { score += k.length; hit.push(k); }
    }
    // 同分时代码类优先：接接口 / 改面板 / 修功能这类话常带通道词，按字面容易落进社交，
    // 实际要动代码，归程序开发工位（2026-12-06）。
    if (score > 0 && (!best || score > best.score || (score === best.score && s.id === 'code-dev' && best.scene.id !== 'code-dev'))) best = { scene: s, score, matched: hit };
  }
  return best;
}

const cache = { at: 0, all: null };
function memo(opts) {
  if (cache.all && Date.now() - cache.at < 10000) return cache.all;
  cache.all = build(opts);
  cache.at = Date.now();
  return cache.all;
}

module.exports = function createSceneAbilities(opts) {
  const o = opts || {};
  return {
    all: () => memo(o),
    list: (sceneId) => memo(o).find((s) => s.id === sceneId) || null,
    find: (text) => find(text, memo(o)),
    keywords: KEYWORDS,
    // 落盘：给人看的 md（入库）+ 给机器读的 json（本机），由 工具\scene-capability.mjs 生成 调用
    dump: () => memo(o),
    // 引擎导出了、壳里没有的场景（新增 preset 还没建面板，或上游预设被白名单排除）
    engineExtra: () => {
      const eng = engineAbilities(o.dataDir);
      if (!eng) return { 有清单: false, 场景: [], 其他预设: [] };
      const mine = new Set(memo(o).map((s) => s.id));
      return {
        有清单: true,
        场景数: eng.doc.场景数 || eng.doc.场景.length,
        默认: eng.doc.默认场景 || '',
        版本: eng.doc.引擎版本 || '',
        场景: eng.doc.场景.filter((s) => !mine.has(String(s.id))).map((s) => ({ id: s.id, 名称: s.名称 })),
        其他预设: eng.doc.其他预设 || [],
      };
    },
  };
};
