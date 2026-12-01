// base-utils.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 35）
//
// 四样「谁都可能用、谁都不该自己写一遍」的东西：
//   · reportFatal()   致命错误统一出口：写日志 + 弹一次错误框（含日志路径与回滚提示），只弹一次；
//   · sleep()         等一会儿（启动重试里用得多）；
//   · probe()         引擎端口探活（只要端口有响应就算通，401 也算）；
//   · captureToken()  从引擎 stdout 里抓 token，写进内存 + process.env.DSH_TOKEN + 本机 .web-token 文件；
//   · writeWebToken() 上面那步的落盘半边（CLI 侧靠它换 cookie）。
//
// ⚠ 兜底必须只弹一次（fatalShown）：启动链一崩就是一串异常，弹十个框等于卡死。
// ⚠ token 本体绝不进日志：log() 的脱敏只管 token=xxx 形态，所以这里只打长度。
// ⚠ .web-token 是明文 token，已被 .gitignore 与发布前检查挡掉，绝不入库。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const http = ctx.http;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const dialog = ctx.dialog;
  const BASE = ctx.BASE;
  const LOG_FILE = ctx.LOG_FILE;
  const DSH_HOME = ctx.DSH_HOME;
  const DSH_PORT = ctx.DSH_PORT;
  const setHarnessToken = ctx.setHarnessToken;

  // ---- 全局兜底：任何未捕获异常都写日志 + 弹一次可见提示，绝不"静默打不开" ----
  // 目的：以前一旦启动流程里抛错，表现就是"点了没反应/窗口不出来"，很难查。
  // 现在任何致命错误都会：① 写进 server.log ② 弹一次错误框（含日志路径与回滚提示）。
  let fatalShown = false;
  function reportFatal(where, err) {
    const detail = (err && (err.stack || err.message)) || String(err);
    try { log('[FATAL] ' + where + ': ' + detail); } catch (e) { warnOnce("main", e) }
    if (fatalShown) return;
    fatalShown = true;
    try {
      dialog.showErrorBox(
        'DSH 引擎 出错（已记录日志）',
        where + '\n\n' + String(detail).slice(0, 1200) +
        '\n\n日志：' + LOG_FILE +
        '\n回滚：把 data\\backups\\gui-<最新> 里的文件覆盖回来即可。'
      );
    } catch (e) { warnOnce("main", e) }
  }
  process.on('uncaughtException', function (err) { reportFatal('主进程未捕获异常', err); });
  process.on('unhandledRejection', function (reason) { reportFatal('主进程未处理的 Promise 拒绝', reason); });

  function sleep(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  function probe() {
    return new Promise(function (resolve) {
      const req = http.get(BASE + '/', { timeout: 1500 }, function (res) {
        res.resume();
        resolve(true);
      });
      req.on('error', function () { resolve(false); });
      req.on('timeout', function () { req.destroy(); resolve(false); });
    });
  }

  // 从 dsh web 输出中解析 token 与完整 URL
  function captureToken(text) {
    const m = String(text).match(new RegExp('http:\\/\\/127\\.0\\.0\\.1:' + DSH_PORT + '\\/\\?token=([A-Za-z0-9_\\-]+)'));
    if (m && m[1]) {
      setHarnessToken(m[1]);
      // 2026-11-18：微信通道复用 工具\dispatch-common.mjs 的 getCookie；它读 DSH_TOKEN。
      // token 本身仍只在内存，只是让同一进程内的适配器能取到（子进程会由 scriptEnv 显式注入）。
      process.env.DSH_TOKEN = m[1];
      // 2026-11-14 · 别把 token 本体写进日志（原来这行是明文的第二处泄漏，log() 的脱敏只管 token=xxx 形态）
      log('[token] captured（长度 ' + m[1].length + '）');
      // 2026-11-25 · 引擎 home 里的 .web-token：CLI 侧（人格会话里跑 dispatch.mjs / create-session.mjs）没有 DSH_TOKEN，
      //   日志又已脱敏，只能靠这一份本机文件换 cookie。⛔ 已在 .gitignore / 发布前检查里挡掉，绝不入库。
      writeWebToken(m[1]);
    }
  }

  // token 落盘（仅本机、仅本目录）：CLI 与「对话里自己派发」都靠它换 cookie
  function writeWebToken(token) {
    try {
      const f = path.join(DSH_HOME, '.web-token');
      fs.mkdirSync(DSH_HOME, { recursive: true });
      fs.writeFileSync(f, JSON.stringify({ token: token, port: DSH_PORT, pid: process.pid, at: new Date().toISOString() }, null, 0), 'utf8');
    } catch (ex) {
      log('[token] 写 .web-token 失败：' + ((ex && ex.message) || ex));
    }
  }

  // 段外引用很多（sleep / probe / captureToken 被十几处 ctx 直接按值传）
  return {
    reportFatal: reportFatal,
    sleep: sleep,
    probe: probe,
    captureToken: captureToken,
    writeWebToken: writeWebToken
  };
};