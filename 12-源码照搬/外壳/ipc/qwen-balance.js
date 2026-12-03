// ipc/qwen-balance.js —— 千问 AI 平台余额（2026-12-03）
//
// 不依赖本机 qianwen CLI：复用工作台内嵌控制台的登录态（persist:webai-qwen-console），
// 在隐藏的千问控制台页面上下文里直连 OpenAPI（浏览器原生携带 Cookie / Origin / Referer）：
//   ① LoadHumanInfo → SellerInfoDto.Nbid
//   ② GetBillingAccountAvailableAmount → AvailableAmount / Currency
// 登录态过期返回 NEED_LOGIN；不把 Cookie / token 交给渲染层，面板只拿金额。
//
// 通道：qwen:balance（参数 force；成功缓存 60 秒，失败缓存 30 秒）

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const session = ctx.session;
  const warnOnce = ctx.warnOnce;
  // 主进程 net.fetch / session.fetch 都会拦 Origin/Referer（ERR_BLOCKED_BY_CLIENT），
  // 千问网关又会因此回 SystemError。这里不伪造请求，而是开一个隐藏的千问控制台窗口，
  // 让它用自己的页面上下文发 fetch：Cookie、Origin、Referer、UA 全是浏览器原生的，
  // 同时仍然复用 persist:webai-qwen-console 的登录态，不装 CLI、不把 Cookie 交给渲染层。
  const { BrowserWindow, app } = require('electron');
  // 排障诊断默认关闭：只有显式设 DSH_QWEN_DIAG=<文件路径> 才写，不在代码里写死本机路径。
  const fs = require('fs');
  const DIAG = String(process.env.DSH_QWEN_DIAG || '').trim();
  function diag(tag, obj) {
    if (!DIAG) return;
    try { fs.appendFileSync(DIAG, JSON.stringify(Object.assign({ t: Date.now(), tag: tag }, obj)) + '\n'); } catch (e) { /* 可静默：诊断写不了不影响余额查询 */ }
  }

  const PARTITION = 'persist:webai-qwen-console';
  const HOME = 'https://platform-home.qianwenai.com';
  const REGION = 'cn-beijing';
  const OK_TTL = 60000;
  const ERR_TTL = 30000;
  const TIMEOUT = 12000;

  let ses = null;
  let cache = null;
  let cacheAt = 0;
  let inflight = null;

  function getSession() {
    if (!ses) ses = session.fromPartition(PARTITION);
    return ses;
  }

  const PAGE_URL = 'https://platform.qianwenai.com/home/billing/overview';
  const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const PAGE_TIMEOUT = 20000;
  let pageWin = null;
  let pageReady = null;

  function closePage() {
    if (pageWin && !pageWin.isDestroyed()) {
      try { pageWin.destroy(); } catch (e) { /* 关闭失败不阻断退出 */ }
    }
    pageWin = null;
    pageReady = null;
  }

  // 隐藏窗口不能把应用卡在「主窗口已关闭但进程不退」的状态：
  // 1. 挂到当前主窗口下面，主窗口关闭时子窗口随之关闭；
  // 2. 应用退出前再做一次兜底销毁。
  if (app && typeof app.on === 'function') app.on('before-quit', closePage);

  function ensurePage() {
    if (pageReady) return pageReady;
    if (pageWin && !pageWin.isDestroyed()) closePage();
    const parent = BrowserWindow.getAllWindows().find(function (w) {
      return w !== pageWin && !w.isDestroyed();
    });
    pageWin = new BrowserWindow({
      show: false,
      skipTaskbar: true,
      parent: parent || undefined,
      webPreferences: {
        partition: PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    try { pageWin.webContents.setUserAgent(CHROME_UA); } catch (e) { /* ignore */ }
    pageWin.on('closed', function () { pageWin = null; pageReady = null; });
    pageReady = new Promise(function (resolve, reject) {
      let settled = false;
      const timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        closePage();
        reject(new Error('千问控制台页面加载超时'));
      }, PAGE_TIMEOUT);
      function done(err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) { closePage(); reject(err); } else { resolve(); }
      }
      pageWin.webContents.once('did-finish-load', function () { done(null); });
      pageWin.webContents.once('did-fail-load', function (_e, code, desc) {
        done(new Error('千问控制台页面加载失败: ' + code + ' ' + desc));
      });
      pageWin.loadURL(PAGE_URL).catch(function (e) { done(e); });
    });
    return pageReady;
  }

  function numOrNull(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function formBody(token, product, action, params) {
    const fields = {
      product: product,
      action: action,
      sec_token: token || '',
      region: REGION
    };
    // 控制台前端只在 params != null 时才带这个字段（shared.js 的 nL 同源）。
    // LoadHumanInfo 必须不带 params；塞一个 "{}" 会被网关判成参数不合法，返回 SystemError。
    if (params !== undefined) fields.params = JSON.stringify(params);
    return new URLSearchParams(fields).toString();
  }

  async function fetchJson(url, options) {
    const opt = options || {};
    await ensurePage();
    if (!pageWin || pageWin.isDestroyed()) throw new Error('千问控制台窗口已关闭');
    const init = {
      method: opt.method || 'GET',
      headers: opt.headers || {},
      credentials: 'include',
      cache: 'no-store'
    };
    if (opt.body != null) init.body = String(opt.body);
    const script = '(async()=>{try{'
      + 'const r=await fetch(' + JSON.stringify(url) + ',' + JSON.stringify(init) + ');'
      + 'const t=await r.text();'
      + 'return {status:r.status,ok:r.ok,text:t};'
      + '}catch(e){return {error:String((e&&e.message)||e)};}})()';
    const out = await Promise.race([
      pageWin.webContents.executeJavaScript(script, true),
      new Promise(function (_resolve, reject) { setTimeout(function () { reject(new Error('千问接口超时')); }, TIMEOUT); })
    ]);
    if (!out || out.error) throw new Error((out && out.error) || '千问页面返回空');
    let json = null;
    try { json = JSON.parse(out.text || '{}'); } catch (e) { json = null; }
    return {
      res: { ok: !!out.ok, status: out.status },
      json: json,
      text: out.text
    };
  }

  // 页面初始化时从同一登录态拿 sec_token；拿不到也继续，让 LoadHumanInfo 报未登录
  async function readSecToken() {
    const r = await fetchJson(HOME + '/tool/user/info.json', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'include'
    });
    const j = r.json || {};
    diag('sec', {
      status: r.res.status, ok: r.res.ok,
      successResponse: j.successResponse, code: j.code,
      hasData: !!(j.data), hasToken: !!(j.data && j.data.secToken),
      tokenLen: (j.data && j.data.secToken) ? String(j.data.secToken).length : 0
    });
    // 千问控制台自己的读取方式（console-home/shared.js 同源）：
    //   successResponse=true + data.secToken；旧接口偶尔回 code='200'，两种都认。
    // 2026-12-03 修：只认 code='200' 会把成功响应当空 token ⇒ 后续接口拿空 sec_token
    //   返回 SystemError（一串 32 位 traceId），面板只能显示「接口异常」。
    if (!r.res.ok) return '';
    const token = j.data && j.data.secToken;
    if ((j.successResponse === true || j.code === '200') && token != null && String(token) !== '') {
      return String(token);
    }
    return '';
  }

  async function callApi(token, product, action, params) {
    // Electron 主进程 fetch 会拦 Origin/Referer（ERR_BLOCKED_BY_CLIENT），接口本身不要求。
    const r = await fetchJson(
      HOME + '/data/api.json?product=' + encodeURIComponent(product) + '&action=' + encodeURIComponent(action),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json'
        },
        body: formBody(token, product, action, params),
        credentials: 'include'
      }
    );
    const j = r.json || {};
    diag('api', {
      action: action, status: r.res.status, ok: r.res.ok,
      successResponse: j.successResponse, code: j.code,
      message: (j.message || j.errorMsg || '').toString().slice(0, 120),
      hasData: !!(j.data)
    });
    if (!r.res.ok) {
      return { ok: false, code: 'HTTP_' + r.res.status, err: '千问接口 HTTP ' + r.res.status };
    }
    if (j.successResponse !== true && j.code !== '200') {
      return { ok: false, code: j.code || 'API_ERROR', err: j.message || j.errorMsg || '千问接口返回异常' };
    }
    return { ok: true, data: j.data || {} };
  }

  function loginError(r) {
    const code = String((r && r.code) || '');
    if (code === 'ConsoleNeedLogin' || /login/i.test(code)) {
      return { ok: false, code: 'NEED_LOGIN', err: '千问控制台未登录或登录已过期，先在「控制台」登录一次', ts: Date.now() };
    }
    return { ok: false, code: code || 'QWEN_ERROR', err: (r && r.err) || '千问余额读取失败', ts: Date.now() };
  }

  async function fetchQwenBalance() {
    if (!session || typeof session.fromPartition !== 'function') {
      return { ok: false, code: 'NO_SESSION', err: '主进程没有 Electron session，无法读取千问登录态', ts: Date.now() };
    }

    const token = await readSecToken();
    try {
      const list = await getSession().cookies.get({});
      diag('cookies', { count: list.length, keys: list.map(function (c) { return c.domain + '|' + c.name; }).slice(0, 30) });
    } catch (e) { diag('cookies', { error: (e && e.message) || String(e) }); }
    const human = await callApi(token, 'ea-service', 'LoadHumanInfo', undefined);
    diag('human', { ok: human.ok, code: human.code, tokenLen: token.length });
    if (!human.ok) return loginError(human);

    const nbid = human.data && human.data.Data && human.data.Data.SellerInfoDto && human.data.Data.SellerInfoDto.Nbid;
    diag('nbid', { hasNbid: !!nbid, dataKeys: human.data && human.data.Data ? Object.keys(human.data.Data || {}).slice(0, 10) : [] });
    if (!nbid) {
      return { ok: false, code: 'NO_NBID', err: '千问未返回账户 Nbid，可能未开通或登录态不完整', ts: Date.now() };
    }

    const bal = await callApi(token, 'BssOpenAPI-V3', 'GetBillingAccountAvailableAmount', { Nbid: nbid });
    if (!bal.ok) return loginError(bal);

    const d = bal.data || {};
    const amount = numOrNull(d.AvailableAmount);
    diag('balance', {
      availableAmount: d.AvailableAmount,
      currency: d.Currency,
      totalCashAmount: d.TotalCashAmount,
      creditAmount: d.CreditAmount,
      currentUnclearAmount: d.CurrentUnclearAmount
    });
    return {
      ok: true,
      ts: Date.now(),
      availableAmount: amount == null ? 0 : amount,
      currency: d.Currency || 'CNY',
      totalCashAmount: numOrNull(d.TotalCashAmount),
      creditAmount: numOrNull(d.CreditAmount),
      creditRefundAmount: numOrNull(d.CreditRefundAmount),
      currentUnclearAmount: numOrNull(d.CurrentUnclearAmount),
      historyUnclearAmount: numOrNull(d.HistoryUnclearAmount)
    };
  }

  async function getQwenBalance(force) {
    const age = Date.now() - cacheAt;
    if (!force && cache && age < (cache.ok ? OK_TTL : ERR_TTL)) return cache;
    if (inflight) return inflight;

    inflight = fetchQwenBalance().then(function (v) {
      cache = v;
      cacheAt = Date.now();
      return v;
    }).catch(function (e) {
      warnOnce("main", e);
      const v = { ok: false, code: 'NETWORK', err: (e && e.message) || String(e), ts: Date.now() };
      cache = v;
      cacheAt = Date.now();
      return v;
    }).then(function (v) {
      inflight = null;
      return v;
    });
    return inflight;
  }

  ipcMain.handle('qwen:balance', async function (_e, force) {
    return getQwenBalance(force === true);
  });

  // 启动预热：只跑一次，把首屏余额拿到缓存里；失败也不会弹窗，面板仍按状态显示。
  setTimeout(function () { try { getQwenBalance(true); } catch (e) { warnOnce('main', e); } }, 3000);

  return { get: getQwenBalance };
};
