// ipc/boot.js —— 启动期四条通道（2026-12-01 · M2 · 批 36）
//
// 渲染层刚起来、还没有会话时就要用的四条：
//   · harness:url     主界面该开哪个地址（外部引擎 ⇒ 走保命入口 /chat；自己的引擎 ⇒ ?token=）；
//   · site:base       保命入口基础地址（桌宠 3D 面板用 @site: 拼页面，场景 json 不写死端口）；
//   · harness:ready   引擎好了没（★ 端口通了 ≠ 好了，见下）；
//   · app:version     品牌区悬停要的版本号（壳 / 引擎 / CLI / Electron / Chromium / Node）。
//
// ★ 为什么 harness:ready 要「有界等待」：引擎打印顺序是 webServer 先 listen → loader.await()（整棵插件树）
//   → 才 log 带 token 的 URL。壳的 probe() 只要端口有响应（401 也算）就判就绪，这时 token 还是 null，
//   渲染层那次询问拿到 false 就再也不重试，启动页永远停在 92%。所以这里等 3 秒，等不到返回 false，
//   让渲染层继续重试（不静默、不假装成功）。
//
// ⚠ 外部引擎（engineIsForeign）一律放行：token 在人家手里，问也问不出来，硬等只会卡住启动。

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const app = ctx.app;
  const __dirname = ctx.__dirname;
  const BASE = ctx.BASE;
  const SITE_PORT = ctx.SITE_PORT;
  const HARNESS_DIR = ctx.HARNESS_DIR;
  // 2026-12-02（审查包 P1-1）：改成函数现取。它是引擎启动后才翻转的活状态，
  //   按值传进来的是加载那一刻的 false —— 外部引擎复用就永远走不到 /chat。
  const isEngineForeign = ctx.engineIsForeign;
  const getHarnessToken = ctx.getHarnessToken;

  // ---- IPC：渲染层请求 token / 场景配置 ----
  ipcMain.handle('harness:url', () => {
    // ★ 2026-09-26：引擎是**外部进程**时，手上的 token 可能是旧的（引擎一重启就失效 ⇒ 主界面白屏
    //   `dsh web authentication required`）。改用保命入口：由真正拉起引擎的那个工作台提供，
    //   每次请求都拿**当前** token 跳转 ⇒ 安装版/第二个壳也能稳定进主界面。
    if (isEngineForeign()) return 'http://127.0.0.1:' + SITE_PORT + '/chat';
    const token = getHarnessToken();
    return token ? (BASE + '/?token=' + token) : (BASE + '/');
  });
  // ---- 保命入口基础地址（2026-11-18，桌宠 3D 面板用 @site: 前缀拼页面 URL，场景 json 不写死端口）----
  ipcMain.handle('site:base', () => 'http://127.0.0.1:' + SITE_PORT + '/');
  // ---- 2026-11-11：token 晚到（端口先 listen、`dsh web: …?token=` 那行后打印）----
  // 引擎的打印顺序：webServer 先 listen → loader.await()（整棵插件树）→ auditStartupEntries → 才 log 带 token 的 URL。
  // 而壳的 probe() 只要端口有响应（401 也算）就判"就绪"⇒ 广播 harness:ready 时 getHarnessToken() 可能仍是 null，
  // 渲染层那次 isHarnessReady() 拿到 false 就再也不重试，启动页永远停在 92%。所以这里补一段**有界等待**。
  // 等不到也不静默：返回 false 并写一条日志，渲染层会继续重试，最终给失败态 +「重试」。
  const HARNESS_TOKEN_WAIT_MS = 3000;      // 单次询问最多等 3s（渲染层总共等 ~10s，会问 3 轮左右）
  let tokenWaitWarned = false;             // 只在第一次等不到时写日志，避免渲染层重试刷屏
  function waitHarnessToken(ms) {
    if (isEngineForeign() || getHarnessToken()) return Promise.resolve(true);
    return new Promise(function (resolve) {
      const t0 = Date.now();
      const timer = setInterval(function () {
        if (isEngineForeign() || getHarnessToken()) { clearInterval(timer); resolve(true); return; }
        if (Date.now() - t0 >= ms) { clearInterval(timer); resolve(false); }
      }, 100);
    });
  }
  ipcMain.handle('harness:ready', async () => {
    // 1. 外部引擎（走 /chat 保命入口）或 token 已到手 ⇒ 立刻放行
    if (isEngineForeign() || getHarnessToken()) return true;
    // 2. 端口通了但 token 行还没到 ⇒ 等一会儿，等不到返回 false 交给渲染层重试
    const ok = await waitHarnessToken(HARNESS_TOKEN_WAIT_MS);
    if (ok) { tokenWaitWarned = false; return true; }   // 等到了：下次再晚到还要能重新告警
    if (!tokenWaitWarned) {
      tokenWaitWarned = true;
      log('[boot] 端口已通，但 ' + HARNESS_TOKEN_WAIT_MS + 'ms 内没解析到 token（引擎还没打印 dsh web URL）⇒ 等渲染层重试');
    }
    return false;
  });

  // ---- IPC：版本信息（左上角品牌区悬停显示）----
  // 放主进程读的原因：版本号来自各处 package.json，渲染层没有文件系统权限；
  // 运行时版本（Electron / Chromium / Node）也只有主进程能一次拿全。
  ipcMain.handle('app:version', () => {
    const readVer = (p) => {
      try { return JSON.parse(fs.readFileSync(p, 'utf8')).version || null; } catch (e) { return null; }
    };
    return {
      gui: readVer(path.join(__dirname, 'package.json')),
      engine: readVer(path.join(HARNESS_DIR, 'package.json')),
      cli: readVer(path.join(HARNESS_DIR, 'apps', 'cli', 'package.json')),
      engineDir: HARNESS_DIR,
      electron: process.versions.electron || '',
      chrome: process.versions.chrome || '',
      node: process.versions.node || '',
      app: (() => { try { return app.getVersion(); } catch (e) { return ''; } })(),
    };
  });

  return {};
};