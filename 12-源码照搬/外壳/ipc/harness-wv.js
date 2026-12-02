// ipc/harness-wv.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 41）
//
// harness:wv:inject —— 内嵌引擎面板「注入完了」的回执通道，只做两件事：记一笔 + 顺手截张图。
//
// 历史教训（别再把布局写回来）：这里以前还有一份 HARNESS_CHAT_CSS / HARNESS_FIX_JS 副本，
// 注释写着「改动必须两边同步」，结果主进程那份按老规矩压单列、藏侧栏，把渲染层放开的引擎左列又盖回去 ——
// 左侧会话列表「展开不了」。现在布局 CSS / 修复 JS 的唯一真源是 renderer\\renderers-dev.js（按 nativeSidebar 分流）。
//
// ⚠ 截图要限流（20 秒）+ 窗口不可见不截：面板频繁重挂时 capturePage 会把主进程拖住。
// ⚠ st 挂在 webContentsId 上并在 destroyed 时删：不删 Map 会随开关窗口一直长。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const ipcMain = ctx.ipcMain;
  const __dirname = ctx.__dirname;
  const webContents = ctx.webContents;
  const BrowserWindow = ctx.BrowserWindow;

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

  return {};
};