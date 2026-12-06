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
const { spawn } = require('child_process');

/**
 * 导航白名单（纯函数，2026-12-02 · 审查包 P0-2）。
 * 只放行两类：① 本机引擎同源（127.0.0.1 / localhost + BASE 的端口）；② rootDir 目录下的 file:// 页面。
 * 为什么不能沿用字符串判断：`indexOf(BASE) === 0` 放过 `http://127.0.0.1:3083@evil.example/`，
 *   `indexOf(ownDir) >= 0` 放过 `…/外壳-evil/index.html` —— 导航出去后 preload 仍注入，
 *   外部页面直接拿到整套 `window.api`。这里解析 URL 后判 host / port / 目录前缀，fail-closed。
 * 纯函数是为自检：`node -e` 能直接喂用例，不用起 Electron。
 */
function isAllowedNavigation(raw, basePort, rootDir, pathMod) {
  let u;
  try { u = new URL(String(raw)); } catch (e) { return false; }
  if (u.protocol === 'http:' || u.protocol === 'https:') {
    const port = u.port || (u.protocol === 'https:' ? '443' : '80');
    return (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && port === String(basePort);
  }
  if (u.protocol === 'file:') {
    let p;
    try { p = decodeURIComponent(u.pathname); } catch (e) { return false; }
    // Windows 上 pathname 是 `/D:/…`：去掉前导斜杠再交给 path.resolve
    const abs = pathMod.resolve(String(p).replace(/^\/([A-Za-z]:)/, '$1'));
    const root = pathMod.resolve(rootDir) + pathMod.sep;
    return (abs + pathMod.sep).toLowerCase().indexOf(root.toLowerCase()) === 0;
  }
  return false;
}

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;
  const getMainWindow = ctx.getMainWindow;
  const listScenarios = ctx.listScenarios;
  const scheduleAppwFollow = ctx.scheduleAppwFollow;
  const setMainWindow = ctx.setMainWindow;
  // 最后被聚焦的窗口：网页版 AI 桥按它定向派活（不广播）。归属在这里 —— 它本来就是窗口状态。
  let lastFocusedWin = null;
  function setFocusedWin(w) { lastFocusedWin = w; }
  function getFocusedWin() { return lastFocusedWin; }
  const shell = ctx.shell;
  const BASE = ctx.BASE;
  const getAppT0 = ctx.getAppT0;

  // 2026-12-02（审查包 P0-2）：导航白名单走模块级纯函数 isAllowedNavigation，这里只把端口与根目录备好。
  //   老写法 `u.indexOf(BASE) === 0` 会放过 `http://127.0.0.1:3083@evil.example/`（host 是 evil.example）；
  //   `isOwnFile` 用 `indexOf(ownDir) >= 0` 会放过 `file:///C:/x/外壳-evil/index.html`。
  //   一旦导航出去，preload 仍然注入，外部页面能拿到整套 `window.api` —— 等于把 IPC 桥交出去。
  const BASE_PORT = (function () { try { return String(new URL(BASE).port || '80') } catch (e) { return '0' } })();
  function navAllowed(raw) { return isAllowedNavigation(raw, BASE_PORT, __dirname, path); }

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

  // 仅工作台：壳是「工作台窗口是否在前台」的唯一判定方；dsh-pet helper 每 100ms 读这个文件。
  //   任一工作台窗口聚焦且未最小化 = true；全部失焦 200ms 后 false（避免桌宠刚显示时自己抢焦点闪没）；
  //   最小化 / 隐藏 / 关闭立即重算。文件在 DSH_HOME\dsh-pet 下，和 dsh-pet 的配置同根。
  const WORKBENCH_VIS_FILE = ctx.DSH_HOME ? path.join(ctx.DSH_HOME, 'dsh-pet', 'workbench-visibility.json') : '';
  let workbenchVis = null;
  let workbenchVisTimer = null;
  // Windows 上 Electron 的 isFocused()/getFocusedWindow() 在「窗口只是被 show 出来、系统前台没给它」时会误报 true。
  // 所以 Windows 以 Win32 GetForegroundWindow 的进程归属为准；其它平台退回 Electron 焦点。
  let nativeWorkbenchFocus = process.platform === 'win32' ? false : null;
  let nativeFocusChild = null;
  function writeWorkbenchVis(visible) {
    if (!WORKBENCH_VIS_FILE) return;
    const next = !!visible;
    if (next === workbenchVis) return;
    try {
      fs.mkdirSync(path.dirname(WORKBENCH_VIS_FILE), { recursive: true });
      fs.writeFileSync(WORKBENCH_VIS_FILE, JSON.stringify({ visible: next, at: Date.now() }) + '\n', 'utf8');
      workbenchVis = next;
    } catch (e) { warnOnce('window-manager', e); }
  }
  function workbenchHasFocus() {
    // Windows：原生前台判定已经给出结果时，它优先级最高（Electron 焦点在后台启动时会误报）。
    if (nativeWorkbenchFocus !== null) return nativeWorkbenchFocus;
    try {
      // 其它平台以 Electron 的「当前聚焦窗口」为准，而不是逐个 isFocused()。
      const focused = BrowserWindow.getFocusedWindow();
      if (!focused || focused.isDestroyed() || focused.isMinimized()) return false;
      return allWindows().some(function (w) { return w === focused; });
    } catch (e) {
      return false;
    }
  }
  function refreshWorkbenchVis(delay) {
    if (workbenchVisTimer) { clearTimeout(workbenchVisTimer); workbenchVisTimer = null; }
    // 失焦事件触发时 Electron 的 isFocused() 可能还停在 true（焦点转移有延迟），
    // 所以带 delay 的调用必须先挂定时器，等延迟结束再判；不能先判一次 true 就把定时器跳过。
    if (delay > 0) {
      workbenchVisTimer = setTimeout(function () { workbenchVisTimer = null; refreshWorkbenchVis(0); }, delay);
      return;
    }
    if (workbenchHasFocus()) { writeWorkbenchVis(true); return; }
    writeWorkbenchVis(false);
  }
  // Windows 原生前台监听：Electron 在「后台启动器把窗口画出来但系统没给它前台」时会误报 focused=true。
  // 用常驻的 Windows PowerShell 读 GetForegroundWindow 的进程归属（BrowserWindow 的 HWND 属于壳主进程），
  // 每 120ms 输出一行 1/0；只用于 workbench-visibility.json，不参与任何窗口操作。
  function startNativeFocusWatcher() {
    if (process.platform !== 'win32' || !WORKBENCH_VIS_FILE) return;
    const ps = [
      '$ErrorActionPreference = "Stop"',
      'Add-Type -TypeDefinition @"',
      'using System;',
      'using System.Runtime.InteropServices;',
      'public class DshFg {',
      '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
      '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);',
      '}',
      '"@',
      '$target = [int]$env:DSH_SHELL_PID',
      'while ($true) {',
      '  $h = [DshFg]::GetForegroundWindow()',
      '  $p = 0',
      '  [void][DshFg]::GetWindowThreadProcessId($h, [ref]$p)',
      '  if ($p -eq $target) { [Console]::Out.WriteLine("1") } else { [Console]::Out.WriteLine("0") }',
      '  [Console]::Out.Flush()',
      '  Start-Sleep -Milliseconds 120',
      '}',
    ].join('\r\n');
    try {
      nativeFocusChild = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: Object.assign({}, process.env, { DSH_SHELL_PID: String(process.pid) }),
      });
    } catch (e) {
      nativeWorkbenchFocus = null;
      warnOnce('window-manager', e);
      return;
    }
    let buf = '';
    if (nativeFocusChild.stdout) {
      nativeFocusChild.stdout.setEncoding('utf8');
      nativeFocusChild.stdout.on('data', function (chunk) {
        buf += chunk;
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (let i = 0; i < lines.length; i++) {
          const v = lines[i].trim();
          if (v !== '1' && v !== '0') continue;
          nativeWorkbenchFocus = v === '1';
          // 原生结果是权威：清掉 Electron 焦点事件排的防抖，别让它把 false 顶回 true。
          if (workbenchVisTimer) { clearTimeout(workbenchVisTimer); workbenchVisTimer = null; }
          writeWorkbenchVis(nativeWorkbenchFocus);
        }
      });
    }
    nativeFocusChild.on('error', function (e) {
      nativeWorkbenchFocus = null;
      warnOnce('window-manager', e);
    });
    nativeFocusChild.on('exit', function () {
      nativeWorkbenchFocus = null;
      nativeFocusChild = null;
    });
    process.once('exit', function () { try { nativeFocusChild?.kill(); } catch (e) { warnOnce('window-manager', e); } });
  }
  startNativeFocusWatcher();

  // 兜底轮询：原生监听没起来（非 Windows / PowerShell 失败）时退回 Electron 焦点。
  if (WORKBENCH_VIS_FILE) {
    const visPoller = setInterval(function () {
      if (nativeWorkbenchFocus !== null) return;
      if (workbenchVisTimer) return;
      refreshWorkbenchVis(0);
    }, 300);
    visPoller.unref?.();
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


  // 建窗口：opts = { isMain, scene, saved }
  //   isMain=true  → 主窗口（场景标签页齐全，行为与以前完全一致）
  //   isMain=false → 「场景分离窗口」：只渲染 opts.scene 这一个场景，隐藏场景标签栏（渲染层按 URL 的 solo=1 处理）
  function createWindow(opts) {
    opts = opts || {};
    const isMain = !!opts.isMain;
    const scene = String(opts.scene || '');
    const defW = isMain ? 1380 : 1220;
    const defH = isMain ? 900 : 840;
    const fit = fitSavedBounds(opts.saved, defW, defH);
    const bounds = fit.bounds || { width: defW, height: defH };
    const winOpts = {
      width: bounds.width,
      height: bounds.height,
      minWidth: 1000,
      minHeight: 660,
      title: isMain ? 'DSH 引擎' : (sceneNameOf(scene) + ' · 胡闹的工作台'),
      autoHideMenuBar: true,
      frame: false,
      // 2026-12-03 配色 v2：默认浅色暖纸画布 #e9e6df（渲染层 applyTheme 会再按实际主题同步一次）
      backgroundColor: '#e9e6df',
      icon: path.join(__dirname, 'icon.ico'),
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: true
      }
    };
    if (typeof bounds.x === 'number' && typeof bounds.y === 'number') { winOpts.x = bounds.x; winOpts.y = bounds.y; }
    const win = new BrowserWindow(winOpts);
    win.kunRole = isMain ? 'main' : 'scene';
    win.kunScene = isMain ? '' : scene;
    // 网页版 AI 桥的派发目标：记住"最后被聚焦的窗口"——分离窗口也是一整套壳（自带 preload+渲染器+桥），
    // 任务千万不能广播（旧版本桥会抢单，界面里看到的却一直是新代码，极难排查）。
    win.on('focus', function () { setFocusedWin(win); refreshWorkbenchVis(0); });
    win.on('blur', function () { refreshWorkbenchVis(200); });
    win.on('minimize', function () { refreshWorkbenchVis(0); });
    win.on('restore', function () { setTimeout(function () { refreshWorkbenchVis(0); }, 50); });
    win.on('show', function () { setTimeout(function () { refreshWorkbenchVis(0); }, 50); });
    win.on('hide', function () { refreshWorkbenchVis(0); });
    if (isMain) setFocusedWin(win);
    win.setMenuBarVisibility(false);
    win.once('ready-to-show', function () {
      win.show();
      // Windows 上从后台启动器（wscript / 快捷方式）拉起时，show() 偶尔只把窗口画出来、不把系统前台交给它；
      // Electron 却会记成 focused=true，导致「仅工作台」一直以为在前台。临时置顶再 focus 一次，
      // 再把置顶取消：不改变窗口层级，只把真实前台抢回来。
      try {
        win.focus();
        if (process.platform === 'win32' && isMain) {
          win.setAlwaysOnTop(true);
          win.focus();
          setTimeout(function () { try { win.setAlwaysOnTop(false); } catch (e) { warnOnce('window-manager', e) } }, 150);
        }
      } catch (e) { warnOnce('window-manager', e) }
      if (fit.maximized) { try { win.maximize(); } catch (e) { warnOnce("main", e) } }
      // 首次显示后按真实焦点写一次：show() 在 Windows 上通常会把焦点给窗口，但别假设一定发生。
      setTimeout(function () { refreshWorkbenchVis(0); }, 120);
      if (isMain) log('[boot] 窗口可见耗时 ' + (Date.now() - getAppT0()) + 'ms');
      else log('[win] 场景窗口已打开: ' + scene + (fit.clamped ? '（原屏幕已不在，已夹回主屏）' : ''));
    });
    win.webContents.setWindowOpenHandler(function (details) {
      if (/^https?:/i.test(details.url) || /^mailto:/i.test(details.url)) shell.openExternal(details.url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', function (e, url) {
      // 只允许：本机引擎同源地址 + 外壳自己目录下的 file:// 页面（判据见 isAllowedNavigation）。
      // 其余一律先拦、再决定要不要交给系统浏览器 —— 「把文件拖到窗口上」不该把界面导航走（观感像闪退）。
      // 注意：主进程主动 loadFile 不会触发 will-navigate，所以启动不受影响。
      if (!navAllowed(url)) {
        e.preventDefault();
        if (/^https?:/i.test(String(url))) shell.openExternal(url);
      }
    });
    win.on('close', function () {
      // 关之前先把几何记下来：主窗口关闭时还要连带关闭分离窗口，那一刻它们的位置已经取不到了
      noteWindowRect(win);
      if (isMain) { setQuitRequested(true); saveWinLayout(); }
    });
    win.on('closed', function () {
      if (isMain) {
        setMainWindow(null);
        setQuitRequested(true);
        // 主窗口关闭 = 整个应用退出（用户选定的行为）：连带关掉分离窗口
        for (const w of detachWindows.slice()) { try { w.close(); } catch (e) { warnOnce("main", e) } }
      } else {
        const i = detachWindows.indexOf(win);
        if (i >= 0) detachWindows.splice(i, 1);
        // 用户主动关掉某个场景窗口 = 下次启动不再恢复它；整个应用退出时则保留布局
        if (!isQuitRequested() && win.kunScene) delete layoutCache.detached[win.kunScene];
        saveWinLayout();
        notifyWindowsChanged();
      }
      refreshWorkbenchVis(0);
    });
    // 窗口移动 / 缩放：工业软件内置窗与外挂面板要跟着 GUI 走
    win.on('move', function () { scheduleAppwFollow(win); noteWindowRect(win); saveWinLayoutSoon(); });
    win.on('resize', function () { scheduleAppwFollow(win); noteWindowRect(win); saveWinLayoutSoon(); });
    if (isMain) {
      setMainWindow(win);
    } else {
      detachWindows.push(win);
      noteWindowRect(win);
      saveWinLayout();
    }
    // 分离窗口：URL 带场景 id + solo 标记 → 渲染层只画这一个场景（并隐藏场景标签栏）
    win.loadFile(
      path.join(__dirname, 'renderer', 'index.html'),
      isMain ? undefined : { query: { scene: scene, solo: '1' } }
    );
    if (!isMain) notifyWindowsChanged();
    return win;
  }

  // 「在新窗口打开场景」：已在独立窗口里的场景 → 把那个窗口拉到前台，不重复开
  function openSceneWindow(sceneId) {
    const id = String(sceneId || '').trim();
    if (!id) return { ok: false, err: 'empty-scene' };
    // 场景 json 可能已被删/改名 → 先校验，避免开出一个空壳窗口（渲染层取不到场景就只剩空白）
    try {
      const known = listScenarios().map(function (s) { return s.id; });
      if (known.indexOf(id) < 0) return { ok: false, err: 'unknown-scene', scene: id };
    } catch (e) { warnOnce('window-manager', e) }
    const exist = findSceneWindow(id);
    if (exist) {
      try {
        if (exist.isMinimized()) exist.restore();
        exist.show();
        exist.focus();
      } catch (e) { warnOnce('window-manager', e) }
      return { ok: true, focused: true, scene: id };
    }
    createWindow({ scene: id });
    log('[win] 新开场景窗口: ' + id + '（' + sceneNameOf(id) + '）');
    return { ok: true, focused: false, scene: id };
  }

  return {
    createWindow: createWindow,
    openSceneWindow: openSceneWindow,
    setFocusedWin: setFocusedWin,
    getFocusedWin: getFocusedWin,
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

// 自检入口：导航白名单是安全边界上的判据，允许 `node -e` 直接喂用例（见 test.mjs 的外发/导航闸门）
module.exports._isAllowedNavigation = isAllowedNavigation;