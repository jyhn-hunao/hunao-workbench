// ipc/window.js —— 由 工具\ipc-split.mjs 从 main.js 搬出（2026-11-27 · M2 第四刀）
//
// 只负责「把 IPC 通道接到 service 上」；service 实例、常量、日志一律经 ctx 进来，
// ⛔ 不 require('../main')（会循环），⛔ 不在这里 new 任何 service（退出清理要拿同一个对象）。
// 搬出的 8 个通道：window:minimize window:toggle-maximize window:is-maximized window:close window:info window:scenes window:open-scene window:close-self

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const getMainWindow = ctx.getMainWindow;
  const windowOfEvent = ctx.windowOfEvent;
  const sceneNameOf = ctx.sceneNameOf;
  const detachedSceneIds = ctx.detachedSceneIds;
  const openSceneWindow = ctx.openSceneWindow;
  // ↓↓↓ 以下语句从 main.js 原样搬出，改动请回原注释核对语义
  ipcMain.handle('window:minimize', (e) => {
    const w = windowOfEvent(e) || getMainWindow();
    if (!w) { log('[win] minimize: 没有窗口'); return { ok: false, err: 'no-window' }; }
    let wasMax = false;
    try { wasMax = w.isMaximized(); w.minimize(); } catch (err) {
      log('[win] minimize 抛错: ' + ((err && err.message) || err));
      return { ok: false, err: String((err && err.message) || err) };
    }
    setTimeout(function () {
      try {
        if (w.isMinimized()) {
          log('[win] minimize ok（wasMax=' + wasMax + '）');
          return;
        }
        if (!wasMax) { log('[win] minimize 之后仍未最小化（非最大化态） visible=' + w.isVisible()); return; }
        log('[win] minimize 在最大化态无效 ⇒ 退回 unmaximize + minimize');
        try {
          w.unmaximize();
          w.minimize();
          w.once('restore', function () { try { w.maximize(); } catch (e3) { warnOnce("main", e3) } });
        } catch (e2) { log('[win] 兜底也失败: ' + ((e2 && e2.message) || e2)); }
      } catch (e) { warnOnce("main", e) }
    }, 300);
    return { ok: true };
  });
  ipcMain.handle('window:toggle-maximize', (e) => {
    const w = windowOfEvent(e) || getMainWindow();
    if (!w) return false;
    if (w.isMaximized()) w.unmaximize();
    else w.maximize();
    return w.isMaximized();
  });
  ipcMain.handle('window:is-maximized', (e) => { const w = windowOfEvent(e) || getMainWindow(); return !!w && w.isMaximized(); });
  ipcMain.handle('window:close', (e) => { const w = windowOfEvent(e) || getMainWindow(); if (w) w.close(); });
  ipcMain.handle('window:info', (e) => {
    const w = windowOfEvent(e);
    const isMain = !w || w.kunRole !== 'scene';
    return {
      role: isMain ? 'main' : 'scene',
      isMain: isMain,
      scene: (w && w.kunScene) || '',
      sceneName: (w && w.kunScene) ? sceneNameOf(w.kunScene) : '',
      maximized: !!w && w.isMaximized(),
      detached: detachedSceneIds()
    };
  });
  ipcMain.handle('window:scenes', () => detachedSceneIds());
  ipcMain.handle('window:open-scene', (e, sceneId) => openSceneWindow(sceneId));
  ipcMain.handle('window:close-self', (e) => { const w = windowOfEvent(e); if (w) w.close(); return { ok: true }; });
};
