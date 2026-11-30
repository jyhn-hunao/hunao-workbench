// ipc/会话.js —— 一个 agent 一条主会话（2026-11-30）
//
// 人格场景左侧「对话」列表只调这三个通道：
//   session:new-main      新建一条对话（旧对话不归档，继续留在列表里）
//   session:switch-main   切到已有对话（整台工作台一起换绑，旧对话仍留在列表里）
//   session:archive-main  归档一条非当前对话（当前对话会被拒绝）
// 换绑本体在 外壳\scripts\主会话绑.mjs；本文件只接 IPC 和广播。
module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const svc = ctx.mainSessionSvc;
  const broadcast = ctx.broadcast;
  const warnOnce = ctx.warnOnce;

  function changed(r, extra) {
    if (!r || !r.ok || r.noop) return r;
    try {
      broadcast('harness:rotated', Object.assign({
        global: true,
        panelId: 'pet-ai',
        sceneId: 'pet',
        newId: r.newId || '',
        oldId: r.oldId || '',
      }, extra || {}));
    } catch (e) { warnOnce('main-session-broadcast', e); }
    return r;
  }

  ipcMain.handle('session:main-info', () => {
    try { return { ok: true, main: svc.mainInfo() }; }
    catch (e) { return { ok: false, err: String((e && e.message) || e) }; }
  });

  ipcMain.handle('session:new-main', async () => {
    try { return changed(await svc.newConversation(), { new: true }); }
    catch (e) { warnOnce('main-session-new', e); return { ok: false, err: String((e && e.message) || e) }; }
  });

  ipcMain.handle('session:switch-main', async (e, targetId) => {
    try { return changed(await svc.switchTo(String(targetId || '')), { switched: true }); }
    catch (e) { warnOnce('main-session-switch', e); return { ok: false, err: String((e && e.message) || e) }; }
  });

  ipcMain.handle('session:archive-main', async (e, targetId) => {
    try { return await svc.archive(String(targetId || '')); }
    catch (e) { warnOnce('main-session-archive', e); return { ok: false, err: String((e && e.message) || e) }; }
  });
};
