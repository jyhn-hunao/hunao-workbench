// ipc/appwin.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 9）
// @ipc-retired 2026-12-03：公开版停用（代理脚本不随包发布），main.js 不再 require，preload 入口已撤。
//
// ⛔ 2026-12-03 公开版停用：代理脚本 scripts\app-embed-agent.ps1 不随包发布，
//    主进程不再 require 本文件，preload 的 appwin.* 入口已撤下（留着就是没有界面的死 API）。
//    要恢复客户「外部软件窗口内嵌」能力：先把代理脚本放回 scripts\，再恢复 main.js 的
//    toScreenPhysicalRect / windowHandleToDecimal 与 require、以及 preload 的 5 个方法。
//
// app-window：把任意工业软件窗口内置成面板（2026-10-28 · 客户「<客户>」）。
// 与 scripts\app-embed-agent.ps1 的 owner-overlay 同一套思路（头部注释：⛔ 不用 SetParent）。
// 差异：目标进程名由渲染器传进来（Proc），一次只服务一个进程（换进程就重启 agent）。
//
// 搬出的 5 个通道：appwin:status / launch / embed / move / release
// 导出 { scheduleFollow }：窗口 move / resize 时要让贴上去的外部窗口跟着走。
//
// ⚠ 6 个可变状态（appwProc / appwSeq / appwProcName / appwCssRect / appwOwner / appwFollowTimer）
//   全归本模块，外面不再持有——外面只需要 scheduleFollow(win)。
// ⚠ mainWindow 是装配层的 let 变量，按值传是快照，必须经 getMainWindow() 现取。
// ⚠ 本文件在 外壳\ipc，__dirname 不是 外壳 —— 代理脚本路径用 ctx.shellDir。

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const path = ctx.path;
  const fs = ctx.fs;
  const spawn = ctx.spawn;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const toScreenPhysicalRect = ctx.toScreenPhysicalRect;
  const windowHandleToDecimal = ctx.windowHandleToDecimal;
  const windowOfEvent = ctx.windowOfEvent;
  const getMainWindow = ctx.getMainWindow;

  const APPW_AGENT = path.join(ctx.shellDir, 'scripts', 'app-embed-agent.ps1');
  const APPW_CMD = path.join(ctx.SHELL_DATA_DIR, 'appwin.cmd.json');
  const APPW_RES = path.join(ctx.SHELL_DATA_DIR, 'appwin.res.json');
  let appwProc = null, appwSeq = 0, appwProcName = '';
  let appwCssRect = null, appwOwner = null, appwFollowTimer = null;

  function startAppwAgent(procName) {
    const name = String(procName || '').trim();
    if (!name) return false;
    if (appwProc && appwProc.exitCode === null && appwProcName === name) return true;
    if (appwProc && appwProc.exitCode === null) { try { appwProc.kill(); } catch (e) { warnOnce("main", e) } appwProc = null; }
    if (!fs.existsSync(APPW_AGENT)) { log('[appwin] 内置代理缺失: ' + APPW_AGENT); return false; }
    try {
      try { fs.unlinkSync(APPW_RES); } catch (e) { warnOnce("main", e) }
      appwProcName = name;
      appwProc = spawn('powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', APPW_AGENT,
          '-Cmd', APPW_CMD, '-Res', APPW_RES, '-ParentPid', String(process.pid), '-Proc', name],
        { windowsHide: true, stdio: 'ignore' });
      appwProc.on('exit', function (code) { log('[appwin] 内置代理退出 code=' + code); appwProc = null; });
      log('[appwin] 内置代理已启动 pid=' + appwProc.pid + ' · proc=' + name);
      return true;
    } catch (e) { log('[appwin] 内置代理启动失败: ' + ((e && e.message) || e)); return false; }
  }

  function appwCommand(payload, timeoutMs) {
    return new Promise(function (resolve) {
      if (!startAppwAgent(payload && payload.proc)) { resolve({ ok: false, err: 'agent-unavailable' }); return; }
      appwSeq += 1;
      const seq = appwSeq;
      try { fs.writeFileSync(APPW_CMD, JSON.stringify(Object.assign({}, payload, { seq: seq }))); }
      catch (e) { resolve({ ok: false, err: 'write-cmd-failed: ' + ((e && e.message) || e) }); return; }
      const limit = timeoutMs || 8000;
      const started = Date.now();
      (function poll() {
        if (Date.now() - started > limit) { resolve({ ok: false, err: 'timeout' }); return; }
        let txt = null;
        try { txt = fs.readFileSync(APPW_RES, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { txt = null; }
        if (txt) {
          let obj = null;
          try { obj = JSON.parse(txt); } catch (e) { obj = null; }
          if (obj && obj.seq === seq) { resolve(obj); return; }
        }
        setTimeout(poll, 120);
      })();
    });
  }

  function scheduleFollow(win) {
    if (!appwCssRect) return;
    if (win && appwOwner && win !== appwOwner) return;
    if (appwFollowTimer) clearTimeout(appwFollowTimer);
    appwFollowTimer = setTimeout(function () {
      if (!appwCssRect) return;
      const p = toScreenPhysicalRect(appwCssRect, appwOwner || getMainWindow());
      appwCommand({ cmd: 'move', proc: appwProcName, x: p.x, y: p.y, w: p.w, h: p.h }, 4000);
    }, 120);
  }

  ipcMain.handle('appwin:status', (e, procName) => appwCommand({ cmd: 'status', proc: String(procName || '') }, 4000));

  ipcMain.handle('appwin:launch', (e, exe, args) => {
    const p = String(exe || '').trim();
    if (!p) return { ok: false, err: 'no-exe' };
    if (!fs.existsSync(p)) return { ok: false, err: 'exe-not-found', path: p };
    try {
      const child = spawn(p, Array.isArray(args) ? args : [], { detached: true, stdio: 'ignore', cwd: path.dirname(p) });
      child.unref();
      return { ok: true, pid: child.pid };
    } catch (err) { return { ok: false, err: String((err && err.message) || err) }; }
  });

  ipcMain.handle('appwin:embed', async (e, procName, rect) => {
    const win = windowOfEvent(e) || getMainWindow();
    if (!win) return { ok: false, err: 'no-window' };
    if (appwOwner && appwOwner !== win && !appwOwner.isDestroyed()) return { ok: false, err: '已在另一个窗口内置' };
    const p = toScreenPhysicalRect(rect || {}, win);
    const res = await appwCommand({
      cmd: 'embed', proc: String(procName || ''), parent: windowHandleToDecimal(win),
      x: p.x, y: p.y, w: p.w, h: p.h
    }, 12000);
    if (res && res.ok) { appwCssRect = rect || null; appwOwner = win; log('[appwin] 已贴到面板: ' + (win.kunScene || 'main')); }
    return res || { ok: false, err: 'no-res' };
  });

  ipcMain.handle('appwin:move', async (e, rect) => {
    const win = windowOfEvent(e) || getMainWindow();
    if (!appwCssRect) return { ok: false, err: 'not-embedded' };
    const p = toScreenPhysicalRect(rect || {}, win || appwOwner || getMainWindow());
    appwCssRect = rect || null;
    return appwCommand({ cmd: 'move', proc: appwProcName, x: p.x, y: p.y, w: p.w, h: p.h }, 4000);
  });

  ipcMain.handle('appwin:release', async () => {
    appwCssRect = null; appwOwner = null;
    return appwCommand({ cmd: 'release', proc: appwProcName }, 6000);
  });

  return { scheduleFollow: scheduleFollow };
};
