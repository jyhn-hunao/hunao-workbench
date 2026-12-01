// engine-http.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 34）
//
// 壳进程内直接打引擎的 HTTP（不走渲染层、不建 webview）。两件麻烦事它全包了：
//   1. 认证：引擎要 cookie。先 GET /?token=<内存里的 token>，**不跟随重定向**，从 set-cookie 取；
//   2. 复用：cookie 缓存 10 分钟，过期自动重换（别每条请求都换一次，引擎那边会当异常登录）。
//
// 用法：engineHttp('api/session.markdown?sessionId=xxx')，rpc 走 { rpc: {...} } 自动拼 POST body。
// 返回 { status, buffer, text } 或 { status: 0, error }——**不抛**，调用方按 status 判就行。
//
// ⚠ token 只在内存（harnessToken），这里经 getter 现取：按值传会拿到 null 快照，表现是「引擎起来了但一直 401」。
// ⚠ timeout 两种都设了（请求 120s / 换 cookie 15s）：引擎卡住时不能让导出流程永久 pending。

module.exports = function register(ctx) {
  const http = ctx.http;
  const warnOnce = ctx.warnOnce;
  const BASE = ctx.BASE;
  const getHarnessToken = ctx.getHarnessToken;

  // cookie 缓存：值和取到的时刻（10 分钟内复用）
  let engineCookie = '';
  let engineCookieAt = 0;

  function engineHttp(pathAndQuery, opt) {
      const o = opt || {};
      return new Promise(function (resolve) {
        const useCookie = (function () {
          if (engineCookie && Date.now() - engineCookieAt < 10 * 60 * 1000) return engineCookie;
          return '';
        })();
        const run = function (cookie) {
          const u = new URL(BASE + '/' + pathAndQuery);
          const isRpc = !!o.rpc;
          const body = isRpc ? JSON.stringify({ type: 'client-request', rpcId: 'r1', method: pathAndQuery.replace(/^api\//, ''), payload: { args: o.rpc } }) : '';
          const req = http.request({
            protocol: u.protocol, hostname: u.hostname, port: u.port, path: u.pathname + u.search,
            method: o.method || (isRpc ? 'POST' : 'GET'),
            headers: Object.assign({ cookie: cookie }, isRpc ? { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) } : {}),
            timeout: 120000,
          }, function (res) {
            const chunks = [];
            res.on('data', function (c) { chunks.push(c); });
            res.on('end', function () {
              const buf = Buffer.concat(chunks);
              resolve({ status: res.statusCode, buffer: buf, text: buf.toString('utf8') });
            });
          });
          req.on('timeout', function () { try { req.destroy(new Error('timeout')); } catch (e) { if (e) warnOnce('engine-http-timeout', e); } });
          req.on('error', function (e) { resolve({ status: 0, error: String((e && e.message) || e) }); });
          if (isRpc) req.write(body);
          req.end();
        };
        if (useCookie) { run(useCookie); return; }
        // 换 cookie：GET /?token=<t> 必须不跟随重定向，取 set-cookie（与 create-session.mjs 同一配方）
        if (!getHarnessToken()) { resolve({ status: 0, error: '引擎 token 还没拿到（引擎没就绪）' }); return; }
        const u = new URL(BASE + '/');
        const q = http.request({ protocol: u.protocol, hostname: u.hostname, port: u.port, path: '/?token=' + encodeURIComponent(getHarnessToken()), method: 'GET', timeout: 15000 }, function (res) {
          const sc = res.headers['set-cookie'] || [];
          res.on('data', function () { /* 丢弃正文 */ });
          res.on('end', function () {
            const cookie = sc.map(function (c) { return c.split(';')[0]; }).join('; ');
            if (!cookie) { resolve({ status: 0, error: '换不到 cookie（token 失效？）' }); return; }
            engineCookie = cookie; engineCookieAt = Date.now();
            run(cookie);
          });
        });
        q.on('timeout', function () { try { q.destroy(new Error('timeout')); } catch (e) { if (e) warnOnce('engine-http-cookie-timeout', e); } });
        q.on('error', function (e) { resolve({ status: 0, error: '换 cookie 失败：' + String((e && e.message) || e) }); });
        q.end();
      });
    }

  return { engineHttp: engineHttp };
};