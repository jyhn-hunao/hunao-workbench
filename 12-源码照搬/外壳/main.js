// DSH 引擎 desktop window (Electron wrapper) — 多场景版
// 场景 0：内嵌 DSH 引擎 Web UI（带 token，默认初始界面）
// 场景 1：<客户> OA 系统运维（本地渲染）
// 场景 2：大A / 美股分析（本地渲染）
// 设计：壳与 Harness 解耦——只通过 HTTP+token 认识它；场景配置在 scenarios/ 下。
//
// ⚠ 本文件 5,700+ 行，改之前先看 `外壳\架构索引.md`（分段表 + 段起行 + 函数索引命令）。
//   定位方式：grep 段标题里的中文关键词，别整文件重排/格式化（会造出几万行 diff）。
//   本文件属"壳"层：改完必须重启工作台才生效（renderer\ 下的文件才走 ⟳ 热更新）。
const { app, BrowserWindow, dialog, shell, ipcMain, clipboard, webContents, nativeImage, screen, powerMonitor } = require('electron');
const { spawn, spawnSync, execFile } = require('child_process');
const http = require('http');
const net = require('net');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');

// ---- 数据根（2026-11-21）：必须在加载本地模块之前定下来 ----
// 为什么提前：社交状态 / 桥接 / 微信 / 功能台等模块在 require 时就会算数据路径；
//   如果等模块加载完再写 env，它们已经按 `resources\app\data` 算死，安装版会写进安装目录。
// 安装版：数据与安装目录分家；源码版：仍是 `外壳\data`（行为不变）。
// 2026-12-01：源码版由 启动.vbs 用 DSH_SOURCE=1 显式声明——rcedit 改过资源（换图标 / 产品名）的 exe
//   会被 Electron 判成 packaged，只靠 app.isPackaged 会把数据目录甩到 %LOCALAPPDATA%，源码数据全读不到。
const PACKAGED = process.env.DSH_SOURCE ? false : !!app.isPackaged;
const DATA_HOME = process.env.DSH_DATA_HOME || (PACKAGED
  ? path.join(process.env.LOCALAPPDATA || app.getPath('appData'), '胡闹的工作台')
  : path.join(__dirname, 'data'));
// 引擎目录：**优先按"与本工作台同级"推导**（换电脑 / 换盘符都不用改这行），推不出来才退回写死值。
const HARNESS_DIR = (function () {
  const sibling = path.join(path.dirname(__dirname), '引擎');
  try { if (fs.existsSync(path.join(sibling, 'apps', 'cli'))) return sibling; } catch (e) { process.stderr.write('[main] 引擎目录探测失败：' + String((e && e.message) || e) + '\n'); }
  return path.join(path.dirname(__dirname), '引擎');
})();
const DSH_HOME = process.env.DSH_CUSTOMER_HOME || (PACKAGED
  ? path.join(DATA_HOME, 'engine-data', '.dsh')
  : path.join(HARNESS_DIR, '.dsh'));
const SHELL_DATA_DIR = process.env.DSH_SHELL_DATA || (PACKAGED
  ? path.join(DATA_HOME, 'data')
  : path.join(__dirname, 'data'));
process.env.DSH_DATA_HOME = DATA_HOME;
process.env.DSH_SHELL_DIR = __dirname;
process.env.DSH_SHELL_DATA = SHELL_DATA_DIR;
// 各子模块（社交档案 / 桌宠设置 / 桥接 / 功能台…）都按 env 找 home；这里统一写回，
// 否则安装版会各自退回 `resources\引擎数据`，同一个进程里出现两份数据目录。
process.env.DSH_CUSTOMER_HOME = process.env.DSH_CUSTOMER_HOME || DSH_HOME;
process.env.DSH_HOME = DSH_HOME;
const MACHINE_FILE_EARLY = process.env.DSH_MACHINE_FILE || (PACKAGED
  ? path.join(DSH_HOME, '机器配置.json')
  : path.join(__dirname, '..', '引擎数据', '.dsh', '机器配置.json'));

const projectSwitch = require('./project-switch');   // 程序开发场景「项目下拉」的数据面（可单测：scripts\project-switch-selfcheck.mjs）
const timerTasks = require('./cron-jobs');       // 定时.json 的唯一写入口：列表 / 增改删 / 历史（2026-11-30）
const engineBoot = require('./engine-bootstrap');       // 首启下载引擎：检测 / 下载 / sha256 / 解包 / 整目录替换（可单测：工具\engine-bootstrap.mjs）
const socialSvc = require('./social');           // 社交场景「消息流」的数据面（只读 transcript + 探 OneBot 端口；可单测：工具\message-flow.mjs）
const qqChatSvc = require('./qq-session');         // QQ 私聊/群聊独立 DSH 会话路由（建会话 + 写 qq-bridge routes）
const qqMediaSvc = require('./qq-capability');        // QQ 媒体能力：语音转写 / 语音合成（不碰第三方插件）
const qqGroupSvc = require('./qq-group');        // QQ 群旁听 + 随机接话（不抢 @ 原生路由）
const bridgeSvc = require('./bridge');           // QQ 个人号桥接（SnowLuma）的进程面：随壳启动/退出、面板按钮按需打开
const wechatSvc = require('./wechat-channel');       // 微信个人号通道（whale_girl）的进程面 + 31241 换脑适配器
const outGateSvc = require('./outbound-gate');       // 外发安全闸门：QQ 代理 + 正文判定 + 审计（唯一判据出处）
const petSvc = require('./pet-settings');          // 桌宠层的机器可读设置 + 路由打分 + 派发日志（面板与 工具\pet.mjs 共用）
const petBehavior = require('./pet-behavior');      // 动作导演：按情绪 / 作息 / 空闲态给 dsh-pet /anim 派一个动作（不碰工作状态）
const timerPolicy = require('./pet/cron-eval');   // 定时任务的补偿判定（纯函数；单测见 scripts\test.mjs 的 timers 项）
const chatArchiveSvc = require('./social-profile');   // 聊天长期档案：SnowLuma messages.db → 本地 SQLite/FTS5（只读源库）
const socialStateSvc = require('./social-state');    // 关系 + 情绪：数据根下的 社交关系.json / 社交情绪.json（可观测、可配置）
const projectSearchSvc = require('./project-search');   // 程序开发「全局搜索」：只读扫项目内容，返回文件 + 行号（可单测）

// ---- 端口真源（2026-11-20）：env > 机器配置.json 的 ports > 默认 ----
// 为什么补这一层：控制台的「机器层」展示的是 机器配置.json 的 ports，但主进程原来只认 env / 写死默认；
//   改机器配置后，脚本（工具\machine-config.mjs）按新端口连，外壳还在老端口听 ⇒ 两边错位。
// ⛔ 默认值只留在这里与 工具\machine-config.mjs 的 DEFAULT_PORTS；别处不许再写端口字面量。

// 安装版首启：建数据目录 + 不覆盖地写机器配置 + 种入 skills / standards
const firstRunData = require('./first-run-data');
let firstRunInfo = null;
if (PACKAGED) {
  firstRunInfo = firstRunData.prepare({
    dataHome: DATA_HOME, shellDir: __dirname, engineDir: HARNESS_DIR,
    seedDir: path.join(process.resourcesPath, '种子数据', '.dsh'),
  });
}
function machinePort(name, def) {
  try {
    const j = JSON.parse(fs.readFileSync(MACHINE_FILE_EARLY, 'utf8'));
    const n = Number(j && j.ports && j.ports[name]);
    return (Number.isFinite(n) && n > 0 && n < 65536) ? n : def;
  } catch (e) { return def; }
}
// 桌面身体「对话」输入框的本地桥地址：与 webAiServer 同端口，只走 127.0.0.1。
// 2026-12-01：改成和 webAiServer 共用同一份启动快照。原来是每次现读机器配置 ——
// 面板改完端口不重启，桥指向新端口、服务还在旧端口，桌宠对话直接连不上
// （webAi 是四个端口里唯一"动态读"的那个，行为和另外三个不一致）。
const WEB_AI_PORT_BOOT = Number(process.env.WEB_AI_PORT || machinePort('webAi', 31239));
function petChatBridgeUrl() {
  return 'http://127.0.0.1:' + WEB_AI_PORT_BOOT + '/pet/chat';
}
const DSH_PORT = String(process.env.DSH_PORT || machinePort('dsh', 3083));
const BASE = 'http://127.0.0.1:' + DSH_PORT;
// 客户包：把外壳目录暴露给 preload / renderer（读 data\boot-animation.json 用）
process.env.DSH_SHELL_DIR = __dirname;

// ⭐ 应用身份（AppUserModelID）：必须在 **app ready 之前**调用才对 Windows 任务栏生效。
//   2026-10-13 查明：原来这行写在 app.whenReady() 回调里（文件靠后位置）⇒ Windows 认不出身份，
//   任务栏右键菜单里显示成「Electron」、图标退回 Electron 原子图标 ✗。提到顶部即可。
//   配套：开始菜单/桌面那两条「工作台」快捷方式必须带同一个 AUMID（脚本 %TEMP%\set-lnk-aumid2.ps1 写过）。
app.setAppUserModelId('deepseek.harness.gui.v2');   // 2026-10-13 换新身份：旧的 deepseek.harness.gui 已被 Windows 按身份缓存成原子图标，绕开它
// 引擎目录：**优先按"与本工作台同级"推导**（换电脑 / 换盘符都不用改这行），推不出来才退回写死值。
// 2026-10-10 为「换电脑一比一复制」加（见 项目信息.md §39）：只要引擎与工作台仍是同级目录，任何盘符都能跑。
const NPM_BIN = path.join(os.homedir(), 'AppData', 'Roaming', 'npm');
const PNPM_CMD = path.join(NPM_BIN, 'pnpm.cmd');
// 引擎 home（会话 / 存储 / 场景记忆都在这里）：安装版已在上方算成安装目录之外；
// 源码版由 启动.vbs 用 DSH_CUSTOMER_HOME 指到「引擎数据\.dsh」，没设时退回「引擎\.dsh」。
const LOG_FILE = PACKAGED ? path.join(DATA_HOME, 'server.log') : path.join(__dirname, 'server.log');
const LOG_PREV = path.join(__dirname, 'server.log.prev');
const LOG_MAX_BYTES = 4 * 1024 * 1024;   // 超过 4MB 就轮转，只留上一份（见 rotateLog）

// ---- 日志轮转：日志只增不减会把根目录搞得乱七八糟（曾经涨到 3MB+ 且没有上限）----
// 启动时检查一次：超过上限就把旧日志改名为 server.log.prev（覆盖更早的那份），新日志从空开始。
// 只保留 1 份历史，避免"日志文件越堆越多"这种典型的目录污染。
function rotateLog() {
  try {
    const st = fs.statSync(LOG_FILE);
    if (st.size <= LOG_MAX_BYTES) return;
    try { fs.rmSync(LOG_PREV, { force: true }); } catch (e) { warnOnce("main", e) }
    fs.renameSync(LOG_FILE, LOG_PREV);
  } catch (e) { warnOnce("main", e) }
}
// rotateLog() 挪到 warnOnce 定义之后再调：首次启动日志文件还不存在时，
// catch 里会走 warnOnce，而 warnOnce 依赖的 WARN_SEEN / WARN_IN 还没初始化（TDZ 崩溃）。
const SCENARIOS_DIR = path.join(__dirname, 'scenarios');
// 数据面共用的一层薄 fs（database.js 的原子写要用 rename / unlink）
const FSX = {
  readText: function (p) { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; } },
  writeText: function (p, t) { fs.writeFileSync(p, t, 'utf8'); },
  exists: function (p) { try { return fs.existsSync(p); } catch (e) { return false; } },
  readDir: function (p) { try { return fs.readdirSync(p); } catch (e) { return []; } },
  isDir: function (p) { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } },
  // 先写 .tmp-write，再 unlink 目标、rename 覆盖：断电最多留一个 .tmp-write，不会留半截 json
  rename: function (from, to) { fs.renameSync(from, to); },
  unlink: function (p) { fs.unlinkSync(p); }
};
// 数据面在 project-switch.js（列项目 / 定点改场景 json / 同步定位卡与索引），这里只接 fs 与 IPC。
// 口径：项目只是 pinTarget 定位，切项目不换会话（2026-11-27）。
const projectSwitchSvc = projectSwitch.createService({
  scenariosDir: SCENARIOS_DIR,
  dshHome: DSH_HOME,
  // 扫同级目录时跳过壳自己与工作台根（它们不是"能接进来干活的项目"）
  exclude: [__dirname, path.resolve(__dirname, '..')],
  fsx: FSX
});

// ---- 保命入口服务（127.0.0.1:SITE_PORT）----
// 2026-11-12：个人站场景（官网静态预览 / 社区站预览 / 本地文件浏览）已整块删除，
//   这个端口只剩 `/chat`（用当前 token 跳引擎对话页）。2026-11-23 起桌宠 Live2D 面板也移除。
//   删面板前先确认过：6 个场景 json 无一引用 personal-site，`code-urls` 只用 app.site.open/probe（不在此服务内）。
// 2026-11-12 跨机器移植：端口统一可 env 覆盖（与 外壳\scripts\selfcheck.mjs、工具\machine-config.mjs 同源）
const SITE_PORT = Number(process.env.SITE_PORT || machinePort('site', 31238));
let siteServer = null;

// 四态判定（复用 social.js 读人格会话 transcript）
const petState = require('./pet-state');
const petBody = require('./pet-body');   // 桌面身体（dsh-pet 0.4.9）薄客户端：只推状态/说一句，不借它的人格与账
const petProcMod = require('./pet-process'); // 桌面身体的进程面：壳自己拉 dsh-pet 独立模式，退出时收干净（2026-11-27）
const petPersona = require('./pet-persona'); // 人格 / 关系 / 情绪 → dsh-pet 用户配置（只改 name + whisperPrompt，保留它独有的台词与多宠）
const petLook = require('./pet-appearance'); // 形象面板数据面：只读 / 写 display、size、position、fixed、字体等，保留其它字段
const petSocialSvc = require('./pet-social-echo'); // 社交通道新消息 → 桌面气泡（只回显，不生成/不发送）
const petChatMod = require('./pet-dialog'); // 桌面「对话」输入框的本地桥：一句话投人格主会话，回复回桌面气泡

// ---- 桌面身体桥（2026-11-20；2026-11-27 改壳托管独立模式）----
// 为什么：工作台自己的 Live2D 已停维护，桌面形象用 dsh-pet 0.4.9 当身体；它只负责渲染/动画/物理/气泡，
//   人格、场景路由、待批准、记忆仍在我们这边。状态由本进程算好推过去，不走它的 chat/whisper/balance。
// 两种接法（设置 body.mode）：
//   · standalone（默认）：壳拉 dsh-pet 独立模式，端口/令牌从它写出的 runtime 文件读，不需要引擎装插件；
//   · engine：连引擎 profile 里装的 dsh-pet 插件，基址 = DSH 端口 + /dsh-pet-7340，令牌 = 引擎 token。
// 进程没装 / 还没起来时只记一次日志，自动重试，不影响工作台启动。
let oaMod = null;                     // ipc/OA.js 的 exports（切场景要作废采集缓存）
let oaState = { logs: null, sync: null };  // OA 跨段共享状态：真实日志摘要 / 同步结果（collectOaContext 读）
let petBodyClient = null;
let petBodyTimer = null;
let petBehaviorDirector = null;  // 动作导演：随身体启动，停身体时一起收掉
let petUpstreamTimer = null;     // dsh-pet 上游形象/动作更新：6 小时查一次
let petUpstreamKick = null;      // 启动后的第一次延迟检查
let petUpstreamProc = null;      // 正在跑的检查进程，停身体 / 退出时一并收掉
let petBodyRunId = 0;            // 每次重连 +1：旧的菜单轮询/通知长轮询看到它变了就自己退场
// 桌面气泡分段的串行队列：说长回复时暂停状态推送，避免 dsh-pet 的 work-status 气泡把正文顶掉。
let petSpeechQueue = Promise.resolve();
let petSpeechPending = 0;
const petSpokenTurns = new Map(); // sessionId → 已由「对话」输入框说过的一轮，防止任务完成时再重复说一遍
const PET_BUBBLE_MAX = 40;        // 一屏气泡约 4 行；超长回复按句读切成多个气泡
const PET_BUBBLE_SEGMENTS = 6;    // 一次最多 6 个气泡，剩下的用省略号收束，避免把桌面刷屏
// 桌面输入框的桥：投递到人格主会话，回复只回桌面气泡（不进第二套 AI）。
const petChatSvc = petChatMod.create({
  base: BASE,
  dshHome: DSH_HOME,
  log: log,
  onReply: function (r) {
    if (!r) return;
    // 主会话可能正在跑别的活：队列里还没轮到，输入框已经收了，先给她一句「在忙」，别让桌面看起来没反应
    const text = r.ok && r.text ? r.text : (r.reason === 'timeout' ? '这会儿还在忙，等这轮完了再回你。' : '');
    if (!text) return;
    // 对话回复已经由这里负责说：记下这一轮，任务完成 watcher 不要再重复说一遍
    if (r.ok && r.turn) markPetSpoken(r.sessionId, r.turn);
    speakPetText(text, 'pet-chat');
  }
});
let petBodyStarting = null;      // 正在启动的 Promise（并发调用共享同一次，避免拉两个进程）
let petProcSvc = null;           // dsh-pet 独立模式的进程面（只建一次）
let petSocialEcho = null;        // 社交通道 → 桌宠气泡（随身体启停；standalone/engine 都可）
let petMenuMap = {};             // 菜单 label → 动作；dsh-pet 只回 label，动作表留在这边
let petNotifyCounter = 0;        // 已转发过的 notify 帧序号，防同一帧重复弹顶栏

function markPetSpoken(sessionId, turn) {
  const s = String(sessionId || '');
  const t = Number(turn) || 0;
  if (!s || !t) return;
  petSpokenTurns.set(s, Math.max(Number(petSpokenTurns.get(s)) || 0, t));
  if (petSpokenTurns.size > 50) {
    const first = petSpokenTurns.keys().next().value;
    if (first) petSpokenTurns.delete(first);
  }
}

function petBubbleSegments(text) {
  let t = String(text == null ? '' : text).replace(/\r/g, '')
    .replace(/```[a-zA-Z0-9_-]*\s*/g, '')
    .replace(/```/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^>\s*/gm, '')
    .replace(/^\s*[-+]\s+/gm, '')
    .replace(/[*_`]/g, '')
    .replace(/\|/g, ' ');
  t = t.replace(/[ \t]+/g, ' ').trim();
  if (!t) return [];
  const chars = Array.from(t);
  const parts = [];
  let i = 0;
  while (i < chars.length && parts.length < PET_BUBBLE_SEGMENTS) {
    let end = Math.min(i + PET_BUBBLE_MAX, chars.length);
    if (end < chars.length) {
      for (let j = end; j > i + 8; j -= 1) {
        if ('。！？；，,.!?;:\n'.indexOf(chars[j - 1]) >= 0) { end = j; break; }
      }
    }
    const part = chars.slice(i, end).join('').trim();
    if (part) parts.push(part);
    i = end;
    while (i < chars.length && /\s/.test(chars[i])) i += 1;
  }
  if (i < chars.length && parts.length) parts[parts.length - 1] += '…';
  return parts;
}

// 1. 说一段正文：按 40 码点切气泡，串行发，发完一个等它显示再发下一个
//    为什么串行：dsh-pet 的 broadcast 是单气泡槽，连发会把前一段顶掉。
function speakPetText(text, source) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return;
  // 用户明确让她歇着：自动任务完成 / 社交回声的气泡不再取锁，取锁会把睡姿叫醒。
  // 桌宠对话例外——handlePetChat 在 ask 之前已经 wake，到这里 isResting 必为 false。
  if (petBodyClient && typeof petBodyClient.isResting === 'function' && petBodyClient.isResting()) {
    log('[pet-say] 正在休息，跳过气泡' + (source ? '（' + source + '）' : ''));
    return;
  }
  petSpeechPending += 1;
  petSpeechQueue = petSpeechQueue.then(async function () {
    const c = petBodyClient;
    if (!c) {
      log('[pet-say] 回复到了但桌面身体没连上，跳过气泡' + (source ? '（' + source + '）' : ''));
      return;
    }
    const parts = petBubbleSegments(t);
    for (let i = 0; i < parts.length; i += 1) {
      const duration = Math.max(2800, Math.min(7000, 2600 + Array.from(parts[i]).length * 70));
      const r = await c.say(parts[i], { speak: false, duration: duration });
      if (!r || !r.ok) {
        log('[pet-say] 气泡失败：' + ((r && (r.reason || r.error)) || 'unknown'));
        break;
      }
      if (i < parts.length - 1) {
        await new Promise(function (resolve) { setTimeout(resolve, duration + 350); });
      }
    }
  }).catch(function (e) {
    log('[pet-say] 气泡异常：' + ((e && e.message) || e));
  }).finally(function () {
    petSpeechPending = Math.max(0, petSpeechPending - 1);
  });
}

function petProc() {
  if (petProcSvc) return petProcSvc;
  // 源码版：源码照搬\桌宠\dsh-pet；安装版：resources\桌宠\dsh-pet（由 package.json 的 extraResources 带过去）
  const vendorDir = PACKAGED
    ? path.join(process.resourcesPath, '桌宠', 'dsh-pet')
    : path.join(path.dirname(__dirname), '桌宠', 'dsh-pet');
  // 开发态复用壳自带的 electron.exe（137MB 不重复下载）；安装版交给 dsh-pet 自己下载到 DSH_HOME\electron
  const electronExe = PACKAGED ? '' : petProcMod.electronExeOf(__dirname);
  petProcSvc = petProcMod.createService({
    vendorDir: vendorDir,
    dshHome: DSH_HOME,
    nodeExe: resolveNodeExe(),
    electronExe: electronExe,
    log: log,
    packaged: PACKAGED,
  });
  return petProcSvc;
}

// 关掉桥：清定时器 + 丢客户端；设置里停用身体后下一拍就不再推状态。
function stopPetBodyBridge() {
  petBodyRunId++;
  if (petBodyTimer) {
    try { clearInterval(petBodyTimer); } catch (e) { log('[pet-body] 清定时器失败: ' + ((e && e.message) || e)); }
    petBodyTimer = null;
  }
  if (petBehaviorDirector) {
    try { petBehaviorDirector.stop(); } catch (e) { log('[pet-behavior] 停止失败: ' + ((e && e.message) || e)); }
    petBehaviorDirector = null;
  }
  stopPetUpstreamWatch();
  if (petSocialEcho) {
    try { petSocialEcho.stop(); } catch (e) { log('[pet-social] 停止失败: ' + ((e && e.message) || e)); }
    petSocialEcho = null;
  }
  petBodyClient = null;
}
// 退出时不等 HTTP：直接收掉壳拉起的 dsh-pet（别人的实例由 stopSync 里的 adopted 判定放过）
app.on('before-quit', function () {
  stopPetBodyBridge();
  if (petProcSvc) {
    try { petProcSvc.stopSync(); } catch (e) { log('[pet-body] 退出清理失败: ' + ((e && e.message) || e)); }
  }
});

function startPetBodyBridge() {
  if (petBodyClient) return petBodyClient;
  if (petBodyStarting) return petBodyStarting;
  const s = petSvc.getSettings() || {};
  const b = s.body || {};
  if (b.enabled === false || String(b.kind || 'dsh-pet') !== 'dsh-pet') {
    log('[pet-body] 已关闭（设置 body.enabled=false 或 kind≠dsh-pet）');
    return null;
  }
  // 1.5 无论壳托管还是引擎插件，都先把「人格 + 关系」写进 dsh-pet 用户配置：
  //     独立模式启动时才读 main-config.jsonc，先写后起才能保证第一帧就是她的口吻。
  const ps = petPersona.sync({ settings: s, petId: b.pet, dshHome: DSH_HOME, logger: log });
  if (!ps.ok) log('[pet-body] 人格同步没成：' + (ps.reason || ps.error || 'unknown'));
  petBodyStarting = (async function () {
    try {
      // 1. 定基址与令牌：显式填了 base 或 mode=engine 走引擎插件；否则壳托管独立模式
      let base = String(b.base || '').trim();
      let token = harnessToken || '';
      let mode = String(b.mode || 'auto');
      if (mode === 'engine' || (mode === 'auto' && base)) {
        base = base || (BASE + '/dsh-pet-7340');
        mode = 'engine';
      } else {
        const r = await petProc().ensure({ port: b.port, autoRestart: b.autoRestart !== false, petId: b.pet, chatUrl: petChatBridgeUrl() });
        if (!r.ok) {
          log('[pet-body] 桌面身体起不来：' + (r.error || 'unknown'));
          return null;
        }
        base = r.base;
        token = r.token;
        mode = 'standalone';
      }
      // 2. 建薄客户端：只推状态 / 说话 / 待办 / 菜单，不借它的大脑
      const client = petBody.createClient({
        base: base,
        // 工作台默认把 main 当她的皮肤；dsh-pet 支持多宠时，用户可在设置里选另一只接状态，
        // 其余宠物仍由 dsh-pet 自己管，工作台不删。
        pet: String(b.pet || 'main').trim() || 'main',
        token: token,
        mode: mode,
      });
      petBodyClient = client;
      startPetBodyTicker(client, mode);
      startPetSocialEcho(client);
      return client;
    } finally {
      petBodyStarting = null;
    }
  })();
  return petBodyStarting;
}
// 社交回声：只把通道新消息冒个泡，不生成回复、不发送、不占身体 TTS
function startPetSocialEcho(client) {
  if (petSocialEcho) {
    try { petSocialEcho.stop(); } catch (e) { warnOnce('pet-social-stop', e); }
    petSocialEcho = null;
  }
  const s = petSvc.getSettings() || {};
  const c = s.socialEcho || {};
  if (c.enabled === false) {
    log('[pet-social] 已关闭（设置 socialEcho.enabled=false）');
    return;
  }
  petSocialEcho = petSocialSvc.createService({
    dshHome: DSH_HOME,
    log: log,
    getSettings: function () { return petSvc.getSettings() || {}; },
    say: function (text, opts) { return client.say(text, opts); },
    quietCheck: function () { return petSvc.proactiveGate(petSvc.getSettings(), { quietOnly: true }); },
  });
  const r = petSocialEcho.start();
  log('[pet-social] 启动：' + (r && r.ok ? 'ok' : ((r && r.reason) || 'unknown')));
}

// 状态推送 + 菜单/通知轮询：每 2 秒吃一帧；bodyRunId 一变（重连）旧长轮询自己退场
function startPetBodyTicker(client, mode) {
  const bodyRunId = petBodyRunId;
  let busy = false;
  let lastLine = '';
  let warned = false;
  let announceReady = false;   // 第一次 tick 只记旧轮次，避免启动时把历史回复全播一遍
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      // 1. 全会话算态：审批队列非空时强制 waiting（人的动作优先）
      const st = petState.stateAll(DSH_HOME, { pendingApprovals: pendingApprovalCount() });
      const rows = Array.isArray(st.sessions) ? st.sessions : [];
      if (!announceReady) {
        // 启动 / 重连：把现有轮次当已读；只接之后真正新完成的轮
        for (const row of rows) if (row && row.sessionId && row.lastTurn) markPetSpoken(row.sessionId, row.lastTurn);
        announceReady = true;
      } else {
        const top = st;
        // 只播展示优先级最高的那一条，避免多个场景同时完成时轮番刷屏；对话输入框已经说过的轮次跳过
        if (top && top.state === 'success' && top.sessionId && top.lastTurn && top.lastText
          && top.lastEndKind === 'completed'
          && Number(top.lastTurn) > (Number(petSpokenTurns.get(top.sessionId)) || 0)
          && top.lastTurnEnd && Date.now() - Number(top.lastTurnEnd) < 15000
          && !(petChatSvc && petChatSvc.busy())
          && petSpeechPending === 0) {
          markPetSpoken(top.sessionId, top.lastTurn);
          log('[pet-say] 任务完成 → 说最终正文 ' + Array.from(String(top.lastText)).length + ' 字');
          speakPetText(top.lastText, 'task');
        }
      }
      // 2. 说长回复期间不推状态：dsh-pet 的 work-status 气泡会把刚说的正文顶掉
      if (petSpeechPending > 0) return;
      // 2.1 这一轮已经由对话 / 任务完成播报说过：不再推 success 预览，否则会把完整回复换成前 40 字截断版
      if (st.state === 'success' && st.sessionId && st.lastTurn
        && Number(petSpokenTurns.get(st.sessionId)) >= Number(st.lastTurn)) return;
      // 3. 推给桌面身体；相同 state+task 客户端内部会跳过
      const r = await client.push(st.state, st.task);
      const line = st.state + ' | ' + (st.task || '') + ' | ' + (st.scene || '');
      if (line !== lastLine) {
        log('[pet-body] ' + line + (r && r.ok ? '' : '（未生效：' + ((r && (r.reason || r.error)) || 'unknown') + '）'));
        lastLine = line;
      }
      if (!r || !r.ok) {
        if (!warned) { warned = true; log('[pet-body] 桌面身体未就绪，稍后自动重试：' + ((r && (r.reason || r.error)) || 'unknown')); }
      } else if (warned) {
        warned = false;
        log('[pet-body] 桌面身体已就绪（' + mode + '）');
      }
    } catch (e) {
      warnOnce('pet-body', e);
    } finally {
      busy = false;
    }
  }
  tick();
  petBodyTimer = setInterval(tick, 2000);
  if (petBodyTimer.unref) petBodyTimer.unref();
  // 3.5 动作导演：只在空闲时按情绪 / 作息挑一个动作；工作和完成态仍交给 dsh-pet 的 work-status。
  if (petBehaviorDirector) {
    try { petBehaviorDirector.stop(); } catch (e) { warnOnce('pet-behavior-restart', e); }
    petBehaviorDirector = null;
  }
  petBehaviorDirector = petBehavior.createDirector({
    body: client,
    social: socialStateSvc,
    petState: petState,
    dshHome: DSH_HOME,
    getSettings: function () { return petSvc.getSettings() || {}; },
    getPendingApprovals: pendingApprovalCount,
    isBusy: function () { return !!(petSpeechPending > 0 || (petChatSvc && petChatSvc.busy())); },
    isResting: function () { return !!(petBodyClient && typeof petBodyClient.isResting === 'function' && petBodyClient.isResting()); },
    log: log,
  });
  log('[pet-behavior] 已启动（空闲时按情绪 / 作息选动作，工作状态不抢）');
  startPetUpstreamWatch();
  // 4. 注册右键菜单（工作台 / 人格会话 / 待办 + 全部场景）
  syncPetMenu(client, bodyRunId).catch(function (e) { warnOnce('pet-menu-sync', e); });
  // 5. 持续收菜单点击（长轮询；dsh-pet 重载后自动重注册）
  pollPetMenu(client, bodyRunId).catch(function (e) { warnOnce('pet-menu-poll', e); });
  // 6. 通知桥只在 engine 模式启动：standalone 没有 DSH 事件帧，watch 会一直空转
  if (mode === 'engine') {
    watchPetNotify(client, bodyRunId).catch(function (e) { warnOnce('pet-notify-watch', e); });
    ensurePetTopbarNotify(client, bodyRunId).catch(function (e) { warnOnce('pet-notify-switch', e); });
  } else {
    log('[pet-notify] standalone 模式不启通知桥（没有 DSH 事件帧，系统通知已在配置里关闭）');
  }
}
// 换身体设置 / 退出时停上游定时器：清理启动检查、6 小时轮询与在跑的子进程
function stopPetUpstreamWatch() {
  if (petUpstreamKick) {
    try { clearTimeout(petUpstreamKick); } catch (e) { log('[pet-upstream] 清启动检查失败: ' + ((e && e.message) || e)); }
    petUpstreamKick = null;
  }
  if (petUpstreamTimer) {
    try { clearInterval(petUpstreamTimer); } catch (e) { log('[pet-upstream] 清定时器失败: ' + ((e && e.message) || e)); }
    petUpstreamTimer = null;
  }
  if (petUpstreamProc) {
    try { petUpstreamProc.kill(); } catch (e) { log('[pet-upstream] 清进程失败: ' + ((e && e.message) || e)); }
    petUpstreamProc = null;
  }
}

// 上游只报「形象 / 动作」：脚本自己过滤，壳只负责定时跑 + 有新增时弹顶栏。
function startPetUpstreamWatch() {
  if (petUpstreamTimer || petUpstreamKick) return;
  if (!fs.existsSync(PET_UPSTREAM_TOOL)) {
    log('[pet-upstream] 跳过：没有 工具\\pet-upstream-monitor.mjs');
    return;
  }
  function run() {
    if (!fs.existsSync(PET_UPSTREAM_TOOL)) return;
    let out = '';
    let done = false;
    const proc = autoMaint.spawnTool(null, PET_UPSTREAM_TOOL, ['check', '--auto', '--json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    petUpstreamProc = proc;
    const killTimer = setTimeout(function () {
      if (done) return;
      done = true;
      try { proc.kill(); } catch (e) { log('[pet-upstream] 超时清进程失败: ' + ((e && e.message) || e)); }
      petUpstreamProc = null;
      log('[pet-upstream] 检查超时（45s），下次再试');
    }, 45000);
    if (killTimer.unref) killTimer.unref();
    proc.stdout.on('data', function (d) { out += String(d); });
    proc.stderr.on('data', function (d) { const s = String(d).trim(); if (s) log('[pet-upstream] ' + s.slice(0, 300)); });
    proc.on('error', function (e) {
      if (done) return;
      done = true;
      clearTimeout(killTimer);
      if (petUpstreamProc === proc) petUpstreamProc = null;
      log('[pet-upstream] 起进程失败: ' + ((e && e.message) || e));
    });
    proc.on('exit', function (code) {
      if (done) return;
      done = true;
      clearTimeout(killTimer);
      if (petUpstreamProc === proc) petUpstreamProc = null;
      if (code !== 0) {
        log('[pet-upstream] 检查退出码=' + code + (out ? '：' + out.trim().slice(0, 300) : ''));
        return;
      }
      let doc = null;
      try { doc = JSON.parse(out); } catch (e) {
        log('[pet-upstream] 输出不是 JSON：' + out.trim().slice(0, 300));
        return;
      }
      if (!doc || doc.skipped) {
        if (doc && doc.skipped) log('[pet-upstream] 跳过：冷却中');
        return;
      }
      const items = Array.isArray(doc.newRelevant) ? doc.newRelevant : [];
      log('[pet-upstream] 检查完成 · 上游 ' + String((doc.head && doc.head.sha) || '').slice(0, 7) + ' · 新增形象/动作 ' + items.length);
      if (!items.length) return;
      const counts = {};
      for (const x of items) counts[x.category] = (counts[x.category] || 0) + 1;
      const parts = Object.keys(counts).map(function (k) { return k + ' ' + counts[k]; });
      const text = '桌宠上游有 ' + items.length + ' 个新更新（' + parts.join(' / ') + '）；在功能台跑「桌宠上游监控」看清单';
      log('[pet-upstream] ' + text);
      try { broadcast('topbar:toast', { text: text, bad: false, ms: 12000 }); } catch (e) { warnOnce('pet-upstream-toast', e); }
    });
  }
  petUpstreamKick = setTimeout(run, 60000);
  if (petUpstreamKick.unref) petUpstreamKick.unref();
  petUpstreamTimer = setInterval(run, 6 * 3600000);
  if (petUpstreamTimer.unref) petUpstreamTimer.unref();
  log('[pet-upstream] 已启动（每 6 小时查一次，只报形象/动作）');
}

// 换身体设置后重来：先等上一次启动落地，再停进程、重建客户端（不能一边停一边启）
async function restartPetBodyBridge() {
  if (petBodyStarting) { try { await petBodyStarting; } catch (e) { warnOnce('pet-body-start', e); } }
  stopPetBodyBridge();
  if (petProcSvc) {
    try { await petProcSvc.stop(); } catch (e) { warnOnce('pet-proc-stop', e); }
  }
  return startPetBodyBridge();
}

// ---- 桌面身体右键菜单（2026-11-20）----
// dsh-pet 只负责画菜单、回报 label；点下去做什么由工作台决定。
// 菜单注册是进程内存态，dsh-pet 重载就清空，所以轮询发现 unknown-owner 会立刻重注册。
function focusIfAlive(win) {
  if (!win || win.isDestroyed || win.isDestroyed()) return false;
  try {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return true;
  } catch (e) { warnOnce('pet-menu-focus', e); return false; }
}
function openMainOrConsole() {
  if (focusIfAlive(mainWindow)) return { ok: true, target: 'main' };
  return openSceneWindow('console');
}
function openTopbarPending() {
  let win = mainWindow;
  if (!focusIfAlive(win)) {
    const r = openSceneWindow('console');
    win = findSceneWindow('console');
    if (!win) return r;
  }
  const run = function () {
    try {
      win.webContents.executeJavaScript('window.__tbsOpenPending && window.__tbsOpenPending();').catch(function (e) {
        log('[pet-menu] 打开待办失败: ' + ((e && e.message) || e));
      });
    } catch (e) { log('[pet-menu] 打开待办失败: ' + ((e && e.message) || e)); }
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', run);
  else run();
  return { ok: true, target: 'pending' };
}
function buildPetMenu() {
  const map = {};
  // 固定入口只留「工作台 / 人格会话 / 待办」；console 与 pet 的 scenario 同名项会重复，
  // 下面按 id 跳过——否则右键菜单 11 项里只有 9 个唯一目标（2026-11-27 收敛）。
  const SKIP_SCENE_IDS = new Set(['console', 'pet']);
  map['工作台'] = openMainOrConsole;
  map['人格会话'] = function () { return openSceneWindow('pet'); };
  map['待办'] = openTopbarPending;
  try {
    for (const s of listScenarios()) {
      if (!s || !s.name || !s.id) continue;
      if (SKIP_SCENE_IDS.has(s.id)) continue;
      if (map[s.name]) continue;
      map[s.name] = (function (id) {
        return function () { return openSceneWindow(id); };
      })(s.id);
    }
  } catch (e) { warnOnce('pet-menu-scenes', e); }
  // 右键「对话」由 dsh-pet 自己的输入框处理（弹在宠物旁，不另开窗口），不再走这里；
  // 「人格会话」才是打开整块人格场景窗口的入口。两个名字语义分开，别再加「对话」别名。
  return map;
}
async function syncPetMenu(client, runId) {
  if (runId !== petBodyRunId || client !== petBodyClient) return { ok: false, reason: 'stale' };
  const map = buildPetMenu();
  // 「对话」是 dsh-pet 本地输入框，不经过 /menu/item 注册；这里只注册场景/顶栏入口。
  const labels = Object.keys(map);
  petMenuMap = map;
  const r = await client.setMenuItems(labels);
  if (r && r.ok) log('[pet-menu] 已注册 ' + labels.length + ' 项：' + labels.join(' / '));
  else log('[pet-menu] 注册失败：' + ((r && (r.reason || r.error)) || 'unknown'));
  return r;
}
function delayMs(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}
async function pollPetMenu(client, runId) {
  let warned = false;
  while (runId === petBodyRunId && client === petBodyClient) {
    let r;
    try { r = await client.pollMenu(10000); } catch (e) { r = { ok: false, reason: String((e && e.message) || e) }; }
    if (runId !== petBodyRunId || client !== petBodyClient) return;
    if (!r || !r.ok) {
      if (!warned) { warned = true; log('[pet-menu] 轮询未就绪：' + ((r && (r.reason || r.error)) || 'unknown')); }
      // dsh-pet 重载会清空内存菜单；unknown-owner 立刻重注册，其它错误等一拍再试
      if (r && /unknown-owner/.test(String(r.reason || ''))) await syncPetMenu(client, runId);
      await delayMs(1500);
      continue;
    }
    warned = false;
    const events = r.events || {};
    for (const label of Object.keys(events)) {
      if (!events[label]) continue;
      const fn = petMenuMap[label];
      if (typeof fn !== 'function') { log('[pet-menu] 未识别的菜单项：' + label); continue; }
      try {
        const out = fn();
        log('[pet-menu] 点击「' + label + '」 → ' + JSON.stringify(out || {}));
      } catch (e) { warnOnce('pet-menu-click', e); }
    }
  }
}

// ---- 桌面身体通知 → 工作台顶栏（2026-11-20）----
// dsh-pet 的 sections.notify 是单槽，长轮询能第一时间抓到；抓到就广播 topbar:toast。
// 系统通知由 dsh-pet 自己发，这里不重复发；启动时把它的系统通知关掉，统一走顶栏。
function notifyText(frame) {
  const f = frame || {};
  if (f.type === 'session/event' && f.event && f.event.type === 'turn/end') {
    const d = f.event.data || {};
    const kind = d.reason && d.reason.kind;
    if (kind === 'completed') return '对话完成' + (d.text ? '：' + String(d.text).slice(0, 80) : '');
    if (kind === 'error') return '生成失败' + (d.reason && d.reason.error && d.reason.error.message ? '：' + d.reason.error.message : '');
    if (kind === 'max-tokens') return '输出被截断：已达到输出 token 上限';
    return '对话结束';
  }
  if (f.type === 'approval/requested') {
    return '需要你批准' + (f.toolName ? '：工具「' + f.toolName + '」' : '') + (f.reason ? '（' + f.reason + '）' : '');
  }
  if (f.type === 'question/requested') {
    const q = Array.isArray(f.questions) && f.questions[0] && f.questions[0].question;
    return '等你回答' + (q ? '：' + String(q).slice(0, 80) : '');
  }
  if (f.type === 'host/agent-error') return '生成失败：' + String(f.message || '未知错误').slice(0, 100);
  return '';
}
async function watchPetNotify(client, runId) {
  let since = 0;
  while (runId === petBodyRunId && client === petBodyClient) {
    let r;
    try { r = await client.waitState(since, 10000); } catch (e) { r = { ok: false, reason: String((e && e.message) || e) }; }
    if (runId !== petBodyRunId || client !== petBodyClient) return;
    if (!r || !r.ok || !r.json) {
      await delayMs(1500);
      continue;
    }
    const n = r.json.sections && r.json.sections.notify;
    if (n && Number(n.counter) && Number(n.counter) !== petNotifyCounter && n.data) {
      petNotifyCounter = Number(n.counter);
      const text = notifyText(n.data);
      if (text) {
        const bad = /失败|出错|错误|截断/.test(text);
        try { broadcast('topbar:toast', { text: '桌宠 · ' + text, bad: bad, ms: bad ? 12000 : 6000 }); } catch (e) { warnOnce('pet-notify', e); }
        log('[pet-notify] ' + text);
      }
    }
    const prev = since;
    since = Math.max(since, Number(r.json.counter) || since);
    // counter 没变说明是超时返回，稍等再挂；变了就立刻从新 counter 继续等
    if (Number(r.json.counter) === prev) await delayMs(200);
  }
}
async function ensurePetTopbarNotify(client, runId) {
  if (runId !== petBodyRunId || client !== petBodyClient) return;
  try {
    const v = await client.getVoice();
    if (!v || !v.ok || !v.voice) return;
    if (v.voice.notificationsEnabled === false) return;   // 已经是顶栏口径
    const r = await client.setVoice({ notificationsEnabled: false });
    log('[pet-notify] 已把 dsh-pet 系统通知切到顶栏口径：' + ((r && r.ok) ? 'ok' : ((r && r.reason) || 'failed')));
  } catch (e) { warnOnce('pet-notify-switch', e); }
}

// ---- 数据盘隔离：所有 Electron 运行时数据（userData/session、webview partition、localStorage 等）
// 强制写到 D 盘项目目录，绝不落到 C 盘。必须在任何 app API 之前设置。----
const PROFILE_DIR = PACKAGED ? path.join(DATA_HOME, 'electron-profile') : path.join(SHELL_DATA_DIR, 'electron-profile');
try { fs.mkdirSync(PROFILE_DIR, { recursive: true }); } catch (e) { warnOnce("main", e) }

// ---- 孤儿 harness 分区回收 → orphan-partitions.js（2026-12-01 搬出 101 行）----
const orphanPrune = require('./orphan-partitions')({ fs, path, log, warnOnce, PROFILE_DIR, SCENARIOS_DIR });

try { app.setPath('userData', PROFILE_DIR); } catch (e) { warnOnce("main", e) }
try { app.setPath('sessionData', orphanPrune.SESSION_DATA_DIR); } catch (e) { warnOnce("main", e) }

// ---- 默认工作区：新会话的 cwd（`<本夹>\工作区`）----
// 为什么要在启动时建：根 .gitignore 挡着 `工作区/`，克隆下来是空的、甚至不存在；
// cwd 不存在会让建会话/换会话收到一个坏路径。空目录本身是设计状态（见 `说明\默认工作区.md`）。
const WORKSPACE_DIR = PACKAGED ? path.join(DATA_HOME, '工作区') : path.join(__dirname, '..', '工作区');
try { fs.mkdirSync(WORKSPACE_DIR, { recursive: true }); } catch (e) { warnOnce("main", e) }

// 启动计时基准：日志里会打印「窗口可见耗时」与「引擎就绪总耗时」，便于日后评估启动速度
const APP_T0 = Date.now();

let mainWindow = null;
let serverProc = null;
let logTail = '';
let harnessToken = null;

// 2026-11-17 · token 传给子脚本：2026-11-14 起 server.log 里的 token 被打成 `token=***`（防泄露），
//   但脚本们（建会话/换会话/sessions/归档/改名/派发）仍是「从日志正则取 token」⇒ 闸门放行后必然
//   「换不到 cookie」。token 本体只留在内存，所以改由壳在 spawn 时注入 DSH_TOKEN，
//   脚本侧统一走 工具\engine-token.mjs（env 优先、日志兜底）。
function scriptEnv(extra) {
  return Object.assign({}, process.env, harnessToken ? { DSH_TOKEN: harnessToken } : {}, {
    DSH_MACHINE_FILE: process.env.DSH_MACHINE_FILE || MACHINE_FILE_EARLY,
    DSH_HARNESS_DIR: process.env.DSH_HARNESS_DIR || HARNESS_DIR,
    DSH_LOG: process.env.DSH_LOG || LOG_FILE,
    DSH_WORKSPACE: process.env.DSH_WORKSPACE || WORKSPACE_DIR,
  }, extra || {});
}

function log(line) {
  // 2026-11-14 · token 脱敏：引擎会把自己的启动 URL（`…?token=xxx`）打到 stdout，原来整行进 server.log
  //   ⇒ 45 次启动就留了 45 个明文 token（server.log 还常被拿去发给别人看）。
  //   token 本体只留在内存（captureToken）给界面与 IPC 用；落盘的这一份统一打成 token=***。
  const safe = String(line).replace(/(token=)([A-Za-z0-9_\-]{8,})/g, '$1***');
  try { fs.appendFileSync(LOG_FILE, safe + '\r\n'); } catch (e) { try { console.error('[log] 写不进日志文件：' + String((e && e.message) || e)); } catch { /* 控制台也没了 */ } }
  logTail = (logTail + safe + '\n').slice(-1200);
}

// 静默兜底统一出口（2026-11-13）：主进程里原本 140+ 处 catch 只留一句注释，故障时用户只看到"界面没反应"。
//   同一"位置+消息"只记一次（WARN_SEEN），避免轮询/事件类 catch 把 server.log 刷爆；log() 内部失败不再往里递归。
const WARN_SEEN = new Set();
let WARN_IN = false;
function warnOnce(tag, e) {
  if (WARN_IN) return;
  const msg = (e && (e.message || String(e))) || "unknown";
  let at = "";
  try { at = (String((e && e.stack) || "").split("\n")[1] || "").trim().replace(/^at\s+/, ""); } catch (x) { at = ""; }
  const key = tag + "|" + msg.slice(0, 120) + "|" + at;
  if (WARN_SEEN.has(key)) return;
  WARN_SEEN.add(key);
  WARN_IN = true;
  try { log("[warn] (" + tag + ") " + msg + (at ? " @ " + at : "")); } catch (x) { warnOnce("main", x) }
  WARN_IN = false;
}
rotateLog();

// ---- 2026-11-14 · 缓存体积巡检（只提示，不自动删）----
// 与 selfcheck.mjs 的阈值同源：外壳\data 超过 800 MB 就该清；清理必须退壳后跑 `clear-cache.mjs --apply`
//   （在壳运行中硬删会让面板白屏 / 分区损坏）。
// 7 天内只提示一次（data\cache-hint.json 记时间戳）——刚清过就别反复弹，也避免每次开机都刷一条。
const CACHE_HINT_MB = 800;
const CACHE_HINT_DAYS = 7;
const CACHE_HINT_FILE = path.join(SHELL_DATA_DIR, 'cache-hint.json');
let CACHE_HINT_SCHEDULED = false;

// 异步走目录（10k 文件也别用同步 API 把主进程事件循环卡住）
async function dirSizeAsync(root) {
  let total = 0;
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try { entries = await fs.promises.readdir(cur, { withFileTypes: true }); } catch (e) { warnOnce("cache-hint", e); continue; }
    const files = [];
    for (const ent of entries) {
      const p = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(p);
      else if (ent.isFile()) files.push(p);
    }
    for (const f of files) {
      try { const st = await fs.promises.stat(f); total += st.size; } catch (e) { warnOnce("cache-hint", e); /* 单文件读不到不影响总体（同位置只记一次） */ }
    }
  }
  return total;
}

async function maybeHintCacheSize() {
  try {
    const threshold = autoMaint.autoMaintConfig().cacheClean.thresholdMb;
    const mb = Math.round((await dirSizeAsync(SHELL_DATA_DIR)) / (1024 * 1024));
    if (mb < threshold) return;
    const last = readJsonSafe(CACHE_HINT_FILE, {}) || {};
    if (typeof last.at === 'number' && Date.now() - last.at < CACHE_HINT_DAYS * 24 * 3600 * 1000) return;
    writeJsonSafe(CACHE_HINT_FILE, { at: Date.now(), mb: mb });
    log('[cache] 数据目录 ' + mb + ' MB（阈值 ' + threshold + ' MB）⇒ 建议退壳后跑 clear-cache.mjs --apply');
    broadcast('topbar:toast', {
      text: '数据目录已 ' + mb + ' MB（阈值 ' + threshold + ' MB）：退出工作台后跑 node 12-源码照搬\\外壳\\scripts\\clear-cache.mjs --apply 能回收大部分缓存',
      bad: false,
      ms: 12000,
    });
  } catch (e) { warnOnce("cache-hint", e); }
}

// ---- 2026-11-14 · 自动维护（用户不用记得手动跑）----
// ---- 后台自动维护（总开关 / 巡检 / 整理 / 日记 / 周记 / 采集 / 自愈）→ auto-maintenance.js（2026-12-01 搬出 13 个入口）----
const autoMaint = require('./auto-maintenance')({
  fs, path, spawn, log, warnOnce, broadcast, readJsonSafe, petSvc, SHELL_DATA_DIR, DSH_HOME,
  CACHE_HINT_MB, CACHE_HINT_FILE, writeJsonSafe, resolveNodeExe, serverSpawnEnv,
  getMainWindow: function () { return mainWindow; }
});

// ---- B站小号账号同步（2026-11-25）----
// 她在生活场景的网页（panel bv-web，分区 persist:embed-bv-web）登录小号后，
// 壳把 cookie 抓出来存到 data\bili-account.json，供 工具\bilibili-ops.mjs 与 B站适配器使用。
// 只写盘、不打印 cookie；没 SESSDATA 就不动。
const BILI_ACCOUNT_FILE = path.join(SHELL_DATA_DIR, 'bili-account.json');
const BILI_PARTITION = 'persist:embed-bv-web';
let biliSyncTimer = null;
function syncBiliAccount(reason) {
  try {
    const ses = require('electron').session.fromPartition(BILI_PARTITION);
    ses.cookies.get({ domain: '.bilibili.com' }).then(function (list) {
      const map = {};
      for (const c of (list || [])) map[c.name] = c.value;
      if (!map.SESSDATA) { log('[bili] 分区里还没有 SESSDATA（' + (reason || '') + '），先在小号登录'); return; }
      const acc = {
        sessdata: String(map.SESSDATA || ''),
        biliJct: String(map.bili_jct || ''),
        buvid3: String(map.buvid3 || ''),
        dedeUserID: String(map.DedeUserID || ''),
        at: Date.now()
      };
      let old = null;
      try { old = JSON.parse(fs.readFileSync(BILI_ACCOUNT_FILE, 'utf8')); } catch (e) { old = null; }
      if (old && old.sessdata === acc.sessdata && old.biliJct === acc.biliJct && old.dedeUserID === acc.dedeUserID) return;
      fs.mkdirSync(path.dirname(BILI_ACCOUNT_FILE), { recursive: true });
      fs.writeFileSync(BILI_ACCOUNT_FILE, JSON.stringify(acc, null, 2) + '\n', 'utf8');
      log('[bili] 小号账号已同步（mid ' + (acc.dedeUserID || '?') + '，来源 ' + (reason || '') + '）');
    }).catch(function (e) { warnOnce('bili-sync', e); });
  } catch (e) { warnOnce('bili-sync', e); }
}
function scheduleBiliSync() {
  if (biliSyncTimer) return;
  biliSyncTimer = setInterval(function () { syncBiliAccount('定时'); }, 10 * 60 * 1000);
}

// ---- 焦点探针（2026-11-12 用户同意；只记必要几行，不刷屏）----
// 用途：复现「一个面板跑任务时，另一个面板输入框打不进字」时，看是谁把 webview 焦点抢走。
// 开关：data\focus-probe.on 存在才写日志；删掉文件即时关闭（每次事件都查一次，不常驻开启）。
const FOCUS_PROBE_FILE = path.join(SHELL_DATA_DIR, 'focus-probe.on');
try {
  app.on('web-contents-created', (_ev, wc) => {
    try {
      if (wc.getType() !== 'webview') return;
      const where = () => '[focus-probe] wc=' + wc.id + ' ' + String(wc.getURL() || '').slice(0, 90);
      wc.on('focus', () => { try { if (fs.existsSync(FOCUS_PROBE_FILE)) log(where() + ' FOCUS'); } catch (e) { warnOnce("main", e) } });
      wc.on('blur', () => { try { if (fs.existsSync(FOCUS_PROBE_FILE)) log(where() + ' BLUR'); } catch (e) { warnOnce("main", e) } });
    } catch (e) { warnOnce("main", e) }
  });
} catch (e) { warnOnce("main", e) }

// 渲染层诊断进 server.log（2026-11-12 P0：面板切会话的「期望/实际」要留证据，别只写在界面小字里）
ipcMain.on('diag:log', (_e, m) => {
  try { log('[renderer] ' + String(m == null ? '' : m).slice(0, 400)); } catch (e) { warnOnce("main", e) }
});
// ==================== 多窗口（场景分离） ====================
// 主窗口照旧（场景 = 标签页）；任意场景可「弹出」成独立窗口，一屏看一个场景。
// 三条纪律（踩了就出鬼）：
//   ① 窗口控制类 IPC 一律按 e.sender 找窗口 —— 否则分离窗口上的最小化/关闭会去动主窗口；
//   ② 广播类事件（余额 / 启动进度 / 引擎就绪）发给全部窗口 —— 从前只发 mainWindow。
const detachWindows = [];                        // 主窗口之外的场景窗口
const WIN_LAYOUT_FILE = path.join(SHELL_DATA_DIR, 'windows.json');
// 场景标签顺序（拖拽换位的结果）：**主进程是唯一权威**。
// 为什么不让渲染层自己 localStorage：① 顺序要跨窗口一致（主窗口 / 独立场景窗口 / 将来任何消费方）；
// ② file:// 下的 localStorage 可能被清掉或与分区绑定。渲染层只负责"拖完把新顺序报上来"，读一律读这里。
const SCENE_ORDER_FILE = path.join(SHELL_DATA_DIR, 'scene-tab-order.json');
const layoutCache = { main: null, detached: {} }; // sceneId -> 几何（关窗后仍记得，供下次启动恢复）
let quitRequested = false;                       // 主窗口关闭 = 整个应用退出（分离窗口一起关，但布局要留下）

function allWindows() {
  const out = [];
  if (mainWindow && !mainWindow.isDestroyed()) out.push(mainWindow);
  for (const w of detachWindows) { if (w && !w.isDestroyed()) out.push(w); }
  return out;
}
function broadcast(channel, payload) {
  for (const w of allWindows()) {
    try { w.webContents.send(channel, payload); } catch (e) { warnOnce("main", e) }
  }
}
function windowOfEvent(e) {
  try {
    const w = BrowserWindow.fromWebContents(e && e.sender);
    return (w && !w.isDestroyed()) ? w : null;
  } catch (err) { return null; }
}
function sceneNameOf(id) {
  try {
    const hit = listScenarios().filter(function (s) { return s.id === id; })[0];
    return (hit && hit.name) || String(id || '场景');
  } catch (e) { return String(id || '场景'); }
}
function detachedSceneIds() {
  const out = [];
  for (const w of detachWindows) { if (w && !w.isDestroyed() && w.kunScene) out.push(w.kunScene); }
  return out;
}
function findSceneWindow(sceneId) {
  for (const w of detachWindows) {
    if (w && !w.isDestroyed() && w.kunScene === sceneId) return w;
  }
  return null;
}
function notifyWindowsChanged() {
  broadcast('windows:changed', { detached: detachedSceneIds() });
}

// 记录窗口几何（含所在屏幕）；关窗后仍留着，供下次启动恢复
function rectOfWindow(win) {
  try {
    const max = win.isMaximized();
    const b = (max && typeof win.getNormalBounds === 'function') ? win.getNormalBounds() : win.getBounds();
    let displayId = '';
    try { const d = screen.getDisplayMatching(b); if (d) displayId = String(d.id); } catch (e) { warnOnce("main", e) }
    return { x: b.x, y: b.y, w: b.width, h: b.height, maximized: max, display: displayId };
  } catch (e) { return null; }
}
function noteWindowRect(win) {
  if (!win || win.isDestroyed()) return;
  const r = rectOfWindow(win);
  if (!r) return;
  if (win === mainWindow) layoutCache.main = r;
  else if (win.kunScene) layoutCache.detached[win.kunScene] = r;
}
let layoutSaveTimer = null;
function saveWinLayoutSoon() {
  if (layoutSaveTimer) clearTimeout(layoutSaveTimer);
  layoutSaveTimer = setTimeout(function () { saveWinLayout(); }, 600);
}
function saveWinLayout() {
  if (layoutSaveTimer) { clearTimeout(layoutSaveTimer); layoutSaveTimer = null; }
  for (const w of allWindows()) noteWindowRect(w);
  try {
    fs.mkdirSync(path.dirname(WIN_LAYOUT_FILE), { recursive: true });
    fs.writeFileSync(WIN_LAYOUT_FILE, JSON.stringify({
      version: 1,
      savedAt: new Date().toISOString(),
      main: layoutCache.main || null,
      detached: Object.keys(layoutCache.detached).map(function (sid) {
        return Object.assign({ scene: sid }, layoutCache.detached[sid]);
      })
    }, null, 2));
  } catch (e) { log('[win] 保存窗口布局失败: ' + ((e && e.message) || e)); }
}
function loadWinLayout() {
  try {
    const raw = JSON.parse(fs.readFileSync(WIN_LAYOUT_FILE, 'utf8'));
    if (!raw || typeof raw !== 'object') return;
    layoutCache.main = raw.main || null;
    const map = {};
    (Array.isArray(raw.detached) ? raw.detached : []).forEach(function (d) {
      if (d && d.scene) map[String(d.scene)] = d;
    });
    layoutCache.detached = map;
  } catch (e) { warnOnce("main", e) }
}
// 恢复前校验：副屏被拔 / 坐标跑到屏幕外 → 夹回工作区，避免"窗口开了但看不见"
function fitSavedBounds(saved, defW, defH) {
  const out = { bounds: null, maximized: false };
  if (!saved || typeof saved.x !== 'number' || typeof saved.y !== 'number') return out;
  const w = Math.max(680, Math.round(saved.w || defW));
  const h = Math.max(460, Math.round(saved.h || defH));
  out.maximized = !!saved.maximized;
  let area = null;
  try {
    const displays = screen.getAllDisplays();
    const same = displays.filter(function (d) { return String(d.id) === String(saved.display); })[0];
    const inter = displays.filter(function (d) {
      const a = d.workArea;
      return saved.x < a.x + a.width && saved.x + w > a.x && saved.y < a.y + a.height && saved.y + h > a.y;
    })[0];
    if (same && inter && same.id === inter.id) area = same.workArea;
    else if (inter) area = inter.workArea;
    if (!area) {
      const wa = screen.getPrimaryDisplay().workArea;
      out.bounds = {
        x: Math.round(wa.x + Math.max(0, (wa.width - Math.min(w, wa.width)) / 2)),
        y: Math.round(wa.y + Math.max(0, (wa.height - Math.min(h, wa.height)) / 2)),
        width: Math.min(w, wa.width),
        height: Math.min(h, wa.height)
      };
      out.clamped = true;
      return out;   // 副屏不在了 → 主屏居中
    }
  } catch (e) { return out; }
  out.bounds = {
    x: Math.round(Math.min(Math.max(saved.x, area.x), Math.max(area.x, area.x + area.width - w))),
    y: Math.round(Math.min(Math.max(saved.y, area.y), Math.max(area.y, area.y + area.height - h))),
    width: w,
    height: h
  };
  return out;
}

// ---- 全局兜底：任何未捕获异常都写日志 + 弹一次可见提示，绝不"静默打不开" ----
// 目的：以前一旦启动流程里抛错，表现就是"点了没反应/窗口不出来"，很难查。
// 现在任何致命错误都会：① 写进 server.log ② 弹一次错误框（含日志路径与回滚提示）。
let fatalShown = false;
function reportFatal(where, err) {
  const detail = (err && (err.stack || err.message)) || String(err);
  try { log('[FATAL] ' + where + ': ' + detail); } catch (e) { warnOnce("main", e) }
  if (fatalShown) return;
  fatalShown = true;
  try {
    dialog.showErrorBox(
      'DSH 引擎 出错（已记录日志）',
      where + '\n\n' + String(detail).slice(0, 1200) +
      '\n\n日志：' + LOG_FILE +
      '\n回滚：把 data\\backups\\gui-<最新> 里的文件覆盖回来即可。'
    );
  } catch (e) { warnOnce("main", e) }
}
process.on('uncaughtException', function (err) { reportFatal('主进程未捕获异常', err); });
process.on('unhandledRejection', function (reason) { reportFatal('主进程未处理的 Promise 拒绝', reason); });

function sleep(ms) {
  return new Promise(function (r) { setTimeout(r, ms); });
}

function probe() {
  return new Promise(function (resolve) {
    const req = http.get(BASE + '/', { timeout: 1500 }, function (res) {
      res.resume();
      resolve(true);
    });
    req.on('error', function () { resolve(false); });
    req.on('timeout', function () { req.destroy(); resolve(false); });
  });
}

// 从 dsh web 输出中解析 token 与完整 URL
function captureToken(text) {
  const m = String(text).match(new RegExp('http:\\/\\/127\\.0\\.0\\.1:' + DSH_PORT + '\\/\\?token=([A-Za-z0-9_\\-]+)'));
  if (m && m[1]) {
    harnessToken = m[1];
    // 2026-11-18：微信通道复用 工具\dispatch-common.mjs 的 getCookie；它读 DSH_TOKEN。
    // token 本身仍只在内存，只是让同一进程内的适配器能取到（子进程会由 scriptEnv 显式注入）。
    process.env.DSH_TOKEN = m[1];
    // 2026-11-14 · 别把 token 本体写进日志（原来这行是明文的第二处泄漏，log() 的脱敏只管 token=xxx 形态）
    log('[token] captured（长度 ' + m[1].length + '）');
    // 2026-11-25 · 引擎 home 里的 .web-token：CLI 侧（人格会话里跑 dispatch.mjs / create-session.mjs）没有 DSH_TOKEN，
    //   日志又已脱敏，只能靠这一份本机文件换 cookie。⛔ 已在 .gitignore / 发布前检查里挡掉，绝不入库。
    writeWebToken(m[1]);
  }
}

// token 落盘（仅本机、仅本目录）：CLI 与「对话里自己派发」都靠它换 cookie
function writeWebToken(token) {
  try {
    const f = path.join(DSH_HOME, '.web-token');
    fs.mkdirSync(DSH_HOME, { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ token: token, port: DSH_PORT, pid: process.pid, at: new Date().toISOString() }, null, 0), 'utf8');
  } catch (ex) {
    log('[token] 写 .web-token 失败：' + ((ex && ex.message) || ex));
  }
}

// ---- 启动进度（渲染层加载页用）----
let lastBoot = { stage: 'init', pct: 0, text: '准备中…', detail: '', ts: Date.now() };
function sendBoot(patch) {
  lastBoot = Object.assign({}, lastBoot, patch, { ts: Date.now() });
  try { broadcast('boot:progress', lastBoot); } catch (e) { warnOnce("main", e) }
  return lastBoot;
}

// 已构建的 CLI 入口：可跳过 cmd.exe → pnpm → tsx 三层转译，作为 pnpm 起不来时的兜底
// 2026-11-14：原来只认源码版 apps/cli/lib/bin.js，打包版引擎（引擎/lib/bin.js）命中不到 ⇒ 兜底永远不可用。
//   现在两套布局都认，与 selfcheck.mjs 的 ENGINE_BINS 同源。
//   ⚠ 实测（见下方 plans 处注释）本机 pnpm 比内置入口更快，所以它只当兜底、不再排第一。
const CLI_CANDS = [
  path.join(HARNESS_DIR, 'apps', 'cli', 'lib', 'bin.js'),   // 源码版
  path.join(HARNESS_DIR, 'lib', 'bin.js')                    // 打包版
];
// ⚠ 这个函数必须每次现算：安装版首启是「先缺引擎 → 运行中装好 → 再启动」，
//   模块加载时算成常量会把路径钉在 apps/cli/lib/bin.js（打包版永远命中不到）⇒ 装好也走 pnpm。
function cliBuiltNow() {
  for (const p of CLI_CANDS) { try { if (fs.existsSync(p)) return p; } catch (e) { warnOnce('main', e) } }
  return CLI_CANDS[0];
}

// 引擎来源：默认用随壳分发的 bundled 引擎，开了 fork 才用自定义引擎。
// 为什么要开关：fork 版是二次开发用的（带 workbench 定制层），出问题时必须能一条配置切回去，
//   不允许靠改代码回滚。优先级：env > 机器配置.json > 默认 bundled。
// 为什么 fork 失败不能回落到 bundled：那会让界面跑着另一个引擎而用户以为在用 fork，
//   比直接起不来更糟。所以 fork 模式下 plans 只有一条，失败就明确报错。
function engineLaunch() {
  let cfg = {};
  try {
    const f = process.env.DSH_MACHINE_FILE || path.join(__dirname, '..', '引擎数据', '.dsh', '机器配置.json');
    cfg = JSON.parse(fs.readFileSync(f, 'utf8')) || {};
  } catch (e) { warnOnce('main', e) }
  const bundled = {
    variant: 'bundled', cwd: HARNESS_DIR, bin: cliBuiltNow(), needsTsx: false, dir: HARNESS_DIR,
    version: String(cfg.engineVersion || '')
  };
  const want = String(process.env.DSH_ENGINE_VARIANT || cfg.engineVariant || 'bundled').toLowerCase();
  if (want !== 'fork') return bundled;
  const dir = String(process.env.DSH_ENGINE_FORK_DIR || cfg.forkEngineDir || '').trim();
  if (!dir || !fs.existsSync(dir)) {
    log('[boot] 配了 fork 但目录不在：' + (dir || '(没配 forkEngineDir)') + ' ⇒ 退回 bundled');
    return Object.assign({}, bundled, { fallbackWhy: 'fork 目录不存在' });
  }
  // 版本号从 fork 自己的 package.json 现读：导出清单里的「引擎版本」要跟真跑的一致
  let version = '';
  try { version = String(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version || '') } catch (e) { warnOnce('main', e) }
  // 优先构建产物（快）；没有就跑 TS 源码（tsx 现转译，慢但不用先 build）
  const profile = String(process.env.DSH_ENGINE_PROFILE || cfg.forkEngineProfile || 'workbench').trim();
  const built = path.join(dir, 'apps', 'cli', 'lib', 'bin.js');
  if (fs.existsSync(built)) return { variant: 'fork', cwd: dir, bin: built, needsTsx: false, dir, profile, version };
  const src = path.join(dir, 'apps', 'cli', 'src', 'bin.ts');
  if (fs.existsSync(src)) return { variant: 'fork', cwd: dir, bin: src, needsTsx: true, dir, profile, version };
  log('[boot] fork 目录里既没构建产物也没源码入口 ⇒ 退回 bundled：' + dir);
  return Object.assign({}, bundled, { fallbackWhy: 'fork 入口不存在' });
}

function serverSpawnEnv() {
  const env = Object.assign({}, process.env);
  env.Path = NPM_BIN + ';' + (env.Path || '');
  // DSH_HOME 显式指向 D 盘项目目录（数据盘隔离：会话/存储/缓存绝不落 C 盘）。
  // 不设置的话 dsh 默认用 <用户目录>\<user>\.dsh，导致历史会话在界面里"消失"。
  env.DSH_HOME = DSH_HOME;
  env.DSH_MACHINE_FILE = process.env.DSH_MACHINE_FILE || MACHINE_FILE_EARLY;
  env.DSH_WORKSPACE = process.env.DSH_WORKSPACE || WORKSPACE_DIR;
  // workbench 定制层的三处入参（bundled 引擎忽略它们，fork 引擎靠它读真源）
  env.WORKBENCH_MEMORY_ROOT = process.env.WORKBENCH_MEMORY_ROOT || path.join(DSH_HOME, '场景记忆');
  env.WORKBENCH_PET_SETTINGS = process.env.WORKBENCH_PET_SETTINGS || path.join(SHELL_DATA_DIR, 'pet', '设置.json');
  env.WORKBENCH_CAPABILITY_OUT = process.env.WORKBENCH_CAPABILITY_OUT || path.join(SHELL_DATA_DIR, '引擎能力.json');
  // 「现在在哪个工位」：壳在切场景时写，场景记忆插件读它决定注入哪份 §〇 + 场景卡。
  // 8 个面板共用一条会话（一个人），靠这一条区分当前工作面；不写就回落 preset 里的静态 sceneDir。
  env.WORKBENCH_SCENE_STATE = process.env.WORKBENCH_SCENE_STATE || path.join(SHELL_DATA_DIR, '当前场景.json');
  // 导出清单里的「引擎版本」要跟真跑的一致：fork 版从它自己的 package.json 读
  env.DSH_ENGINE_VERSION = process.env.DSH_ENGINE_VERSION || engineLaunch().version;
  return env;
}

// 统一挂上 stdout/stderr/exit 处理（解析 token + 写日志）
function wireServerProc(proc) {
  proc.stdout.on('data', function (d) {
    const s = String(d);
    captureToken(s);
    log('[out] ' + s.trim());
  });
  proc.stderr.on('data', function (d) {
    const s = String(d);
    captureToken(s);
    log('[err] ' + s.trim());
  });
  proc.on('exit', function (code) { log('[server exited] code=' + code); });
  return proc;
}

// 解析可用的 node 可执行文件（优先系统 node，其次 Electron 以纯 Node 模式运行自身）
// harness 要求 node ^22.19 || >=24
let cachedNodeExe = null;
function resolveNodeExe() {
  if (cachedNodeExe !== null) return cachedNodeExe;
  cachedNodeExe = '';
  if (process.env.DSH_NODE) {
    try { if (fs.statSync(process.env.DSH_NODE).isFile()) { cachedNodeExe = process.env.DSH_NODE; return cachedNodeExe; } } catch (e) { warnOnce("main", e) }
  }
  // 2026-11-14 修：自检按 机器配置.json 的 nodeExe 判 Node 版本（引擎要求 >=24.9），主进程却只扫 PATH
  //   ⇒ PATH 里先命中 22.x（沙箱 / 旧装 / 别的工具自带）时，引擎跑在低版本 node 上而自检仍是绿的。
  //   顺序固定为：DSH_NODE > 机器配置 nodeExe > PATH > Electron 内置 Node。
  try {
    const cfgFile = process.env.DSH_MACHINE_FILE || path.join(__dirname, '..', '引擎数据', '.dsh', '机器配置.json');
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    if (cfg && cfg.nodeExe && fs.statSync(cfg.nodeExe).isFile()) { cachedNodeExe = cfg.nodeExe; return cachedNodeExe; }
  } catch (e) { warnOnce("main", e) }
  // 安装版：PATH 里的 Node 版本不可控（旧装 / 别的工具自带 22.x），而 Electron 自带 24.18 已满足
  //   `engines.node >=24.9`。所以不进 PATH，直接返回空串 ⇒ 调用方用 ELECTRON_RUN_AS_NODE 跑。
  if (PACKAGED) {
    log('[boot] 安装版使用 Electron 内置 Node（24.18），不扫 PATH');
    return cachedNodeExe;
  }
  const dirs = String(process.env.Path || process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    const p = path.join(d, 'node.exe');
    try { if (fs.statSync(p).isFile()) { cachedNodeExe = p; return cachedNodeExe; } } catch (e) { warnOnce("main", e) }
  }
  log('[boot] 未找到系统 node，将用 Electron 的 Node 模式直跑');
  return cachedNodeExe;
}

// 方式一（首选）：直跑入口（无 cmd / 无 pnpm）；fork 引擎可能还要 tsx 现转译
function spawnServerDirect() {
  const env = serverSpawnEnv();
  const nodeExe = resolveNodeExe();
  const L = engineLaunch();
  // 两种引擎的启动参数不同，别混：
  //   bundled  → `dsh web ...`（web 是 app 名）
  //   fork     → `dsh --profile workbench ...`（profile 自己决定 surface；把 web 跟在
  //              --profile 后面会被当成多余参数报 too many arguments，实测踩过）
  const tail = L.variant === 'fork'
    ? ['--profile', L.profile, '--no-open', '--port', DSH_PORT]
    : ['web', '--no-open', '--port', DSH_PORT];
  let cmd, args;
  if (nodeExe) {
    cmd = nodeExe;
  } else {
    // Electron 二进制以纯 Node 运行（内置 Node 24.18，满足 engines 要求）
    env.ELECTRON_RUN_AS_NODE = '1';
    cmd = process.execPath;
  }
  args = (L.needsTsx ? ['--import', 'tsx/esm', L.bin] : [L.bin]).concat(tail);
  log('[boot] direct(' + L.variant + '): ' + cmd + ' ' + args.join(' '));
  return wireServerProc(spawn(cmd, args, {
    cwd: L.cwd,
    env: env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  }));
}

// 方式二（兜底）：原来的 pnpm 脚本（走 tsx 实时转译，慢但兼容性最好）
function spawnServerPnpm() {
  return wireServerProc(spawn('cmd.exe', ['/c', PNPM_CMD + ' dsh web --no-open --port ' + DSH_PORT], {
    cwd: HARNESS_DIR,
    env: serverSpawnEnv(),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  }));
}

// 引擎是不是**别人**拉起来的（我们只是复用）：
//   true ⇒ 我们看不到它启动时打印的 token，日志历史里的 token 也只对"我们自己拉起的那次"有效；
//   引擎在外部重启后旧 token 立刻失效（实测白屏 `dsh web authentication required`）。
//   所以复用外部引擎时，主界面改走本机保命入口 `http://127.0.0.1:<SITE_PORT>/chat`（实时用当前 token 跳转）。
let engineIsForeign = false
let engineAutoLocalTried = false
const LOCAL_ENGINE_DIRS = [
  path.join(path.dirname(process.execPath), '引擎包'),
  path.join(DATA_HOME, '引擎包')
]
const BOOT_FAIL_FILE = path.join(SHELL_DATA_DIR, 'engine-boot-fail.json')

function bumpBootFail() {
  let n = 0
  try { n = Number(JSON.parse(fs.readFileSync(BOOT_FAIL_FILE, 'utf8')).count) || 0 } catch { /* first */ }
  n += 1
  try { fs.writeFileSync(BOOT_FAIL_FILE, JSON.stringify({ count: n, at: new Date().toISOString() }, null, 2) + '\n', 'utf8') } catch { /* ignore */ }
  return n
}
function resetBootFail() {
  try { fs.writeFileSync(BOOT_FAIL_FILE, JSON.stringify({ count: 0, at: new Date().toISOString() }, null, 2) + '\n', 'utf8') } catch { /* ignore */ }
}

/**
 * 引擎成功启动后，把当前配置标成“正常点”（2026-10-21 宿主：升级卡死后要能回到上次能用）。
 * 只备份 17 个启动配置，不碰源码/构建；失败静默，不影响启动。
 */
function markEngineGood() {
  try {
    const tool = path.join(__dirname, '..', '工具', 'engine-snapshot.mjs');
    if (!fs.existsSync(tool)) return;
    topbarSvc.topbarRunAsync(tool, ['--save', '--quiet'], 120000).then(function (r) {
      if (r && r.ok) log('[engine] 已更新“正常点”配置快照');
      else log('[engine] 正常点快照失败: ' + String((r && r.out) || '').slice(0, 160));
    });
  } catch (e) { log('[engine] 正常点快照异常: ' + String((e && e.message) || e)); }
}

async function startServer() {
  sendBoot({ stage: 'check', pct: 6, text: '检查引擎状态…', detail: '' });
  if (await probe()) {
    log('reuse: port already listening');
    engineIsForeign = true;
    // 端口已在监听时，token 只能尝试从日志历史里找（仅当"我们自己曾拉起过它"时才对）
    if (!harnessToken) {
      const hist = fs.existsSync(LOG_FILE) ? fs.readFileSync(LOG_FILE, 'utf8') : '';
      const m = hist.match(/token=([A-Za-z0-9_\-]+)/);
      if (m) {
        harnessToken = m[1];
        process.env.DSH_TOKEN = m[1];
      }
    }
    log('[engine] 复用外部引擎 ⇒ 主界面走保命入口 http://127.0.0.1:' + SITE_PORT + '/chat（token 每次实时转发，永远是最新的）');
    sendBoot({ stage: 'ready', pct: 92, text: '引擎已就绪', detail: '复用正在运行的实例' });
    resetBootFail();
    markEngineGood();
    return true;
  }
  // 2026-11-20 首启 / 安装包：引擎目录空着时，下面两套启动方式都注定失败
  //   （pnpm 脚本要本机 pnpm；内置入口要 引擎\lib\bin.js）⇒ 不空转 90 秒，直接把启动页交给「下载引擎」。
  //   下载完成后由 engine:download / boot:retry 重新进本函数。
  const eng = engineBoot.detect(HARNESS_DIR);
  if (!eng.ok) {
    log('[engine] 未就位：' + eng.text + '（' + HARNESS_DIR + '）');
    // 1. 安装器会把安装器同目录的 引擎-*.tar.gz 拷到 安装目录\引擎包\；
    //    数据根也允许预置一份（%LOCALAPPDATA%\胡闹的工作台\引擎包）。找到就直接装，不再让用户手点选包。
    const localPkg = engineBoot.findLocalPackage(LOCAL_ENGINE_DIRS);
    if (localPkg && !engineAutoLocalTried) {
      engineAutoLocalTried = true;
      engineDownloading = true;
      log('[engine] 发现本地引擎包：' + localPkg.file + '（' + (localPkg.bytes / 1048576).toFixed(1) + ' MB）');
      sendBoot({
        stage: 'engine-install', pct: 0,
        text: '发现本地引擎包，正在校验…',
        detail: localPkg.name
      });
      (async function () {
        try {
          const sha = await engineBoot.sha256File(localPkg.file, function (p) {
            sendBoot({
              stage: 'engine-install', pct: Math.round((p.pct || 0) * 0.8),
              text: '校验本地引擎包…',
              detail: localPkg.name + ' · ' + (p.bytes / 1048576).toFixed(1) + ' MB'
            });
          });
          log('[engine] 本地包校验完成（sha256 ' + sha.slice(0, 12) + '…），开始解包安装');
          const r = await installEngineThenStart({ ok: true, url: localPkg.file, sha256: sha, version: '', origin: ['local-auto'] }, true);
          if (r && r.ok) {
            log('[engine] 本地引擎包装好：v' + (r.version || '?') + '，清理安装包副本');
            try { fs.unlinkSync(localPkg.file); } catch (e) { log('[engine] 安装包副本删不掉（不挡运行）：' + e.message); }
            try { fs.rmdirSync(path.dirname(localPkg.file)); } catch (e) { log('[engine] 引擎包目录还有别的文件，保留：' + e.message); }
          } else {
            log('[engine] 本地引擎包安装失败：' + String((r && r.err) || '未知'));
          }
        } catch (e) {
          log('[engine] 本地引擎包安装异常：' + ((e && e.message) || String(e)));
          sendBoot({ stage: 'engine-missing', pct: 0, text: '本地引擎包安装失败', detail: (e && e.message) || String(e) });
        } finally {
          engineDownloading = false;
        }
      })();
      return false;
    }
    sendBoot({
      stage: 'engine-missing', pct: 0,
      text: '未检测到 DSH 引擎',
      detail: eng.text + ' · 首次启动需要引擎包（安装器同目录的 引擎-*.tar.gz 会自动装载）'
    });
    return false;
  }
  const plans = [];
  // 2026-11-14 实测（同条件：真 DSH_HOME + 3099 端口，各两次）：pnpm 脚本 14.1s / 12.9s，内置入口 20.6s / 20.3s。
  //   结论：本机 pnpm 反而更快 —— 内置入口要先过 @deepseek-ai/dsh-app-boot 的整棵扫描才起服务。
  //   ⛔ 别再凭"跳过三层转译就一定更快"把顺序调回去；要改先按上面方式各测两次。
  // 2026-11-21 安装版：机器上没有 pnpm，走 pnpm 计划只会白等 90 秒 ⇒ 直接走内置入口。
  // fork 模式下只有一条路：不拿 bundled 的 pnpm 兜底，否则界面跑的是另一个引擎而用户不知道
  const L0 = engineLaunch();
  if (L0.variant === 'fork') {
    plans.push({ label: 'fork 引擎', detail: '自定义引擎 · ' + L0.dir, spawn: spawnServerDirect, budget: 120 });
  } else if (PACKAGED && fs.existsSync(cliBuiltNow())) {
    plans.push({ label: '内置入口', detail: 'CLI 构建产物（安装版首选）', spawn: spawnServerDirect, budget: 60 });
  } else {
    plans.push({ label: 'pnpm 脚本', detail: 'pnpm dsh web（tsx 转译）', spawn: spawnServerPnpm, budget: 90 });
    if (fs.existsSync(cliBuiltNow())) {
      plans.push({ label: '内置入口', detail: 'CLI 构建产物（pnpm 不可用时兜底）', spawn: spawnServerDirect, budget: 45 });
    }
  }

  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i];
    sendBoot({ stage: 'spawn', pct: 12, text: '正在启动 Harness 引擎…', detail: plan.detail });
    serverProc = plan.spawn();
    const proc = serverProc;
    const t0 = Date.now();
    log('[boot] 引擎已拉起 pid=' + (proc.pid || '?'));
    let waitLogAt = 0;
    while ((Date.now() - t0) < plan.budget * 1000) {
      await sleep(300);   // 300ms 轮询：引擎就绪后最多 0.3s 就能进入下一步（原来 1s）
      // 2026-11-24 · 冷启动可观测性：每 5s 留一行，区分「引擎还没 listen」与「主进程被同步任务堵住没跑到 probe」
      const waited = Date.now() - t0;
      if (waited - waitLogAt >= 5000) {
        waitLogAt = waited;
        log('[boot] 等待引擎 ' + (waited / 1000).toFixed(1) + 's（pid 存活=' + (proc.exitCode === null) + '）');
      }
      if (await probe()) {
        const secs = ((Date.now() - t0) / 1000).toFixed(1);
        log('engine ready in ' + secs + 's via ' + plan.label);
        sendBoot({ stage: 'ready', pct: 92, text: '引擎已就绪，正在加载界面…', detail: plan.label + ' · ' + secs + 's' });
        resetBootFail();
        markEngineGood();
        // 引擎就绪后异步巡检一次缓存体积（8s 后跑，不跟启动抢 IO、不自动删）
        if (!CACHE_HINT_SCHEDULED) {
          CACHE_HINT_SCHEDULED = true;
          setTimeout(function () { maybeHintCacheSize(); }, 8000);
        }
        // 面板会话自愈：等引擎把会话存储落盘后 2s 再扫，避免刚建就判定不存在
        setTimeout(function () { autoMaint.healSessionBindings(); }, 2000);
        return true;
      }
      if (proc.exitCode !== null) {
        log(plan.label + ' exited early (code=' + proc.exitCode + ')');
        sendBoot({ stage: 'spawn', pct: 14, text: '该启动方式未成功，正在尝试兜底…', detail: plan.label + ' 退出（code ' + proc.exitCode + '）' });
        break;
      }
      const el = (Date.now() - t0) / 1000;
      const pct = Math.min(88, 14 + Math.round((el / plan.budget) * 74));
      sendBoot({ stage: 'wait', pct: pct, text: '引擎启动中…', detail: plan.detail + ' · ' + el.toFixed(0) + 's' });
    }
    killServer();
  }
  sendBoot({ stage: 'error', pct: 100, text: '引擎启动失败', detail: '可点「重试」，或查看 server.log' });
  try {
    const n = bumpBootFail()
    log('[engine] start failed, consecutive=' + n)
    // 连续两次起不来：自动回退到上一次“正常点”配置，再让用户点重试。
    if (n >= 2) {
      const tool = path.join(__dirname, '..', '工具', 'engine-snapshot.mjs')
      if (fs.existsSync(tool)) {
        log('[engine] 连续失败 ⇒ 自动回退引擎配置正常点')
        topbarSvc.topbarRunAsync(tool, ['--restore', '--yes'], 120000).then(function (r) {
          log('[engine] 自动回退' + (r && r.ok ? '完成' : '失败: ' + String((r && r.out) || '').slice(0, 160)))
        })
        resetBootFail()
      }
    }
  } catch (e) { log('[engine] boot-fail 计数异常: ' + String((e && e.message) || e)) }
  return false
}

function killServer() {
  if (serverProc) {
    try {
      spawnSync('taskkill', ['/pid', String(serverProc.pid), '/T', '/F'], { windowsHide: true });
    } catch (e) { warnOnce("main", e) }
    serverProc = null;
  }
}

// ---- 场景标签顺序：读 / 写 / 应用（见 SCENE_ORDER_FILE 处的说明）----
function readSceneTabOrder() {
  try {
    const j = JSON.parse(fs.readFileSync(SCENE_ORDER_FILE, 'utf8'));
    if (j && Array.isArray(j.ids)) return j.ids.filter((x) => typeof x === 'string' && x);
  } catch (e) { warnOnce("main", e) }
  return [];
}
function saveSceneTabOrder(ids) {
  const clean = [];
  for (const raw of (Array.isArray(ids) ? ids : [])) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!id || clean.indexOf(id) >= 0) continue;   // 去空、去重
    clean.push(id);
    if (clean.length >= 200) break;                // 上限：坏数据也写不爆文件
  }
  try {
    fs.mkdirSync(path.dirname(SCENE_ORDER_FILE), { recursive: true });
    fs.writeFileSync(SCENE_ORDER_FILE, JSON.stringify({
      version: 1, savedAt: new Date().toISOString(), ids: clean
    }, null, 2));
  } catch (e) { log('[tabs] 保存场景标签顺序失败: ' + ((e && e.message) || e)); }
  return clean;
}
/** 按存下来的顺序排：已删掉的场景自动丢、新场景按 json 自然序追加在后面；标了 first 的场景固定在最前。 */
function applySceneTabOrder(list) {
  const saved = readSceneTabOrder();
  if (!saved.length) return list;
  const byId = {};
  list.forEach((s) => { byId[s.id] = s; });
  const ordered = saved.map((id) => byId[id]).filter(Boolean)
    .concat(list.filter((s) => saved.indexOf(s.id) < 0));
  return ordered.filter((s) => s.first).concat(ordered.filter((s) => !s.first));
}

// ---- 读取场景配置（scenarios/*.json）----
function listScenarios() {
  const out = [];
  if (!fs.existsSync(SCENARIOS_DIR)) return out;
  for (const f of fs.readdirSync(SCENARIOS_DIR).sort()) {
    if (f.startsWith('_')) continue;   // 客户版：_模板-*.json 不参与场景列表
    if (!f.endsWith('.json')) continue;
    try {
      const s = JSON.parse(fs.readFileSync(path.join(SCENARIOS_DIR, f), 'utf8'));
      if (s && s.id) out.push({ id: s.id, name: s.name, description: s.description || '', first: !!s.first });
    } catch (e) { warnOnce("main", e) }
  }
  // 在这里就排好 ⇒ 任何消费方（主窗口标签栏 / 独立场景窗口 / 以后的新界面）拿到的顺序天然一致
  return applySceneTabOrder(out);
}

function getScenario(id) {
  const f = path.join(SCENARIOS_DIR, id + '.json');
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; }
}

// ---- 多公司模板支持：当前场景的 meta（可覆盖 SSH/服务/映射/日志/网址）----
// meta 缺省 → 全部回落 oa.db 全局配置（原有场景行为不变）
let oaActiveScenario = 'oa-ops';
function scenarioMeta(sid) {
  const s = getScenario(sid || oaActiveScenario);
  return (s && s.meta && typeof s.meta === 'object') ? s.meta : {};
}
function applyOaScenario(sid) {
  const id = String(sid || '').trim();
  if (!id) return { ok: false, err: '缺少场景 id' };
  oaActiveScenario = id;
  const m = scenarioMeta(id);
  try { oaSsh.setMeta(m); } catch (e) { warnOnce("main", e) }
  if (oaMod && oaMod.invalidate) oaMod.invalidate();   // 切场景后所有采集缓存作废（不同公司数据不能混）
  const sc = getScenario(id);
  return {
    ok: true,
    id: id,
    name: (sc && sc.name) || id,
    company: m.company || '',
    hasMeta: !!(m && Object.keys(m).length),
    ssh: { host: (m.ssh && m.ssh.host) || oaStore.getConfig('ssh.host') || '', user: (m.ssh && m.ssh.user) || oaStore.getConfig('ssh.user') || '' }
  };
}

// ---- 本机配置：端口、工具路径等（机器配置.json 只读；⛔ 不写入）----
const MACHINE_FILE = MACHINE_FILE_EARLY;
function readMachineConfig() {
  try {
    const j = JSON.parse(fs.readFileSync(MACHINE_FILE, 'utf8'));
    return (j && typeof j === 'object') ? j : {};
  } catch (e) { return {}; }
}
const MACHINE = readMachineConfig();

function startSiteServer() {
  if (siteServer) return;
  siteServer = http.createServer(function (req, res) {
    const u = decodeURIComponent((req.url || '/').split('?')[0]);
    // 保命入口：http://127.0.0.1:31238/chat → 用**当前** token 跳到引擎对话页。
    // 为什么需要：引擎每次启动都会随机生成新 token（见引擎源码 packages/client/connection/README.md），
    // 所以「带 token 的收藏网址」一重启就 401。这个固定入口只要工作台在跑就总能进对话。
    if (u === '/chat' || u === '/chat/') {
      const t = harnessToken;
      if (t) {
        res.writeHead(302, { Location: BASE + '/?token=' + t, 'Cache-Control': 'no-store' });
        res.end('redirecting to chat...');
      } else {
        // 引擎还没起来 / 还没抓到 token：给一个会自动重试的提示页，而不是 401 白屏
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('<!doctype html><meta charset="utf-8"><title>等待引擎…</title>' +
          '<body style="background:#0b0d12;color:#e6e8ee;font:14px/1.8 system-ui;padding:40px">' +
          '<h2>引擎还没就绪</h2><p>工作台正在启动 Harness 引擎（或还没拿到本次启动令牌）。</p>' +
          '<p>这个页面<b>不再自动刷新</b>；看到引擎起来后，点下面按钮重新检查。</p>' +
          '<p><a href="" style="display:inline-block;padding:9px 18px;border:1px solid #3b82f6;border-radius:8px;color:#93c5fd;text-decoration:none">🔄 重新检查</a></p>' +
          '<p style="color:#64748b;font-size:12px">2026-11-01 起改为手动重试</p></body>');
      }
      return;
    }
    // 其它路径一律 404：个人站官网预览与 /__community/ 社区站预览已于 2026-11-12 删除；
    // 桌宠 Live2D 面板（/petlive2d/*）于 2026-11-23 移除。
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('not found');
  });
  // ★ 2026-09-26：同一台机上可能同时跑着两个壳（dev 工作台 + 安装版）⇒ 31238 只能被一个占住。
  //   占不到的那个**安静退让**（原来会抛未捕获的 EADDRINUSE 刷日志），保命入口/官网预览由占住的那个提供；
  //   它自己取主界面地址时走 http://127.0.0.1:31238/chat（见下方 harness:url）⇒ 照样能进官方主界面。
  // ★ 2026-09-26：同一台机上可能同时跑着两个壳（dev 工作台 + 安装版）⇒ 31238 只能被一个占住。
  //   占不到的那个**安静退让**（原来会抛未捕获的 EADDRINUSE 刷日志），保命入口由占住的那个提供；
  //   它自己取主界面地址时走 http://127.0.0.1:31238/chat（见下方 harness:url）⇒ 照样能进官方主界面。
  siteServer.on('error', function (e) {
    log('[site] 端口 ' + SITE_PORT + ' 没占上（' + ((e && e.code) || e) + '）⇒ 本实例让给已在跑的那个壳；'
      + '保命入口继续由它提供，主界面仍走 http://127.0.0.1:' + SITE_PORT + '/chat');
    siteServer = null;
  });
  siteServer.listen(SITE_PORT, '127.0.0.1', function () {
    log('[site] 保命入口服务已启动: http://127.0.0.1:' + SITE_PORT + '（/chat）');
  });
}

// （2026-11-12 删除）个人站场景的 collectSiteContext / buildSiteSystem 已随场景一并移除：
//   两者原先只服务 personal-site 面板（前者给面板填标题/自媒体账号，后者拼个人站 AI 的系统提示），
//   buildSiteSystem 已无任何调用点，collectSiteContext 只被 site:info 调用；面板与 IPC 均已删除。


// 建窗口：opts = { isMain, scene, saved }
//   isMain=true  → 主窗口（场景标签页齐全，行为与以前完全一致）
//   isMain=false → 「场景分离窗口」：只渲染 opts.scene 这一个场景，隐藏场景标签栏（渲染层按 URL 的 solo=1 处理）
function createWindow(opts) {
  opts = opts || {};
  const isMain = !!opts.isMain;
  const scene = String(opts.scene || '');
  const defW = isMain ? 1380 : 1220;
  const defH = isMain ? 900 : 840;
  const fit = fitSavedBounds(opts.saved, defW, defH);
  const bounds = fit.bounds || { width: defW, height: defH };
  const winOpts = {
    width: bounds.width,
    height: bounds.height,
    minWidth: 1000,
    minHeight: 660,
    title: isMain ? 'DSH 引擎' : (sceneNameOf(scene) + ' · 胡闹的工作台'),
    autoHideMenuBar: true,
    frame: false,
    // 2026-11-19：视觉分层后默认浅色画布 #e9edf2（渲染层 applyTheme 会再按实际主题同步一次）
    backgroundColor: '#e9edf2',
    icon: path.join(__dirname, 'icon.ico'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true
    }
  };
  if (typeof bounds.x === 'number' && typeof bounds.y === 'number') { winOpts.x = bounds.x; winOpts.y = bounds.y; }
  const win = new BrowserWindow(winOpts);
  win.kunRole = isMain ? 'main' : 'scene';
  win.kunScene = isMain ? '' : scene;
  // 网页版 AI 桥的派发目标：记住"最后被聚焦的窗口"——分离窗口也是一整套壳（自带 preload+渲染器+桥），
  // 任务千万不能广播（旧版本桥会抢单，界面里看到的却一直是新代码，极难排查）。
  win.on('focus', function () { lastFocusedWin = win; });
  if (isMain) lastFocusedWin = win;
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', function () {
    win.show();
    if (fit.maximized) { try { win.maximize(); } catch (e) { warnOnce("main", e) } }
    if (isMain) log('[boot] 窗口可见耗时 ' + (Date.now() - APP_T0) + 'ms');
    else log('[win] 场景窗口已打开: ' + scene + (fit.clamped ? '（原屏幕已不在，已夹回主屏）' : ''));
  });
  win.webContents.setWindowOpenHandler(function (details) {
    if (/^https?:/i.test(details.url) || /^mailto:/i.test(details.url)) shell.openExternal(details.url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', function (e, url) {
    // 只允许：引擎地址(DSH_PORT) + GUI 自己目录下的 file:// 页面。
    // 其余一律拦截 —— 这样"把文件拖到窗口上"不会把界面导航到那个文件（观感像闪退）。
    // 注意：主进程主动 loadFile 不会触发 will-navigate，所以启动不受影响。
    const u = String(url);
    const ownDir = __dirname.replace(/\\/g, '/').toLowerCase();
    const isOwnFile = u.indexOf('file://') === 0 && decodeURIComponent(u).toLowerCase().indexOf(ownDir) >= 0;
    if (u.indexOf(BASE) !== 0 && !isOwnFile) {
      e.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });
  win.on('close', function () {
    // 关之前先把几何记下来：主窗口关闭时还要连带关闭分离窗口，那一刻它们的位置已经取不到了
    noteWindowRect(win);
    if (isMain) { quitRequested = true; saveWinLayout(); }
  });
  win.on('closed', function () {
    if (isMain) {
      mainWindow = null;
      quitRequested = true;
      // 主窗口关闭 = 整个应用退出（用户选定的行为）：连带关掉分离窗口
      for (const w of detachWindows.slice()) { try { w.close(); } catch (e) { warnOnce("main", e) } }
    } else {
      const i = detachWindows.indexOf(win);
      if (i >= 0) detachWindows.splice(i, 1);
      // 用户主动关掉某个场景窗口 = 下次启动不再恢复它；整个应用退出时则保留布局
      if (!quitRequested && win.kunScene) delete layoutCache.detached[win.kunScene];
      saveWinLayout();
      notifyWindowsChanged();
    }
  });
  // 窗口移动 / 缩放：工业软件内置窗与外挂面板要跟着 GUI 走
  win.on('move', function () { scheduleAppwFollow(win); noteWindowRect(win); saveWinLayoutSoon(); });
  win.on('resize', function () { scheduleAppwFollow(win); noteWindowRect(win); saveWinLayoutSoon(); });
  if (isMain) {
    mainWindow = win;
  } else {
    detachWindows.push(win);
    noteWindowRect(win);
    saveWinLayout();
  }
  // 分离窗口：URL 带场景 id + solo 标记 → 渲染层只画这一个场景（并隐藏场景标签栏）
  win.loadFile(
    path.join(__dirname, 'renderer', 'index.html'),
    isMain ? undefined : { query: { scene: scene, solo: '1' } }
  );
  if (!isMain) notifyWindowsChanged();
  return win;
}

// 「在新窗口打开场景」：已在独立窗口里的场景 → 把那个窗口拉到前台，不重复开
function openSceneWindow(sceneId) {
  const id = String(sceneId || '').trim();
  if (!id) return { ok: false, err: 'empty-scene' };
  // 场景 json 可能已被删/改名 → 先校验，避免开出一个空壳窗口（渲染层取不到场景就只剩空白）
  try {
    const known = listScenarios().map(function (s) { return s.id; });
    if (known.indexOf(id) < 0) return { ok: false, err: 'unknown-scene', scene: id };
  } catch (e) { warnOnce("main", e) }
  const exist = findSceneWindow(id);
  if (exist) {
    try {
      if (exist.isMinimized()) exist.restore();
      exist.show();
      exist.focus();
    } catch (e) { warnOnce("main", e) }
    return { ok: true, focused: true, scene: id };
  }
  createWindow({ scene: id });
  log('[win] 新开场景窗口: ' + id + '（' + sceneNameOf(id) + '）');
  return { ok: true, focused: false, scene: id };
}


// ---- 外链统一交给系统默认浏览器 → external-links.js（2026-12-01 搬出 93 行）----
require('./external-links')({ app, shell, warnOnce });

// ---- IPC：渲染层请求 token / 场景配置 ----
ipcMain.handle('harness:url', () => {
  // ★ 2026-09-26：引擎是**外部进程**时，手上的 token 可能是旧的（引擎一重启就失效 ⇒ 主界面白屏
  //   `dsh web authentication required`）。改用保命入口：由真正拉起引擎的那个工作台提供，
  //   每次请求都拿**当前** token 跳转 ⇒ 安装版/第二个壳也能稳定进主界面。
  if (engineIsForeign) return 'http://127.0.0.1:' + SITE_PORT + '/chat';
  const token = harnessToken;
  return token ? (BASE + '/?token=' + token) : (BASE + '/');
});
// ---- 保命入口基础地址（2026-11-18，桌宠 3D 面板用 @site: 前缀拼页面 URL，场景 json 不写死端口）----
ipcMain.handle('site:base', () => 'http://127.0.0.1:' + SITE_PORT + '/');
// ---- 2026-11-11：token 晚到（端口先 listen、`dsh web: …?token=` 那行后打印）----
// 引擎的打印顺序：webServer 先 listen → loader.await()（整棵插件树）→ auditStartupEntries → 才 log 带 token 的 URL。
// 而壳的 probe() 只要端口有响应（401 也算）就判"就绪"⇒ 广播 harness:ready 时 harnessToken 可能仍是 null，
// 渲染层那次 isHarnessReady() 拿到 false 就再也不重试，启动页永远停在 92%。所以这里补一段**有界等待**。
// 等不到也不静默：返回 false 并写一条日志，渲染层会继续重试，最终给失败态 +「重试」。
const HARNESS_TOKEN_WAIT_MS = 3000;      // 单次询问最多等 3s（渲染层总共等 ~10s，会问 3 轮左右）
let tokenWaitWarned = false;             // 只在第一次等不到时写日志，避免渲染层重试刷屏
function waitHarnessToken(ms) {
  if (engineIsForeign || harnessToken) return Promise.resolve(true);
  return new Promise(function (resolve) {
    const t0 = Date.now();
    const timer = setInterval(function () {
      if (engineIsForeign || harnessToken) { clearInterval(timer); resolve(true); return; }
      if (Date.now() - t0 >= ms) { clearInterval(timer); resolve(false); }
    }, 100);
  });
}
ipcMain.handle('harness:ready', async () => {
  // 1. 外部引擎（走 /chat 保命入口）或 token 已到手 ⇒ 立刻放行
  if (engineIsForeign || harnessToken) return true;
  // 2. 端口通了但 token 行还没到 ⇒ 等一会儿，等不到返回 false 交给渲染层重试
  const ok = await waitHarnessToken(HARNESS_TOKEN_WAIT_MS);
  if (ok) { tokenWaitWarned = false; return true; }   // 等到了：下次再晚到还要能重新告警
  if (!tokenWaitWarned) {
    tokenWaitWarned = true;
    log('[boot] 端口已通，但 ' + HARNESS_TOKEN_WAIT_MS + 'ms 内没解析到 token（引擎还没打印 dsh web URL）⇒ 等渲染层重试');
  }
  return false;
});

// ---- IPC：版本信息（左上角品牌区悬停显示）----
// 放主进程读的原因：版本号来自各处 package.json，渲染层没有文件系统权限；
// 运行时版本（Electron / Chromium / Node）也只有主进程能一次拿全。
ipcMain.handle('app:version', () => {
  const readVer = (p) => {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')).version || null; } catch (e) { return null; }
  };
  return {
    gui: readVer(path.join(__dirname, 'package.json')),
    engine: readVer(path.join(HARNESS_DIR, 'package.json')),
    cli: readVer(path.join(HARNESS_DIR, 'apps', 'cli', 'package.json')),
    engineDir: HARNESS_DIR,
    electron: process.versions.electron || '',
    chrome: process.versions.chrome || '',
    node: process.versions.node || '',
    app: (() => { try { return app.getVersion(); } catch (e) { return ''; } })(),
  };
});

// ---- 内嵌 Harness 面板：布局注入只在渲染层（2026-12-01 收敛）----
// 以前这里还有一份 HARNESS_CHAT_CSS / HARNESS_FIX_JS 副本（注释写着「改动必须两边同步」），
// 结果主进程那份按老规矩压单列、藏侧栏，把渲染层放开的引擎左列又盖回去 —— 左侧会话列表「展开不了」。
// 现在布局 CSS / 修复 JS 的唯一真源是 renderer\\renderers-dev.js（按面板 nativeSidebar 分流）；
// 这条通道只留「截图 + 日志」，供排查「注入成功但界面没变」。
const wvInjectState = new Map();   // webContentsId -> { capAt, hooked }
ipcMain.handle('harness:wv:inject', (e, webContentsId, note) => {
  const wc = webContents.fromId(Number(webContentsId));
  if (!wc || wc.isDestroyed()) {
    log('[wv:inject] webContents 不存在: ' + webContentsId);
    return { ok: false, err: 'no-webcontents' };
  }
  const st = wvInjectState.get(Number(webContentsId)) || { capAt: 0, hooked: false };
  wvInjectState.set(Number(webContentsId), st);
  if (!st.hooked) {
    st.hooked = true;
    try { wc.once('destroyed', function () { wvInjectState.delete(Number(webContentsId)); }); } catch (ex) { warnOnce('main', ex) }
  }
  if (note) log('[wv:inject] ' + String(note).slice(0, 200));
  // 顺手截一张面板实况图（覆盖保存）；限流 + 不可见不截
  try {
    const win = BrowserWindow.fromWebContents(wc);
    const now = Date.now();
    if ((!win || win.isVisible()) && now - st.capAt > 20000) {
      st.capAt = now;
      wc.capturePage().then(function (img) {
        if (img && !img.isEmpty()) {
          try {
            const dir = path.join(__dirname, 'captures');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'panel-latest.png'), img.toPNG());
            log('[wv:inject] 截图已保存 panel-latest.png');
          } catch (ex) { warnOnce('main', ex) }
        }
      }, function () { /* ignore */ });
    }
  } catch (ex) { warnOnce('main', ex) }
  return { ok: true };
});
// → ipc/scene.js（16 个通道已搬走）
// ---- 程序开发 · 项目下拉（2026-11-11）----
// 三个通道：列项目 / 切项目 / 接入新目录。写盘与判断全在 project-switch.js，这里只负责
// 「首次接入」时跑既有脚本（工作区 + 会话 + 改名 + 项目记忆），不另写一套 onboarding。
function runOnboardProject(root) {
  return new Promise(function (resolve) {
    const script = path.join(__dirname, 'scripts', 'attach-project.mjs');
    if (!fs.existsSync(script)) { resolve({ ok: false, err: '找不到接入脚本：' + script }); return; }
    const nodeExe = resolveNodeExe();
    // 脚本按 DSH_GUI_BASE 的端口取 token、按 DSH_HOME 找会话：显式给一遍，别让它退回 3080 或 C 盘
    const env = scriptEnv({ DSH_GUI_BASE: BASE, DSH_HOME: DSH_HOME, DSH_LOG: LOG_FILE });
    let cmd = nodeExe, args = [script, '--root', root];
    if (!nodeExe) { env.ELECTRON_RUN_AS_NODE = '1'; cmd = process.execPath; }
    execFile(cmd, args, { cwd: __dirname, env: env, timeout: 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      function (err, stdout, stderr) {
        const out = String(stdout || '') + (stderr ? '\n' + String(stderr) : '');
        if (err) { resolve({ ok: false, err: '接入脚本失败：' + ((err && err.message) || err), log: out.slice(-2000) }); return; }
        resolve({ ok: true, log: out.slice(-2000) });
      });
  });
}
// → ipc/scene.js（16 个通道已搬走）
// ---- 场景内多会话（2026-11-13）：列会话 / 建临时会话 ----
// 口径：一个场景 = 一条主会话（面板 json 里那条，唯一写场景记忆）+ N 条临时会话（同 cwd、同一套场景身份，用完归档）。
// 这里只做「读列表」「建一条」；切到哪条由渲染层在自己分区里记（写会话键 + 重载 webview），不改场景配置。
const SESSION_CACHE_DIR = path.join(DSH_HOME, 'storages', 'session_projcache', 'sessions');
function sessJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } }
function sessNorm(p) { return String(p || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase(); }
// 1. 会话索引快照：逐会话缓存是真源，总表补齐（与 工具\dispatch-common.mjs 同一口径，别另立一套）
function sessAll() {
  const out = new Map();
  if (fs.existsSync(SESSION_CACHE_DIR)) {
    for (const f of fs.readdirSync(SESSION_CACHE_DIR)) {
      if (!f.endsWith('.json')) continue;
      const rec = (sessJson(path.join(SESSION_CACHE_DIR, f)) || {}).record;
      const rows = (rec && rec.rows) || null;
      if (!rows) continue;
      const id = f.replace(/\.json$/, '');
      out.set(id, {
        id,
        title: String((rows.title && rows.title.val) || '').trim(),
        cwd: String((rec.identity && rec.identity.cwd) || ''),
        at: Number((rec.identity && rec.identity.createdAt) || 0)
      });
    }
  }
  const total = ((sessJson(path.join(DSH_HOME, 'storages', 'session_projcache.json')) || {}).tables || {}).sessions || {};
  for (const id of Object.keys(total)) {
    if (out.has(id)) continue;
    const v = total[id] || {};
    const rows = v.rows || {};
    out.set(id, {
      id,
      title: String((rows.title && rows.title.val) || '').trim(),
      cwd: String((v.identity && v.identity.cwd) || ''),
      at: Number((v.identity && v.identity.createdAt) || 0)
    });
  }
  return out;
}
function sessArchived() {
  const ws = sessJson(path.join(DSH_HOME, 'storages', 'workspace.json')) || {};
  return new Set((((ws.global || {}).archivedSessionIds) || []).map(String));
}
// 2. 面板 → 主会话 + 它所在目录（临时会话必须同 cwd，才带同一套场景身份）
function sessPanelOf(scene, panelId) {
  const sc = getScenario(String(scene || ''));
  const panel = (((sc && sc.panels) || []).filter((p) => p && String(p.id) === String(panelId || ''))[0]) || null;
  return { sc, panel };
}

  // 2. 主会话所在目录：临时会话必须同 cwd，才带同一套场景身份
  function sessCwdOf(panel, all) {
    const bound = all.get(String((panel && panel.sessionId) || '')) || null;
  if (bound && bound.cwd) return bound.cwd;
  if (panel && panel.cwd) return String(panel.cwd);
  return path.join(path.dirname(__dirname), '工作区');
}
// → ipc/scene.js（16 个通道已搬走）
// 3. 建一条临时会话：走 create-session.mjs（与 换会话 同一套 token→cookie→RPC），不自造通道；
//    --no-seed 跳过「塞开场消息再取消」那 10 秒 —— 建完立刻由面板打开，侧边栏自然会显示。
function sessStamp() { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return p(d.getMonth() + 1) + p(d.getDate()) + p(d.getHours()) + p(d.getMinutes()); }
function sessionCreate(title, cwd) {
  return new Promise((resolve) => {
    const script = path.join(__dirname, 'scripts', 'create-session.mjs');
    if (!fs.existsSync(script)) { resolve({ ok: false, err: '找不到建会话脚本：' + script }); return; }
    try { fs.mkdirSync(cwd, { recursive: true }); } catch (e) { warnOnce("main", e) }
    const nodeExe = resolveNodeExe();
    const env = scriptEnv({ DSH_GUI_BASE: BASE, DSH_HOME: DSH_HOME, DSH_LOG: LOG_FILE });
    let cmd = nodeExe, args = [script, '--title', title, '--cwd', cwd, '--no-seed'];
    if (!nodeExe) { env.ELECTRON_RUN_AS_NODE = '1'; cmd = process.execPath; }
    execFile(cmd, args, { cwd: __dirname, env, timeout: 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const out = String(stdout || '') + (stderr ? '\n' + String(stderr) : '');
        if (err) { resolve({ ok: false, err: '建会话失败：' + ((err && err.message) || err), log: out.slice(-2000) }); return; }
        const m = out.match(/sessionId\s*=\s*(session-[0-9a-fA-F-]+)/);
        if (!m) { resolve({ ok: false, err: '建会话成功但没解析到 sessionId', log: out.slice(-2000) }); return; }
        resolve({ ok: true, id: m[1], log: out.slice(-2000) });
      });
  });
}
// → ipc/scene.js（16 个通道已搬走）
// 场景标签顺序（拖拽换位）：渲染层拖完报上来，下次开机 / 其它窗口都读它
// → ipc/scene.js（16 个通道已搬走）

// ---- 宿主通用能力（不属于任何场景）：打开/定位任意路径 ----
// 之前各场景为了"打开文件夹"互相借用通道（例如 OA 文件面板去调 app.site），
// 造成场景间耦合。这里提供一个平台级通道，任何场景都可以用，互不依赖。
// 安全：只允许打开「存在且非可执行」的路径，或 http(s)/mailto 链接。
ipcMain.handle('app:open-path', (e, target) => {
  const t = String(target || '');
  if (!t) return { ok: false, err: 'empty' };
  try {
    if (/^(https?:|mailto:)/i.test(t)) { shell.openExternal(t); return { ok: true }; }
    if (!fs.existsSync(t)) return { ok: false, err: '路径不存在：' + t };
    shell.openPath(t);
    return { ok: true };
  } catch (ex) { return { ok: false, err: String((ex && ex.message) || ex) }; }
});
ipcMain.handle('app:reveal-path', (e, target) => {
  const t = String(target || '');
  if (!t) return { ok: false, err: 'empty' };
  try {
    if (!fs.existsSync(t)) return { ok: false, err: '路径不存在：' + t };
    shell.showItemInFolder(t);
    return { ok: true };
  } catch (ex) { return { ok: false, err: String((ex && ex.message) || ex) }; }
});

// ---- 宿主通用能力：删除一个文件/文件夹（进系统回收站，2026-12-01）----
// 为什么走回收站而不是 fs.rm：这个入口挂在右键菜单上，误点一次必须能找回来；
//   回收站是唯一无损退路。trashItem 抛错（网络盘 / 被占用 / 回收站不可用）就原样报错，
//   ⛔ 绝不退化成「永久删除」——删错了没地方捞。
// 拒删清单：盘根（"D:\"）、根目录、.git（仓库本体，删了历史全没）。
// 返回 isDir，让界面能把提示写准（文件夹 = 连同里面所有东西一起进回收站）。
ipcMain.handle('app:trash-path', async (e, target) => {
  const t = String(target || '').trim();
  if (!t) return { ok: false, err: '空路径' };
  try {
    const abs = path.resolve(t);
    if (!fs.existsSync(abs)) return { ok: false, err: '路径不存在：' + abs };
    if (/^[A-Za-z]:\\?$/.test(abs) || abs === path.parse(abs).root) return { ok: false, err: '不允许删除盘根或根目录：' + abs };
    if (path.basename(abs).toLowerCase() === '.git') return { ok: false, err: '不允许删除 .git（它是仓库本体，删了提交历史就没了）' };
    const st = await fs.promises.lstat(abs);
    await shell.trashItem(abs);
    log('[trash] 已移到回收站：' + abs);
    return { ok: true, path: abs, isDir: st.isDirectory() };
  } catch (ex) {
    return { ok: false, err: '删除失败（可能被占用，或回收站不可用）：' + String((ex && ex.message) || ex) };
  }
});

// ---- 文件读写 / 选文件 / 磁盘 / 端口探测 → ipc/fs-panel.js（2026-12-01 搬出 9 个通道）----
require('./ipc/fs-panel')({ ipcMain, fs, path, dialog, warnOnce, windowOfEvent, projectSearchSvc, getMainWindow: function () { return mainWindow; } });

// ---- 通用两个小工具（程序开发场景的「网址」面板 `code-urls` 在用，保留）----
// 2026-11-12：个人站的 site:preview / site:info / site:open-folder 已随面板删除，
//   只剩这两条：系统浏览器打开外链、主进程代发 HTTP 探测（绕开渲染器跨域限制）。
ipcMain.handle('site:open', (e, url) => {
  const u = String(url || '');
  if (/^(https?:|mailto:)/i.test(u)) { try { shell.openExternal(u); } catch (ex) { warnOnce("main", ex) } }
  return true;
});
// 网站可用性探测（我的网址状态；主进程发请求，绕开渲染器跨域限制）
ipcMain.handle('site:probe', (e, url) => {
  const u = String(url || '');
  if (!/^https?:\/\//i.test(u)) return { ok: false, err: 'bad-url' };
  return new Promise((resolve) => {
    let mod = null, req = null, timer = null;
    // 2026-11-16：done / timer 必须提到 try 外 —— 原来 done 是 try 块里的 const，
    //   catch 里引用它就是 ReferenceError（探活一异常就变 reject），
    //   而且异常早于 timer 声明时还会在 clearTimeout(timer) 上再撞一次 TDZ。
    const done = (ok, status) => { if (timer) clearTimeout(timer); resolve({ ok: ok, status: status || 0 }); };
    try {
      mod = u.toLowerCase().indexOf('https:') === 0 ? require('https') : require('http');
      timer = setTimeout(() => { try { req && req.destroy(); } catch (x) { warnOnce("main", x) } done(false, 0); }, 6000);
      req = mod.get(u, { headers: { 'User-Agent': 'kun-probe/1.0' } }, (res) => {
        // 2xx / 3xx 视为在线
        const code = res.statusCode || 0;
        res.resume();
        done(code >= 200 && code < 400, code);
      });
      req.on('error', () => done(false, 0));
    } catch (ex) { done(false, 0); }
  });
});
// ---- 程序开发场景：把项目里的 H5 用「手机尺寸独立窗口」打开（400×830，独立持久会话 → 登录能记住）----
// 场景 json 的 code-urls 面板里给条目加 "phone": true 就会出现 📱 按钮；换项目只改 json。
ipcMain.handle('code:phone-window', (e, url, title) => {
  const u = String(url || '');
  if (!/^https?:\/\//i.test(u)) return { ok: false, err: 'bad-url' };
  try {
    const win = new BrowserWindow({
      width: 400,
      height: 830,
      title: String(title || '手机预览'),
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        partition: 'persist:code-phone-preview'
      }
    });
    win.setMenuBarVisibility(false);
    win.loadURL(u);
    return { ok: true };
  } catch (ex) {
    return { ok: false, err: String((ex && ex.message) || ex) };
  }
});

// （2026-11-12 删除）个人站场景的本地文件浏览：site:files:local / site:open-file 两条 IPC 已移除。
//   它们只服务 personal-site 的「本地文件」面板（浏览根 SITE_BROWSE_DIR、点击交给系统程序），
//   面板删除后无调用方；同时移除的还有拖出功能 site:drag。


// ================= 自我复盘场景（独立命名空间 app.review，根＝<工作台>\自我复盘） =================
// 需求：右上角浏览「自我复盘」文档树（主要都是 md），左上角大窗口"单击即预览"该文档。
// 为什么必须走主进程：渲染进程是 file:// 页面，fetch/XHR 读不了本地文件（图/视频能当子资源加载，
// 文本不能），所以目录列表、正文、写入都由这里处理；路径一律相对 REVIEW_DIR 解析并夹在本目录内。
// 2026-11-30：从「只读镜像」升级成用户可管理的本地文档库 —— 新建 / 编辑 / 重命名 / 删除进 .回收站 / 恢复。
const REVIEW_DIR = (function () {
  // 2026-11-25 · 复盘目录改成可配：env（DSH_REVIEW_DIR / REVIEW_DIR） > 机器配置.json 的 reviewDir > 仓内「自我复盘」
  // 写回 DSH_REVIEW_DIR 是给 preload 用的：它只能同步读 env（拿不到 await IPC），这样面板显示目录和实际读写是同一个值
  const env = process.env.DSH_REVIEW_DIR || process.env.REVIEW_DIR || '';
  if (env) { process.env.DSH_REVIEW_DIR = env; return env; }
  try {
    let raw = fs.readFileSync(path.join(DSH_HOME, '机器配置.json'), 'utf8');
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
    const j = JSON.parse(raw);
    if (j && j.reviewDir) { process.env.DSH_REVIEW_DIR = String(j.reviewDir); return String(j.reviewDir); }
  } catch (e) { console.log('[复盘目录] 机器配置里没有 reviewDir，按默认走：' + e.message); }
  const dflt = path.resolve(__dirname, '..', '自我复盘');
  process.env.DSH_REVIEW_DIR = dflt;
  return dflt;
})();
// ---- 自我复盘文档库（浏览 / 预览 / 新建 / 编辑 / 重命名 / 回收站）→ ipc/review.js（2026-12-01 搬出 11 个通道）----
require('./ipc/review')({ ipcMain, path, fs, warnOnce, REVIEW_DIR });

// ---- Office / WPS → PDF → ipc/office-pdf.js（2026-12-01 搬出 89 行 / 1 个通道）----
require('./ipc/office-pdf')({ ipcMain, fs, path, os, spawn, spawnSync, log, warnOnce, shellDir: __dirname });

// Electron 窗口句柄 -> 十进制字符串（代理侧按 int64 解析）
function windowHandleToDecimal(win) {
  try {
    const buf = win.getNativeWindowHandle();
    if (buf.length === 8) return buf.readBigUInt64LE(0).toString();
    return String(buf.readUInt32LE(0));
  } catch (e) { return '0'; }
}

// 面板给的是 CSS px（视口坐标），覆盖式内置用的是「屏幕物理像素」：
// 外挂窗口保持顶层（不 SetParent），所以坐标必须是屏幕坐标 —— 先加窗口内容区
// 在屏幕上的位置（DIP），再整体乘缩放比转成物理像素。
// 多窗口：坐标基准必须是「发起内置的那个窗口」（win），不能写死主窗口。
function toScreenPhysicalRect(r, win) {
  const base = (win && !win.isDestroyed()) ? win : mainWindow;
  let scale = 1, cb = { x: 0, y: 0 };
  try {
    if (base && !base.isDestroyed()) {
      cb = base.getContentBounds();
      scale = screen.getDisplayMatching(base.getBounds()).scaleFactor || 1;
    }
  } catch (e) { scale = 1; }
  const cssX = (r && r.x) || 0;
  const cssY = (r && r.y) || 0;
  return {
    x: Math.round((cb.x + cssX) * scale),
    y: Math.round((cb.y + cssY) * scale),
    w: Math.max(80, Math.round(((r && r.w) || 0) * scale)),
    h: Math.max(60, Math.round(((r && r.h) || 0) * scale))
  };
}

// ---- app-window：内置工业软件窗口 → ipc/appwin.js（2026-12-01 搬出 5 个通道）----
// 窗口 move / resize 仍调 scheduleAppwFollow(win)，这里只做转发（2599/2600 那两处不用改）
let appwinSvc = null;
function scheduleAppwFollow(win) { if (appwinSvc) appwinSvc.scheduleFollow(win); }
appwinSvc = require('./ipc/appwin')({
  ipcMain, path, fs, spawn, log, warnOnce, SHELL_DATA_DIR,
  toScreenPhysicalRect, windowHandleToDecimal, windowOfEvent,
  getMainWindow: function () { return mainWindow; }, shellDir: __dirname
});

// ---- 派发巡检面板（总入口「胡闹的大肥鱼」· type=dispatch-board）----
// 判据只有一份：调用 工具\watchdog.mjs，壳只负责起进程 + 把 JSON 摊给面板（不在这里复制一套判定，免得两处漂移）。
// ⛔ 巡检只读；「补投回执」必须人点按钮（走 wait-receipt.mjs --once），不自动补、不改任何派发单。
const DISPATCH_DIR = path.join(DSH_HOME, '派发');
const DOG_TOOL = path.join(__dirname, '..', '工具', 'watchdog.mjs');
const DOG_WAIT_TOOL = path.join(__dirname, '..', '工具', 'wait-receipt.mjs');
const DISPATCH_STUCK_MIN = Math.max(3, Number(MACHINE.dispatchStuckMin) || 15);

// 1. 起一次工具进程（看门狗 / 等回执共用）；失败把 stderr 原样带出，不吞
function runToolSync(tool, args, timeoutMs) {
  if (!fs.existsSync(tool)) return { ok: false, err: '缺工具：' + tool };
  const nodeExe = resolveNodeExe();
  const r = spawnSync(nodeExe || process.execPath, [tool, ...args], {
    cwd: path.join(__dirname, '..'), encoding: 'utf8', windowsHide: true,
    timeout: timeoutMs || 20000,
    env: nodeExe ? process.env : Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' })
  });
  if (r.error) return { ok: false, err: String(r.error.message || r.error) };
  return { ok: true, code: r.status, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
}

// 2. 面板拉一次：--all 让「已回执」也带回来，显示哪几条由面板决定。
//    阈值走机器配置 dispatchStuckMin（默认 15 分；err = 2 倍），
//    免得"顶栏弹了卡住、面板却还写着在跑"两套口径打架。
// → ipc/dispatch.js（9 个通道已搬走）

// 3. 补投回执：只对点中的那一单起 等回执 --once；失败把最后一行原因带回来
// → ipc/dispatch.js（9 个通道已搬走）

// 4. 打开单子：只认派发目录下的单号，别让面板传任意路径过来
// → ipc/dispatch.js（9 个通道已搬走）

// 5. 壳内派发（2026-11-25）：壳外脚本没有 DSH_TOKEN（token 只在壳内存、日志已脱敏），
//    人格会话里 `dispatch.mjs` 必然「换不到 cookie」。所以人想手派时由壳起进程 ——
//    env 里 process.env.DSH_TOKEN 是 captureToken 写进来的，子进程直接继承。
//    from 用该场景的主会话（默认人格「胡闹的大肥鱼」），回执才会回到会说人话的那个会话。
const DISPATCH_TOOL = path.join(__dirname, '..', '工具', 'dispatch.mjs');
function sceneMainSession(sceneId) {
  try {
    const j = readJsonSafe(path.join(__dirname, 'scenarios', String(sceneId || 'pet') + '.json'), null);
    const h = j && (j.panels || []).find(function (p) { return p.type === 'harness' && p.sessionId; });
    return h ? String(h.sessionId) : '';
  } catch (ex) { log('[dispatch] 读场景会话失败: ' + ((ex && ex.message) || ex)); return ''; }
}

  // 派发的 require 挪到 writeJsonSafe 之后（APPROVAL_FILE / PET_TOOL / TIMER_* / readJsonSafe 都在那之前才定义）
// → ipc/dispatch.js（9 个通道已搬走）

// ---- 待批准 / 定时触发（2026-11-14）----
// confirm 级不再靠「聊天里点头」：派发工具把未确认的派发落进 待批准.json，面板点【批准】当场派出。
// 触发（Trigger）：定时.json 里到点的任务自动走 pet.mjs 派；confirm 级会自然落进待批准，仍由人一键放行。
const PET_TOOL = path.join(__dirname, '..', '工具', 'pet.mjs');
const PET_UPSTREAM_TOOL = path.join(__dirname, '..', '工具', 'pet-upstream-monitor.mjs');
const APPROVAL_FILE = path.join(SHELL_DATA_DIR, 'pet', '待批准.json');
const TIMER_FILE = path.join(SHELL_DATA_DIR, 'pet', '定时.json');
const TIMER_STATE = path.join(SHELL_DATA_DIR, 'pet', '定时-已跑.json');
const TIMER_DEFAULT = path.join(__dirname, 'pet', '定时.默认.json');

// 待批准条数：桌面身体的气泡/状态用它；与 pet.mjs 读同一个文件，不另存一份账
function pendingApprovalCount() {
  try {
    const list = readJsonSafe(APPROVAL_FILE, []);
    return (Array.isArray(list) ? list : []).filter((x) => x && x.state === 'pending').length;
  } catch (e) { return 0; }
}

function readJsonSafe(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (ex) { return fallback; }   // 不存在/写坏都退回默认，别让面板炸
}
function writeJsonSafe(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

  // ---- 派发 IPC（9 + 4 个通道）：派活 / 看门狗 / 回执 / 定时任务 CRUD ----
  // ⚠ 工具路径与看门狗超时是装配层的配置值（DISPATCH_TOOL / DOG_TOOL / DISPATCH_STUCK_MIN）
  // 定时任务的数据面（2026-11-30）：列表 / 新增 / 修改 / 删除 / 历史统一走 cron-jobs.js（写前自证 + .bak）
  const timerSvc = timerTasks.createService({
    file: TIMER_FILE, defFile: TIMER_DEFAULT, stateFile: TIMER_STATE,
    fsx: FSX, log: log
  });
  require('./ipc/dispatch')({
    ipcMain: ipcMain, fs: fs, path: path,
    DISPATCH_DIR: DISPATCH_DIR, DISPATCH_STUCK_MIN: DISPATCH_STUCK_MIN,
    DISPATCH_TOOL: DISPATCH_TOOL, DOG_TOOL: DOG_TOOL, DOG_WAIT_TOOL: DOG_WAIT_TOOL,
    runToolSync: runToolSync, sceneMainSession: sceneMainSession,
    readJsonSafe: readJsonSafe, writeJsonSafe: writeJsonSafe,
    APPROVAL_FILE: APPROVAL_FILE, PET_TOOL: PET_TOOL,
    TIMER_DEFAULT: TIMER_DEFAULT, TIMER_FILE: TIMER_FILE, TIMER_STATE: TIMER_STATE,
    timerSvc: timerSvc, resolveNodeExe: resolveNodeExe,
    SHELL_ROOT: path.resolve(__dirname, '..'),
  });

// 定时任务的完成态（2026-11-24）：
//   起进程时先写 pending（带 pid），exit 0/3 才写 ok；失败写 failed，10 分钟后再试。
//   旧状态是数字时间戳，照旧按"已完成"认；换壳不需要迁移。
function timerPidAlive(pid) {
  const n = Number(pid);
  if (!n || n < 1) return false;
  try { process.kill(n, 0); return true; } catch (e) { return false; }
}
function timerCleanDeadPending(seen) {
  let changed = false;
  for (const k of Object.keys(seen || {})) {
    const v = seen[k];
    if (v && typeof v === 'object' && v.pending === true && !timerPidAlive(v.pid)) {
      delete seen[k];
      changed = true;
    }
  }
  return changed;
}
function timerWriteState(key, record, expectPid) {
  const seen = readJsonSafe(TIMER_STATE, {});
  const cur = seen[key];
  // 上一轮的子进程还没收尾时，别让更晚的 exit 覆盖新一轮的结果
  if (expectPid && cur && cur.pid && String(cur.pid) !== String(expectPid)) return false;
  seen[key] = record;
  writeJsonSafe(TIMER_STATE, timerPolicy.pruneTimerState(seen, new Date()));
  return true;
}

// 1. 待批准队列：与 pet.mjs 读写同一个文件（判据只有一份，壳不复制一套规则）
// → ipc/dispatch.js（9 个通道已搬走）

// 2. 批准 / 忽略：起一次 pet.mjs（真正的派发逻辑在那边，壳只转发结果）
// → ipc/dispatch.js（9 个通道已搬走）

// → ipc/dispatch.js（9 个通道已搬走）

// 3. 定时任务（Trigger）：读写 定时.json；没有这个文件时按 pet\定时.默认.json 的示例显示（默认全关）
// → ipc/dispatch.js（9 个通道已搬走）

// → ipc/dispatch.js（9 个通道已搬走）

// 4. 定时触发：每 30 秒扫一次；判定交给 pet\cron-eval.js，不再用「当前 HH:MM 精确等于计划时间」。
//    为什么改（2026-11-24）：原来是精确分钟匹配，机器在 09:30 那一分钟关着/睡着，重启后就永远不再触发；
//    现在按「今天这格跑没跑 + 昨天那格漏没漏」补一次，关机错过的那次在开机后能补上。
//    定时任务是用户显式配的，不走「少吭声 / 每小时上限」的主动闸门（否则默认 proactive=low 会把每天的任务
//    全部挡掉、却又被写成「已跑」）；但免打扰时段仍然尊重：静默时先不派、不写已跑，时段结束再补。
function timerTick() {
  // 引擎没就绪时先不补：桌宠派发要连 DSH 会话，早跑只会失败并被当成「已跑」。等下一轮 30 秒。
  if (!engineIsForeign && !harnessToken) return;
  const cfg = readJsonSafe(TIMER_FILE, { tasks: [] });
  const tasks = (cfg && cfg.tasks || []).filter((x) => x && x.enabled && timerPolicy.parseTime(x.time));
  if (!tasks.length) return;
  if (!fs.existsSync(PET_TOOL)) { log('[timer] 桌宠工具不在，跳过：' + PET_TOOL); return; }

  // 1. 免打扰闸门：只查静默时段，不查 proactive=low、不占用主动次数；静默时提前返回，下一轮再判
  let quiet = { ok: true };
  try { quiet = petSvc.proactiveGate(petSvc.getSettings(), { quietOnly: true }); }
  catch (e) { log('[timer] 免打扰判定失败，按允许处理：' + ((e && e.message) || e)); }
  if (!quiet.ok) return;

  const now = new Date();
  const seen = readJsonSafe(TIMER_STATE, {});
  // 上次壳被关机/崩溃带走时，pending 的 pid 已经不在了：先把这些"没收尾"的记录清掉，
  // 否则新壳会把上一轮没干完的活当成"今天已跑"而跳过。
  try {
    if (timerCleanDeadPending(seen)) {
      writeJsonSafe(TIMER_STATE, timerPolicy.pruneTimerState(seen, now));
      log('[timer] 清理上次未收尾的 pending 记录');
    }
  } catch (e) { log('[timer] 清理 pending 失败：' + ((e && e.message) || e)); }

  for (const t of tasks) {
    // 2. 先算「这一格该不该跑」：今天已到点/已过点、或昨天漏了，返回 run
    const d = timerPolicy.timerDecision(t, now, seen);
    if (!d.run) continue;
    if (!String(t.text || '').trim()) { log('[timer] 任务没有文本，跳过：' + t.id); continue; }

    // 3. 起进程；起不来就不写「已跑」，下一轮还会重试（不能把失败算成已完成）
    let child;
    try {
      const nodeExe = resolveNodeExe();
      child = spawn(nodeExe || process.execPath, [PET_TOOL, '派', '--文本', String(t.text || ''), '--超时', '600'], {
        cwd: path.join(__dirname, '..'), detached: true, stdio: 'ignore', windowsHide: true,
        env: nodeExe ? process.env : Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' })
      });
    } catch (e) {
      log('[timer] 起进程失败，不记为已跑：' + t.id + ' ' + ((e && e.message) || e));
      continue;
    }
    if (!child || !child.pid) {
      log('[timer] 起进程失败（没有 pid），不记为已跑：' + t.id);
      continue;
    }

    // 4. 先写 pending（不是"已跑"）——子进程 exit 0/3 才落 ok。
    //    写不进去就把这次子进程收掉，宁可下一轮重试，也不要留一个没人记账的进程。
    try {
      timerWriteState(d.stateKey, { pending: true, at: Date.now(), pid: child.pid });
    } catch (e) {
      log('[timer] 写 pending 失败，收掉本次子进程等下一轮：' + t.id + ' ' + ((e && e.message) || e));
      try { child.kill(); } catch (e2) { log('[timer] 收掉子进程失败：' + t.id + ' ' + ((e2 && e2.message) || e2)); }
      continue;
    }
    const finish = function (code, err) {
      const ok = code === 0 || code === 3;
      const rec = ok
        ? { ok: true, at: Date.now(), code: code, pid: child.pid }
        : { ok: false, at: Date.now(), code: code == null ? 'ERR' : code, pid: child.pid, error: err ? String(err) : '' };
      try {
        if (!timerWriteState(d.stateKey, rec, child.pid)) {
          log('[timer] 忽略过期子进程结果：' + t.id + ' pid=' + child.pid);
        }
      } catch (e) { log('[timer] 写完成态失败（下次可能重复触发）：' + t.id + ' ' + ((e && e.message) || e)); }
      if (code === 3) log('[timer] ' + t.id + ' 需要人点头，已进待批准队列');
      else if (!ok) log('[timer] ' + t.id + ' 派发失败（' + (code == null ? 'ERR' : code) + '），' + Math.round(timerPolicy.RETRY_FAIL_MS / 60000) + ' 分钟后重试');
    };
    child.on('exit', function (code) { finish(code, ''); });
    child.on('error', function (e) { finish(null, (e && e.message) || e); });
    child.unref();
    console.log('[timer] ' + t.id + ' ' + d.reason + (d.mode === 'catch-up-yesterday' ? '（补跑）' : ''));
  }
}
setInterval(timerTick, 30000);

// （2026-11-12 删除）个人站的「拖出去」功能：siteIcon / site:drag 已随本地文件面板一并移除。


// ---- 股票助手：本地存储（记忆 / 聊天 / 行情缓存）----
// 场景隔离强化：stock:chat:* / stock:mem:* 的 scenario 参数统一白名单归一化——
// 只允许 stock / oa-ops / personal-site 三个场景，非法/未传值一律落回 'stock'，
// 从主进程侧杜绝渲染层误传或越权把数据写进其他场景（三场景硬隔离）。
const STOCK_SCENARIOS = ['stock', 'oa-ops', 'personal-site'];
function normScenario(s) {
  return STOCK_SCENARIOS.indexOf(String(s || '')) >= 0 ? String(s) : 'stock';
}
// → ipc/market.js（45 个通道已搬走）
// 场景透传：不传时默认 'stock'，OA 场景必须显式传 'oa-ops'，避免串读
// → ipc/market.js（45 个通道已搬走）

// ---- 生活场景配置与 B站账号 → ipc/life.js（2026-12-01 搬出 3 个通道）----
// readJsonSafe 是通用 helper（23 处引用），留在装配层，经 ctx 传给各 ipc 域
function readJsonSafe(p, fb) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return fb; } }
require('./ipc/life')({ ipcMain, path, fs, readJsonSafe, syncBiliAccount, BILI_ACCOUNT_FILE, DSH_HOME });

// ---- 通道优先级 → ipc/channel-priority.js（2026-12-01 搬出 3 个通道）----
require('./ipc/channel-priority')({ ipcMain, path, fs, readJsonSafe, execFile, scriptEnv, SHELL_DATA_DIR, shellDir: __dirname });

// ---- 场景设置目录（2026-11-25）----
// 每个场景的常驻「设置」卡都走这三个口：列项 / 读一项 / 写白名单字段。
// 表在 外壳\scene-config.js（真源路径、字段类型、danger 等级），凭证类字段不进表。
const sceneCfgSvc = require('./scene-config.js')({ dataDir: SHELL_DATA_DIR, dshHome: DSH_HOME, reviewDir: REVIEW_DIR });

// → ipc/scene.js（16 个通道已搬走）

// ---- 场景能力目录（2026-11-25）----
// 概念：场景 = 能力容器。这里只把「能接什么任务 / 有哪些面板 / 哪些按钮 / 哪些命令」现算出来，
// 面板「能力」弹窗与 工具\scene-capability.mjs 查走同一份算法（外壳\scene-capability.js），不另存手写清单。
const sceneAbilSvc = require('./scene-capability.js')({ dataDir: SHELL_DATA_DIR, dshHome: DSH_HOME, reviewDir: REVIEW_DIR, sceneCfg: sceneCfgSvc });
  // 场景的 require 挪到 sceneCardOf 之后（ACTIVE_SCENE_FILE 在 L3760 才定义）
// → ipc/scene.js（16 个通道已搬走）

// ---- 一个 agent 多工位：把「现在在哪个工位」写给引擎 ----
// 8 个 AI 面板共用一条会话（同一个人、同一份人格与记忆），所以「我在哪张桌子」不能靠换 preset 来区分，
// 只能由壳在切场景时记一笔：data\当前场景.json。引擎侧 workbench-memory 读它 → 注入这个工位的场景卡
// + 改读这个工位的 §〇。没写过就回落 preset 里的静态 sceneDir（老行为不变，不至于读空）。
const ACTIVE_SCENE_FILE = path.join(SHELL_DATA_DIR, '当前场景.json');

function sceneCardOf(s) {
  // 格式的唯一真源在 外壳\scene-capability.js 的 cardOf（已算进 s.card）。
  // ⛔ 别在这里再拼一遍：工具\workstation-probe.mjs 要预演「壳会写什么卡」，两处各拼一份必然漂。
  return String((s && s.card) || '');
}

// ---- 会话归属表（2026-12-01）：同一件事只记一本账 ----
// 8 个 AI 面板共用一条会话，但「这条会话属于哪个工位 / 哪个目录」原来记在四处：场景 json、
// 当前场景 seats、引擎 cwd、渲染层内存。启动时把前两处灌进 data\会话归属.json（幂等：已有行只补空），
// 之后所有读写只走 外壳\session-ownership.js。第一步还没有人读它，行为不变；坏了删表即可回滚。
const sessionOwnerSvc = require('./session-ownership').createStore({
  fsx: FSX,
  scenesDir: SCENARIOS_DIR,
  activeFile: ACTIVE_SCENE_FILE,
  projectFile: path.join(DSH_HOME, '场景记忆', '_共享记忆', '项目.json'),
  sceneDirOf: function (id) { const r = sceneAbilSvc.list(id); return (r && r.memoryDir) || ''; },
  onWarn: function (m) { warnOnce('会话归属', new Error(String(m))); }
});
try {
  const ownerSync = sessionOwnerSvc.sync();
  if (ownerSync && ownerSync.ok && (ownerSync.added || ownerSync.filled)) {
    log('[会话归属] 迁移：新增 ' + ownerSync.added + ' 条，补空 ' + ownerSync.filled + ' 条');
  }
} catch (e) { warnOnce('会话归属', e); }

  // ---- 一个 agent 一条主会话：新建/切换/归档「胡闹的大肥鱼」的对话（2026-11-30）----
  // 8 个场景共用一条主会话后，「换会话」不能按面板轮换：换一个面板只改它那份 json，
  // 其余 6 个场景会继续指向已归档的旧会话。这里收成唯一入口，换绑走 外壳\scripts\main-session-bind.mjs。
  const mainSessionSvc = require('./main-session').createMainSessionSvc({
    shellRoot: __dirname,
    dshHome: DSH_HOME,
    getScenario: getScenario,
    sessAll: sessAll,
    sessArchived: sessArchived,
    sessCwdOf: sessCwdOf,
    sessionCreate: sessionCreate,
    toolNode: toolNode,
    scriptEnv: scriptEnv,
    killTree: killTree,
  });

  // ---- 对话导出 / 永久删除（2026-11-30，CRUD 清单 P2 第一项）----
  // 数据面在 session-manager.js；这里只做两件事：① 给它一个「壳进程内直接打引擎 HTTP」的 fetch
  //   （token 在内存里，照 create-session.mjs 的 token→cookie 范式换签名 cookie；导出路由是引擎
  //   dsh-session-log-export 自带的 GET /api/session.markdown 与 /api/session.export）；
  //   ② 告诉它 pet-ai 面板现在绑着哪条（当前主会话不许删）。
  let engineCookie = '';
  let engineCookieAt = 0;
  function engineHttp(pathAndQuery, opt) {
    const o = opt || {};
    return new Promise(function (resolve) {
      const useCookie = (function () {
        if (engineCookie && Date.now() - engineCookieAt < 10 * 60 * 1000) return engineCookie;
        return '';
      })();
      const run = function (cookie) {
        const u = new URL(BASE + '/' + pathAndQuery);
        const isRpc = !!o.rpc;
        const body = isRpc ? JSON.stringify({ type: 'client-request', rpcId: 'r1', method: pathAndQuery.replace(/^api\//, ''), payload: { args: o.rpc } }) : '';
        const req = http.request({
          protocol: u.protocol, hostname: u.hostname, port: u.port, path: u.pathname + u.search,
          method: o.method || (isRpc ? 'POST' : 'GET'),
          headers: Object.assign({ cookie: cookie }, isRpc ? { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) } : {}),
          timeout: 120000,
        }, function (res) {
          const chunks = [];
          res.on('data', function (c) { chunks.push(c); });
          res.on('end', function () {
            const buf = Buffer.concat(chunks);
            resolve({ status: res.statusCode, buffer: buf, text: buf.toString('utf8') });
          });
        });
        req.on('timeout', function () { try { req.destroy(new Error('timeout')); } catch (e) { if (e) warnOnce('engine-http-timeout', e); } });
        req.on('error', function (e) { resolve({ status: 0, error: String((e && e.message) || e) }); });
        if (isRpc) req.write(body);
        req.end();
      };
      if (useCookie) { run(useCookie); return; }
      // 换 cookie：GET /?token=<t> 必须不跟随重定向，取 set-cookie（与 create-session.mjs 同一配方）
      if (!harnessToken) { resolve({ status: 0, error: '引擎 token 还没拿到（引擎没就绪）' }); return; }
      const u = new URL(BASE + '/');
      const q = http.request({ protocol: u.protocol, hostname: u.hostname, port: u.port, path: '/?token=' + encodeURIComponent(harnessToken), method: 'GET', timeout: 15000 }, function (res) {
        const sc = res.headers['set-cookie'] || [];
        res.on('data', function () { /* 丢弃正文 */ });
        res.on('end', function () {
          const cookie = sc.map(function (c) { return c.split(';')[0]; }).join('; ');
          if (!cookie) { resolve({ status: 0, error: '换不到 cookie（token 失效？）' }); return; }
          engineCookie = cookie; engineCookieAt = Date.now();
          run(cookie);
        });
      });
      q.on('timeout', function () { try { q.destroy(new Error('timeout')); } catch (e) { if (e) warnOnce('engine-http-cookie-timeout', e); } });
      q.on('error', function (e) { resolve({ status: 0, error: '换 cookie 失败：' + String((e && e.message) || e) }); });
      q.end();
    });
  }
  const sessionMgr = require('./session-manager').createService({
    fsx: FSX,
    dshHome: DSH_HOME,
    scenariosDir: SCENARIOS_DIR,
    log: log,
    getSession: function () {
      const sc = getScenario('pet') || {};
      return ((sc.panels || []).find(function (p) { return String(p.id || '') === 'pet-ai'; })) || null;
    },
    listAll: sessAll,
    engineFetch: engineHttp,
  });
  require('./ipc/session')({
    ipcMain: ipcMain,
    mainSessionSvc: mainSessionSvc,
    sessionMgr: sessionMgr,
    broadcast: broadcast,
    warnOnce: warnOnce,
    fs: fs,
    shell: shell,
  });

  // ---- 场景 / 会话管理 IPC（16 个通道）：切项目、建/换会话、场景列表 ----
  require('./ipc/scene')({
    ipcMain: ipcMain, fs: fs, log: log, warnOnce: warnOnce,
    listScenarios: listScenarios, getScenario: getScenario,
    projectSwitchSvc: projectSwitchSvc, runOnboardProject: runOnboardProject,
    windowOfEvent: windowOfEvent,
    getMainWindow: function () { return mainWindow; },   // mainWindow 是 let（窗口创建时赋值），只能传 getter
    sessNorm: sessNorm, sessAll: sessAll, sessArchived: sessArchived,
    sessCwdOf: sessCwdOf, sessPanelOf: sessPanelOf,
    sessStamp: sessStamp, sessionCreate: sessionCreate,
    SCENE_ORDER_FILE: SCENE_ORDER_FILE,
    readSceneTabOrder: readSceneTabOrder, saveSceneTabOrder: saveSceneTabOrder,
    sceneCfgSvc: sceneCfgSvc,
    sceneAbilSvc: sceneAbilSvc,
    sceneCardOf: sceneCardOf, ACTIVE_SCENE_FILE: ACTIVE_SCENE_FILE,
  });

// → ipc/scene.js（16 个通道已搬走）

// ---- OA 运维场景：数据读写（D 盘 data/oa.db，与股票完全隔离）----

  // OA 采集缓存与 getOaStatus 已整体搬进 ipc/OA.js（2026-11-27）
// → ipc/OA.js（37 个通道已搬走）
// 真实日志：SSH 已连接 → 抓取 pm2 后端 / nginx / mysql 日志；结果缓存供 AI 上下文引用（面板轮询 30s + 30s TTL）
  // let oaLogsCache = null;  → 改由 ctx.oaState 持有（collectOaContext 与本域共用同一份）
// → ipc/OA.js（37 个通道已搬走）
// 云端文件：SSH 已连接 → 真实 SFTP 列表（60s TTL）；否则回退演示缓存
// → ipc/OA.js（37 个通道已搬走）
// ---- 列目录时问 git：这些条目里哪些是「被 .gitignore 忽略」的（降噪用）----
//   为什么要放主进程：只有这里能起子进程读 .gitignore 规则；渲染层拿不到规则本身。
//   口径：base 不在 git 仓库里 / 本机没装 git ⇒ 一律当"没有忽略项"（原样全显示，行为不变）。
//   为什么一次问一批：一屏几十个条目逐个起 git 会卡；`check-ignore --stdin -z` 一次问完（约 40ms）。
//   为什么目录要带尾斜杠：规则常写成 `node_modules/`（只匹配目录），不带斜杠问会漏。
//   退出码说明：0 = 有命中、1 = 一个都没命中（正常）、128 = 不在仓库里 —— 都只按 stdout 取结果。
function gitIgnoredNames(base, names) {
  return new Promise((resolve) => {
    const empty = () => new Set();
    if (!names || !names.length) return resolve(empty());
    let cp = null, out = '', settled = false, timer = null;
    const done = () => {
      if (settled) return;
      settled = true;
      try { clearTimeout(timer); } catch (e) { warnOnce("main", e) }
      const set = new Set();
      // -z 输出是 NUL 分隔的裸路径（不带引号转义），目录会带尾斜杠 ⇒ 去掉斜杠还原成条目名
      String(out).split('\u0000').forEach((s) => {
        const n = s.replace(/[\\/]+$/, '');
        if (n) set.add(n);
      });
      resolve(set);
    };
    try {
      cp = spawn('git', ['-C', base, 'check-ignore', '--stdin', '-z'], { windowsHide: true });
    } catch (e) { return resolve(empty()); }
    timer = setTimeout(() => { try { cp.kill(); } catch (e) { warnOnce("main", e) } done(); }, 6000);
    cp.on('error', () => { out = ''; done(); });          // 没装 git ⇒ 全放行
    cp.stdout.on('data', (d) => { out += String(d); });
    cp.on('close', () => done());
    try {
      cp.stdin.on('error', () => { /* stdin 提前关闭不算错 */ });
      cp.stdin.end(names.join('\u0000') + '\u0000');
    } catch (e) { done(); }
  });
}
// 公开版：OA / 行情 / SSH 业务实现不随包发布（保留空桩，等价于「未连接 / 无数据」）
function __stubModule() { return new Proxy(function () {}, { get: () => () => undefined, apply: () => undefined }); }
const stockStore = __stubModule();

const oaStore = __stubModule();
const oaSsh = __stubModule();
  // OA 域的 require 挪到本段末尾（依赖 agentWriteLines / PREVIEW_* / getAiPermissions，提前 require 会踩 TDZ）
// 本地文件：项目目录浏览（与云端无关，始终可用）
//   降噪（2026-11-13 用户要求）：默认不显示被 .gitignore 忽略的目录/文件（node_modules、引擎、工作区…一列就是一屏），
//   面板标题行给一个「已忽略 N」开关，点开才显示；不在 git 仓库里的普通目录行为一个字不变。
// → ipc/OA.js（37 个通道已搬走）
// 切换当前 OA 场景（多公司模板：切换后 SSH/服务/映射/日志/网址 全部随场景走）
// → ipc/OA.js（37 个通道已搬走）
// 实时同步状态（本地 ↔ 云端 mtime+size 比对）；结果缓存 120s 供 AI 上下文引用，避免每次对话/轮询都全量比对
  // let oaSyncCache = null;  → 改由 ctx.oaState 持有（collectOaContext 与本域共用同一份）
// ★ 原生拖拽：把面板里的文件拖到资源管理器 / 别的窗口
// → ipc/OA.js（37 个通道已搬走）
// ★ 读图（返回 dataURL，供面板大图显示）：支持本地绝对路径
// → ipc/OA.js（37 个通道已搬走）
// ★ OA 场景专用：打开本地文件夹 / 打开本地文件（保持场景隔离，只用 oa 命名空间）
// → ipc/OA.js（37 个通道已搬走）
  // runSyncTransfer 已搬进 ipc/OA.js（它只被 oa:sync:push / oa:sync:pull 调用）
// → ipc/OA.js（37 个通道已搬走）

// ---- OA 相关网址（管理后台/教师端/家长端/官网/APK，来自云控台 config.json urls）----
function oaUrls() {
  const m = scenarioMeta();
  // ① 场景 meta.urls 优先：多公司模板下，每家公司自带网址清单（含备用/附加链接）
  if (Array.isArray(m.urls) && m.urls.length) {
    return m.urls.filter(u => u && u.url).map(u => {
      const it = { name: u.name || u.url, url: u.url };
      if (u.backup) it.backup = u.backup;
      if (Array.isArray(u.links) && u.links.length) it.links = u.links;
      return it;
    });
  }
  // ② 缺省：<客户>默认清单（可被 oa.db 的 oa.url.* 覆盖）
  const def = [
    { name: '管理后台', url: 'http://example.com:8083' },
    { name: '教师端', url: 'http://example.com:8081' },
    { name: '家长端', url: 'http://example.com:8082' },
    // ★ 2026-09-28 新增教务端；★ 2026-09-29 用户要求标题去掉「·手机版」后缀 —— 就叫「教务端」（地址仍是 /m/ 手机版 H5）
    { name: '教务端', url: 'http://example.com:8083/m/' },
    {
      name: '<客户>官网', url: 'http://example.com:8084',
      links: [
        { label: '备用1', url: 'http://example.com:8081/site/' },
        { label: '备用2', url: 'http://example.com:8082/site/' },
        { label: '备用3', url: 'http://example.com:8083/site/' }
      ]
    },
    {
      name: 'APK 下载', url: 'http://example.com:8081/apk/teacher.apk',
      links: [
        { label: '教师端', url: 'http://example.com:8081/apk/teacher.apk' },
        { label: '家长端', url: 'http://example.com:8082/apk/parent.apk' },
        // ★ 2026-09-29 新增教务端 APK（首个教务端包，2026-09-29 上架；官网上也已加教务端入口）
        { label: '教务端', url: 'http://example.com:8083/apk/admin.apk' }
      ]
    }
  ];
  const out = [];
  ['admin', 'teacher', 'parent', 'mobile', 'site', 'apk'].forEach((k, i) => {
    const v = oaStore.getConfig('oa.url.' + k);
    const item = { name: def[i].name, url: v || def[i].url };
    if (def[i].backup) item.backup = def[i].backup;   // 官网备用入口（点卡片走主地址，点备用行走备用）
    if (def[i].links) item.links = def[i].links;      // 附加链接（APK：教师端/家长端 共用一个卡片）
    out.push(item);
  });
  return out;
}
// 单 URL HTTP 探测（code + 延迟）
// ⚠️ 必须只取响应头：APK 等大文件若读正文，每轮探测都会下载整个包（31MB+，15 秒一次 → 每天数百 MB）
// 策略：优先 HEAD（nginx 支持 → 正文 0 字节）；遇 405/501 再回退 GET 并在收到响应头后立即断开
// 另：带 DSH-OA-Probe UA（服务器端可据此不写访问日志 → 真实流量更易检测）+ keep-alive 复用连接
const PROBE_UA = 'DSH-OA-Probe/1.0';
const probeAgent = new http.Agent({ keepAlive: true, maxSockets: 8, maxFreeSockets: 4 });
function httpProbe(url, timeoutMs) {
  const timeout = timeoutMs || 6000;
  const once = (method) => new Promise((resolve) => {
    const started = Date.now();
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let req;
    try {
      req = http.request(String(url), {
        method: method,
        timeout: timeout,
        agent: probeAgent,
        headers: { 'User-Agent': PROBE_UA, 'Accept-Encoding': 'identity', 'Connection': 'keep-alive' }
      }, (res) => {
        const code = res.statusCode;
        const ms = Date.now() - started;
        try { res.destroy(); } catch (e) { warnOnce("main", e) }   // 不读正文
        finish({ ok: code >= 200 && code < 500, code: code, ms: ms });
      });
    } catch (ex) {
      finish({ ok: false, code: null, ms: Date.now() - started, err: String((ex && ex.message) || ex) });
      return;
    }
    req.on('error', (ex) => finish({ ok: false, code: null, ms: Date.now() - started, err: String((ex && ex.message) || ex) }));
    req.on('timeout', () => { req.destroy(); finish({ ok: false, code: null, ms: Date.now() - started, err: '超时' }); });
    req.end();
  });
  return once('HEAD').then((r) => ((r.code === 405 || r.code === 501) ? once('GET') : r));
}
// 实时监控网址状态（并发探测主地址 + 备用地址 + 附加链接；结果回写 oa.db web_sites，供窗口5与 AI 上下文使用）
async function webCheck(urls) {
  const list = (urls && urls.length) ? urls : oaUrls();
  const out = await Promise.all(list.map(async (u) => {
    const jobs = [httpProbe(u.url, 6000)];
    if (u.backup) jobs.push(httpProbe(u.backup, 6000));
    (u.links || []).forEach(lk => jobs.push(httpProbe(lk.url, 6000)));
    const rs = await Promise.all(jobs);
    let i = 0;
    const item = Object.assign({ name: u.name, url: u.url }, rs[i++]);
    if (u.backup) {
      const b = rs[i++];
      item.backup = u.backup;
      item.backupOk = b.ok;
      item.backupCode = b.code;
      item.backupMs = b.ms;
      item.backupErr = b.err;
    }
    if (u.links && u.links.length) {
      item.links = u.links.map(lk => {
        const r = rs[i++];
        return Object.assign({}, lk, { ok: r.ok, code: r.code, ms: r.ms, err: r.err });
      });
    }
    return item;
  }));
  oaStore.syncWebSites(out.map(o => ({
    name: o.name, url: o.url,
    status: o.ok ? '正常' : '异常',
    note: (o.ok ? ('HTTP ' + o.code + ' · ' + o.ms + 'ms') : (o.err || '离线'))
      + (o.backup ? ('｜备用 ' + (o.backupOk ? ('HTTP ' + o.backupCode + ' · ' + o.backupMs + 'ms') : (o.backupErr || '离线'))) : '')
      + ((o.links && o.links.length)
        ? ('｜' + o.links.map(lk => lk.label + ' ' + (lk.ok ? ('HTTP ' + lk.code) : (lk.err || '离线'))).join('｜'))
        : '')
  })));
  return out;
}
// → ipc/OA.js（37 个通道已搬走）

// ---- 「手机预览」→ preview-window.js（2026-12-01 搬出 199 行 / 8 个入口）----
const previewSvc = require('./preview-window')({ fs, path, http, log, warnOnce, machinePort });
// → ipc/OA.js（37 个通道已搬走）

// ---- AI 助手权限：读代码 / 改代码 / 同步 开关 + 确认模式（ask 写入同步确认｜auto 全自动｜strict 全确认） ----
const AI_PERM_DEFAULTS = { read: true, write: true, sync: true, confirmMode: 'ask' };
function getAiPermissions() {
  const p = Object.assign({}, AI_PERM_DEFAULTS);
  try {
    const raw = oaStore.getConfig('ai.permission');
    if (raw) Object.assign(p, JSON.parse(raw));
  } catch (e) { warnOnce("main", e) }
  return p;
}
function saveAiPermissions(p) {
  const clean = {
    read: !!(p && p.read), write: !!(p && p.write), sync: !!(p && p.sync),
    confirmMode: p && ['ask', 'auto', 'strict'].indexOf(p.confirmMode) >= 0 ? p.confirmMode : 'ask'
  };
  oaStore.setConfig('ai.permission', JSON.stringify(clean));
  return clean;
}
// → ipc/OA.js（37 个通道已搬走）

// ---- AI 代码修改（安全边界：仅 backend/ 与 web/ 源码；禁止 .env；写入前自动备份到 D 盘 data/oa-code-backups） ----
const OA_CODE_ROOTS = ['backend', 'web'];
const OA_CODE_BACKUP_DIR = path.join(SHELL_DATA_DIR, 'oa-code-backups');
function resolveOaCodePath(rel) {
  const root = oaStore.getConfig('oa.path.local') || '<资料库>';
  const r = String(rel || '').replace(/^[\\/]+/, '').replace(/\\/g, '/');
  if (!r || r === '.' || r.startsWith('..') || r.indexOf('/../') >= 0 || r.indexOf('\0') >= 0) return null;
  const seg = r.split('/')[0];
  if (OA_CODE_ROOTS.indexOf(seg) < 0) return null;
  const rootRes = path.resolve(root);
  const full = path.resolve(root, r);
  if (full !== rootRes && !full.startsWith(rootRes + path.sep)) return null;
  if (/(^|[\\/])\.env($|\.)/.test(full)) return null;
  return full;
}
// → ipc/OA.js（37 个通道已搬走）
// ---- 助手→SSH 终端可见通道：助手把命令写入 inbox，SSH 面板拾取后走与手动输入相同的执行路径，结果回写 outbox ----
const AGENT_INBOX = path.join(SHELL_DATA_DIR, 'agent-shell-inbox.jsonl');
const AGENT_OUTBOX = path.join(SHELL_DATA_DIR, 'agent-shell-outbox.jsonl');
const agentReadLines = (f) => {
  try {
    if (!fs.existsSync(f)) return [];
    return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)
      .map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
  } catch (e) { return []; }
};
const agentWriteLines = (f, arr) => {
  try { fs.writeFileSync(f, arr.map(x => JSON.stringify(x)).join('\n') + (arr.length ? '\n' : ''), 'utf8'); } catch (e) { warnOnce("main", e) }
};
  // ---- OA 域 IPC：37 个通道 + 采集缓存 + 预览窗口 + AI 代码读写 ----
  // ⚠ oa: 前缀下其实是两簇：OA 运维（status/logs/files/sync/...）与预览窗口（appWindow*，依赖 PREVIEW_*）。
  //    两簇共用 oa: 命名但不是同一个域；真要再拆，先给预览窗口换前缀再拆。
  oaMod = require('./ipc/OA')({
    ipcMain: ipcMain, fs: fs, path: path, warnOnce: warnOnce,
    oaStore: oaStore, oaSsh: oaSsh, oaState: oaState,
    // OA 运维侧 helper / 常量
    scenarioMeta: scenarioMeta, applyOaScenario: applyOaScenario,
    gitIgnoredNames: gitIgnoredNames, oaUrls: oaUrls, webCheck: webCheck,
    getAiPermissions: getAiPermissions, saveAiPermissions: saveAiPermissions,
    OA_CODE_BACKUP_DIR: OA_CODE_BACKUP_DIR, resolveOaCodePath: resolveOaCodePath,
    AGENT_INBOX: AGENT_INBOX, AGENT_OUTBOX: AGENT_OUTBOX,
    agentReadLines: agentReadLines, agentWriteLines: agentWriteLines,
    // 预览窗口侧（oa:appWindow* 用）
    PREVIEW_ROOT: previewSvc.PREVIEW_ROOT, PREVIEW_PORT: previewSvc.PREVIEW_PORT, PREVIEW_APPS: previewSvc.PREVIEW_APPS,
    PREVIEW_PIDS: previewSvc.PREVIEW_PIDS, PREVIEW_PINNED: previewSvc.PREVIEW_PINNED,
    findBrowser: previewSvc.findBrowser, startPreviewServer: previewSvc.startPreviewServer, doPinPreview: previewSvc.doPinPreview,
  });
// → ipc/OA.js（37 个通道已搬走）

// ================= OA 运维：上下文收集 / 系统提示 / 动作执行 / 终端执行 =================
// 只读 oa-store（D 盘 data/oa.db），绝不含任何股票数据；接入真实 SSH 后采集器把真实数据写入 oa.db。
function collectOaContext() {
  const st = oaStore.getStatus();
  const logs = oaStore.getLogs(12);
  const web = oaStore.listWebSites();
  const bks = oaStore.listBackups(5);
  const urls = oaUrls();
  const syncBrief = oaState.sync && oaState.sync.ok
    ? oaState.sync.mappings.map(m => ({ label: m.label, status: m.status, inSync: m.inSync, pushTotal: m.pushTotal, pullTotal: m.pullTotal }))
    : null;
  // 最近一次真实日志抓取（后端 + nginx 各取末尾若干行），供 AI 按需诊断
  const realLogs = {};
  if (oaState.logs && oaState.logs.sources) {
    if (oaState.logs.sources.backend) realLogs.backend = oaState.logs.sources.backend.slice(-15);
    if (oaState.logs.sources.nginx) realLogs.nginx = oaState.logs.sources.nginx.slice(-15);
    if (oaState.logs.sources['nginx-error'] && oaState.logs.sources['nginx-error'].length) realLogs['nginx-error'] = oaState.logs.sources['nginx-error'].slice(-15);
    if (oaState.logs.sources.mysql && oaState.logs.sources.mysql.length) realLogs.mysql = oaState.logs.sources.mysql.slice(-15);
  }
  return {
    connected: oaStore.sshConnected(),
    host: oaStore.getConfig('ssh.host'),
    user: oaStore.getConfig('ssh.user'),
    port: oaStore.getConfig('ssh.port'),
    backupStrategy: oaStore.getConfig('backup.strategy'),
    status: st,
    logs: logs,
    web: web,
    backups: bks,
    urls: urls,
    sync: syncBrief,
    realLogs: realLogs
  };
}

// <客户>教务 OA 项目内置信息（与项目 README/云控台一致；作为助手对项目的固有认知）
function oaProjectBrief() {
  const localRoot = oaStore.getConfig('oa.path.local') || '<资料库>';
  const code = oaStore.getConfig('oa.path.code') || '/opt/langchen_oa';
  const www = oaStore.getConfig('oa.path.www') || '/var/www';
  return [
    '【项目】<客户>教务内部管理系统（<客户>教育 OA）',
    '- 端：Web 管理后台（Vue3 + Element Plus + Vite + Pinia）；教师移动端 App（uni-app）；家长移动端 App（uni-app）',
    '- 后端：Node.js + Express + JWT；数据库 MySQL 8.0；部署 Nginx 反向代理 + HTTPS + pm2（应用名 langchen-oa，端口 3000）',
    '- 角色权限硬隔离：超级管理员 / 教务专员 / 授课教师',
    '- 功能边界：教务管理与教学管理；不含财务/报销/人事/采购/收费/家长端功能',
    '- 账号由后台手动创建，禁止自助注册',
    '- 本地代码：' + localRoot + '；云端代码：' + code + '；站点目录：' + www + '（admin/teacher/parent 三个站点）',
    '- 同步映射（本地 ↔ 云端）：后端 ' + localRoot + '\\backend ↔ ' + code + '/backend；管理后台 ' + localRoot + '\\web\\dist ↔ ' + www + '/admin；教师端/家长端 H5 构建产物 ↔ ' + www + '/teacher|parent（与云控台 push/pull 增量同步一致，排除 node_modules/.git/dist/.env/*.log）',
    '- 运维：pm2 管理后端进程（重启/日志），nginx 管理三个站点，MySQL 8.0 数据库备份'
  ].join('\n');
}

// OA 助手系统提示（像普通对话一样自由；项目背景仅供参考，不设束缚性规则）
function buildOaSystem(c) {
  const L = [];
  L.push('你是用户「<客户>教务内部管理系统」（<客户>教育 OA）项目的专职维护与更新助手。本项目是你在本对话中的长期职责：帮用户维护、排查、修改、同步这个项目的代码、数据与部署。项目源码在本机 ' + (oaStore.getConfig('oa.path.local') || '<资料库>') + '（全部在 D/E 盘，绝不碰 C 盘）。');
  L.push('你可以像普通对话一样自由聊天、帮忙分析问题、给出建议、协助改代码，不必拘泥于运维话术。');
  L.push('下面是该项目（<客户>教育 OA）的背景信息与当前状态，回答项目相关问题时可作参考。');
  L.push('');
  L.push(oaProjectBrief());
  L.push('');
  // 项目主上下文（oa-context.md）：自动注入，助手直接掌握项目全貌，无需临时翻文件
  try {
    const ctxPath = path.join(__dirname, 'scenarios', 'oa-context.md');
    if (fs.existsSync(ctxPath)) {
      const ctx = fs.readFileSync(ctxPath, 'utf8').trim();
      if (ctx) {
        L.push('【项目速查（自动注入）】');
        L.push(ctx);
        L.push('');
      }
    }
  } catch (e) { warnOnce("main", e) }
  if (c.connected) {
    L.push('【连接状态】已接入真实服务器 ' + (c.host || '') + (c.user ? '（' + c.user + '@' + (c.host || '') + '）' : ''));
  } else {
    L.push('【连接状态】尚未接入真实服务器，当前为演示数据；回答时如实说明，并可给出接入真实数据后应执行的检查步骤。');
  }
  const st = c.status;
  if (st) {
    L.push('【服务器】' + (st.host || '未知') + ' · ' + (st.os || '') + ' · 运行 ' + (st.uptime || '') +
      ' · CPU ' + (st.cpu != null ? st.cpu + '%' : '--') + ' / 内存 ' + (st.mem != null ? st.mem + '%' : '--') +
      ' / 磁盘 ' + (st.disk != null ? st.disk + '%' : '--'));
    if (Array.isArray(st.services) && st.services.length) {
      L.push('【服务状态】' + st.services.map(s =>
        s.name + ' ' + (s.ok ? '✓' : '✗') + (s.state ? '(' + s.state + ')' : '')).join('；'));
    }
  }
  if (Array.isArray(c.urls) && c.urls.length) {
    L.push('【相关网址】' + c.urls.map(u => u.name + ' ' + u.url).join('；'));
  }
  if (Array.isArray(c.web) && c.web.length) {
    L.push('【网页状态(实时探测)】' + c.web.map(w => w.name + ' ' + w.url + ' [' + w.status + (w.note ? ' ' + w.note : '') + ']').join('；'));
  }
  if (Array.isArray(c.logs) && c.logs.length) {
    L.push('【最近操作日志(最近 ' + c.logs.length + ' 条)】');
    c.logs.slice(0, 10).forEach(l => L.push('- ' + (l.ts || '').slice(5, 16) + ' [' + l.level + '] ' + l.msg));
  }
  if (c.realLogs && (c.realLogs.backend || c.realLogs.nginx || c.realLogs['nginx-error'] || c.realLogs.mysql)) {
    L.push('【真实日志(最近一次抓取的末尾片段)】');
    if (c.realLogs.backend && c.realLogs.backend.length) {
      L.push('— 后端(pm2 langchen-oa)：');
      c.realLogs.backend.slice(-12).forEach(x => L.push('  ' + x));
    }
    if (c.realLogs['nginx-error'] && c.realLogs['nginx-error'].length) {
      L.push('— Nginx 错误：');
      c.realLogs['nginx-error'].slice(-8).forEach(x => L.push('  ' + x));
    }
    if (c.realLogs.nginx && c.realLogs.nginx.length) {
      L.push('— Nginx 访问(最近 ' + Math.min(8, c.realLogs.nginx.length) + ' 条)：');
      c.realLogs.nginx.slice(-8).forEach(x => L.push('  ' + x));
    }
    if (c.realLogs.mysql && c.realLogs.mysql.length) {
      L.push('— MySQL：');
      c.realLogs.mysql.slice(-8).forEach(x => L.push('  ' + x));
    }
    L.push('（日志由窗口4实时抓取缓存；如需更完整日志，可让用户在窗口2执行 tail/pm2 logs 查看）');
  }
  if (Array.isArray(c.sync) && c.sync.length) {
    L.push('【本地↔云端同步(最近一次比对)】' + c.sync.map(s =>
      s.label + ' ' + (s.inSync ? '已同步' : ('待同步 推送' + (s.pushTotal || 0) + '/拉取' + (s.pullTotal || 0)))).join('；'));
  }
  if (Array.isArray(c.backups) && c.backups.length) {
    L.push('【数据库备份】最近：' + c.backups.slice(0, 3).map(b => b.name + ' ' + (b.size || '')).join('、') +
      (c.backupStrategy ? '；策略：' + c.backupStrategy : ''));
  }
  L.push('');
  L.push('回答时自然、直接、友好，用简体中文；涉及项目实时数据时以上面给出的信息为准，不确定就如实说明不确定，不要编造。');
  L.push('');
  L.push('如果你需要修改项目代码或执行本地↔云端同步，可以用下面的工具语法，系统会自动执行并在对话里展示结果（写入与同步前会请用户确认）：');
  L.push('- 读取文件：[工具 read:backend/src/xxx.js]');
  L.push('- 修改文件：[工具 write:backend/src/xxx.js] 后紧跟一个代码块 ```js 完整新内容 ```（每次一个文件，输出完整内容）');
  L.push('- 同步：[工具 sync:push:backend] / [工具 sync:pull:backend]');
  L.push('只允许 backend/ 与 web/ 下的源码文件，禁止 .env；写入前系统会自动备份原文件到 D 盘 data/oa-code-backups/。');
  return L.join('\n');
}

// 执行一键操作（当前为演示：记录到操作日志；接入真实 SSH 后改为远程执行）
  // runOaAction / runOaShell 已搬进 ipc/OA.js

  // runOaShell 已搬进 ipc/OA.js


// → ipc/market.js（45 个通道已搬走）
// ---- 交易（同花顺口径：费用 / 摊薄成本 / T+1 / 已实现盈亏）----
// → ipc/market.js（45 个通道已搬走）
// 费率设置（佣金/印花税/过户费）
// → ipc/market.js（45 个通道已搬走）
// ---- 板块每日快照（趋势看板历史数据：按 市场+日期 存当天各板块行情概况）----
// → ipc/market.js（45 个通道已搬走）
// ---- 账户 / 总资产（现金、资产快照）----
// → ipc/market.js（45 个通道已搬走）

// ---- 股票助手：运行 Python 数据脚本（akshare / baostock）----
const PYTHON = '<盘根>:\\software\\yuyanhuanjing\\python\\python.exe';
// → ipc/market.js（45 个通道已搬走）

// ---- 股票助手：真实行情（腾讯行情接口，批量 0.5s 级）----
// → ipc/market.js（45 个通道已搬走）

// ---- K线缓存的时效判定（★2026-10-15 加）----
// 原来缓存命中只看"非空"⇒ 日/周/月K 一旦写过就**永不回源**（实测 660 行 day 缓存里 633 行早于当天），
// 打开老票看到的是几天前的K线，选股器「波段启动」的 60 日位置 / 距 MA20 也跟着算错。
// 规则：① 缓存里最后一根K线的日期 ≥ "最近一个应当已有K线的交易日" ⇒ 新鲜；
//       ② 这一行缓存本身是今天写的（今天已经问过上游，它就给到这儿）⇒ 也算新鲜，避免节假日/停牌反复白拉。
function bjDayStr(offsetDays) {
  const d = new Date(Date.now() + 8 * 3600e3 - (offsetDays || 0) * 86400e3);
  return d.toISOString().slice(0, 10);
}
function expectedBarDate() {
  const bj = new Date(Date.now() + 8 * 3600e3);
  const hm = bj.getUTCHours() * 100 + bj.getUTCMinutes();
  const isDay = (x) => x.getUTCDay() >= 1 && x.getUTCDay() <= 5;
  let d = new Date(bj.getTime());
  if (!isDay(d) || hm < 930) d = new Date(d.getTime() - 86400e3);   // 今天还没开盘（或本来不是交易日）⇒ 从昨天起找
  for (let i = 0; i < 7 && !isDay(d); i++) d = new Date(d.getTime() - 86400e3);
  return d.toISOString().slice(0, 10);
}
function klineCacheFresh(cached) {
  if (!cached || !cached.ok || !cached.kline || !cached.kline.length) return false;
  const last = cached.kline[cached.kline.length - 1];
  const lastDay = String((last && last[0]) || '');
  if (lastDay && lastDay >= expectedBarDate()) return true;
  return String(cached._ts || '').slice(0, 10) === bjDayStr(0);
}

  // ---- 行情 IPC（45 个通道）：自选 / 记忆 / 聊天 / 盯盘 ----
  // ⚠ PYTHON / klineCacheFresh / stockStore 都在行情段末尾，require 只能放这里
  require('./ipc/market')({
    ipcMain: ipcMain, stockStore: stockStore, normScenario: normScenario,
    warnOnce: warnOnce, PYTHON: PYTHON, klineCacheFresh: klineCacheFresh,
  });

// ---- K线历史数据（腾讯接口：日/周/月 K + 当日分时），供 K线图表面板 ----
// 持久缓存：先读 data/market.db 的 kline_cache（按 code+period），命中直接返回；
// 未命中才请求腾讯接口，成功后写入缓存，下次秒开。
// → ipc/market.js（45 个通道已搬走）

// ---- 批量日K线（选股器打分用）：优先读缓存，未命中并发拉腾讯，返回 { ok, data: { code: kline } } ----
// → ipc/market.js（45 个通道已搬走）

// ---- 全市场排名（东方财富 clist：涨幅榜/跌幅榜双向扫描）----
// 供选股器使用：情绪（涨跌家数/涨停数）、超跌反弹（60日跌幅榜）、波段启动（涨幅榜）。
// 返回 { ok, type, list: [{code,name,price,pct,chg,vol,turn,mcap,totalMcap}], ts }
// → ipc/market.js（45 个通道已搬走）

// ---- 插件 / 模型 面板（只读；数据全部来自项目文件夹，核心原则：不落 C 盘） ----
// 插件源：源码版在 <工作台>\插件（与 引擎 同级、不在引擎里）；安装版由 extraResources 放到 resources\插件。
// 引擎升级只替换 引擎 目录，插件留在原地，所以这里不再写死 HARNESS_DIR\插件。
const PLUGINS_DIR = fs.existsSync(path.join(HARNESS_DIR, '插件'))
  ? path.join(HARNESS_DIR, '插件')
  : path.join(__dirname, '..', '插件');
const DSH_DATA_DIR = path.join(HARNESS_DIR, '.dsh');
const SETTINGS_PATH = path.join(DSH_DATA_DIR, 'settings.yaml');

// 已安装插件清单：扫描 dsh 项目的「插件」目录（每个子目录一个插件，含 package.json 元信息）
ipcMain.handle('plugins:list', () => {
  const out = {
    pluginsDir: PLUGINS_DIR,
    dataDir: DSH_DATA_DIR,
    plugins: [],
    builtinDir: path.join(HARNESS_DIR, 'packages'),
    builtinCount: 0
  };
  try {
    if (fs.existsSync(PLUGINS_DIR)) {
      for (const d of fs.readdirSync(PLUGINS_DIR)) {
        const dir = path.join(PLUGINS_DIR, d);
        let st = null;
        try { st = fs.statSync(dir); } catch (e) { continue; }
        if (!st.isDirectory()) continue;   // 跳过 开发约定.md 等文件
        let name = d, version = null, description = '';
        const pkgPath = path.join(dir, 'package.json');
        if (fs.existsSync(pkgPath)) {
          try {
            const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
            name = pkg.name || d;
            version = pkg.version || null;
            description = pkg.description || '';
          } catch (e) { warnOnce("main", e) }
        }
        const plugin = { name, displayName: d, version, description, path: dir };
        // 插件自身的 缓存/ 与 配置/ 目录（展示本地化数据位置）
        for (const sub of ['缓存', 'data', 'cache']) {
          const sp = path.join(dir, sub);
          try { if (fs.statSync(sp).isDirectory()) { plugin.cacheDir = sp; break; } } catch (e) { warnOnce("main", e) }
        }
        for (const sub of ['配置', 'config']) {
          const sp = path.join(dir, sub);
          try { if (fs.statSync(sp).isDirectory()) { plugin.configDir = sp; break; } } catch (e) { warnOnce("main", e) }
        }
        out.plugins.push(plugin);
      }
    }
    // 内置插件包数量（packages/client + packages/host 下的包）
    let n = 0;
    for (const base of [path.join(HARNESS_DIR, 'packages', 'client'), path.join(HARNESS_DIR, 'packages', 'host')]) {
      try {
        n += fs.readdirSync(base).filter(x => { try { return fs.statSync(path.join(base, x)).isDirectory(); } catch (e) { return false; } }).length;
      } catch (e) { warnOnce("main", e) }
    }
    out.builtinCount = n;
  } catch (e) { warnOnce("main", e) }
  return out;
});

// ---- 技能清单 + 技能进化 → ipc/skills.js（2026-12-01 搬出 3 个通道：list / open / call）----
require('./ipc/skills')({ ipcMain, fs, path, os, shell, DSH_HOME, shellDir: __dirname, runToolSync, warnOnce, log });

// ---- 设置 / 外观 / 模型提供方 → ipc/prefs.js（2026-12-01 搬出 4 个通道）----
require('./ipc/prefs')({ ipcMain, path, fs, shell, warnOnce, windowOfEvent, DSH_DATA_DIR, SETTINGS_PATH });

// ---- 余额实时显示 → ipc/balance.js（2026-12-01 搬出 3 个通道）----
const balanceSvc = require('./ipc/balance')({ ipcMain, path, fs, http, shell, warnOnce, broadcast, BASE, DSH_HOME, DSH_DATA_DIR });

// ============ 手机远程访问 → ipc/remote-access.js（2026-12-01 搬出 4 个通道）============
require('./ipc/remote-access')({
  ipcMain, path, fs, warnOnce, BASE, PLUGINS_DIR,
});
// → ipc/prefs.js（theme:set-window-bg 已搬走，2026-12-01）

// → ipc/prefs.js（models:list 已搬走，2026-12-01）

// ===========================================================================
// 顶栏状态区（2026-10-16 新增：① 上下文压力灯 ② 谁在等我 ③ 快照/回滚）
//   **纯增量**：不动任何现有按钮 / IPC；渲染层在 renderer\topbar-status.js，读不到这组桥就不显示。
//   为什么放主进程：只有这里能读文件、能 spawn 脚本（渲染层没有 fs）。
// ===========================================================================
const TOPBAR_CTX = path.join(HARNESS_DIR, '.dsh', 'skills', 'context-overflow', 'ctx.mjs');
const TOPBAR_MEM = path.join(HARNESS_DIR, '场景项目信息');
const TOPBAR_CARD = path.join(__dirname, 'scenarios', 'dsh-gui-context.md');
const TOPBAR_BK = path.join(SHELL_DATA_DIR, 'backups');
const TOPBAR_ROOT = path.dirname(__dirname);   // <工作台>

// ---- 人格待办 + 顶栏运行 helper + 最近文件夹 → topbar-service.js（2026-12-01 搬出 235 行 / 9 个入口）----
const topbarSvc = require('./topbar-service')({ fs, path, log, warnOnce, spawn, spawnSync, scriptEnv, petSvc, DSH_HOME, shellDir: __dirname, TOPBAR_ROOT, TOPBAR_BK, SHELL_DATA_DIR });

// → ipc/topbar.js（28 个通道已搬走）

// ① 上下文压力：跑 ctx.mjs --panels --json（名册里的 10 面板 + 5 帮手；只回传渲染层要的字段）
//   ⛔ 必须走异步版：spawnSync 会把主进程连整个窗口一起卡住（实测 0.3s/次 × 每 90s 一次）
// 2026-10-19（宿主）：「负载胶囊」取数 —— CPU% 用 os.cpus() 差值（零子进程），GPU 用 nvidia-smi 一次读数（约 40ms）。
//   ★ 资源纪律：渲染层只在**窗口有焦点**时每 5 秒调一次 ⇒ 不在前台时这个 IPC 一次都不跑（不额外养进程/定时器）。
let __loadCpuPrev = null;
function loadCpuPercent() {
  const cpus = os.cpus() || [];
  let idle = 0, total = 0;
  for (const c of cpus) {
    const t = c.times || {};
    idle += t.idle || 0;
    total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
  }
  const prev = __loadCpuPrev;
  __loadCpuPrev = { idle, total };
  if (!prev) return null;                       // 第一次没有差值可算 ⇒ 返回 null，下次就有了
  const di = idle - prev.idle, dt = total - prev.total;
  return dt > 0 ? Math.max(0, Math.min(100, Math.round((1 - di / dt) * 100))) : null;
}
function nvidiaSmiOnce() {
  return new Promise((resolve) => {
    const exe = 'C:\\Windows\\System32\\nvidia-smi.exe';
    let out = '', done = false, cp = null;
    try { cp = spawn(exe, ['--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], { windowsHide: true }); }
    catch (e) { return resolve(null); }
    const t = setTimeout(() => { try { cp.kill(); } catch (e) { warnOnce("main", e) } if (!done) { done = true; resolve(null); } }, 3000);
    cp.stdout.on('data', (d) => { out += d; });
    cp.stderr.on('data', () => { /* 没 N 卡会往 stderr 写，忽略 */ });
    cp.on('error', () => { if (!done) { done = true; clearTimeout(t); resolve(null); } });
    cp.on('close', () => { if (done) return; done = true; clearTimeout(t); resolve(out); });
  });
}
ipcMain.handle('kun:sys:load', async () => {
  const out = { ok: true, at: Date.now(), cpu: null, gpu: null };
  try { out.cpu = loadCpuPercent(); } catch (e) { warnOnce("main", e) }
  // 2026-10-20（宿主：顶栏加内存）—— os.totalmem/freemem ⇒ 已用百分比 + GB（零子进程）
  try {
    const tot = os.totalmem(), free = os.freemem();
    out.mem = { usedPct: Math.round((1 - free / tot) * 100), usedGB: Math.round((tot - free) / 1073741824 * 10) / 10, totalGB: Math.round(tot / 1073741824 * 10) / 10 };
  } catch (e) { warnOnce("main", e) }
  try {
    const raw = await nvidiaSmiOnce();
    if (raw) {
      const p = String(raw).trim().split(/\r?\n/)[0].split(',').map((s) => s.trim());
      if (p.length >= 5 && p[1] !== '' && !isNaN(Number(p[1]))) {
        out.gpu = { name: p[0], util: Number(p[1]), temp: Number(p[2]), memUsed: Number(p[3]), memTotal: Number(p[4]) };
      }
    }
  } catch (e) { warnOnce("main", e) }
  return out;
});
// ==========================================================================================
// 2026-10-20（宿主：把常用网站的"智能抠图"做成**本地**工具）—— 本地 rembg，图片不出本机。
//   引擎在 <工作台>\工具\抠图\venv（Python + rembg + onnxruntime CPU），模型放同目录 models（U2NET_HOME）。
//   ⚠ 这两条在主进程 ⇒ 加完要**重启一次工作台**才会出现（渲染层会先显示"要重启"提示，不会白屏）。
//   资源纪律：跑一张图起一次进程，算完就退（不常驻）；模型只在第一次用时下载。
// ==========================================================================================
/* 开源版：本地抠图（IPC + Python 引擎）已移除 */
;
// → ipc/topbar.js（28 个通道已搬走）

// ---- 社交场景「消息流」（2026-11-13）----
// 数据面在 social.js（读社交会话的 transcript + 探 OneBot 3000/3001 + 看两个 IM 插件装没装），这里只接 IPC。
// 为什么要它：通道（协议端 / dsh-im 凭据）是别人的活，但**在面板里看得见**是本工作台的活 ——
//   没有这一格，社交场景只剩一个 AI 对话框，用户说的「割裂感」就在这里。
// 只读：不写会话、不改场景、不启停引擎；通道没通就诚实地显示没通，渲染层不许把它画成绿的。
const socialService = socialSvc.createService({ dshHome: DSH_HOME });

// ---- 通用社交回复策略（2026-11-19）----
// 微信 / QQ / 飞书共用一套 emoji、表情包频率；通道只声明能力，不各装一套开关；口吻归人格卡。
// 这里读写的是 外壳\data\社交回复.json；DSH_HOME 显式传入，避免主进程环境变量
// 只给引擎子进程设了 DSH_HOME、外壳自己读不到镜像路径。
const socialReplySvc = require('./social-reply');

// ---- QQ 私聊 / 群聊独立会话（2026-11-19）----
// 用户原话：QQ 也要私聊群聊独立会话，不然会串数据。这里只改 Q 桥接的 routes，
// 建会话走 create-session.mjs；写配置优先走插件 /api/qq-bridge/save 热生效，失败才落文件等重启。
const qqChatService = qqChatSvc.createService({
  dshHome: DSH_HOME,
  scenariosDir: SCENARIOS_DIR,
  base: BASE,
  getToken: function () { return harnessToken; },
  env: function (extra) { return scriptEnv(extra); },
  log: log
});

// ---- QQ 媒体能力（2026-11-19）----
// 语音转写 / 语音合成统一在这里；不写进 dsh-onebot-channel，
// 插件升级不会被覆盖，群聊随机接话和 QQ 卡片共用同一份状态。
const qqMediaService = qqMediaSvc.createService({ dshHome: DSH_HOME, log: log });

// ---- QQ 群聊旁听 / 随机接话（2026-11-19）----
// 普通 @ 仍由 dsh-onebot-channel 走原路由；这里只旁听没被 @ 的群消息，
// 按概率和闸门决定是否在那个群的独立 DSH 会话里生成一句，再用 OneBot 发出去。
const qqGroupService = qqGroupSvc.createService({
  dshHome: DSH_HOME,
  base: BASE,
  getToken: function () { return harnessToken; },
  media: qqMediaService,
  // 外发闸门在下方创建（outGateService）；这里延迟取，群消息发送时它一定已就绪。
  gate: {
    sendGroupText: function (groupId, text) { return outGateService.sendQqGroupText(groupId, text); },
    sendGroupMessage: function (groupId, parts) { return outGateService.sendQqGroupMessage(groupId, parts); }
  },
  log: log
});

// ---- 聊天长期档案（2026-11-19）----
// 数据面在 social-profile.js：读 SnowLuma 的 messages.db（只读），写 引擎数据\.dsh\社交档案\chat-archive.db。
// 普通闲聊不查；只有 DSH 工具在「昨天/上次/谁说过/原话」这类历史意图时按需查。
// 不含任何发送动作；同步失败把原因写进状态，面板显示红项，不静默当「没消息」。
const chatArchiveService = chatArchiveSvc.createService({
  dshHome: DSH_HOME,
  log: log
});


// ---- QQ 个人号桥接（SnowLuma，2026-11-13）----
// 用户要求：随工作台一起启动、省掉单独启动；控制台不常驻面板，由「社交」场景里的齿轮按钮按需开窗。
// 生命周期归壳（和引擎同一条规矩）：壳退出时把子进程一起收掉，不在壳外单开一只。
// 只读状态 + 两个动作：status / start / stop；协议本身（QQ 注入、OneBot 端口）在 SnowLuma 控制台里配。
// 2026-11-19：注入不再交给 SnowLuma 的「全量 autoLoad」，由本壳按 QQ 号挑（bridge:qq-autoload-*）。
const bridgeService = bridgeSvc.createService();

// ---- 外发安全闸门（2026-11-18）----
// 用户要求：只写提示词不够，要有机制；机制要可配置。落位：
//   · 判定唯一出处：外壳\outbound-gate.js（工具\outbound-gate.mjs 只是命令行壳）
//   · QQ：本机代理 3100 → SnowLuma 的 OneBot HTTP；把插件 onebotHttp 指过来，发送必经这里
//   · 微信：createService 时把 gate 注入微信通道，_reply() 返回正文前过闸
//   · 飞书：dsh-im 直连云端，出站不可拦，开关默认关；接线前要先换成自己的发送器
// 生命周期归壳：起代理 / 退出收掉；代理起不来写日志 + 状态给面板（不许静默当没事）。
const outGateService = outGateSvc.createService({
  dshHome: DSH_HOME,
  base: BASE,
  getToken: function () { return harnessToken; },
  media: qqMediaService,
  log: log
});

// ---- 微信个人号通道（whale_girl，2026-11-18）----
// 定位：鲸鲸只做微信收发，回复由 DSH「胡闹的大肥鱼」会话生成（换脑插件把消息转到 31241 适配器）。
// 生命周期归壳：start 拉起鲸鲸内核/桥接/适配器，stop 只杀自己拉起的子进程；外部已起的实例只复用、不杀。
// 状态与自检走 IPC；社交卡片读 外壳\data\微信通道\状态.json（10 秒刷新）画「通/待/无」。
const wechatService = wechatSvc.createService({
  dshHome: DSH_HOME,
  base: BASE,
  getToken: function () { return harnessToken; },
  gate: outGateService,
  // 微信入站/出站都写聊天档案；档案故障只记日志，不影响回消息。
  archive: function (msg) {
    try { return chatArchiveService.archiveWechat(msg); } catch (e) { log('[wechat] 档案写入异常：' + ((e && e.message) || e)); return null; }
  },
  log: log
});
// → ipc/wechat.js（20 个通道已搬走，含 sync-breeze 的说明注释；本段只留 service 创建）
// 社交 / QQ / 通道 / 出站闸门的 IPC 已搬到 ipc/social.js（2026-11-27）；service 实例仍在这里创建，
require('./ipc/social')({
  ipcMain: ipcMain, path: path, fs: fs, shell: shell,
  DSH_HOME: DSH_HOME, SHELL_DATA_DIR: SHELL_DATA_DIR, warnOnce: warnOnce,
  socialService: socialService, socialReplySvc: socialReplySvc,
  qqChatService: qqChatService, qqMediaService: qqMediaService, qqGroupService: qqGroupService,
  chatArchiveService: chatArchiveService, bridgeService: bridgeService, outGateService: outGateService
});
require('./ipc/wechat')({ ipcMain, wechatService, qqMediaService });
// ---- 程序开发 · 需求记录（2026-11-30）----
// 独立 SQLite（外壳\data\需求库.db），只做个人需求台账，不接工作台记忆 / 每轮注入。
// 服务懒打开：启动与「启动冒烟」都不会建库文件，第一次读写才落盘。
const reqSvc = require('./requirement-store').createService({ dataDir: SHELL_DATA_DIR, log: log });
require('./ipc/requirement')({
  ipcMain, reqSvc, log, dialog, nativeImage, clipboard,
  getWindow: function () { return mainWindow }
});
ipcMain.handle('clipboard:write', (e, text) => { clipboard.writeText(String(text || '')); return { ok: true }; });
ipcMain.handle('shell:open-path', async (e, p) => {
  const target = String(p || '');
  if (!target) return { ok: false, error: '空路径' };
  try {
    if (/^https?:/i.test(target)) { shell.openExternal(target); return { ok: true }; }
    const err = await shell.openPath(target);
    return err ? { ok: false, error: err } : { ok: true };
  } catch (ex) { return { ok: false, error: String((ex && ex.message) || ex) }; }
});

// ---- 桌宠设置与桌面身体控制 → ipc/pet.js（2026-12-01 搬出 15 个通道）----
require('./ipc/pet')({
  ipcMain, shell, log, warnOnce, DSH_HOME,
  petSvc, petLook, petPersona, petProc, restartPetBodyBridge,
  getBodyClient: function () { return petBodyClient; },
  getBodyTimer: function () { return petBodyTimer; },
  getBodyStarting: function () { return petBodyStarting; },
  getProcSvc: function () { return petProcSvc; },
  getSocialEcho: function () { return petSocialEcho; }
});

// ② 谁在等我：共用定位卡 §六 未办结行 + 各场景记忆 §〇 的「卡点」+ 人格待办 _待办.md
// → ipc/topbar.js（28 个通道已搬走）

// ②.1 人格待办写操作：列表 / 新增 / 办结 / 删除；真源是 _待办.md（不再写 dsh-pet 的 todos.json）
// → ipc/topbar.js（28 个通道已搬走）

// ③ 快照：列最近 12 份 / 立即打一份 / 回滚到指定那份（回滚前弹原生确认框）
// → ipc/topbar.js（28 个通道已搬走）
// ===== 2026-10-24（宿主）：「引擎回退也能记录，上限 5 份」 =====
// 工具（工具\engine-snapshot.mjs）早就支持多代（--list / --restore-gen），这里只把清单翻译成结构化数据给界面。
// → ipc/topbar.js（28 个通道已搬走）

// ⑥ 环境适配（2026-11-12）：换机器 / 换盘符后的自检与自愈
//   跑 外壳\scripts\env-adapt.mjs --json，把结构化结果交给顶栏「⋯ 更多 → 环境适配」渲染。
//   ⛔ 界面不给 --rotate：它会归档现有会话，只能由用户在命令行显式跑。
// ---- 环境适配 + 记忆包 + 引擎更新检查 → engine-update.js（2026-12-01 搬出 12 个入口）----
const engineUpdate = require('./engine-update')({
  fs, path, spawn, dialog, BrowserWindow, app, resolveNodeExe, log, warnOnce, shellDir: __dirname, TOPBAR_ROOT, topbarRunAsync: topbarSvc.topbarRunAsync
});
// → ipc/topbar.js（28 个通道已搬走）
setTimeout(() => { engineUpdate.updateAutoCheck(false).catch(() => {}); }, 40000);
setInterval(() => { engineUpdate.updateAutoCheck(false).catch(() => {}); }, 6 * 3600 * 1000);

  // ---- 顶栏 IPC（28 个通道）：最近文件夹 / 压力 / 待办 / 快照 / 更新检查 ----
  // ⚠ 这些 helper 留在 main.js：updateAutoCheck 的定时器与「系统唤醒补查」还在装配层调用
  // ---- 顶栏 IPC（28 个通道）：最近文件夹 / 压力 / 待办 / 快照 ----
  require('./ipc/topbar')({
    ipcMain: ipcMain, fs: fs, path: path, log: log, warnOnce: warnOnce,
    SHELL_DATA_DIR: SHELL_DATA_DIR,
    TOPBAR_CTX: TOPBAR_CTX, TOPBAR_MEM: TOPBAR_MEM, TOPBAR_CARD: TOPBAR_CARD,
    topbarWorkbenchSessions: topbarSvc.topbarWorkbenchSessions,
    topbarRunAsync: topbarSvc.topbarRunAsync, topbarRecentFolders: topbarSvc.topbarRecentFolders,
    topbarRun: topbarSvc.topbarRun, readPersonaTodo: topbarSvc.readPersonaTodo, personaTodoWrite: topbarSvc.personaTodoWrite,
    TOPBAR_BK: TOPBAR_BK, TOPBAR_ROOT: TOPBAR_ROOT,
    envRun: engineUpdate.envRun, memPkgTool: engineUpdate.memPkgTool, memPkgList: engineUpdate.memPkgList, memPkgResolve: engineUpdate.memPkgResolve,
    updateScript: engineUpdate.updateScript, updateRun: engineUpdate.updateRun, updateSpawnDetached: engineUpdate.updateSpawnDetached,
    updateConfirm: engineUpdate.updateConfirm, updateReadCheck: engineUpdate.updateReadCheck, updateAutoCheck: engineUpdate.updateAutoCheck,
  });


// ===== 2026-10-24（宿主）：「升级中途不小心关闭 ⇒ 自动回滚到上次正常」 =====
// 每次启动先落一枚"这次开过、还没正常退出"的哨（clean:false）；正常退出时改写成 clean:true。
// 下次启动若发现上次 clean:false（崩溃 / 被强关 / 升级中途关掉），60 秒后探一次引擎：
//   · 引擎起来了  → 什么都不做；
//   · 引擎没起来 且 有"正常点" → 自动 engine-snapshot.mjs --restore --yes，并给界面推一条 toast。
// ⛔ 只回「启动配置」，不碰源码/构建产物（源码坏了要走 git，这个工具做不到，也不该自动做）。
const GUARD_FILE = path.join(SHELL_DATA_DIR, 'start-guard.json');
function readGuard() { try { return JSON.parse(fs.readFileSync(GUARD_FILE, 'utf8')); } catch (e) { return null; } }
function writeGuard(obj) { try { fs.writeFileSync(GUARD_FILE, JSON.stringify(obj, null, 2) + '\n', 'utf8'); } catch (e) { warnOnce("main", e) } }
function engineLastGood() {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(SHELL_DATA_DIR, 'engine-good', 'meta.json'), 'utf8'));
    return (m && m.savedAt) ? m : null;
  } catch (e) { return null; }
}
async function guardCheckAfterBoot() {
  const prev = readGuard();
  writeGuard({ clean: false, at: Date.now(), pid: process.pid, appVersion: app.getVersion(), note: '开机登记' });
  if (!prev || prev.clean !== false) return;                 // 上次是正常退出
  if (!autoMaint.autoMaintConfig().rollback.enabled) { log('[guard] 自动回滚已关，跳过'); return; }
  const good = engineLastGood();
  log('[guard] 上次没正常退出（' + (prev.at ? new Date(prev.at).toLocaleString() : '?') + '）⇒ 60 秒后查引擎');
  await sleep(60000);
  let up = false;
  try { up = await probe(); } catch (e) { up = false; }
  if (up) { log('[guard] 引擎正常，不做回退'); writeGuard({ clean: false, at: Date.now(), pid: process.pid, note: '引擎正常' }); return; }
  if (!good) { log('[guard] 引擎没起来，但还没有"正常点"，无法自动回退'); return; }
  const tool = path.join(TOPBAR_ROOT, '工具', 'engine-snapshot.mjs');
  let ok = false;
  try {
    const r = topbarSvc.topbarRun(tool, ['--restore', '--yes'], 120000);
    ok = !!(r && r.ok);
    log('[guard] 自动回退引擎配置 ' + (ok ? '成功' : '失败') + '：' + String((r && r.out) || '').slice(0, 200));
  } catch (e) { log('[guard] 自动回退异常：' + ((e && e.message) || e)); }
  writeGuard({ clean: false, at: Date.now(), pid: process.pid, autoRolledBack: { at: Date.now(), ok, to: good.savedAt } });
  try {
    broadcast('topbar:toast', {
      text: ok ? ('上次没正常退出、引擎也没起来 ⇒ 已自动回到 ' + good.savedAt + ' 的配置，请重启一次工作台')
               : '上次没正常退出、引擎也没起来，自动回退没成功 —— 看 server.log 或手动「引擎回退」',
      bad: !ok, ms: 20000
    });
  } catch (e2) { warnOnce("main", e2) }
}

// ---- 工具清单（2026-11-12 改为实时扫描：新增工具 = 引擎里多一个 dsh-tool-* 包，不再靠人维护 json）----
// 扫描逻辑在 外壳\tool-manifest.js（可脱离 Electron 单测：node 外壳\tool-manifest.js）：
//   ① 启用名单 = <引擎>\node_modules\@deepseek-ai\dsh-base\cordis.patch.yml 里未 disabled 的 dsh-tool-* 行；
//   ② 中文名/说明 = 每个工具包自带 locale\zh.json 的 meta.title / meta.description；
//   ③ 兜底 = 包 package.json 的 description；装了但没在默认 profile 启用的包也列出并标「未启用」。
ipcMain.handle('tools:catalog', () => {
  // 1. 有手写清单就用它（需要人工「大白话补充」的场合；路径不变）
  // 2. 没有就实时扫描 —— 不再报 ENOENT，也不用人补 json（2026-11-12 用户质疑「为什么要维护」）
  const p = path.join(SHELL_DATA_DIR, '工具清单.json');
  if (fs.existsSync(p)) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
    catch (e) { return { updated: null, groups: [], error: String((e && e.message) || e) }; }
  }
  try { return require('./tool-manifest').buildCatalog({ harnessDir: HARNESS_DIR, extraPatches: [path.join(DSH_HOME, 'profiles', 'web', 'cordis.patch.yml')] }); }
  catch (e) { return { updated: null, groups: [], error: '扫描引擎工具包失败：' + String((e && e.message) || e) }; }
});

// ---- 功能台（2026-11-14）：把「只能命令行」的功能接出界面入口（场景「工作台控制台」）----
// 登记表与执行都在 外壳\feature-console.js（可脱离 Electron 自测：node 外壳\feature-console.js）
//   界面只传 id / action / 白名单输入项；主进程照登记表 spawn 脚本，参数逐项进 argv，不拼命令行。
//   五个插件开关的当下状态不让界面猜：一律跑脚本 --status / --check（feature:status，60 秒内复用）。
const featureDesk = require('./feature-console');
// 6 个通道 → ipc/feature.js（2026-12-01 搬出，纯转发）
require('./ipc/feature')({ ipcMain, featureDesk });

// ---- 记忆面板：注入台账 / 代谢 / 待复核 → ipc/memory-panels.js（2026-12-01 搬出 7 个通道）----
require('./ipc/memory-panels')({ ipcMain, path, fs, shell, runToolSync, shellDir: __dirname });



// ---- 记忆条目：纠错 / 软删 / 回收站 → ipc/memory-entries.js（2026-12-01 搬出 8 个通道）----
require('./ipc/memory-entries')({ ipcMain, path, fs, log, runToolSync, shellDir: __dirname });

// ---- 技能进化：已随「技能清单」并入 ipc/skills.js（同一模块，避免二次注册通道）----

// ---- 面板「换会话」按钮（2026-11-12）----
// 一次跑完：写交接（默认从 transcript 摘录，秒级）→ 建新会话 → 场景 json 三字段 + 定位卡 + 身份索引改绑
//   → 旧会话真归档 → 写 reload-panels.cmd 让面板重载。
// 安全：只接受场景 json 里真实登记的 harness 面板 id；命令与参数写死，不拼接用户输入。
// 2026-11-12 二次改版（用户报「点了十几秒没反应」）：默认不再让旧会话跑一整轮 LLM，改由脚本摘录；
// 2026-11-12 三次改版（宿主硬要求）：P| 步骤只落 外壳\data\换会话日志.txt，界面结果统一走顶栏 toast。

// 工具脚本必须用**系统 Node**，不能用 process.execPath（= electron.exe）：
//   Electron 43 内置 Node 24.18 的 zstd 只解 transcript 第一帧（实测 2 MB 只出 217 B、0 个 turn），
//   换会话脚本会永远等不到 turn/end（2026-11-12 一次 10 秒的交接被拖满 600 秒的根因）。
function toolNode() {
  if (process.env.DSH_NODE && fs.existsSync(process.env.DSH_NODE)) return process.env.DSH_NODE;
  const cands = [];
  if (process.env.NVM_SYMLINK) cands.push(path.join(process.env.NVM_SYMLINK, 'node.exe'));
  if (process.env.ProgramFiles) cands.push(path.join(process.env.ProgramFiles, 'nodejs', 'node.exe'));
  if (process.env['ProgramFiles(x86)']) cands.push(path.join(process.env['ProgramFiles(x86)'], 'nodejs', 'node.exe'));
  for (const p of cands) { try { if (fs.existsSync(p)) return p; } catch (e) { warnOnce("main", e) } }
  return 'node';   // 交给 PATH；找不到时 spawn 会报 ENOENT，界面会显示原因
}

// 2026-11-12（宿主）：面板上的操作反馈一律走 toast，这里只留痕迹 —— 每次换会话逐步写一行，
//   事后能查「交接 / 建会话 / 换绑 / 重载 / 耗时」到底卡在哪一步。
// ---- 换会话（交接 / 建会话 / 换绑 / 归档 + 到期自动换）→ session-rotate.js（2026-12-01 搬出 272 行）----
require('./session-rotate')({ ipcMain, fs, path, spawn, log, warnOnce, broadcast, scriptEnv, toolNode, killTree, DSH_HOME, SHELL_DATA_DIR, shellDir: __dirname });

// 进程树杀（Windows）：child.kill() 只结束直接子进程，孙子（sessions.mjs / archive-session.mjs）会继续跑 ⇒
//   上层已经判"超时失败"，json 和归档还在被改，用户看到状态自己跳变。taskkill /T 才杀得干净。
function killTree(pid) {
  try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); }
  catch (e) { try { process.kill(pid); } catch (e2) { warnOnce("main", e2) } }
}

// ---- 换会话执行体 + 自动换会话 tick：已并入 session-rotate.js（同一模块，避免二次注册 harness:rotate）----
// → ipc/topbar.js（28 个通道已搬走）

// 选股器秒开：直接返回本地缓存的最近一次全市场排名（不发网络请求）
// → ipc/market.js（45 个通道已搬走）

// ---- 窗口控制（自定义标题栏用）----
// ★按发起方寻址★：分离窗口上的按钮必须动它自己 —— 若仍用 mainWindow，
// 分离窗口点「关闭」会把主窗口关掉（= 整个应用退出），是这套功能里最危险的坑。
// 2026-10-20（宿主报「点最小化没反应」）—— 实测：**Electron 最大化态下 win.minimize() 偶发无效**
//   （点击到、IPC 也 resolve，但窗口不 iconic；Win32 SW_MINIMIZE 却能；unmaximize 后再 minimize 就正常）。
//   这里加一层兜底：先 minimize，300ms 后还是没最小化 ⇒ 先 unmaximize + minimize，并记住"本来是最大化"，
//   恢复（restore）时再 maximize 回去。日志写 server.log，便于以后核对。
  // ---- 窗口 IPC（8 个通道）：最小化 / 最大化 / 分窗 / 位置 ----
  // ⚠ mainWindow 是 let（窗口创建时才赋值），只能传 getter
  require('./ipc/window')({
    ipcMain: ipcMain, log: log, warnOnce: warnOnce,
    getMainWindow: function () { return mainWindow; },
    windowOfEvent: windowOfEvent, sceneNameOf: sceneNameOf, detachedSceneIds: detachedSceneIds,
    openSceneWindow: openSceneWindow,
  });

// → ipc/window.js（8 个通道已搬走）

// ---- 多窗口（场景分离）：我是谁 / 开场景窗口 / 关自己 / 哪些场景已分离 ----
// → ipc/window.js（8 个通道已搬走）

// ---- 启动页 IPC：当前进度快照 / 失败后重试 ----
ipcMain.handle('boot:state', () => lastBoot);
let bootRunning = false;
ipcMain.handle('boot:retry', async () => {
  if (bootRunning) return { ok: false, err: '正在启动中，请稍候' };
  bootRunning = true;
  try {
    const ok = await startServer();
    if (ok) broadcast('harness:ready');   // 所有窗口都要知道引擎就绪（分离窗口也要开始加载 webview）
    return { ok: ok };
  } catch (e) {
    sendBoot({ stage: 'error', pct: 100, text: '重试失败', detail: (e && e.message) || String(e) });
    return { ok: false, err: (e && e.message) || String(e) };
  } finally {
    bootRunning = false;
  }
});

// ---- 首启下载引擎（2026-11-20）：安装包不随引擎分发，缺引擎时由启动页按下载源补齐 ----
function engineSourceNow() {
  return engineBoot.readSource({
    configPath: MACHINE_FILE_EARLY,
    shippedPath: path.join(__dirname, '引擎源.json')
  });
}
ipcMain.handle('engine:status', () => {
  const d = engineBoot.detect(HARNESS_DIR);
  const s = engineSourceNow();
  return {
    installed: d.ok, version: d.version || '', layout: d.layout || '', reason: d.reason || '', text: d.text,
    source: { ok: s.ok, url: s.url, version: s.version, problems: s.problems }
  };
});
let engineDownloading = false;

// 进度映射：下载 0–80%，校验 84 / 解包 88 / 安装 92
function engineBootProgress(p) {
  if (p.phase !== 'download') {
    log('[engine] 首启引擎：' + p.phase + ' ' + (p.pct || 0) + '% ' + (p.text || ''));
  }
  if (p.phase === 'download') {
    sendBoot({
      stage: 'engine-download', pct: Math.round((p.pct || 0) * 0.8),
      text: '正在下载 DSH 引擎…',
      detail: (p.bytes ? (p.bytes / 1048576).toFixed(1) : '0') + ' / ' +
        (p.total ? (p.total / 1048576).toFixed(1) : '?') + ' MB' +
        (p.speed ? ' · ' + (p.speed / 1048576).toFixed(1) + ' MB/s' : '')
    });
  } else if (p.phase === 'verify') {
    sendBoot({ stage: 'engine-install', pct: 84, text: '校验引擎包…', detail: 'sha256' });
  } else if (p.phase === 'extract') {
    sendBoot({ stage: 'engine-install', pct: 88, text: '解包引擎…', detail: p.text || '' });
  } else if (p.phase === 'install') {
    sendBoot({ stage: 'engine-install', pct: 92, text: '安装引擎…', detail: p.text || '' });
  }
}

// 装好直接起：下载与「选本地包」共用这一段（保证两条路走同一套校验与启动）
async function installEngineThenStart(src, force) {
  const r = await engineBoot.ensure({
    root: HARNESS_DIR, source: src, force: !!force, onProgress: engineBootProgress
  });
  if (!r.ok) {
    sendBoot({ stage: 'engine-missing', pct: 0, text: '引擎安装失败', detail: r.err || '' });
    return { ok: false, err: r.err || '安装失败' };
  }
  sendBoot({ stage: 'spawn', pct: 14, text: '引擎已装好，正在启动…', detail: r.version ? 'v' + r.version : '' });
  const ok = await startServer();       // 重新探测端口 / 选启动方式
  if (ok) broadcast('harness:ready');
  return { ok: ok, version: r.version || '' };
}

ipcMain.handle('engine:download', async () => {
  if (engineDownloading) return { ok: false, err: '正在下载中，请稍候' };
  engineDownloading = true;
  try {
    // 1. 源必须齐：url + sha256（没配就把原因原样给启动页，别静默）
    const src = engineSourceNow();
    if (!src.ok) {
      sendBoot({ stage: 'engine-missing', pct: 0, text: '下载源未配置', detail: src.problems.join('；') });
      return { ok: false, err: src.problems.join('；') };
    }
    return await installEngineThenStart(src, false);
  } catch (e) {
    const msg = (e && e.message) || String(e);
    log('[engine] 首启下载失败: ' + msg);
    sendBoot({ stage: 'engine-missing', pct: 0, text: '引擎下载失败', detail: msg });
    return { ok: false, err: msg };
  } finally {
    engineDownloading = false;
  }
});

// 没有下载源 / 内网离线：直接选本机引擎包（同一套 sha256 + 解包 + 替换）
ipcMain.handle('engine:pick-local', async () => {
  if (engineDownloading) return { ok: false, err: '正在安装中，请稍候' };
  const picked = await dialog.showOpenDialog(mainWindow, {
    title: '选择 DSH 引擎包（.tar.gz）',
    filters: [{ name: '引擎包', extensions: ['gz', 'tgz', 'tar'] }]
  });
  if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { ok: false, canceled: true };
  const file = picked.filePaths[0];
  engineDownloading = true;
  try {
    // 1. 本地包没有发布方给的 sha256，就算一份当完整性基线（防拷坏，不证明来源）
    sendBoot({ stage: 'engine-install', pct: 0, text: '校验本地引擎包…', detail: path.basename(file) });
    const sha = await engineBoot.sha256File(file, function (p) {
      sendBoot({
        stage: 'engine-install', pct: Math.round((p.pct || 0) * 0.8),
        text: '校验本地引擎包…', detail: path.basename(file) + ' · ' + (p.bytes / 1048576).toFixed(1) + ' MB'
      });
    });
    return await installEngineThenStart({ ok: true, url: file, sha256: sha, version: '', origin: ['local'] }, true);
  } catch (e) {
    const msg = (e && e.message) || String(e);
    log('[engine] 本地引擎包安装失败: ' + msg);
    sendBoot({ stage: 'engine-missing', pct: 0, text: '本地引擎包安装失败', detail: msg });
    return { ok: false, err: msg };
  } finally {
    engineDownloading = false;
  }
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', function () {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(async function () {
  // 【已移除】任务栏角标（原来显示"当前窗口数"）：2026-10-15 按用户要求删除。
  //   原因：这台机器上 Windows 的徽章层会压过应用自画的叠加图标（TaskbarBadges=1 时永远显示系统的「1」），
  //   而关掉系统徽章后应用叠加图标也一并不显示 ⇒ 「角标 = 窗口数」在 Windows 这一层做不到 ✗。
  //   想数窗口时：鼠标悬停任务栏那颗按钮，Windows 会弹出各窗口的缩略图 ✓（详见 项目信息.md §47 补3）。
    // 启动流程整体兜底：任何一步抛错都不会变成"静默打不开"——
    // 先尽力保证有一个可见窗口，再弹一次错误提示（含日志路径与回滚方法）。
    loadWinLayout();   // 上次退出时的窗口布局：主窗口位置 + 分离出去的场景窗口
    try {
      createWindow({ isMain: true, saved: layoutCache.main });
    } catch (err) {
      reportFatal('创建主窗口失败', err);
      try { createWindow({ isMain: true }); } catch (e2) { reportFatal('重试创建主窗口仍失败', e2); }
    }
    // 恢复上次分离出去的场景窗口（场景 json 可能已被删 → 校验后只开仍然存在的）
    try {
      const known = listScenarios().map(function (s) { return s.id; });
      Object.keys(layoutCache.detached).forEach(function (sid) {
        if (known.indexOf(sid) < 0) { delete layoutCache.detached[sid]; return; }
        try { createWindow({ scene: sid, saved: layoutCache.detached[sid] }); }
        catch (e) { log('[win] 恢复场景窗口失败 ' + sid + ': ' + ((e && e.message) || e)); }
      });
    } catch (err) { log('[win] 恢复场景窗口异常: ' + ((err && err.message) || err)); }
    try {
      startSiteServer();   // 保命入口服务（/chat + 桌宠 3D）；个人站官网预览已于 2026-11-12 删除
    } catch (err) { reportFatal('启动本地静态服务失败', err); }
    try {
      balanceSvc.startPoll();  // 余额实时显示：每 10s 拉取 DeepSeek 平台余额（实现见 ipc/balance.js）
    } catch (err) { reportFatal('启动余额轮询失败', err); }
    // 孤儿 harness 分区回收（2026-12-01 · 性能体检 P0-2）：等窗口出来再动手，别跟启动抢磁盘。
    // 只删「当前没有任何场景在用」的 harness-panel-*（规则与删除范围见文件顶部那段说明）。
    setTimeout(function () {
      orphanPrune.pruneOrphanPartitions().then(function (r) {
        if (r && r.removed) log('[boot] 孤儿分区回收：' + r.removed + ' 个 / ' + r.freedMB + ' MB');
        else if (r && r.reason) log('[boot] 孤儿分区回收跳过：' + r.reason);
      }).catch(function (e) { warnOnce('prune', e); });
    }, orphanPrune.PRUNE_DELAY_MS);
    // 外发安全闸门：先把 QQ 代理拉起来（端口在听之前，插件哪怕先发也不会漏）。
    // 起不来不阻塞主流程 —— 原因进日志 + 状态文件，面板「安全闸门」里能看到红项。
    try {
      outGateService.start().catch(function (e) { log('[gate] 随壳启动失败: ' + ((e && e.message) || e)); });
    } catch (err) { log('[gate] 随壳启动异常: ' + ((err && err.message) || err)); }
    // 社交通道错峰（2026-11-24）：SnowLuma 内核 / 微信内核 / 档案回填 / QQ 群旁听都要拉子进程或扫库，
    //   与引擎同时起会抢同一块盘（引擎启动要读 544 个包、几万文件，实测被拖慢一倍）。
    //   统一等 startServer() 落定后再起；引擎起不来也照常起 —— 社交不跟着陪葬。
    let socialChannelsStarted = false;
    // 1. 桥接与微信：先起，后面档案/群旁听要等它们把内核拉起来
    // 2. 8 秒后再起档案回填与 QQ 群旁听（原来就是这个节奏，保持不变）
    // 3. 起不来只写日志，不阻塞主流程（面板按钮上照样能看状态）
    function startSocialChannels() {
      if (socialChannelsStarted) return;
      socialChannelsStarted = true;
      try {
        bridgeService.autoStart().catch(function (e) { log('[bridge] 随壳启动失败: ' + ((e && e.message) || e)); });
      } catch (err) { log('[bridge] 随壳启动异常: ' + ((err && err.message) || err)); }
      // 微信个人号通道（whale_girl）：默认 autoStart=false（先在鲸鲸里登录小号，再点卡片「启动」）。
      // 这里先写一份状态文件，社交卡片一打开就能看到「未启动 / 缺哪一步」，不用等用户点。
      try {
        wechatService.autoStart().catch(function (e) { log('[wechat] 随壳启动失败: ' + ((e && e.message) || e)); });
        wechatService.status().catch(function (e) { log('[wechat] 初始状态失败: ' + ((e && e.message) || e)); });
      } catch (err) { log('[wechat] 随壳启动异常: ' + ((err && err.message) || err)); }
      setTimeout(function () {
        try {
          chatArchiveService.start();
          log('[archive] 随壳启动（只读 SnowLuma messages.db → 本地档案库）');
        } catch (e) {
          log('[archive] 随壳启动失败: ' + ((e && e.message) || e));
        }
        // QQ 群旁听也等桥接把 SnowLuma 拉起来；没有绑定群时只保持 WS，不接话。
        try {
          const gr = qqGroupService.start();
          log('[qq-group] 随壳启动旁听：' + JSON.stringify(gr && (gr.skipped || gr.error || { started: gr.started, connected: gr.connected }) || {}));
        } catch (e) {
          log('[qq-group] 随壳启动失败: ' + ((e && e.message) || e));
        }
      }, 8000);
    }
    let ok = false;
    // 2026-11-14：起引擎之前先收拾"孤儿 staging"（不动 state 指向的那份），失败不影响启动
    try { autoMaint.cleanOrphanStaging(); } catch (e) { warnOnce("auto-staging", e); }
    try {
      ok = await startServer();
    } catch (err) {
      reportFatal('启动 Harness 引擎失败', err);
      ok = false;
    }
    // 引擎落定（成功或失败）后再起社交通道：错峰，避免和引擎抢磁盘
    startSocialChannels();
    if (!ok) {
      // 不再弹框退出：保留窗口，由首屏加载页显示失败态与「重试」（进度条不会空白）
      log('startServer failed — 保留窗口，等待用户重试');
      return;
    }
    log('[boot] 引擎就绪总耗时 ' + ((Date.now() - APP_T0) / 1000).toFixed(1) + 's');
    // 引擎起来后再挂桌面身体桥：独立模式由壳自己拉进程；引擎插件模式依赖 DSH web 端口
    try {
      const p = startPetBodyBridge();
      if (p && typeof p.catch === 'function') p.catch(function (e) { warnOnce('pet-body-start', e); });
    } catch (e) { warnOnce('pet-body-start', e); }
    // 2026-11-14：后台巡检（60s 后起，每 30 分钟查一次是否到期；只在有失败时弹通知）
    try { autoMaint.scheduleAutoInspection(); } catch (e) { warnOnce("auto-inspect", e); }
    // 2026-11-14：记忆整理（90s 后起，每 1 小时查一次是否到期；整理前后都留痕）
    try { autoMaint.scheduleAutoMemoryTidy(); } catch (e) { warnOnce("auto-tidy", e); }
    // 2026-11-25：记忆自主链（面板对话 10 分钟一抓 / 通道往来 30 分钟一抓）
    try { autoMaint.scheduleAutoCapture(); } catch (e) { warnOnce("auto-capture", e); }
    try { autoMaint.scheduleAutoChannelMemory(); } catch (e) { warnOnce("auto-channel-mem", e); }
    // 2026-11-25：每晚日记（23:00 后让她自己写，默认只给自己看）
    try { autoMaint.scheduleAutoDiary(); } catch (e) { warnOnce("auto-diary", e); }
    // 2026-11-25：每周存档与周记（周日 23:30 后让她自己写）
    try { autoMaint.scheduleAutoWeekly(); } catch (e) { warnOnce("auto-weekly", e); }
    // 2026-11-25：生物钟主动开口（白天攒够劲儿就让她自己冒一句）
    try { autoMaint.scheduleAutoSpeak(); } catch (e) { warnOnce("auto-speak", e); }
    // 2026-11-30：生活到点提醒她自己刷内容（每天最多 2 次，克制不刷屏）
    try { autoMaint.scheduleAutoBrowse(); } catch (e) { warnOnce("auto-browse", e); }
    // 2026-11-25：B站小号 cookie 同步（用户在生活场景网页登录后自动落盘，供 刷内容/B站操作 用）
    try { syncBiliAccount('启动'); scheduleBiliSync(); } catch (e) { warnOnce("bili-sync", e); }
    // 2026-11-25：会话标题自愈（场景改过名之后，引擎侧标题会跟面板写的对不上）
    try { autoMaint.healSessionTitles(); } catch (e) { warnOnce("title-heal", e); }
    // 2026-11-24：系统从休眠恢复时补查一次定时任务；关机重启由启动后的 30s tick 自动补，不靠人手动跑
    try {
      powerMonitor.on('resume', function () {
        log('[timer] 系统唤醒，补查定时任务');
        try { timerTick(); } catch (e) { warnOnce('timer-resume', e); }
        // 巡检 / 记忆整理也要补判：休眠时 setTimeout 可能被冻住，不能等下一整轮
        try { autoMaint.kickAll(); } catch (e) { log('[auto] 唤醒补查失败：' + ((e && e.message) || e)); }
        // 引擎版本检查也补一次；24 小时节流在 updateAutoCheck 内部，不会因为唤醒就反复联网
        try { log('[update] 系统唤醒，补查引擎版本'); engineUpdate.updateAutoCheck(false).catch(function (e) { log('[update] 唤醒补查失败：' + ((e && e.message) || e)); }); }
        catch (e) { log('[update] 唤醒补查异常：' + ((e && e.message) || e)); }
      });
    } catch (e) { warnOnce('timer-resume', e); }
    // 判据留痕：这一行说明「端口先通、token 后到」，渲染层会等它（见 harness:ready 的 3s 有界等待）
    if (!engineIsForeign && !harnessToken) log('[boot] token 行尚未到达（端口先通）⇒ 渲染层会等待并重试');
    // 通知渲染层：Harness 已就绪（所有窗口的 webview 都可以加载了）
    try {
      broadcast('harness:ready');
    } catch (err) { log('[boot] 通知渲染层失败: ' + ((err && err.message) || err)); }
    // 引擎就绪后再接管 QQ：插件保存接口要换 cookie；没就绪就先写文件，标「重启整壳后生效」。
    try {
      outGateService.ensureQqProxy().then(function (r) {
        if (!r || r.ok === false) log('[gate] QQ 接管未完成: ' + ((r && r.error) || '未知原因'));
        else if (r.restartRequired) log('[gate] QQ 已写指闸门，需重启整壳生效: ' + (r.error || ''));
        else if (r.applied) log('[gate] QQ 已过闸门（热生效）');
        else if (r.skipped) log('[gate] QQ 未接管: ' + r.skipped);
      }).catch(function (e) { log('[gate] QQ 接管失败: ' + ((e && e.message) || e)); });
      // 首轮失败（引擎 token 还没抓到）再试一次，仍失败就留给面板上的按钮
      setTimeout(function () {
        outGateService.ensureQqProxy().catch(function (e) { log('[gate] QQ 接管重试失败: ' + ((e && e.message) || e)); });
      }, 20000);
    } catch (err) { log('[gate] QQ 接管异常: ' + ((err && err.message) || err)); }
    // QQ 私聊/群聊独立会话：引擎就绪后把共用/重复的 routes 迁成各自会话。
    // 5 秒先试一次；token 行有时比端口晚到，20 秒再兜一次（幂等，迁过就不会重复建）。
    function ensureQqChatRoutes(why) {
      qqChatService.ensureAll().then(function (r) {
        if (r && r.changed) log('[qq-chat] 启动迁移完成（' + why + '）：' + JSON.stringify(r.status || {}));
      }).catch(function (e) { log('[qq-chat] 启动迁移失败（' + why + '）: ' + ((e && e.message) || e)); });
    }
    setTimeout(function () { ensureQqChatRoutes('5s'); }, 5000);
    setTimeout(function () { ensureQqChatRoutes('20s'); }, 20000);
    // 2026-10-24：升级/崩溃保险 —— 后台跑，引擎 60 秒没起来就自动回退（不阻塞启动）
    guardCheckAfterBoot().catch(function (e) { log('[guard] 检查自身失败：' + ((e && e.message) || e)); });
  }).catch(function (err) {
    reportFatal('whenReady 启动链失败', err);
  });
  app.on('window-all-closed', function () {
    killServer();
    app.quit();
  });
  app.on('before-quit', function () {
    quitRequested = true;      // 保留"下次恢复"的布局：整体退出 ≠ 用户关掉某个场景窗口
    // 2026-11-14：退出后自动清缓存（拉起分离进程，等本进程退出 + 端口空后再删；超阈值才清）
    try { autoMaint.scheduleAutoCacheCleanup(); } catch (e) { warnOnce("auto-clean", e); }
    // 2026-10-24：正常退出 ⇒ 给保险哨子盖章（下次启动不会误判成"升级中途被关掉"）
    try { writeGuard({ clean: true, at: Date.now(), pid: process.pid }); } catch (e) { warnOnce("main", e) }
    try { saveWinLayout(); } catch (e) { warnOnce("main", e) }
    killServer();
    try { bridgeService.stop(); } catch (e) { warnOnce("main", e) }
    try { wechatService.stop(); } catch (e) { warnOnce("main", e) }
    try { chatArchiveService.close(); } catch (e) { warnOnce("main", e) }
    try { qqGroupService.stop(); } catch (e) { warnOnce("main", e) }
    try { outGateService.stop(); } catch (e) { warnOnce("main", e) }
  });
}

// ===== 内置网页版 AI 桥：让任何会话/脚本能“免费问顶栏那 5 个网页版”（2026-09-21 第 10 轮）=====
// 需求：会话想省钱 / API 额度用完时，把活儿外包给免费网页版（DeepSeek·豆包·通义·智谱·Kimi）。
// 链路：脚本 → POST http://127.0.0.1:31239/webai/ask → broadcast('webai:task')
//      → 渲染层 renderer\webai-bridge.js 在对应 <webview> 里输入问题、等回答 → IPC webai:done → 回包。
// 为什么这么绕：会话（引擎侧）只会跑命令，进程外只有 HTTP 进得来；而网页版是**渲染层**的 <webview>
//   （partition=persist:webai-<key>，登录态在那儿），主进程碰不到它的 DOM —— 所以必须借渲染层的手。
// 安全：只监听 127.0.0.1，不对外；claim 机制保证多窗口时只有一个窗口干活（不会问两遍）。
const WEB_AI_PORT = WEB_AI_PORT_BOOT;   // 与 petChatBridgeUrl 同一个快照（2026-12-01）
// 桌面身体「对话」输入框 → 人格主会话：dsh-pet 的输入框 POST 到这里。
// 只监听 127.0.0.1；先回 ok 让输入框收起，回复由 petChatSvc 后台等到后推桌面气泡。
function handlePetChat(req, res) {
  const reply = function (code, obj) {
    // dsh-pet 的输入框从 file:// 渲染端起 fetch：必须给 CORS，否则浏览器先拦掉，表现为「对话失败」
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify(obj));
  };
  let body = '';
  let dead = false;
  req.on('data', function (chunk) {
    if (dead) return;
    body += chunk;
    if (body.length > 256 * 1024) { dead = true; reply(413, { ok: false, reason: 'bad-request', message: '话太长了' }); req.destroy(); }
  });
  req.on('end', async function () {
    if (dead) return;
    let p = null;
    try { p = JSON.parse(body || '{}'); } catch (e) {
      return reply(400, { ok: false, reason: 'bad-request', message: '请求格式不对' });
    }
    if (p && p.attachment) {
      return reply(200, { ok: false, reason: 'bad-request', message: '图片先不支持，先用文字' });
    }
    const text = String((p && p.text) || '').trim();
    if (!text) return reply(200, { ok: false, reason: 'bad-request', message: '先写一句再发' });
    // 「歇着吧」「起来吧」「跳个舞」是身体意图，不投给大脑：否则会先把回复说完再动，看起来像没停。
    // 只认很短的祈使句（intentOf 的具体规则在 pet-behavior.js / pet-actions.js），正常聊天不会误触。
    const bodyCmd = petBehavior.commandOf(text);
    const bodyIntent = petBehavior.intentOf(text);
    if (bodyCmd || bodyIntent) {
      if (!petBodyClient) {
        return reply(200, { ok: false, reason: 'pet-not-connected', message: '桌面身体还没连上' });
      }
      try {
        if (bodyIntent && bodyIntent.kind === 'action' && bodyIntent.anim) {
          // 先登记“这句已被对话入口处理”，再给导演加手动动作保护窗口。
          // 必须早于 await：导演的 timer 可能在 wake / anim 的 HTTP 往返里插进来，
          // 把刚点播的动作又用待机 / 随机动作盖掉。
          if (typeof petBehavior.markCommandHandled === 'function') petBehavior.markCommandHandled(text);
          if (petBehaviorDirector && typeof petBehaviorDirector.noteManualAction === 'function') {
            petBehaviorDirector.noteManualAction(bodyIntent.anim, petBehavior.MANUAL_HOLD_MS);
          }
          // 睡着时点动作：先叫醒，否则 /anim 会被 resting 门禁拒掉。
          if (typeof petBodyClient.isResting === 'function' && petBodyClient.isResting()) {
            await petBodyClient.wake();
          }
          const r = await petBodyClient.anim(bodyIntent.anim);
          log('[pet-chat] 动作「' + text + '」→ ' + bodyIntent.anim + '：' + (r && r.ok ? 'ok' : ((r && (r.reason || r.error)) || 'unknown')));
          if (!r || r.ok === false) {
            if (petBehaviorDirector && typeof petBehaviorDirector.clearManualAction === 'function') {
              petBehaviorDirector.clearManualAction(bodyIntent.anim);
            }
            return reply(200, { ok: false, reason: (r && r.reason) || 'body-failed', message: '这个动作没播成：' + ((r && (r.reason || r.error)) || 'unknown') });
          }
          return reply(200, { ok: true, action: bodyIntent.anim, label: bodyIntent.label });
        }
        const r = bodyCmd === 'rest' ? await petBodyClient.sleep() : await petBodyClient.wake();
        log('[pet-chat] 身体命令「' + text + '」→ ' + bodyCmd + '：' + (r && r.ok ? 'ok' : ((r && r.reason) || 'unknown')));
        if (!r || r.ok === false) {
          const msg = bodyCmd === 'rest' ? '这会儿还在说话，等它说完再歇' : '没叫醒：' + ((r && r.reason) || 'unknown');
          return reply(200, { ok: false, reason: (r && r.reason) || 'body-failed', message: msg });
        }
        if (typeof petBehavior.markCommandHandled === 'function') petBehavior.markCommandHandled(text);
        return reply(200, { ok: true, command: bodyCmd });
      } catch (e) {
        log('[pet-chat] 身体命令失败：' + ((e && e.message) || e));
        return reply(200, { ok: false, reason: 'body-failed', message: '没执行：' + ((e && e.message) || e) });
      }
    }
    // 睡着时来了新对话：先叫醒再接话，别让她带着睡姿回消息；叫醒失败也继续投，气泡取锁时还会再叫醒。
    if (petBodyClient && typeof petBodyClient.isResting === 'function' && petBodyClient.isResting()) {
      try {
        const wr = await petBodyClient.wake();
        log('[pet-chat] 新对话 → 先叫醒：' + (wr && wr.ok ? 'ok' : ((wr && wr.reason) || 'unknown')));
      } catch (e) {
        log('[pet-chat] 新对话叫醒失败：' + ((e && e.message) || e));
      }
    }
    try {
      const r = await petChatSvc.ask(text);
      if (!r || r.ok === false) {
        return reply(200, { ok: false, reason: r && r.reason || 'bad-request', message: r && r.message || '这句没发出去' });
      }
      return reply(200, { ok: true });
    } catch (e) {
      log('[pet-chat] 投递失败：' + ((e && e.message) || e));
      return reply(502, { ok: false, reason: 'generate-error', message: '没投出去：' + ((e && e.message) || e) });
    }
  });
}
const WEB_AI_KEYS = [
  { key: 'deepseek', name: 'DeepSeek', url: 'https://chat.deepseek.com/' },
  { key: 'doubao', name: '豆包', url: 'https://www.doubao.com/chat/' },
  { key: 'tongyi', name: '通义千问', url: 'https://tongyi.aliyun.com/qianwen/' },
  { key: 'chatglm', name: '智谱清言', url: 'https://chatglm.cn/main/alltoolsdetail' },
  { key: 'kimi', name: 'Kimi', url: 'https://www.kimi.com/' }
];   // ⚠ 这份表必须和 renderer\renderers.js 的 WEB_AI 一致（check-gui.mjs 会比对）
const webAiPending = new Map();
let webAiSeq = 0;
let lastFocusedWin = null;      // 由 createWindow 的 focus 事件维护（见上面那段注释：为什么必须定向派发）
// ★多窗口安全（v3.17，2026-09-23）★
// 每个窗口都是**独立一整套壳**（自带 preload + 渲染器 + 一份 webai-bridge.js），而分离窗口那份桥
// 只在它自己那次加载/⟳ 时才更新 —— 用户分屏常驻时它可能很久都是旧代码。旧桥的判正文逻辑是老的，
// 抢到活就把正文切错（实测：菜单墙 / 页脚 / 上一轮内容，现象像"你刚改的判据坏了"，能白查一整轮）。
// 所以派发**必须挑窗口**，三道闸：
//   闸 1：窗口加载完（did-finish-load）问一次它的桥版本；只挑**版本相等**的 ⇒ 旧桥窗口直接出局。
//   闸 2：抢单必须来自派发目标。闸 3：交卷也必须来自派发目标（旧桥不一定申报）。
const WEB_AI_BRIDGE_MIN = '3.17';               // 桥的**最低**可用版本（真正的派活基准见 WEB_AI_WANT）
const webAiWinVer = new Map();                  // webContents.id → { ver, title }
// ★2026-09-26★ 派活基准改成**动态 = 见过的最新桥版本**。
//   原来拿上面那个常量判等 ⇒ 桥一升版（今天 3.17→3.24），所有新窗口都被判成"旧桥、不再派活"，
//   现象却是"`[[peek]]` 偶尔能通、一打字必失败"，查了半天才发现是这儿 ⇒ 桥升级不该再改主进程。
let WEB_AI_WANT = WEB_AI_BRIDGE_MIN;
function webAiVerNum(v) { return String(v || '').split('.').map(function (x) { return parseInt(x, 10) || 0; }); }
function webAiVerGt(a, b) {
  const x = webAiVerNum(a), y = webAiVerNum(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}
// 派发目标：**主窗口优先**（用户 2026-09-23 定的口径：分屏时以主窗口为基准）→ 聚焦 → 最后聚焦 → 任意
// 为什么不再"聚焦优先"：分屏时焦点常在别的场景窗口上，任务就被派给那份可能很旧的桥了。
function webAiTargetWindow() {
  const E = require('electron').BrowserWindow;
  const alive = function (w) { return w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed(); };
  const ready = function (w) {
    if (!alive(w)) return false;
    const rec = webAiWinVer.get(w.webContents.id);
    return !!rec && rec.ver === WEB_AI_WANT;   // 没申报 / 不是最新版 = 不派（基准是动态的最新版）
  };
  const cands = [mainWindow, E.getFocusedWindow(), lastFocusedWin];
  const all = E.getAllWindows().filter(alive);
  for (let i = 0; i < all.length; i++) cands.push(all[i]);
  for (let i = 0; i < cands.length; i++) if (ready(cands[i])) return cands[i];
  // 一个都没申报（比如刚启动还在加载）：退回旧口径，让闸 2/闸 3 去挡 —— 总比"没窗口可用"强
  for (let i = 0; i < cands.length; i++) if (alive(cands[i])) return cands[i];
  return null;
}
function webAiAsk(key, text, opts) {
  return new Promise(function (resolve) {
    const k = String(key || '').trim();
    const known = WEB_AI_KEYS.map(function (s) { return s.key; });
    if (known.indexOf(k) < 0) { resolve({ ok: false, key: k, err: '不认识的 key：' + k + '（可用：' + known.join(' / ') + '）' }); return; }
    const t = String(text || '');
    if (!t.trim()) { resolve({ ok: false, key: k, err: '问题是空的' }); return; }
    const target = webAiTargetWindow();
    if (!target) { resolve({ ok: false, key: k, err: '工作台窗口还没起来（GUI 正在启动？）' }); return; }
    const targetId = target.webContents.id;
    const targetTitle = (function () { try { return target.getTitle(); } catch (e) { return ''; } })();
    const id = 'w' + (++webAiSeq) + '-' + Date.now().toString(36);
    const timeoutMs = Math.max(5000, Math.min(600000, Number((opts && opts.timeoutMs) || 180000)));
    const timer = setTimeout(function () {
      if (!webAiPending.has(id)) return;
      webAiPending.delete(id);
      resolve({ ok: false, id: id, key: k, err: '超时（' + Math.round(timeoutMs / 1000) + 's）：网页版没回完话，或那个窗口没在跑' });
    }, timeoutMs + 8000);
    webAiPending.set(id, { id: id, key: k, text: t, t0: Date.now(), resolve: resolve, timer: timer, claimed: false, winId: targetId, winTitle: targetTitle });
    try { target.webContents.send('webai:task', { id: id, key: k, text: t, timeoutMs: timeoutMs }); }
    catch (e) {
      clearTimeout(timer); webAiPending.delete(id);
      resolve({ ok: false, key: k, err: '派发失败：' + String((e && e.message) || e) });
      return;
    }
    // 日志里带上窗口标题：多窗口时这一行就是"谁在抢单"的铁证
    log('[webai] → ' + k + ' 任务 ' + id + '（' + t.slice(0, 24) + '…）→ 窗口「' + targetTitle + '」');
  });
}
ipcMain.handle('webai:ask', function (e, key, text, opts) { return webAiAsk(key, text, opts); });
ipcMain.handle('webai:claim', function (e, id) {
  const t = webAiPending.get(String(id || ''));
  if (!t || t.claimed) return false;          // 只有一个窗口能抢到
  // 只认派发目标的抢单：旧版桥（别的窗口）就算收到了也不让它接活
  if (t.winId && e.sender.id !== t.winId) {
    log('[webai] ⛔ 忽略抢单：窗口 id ' + e.sender.id + ' ≠ 目标 ' + t.winId +
      '（那是**旧桥**，正文可能被切错；关掉那个窗口再重开、或点它上面的 ⟳）');
    return false;
  }
  t.claimed = true; t.winId = e.sender.id;
  return true;
});
// 窗口加载完就来申报自己的桥版本 ⇒ 派发时只挑"版本相等"的窗口（旧桥窗口直接出局，不用等它抢单才发现）
ipcMain.handle('webai:bridge', function (e, ver) {
  const E = require('electron').BrowserWindow;
  const w = E.fromWebContents(e.sender);
  let title = '';
  try { title = w ? w.getTitle() : ''; } catch (x) { warnOnce("main", x) }
  const v = String(ver || '?');
  const prev = webAiWinVer.get(e.sender.id);
  webAiWinVer.set(e.sender.id, { ver: v, title: title });
  if (webAiVerGt(v, WEB_AI_WANT)) WEB_AI_WANT = v;   // ★动态基准：谁报得比基准新，以后就派给这个版本
  const isMain = !!w && w === mainWindow;
  if (!prev || prev.ver !== v) {
    log('[webai] 窗口申报桥版本 v' + v + (isMain ? '（主窗口）' : '（场景窗口）') + '：' + title +
      (v === WEB_AI_WANT ? ' ✓' : ' ⚠ 低于当前基准 v' + WEB_AI_WANT + ' ⇒ 不派活给它（点它的 ⟳ 或关掉重开）'));
  }
  return { ver: v, want: WEB_AI_WANT, ok: v === WEB_AI_WANT, isMain: isMain };
});
// 体检用：谁申报了什么版本、当前会派给谁 —— 排障时一条命令看清，不用靠猜
ipcMain.handle('webai:who', function () {
  const E = require('electron').BrowserWindow;
  const list = [];
  webAiWinVer.forEach(function (rec, id) { list.push({ id: id, ver: rec.ver, title: rec.title, ok: rec.ver === WEB_AI_WANT }); });
  const t = webAiTargetWindow();
  let tTitle = ''; try { tTitle = t ? t.getTitle() : ''; } catch (e) { warnOnce("main", e) }
  return { want: WEB_AI_WANT, windows: list, target: tTitle, pending: webAiPending.size };
});
ipcMain.handle('webai:done', function (e, id, r) {
  const t = webAiPending.get(String(id || ''));
  if (!t) return false;
  // 闸 3：交卷也必须来自派发目标 —— 旧桥可能压根不申报、直接干完就交（那就把它的结果扔掉）
  if (t.winId && e.sender.id !== t.winId) {
    log('[webai] ⛔ 忽略交卷：窗口 id ' + e.sender.id + ' ≠ 目标 ' + t.winId + '（旧桥给的结果不可信，已丢弃）');
    return false;
  }
  clearTimeout(t.timer);
  webAiPending.delete(t.id);
  log('[webai] ← ' + t.key + ' 任务 ' + t.id + '：' + (r && r.ok ? '成功 ' + String((r && r.text) || '').length + ' 字' : '失败 ' + ((r && r.err) || '')));
  t.resolve(Object.assign({ id: t.id, key: t.key, elapsedMs: Date.now() - t.t0 }, r || {}));
  return true;
});
ipcMain.handle('webai:state', function () {
  return {
    port: WEB_AI_PORT,
    keys: WEB_AI_KEYS.map(function (s) { return s.key; }),
    pending: Array.from(webAiPending.values()).map(function (t) {
      return { id: t.id, key: t.key, claimed: t.claimed, ageMs: Date.now() - t.t0, winTitle: t.winTitle || '', text: t.text.slice(0, 40) };
    })
  };
});
const webAiServer = http.createServer(function (req, res) {
  const json = function (code, obj) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  const u = (req.url || '/').split('?')[0];
  // 桌面「对话」输入框：dsh-pet helper 的 /chat 被补丁指到这里（见 桌宠\patch\workbench-menu.mjs）
  if (u === '/pet/chat' && req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type',
      'Access-Control-Max-Age': '600',
    });
    res.end();
    return;
  }
  if (u === '/pet/chat' && req.method === 'POST') { handlePetChat(req, res); return; }
  if (u === '/webai/keys' && req.method === 'GET') { json(200, { keys: WEB_AI_KEYS }); return; }
  if (u === '/webai/state' && req.method === 'GET') {
    json(200, {
      port: WEB_AI_PORT,
      pending: Array.from(webAiPending.values()).map(function (t) { return { id: t.id, key: t.key, claimed: t.claimed, ageMs: Date.now() - t.t0 }; })
    });
    return;
  }
  // 排障：谁申报了哪个版本的桥、现在会派给哪个窗口（= 分屏/多窗口时"到底谁在答"，一条命令看清）
  if (u === '/webai/who' && req.method === 'GET') {
    const E = require('electron').BrowserWindow;
    const list = [];
    webAiWinVer.forEach(function (rec, id) { list.push({ id: id, ver: rec.ver, title: rec.title, ok: rec.ver === WEB_AI_WANT }); });
    const t = webAiTargetWindow();
    let tTitle = ''; try { tTitle = t ? t.getTitle() : ''; } catch (e) { warnOnce("main", e) }
    json(200, { want: WEB_AI_WANT, windows: list, target: tTitle, stale: list.filter(function (x) { return !x.ok; }).length });
    return;
  }
  if (u === '/webai/ask') {
    if (req.method !== 'POST') { json(405, { ok: false, err: '这个端点要用 POST' }); return; }
    let body = '';
    req.on('data', function (c) { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', async function () {
      let p = null;
      try { p = JSON.parse(body || '{}'); } catch (e) { json(400, { ok: false, err: '请求体不是 JSON' }); return; }
      const r = await webAiAsk(p.key, p.text, p);
      json(r.ok ? 200 : 502, r);
    });
    return;
  }
  json(404, { ok: false, err: '没有这个端点', endpoints: ['GET /webai/keys', 'GET /webai/state', 'GET /webai/who', 'POST /webai/ask {key,text,timeoutMs}'] });
});
webAiServer.on('error', function (e) { log('[webai] 桥服务起不来（端口 ' + WEB_AI_PORT + '）：' + e.message); });
// 2026-11-04：自动更新 / 强制更新模块不随公开版发布（文件已删除）。

// ===== 原生浏览器侧栏挂载（官方 apps/desktop 能力搬迁 ③ · 2026-09-26）=====
// 独立模块 scripts/sidebar.js：WebContentsView 贴到主窗口 contentView（官方 platform-view.ts 同款做法）。
// ★ 未 attach 时对工作台零影响；不碰场景 json / sessionId / 渲染层注入。
// 会话入口：node scripts\浏览器侧栏.mjs [open|close|url|bounds|state]
try {
  require('./scripts/sidebar.js').install({ log: log });
} catch (e) {
  log('[sidebar] 挂载失败（已忽略，不影响使用）：' + (e && e.message ? e.message : String(e)));
}

// ===== 崩溃上报 + 版本策略挂载（官方 apps/desktop 能力搬迁 ④ · 2026-09-26）=====
// 独立模块 crash.js：本地崩溃转储（不上传）+ 主进程异常流水 data\crash-log.jsonl + 版本策略 data\version-policy.json。
// 全部 try/catch 吞掉 ⇒ 记不下来也不影响使用；不弹窗、不拦启动。
try {
  require('./crash.js').install({ log: log, appendLog: function (m) { try { log(m) } catch (e) { warnOnce("main", e) } } });
} catch (e) {
  log('[crash] 挂载失败（已忽略，不影响使用）：' + (e && e.message ? e.message : String(e)));
}

// ===== 外部刷新通道（2026-09-26 立；AI 会话自助刷新，不再让用户手点 ⟳）=====
// 背景：工作台是「零构建 + 单文件渲染器 + ⟳ 热更」，而 ⟳ 以前只能人手点 ⇒ 每次改完 renderer 都要用户动手。
// 现在：任何进程写 data/reload-panels.cmd（内容 all 或场景 id）⇒ 本进程 500ms 内重载匹配的 webview 面板。
// 会话用法：node scripts\refresh-panel.mjs all
const RELOAD_CMD = path.join(SHELL_DATA_DIR, 'reload-panels.cmd');
// 2026-10-16：顶栏状态区文件的"版本哨"——启动时先记一份 mtime，之后只要它变了就把主窗口整页重载一次
// （不这样记，第一条刷新命令只会"记录"、第二条才重载，白等一轮）。
try { global.__dshTopbarMtime = fs.statSync(path.join(__dirname, 'renderer', 'topbar-status.js')).mtimeMs; }
catch (e) { global.__dshTopbarMtime = undefined; }
setInterval(function () {
  try {
    if (!fs.existsSync(RELOAD_CMD)) return;
    var target = String(fs.readFileSync(RELOAD_CMD, 'utf8')).trim() || 'all';
    fs.unlinkSync(RELOAD_CMD);
    var views = webContents.getAllWebContents().filter(function (wc) {
      try { return wc.getType() === 'webview' && !wc.isDestroyed(); } catch (e) { return false; }
    });
    var hit = target === 'all' ? views : views.filter(function (wc) {
      try { var u = String(wc.getURL()); return u.indexOf(target) >= 0 || u.indexOf(encodeURIComponent(target)) >= 0; } catch (e) { return false; }
    });
    hit.forEach(function (wc) { try { wc.reload(); } catch (e) { warnOnce("main", e) } });

    // 2026-10-16 补（界面侧）：顶栏状态区 `renderer\topbar-status.js` 是靠 index.html 的 <script> 加载的，
    //   而下面那条"主窗口热更新"只 executeJavaScript(reloadScene()) ⇒ **不会重新执行页面脚本** ⇒ 改了它主窗口永远不变
    //   （当天实测：连改 4 轮、顶栏一动不动，全是这个原因）。
    //   办法：记一份它的 mtime，**只有它变了**才整页重载主窗口；其余情况照旧走 reloadScene（不打扰 Harness 对话）。
    try {
      var tf = path.join(__dirname, 'renderer', 'topbar-status.js');
      var tm = fs.statSync(tf).mtimeMs;
      if (global.__dshTopbarMtime === undefined) {
        global.__dshTopbarMtime = tm;
      } else if (global.__dshTopbarMtime !== tm) {
        global.__dshTopbarMtime = tm;
        log('[reload-panels] topbar-status.js 变了 ⇒ 整页重载主窗口（让它重新执行）');
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reloadIgnoringCache();
      }
    } catch (e) { warnOnce("main", e) }

    // 2026-09-27 补：<客户> OA 这类「同页 div 面板」不是 webview，上面那条重载碰不到它们。
    // 再让窗口跑一次它自己的热更新（重灌带时间戳的 renderers.js，**不重载页面** ⇒ Harness 对话不断）。
    // 2026-09-29 修：以前只热更新 mainWindow ⇒ 跑在**独立场景窗口**里的面板永远刷不到
    //   （主窗口对"已分离"的场景只画一张占位卡然后 return，所以 renderer 改动在那边全都不生效——
    //    当天就撞上：改了 renderers.js，独立窗口里的「<机主>的分析助手」既不换标题也没有新页签）。
    //   现在按 target 选窗口：场景 id ⇒ 该场景的独立窗口 + 主窗口（主窗口自己判断要不要重建，currentTab 是渲染层状态）；
    //   all ⇒ 所有窗口。**不顺手重建无关窗口**——那会把别的窗口里的 AI 面板一起重建。
    try {
      var js = '(function(){try{ if (typeof reloadScene === "function") { reloadScene(); return "ok"; }'
        + ' if (window.__dshReloadScene) { window.__dshReloadScene(); return "ok-hook"; } return "no-fn"; }'
        + 'catch(e){ return "err:" + ((e && e.message) || e); }})()';
      var wins = allWindows();
      var targets = wins.filter(function (w) {
        if (target === 'all') return true;
        if (w === mainWindow) return true;                    // 主窗口的重建交给它自己的 reloadScene
        try { return String(w.kunScene || '') === target; } catch (e) { return false; }
      });
      targets.forEach(function (w) {
        var tag;
        try { tag = (w === mainWindow) ? '主窗口' : ('独立窗口[' + (w.kunScene || '') + ']'); } catch (e) { tag = '窗口'; }
        w.webContents.executeJavaScript(js).then(function (r) {
          log('[reload-panels] ' + tag + ' 热更新结果: ' + r);
          // 2026-09-27：CSP 是 script-src 'self'（无 unsafe-eval）⇒ eval 这条路随时可能被挡，
          // 一旦够不着（no-fn / err:…）就退回整页重载：不依赖 eval、不依赖动态插 script，必然读到新 renderers.js。
          if (r === 'no-fn' || String(r).indexOf('err:') === 0) {
            log('[reload-panels] ' + tag + ' 热更新够不着 ⇒ 整页重载该窗口');
            try { w.webContents.reloadIgnoringCache(); } catch (e2) { warnOnce("main", e2) }
          }
        }).catch(function (e) {
          log('[reload-panels] ' + tag + ' executeJavaScript 被拒（多半是 CSP）⇒ 整页重载该窗口: ' + ((e && e.message) || e));
          try { w.webContents.reloadIgnoringCache(); } catch (e2) { warnOnce("main", e2) }
        });
      });
      log('[reload-panels] 同页面板热更新窗口: ' + targets.length + '/' + wins.length + ' 个');
    } catch (e) { warnOnce("main", e) }
    log('[reload-panels] ' + target + ' ⇒ 重载 ' + hit.length + '/' + views.length + ' 个面板');
  } catch (e) { warnOnce("main", e) }
}, 500);

webAiServer.listen(WEB_AI_PORT, '127.0.0.1', function () {
  log('[webai] 网页版 AI 桥已就绪: http://127.0.0.1:' + WEB_AI_PORT + '/webai/keys（会话可用 scripts\\webai.mjs 问免费网页版）');
});


// ---- git 面板（程序开发场景）：分支 / 变更 / 提交 / 冲突 / 变更单 → ipc/git.js（2026-12-01 搬出 19 个通道）----
require('./ipc/git')({ ipcMain, fs, path, execFile, log, warnOnce, SHELL_DATA_DIR });
