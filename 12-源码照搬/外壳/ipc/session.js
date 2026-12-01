// ipc/session.js —— 一个 agent 一条主会话（2026-11-30）
//
// 人格场景左侧「对话」列表调这些通道：
//   session:new-main        新建一条对话（旧对话不归档，继续留在列表里）
//   session:switch-main     切到已有对话（整台工作台一起换绑，旧对话仍留在列表里）
//   session:archive-main    归档一条非当前对话（当前对话会被拒绝）
//   session:export          导出一条对话（md / zip，走引擎自带的导出路由）
//   session:remove-preview  永久删除前预览（会动哪几处、多大、有没有备份目录）
//   session:remove          永久删除（confirm:true 才动；先自动导出一份 md 当备份；当前 / 被绑 / 路由会话拒删）
//   session:storage         会话存储统计（条数 / 正文体积 / 缓存数 / 已归档数）
//   session:open-export-dir 打开导出目录
// 换绑本体在 外壳\scripts\main-session-bind.mjs；导出 / 删除的数据面在 外壳\session-manager.js；本文件只接 IPC 和广播。
module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const svc = ctx.mainSessionSvc;
  const mgr = ctx.sessionMgr;
  const broadcast = ctx.broadcast;
  const warnOnce = ctx.warnOnce;
  const fs = ctx.fs;
  const shell = ctx.shell;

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

  // 导出：format 'md' | 'zip'
  ipcMain.handle('session:export', async (e, targetId, opt) => {
    if (!mgr) return { ok: false, err: '主进程还没接会话管理（需重启）' };
    try { return await mgr.exportOne(String(targetId || ''), opt || {}); }
    catch (err) { warnOnce('session-export', err); return { ok: false, err: String((err && err.message) || err) }; }
  });

  // 删除前预览：不写不删
  ipcMain.handle('session:remove-preview', async (e, targetId) => {
    if (!mgr) return { ok: false, err: '主进程还没接会话管理（需重启）' };
    try { return await mgr.remove(String(targetId || ''), { dry: true }); }
    catch (err) { warnOnce('session-remove-preview', err); return { ok: false, err: String((err && err.message) || err) }; }
  });

  // 永久删除：confirm !== true 一律拒绝
  ipcMain.handle('session:remove', async (e, targetId, opt) => {
    if (!mgr) return { ok: false, err: '主进程还没接会话管理（需重启）' };
    const o = (opt && typeof opt === 'object') ? opt : {};
    try { return await mgr.remove(String(targetId || ''), { confirm: o.confirm === true }); }
    catch (err) { warnOnce('session-remove', err); return { ok: false, err: String((err && err.message) || err) }; }
  });

  ipcMain.handle('session:storage', () => {
    if (!mgr) return { ok: false, err: '主进程还没接会话管理（需重启）' };
    try { return { ok: true, stats: mgr.storageStats(), exportDir: mgr.exportDir }; }
    catch (e) { return { ok: false, err: String((e && e.message) || e) }; }
  });

  ipcMain.handle('session:open-export-dir', (e, dir) => {
    try {
      const d = String(dir || mgr.exportDir);
      if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
      shell.openPath(d);
      return { ok: true, dir: d };
    } catch (err) { return { ok: false, err: String((err && err.message) || err) }; }
  });
};
