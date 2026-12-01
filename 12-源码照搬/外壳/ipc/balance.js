// ipc/balance.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 8）
//
// 右上角余额条：DeepSeek 平台余额（API 密钥只留在主进程，渲染层永远拿不到明文）。
// 数据源优先级：① 「余额显示」插件（引擎侧 GET /plugins/deepseek-balance/balance）
//               ② 插件未加载/不可用时回退主进程直连 https://api.deepseek.com/user/balance
// 点击余额打开 https://platform.deepseek.com/usage
//
// 搬出的 3 个通道：balance:get / balance:refresh / balance:open
// 组装层从这里拿 { startPoll } 挂到启动流程（原 startBalancePoll()）。
//
// ⚠ lastBalance / balanceTimer / balanceVia 三个可变状态跟着搬走，外面不再持有——
//   面板只经通道读，启动只调 startPoll()，没有第二个读者。

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const path = ctx.path;
  const fs = ctx.fs;
  const http = ctx.http;
  const shell = ctx.shell;
  const warnOnce = ctx.warnOnce;
  const broadcast = ctx.broadcast;
  const DSH_HOME = ctx.DSH_HOME;
  const DSH_DATA_DIR = ctx.DSH_DATA_DIR;

  const BALANCE_URL = 'https://api.deepseek.com/user/balance';
  const BALANCE_PLUGIN_URL = ctx.BASE + '/plugins/deepseek-balance/balance';
  const BALANCE_PAGE = 'https://platform.deepseek.com/usage';
  const BALANCE_INTERVAL = 10000;   // 每 10 秒刷新一次
  let balanceTimer = null;
  let lastBalance = null;
  let balanceVia = '';              // 最近一次取数来源：plugin / direct

  // 首选：走「余额显示」插件；插件未加载时返回 null（由调用方回退直连）
  function fetchBalanceViaPlugin() {
    return new Promise(function (resolve) {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      const req = http.get(BALANCE_PLUGIN_URL, { timeout: 8000 }, function (res) {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', function (d) { data += d; });
        res.on('end', function () {
          try {
            const j = JSON.parse(data || '{}');
            if (j && j.ok) {
              return finish({
                ok: true, ts: j.ts || Date.now(), isAvailable: !!j.isAvailable,
                currency: j.currency || 'CNY', total: j.total,
                granted: j.granted, toppedUp: j.toppedUp
              });
            }
          } catch (e) { warnOnce("main", e) }
          finish(null);   // 插件返回失败 → 交给直连路径
        });
      });
      req.on('timeout', function () { req.destroy(); finish(null); });
      req.on('error', function () { finish(null); });
    });
  }

  // 解析 DeepSeek 密钥：按「引擎真正的 home」顺序找 .credentials.yaml 的 refs.DEEPSEEK_API_KEY，最后看环境变量
  // 2026-11-12 修（用户报「右上角余额显示不出来，只显示 ¥ --」）：
  //   启动.vbs 用 DSH_CUSTOMER_HOME 把 home 指到「引擎数据\.dsh」，而这里从前只读 DSH_DATA_DIR（引擎\.dsh）——
  //   那个目录在本机根本不存在 ⇒ 取不到密钥 ⇒ 余额一直停在「未配置 DEEPSEEK_API_KEY」的失败态。
  const CRED_FILES = [path.join(DSH_HOME, '.credentials.yaml'), path.join(DSH_DATA_DIR, '.credentials.yaml')];
  function readDeepseekKey() {
    for (const cred of CRED_FILES) {
      try {
        if (!fs.existsSync(cred)) continue;
        const m = fs.readFileSync(cred, 'utf8').match(/DEEPSEEK_API_KEY:\s*(\S+)/);
        const k = m && m[1] ? m[1].replace(/^["']|["']$/g, '') : '';
        if (k) return k;
      } catch (e) { warnOnce("main", e) }
    }
    return process.env.DEEPSEEK_API_KEY || '';
  }

  async function fetchDeepseekBalance() {
    // ① 优先「余额显示」插件（引擎侧实现，插件未加载时静默回退）
    try {
      const viaPlugin = await fetchBalanceViaPlugin();
      if (viaPlugin) { balanceVia = 'plugin'; return viaPlugin; }
    } catch (e) { warnOnce("main", e) }
    balanceVia = 'direct';

    const key = readDeepseekKey();
    if (!key) return { ok: false, err: '未配置 DEEPSEEK_API_KEY（已查 ' + CRED_FILES.join(' / ') + ' 与环境变量）', ts: Date.now() };
    const ctl = new AbortController();
    const to = setTimeout(() => { try { ctl.abort(); } catch (e) { warnOnce("main", e) } }, 15000);
    try {
      const res = await fetch(BALANCE_URL, {
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
        signal: ctl.signal
      });
      clearTimeout(to);
      if (!res.ok) return { ok: false, err: 'HTTP ' + res.status, ts: Date.now() };
      const j = await res.json();
      const list = Array.isArray(j && j.balance_infos) ? j.balance_infos : [];
      const info = list.find(function (x) { return x && x.currency === 'CNY'; }) || list[0];
      if (!info) return { ok: false, err: '响应无余额信息', ts: Date.now() };
      return {
        ok: true, ts: Date.now(), isAvailable: !!(j && j.is_available),
        currency: info.currency || 'CNY',
        total: info.total_balance, granted: info.granted_balance, toppedUp: info.topped_up_balance
      };
    } catch (ex) {
      clearTimeout(to);
      const msg = (ex && ex.name === 'AbortError') ? '请求超时' : (ex && ex.message || String(ex));
      return { ok: false, err: msg, ts: Date.now() };
    }
  }

  function pushBalance(v) {
    lastBalance = v;
    try {
      // 余额要发全部窗口：分离出去的场景窗口也显示余额条
      try { broadcast('balance:update', v); } catch (e) { warnOnce("main", e) }
    } catch (e) { warnOnce("main", e) }
    return v;
  }

  function startBalancePoll() {
    if (balanceTimer) clearInterval(balanceTimer);
    const tick = async function () { pushBalance(await fetchDeepseekBalance()); };
    tick();
    balanceTimer = setInterval(tick, BALANCE_INTERVAL);
  }

  ipcMain.handle('balance:get', async () => lastBalance || await fetchDeepseekBalance());
  ipcMain.handle('balance:refresh', async () => pushBalance(await fetchDeepseekBalance()));
  ipcMain.handle('balance:open', () => {
    try { shell.openExternal(BALANCE_PAGE); } catch (e) { warnOnce("main", e) }
    return true;
  });

  return { startPoll: startBalancePoll };
};
