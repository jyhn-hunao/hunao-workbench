// site-server.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 40）
//
// 保命入口（127.0.0.1:SITE_PORT/chat）：工作台在跑，就总能进对话页。
//
// 为什么需要它：引擎每次启动都随机生成新 token，「带 token 的收藏网址」一重启就 401。
//   这个固定地址每次现场换当前 token 再 302 过去。
//
// ⚠ 同一台机可能同时跑两个壳（dev + 安装版）⇒ 端口只能被一个占住，占不到的**安静退让**：
//   原来会抛 EADDRINUSE 刷一屏日志；退让后保命入口由占住的那个提供，自己走它的 /chat 照样能进。
// ⚠ 引擎还没起来时给的是「手动重试」提示页，不是自动刷新——自动刷新会在引擎长时间没起来时把用户
//   拖在一次次的整页重载里。

module.exports = function register(ctx) {
  const http = ctx.http;
  const log = ctx.log;
  const BASE = ctx.BASE;
  const SITE_PORT = ctx.SITE_PORT;
  const getHarnessToken = ctx.getHarnessToken;
  let siteServer = null;

  function startSiteServer() {
    if (siteServer) return;
    siteServer = http.createServer(function (req, res) {
      const u = decodeURIComponent((req.url || '/').split('?')[0]);
      // 保命入口：http://127.0.0.1:31238/chat → 用**当前** token 跳到引擎对话页。
      // 为什么需要：引擎每次启动都会随机生成新 token（见引擎源码 packages/client/connection/README.md），
      // 所以「带 token 的收藏网址」一重启就 401。这个固定入口只要工作台在跑就总能进对话。
      if (u === '/chat' || u === '/chat/') {
        const t = getHarnessToken();
        if (t) {
          res.writeHead(302, { Location: BASE + '/?token=' + t, 'Cache-Control': 'no-store' });
          res.end('redirecting to chat...');
        } else {
          // 引擎还没起来 / 还没抓到 token：给一个会自动重试的提示页，而不是 401 白屏
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end('<!doctype html><meta charset="utf-8"><title>等待引擎…</title>' +
            '<body style="background:#0b0d12;color:#e6e8ee;font:14px/1.8 system-ui;padding:40px">' +
            '<h2>引擎还没就绪</h2><p>工作台正在启动 Harness 引擎（或还没拿到本次启动令牌）。</p>' +
            '<p>这个页面<b>不再自动刷新</b>；看到引擎起来后，点下面按钮重新检查。</p>' +
            '<p><a href="" style="display:inline-block;padding:9px 18px;border:1px solid #3b82f6;border-radius:8px;color:#93c5fd;text-decoration:none">🔄 重新检查</a></p>' +
            '<p style="color:#64748b;font-size:12px">2026-11-01 起改为手动重试</p></body>');
        }
        return;
      }
      // 其它路径一律 404：个人站官网预览与 /__community/ 社区站预览已于 2026-11-12 删除；
      // 桌宠 Live2D 面板（/petlive2d/*）于 2026-11-23 移除。
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('not found');
    });
    // ★ 2026-09-26：同一台机上可能同时跑着两个壳（dev 工作台 + 安装版）⇒ 31238 只能被一个占住。
    //   占不到的那个**安静退让**（原来会抛未捕获的 EADDRINUSE 刷日志），保命入口/官网预览由占住的那个提供；
    //   它自己取主界面地址时走 http://127.0.0.1:31238/chat（见下方 harness:url）⇒ 照样能进官方主界面。
    // ★ 2026-09-26：同一台机上可能同时跑着两个壳（dev 工作台 + 安装版）⇒ 31238 只能被一个占住。
    //   占不到的那个**安静退让**（原来会抛未捕获的 EADDRINUSE 刷日志），保命入口由占住的那个提供；
    //   它自己取主界面地址时走 http://127.0.0.1:31238/chat（见下方 harness:url）⇒ 照样能进官方主界面。
    siteServer.on('error', function (e) {
      log('[site] 端口 ' + SITE_PORT + ' 没占上（' + ((e && e.code) || e) + '）⇒ 本实例让给已在跑的那个壳；'
        + '保命入口继续由它提供，主界面仍走 http://127.0.0.1:' + SITE_PORT + '/chat');
      siteServer = null;
    });
    siteServer.listen(SITE_PORT, '127.0.0.1', function () {
      log('[site] 保命入口服务已启动: http://127.0.0.1:' + SITE_PORT + '（/chat）');
    });
  }

  return { startSiteServer: startSiteServer };
};