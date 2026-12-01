// reload-channel.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 33）
//
// 让「AI 会话」能自己刷界面，不用用户去点 ⟳。
//   任何进程往 data/reload-panels.cmd 写一行（all 或场景 id）⇒ 本进程 500ms 内接管，删掉指令文件，
//   把匹配的 webview 热更（executeJavaScript 让渲染层自己重画），热更不成再 reloadIgnoringCache 兜底。
//
// ⚠ 指令文件读完立刻删：不删会每 500ms 重复刷新一次，界面变成幻灯片。
// ⚠ 顶栏状态区那个「版本哨」（__dshTopbarMtime）必须在启动时就记一份 mtime：
//   否则第一条刷新命令只会被「记录」、第二条才真正重载，用户白等一轮。
// ⚠ 热更优先、整页重载兜底：整页重载会丢掉当前会话的滚动位置与输入框草稿。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const __dirname = ctx.__dirname;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;
  const webContents = ctx.webContents;
  const allWindows = ctx.allWindows;
  const getMainWindow = ctx.getMainWindow;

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
          if (getMainWindow() && !getMainWindow().isDestroyed()) getMainWindow().webContents.reloadIgnoringCache();
        }
      } catch (e) { warnOnce("main", e) }

      // 2026-09-27 补：<客户> OA 这类「同页 div 面板」不是 webview，上面那条重载碰不到它们。
      // 再让窗口跑一次它自己的热更新（重灌带时间戳的 renderers.js，**不重载页面** ⇒ Harness 对话不断）。
      // 2026-09-29 修：以前只热更新 getMainWindow() ⇒ 跑在**独立场景窗口**里的面板永远刷不到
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
          if (w === getMainWindow()) return true;                    // 主窗口的重建交给它自己的 reloadScene
          try { return String(w.kunScene || '') === target; } catch (e) { return false; }
        });
        targets.forEach(function (w) {
          var tag;
          try { tag = (w === getMainWindow()) ? '主窗口' : ('独立窗口[' + (w.kunScene || '') + ']'); } catch (e) { tag = '窗口'; }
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

  // 通道自启（500ms 一拍），外部无需调用
  return {};
};