// ipc/market.js —— 股市场景的 IPC 通道（42 个）
//
// 只负责「把通道接到 store / 抓取层」；service 实例、常量、日志一律经 ctx 进来，
// ⛔ 不 require('../main')（会循环），⛔ 不在这里 new service（退出清理要拿同一个对象）。
//
// 2026-12-03 收回来的口径（相对旧版 45 个）：
//   ✗ stock:mem:*  4 个 —— 记忆归引擎（一条主会话 + 场景记忆），这里再存一套就是双份真相
//   ✗ stock:chat:* 6 个 —— 同上，会话归引擎
//   ✗ stock:script:run 1 个 —— 让渲染层 spawn Python 跑任意脚本，是一个后门面，不再提供
//   ✓ 其余 34 个保留：自选 / 持仓 / 成交 / 费率 / 报价 / K线 / 板块 / 账户 / 榜单
//   ＋ 8 个模拟盘：账户 / 开户 / 入金 / 出金 / 重置 / 试算 / 下单 / 成交记录
//
// 抓取全部走 ../market-source.js（壳与引擎插件共用一份实现），本文件不再拼 Python 代码。
'use strict';

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const store = ctx.stockStore;
  const source = ctx.marketSource;
  const warnOnce = ctx.warnOnce;
  const klineCacheFresh = ctx.klineCacheFresh;

  // ---- 自选 ----
  ipcMain.handle('stock:watch:set', (e, code, name) => store.setWatch(code, name));
  ipcMain.handle('stock:watch:list', () => store.listWatch());
  ipcMain.handle('stock:watch:remove', (e, code) => store.removeWatch(code));

  // ---- 持仓 ----
  ipcMain.handle('stock:pos:set', (e, code, name, shares, cost) => store.setPosition(code, name, shares, cost));
  ipcMain.handle('stock:pos:list', () => store.listPositions());
  ipcMain.handle('stock:pos:update', (e, code, patch) => store.updatePosition(code, patch));
  ipcMain.handle('stock:pos:remove', (e, code) => store.removePosition(code));

  // ---- 交易 ----
  ipcMain.handle('stock:trade:buy', (e, code, name, shares, price) => store.buyStock(code, name, shares, price));
  ipcMain.handle('stock:trade:sell', (e, code, name, shares, price) => store.sellStock(code, name, shares, price));
  ipcMain.handle('stock:trade:close', (e, code, price) => store.closePosition(code, price));
  ipcMain.handle('stock:trade:list', (e, limit) => store.listTrades(limit));
  ipcMain.handle('stock:trade:stats', () => store.tradeStats());

  // ---- 模拟盘：先取报价再试算/成交（抓取与面板同一个实现）----
  async function simQuote(code) {
    const sym = String(code || '').trim();
    if (!sym) return { error: '代码为空' };
    let quote = null;
    try {
      const r = await source.fetchQuotes([sym]);
      if (r && r.ok) quote = (r.quotes || {})[source.toTencentCode(sym)] || null;
      if (quote) { try { store.cacheQuote(source.toTencentCode(sym), quote); } catch (ex) { warnOnce('market', ex); } }
    } catch (ex) { warnOnce('market', ex); }
    let from = 'live';
    if (!quote) { quote = store.latestQuote(source.toTencentCode(sym)); from = 'cache'; }
    if (!quote) return { error: '取不到 ' + sym + ' 的报价（代码不对 / 停牌 / 接口没响应）' };
    return Object.assign({}, quote, { _from: from });
  }
  ipcMain.handle('stock:sim:account', () => store.simAccount());
  ipcMain.handle('stock:sim:open', (e, initial) => store.simOpen(initial));
  ipcMain.handle('stock:sim:deposit', (e, amount) => store.simTransfer(Math.abs(Number(amount) || 0)));
  ipcMain.handle('stock:sim:withdraw', (e, amount) => store.simTransfer(-Math.abs(Number(amount) || 0)));
  ipcMain.handle('stock:sim:reset', () => store.simReset());
  ipcMain.handle('stock:sim:orders', (e, limit) => store.listSimTrades(limit));
  ipcMain.handle('stock:sim:preview', async (e, order) => {
    const q = await simQuote(order && order.code);
    if (q.error) return { ok: false, error: q.error };
    return store.simCalc(order, q);
  });
  ipcMain.handle('stock:sim:order', async (e, order) => {
    const q = await simQuote(order && order.code);
    if (q.error) return { error: q.error };
    const r = store.simOrder(order, q);
    if (r && r.ok) autoSnapshot();   // 成交后立刻刷新当天快照；不 await，别让下单卡在行情上
    return r;
  });

  // ---- 资产快照：壳自己记，不依赖用户打开哪个面板 ----
  // 为什么放主进程：渲染层只在「持仓」面板打开时才写；用户只开盯盘、或当天没进股市场景，
  // 那天就没有记录点，曲线会缺口。这里壳启动 8 秒后补当天一条，之后每 30 分钟刷新，
  // 下单成功立刻再补一次。同一天只有一行（主键是 ts=日期），值取最后一次。
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function snapDay() {
    const d = new Date();
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  }
  function dayOfTs(ts) {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return String(ts || '').slice(0, 10);
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  }
  async function autoSnapshot() {
    try {
      const acct = store.simAccount();
      if (!acct || !acct.opened) return null;
      const positions = store.listPositions();
      let mkt = 0;
      let day = 0;
      if (positions.length) {
        const r = await source.fetchQuotes(positions.map((p) => p.code));
        const q = (r && r.quotes) || {};
        const today = snapDay();
        positions.forEach((p) => {
          const x = q[source.toTencentCode(p.code)] || {};
          const price = Number(x.price) || Number(p.cost) || 0;
          mkt += price * Number(p.shares);
          // 当天新买的按成本算当日盈亏；隔夜仓按昨收
          const base = dayOfTs(p.opened_at) === today ? Number(p.cost) : price - Number(x.chg);
          day += (price - base) * Number(p.shares);
        });
      }
      const total = acct.cash + mkt;
      const dayPct = total - day > 0 ? day / (total - day) * 100 : 0;
      return store.addAssetSnapshot({
        ts: snapDay(), cash: acct.cash, mkt_value: mkt, total: r2(total), day_pnl: r2(day), day_pct: r2(dayPct),
      });
    } catch (ex) {
      warnOnce('market', ex);
      return null;
    }
  }

  // ---- 开机回填：关机期间缺的交易日，用当天真实收盘价重建资产 ----
  // 用户关机不等于行情停：历史收盘价客观存在。这里按「当前持仓/现金 → 倒推某天收盘时点」
  // 补出缺的日子，曲线就不会缺一段，也不会把价格冻在关机那天。
  // 需要:成交记录(可倒推股数与现金) + 出入金流水(sim_cash_log) + 每只票的历史日K。
  const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
  async function backfillSnapshots() {
    try {
      const acct = store.simAccount();
      if (!acct || !acct.opened) return { filled: 0 };
      const openDay = dayOfTs(acct.openedAt);
      const today = snapDay();
      if (openDay >= today) return { filled: 0 };   // 今天才开户：没有要补的日子，别白抓一次日历
      const cal = await source.fetchKline('000001.SH', 'day', 600);   // 上证日K = 交易日历
      const days = ((cal && cal.kline) || []).map((b) => String(b[0]).slice(0, 10))
        .filter((d) => d >= openDay && d < today);
      if (!days.length) return { filled: 0 };
      const had = new Set(store.listAssetSnapshots(400).map((s) => String(s.ts).slice(0, 10)));
      const missing = days.filter((d) => !had.has(d));
      if (!missing.length) return { filled: 0 };

      const trades = store.listSimTrades(2000).slice().reverse();
      const logs = (typeof store.listCashLog === 'function' ? store.listCashLog(2000) : []).slice().reverse();
      const posNow = {};
      store.listPositions().forEach((p) => { posNow[p.code] = Number(p.shares) || 0; });
      const codes = Array.from(new Set(trades.map((t) => t.code).concat(Object.keys(posNow))));
      const closes = {};
      for (const code of codes) {
        try {
          const k = await source.fetchKline(code, 'day', 600);
          const m = {};
          ((k && k.kline) || []).forEach((b) => { m[String(b[0]).slice(0, 10)] = Number(b[2]) || 0; });
          closes[code] = m;
        } catch (ex) { closes[code] = {}; }
      }
      // 某天收盘价：取 ≤ 当天的最近一个收盘（停牌/长假不掉 0）
      const closeOn = (code, d) => {
        const m = closes[code] || {};
        let px = 0;
        Object.keys(m).forEach((k) => { if (k <= d && m[k] > 0) px = m[k]; });
        return px;
      };
      // 起点：缺的第一天之前最后一个快照；没有就用开户本金
      const before = store.listAssetSnapshots(400)
        .filter((s) => String(s.ts).slice(0, 10) < missing[0])
        .sort((a, b) => (String(a.ts) < String(b.ts) ? -1 : 1));
      let prevTotal = before.length ? Number(before[before.length - 1].total) : Number(acct.initial);
      let filled = 0;
      for (const d of missing) {
        // 1) 从当前现金/持仓倒推：把这天之后发生的成交和出入金全部撤掉
        let cash = Number(acct.cash) || 0;
        const sh = Object.assign({}, posNow);
        trades.forEach((t) => {
          if (dayOfTs(t.created_at) <= d) return;
          const q = Number(t.shares) || 0;
          if (t.side === 'buy') {
            cash += (Number(t.amount) || 0) + (Number(t.fee) || 0);
            sh[t.code] = (sh[t.code] || 0) - q;
          } else {
            cash -= (Number(t.amount) || 0) - (Number(t.fee) || 0);
            sh[t.code] = (sh[t.code] || 0) + q;
          }
        });
        logs.forEach((l) => { if (dayOfTs(l.ts) > d) cash -= Number(l.delta) || 0; });
        // 2) 市值按当天收盘价
        let mkt = 0;
        Object.keys(sh).forEach((code) => {
          const q = sh[code];
          if (q > 1e-9) mkt += q * closeOn(code, d);
        });
        cash = r2(cash); mkt = r2(mkt);
        const total = r2(cash + mkt);
        const pnl = r2(total - prevTotal);
        const pct = prevTotal > 0 ? r2(pnl / prevTotal * 100) : 0;
        store.addAssetSnapshot({
          ts: d, cash, mkt_value: mkt, total, day_pnl: pnl, day_pct: pct,
          payload: { backfill: true, basis: 'close' },
        });
        prevTotal = total;
        filled++;
      }
      try { console.info('[stock] 回填 ' + filled + ' 天快照（按收盘价）'); } catch (ex) { warnOnce('market', ex); }
      return { filled };
    } catch (ex) {
      warnOnce('market', ex);
      return { filled: 0 };
    }
  }

  // ---- 回看：假设 N 天前按当天收盘价买入这只票，一路拿到今天，到底赚没赚 ----
  // 只算不改账户：给「几个月的数据够不够判断」用，不碰现金、不写成交。
  ipcMain.handle('stock:sim:replay', async (e, code, amount, days) => {
    const sym = String(code || '').trim();
    if (!sym) return { error: '代码为空' };
    const amt = Math.max(1000, Number(amount) || 50000);
    const n = Math.min(1200, Math.max(20, Number(days) || 90));
    let bars = [];
    try {
      const k = await source.fetchKline(sym, 'day', n + 40);
      bars = ((k && k.kline) || []).filter((b) => Number(b[2]) > 0);
    } catch (ex) { warnOnce('market', ex); }
    if (bars.length < 3) return { error: '取不到 ' + sym + ' 的日K' };
    // 1) 起点 = 想要的 N 天前那根（不够就给最早一根）
    const start = bars[Math.max(0, bars.length - n)];
    const startDay = String(start[0]).slice(0, 10);
    const px = Number(start[2]);
    const rule = store.lotOf(sym);
    const feeOf = (side, a) => Number(store.calcFees(side, a).total) || 0;
    // 2) 整手买：一手成本 = 价 × 手数 + 买入费
    const unit = px * rule.lot + feeOf('buy', px * rule.lot);
    const qty = Math.floor(amt / unit) * rule.lot;
    if (!qty) return { error: '这笔钱连一手（' + rule.lot + ' 股）都买不到' };
    const buyAmt = r2(px * qty);
    const buyFee = feeOf('buy', buyAmt);
    const cash = r2(amt - buyAmt - buyFee);
    // 3) 每天按收盘价估值
    const series = [];
    bars.forEach((b) => {
      const d = String(b[0]).slice(0, 10);
      if (d < startDay) return;
      series.push({ d: d, total: r2(cash + qty * Number(b[2])) });
    });
    if (!series.length) return { error: '区间内没有收盘价' };
    const last = series[series.length - 1];
    const pnl = r2(last.total - amt);
    const pct = r2(pnl / amt * 100);
    // 4) 同期上证
    let idxPct = null;
    let bench = [];
    try {
      const ik = await source.fetchKline('000001.SH', 'day', n + 40);
      bench = ((ik && ik.kline) || []).filter((b) => Number(b[2]) > 0)
        .map((b) => ({ d: String(b[0]).slice(0, 10), c: Number(b[2]) }));
      let b0 = null, b1 = null;
      bench.forEach((b) => { if (b.d <= startDay) b0 = b; if (b.d <= last.d) b1 = b; });
      if (b0 && b1 && b0.c > 0) idxPct = r2((b1.c / b0.c - 1) * 100);
    } catch (ex) { warnOnce('market', ex); }
    return {
      ok: true, code: sym, days: series.length, startDay: startDay, startPrice: px,
      lot: rule.lot, qty: qty, amount: amt, cost: r2(buyAmt + buyFee),
      pnl: pnl, pct: pct, idxPct: idxPct, series: series,
      bench: bench.filter((b) => b.d >= startDay),
    };
  });

  // ---- 费率 ----
  ipcMain.handle('stock:fee:get', () => store.getFeeConfig());
  ipcMain.handle('stock:fee:set', (e, patch) => store.setFeeConfig(patch));

  // ---- 报价缓存（渲染层算出来的快照也能回写）----
  ipcMain.handle('stock:quote:cache', (e, code, payload) => store.cacheQuote(code, payload));
  ipcMain.handle('stock:quote:latest', (e, code) => store.latestQuote(code));

  // ---- 实时报价：抓 → 缓存 → 返回（按腾讯符号 keyed，与旧版一致）----
  ipcMain.handle('stock:quote:realtime', async (e, codes) => {
    const r = await source.fetchQuotes(codes);
    if (r.ok) {
      Object.keys(r.quotes).forEach((sym) => {
        try { store.cacheQuote(sym, r.quotes[sym]); } catch (ex) { warnOnce('market', ex); }
      });
    }
    return r;
  });

  // ---- K线缓存 ----
  ipcMain.handle('stock:kline:cache', (e, code, period, payload) => store.cacheKline(code, period, payload));
  ipcMain.handle('stock:kline:latest', (e, code, period) => store.latestKline(code, period));

  // ---- K线历史：先看当日缓存，不新鲜再回源 ----
  ipcMain.handle('stock:kline:history', async (e, code, period, count, force) => {
    const sym = String(code || '').trim();
    if (!sym) return { ok: false, err: 'empty code' };
    const per = ['day', 'week', 'month'].includes(period) ? period : 'day';
    // 1) 缓存命中：分时只在当天有效，force 时强制回源
    const cached = store.latestKline(sym, per);
    if (!force && cached && klineCacheFresh(cached)) return cached;
    // 2) 回源
    const data = await source.fetchKline(sym, per, count);
    if (data && data.ok && data.kline && data.kline.length) {
      try { store.cacheKline(sym, per, data); } catch (ex) { warnOnce('market', ex); }
    }
    return data;
  });

  // ---- K线批量（选股打分用）：只要日线，缓存要够长且新鲜 ----
  ipcMain.handle('stock:kline:batch', async (e, codes, count) => {
    const list = (Array.isArray(codes) ? codes : []).filter((c) => typeof c === 'string' && /^[\w.\-]+$/.test(c)).slice(0, 24);
    if (!list.length) return { ok: false, data: {} };
    const cnt = Math.max(30, Math.min(180, Number(count) || 120));
    const out = {};
    const need = [];
    // 1) 缓存够 40 根且是当日才算命中（否则均线/60 日位置全是旧的）
    list.forEach((code) => {
      const cached = store.latestKline(code, 'day');
      if (cached && cached.kline && cached.kline.length >= 40 && klineCacheFresh(cached)) out[code] = cached.kline;
      else need.push(code);
    });
    if (!need.length) return { ok: true, data: out, fromCache: true };
    // 2) 回源：一次 6 只，别把上游打爆
    for (let i = 0; i < need.length; i += 6) {
      const batch = need.slice(i, i + 6);
      const got = await Promise.all(batch.map((code) => source.fetchKline(code, 'day', cnt)));
      got.forEach((r, k) => {
        const code = batch[k];
        if (r && r.ok && r.kline && r.kline.length) {
          out[code] = r.kline;
          try { store.cacheKline(code, 'day', { ok: true, code: r.code, kline: r.kline, minute: [], date: '' }); } catch (ex) { warnOnce('market', ex); }
        }
      });
    }
    return { ok: true, data: out };
  });

  // ---- 板块每日快照 ----
  ipcMain.handle('stock:sector:daily:set', (e, market, date, snapshots) => {
    // snapshots = { sectorId: { avg, up, down, quotes } }
    if (!snapshots || typeof snapshots !== 'object') return { ok: false };
    Object.keys(snapshots).forEach((sid) => {
      try { store.cacheSectorDaily(market, date, sid, snapshots[sid]); } catch (ex) { warnOnce('market', ex); }
    });
    return { ok: true, n: Object.keys(snapshots).length };
  });
  ipcMain.handle('stock:sector:daily:get', (e, market, date) => store.getSectorDaily(market, date));
  ipcMain.handle('stock:sector:daily:history', (e, market, sectorId, limit) => store.listSectorDaily(market, sectorId, limit));

  // ---- 账户 ----
  ipcMain.handle('stock:acct:init', (e, amount) => store.initCash(amount));
  ipcMain.handle('stock:acct:cash', () => store.getCash());
  ipcMain.handle('stock:acct:account', () => store.getAccount());
  ipcMain.handle('stock:acct:set-total', (e, amount) => store.setTotalAsset(amount));
  ipcMain.handle('stock:acct:set-cash', (e, amount) => store.setCash(amount));
  ipcMain.handle('stock:acct:adjust', (e, delta) => store.adjustCash(delta));
  ipcMain.handle('stock:acct:snapshot', (e, snap) => store.addAssetSnapshot(snap));
  ipcMain.handle('stock:acct:snapshots', (e, limit) => store.listAssetSnapshots(limit));

  // ---- 全市场榜单：抓不到就用缓存（12 小时内的）----
  ipcMain.handle('stock:market:rank', async (e, opts) => {
    const o = Object.assign({ type: 'down', pages: 2, sort: 'pct' }, opts || {});
    const cacheKey = o.sort === 'r60' ? 'r60' : String(o.type || 'down');
    const data = await source.fetchRank(o);
    if (data && data.ok && data.list && data.list.length) {
      try { store.cacheRank(cacheKey, { list: data.list, ts: data.ts }); } catch (ex) { warnOnce('market', ex); }
      return data;
    }
    const cached = store.latestRank(cacheKey);
    if (cached && cached.list && cached.list.length) {
      return Object.assign({ ok: true, fromCache: true }, cached);
    }
    return data;
  });
  ipcMain.handle('stock:market:rankCached', (e, type) => store.latestRank(type));

  // ---- 每天自动记一条资产快照（见 autoSnapshot）：启动先回填缺的交易日 + 补当天，之后半小时刷新 ----
  setTimeout(() => {
    backfillSnapshots().then(() => autoSnapshot()).catch(() => autoSnapshot());
  }, 8000);
  setInterval(() => { autoSnapshot(); }, 30 * 60 * 1000);
};
