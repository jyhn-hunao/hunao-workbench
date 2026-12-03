// auto-review.js —— 自动复盘在壳侧的托管（2026-12-03）
//
// 分工：工具\auto-review.mjs 负责「监听什么、什么时候跑、写哪」；
//       本模块只负责「什么时候把那个常驻进程拉起来、挂了重拉、状态给界面看」。
// 为什么放壳里：它要跟着工作台一起启停，用户不用记命令；引擎启停仍归外壳，工具只读文件 + 调引擎 HTTP。
'use strict';

module.exports = function register(ctx) {
  const {
    fs, path, spawn, log, warnOnce,
    resolveNodeExe, serverSpawnEnv, SHELL_DATA_DIR,
  } = ctx;

  const TOOL = path.join(__dirname, '..', '工具', 'auto-review.mjs');
  const STATUS = path.join(SHELL_DATA_DIR, '自动复盘.json');
  const QUEUE = path.join(SHELL_DATA_DIR, '复盘队列.json');
  const MAINT = path.join(SHELL_DATA_DIR, '自动维护.json');
  const RUN_LOG = path.join(SHELL_DATA_DIR, 'logs', 'auto-review.jsonl');
  const DAEMON_LOG = path.join(SHELL_DATA_DIR, 'logs', 'auto-review-daemon.log');

  let child = null;
  let stopping = false;
  let restarts = 0;
  let restartTimer = null;

  function readJson(file, def) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return def; }   // 可静默：文件没写过 / 写坏了都用默认值
  }
  function writeJson(file, obj) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) { warnOnce('auto-review', e); }
  }
  function enabled() {
    const c = readJson(MAINT, null) || {};
    return !(c.review && c.review.enabled === false);
  }

  // 1. 拉起常驻：只在壳启动/引擎就绪后调一次；挂了按 1s/5s/30s/60s/5min 退避重拉，最多 5 次
  function start() {
    if (!enabled()) { log('[auto-review] 已关（自动维护.json review.enabled=false），不启动'); return { ok: false, skipped: 'disabled' }; }
    if (child) return { ok: true, already: true, pid: child.pid };
    if (!fs.existsSync(TOOL)) return { ok: false, err: '找不到 ' + TOOL };
    stopping = false;
    // 上次如果是被强杀，状态里的 running 会挂着；这里先清掉，界面才不会一直显示「正在复盘」
    const st = readJson(STATUS, null) || {};
    st.running = false;
    writeJson(STATUS, st);

    fs.mkdirSync(path.dirname(DAEMON_LOG), { recursive: true });
    const out = fs.createWriteStream(DAEMON_LOG, { flags: 'a' });
    try {
      child = spawn(resolveNodeExe(), [TOOL, 'watch'], {
        cwd: path.dirname(TOOL),
        env: serverSpawnEnv(),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      warnOnce('auto-review', e);
      return { ok: false, err: String((e && e.message) || e) };
    }
    child.stdout.pipe(out);
    child.stderr.pipe(out);
    child.on('exit', function (code, sig) {
      log('[auto-review] 常驻退出 code=' + code + ' sig=' + sig);
      child = null;
      try { out.end(); } catch (e) { /* 可静默：日志流已关，收尾失败不影响进程 */ }
      if (stopping || !enabled()) return;
      if (restarts >= 5) { log('[auto-review] 连续退出 5 次，不再重拉；看 ' + DAEMON_LOG); return; }
      const wait = [1000, 5000, 30000, 60000, 300000][restarts] || 300000;
      restarts += 1;
      restartTimer = setTimeout(function () { restartTimer = null; start(); }, wait);
    });
    child.on('error', function (e) { warnOnce('auto-review', e); });
    log('[auto-review] 常驻已拉起 pid=' + child.pid);
    return { ok: true, pid: child.pid };
  }

  function stop() {
    stopping = true;
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    if (child) { try { child.kill(); } catch (e) { warnOnce('auto-review', e); } child = null; }
    const st = readJson(STATUS, null) || {};
    st.running = false;
    writeJson(STATUS, st);
  }

  // 2. 界面读的状态：文件里的上次结果 + 进程是不是活着 + 队列还有几条
  function status() {
    const st = readJson(STATUS, null) || {};
    const q = readJson(QUEUE, null) || { items: [] };
    return {
      ok: true,
      enabled: enabled(),
      running: st.running === true,
      daemon: !!child,
      lastAt: st.lastAt || '',
      lastOk: st.lastOk === undefined ? null : st.lastOk,
      lastErr: st.lastErr || '',
      lastFile: st.lastFile || '',
      lastTrigger: st.lastTrigger || '',
      pending: Array.isArray(q.items) ? q.items.length : 0,
    };
  }

  // 3. 手动「跑一次」：独立进程，不占壳；结果仍写同一份状态/日志
  function runNow() {
    if (!enabled()) return { ok: false, err: '自动复盘已关（自动维护.json 的 review.enabled=false）' };
    try {
      const p = spawn(resolveNodeExe(), [TOOL, 'run', '--now'], {
        cwd: path.dirname(TOOL),
        env: serverSpawnEnv(),
        windowsHide: true,
        stdio: 'ignore',
        detached: true,
      });
      p.on('error', function (e) { warnOnce('auto-review', e); });
      p.unref();
      return { ok: true, started: true, pid: p.pid };
    } catch (e) {
      warnOnce('auto-review', e);
      return { ok: false, err: String((e && e.message) || e) };
    }
  }

  return { start, stop, status, runNow, logFile: RUN_LOG, daemonLog: DAEMON_LOG };
};
