// ipc/remote-access.js —— 从 main.js 搬出（2026-12-01 · M2 第四刀 · 批 1）
//
// 只负责「把 IPC 通道接到远程访问插件上」；常量、取数、日志一律经 ctx 进来，
// ⛔ 不 require('../main')（会循环），⛔ 不在这里 new 任何 service（退出清理要拿同一个对象）。
// 搬出的 4 个通道：remoteAccess:status remoteAccess:qr remoteAccess:guideImage remoteAccess:action
// 一起搬出的私有件：REMOTE_BASE、remoteAccessHttp()（原 main.js:5170-5193）
//
// 为什么先搬它：4 个通道挤在 22 行里、只依赖 BASE / PLUGINS_DIR / http，是全仓最自洽的一簇 ——
//   拿它验证「批处理搬运 + 冒烟」这条路，比一上来动 kun: 那 30 个跨 5000 行的通道稳。

const http = require('http');

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const path = ctx.path;
  const fs = ctx.fs;
  const warnOnce = ctx.warnOnce;
  const BASE = ctx.BASE;
  const PLUGINS_DIR = ctx.PLUGINS_DIR;

  // ============ 手机远程访问（dsh-plugin-remote-access）============
  // 数据源：插件路由 /plugins/remote-access/*（插件内部放行 loopback 调用，故主进程可直接取）
  const REMOTE_BASE = BASE + '/plugins/remote-access';

  /** 向远程访问插件发一个请求；asBuffer=true 时保留原始 Buffer（取 PNG 二维码）。 */
  function remoteAccessHttp(method, urlPath, asBuffer) {
    return new Promise(function (resolve) {
      let u;
      try { u = new URL(REMOTE_BASE + urlPath); } catch (e) { return resolve({ status: 0, error: '地址无效' }); }
      let done = false;
      const finish = function (v) { if (!done) { done = true; resolve(v); } };
      const req = http.request({
        hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: method, timeout: 15000
      }, function (res) {
        const chunks = [];
        res.on('data', function (d) { chunks.push(d); });
        res.on('end', function () {
          const buf = Buffer.concat(chunks);
          finish({ status: res.statusCode, buf: buf, text: asBuffer ? '' : buf.toString('utf8') });
        });
      });
      req.on('timeout', function () { req.destroy(); finish({ status: 0, error: '请求超时' }); });
      req.on('error', function (e) { finish({ status: 0, error: e.message }); });
      req.end();
    });
  }

  ipcMain.handle('remoteAccess:status', async () => {
    const r = await remoteAccessHttp('GET', '/status');
    try { return JSON.parse(r.text); } catch (e) { return { ok: false, error: r.error || ('HTTP ' + r.status) }; }
  });

  ipcMain.handle('remoteAccess:qr', async () => {
    const r = await remoteAccessHttp('GET', '/qr.png', true);
    return (r.status === 200 && r.buf && r.buf.length)
      ? ('data:image/png;base64,' + r.buf.toString('base64'))
      : '';
  });

  // 引导第一步用的静态图：手机 WireGuard 配置二维码
  ipcMain.handle('remoteAccess:guideImage', async () => {
    try {
      const p = path.join(PLUGINS_DIR, '手机远程访问', 'runtime', '手机导入.png');
      if (fs.existsSync(p)) return 'data:image/png;base64,' + fs.readFileSync(p).toString('base64');
    } catch (e) { warnOnce('main', e); }
    return '';
  });

  ipcMain.handle('remoteAccess:action', async (e, action) => {
    if (action !== 'refresh' && action !== 'restart') return { ok: false, error: '未知操作' };
    const r = await remoteAccessHttp('POST', '/' + action);
    try { return JSON.parse(r.text); } catch (err) { return { ok: false, error: r.error || ('HTTP ' + r.status) }; }
  });
};
