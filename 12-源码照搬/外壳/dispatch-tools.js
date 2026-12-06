// dispatch-tools.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 39）
//
// 派发面板（总入口「胡闹的大肥鱼」· type=dispatch-board）的**工具层**：路径常量 + 起进程 + 找场景主会话。
// 通道层在 ipc/dispatch.js；这里只解决「怎么把 工具\ 下那几个脚本跑起来」。
//
// ⛔ 判据只有一份：巡检走 工具\watchdog.mjs，壳只起进程 + 把 JSON 摊给面板，不在这里复制一套判定（两处必漂移）。
// ⛔ 巡检只读；「补投回执」必须人点按钮（wait-receipt.mjs --once），不自动补、不改任何派发单。
//
// ⚠ runToolSync 的 env 有个坑：能解析到真 node 就直传 process.env；解析不到要退回 ELECTRON_RUN_AS_NODE=1
//   （用 electron 自己当 node 跑脚本），不设这个变量会弹出第二个窗口而不是跑脚本。
// ⚠ 派发子进程靠继承 process.env.DSH_TOKEN 才换得到 cookie（captureToken 写进去的）；
//   from 必须是该场景的主会话，否则回执回到没人看的会话里。

const { spawn } = require('child_process');

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const spawnSync = ctx.spawnSync;
  const __dirname = ctx.__dirname;
  const DSH_HOME = ctx.DSH_HOME;
  const MACHINE = ctx.MACHINE;
  const resolveNodeExe = ctx.resolveNodeExe;
  const readJsonSafe = ctx.readJsonSafe;

  // ---- 工单表 / 策略（2026-12-03 · Super-agent P0）----
  // 影子层：一张单回答「这活是什么、谁在拿、做到哪」；P0 只读 + 观察，建会话 / 派工在 P1。
  // 实例在这里装好、由 main.js 传给 ipc/dispatch，数据面只有 ticket-store.js 一个写入口。
  const onTicketWarn = function (m) { (ctx.warnOnce || log)('工单表', new Error(String(m))); };
  const ticketSvc = require('./ticket-store').createStore({ fsx: ctx.fsx, dshHome: DSH_HOME, onWarn: onTicketWarn });
  const ticketPolicySvc = require('./ticket-policy').createPolicy({ fsx: ctx.fsx, dshHome: DSH_HOME, onWarn: onTicketWarn });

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

  // 1b. 同一个工具进程的异步版（2026-12-04）：记忆面板的读取通道改用它。
  //     病因：spawnSync 会卡住 Electron 主进程（浏览器进程），而抽屉滑入那几百毫秒里
  //     mem-entries 正好要起 2~3 个 node 工具（场景清单 / 项目清单 / 条目），主进程一卡，
  //     窗口合成跟着停 ⇒ 动画看着"顿一下"（用户实报"动画不太流畅、有卡顿感"）。
  //     异步版把等待交回事件循环，主进程照常处理 window 消息与合成提交；输出、env、超时口径与同步版一致。
  function runToolAsync(tool, args, timeoutMs) {
    return new Promise(function (resolve) {
      if (!fs.existsSync(tool)) { resolve({ ok: false, err: '缺工具：' + tool }); return; }
      const nodeExe = resolveNodeExe();
      let child = null;
      let out = '';
      let err = '';
      let done = false;
      let timer = null;
      const finish = function (r) {
        if (done) return;
        done = true;
        if (timer) { clearTimeout(timer); timer = null; }
        resolve(r);
      };
      try {
        child = spawn(nodeExe || process.execPath, [tool, ...args], {
          cwd: path.join(__dirname, '..'), windowsHide: true,
          env: nodeExe ? process.env : Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' })
        });
      } catch (e) { finish({ ok: false, err: String((e && e.message) || e) }); return; }
      timer = setTimeout(function () {
        try { child.kill(); } catch (e) { log('[runToolAsync] 超时后结束子进程失败: ' + ((e && e.message) || e)); }
        finish({ ok: false, err: '超时（' + (timeoutMs || 20000) + 'ms）' });
      }, timeoutMs || 20000);
      child.stdout.on('data', function (b) { out += b.toString('utf8'); });
      child.stderr.on('data', function (b) { err += b.toString('utf8'); });
      child.on('error', function (e) { finish({ ok: false, err: String((e && e.message) || e) }); });
      child.on('close', function (code) {
        finish({ ok: true, code: code, out: out.trim(), err: err.trim() });
      });
    });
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

  return {
    DISPATCH_DIR: DISPATCH_DIR,
    DOG_TOOL: DOG_TOOL,
    DOG_WAIT_TOOL: DOG_WAIT_TOOL,
    DISPATCH_STUCK_MIN: DISPATCH_STUCK_MIN,
    DISPATCH_TOOL: DISPATCH_TOOL,
    runToolSync: runToolSync,
    runToolAsync: runToolAsync,
    sceneMainSession: sceneMainSession,
    ticketSvc: ticketSvc,
    ticketPolicySvc: ticketPolicySvc
  };
};