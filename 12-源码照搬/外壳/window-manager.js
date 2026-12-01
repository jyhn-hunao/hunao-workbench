// window-manager.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 26）
//
// 多窗口（场景分离）：主窗口照旧（场景 = 标签页），任意场景可「弹出」成独立窗口。
// 三条纪律（踩了就出鬼）：
//   ① 窗口控制类 IPC 一律按 e.sender 找窗口 —— 否则分离窗口上的最小化/关闭会去动主窗口；
//   ② 广播类事件（余额 / 启动进度 / 引擎就绪）发给全部窗口 —— 从前只发 mainWindow；
//   ③ 布局持久化：主进程是唯一权威（渲染层的 localStorage 会被清、也跨不了窗口）。
//
// ⚠ 状态归属：detachWindows / layoutCache 是**引用导出**，main.js 里 createWindow 直接 push / 赋值，
//   必须指向同一对象，所以这里不能改成拷贝。quitRequested 是可变标量，走 get/set。
// ⚠ mainWindow 的主人仍是 main.js（几百处直接用），这里按 getter 现取。

const { BrowserWindow } = require('electron');

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;
  const getMainWindow = ctx.getMainWindow;
  const listScenarios = ctx.listScenarios;

  // ==================== 多窗口（场景分离） ====================
  // 主窗口照旧（场景 = 标签页）；任意场景可「弹出」成独立窗口，一屏看一个场景。
  // 三条纪律（踩了就出鬼）：
  //   ① 窗口控制类 IPC 一律按 e.sender 找窗口 —— 否则分离窗口上的最小化/关闭会去动主窗口；
  //   ② 广播类事件（余额 / 启动进度 / 引擎就绪）发给全部窗口 —— 从前只发 getMainWindow()。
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
    if (getMainWindow() && !getMainWindow().isDestroyed()) out.push(getMainWindow());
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
    if (win === getMainWindow()) layoutCache.main = r;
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

  // quitRequested 是可变标量，外面只能经 get/set 读写（按值导出会拿到过期快照）
  function isQuitRequested() { return quitRequested; }
  function setQuitRequested(v) { quitRequested = !!v; }


  return {
    detachWindows: detachWindows,
    layoutCache: layoutCache,
    WIN_LAYOUT_FILE: WIN_LAYOUT_FILE,
    SCENE_ORDER_FILE: SCENE_ORDER_FILE,
    allWindows: allWindows,
    broadcast: broadcast,
    windowOfEvent: windowOfEvent,
    sceneNameOf: sceneNameOf,
    detachedSceneIds: detachedSceneIds,
    findSceneWindow: findSceneWindow,
    notifyWindowsChanged: notifyWindowsChanged,
    rectOfWindow: rectOfWindow,
    noteWindowRect: noteWindowRect,
    saveWinLayoutSoon: saveWinLayoutSoon,
    saveWinLayout: saveWinLayout,
    loadWinLayout: loadWinLayout,
    fitSavedBounds: fitSavedBounds,
    isQuitRequested: isQuitRequested,
    setQuitRequested: setQuitRequested,
  };
};