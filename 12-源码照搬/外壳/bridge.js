// bridge.js —— QQ 个人号桥接（SnowLuma）的进程面（2026-11-13）
//
// 用户的要求原话：「把这个 snowluma 接入工作台，启动工作台时就一起启动了，省去单独启动；
//   面板也挂到社交场景，但是要作为设置按钮才打开，不是常驻面板。」
//
// 所以这一层只管三件事，不碰协议、不碰面板：
//   ① 随壳启动：壳 ready 后拉起 `node dist\index.mjs`（SnowLuma Lite），退出时一起收掉；
//   ② 生命周期归壳：像引擎一样不许外面单开一份（否则面板连的是"另一只"、关了壳它还在）；
//   ③ 供数给面板：status() 给端口通没通、账号密码、日志尾巴；start()/stop() 给按钮用。
//
// 落位（可移植做法，源码里不写死本机盘符）：
//   · 运行时的家：环境变量 SNOWLUMA_HOME → `外壳\data\桥接.json` 的 snowlumaHome → `<仓>\桥接\SnowLuma`
//     （data\ 整个目录已被 .gitignore 挡掉 ⇒ 本机路径只活在这台机器上，不进 git）
//   · 运行时要含 `dist\index.mjs`（自建步骤见 插件\社交通道\说明.md §10）
//   · 端口默认 5099（WebUI）；OneBot 的 3000/3001 配置由 SnowLuma 控制台里的
//     onebot_<uin>.json 持久化（本仓只读不算），**注入由这里打开自动开关**：见 §13
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { probePort } = require('./social');   // 端口探测复用同一份（只连 200ms，不做服务类型断言）
const qqAuto = require('./qq-auto-inject');    // 按 QQ 号挑进程注入：双开只接 autoLoadUin 那个

const ROOT = path.resolve(__dirname, '..');                       // 12-源码照搬
const DATA_DIR = process.env.DSH_SHELL_DATA || path.join(__dirname, 'data');
const WORK_DIR = path.join(DATA_DIR, '桥接');
const LOG_FILE = path.join(WORK_DIR, 'snowluma.log');
const PID_FILE = path.join(WORK_DIR, 'snowluma.pid');
const DEFAULT_PORT = 5099;

function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
    + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function readConfig() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DATA_DIR, '桥接.json'), 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch (e) { return {}; }
}

// 1.0 写回本机配置：只给面板上的「默认接入哪个 QQ 号」用（data\ 已 gitignore）
function writeConfig(patch) {
  const cur = readConfig();
  const next = Object.assign({}, cur, patch || {});
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, '桥接.json'), JSON.stringify(next, null, 1), 'utf8');
  return next;
}

// 1. 找运行时的家：env → data 配置 → 仓内的「桥接\SnowLuma」
function resolveHome(cfg) {
  const cands = [];
  if (process.env.SNOWLUMA_HOME) cands.push(String(process.env.SNOWLUMA_HOME));
  if (cfg && cfg.snowlumaHome) cands.push(String(cfg.snowlumaHome));
  cands.push(path.join(ROOT, '桥接', 'SnowLuma'));
  for (const h of cands) {
    if (!h) continue;
    if (fs.existsSync(path.join(h, 'dist', 'index.mjs'))) return h;
  }
  return '';
}

// 1.1 找 Node：⛔ 不能用 process.execPath —— 在壳里那是 electron.exe，拉起来会变成再开一个 Electron
//     （用户只会看到"啥也没发生"）。顺序：data 配置 nodeExe → 环境变量 SNOWLUMA_NODE → PATH 里的 node
function resolveNode(cfg) {
  const cands = [];
  if (cfg && cfg.nodeExe) cands.push(String(cfg.nodeExe));
  if (process.env.SNOWLUMA_NODE) cands.push(String(process.env.SNOWLUMA_NODE));
  cands.push('node');
  for (const n of cands) {
    if (!n) continue;
    if (path.isAbsolute(n)) { if (fs.existsSync(n)) return n; continue; }
    return n;                                   // 交给 PATH 解析（spawn 会按 PATHEXT 找 node.exe）
  }
  return '';
}

function tailLines(file, n) {
  try {
    const txt = fs.readFileSync(file, 'utf8');
    const lines = txt.split(/\r?\n/).filter((x) => x.trim());
    return lines.slice(-(n || 6));
  } catch (e) { return []; }
}

function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return false; }
}

// 2.1 插件侧的 selfUin：换 QQ 号时要同步，否则插件会把新号当「别人」收消息
function pluginConfigFile() {
  const cands = [
    path.join(os.homedir(), '.dsh', 'qq-bridge.config.json'),
    path.join(ROOT, '引擎数据', '.dsh', 'qq-bridge.config.json')
  ];
  for (const file of cands) {
    try { if (fs.existsSync(file)) return file; } catch (e) { /* 可静默：某个候选路径读不到就试下一个 */ }
  }
  return '';
}

function readPluginSelfUin() {
  const file = pluginConfigFile();
  if (!file) return '';
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return String(j.selfUin || '').replace(/\D/g, '');
  } catch (e) { return ''; }       // 配置坏了就当没有，不刷面板
}

// 2.2 同步 selfUin（2026-12-03）：以前只在面板上提醒「换号要手改 qq-bridge.config.json」，
// 现在面板给按钮，改一个字段、写前留 .bak、写完复核对不上就报错。
function qqSelfUinSync(uinRaw) {
  const uin = String(uinRaw == null ? '' : uinRaw).replace(/\D/g, '');
  if (!/^\d{5,12}$/.test(uin)) return { ok: false, error: 'QQ 号要 5–12 位数字' };
  const file = pluginConfigFile();
  if (!file) return { ok: false, error: '找不到 qq-bridge.config.json：先让 QQ 通道跑起来一次' };
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return { ok: false, error: '读不动 ' + file + '：' + ((e && e.message) || e) }; }
  const oldUin = String(data && data.selfUin != null ? data.selfUin : '').replace(/\D/g, '');
  if (oldUin === uin) return { ok: true, file: file, selfUin: Number(uin), changed: false };
  try { fs.copyFileSync(file, file + '.bak-' + Date.now()); } catch (e) { /* 可静默：备份失败不挡正事，写后还有复核 */ }
  data.selfUin = Number(uin);
  const tmp = file + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* 可静默：临时文件清不掉不影响结果 */ }
    return { ok: false, error: '写不进 ' + file + '：' + ((e && e.message) || e) };
  }
  let after = '';
  try { after = String(JSON.parse(fs.readFileSync(file, 'utf8')).selfUin || '').replace(/\D/g, ''); } catch (e) { /* 可静默：读回失败由下面统一报「复核对不上」 */ }
  if (after !== uin) return { ok: false, error: '写完复核对不上：现在是 ' + (after || '空') };
  return { ok: true, file: file, selfUin: Number(uin), changed: true, old: oldUin };
}

// 2. 剩下的旧进程：只有我们上次自己拉起的那只（pid 文件对得上）才敢收 ——
//    5099 上可能坐着别人的服务，不能见端口有在听就杀
function killLeftover() {
  let pid = 0;
  try { pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim()) || 0; } catch (e) { pid = 0; }
  if (!pid || !isAlive(pid)) return false;
  try {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } catch (e) { /* ignore */ }
  try { fs.unlinkSync(PID_FILE); } catch (e) { /* ignore */ }
  return true;
}

function createService() {
  let child = null;
  let creds = null;
  let lastErr = '';
  let startedAt = 0;

  // 3.1 按 QQ 号自动注入（双开只接 autoLoadUin；SnowLuma 自带的「发现即全注入」在 start 里关掉）
  const injector = qqAuto.createService({
    baseUrl: 'http://127.0.0.1:' + (Number(readConfig().port) || DEFAULT_PORT),
    log: function (msg) { log('[QQ注入] ' + msg); },
    getConfig: function () {
      const c = readConfig();
      let mode = String(c.autoLoadMode || '').toLowerCase();
      if (mode !== 'uin' && mode !== 'all' && mode !== 'off') {
        if (c.autoLoadQq === false) mode = 'off';
        else if (String(c.autoLoadUin || '')) mode = 'uin';
        else mode = 'all';
      }
      return {
        mode: mode,
        uin: c.autoLoadUin,
        probe: c.autoLoadProbe !== false,
        password: c.webuiPassword || c.bootstrapPassword || '',
        enabled: c.enabled !== false
      };
    }
  });

  function log(line) {
    try {
      fs.mkdirSync(WORK_DIR, { recursive: true });
      fs.appendFileSync(LOG_FILE, '[' + nowStamp() + '] ' + line + '\r\n', 'utf8');
    } catch (e) { /* 日志写不进去也不能让桥接停摆 */ }
  }

  // 3. 收子进程的 stdout：密码行只在启动日志里出现一次 ⇒ 抓下来给面板/按钮用
  function onOutput(buf) {
    const txt = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || '');
    for (const raw of txt.split(/\r?\n/)) {
      const line = raw.trimEnd();
      if (!line.trim()) continue;
      log(line);
      const m = /initial credentials:\s*user=(\S+)\s+password=(\S+)/.exec(line);
      if (m) creds = { user: m[1], password: m[2] };
      if (/listening http:\/\//.test(line)) startedAt = startedAt || Date.now();
    }
  }

  // 4. 状态：端口在听 = running；密码与日志尾巴一起给出去（面板的按钮/提示要用）
  async function status() {
    const cfg = readConfig();
    const port = Number(cfg.port) || DEFAULT_PORT;
    const home = resolveHome(cfg);
    const running = await probePort(port);
    return {
      ok: true,
      enabled: cfg.enabled !== false,
      running,
      port,
      url: 'http://127.0.0.1:' + port,
      home,
      own: !!child && !!child.pid,
      pid: child && child.pid ? child.pid : 0,
      credentials: creds,
      // 自动注入开关（把 QQ 主进程注入 Hook，OneBot 端口才会起来）——面板/排障用
      autoLoadQq: cfg.autoLoadQq !== false,
      qqAutoLoad: Object.assign(injector.status(), { selfUin: readPluginSelfUin() }),
      // 控制台登录用：账号固定 admin；密码 = 首次启动种下去的那个（配置里的 bootstrapPassword），
      // 用户若在控制台里改过密码，就以此后自己设的为准（这里给的是"出厂那一把"）
      passwordHint: cfg.bootstrapPassword ? String(cfg.bootstrapPassword) : '',
      error: lastErr,
      logFile: LOG_FILE,
      tail: tailLines(LOG_FILE, 6)
    };
  }

  // 5. 启动：已经在听就直接认（不重复拉起第二只）；找不到运行时就把原因说清，不静默
  async function start() {
    const cfg = readConfig();
    const port = Number(cfg.port) || DEFAULT_PORT;
    const home = resolveHome(cfg);
    if (await probePort(port)) {
      injector.start();                       // 端口上已有 SnowLuma（可能是上次壳留下的）⇒ 接管注入策略
      return { ok: true, running: true, adopted: true, port, url: 'http://127.0.0.1:' + port, home,
        passwordHint: cfg.bootstrapPassword ? String(cfg.bootstrapPassword) : '' };
    }
    if (!home) {
      lastErr = '找不到 SnowLuma 运行时：到 社交 → 设置 → 桥接 填 SnowLuma 目录（要含 dist\\index.mjs），或用环境变量 SNOWLUMA_HOME';
      log('[启动失败] ' + lastErr);
      return { ok: false, running: false, error: lastErr };
    }
    fs.mkdirSync(WORK_DIR, { recursive: true });
    const nodeExe = resolveNode(cfg);
    if (!nodeExe) {
      lastErr = '找不到 node：到 社交 → 设置 → 桥接 填 node.exe（例：C:\\Program Files\\nodejs\\node.exe）';
      log('[启动失败] ' + lastErr);
      return { ok: false, running: false, error: lastErr };
    }
    let logFd = null;
    let env = null;
    try {
      logFd = fs.openSync(LOG_FILE, 'a');
      // 首次启动时用我们给的密码种一次（SnowLuma 只在 config\webui.json 不存在时读这个环境变量）：
      // 否则它每次生成随机 16 位密码、只往终端打一遍 ⇒ 收进窗口后没人知道密码，登录不进去。
      env = Object.assign({}, process.env);
      if (cfg && cfg.bootstrapPassword) env.SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD = String(cfg.bootstrapPassword);
      // QQ 自动注入（2026-11-19）：SnowLuma 自带的 hookAutoLoad 是「发现即全注入」，
      // 双开会把主号也挂上；这里必须关掉它，改由 qq-auto-inject.js 按 autoLoadUin 挑进程
      // （env 优先级高于 runtime.json，不改外部安装目录）。
      env.SNOWLUMA_HOOK_AUTOLOAD = '0';
      child = spawn(nodeExe, ['index.mjs'], {
        cwd: path.join(home, 'dist'),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: env
      });
    } catch (e) {
      lastErr = '拉起 SnowLuma 失败：' + String((e && e.message) || e);
      log('[启动失败] ' + lastErr);
      return { ok: false, running: false, error: lastErr };
    } finally {
      if (logFd != null) { try { fs.closeSync(logFd); } catch (e) { /* ignore */ } }
    }
    creds = null;
    lastErr = '';
    startedAt = 0;
    // 6. 留 pid 文件：下次壳启动时只收"自己上次拉的那只"，绝不误杀别人占着 5099 的服务
    try { fs.writeFileSync(PID_FILE, String(child.pid || 0), 'utf8'); } catch (e) { /* ignore */ }
    log('拉起：' + nodeExe + ' index.mjs（cwd=' + path.join(home, 'dist') + '，pid=' + (child.pid || 0) + '）');
    log('QQ 自动注入：由壳按 QQ 号挑（SnowLuma 自带的全量注入已关；改号见面板 QQ 卡片）');
    injector.start();
    child.stdout.on('data', onOutput);
    child.stderr.on('data', onOutput);
    child.once('error', (e) => {
      lastErr = String((e && e.message) || e);
      log('[子进程错误] ' + lastErr);
      child = null;
      injector.stop();
      try { fs.unlinkSync(PID_FILE); } catch (e2) { /* ignore */ }
    });
    child.once('exit', (code, sig) => {
      log('[子进程退出] code=' + code + ' sig=' + (sig || ''));
      child = null;
      injector.stop();
      try { fs.unlinkSync(PID_FILE); } catch (e2) { /* ignore */ }
    });
    return {
      ok: true, running: true, starting: true, port,
      url: 'http://127.0.0.1:' + port, home, pid: child.pid || 0,
      passwordHint: cfg.bootstrapPassword ? String(cfg.bootstrapPassword) : ''
    };
  }

  // 7. 停止：只停自己拉的那只（taskkill /T 连它可能再起的子进程一起收）
  function stop() {
    injector.stop();
    const pid = child && child.pid ? child.pid : 0;
    if (!pid) {
      try { fs.unlinkSync(PID_FILE); } catch (e) { /* ignore */ }
      return { ok: true, running: false };
    }
    try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); }
    catch (e) { try { child.kill(); } catch (e2) { /* ignore */ } }
    log('停止：pid=' + pid);
    child = null;
    try { fs.unlinkSync(PID_FILE); } catch (e) { /* ignore */ }
    return { ok: true, running: false };
  }

  // 8. 随壳启动：先收掉上次自己留下的那只（壳崩过一次时端口会被占着）
  async function autoStart() {
    const cfg = readConfig();
    if (cfg.enabled === false) {
      log('data\\桥接.json 里 enabled=false ⇒ 不随壳启动');
      injector.stop();
      return { ok: true, skipped: true };
    }
    if (killLeftover()) log('收掉上次遗留的 SnowLuma 进程后重新拉起');
    const r = await start();
    if (!r.ok) log('[随壳启动失败] ' + (r.error || '未知原因'));
    return r;
  }

  // 9. 面板上的「默认接入哪个 QQ 号」：读状态 / 写配置（写 data\桥接.json，本机文件）
  async function qqAutoLoadSet(patch) {
    const p = patch && typeof patch === 'object' ? patch : {};
    const mode = String(p.mode || '').toLowerCase();
    if (mode !== 'uin' && mode !== 'all' && mode !== 'off') {
      return { ok: false, error: '模式只能是 uin / all / off' };
    }
    const uin = String(p.uin || '').replace(/\D/g, '');
    if (mode === 'uin' && !/^\d{5,12}$/.test(uin)) {
      return { ok: false, error: '要接的 QQ 号要 5–12 位数字' };
    }
    const next = {
      autoLoadMode: mode,
      autoLoadUin: uin,
      autoLoadQq: mode !== 'off'
    };
    if (typeof p.probe === 'boolean') next.autoLoadProbe = p.probe;   // 面板没传就保留原值
    writeConfig(next);
    await injector.reconfigure();
    const st = Object.assign({ ok: true }, injector.status());
    const selfUin = readPluginSelfUin();
    st.selfUin = selfUin;
    if (mode === 'uin' && selfUin && selfUin !== uin) {
      st.note = 'QQ 桥接插件的 selfUin 还是 ' + selfUin + '；点「同步 selfUin」改成 ' + uin + '，不用手改文件';
    }
    return st;
  }

  function qqAutoLoadStatus() {
    const st = injector.status();
    st.selfUin = readPluginSelfUin();
    return st;
  }

  // 9.1 自动注入用的控制台密码（2026-12-03）：在 SnowLuma 控制台里改过密码后，自动注入拿旧密码会登不上。
  // 面板给一个「只写不回显」的入口，写 桥接.json 的 webuiPassword；不提供读取，避免把密钥摊在界面上。
  function setWebuiPassword(pwd) {
    const v = String(pwd == null ? '' : pwd);
    if (!v.trim()) return { ok: false, error: '密码不能为空' };
    if (v.length > 200) return { ok: false, error: '密码太长（上限 200 字）' };
    writeConfig({ webuiPassword: v });
    return { ok: true };
  }

  return { status, start, stop, autoStart, resolveHome, LOG_FILE, qqAutoLoadStatus, qqAutoLoadSet, qqSelfUinSync, setWebuiPassword };
}

module.exports = { createService, resolveHome, resolveNode, readConfig, writeConfig, LOG_FILE };
