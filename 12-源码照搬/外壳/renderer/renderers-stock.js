// 渲染分区 · stock（2026-12-03 · 股市场景）
//
// 本组面板：st-watch（自选盯盘） · st-kline（K线） · st-pos（持仓与盈亏）
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function / var —— ⟳ 会带时间戳重复加载本文件，const/let 重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + el 等 helper），本文件在其后。
//
// 口径：数字全部来自主进程（market-source.js 抓、market.db 存），面板只负责摆。
//   ⛔ 不在渲染层自己算成本 / 盈亏 —— 否则面板和 AI 会各说一套。
/* global el, renderers, wbWarn */

// 面板间联动：盯盘表点一行 → K线跟着换票（同一场景内，不落盘）
var ST_SEL = { code: '', name: '' };
var ST_SUBS = [];
function stOnSelect(fn) { ST_SUBS.push(fn); }
function stSelect(code, name) {
  ST_SEL.code = String(code || '');
  ST_SEL.name = String(name || '');
  ST_SUBS.forEach(function (f) { try { f(); } catch (e) { wbWarn(e) } });
}
// 成交之后：持仓面板立刻重画，不用等 20 秒轮询
var ST_TRADE_SUBS = [];
function stOnTrade(fn) { ST_TRADE_SUBS.push(fn); }
function stAfterTrade(fill) {
  ST_TRADE_SUBS.forEach(function (f) { try { f(fill); } catch (e) { wbWarn(e) } });
}

// 行情接口：老宿主没重启时 app.stock 不存在，要说人话而不是白屏
function stApi() {
  var S = window.app && window.app.stock;
  // market 也必须有：榜单是这次新增的接口，旧进程只有 watch 没有 market
  if (!S || !S.watch || !S.market) return null;
  return S;
}
function stNeed(body, msg) {
  body.appendChild(el('div', 'st-hint', msg));
}

var stNum = function (v) { var n = Number(v); return isFinite(n) ? n : 0; };
var st2 = function (v) { return stNum(v).toFixed(2); };
var stSign = function (v) { var n = stNum(v); return (n > 0 ? '+' : '') + n.toFixed(2); };
var stPct = function (v) { var n = stNum(v); return (n > 0 ? '+' : '') + n.toFixed(2) + '%'; };
var stMoney = function (v) {
  var n = stNum(v);
  if (Math.abs(n) >= 1e8) return (n / 1e8).toFixed(2) + '亿';
  if (Math.abs(n) >= 1e4) return (n / 1e4).toFixed(2) + '万';
  return n.toFixed(0);
};
var stCls = function (v) { var n = stNum(v); return n > 0 ? 'up' : (n < 0 ? 'down' : 'flat'); };
function stToast(msg, bad) {
  try { if (window.__tbsToast) window.__tbsToast(msg, !!bad, bad ? 9000 : 4000); } catch (e) { wbWarn(e) }
}

// 报价按腾讯符号 keyed（sh600519 / sz000001 / hk00700 / usAAPL），这里把用户写法统一过去
function stSym(code) {
  var t = String(code || '').trim().toUpperCase();
  if (!t) return '';
  if (t.endsWith('.SH')) return 'sh' + t.slice(0, -3);
  if (t.endsWith('.SZ')) return 'sz' + t.slice(0, -3);
  if (t.endsWith('.BJ')) return 'bj' + t.slice(0, -3);
  if (/^\d+$/.test(t)) {
    var h = t[0];
    if (h === '6' || h === '9') return 'sh' + t;
    if (h === '4' || h === '8') return 'bj' + t;
    return 'sz' + t;
  }
  if (/^(SH|SZ|BJ|HK)\d+/.test(t)) return t.toLowerCase();
  return 'us' + t;
}
// 用户输入 → 落库的规范代码（保存时用，展示仍用他输入的那版）
function stCode(code) {
  var t = String(code || '').trim().toUpperCase();
  if (!t) return '';
  if (/^(SH|SZ|BJ)\d{6}$/.test(t)) return t.slice(2) + '.' + t.slice(0, 2);
  return t;
}

// ─────────────────────────────────────────────────────────── ① 自选盯盘
renderers['st-watch'] = (body) => {
  body.classList.add('st-body');
  var S = stApi();
  if (!S) { body.classList.add('st-empty-wrap'); stNeed(body, '行情接口没接上：宿主是旧进程。重启工作台一次（不用重装）。'); return function () { }; }
  var wrap = el('div', 'st-wrap');
  body.appendChild(wrap);
  var disposed = false;
  var mode = 'self';   // self | up | down | r60 | limit
  var mine = {};       // 已在自选的代码：榜单里画 ✓，不重复加

  // 1) 顶部：视图页签 + 加自选（只在自选页签出现）+ 刷新 + 数据时间
  var bar = el('div', 'st-bar');
  var seg = el('div', 'st-seg');
  var TABS = [['self', '自选'], ['up', '涨幅'], ['down', '跌幅'], ['r60', '60日'], ['limit', '涨停']];
  var TAB_TIP = { self: '我加进来盯的票', up: '今天涨得最多的', down: '今天跌得最多的', r60: '近 60 个交易日涨幅靠前', limit: '今天封在涨停价上的' };
  var tabEls = {};
  TABS.forEach(function (t) {
    var b = el('button', 'st-seg-btn' + (t[0] === 'self' ? ' on' : ''), t[1]);
    b.title = TAB_TIP[t[0]];
    b.addEventListener('click', function () { setMode(t[0]); });
    tabEls[t[0]] = b;
    seg.appendChild(b);
  });
  var inp = el('input', 'st-input');
  inp.type = 'text';
  inp.placeholder = '代码，如 600519 / 000001.SZ / HK00700';
  inp.title = '输入代码后回车或点「加自选」；名称从行情接口自动带出来';
  var addBtn = el('button', 'st-btn', '加自选');
  var refreshBtn = el('button', 'st-btn ghost', '刷新');
  var stamp = el('span', 'st-stamp', '');
  bar.appendChild(seg); bar.appendChild(inp); bar.appendChild(addBtn); bar.appendChild(refreshBtn); bar.appendChild(stamp);
  wrap.appendChild(bar);

  var list = el('div', 'st-table');
  var head = el('div', 'st-tr st-th');
  ['名称', '代码', '现价', '涨跌幅', '成交额', '换手', ''].forEach(function (t) {
    head.appendChild(el('span', 'st-td' + (t === '名称' ? ' name' : ''), t));
  });
  list.appendChild(head);
  var rows = el('div', 'st-rows');
  list.appendChild(rows);
  wrap.appendChild(list);

  function paintEmpty(msg) {
    rows.innerHTML = '';
    rows.appendChild(el('div', 'st-hint', msg));
  }

  // 2) 通用一行：名称 / 代码 / 现价 / 涨跌 / 成交额 / 换手 / 尾格（自选=×，榜单=＋或✓）
  function row(o) {
    var tr = el('div', 'st-tr' + (ST_SEL.code === o.code ? ' sel' : ''));
    tr.title = '点一下：右侧 K 线切到这只票';
    tr.appendChild(el('span', 'st-td name', o.name || o.code));
    tr.appendChild(el('span', 'st-td mono', o.code));
    tr.appendChild(el('span', 'st-td num ' + stCls(o.pct), o.price != null ? st2(o.price) : '--'));
    tr.appendChild(el('span', 'st-td num ' + stCls(o.pct), o.pct != null ? stPct(o.pct) : '--'));
    tr.appendChild(el('span', 'st-td num dim', o.amount != null ? stMoney(o.amount) : '--'));
    tr.appendChild(el('span', 'st-td num dim', o.turn != null ? st2(o.turn) + '%' : '--'));
    var cell = el('span', 'st-td act');
    if (o.removable) {
      var del = el('button', 'st-x', '×');
      del.title = '从自选里移出（不动持仓）';
      del.addEventListener('click', function (ev) {
        ev.stopPropagation();
        S.watch.remove(o.code).then(function () {
          delete mine[o.code];
          stToast('已移出自选：' + o.code);
          if (mode === 'self') tick();
        });
      });
      cell.appendChild(del);
    } else if (o.inWatch) {
      cell.appendChild(el('span', 'st-x done', '✓'));
    } else {
      var plus = el('button', 'st-x add', '＋');
      plus.title = '加进自选（只是观察名单，不是买入）';
      plus.addEventListener('click', function (ev) {
        ev.stopPropagation();
        S.watch.set(o.code, o.name || o.code).then(function () {
          mine[o.code] = 1;
          cell.innerHTML = '';
          cell.appendChild(el('span', 'st-x done', '✓'));
          stToast('已加自选：' + (o.name || o.code));
        }).catch(function (e) { stToast('加自选失败：' + ((e && e.message) || e), true); });
      });
      cell.appendChild(plus);
    }
    tr.appendChild(cell);
    tr.addEventListener('click', function () { stSelect(o.code, o.name || o.code); });
    return tr;
  }

  function tick() {
    if (disposed || document.hidden) return;
    if (mode === 'self') return tickSelf();
    return tickRank();
  }

  // 3) 自选：批量报价
  function tickSelf() {
    S.watch.list().then(function (items) {
      if (disposed || mode !== 'self') return;
      var listArr = Array.isArray(items) ? items : [];
      mine = {};
      listArr.forEach(function (w) { mine[w.code] = 1; });
      if (!listArr.length) {
        paintEmpty('还没有自选。上面输入代码回车；或切到「涨幅 / 60日 / 涨停」，从榜单里挑一只点「＋」。');
        stamp.textContent = '';
        return;
      }
      var codes = listArr.map(function (x) { return x.code; });
      return S.quote.realtime(codes).then(function (res) {
        if (disposed || mode !== 'self') return;
        rows.innerHTML = '';
        var ts = (res && res.fetchedAt) ? String(res.fetchedAt).replace('T', ' ').slice(0, 19) : '';
        var partial = (res && res.partial) ? String(res.partial) : '';
        var q = (res && res.quotes) || {};
        listArr.forEach(function (w) {
          var x = q[stSym(w.code)] || {};
          rows.appendChild(row({
            code: w.code, name: x.name || w.name || w.code, price: x.price, pct: x.pct,
            amount: x.amount, turn: x.turn, removable: true,
          }));
        });
        // 没选中任何票时，默认选第一只，K线面板才有东西看
        if (!ST_SEL.code && listArr.length) stSelect(listArr[0].code, listArr[0].name || listArr[0].code);
        stamp.textContent = ts ? ('数据 ' + ts.slice(11) + (partial ? ' · 部分失败' : '')) : '';
        if (!res || !res.ok) {
          stamp.textContent = '取价失败，显示的是上次缓存';
          stToast('取价失败：' + ((res && res.err) || '接口无响应'), true);
        }
      });
    }).catch(function (e) {
      paintEmpty('读自选失败：' + ((e && e.message) || e));
    });
  }

  // 4) 榜单：全市场扫描（涨 / 跌 / 60日 / 涨停），点行看K线，＋加自选
  function tickRank() {
    var opt = mode === 'r60'
      ? { sort: 'r60', pages: 2 }
      : { type: (mode === 'down' ? 'down' : 'up'), sort: 'pct', pages: 2 };
    Promise.all([S.market.rank(opt), S.watch.list().catch(function () { return []; })]).then(function (r) {
      if (disposed || mode === 'self') return;
      var res = r[0] || {};
      var arr = Array.isArray(res.list) ? res.list.slice() : [];
      var keep = {};
      (Array.isArray(r[1]) ? r[1] : []).forEach(function (w) { keep[w.code] = 1; });
      if (mode === 'limit') arr = arr.filter(function (x) { return x.atLimit; });
      rows.innerHTML = '';
      if (!arr.length) {
        stamp.textContent = '';
        paintEmpty(mode === 'limit'
          ? '这会儿没有涨停的票（或榜单没取到）。点「刷新」再试。'
          : ('榜单没取到：' + (res.err || '接口无响应') + '（点「刷新」再试）'));
        return;
      }
      arr.slice(0, 60).forEach(function (x) {
        rows.appendChild(row({
          code: x.code, name: x.name, price: x.price, pct: x.pct,
          amount: x.amount, turn: x.turn, inWatch: !!keep[x.code],
        }));
      });
      stamp.textContent = res.fromCache
        ? '榜单 · 缓存'
        : (res.source === 'sina' ? '榜单 · 备源' : ('榜单 ' + Math.min(arr.length, 60) + ' 只'));
    }).catch(function (e) {
      if (disposed || mode === 'self') return;
      paintEmpty('榜单读取失败：' + ((e && e.message) || e));
    });
  }

  function add() {
    var raw = String(inp.value || '').trim();
    if (!raw) { stToast('先输入股票代码', true); return; }
    var code = stCode(raw);
    addBtn.disabled = true;
    S.quote.realtime([raw]).then(function (res) {
      addBtn.disabled = false;
      var q = (res && res.quotes) || {};
      var hit = q[stSym(raw)] || {};
      var name = hit.name || code;
      return S.watch.set(code, name).then(function () {
        inp.value = '';
        stToast('已加自选：' + name + ' ' + code);
        if (!ST_SEL.code) stSelect(code, name);
        tick();
      });
    }).catch(function (e) {
      addBtn.disabled = false;
      stToast('加自选失败：' + ((e && e.message) || e), true);
    });
  }

  // 5) 切视图：自选页签才显示「代码 + 加自选」；榜单靠行尾「＋」
  function setMode(m) {
    if (mode === m) return;
    mode = m;
    Object.keys(tabEls).forEach(function (k) { tabEls[k].classList.toggle('on', k === m); });
    var self = m === 'self';
    inp.style.display = self ? '' : 'none';
    addBtn.style.display = self ? '' : 'none';
    rows.innerHTML = '';
    stamp.textContent = '';
    tick();
  }

  addBtn.addEventListener('click', add);
  inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') add(); });
  refreshBtn.addEventListener('click', tick);

  tick();
  // 只有自选页签轮询；榜单是点开才拉（全市场扫描，不值当 15 秒打一次）
  var timer = setInterval(function () { if (mode === 'self') tick(); }, 15000);
  return function () { disposed = true; clearInterval(timer); };   // ★ cleanup
};

// ─────────────────────────────────────────────────────────── ② K线
renderers['st-kline'] = (body) => {
  body.classList.add('st-body');
  var S = stApi();
  if (!S) { body.classList.add('st-empty-wrap'); stNeed(body, '行情接口没接上：宿主是旧进程。重启工作台一次。'); return function () { }; }
  var wrap = el('div', 'st-wrap');
  body.appendChild(wrap);
  var disposed = false;
  var period = 'day';
  var bars = [];
  var lastErr = '';
  // 没选票时先看上证指数：进面板就有东西看，不用先去盯盘表点一行。
  // 指数只在本地看，不 stSelect 广播（否则下单台会把它当成能买的票）。
  var local = { code: '000001.SH', name: '上证指数' };

  // 1) 标题行：当前票 + 周期切换 + 自己选票 + 刷新
  var head = el('div', 'st-bar');
  var title = el('span', 'st-title', 'K线');
  var seg = el('div', 'st-seg');
  [['day', '日'], ['week', '周'], ['month', '月']].forEach(function (p) {
    var b = el('button', 'st-seg-btn' + (p[0] === 'day' ? ' on' : ''), p[1]);
    b.addEventListener('click', function () {
      period = p[0];
      Array.prototype.forEach.call(seg.children, function (c) { c.classList.remove('on'); });
      b.classList.add('on');
      load(true);
    });
    seg.appendChild(b);
  });
  var kCode = el('input', 'st-input short');
  kCode.placeholder = '代码';
  kCode.title = '输入代码回车看这只票的K线（也可以直接点盯盘表一行）';
  var goBtn = el('button', 'st-btn tiny ghost', '看');
  var reBtn = el('button', 'st-btn tiny ghost', '刷新');
  var meta = el('span', 'st-stamp', '');
  head.appendChild(title); head.appendChild(seg); head.appendChild(kCode); head.appendChild(goBtn); head.appendChild(reBtn); head.appendChild(meta);
  wrap.appendChild(head);

  var chart = el('div', 'st-chart');
  wrap.appendChild(chart);

  // 2) 画蜡烛：SVG 手绘，不引图表库（零依赖 + 缩放不糊）
  function draw() {
    chart.innerHTML = '';
    if (!bars.length) {
      var msg = lastErr
        ? ('没取到K线：' + lastErr + '（点「刷新」再试）')
        : '这只票暂时没有K线数据（可能停牌，或代码不是股票/指数）。换个代码试试。';
      chart.appendChild(el('div', 'st-hint', msg));
      return;
    }
    var W = 640, H = 300, PAD = 34;
    var NS = 'http://www.w3.org/2000/svg';
    var mk = function (t) { return document.createElementNS(NS, t); };
    var svg = mk('svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('class', 'st-svg');
    var hi = -Infinity, lo = Infinity;
    bars.forEach(function (b) { if (b.high > hi) hi = b.high; if (b.low < lo) lo = b.low; });
    var span = hi - lo || 1;
    var y = function (v) { return PAD + (H - PAD * 2) * (1 - (v - lo) / span); };
    var step = (W - PAD * 2) / bars.length;
    var bw = Math.max(1.2, step * 0.62);

    // 2.1 横向网格 + 价格刻度（左高右低：标签放右侧更不挡K）
    for (var g = 0; g <= 4; g++) {
      var gy = PAD + (H - PAD * 2) * g / 4;
      var ln = mk('line');
      ln.setAttribute('x1', PAD); ln.setAttribute('x2', W - PAD);
      ln.setAttribute('y1', gy.toFixed(1)); ln.setAttribute('y2', gy.toFixed(1));
      ln.setAttribute('class', 'st-grid');
      svg.appendChild(ln);
      var tx = mk('text');
      tx.setAttribute('x', W - PAD + 4); tx.setAttribute('y', (gy + 4).toFixed(1));
      tx.setAttribute('class', 'st-axis');
      tx.textContent = (hi - span * g / 4).toFixed(2);
      svg.appendChild(tx);
    }
    // 2.2 蜡烛
    bars.forEach(function (b, i) {
      var cx = PAD + step * i + step / 2;
      var up = b.close >= b.open;
      var wick = mk('line');
      wick.setAttribute('x1', cx.toFixed(1)); wick.setAttribute('x2', cx.toFixed(1));
      wick.setAttribute('y1', y(b.high).toFixed(1)); wick.setAttribute('y2', y(b.low).toFixed(1));
      wick.setAttribute('class', 'st-wick ' + (up ? 'up' : 'down'));
      svg.appendChild(wick);
      var top = y(Math.max(b.open, b.close));
      var bh = Math.max(1, Math.abs(y(b.open) - y(b.close)));
      var r = mk('rect');
      r.setAttribute('x', (cx - bw / 2).toFixed(1)); r.setAttribute('y', top.toFixed(1));
      r.setAttribute('width', bw.toFixed(1)); r.setAttribute('height', bh.toFixed(1));
      r.setAttribute('class', 'st-candle ' + (up ? 'up' : 'down'));
      svg.appendChild(r);
    });
    // 2.3 MA20（够 20 根才画）
    if (bars.length >= 20) {
      var pts = [];
      for (var i2 = 19; i2 < bars.length; i2++) {
        var sum = 0;
        for (var k = i2 - 19; k <= i2; k++) sum += bars[k].close;
        var ma = sum / 20;
        pts.push((PAD + step * i2 + step / 2).toFixed(1) + ',' + y(ma).toFixed(1));
      }
      var pl = mk('polyline');
      pl.setAttribute('points', pts.join(' '));
      pl.setAttribute('class', 'st-ma');
      svg.appendChild(pl);
    }
    chart.appendChild(svg);
    var last = bars[bars.length - 1];
    var px = (W - PAD * 2) / Math.max(1, bars.length);
    meta.textContent = bars.length + ' 根 · 收 ' + st2(last.close) + ' · ' + (last.date || '');
    var foot = el('div', 'st-foot');
    foot.appendChild(el('span', 'st-legend up', '■ 涨'));
    foot.appendChild(el('span', 'st-legend down', '■ 跌'));
    foot.appendChild(el('span', 'st-legend', '— MA20'));
    foot.appendChild(el('span', 'st-hint inline', '前复权；缓存当日有效，跨日自动回源'));
    chart.appendChild(foot);
  }

  // 3) 取数：缓存优先（主进程判定新鲜度）
  function load(force) {
    if (disposed) return;
    var a = ST_SEL.code ? { code: ST_SEL.code, name: ST_SEL.name } : local;
    title.textContent = (a.name || a.code) + ' · ' + a.code;
    if (document.activeElement !== kCode) kCode.value = a.code;
    S.kline.history(a.code, period, 160, !!force).then(function (res) {
      if (disposed) return;
      lastErr = (res && res.err) || '';
      var raw = (res && res.kline) || [];
      bars = raw.map(function (a) {
        return { date: String(a[0] || ''), open: stNum(a[1]), close: stNum(a[2]), high: stNum(a[3]), low: stNum(a[4]) };
      }).filter(function (b) { return b.date && b.close > 0; });
      meta.textContent = bars.length ? '' : '0 根';
      draw();
    }).catch(function (e) {
      lastErr = '接口异常：' + ((e && e.message) || e);
      bars = [];
      meta.textContent = '';
      draw();
    });
  }

  // 4) 自己选票：股票就广播（盯盘/持仓/下单都跟着走）；指数只在本面板看
  function pick() {
    var code = stCode(String(kCode.value || '').trim());
    if (!code) { stToast('先填代码', true); return; }
    S.quote.realtime([code]).then(function (res) {
      if (disposed) return;
      var q = ((res && res.quotes) || {})[stSym(code)] || {};
      var name = q.name || code;
      kCode.value = code;
      if (/指数/.test(name) || /^(000001|399001|399006)\.(SH|SZ)$/.test(code)) {
        local = { code: code, name: name };
        stToast('看指数：' + name);
        load(true);
        return;
      }
      stSelect(code, name);   // 广播：盯盘高亮、下单台带出这只票
    }).catch(function (e) { stToast('查价失败：' + ((e && e.message) || e), true); });
  }
  kCode.addEventListener('keydown', function (e) { if (e.key === 'Enter') pick(); });
  goBtn.addEventListener('click', pick);
  reBtn.addEventListener('click', function () { load(true); });

  stOnSelect(function () { load(false); });
  load(false);
  var timer = setInterval(function () { if (!document.hidden) load(false); }, 60000);
  return function () {
    disposed = true;
    clearInterval(timer);
    var i = ST_SUBS.indexOf(load);
    if (i >= 0) ST_SUBS.splice(i, 1);
  };   // ★ cleanup
};

// ─────────────────────────────────────────────────────────── ③ 持仓与盈亏（模拟盘账户）
renderers['st-pos'] = (body) => {
  body.classList.add('st-body');
  var S = stApi();
  if (!S) { body.classList.add('st-empty-wrap'); stNeed(body, '行情接口没接上：宿主是旧进程。重启工作台一次（不用重装）。'); return function () { }; }
  var wrap = el('div', 'st-wrap');
  body.appendChild(wrap);
  var disposed = false;

  // 1) 账户条：总资产 / 累计盈亏 / 总收益率 / 可用 / 市值 / 浮动 / 已实现 / 今日
  var sum = el('div', 'st-sum');
  wrap.appendChild(sum);

  // 2) 持仓表：持仓 / 可用 合在一格（面板窄，省一列）
  var table = el('div', 'st-table st-pos-table');
  var head = el('div', 'st-tr st-th st-pos-row');
  ['名称', '持仓/可用', '成本', '现价', '市值', '浮盈'].forEach(function (t) {
    head.appendChild(el('span', 'st-td' + (t === '名称' ? ' name' : ''), t));
  });
  table.appendChild(head);
  var rows = el('div', 'st-rows');
  table.appendChild(rows);
  wrap.appendChild(table);

  // 3) 历史对比：每天一条资产快照 + 上证指数同期（归一化到同一把尺子）
  var cmp = el('div', 'st-cmp');
  wrap.appendChild(cmp);

  // 3.5) 回看：假设 N 天前按收盘价买了这只票，一路拿到今天赚没赚（只算，不动账户）
  var rp = el('div', 'st-replay');
  wrap.appendChild(rp);

  wrap.appendChild(el('div', 'st-hint', '模拟盘：钱是虚拟本金，价格是真实行情。A股 100 股一手、T+1；港股 100 股一手、T+0。买卖去「模拟下单」。'));

  function cell(k, v, cls, ttl) {
    var it = el('div', 'st-sum-item');
    if (ttl) it.title = ttl;
    it.appendChild(el('span', 'st-sum-k', k));
    it.appendChild(el('span', 'st-sum-v' + (cls ? ' ' + cls : ''), v));
    return it;
  }

  // 3.1 日期/快照/指数：快照由主进程按天自动写（启动 + 半小时 + 成交后），渲染层只读
  var snaps = null;
  var snapsAt = 0;
  var idxBars = null;
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function dayOf(ts) {
    var d = new Date(ts);
    if (!isNaN(d.getTime())) return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    return String(ts || '').slice(0, 10);
  }
  function barDay(s) {
    var t = String(s || '');
    return t.length === 8 ? (t.slice(0, 4) + '-' + t.slice(4, 6) + '-' + t.slice(6, 8)) : t;
  }
  function loadSnaps(force) {
    if (snaps && !force && Date.now() - snapsAt < 300000) return Promise.resolve(snaps);
    return S.acct.snapshots(180).then(function (list) {
      snaps = (Array.isArray(list) ? list : []).slice().reverse();   // 接口倒序，画图要正序
      snapsAt = Date.now();
      return snaps;
    }).catch(function () { snaps = []; snapsAt = Date.now(); return snaps; });
  }
  function loadIndex() {
    if (idxBars) return Promise.resolve(idxBars);
    return S.kline.history('000001.SH', 'day', 240).then(function (r) {
      idxBars = (r && r.kline) || [];
      return idxBars;
    }).catch(function () { idxBars = []; return idxBars; });
  }
  function renderCmp(total, ret, acct) {
    if (disposed) return;
    cmp.innerHTML = '';
    var headLine = el('div', 'st-cmp-top');
    headLine.appendChild(el('span', 'st-cmp-t', '累计 · 对上证指数'));
    cmp.appendChild(headLine);
    if (!(acct && acct.opened)) {
      cmp.appendChild(el('div', 'st-hint', '开户后每天自动记一条资产快照，这里出累计曲线。'));
      return;
    }
    Promise.all([loadSnaps(false), loadIndex()]).then(function (r) {
      if (disposed) return;
      var list = r[0] || [];
      var bars = r[1] || [];
      var openDay = dayOf(acct.openedAt || '');
      var lastBar = bars.length ? bars[bars.length - 1] : null;
      // 基准取「开户日之前最后一个收盘」：开户当天就把当天涨跌算进去，和券商「同期」口径一致
      var baseBar = null;
      bars.forEach(function (b) { if (barDay(b[0]) < openDay) baseBar = b; });
      if (!baseBar) baseBar = bars[0] || null;
      var idxRet = (baseBar && lastBar && stNum(baseBar[2]) > 0)
        ? (stNum(lastBar[2]) / stNum(baseBar[2]) - 1) * 100 : null;
      var diff = idxRet == null ? null : ret - idxRet;
      headLine.appendChild(el('span', 'st-lg st-lg-me', '我'));
      headLine.appendChild(el('span', 'st-cmp-v ' + stCls(ret), stPct(ret)));
      headLine.appendChild(el('span', 'st-lg st-lg-idx', '上证'));
      headLine.appendChild(el('span', 'st-cmp-v ' + (idxRet == null ? '' : stCls(idxRet)), idxRet == null ? '--' : stPct(idxRet)));
      if (diff != null) {
        headLine.appendChild(el('span', 'st-cmp-k', '差'));
        headLine.appendChild(el('span', 'st-cmp-v ' + stCls(diff), (diff > 0 ? '+' : '') + diff.toFixed(2) + 'pt'));
      }
      if (list.length < 2) {
        cmp.appendChild(el('div', 'st-hint', '账户从开户日起记，目前 ' + list.length + ' 天。想看几个月的走势，用下面「回看」。'));
        return;
      }
      var W = 320, H = 88, PAD = 6;
      var dates = list.map(function (s) { return String(s.ts).slice(0, 10); });
      var acc = list.map(function (s) { return stNum(s.total); });
      var idx = dates.map(function (d) {
        var hit = null;
        bars.forEach(function (b) { if (barDay(b[0]) <= d) hit = b; });
        return hit ? stNum(hit[2]) : 0;
      });
      var a0 = 0, i0 = 0;
      for (var i = 0; i < acc.length; i++) { if (acc[i] > 0) { a0 = acc[i]; break; } }
      for (var j = 0; j < idx.length; j++) { if (idx[j] > 0) { i0 = idx[j]; break; } }
      if (!(a0 > 0) || !(i0 > 0)) {
        cmp.appendChild(el('div', 'st-hint', '快照或指数数据不够，明天再看。'));
        return;
      }
      var aN = acc.map(function (v) { return v / a0 * 100; });
      var iN = idx.map(function (v) { return v > 0 ? v / i0 * 100 : null; });
      var prev = 100;
      iN = iN.map(function (v) { if (v == null) return prev; prev = v; return v; });
      var vals = aN.concat(iN);
      var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
      var span = (hi - lo) || 1;
      var X = function (k) { return PAD + (W - PAD * 2) * (k / (dates.length - 1)); };
      var Y = function (v) { return PAD + (H - PAD * 2) * (1 - (v - lo) / span); };
      var NS = 'http://www.w3.org/2000/svg';
      var svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      svg.setAttribute('class', 'st-mini');
      var line = function (arr, cls) {
        var d = arr.map(function (v, k) { return (k ? 'L' : 'M') + X(k).toFixed(1) + ' ' + Y(v).toFixed(1); }).join(' ');
        var p = document.createElementNS(NS, 'path');
        p.setAttribute('d', d);
        p.setAttribute('class', 'st-mini-line ' + cls);
        svg.appendChild(p);
      };
      line(iN, 'idx');
      line(aN, 'me');
      cmp.appendChild(svg);
      cmp.appendChild(el('div', 'st-hint', '起点归一 100：' + dates[0] + ' → ' + dates[dates.length - 1] + '（账户按总资产，指数按上证收盘；关机缺的日子已按当天收盘价补齐，入金/出金会让两条线错位，属正常）'));
    });
  }

  // 3.5) 回看：假设 N 天前按收盘价买入这只票，一路拿到今天，到底赚没赚
  // 只算不改账户；点数来自真实历史日K收盘价，所以「几个月」是真实的几个月。
  var rpCode = '', rpAmt = 0, rpDays = 90, rpBuilt = false, rpOut = null, rpBusy = false;
  function rpDraw(res) {
    var out = rpOut;
    if (!out) return;
    out.innerHTML = '';
    if (!res || res.error) { out.appendChild(el('div', 'st-hint', (res && res.error) || '取不到数据')); return; }
    var last = res.series[res.series.length - 1];
    var top = el('div', 'st-cmp-top');
    top.appendChild(el('span', 'st-cmp-v ' + stCls(res.pnl), (res.pnl > 0 ? '+' : '') + st2(res.pnl) + '（' + stPct(res.pct) + '）'));
    if (res.idxPct != null) {
      top.appendChild(el('span', 'st-lg st-lg-idx', '上证'));
      top.appendChild(el('span', 'st-cmp-v ' + stCls(res.idxPct), stPct(res.idxPct)));
      var gap = res.pct - res.idxPct;
      top.appendChild(el('span', 'st-cmp-v ' + stCls(gap), '差 ' + (gap > 0 ? '+' : '') + gap.toFixed(1) + 'pt'));
    }
    out.appendChild(top);
    out.appendChild(el('div', 'st-hint inline',
      res.startDay + ' 收 ' + st2(res.startPrice) + ' → 买 ' + res.qty + ' 股 / ' + stMoney(res.amount)
      + '；' + res.days + ' 个交易日后 ' + st2(last.total) + '（费用已扣）'));

    var W = 320, H = 88, PAD = 6;
    var ser = res.series;
    var bench = ser.map(function (p) {
      var hit = null;
      (res.bench || []).forEach(function (b) { if (b.d <= p.d) hit = b.c; });
      return hit;
    });
    var a0 = ser[0].total;
    var b0 = null;
    for (var i = 0; i < bench.length; i++) { if (bench[i] > 0) { b0 = bench[i]; break; } }
    var aN = ser.map(function (p) { return p.total / a0 * 100; });
    var prev = 100;
    var bN = bench.map(function (c) {
      if (!(b0 > 0) || !(c > 0)) return prev;
      prev = c / b0 * 100;
      return prev;
    });
    var vals = aN.concat(bN);
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    var span = (hi - lo) || 1;
    var X = function (k) { return PAD + (W - PAD * 2) * (k / (ser.length - 1)); };
    var Y = function (v) { return PAD + (H - PAD * 2) * (1 - (v - lo) / span); };
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('class', 'st-mini');
    var line = function (arr, cls) {
      var d = arr.map(function (v, k) { return (k ? 'L' : 'M') + X(k).toFixed(1) + ' ' + Y(v).toFixed(1); }).join(' ');
      var p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      p.setAttribute('class', 'st-mini-line ' + cls);
      svg.appendChild(p);
    };
    line(bN, 'idx');
    line(aN, 'me');
    out.appendChild(svg);
  }
  function rpRun() {
    if (rpBusy) return;
    if (!rpCode) return;
    if (!S.sim || !S.sim.replay) {
      rpOut.innerHTML = '';
      rpOut.appendChild(el('div', 'st-hint', '回看接口没接上：宿主是旧进程，重启工作台一次。'));
      return;
    }
    rpBusy = true;
    rpOut.innerHTML = '';
    rpOut.appendChild(el('div', 'st-hint inline', '按收盘价回看中…'));
    S.sim.replay(rpCode, rpAmt, rpDays).then(function (res) {
      rpBusy = false;
      if (disposed) return;
      rpDraw(res);
    }).catch(function (e) {
      rpBusy = false;
      if (!rpOut) return;
      rpOut.innerHTML = '';
      rpOut.appendChild(el('div', 'st-hint', '回看失败：' + ((e && e.message) || e)));
    });
  }
  function rpBuild() {
    rp.innerHTML = '';
    var bar = el('div', 'st-cmp-top');
    bar.appendChild(el('span', 'st-cmp-t', '回看 · 那时买会怎样'));
    var btns = [];
    [90, 180, 365].forEach(function (n) {
      var b = el('button', 'st-btn tiny ghost' + (n === rpDays ? ' on' : ''), n === 90 ? '3月' : (n === 180 ? '6月' : '1年'));
      b.type = 'button';
      b.addEventListener('click', function () {
        rpDays = n;
        btns.forEach(function (x) { x.classList.toggle('on', x === b); });
        rpRun();
      });
      btns.push(b);
      bar.appendChild(b);
    });
    rp.appendChild(bar);
    rpOut = el('div', 'st-replay-out');
    rp.appendChild(rpOut);
    rpBuilt = true;
  }
  function renderReplay(list, acct, quotes) {
    if (disposed || !rp) return;
    var ps = (list || []).filter(function (p) { return stNum(p.shares) > 0; });
    if (!ps.length) { rp.innerHTML = ''; rpBuilt = false; rpCode = ''; return; }
    // 取市值最大的一只：这只就是他真正在看的票
    var best = null, bestV = -1;
    ps.forEach(function (p) {
      var q = (quotes || {})[stSym(p.code)] || {};
      var px = stNum(q.price) || stNum(p.cost);
      var v = stNum(p.shares) * px;
      if (v > bestV) { bestV = v; best = p; }
    });
    if (!best) return;
    rpAmt = Math.max(10000, Math.round(bestV));
    if (best.code !== rpCode) { rpCode = best.code; rpBuilt = false; }
    if (!rpBuilt) { rpBuild(); rpRun(); }
  }

  function paint(list, quotes, acct) {
    rows.innerHTML = '';
    var mkt = 0, pnl = 0, day = 0;
    var today = dayOf(new Date());
    list.forEach(function (p) {
      var x = quotes[stSym(p.code)] || {};
      var price = stNum(x.price);
      var shares = stNum(p.shares);
      var mv = price * shares;
      var one = (price - stNum(p.cost)) * shares;
      // 今天刚买的票：当日盈亏按成本算（买入前的涨跌不是你赚/亏的）；隔夜的按昨收算
      var dayBase = dayOf(p.opened_at) === today ? stNum(p.cost) : (price - stNum(x.chg));
      mkt += mv; pnl += one; day += (price - dayBase) * shares;
      var tr = el('div', 'st-tr st-pos-row');
      tr.title = '点一下：K线、模拟下单都切到这只票';
      tr.appendChild(el('span', 'st-td name', p.name || p.code));
      var sh = el('span', 'st-td num', String(shares));
      sh.appendChild(el('i', 'st-dim', ' / ' + stNum(p.avail)));
      sh.title = '持仓 ' + shares + ' 股，今天可卖 ' + stNum(p.avail) + ' 股（T+1：当天买入不可卖）';
      tr.appendChild(sh);
      tr.appendChild(el('span', 'st-td num dim', st2(p.cost)));
      tr.appendChild(el('span', 'st-td num ' + stCls(x.pct), price ? st2(price) : '--'));
      tr.appendChild(el('span', 'st-td num', price ? stMoney(mv) : '--'));
      var pn = el('span', 'st-td num ' + stCls(one), price ? stSign(one) : '--');
      if (price) pn.appendChild(el('i', 'st-dim', ' ' + (stNum(p.cost) > 0 ? stPct((price - stNum(p.cost)) / stNum(p.cost) * 100) : '')));
      tr.appendChild(pn);
      tr.addEventListener('click', function () { stSelect(p.code, p.name || p.code); });
      rows.appendChild(tr);
    });
    if (!list.length) {
      rows.appendChild(el('div', 'st-hint', '还没有持仓。去「模拟下单」买第一只：先开户，再下 100 股，把流程走一遍。'));
    }
    var opened = !!(acct && acct.opened);
    var cash = stNum(acct && acct.cash);
    var dep = stNum(acct && acct.deposited);
    var wd = stNum(acct && acct.withdrawn);
    var realized = stNum(acct && acct.realized);
    var total = cash + mkt;
    var ret = dep > 0 ? (total + wd - dep) / dep * 100 : 0;
    var cum = total + wd - dep;
    sum.innerHTML = '';
    sum.appendChild(cell('总资产', opened ? st2(total) : '未开户', '', '总资产 = 可用资金 + 持仓市值'));
    sum.appendChild(cell('累计盈亏', opened ? stSign(cum) : '--', stCls(cum), '总资产 + 累计出金 − 累计入金；= 已实现 + 浮动（费用已扣）'));
    sum.appendChild(cell('总收益率', opened ? stPct(ret) : '--', stCls(ret), '（总资产 + 累计出金 − 累计入金）/ 累计入金'));
    sum.appendChild(cell('可用资金', opened ? st2(cash) : '--', '', '能立刻拿来买股票的钱'));
    sum.appendChild(cell('持仓市值', stMoney(mkt), '', '现价 × 股数'));
    sum.appendChild(cell('浮动盈亏', opened ? stSign(pnl) : '--', stCls(pnl), '（现价 − 摊薄成本）× 股数，成本含买入手续费'));
    sum.appendChild(cell('已实现', opened ? stSign(realized) : '--', stCls(realized), '卖出后落袋的盈亏（已扣费用），加仓/减仓不会改它'));
    sum.appendChild(cell('今日盈亏', opened ? stSign(day) : '--', stCls(day), '（现价 − 昨收）× 股数，与券商 App 口径一致'));
    // 快照由主进程写（壳启动 / 每半小时 / 成交后），面板只读——所以「当天开过就有记录」
    renderCmp(total, ret, acct);
    renderReplay(list, acct, quotes);
  }

  function tick() {
    if (disposed) return;
    if (document.hidden) return;
    Promise.all([S.pos.list(), S.sim ? S.sim.account() : Promise.resolve(null)]).then(function (r) {
      if (disposed) return;
      var list = Array.isArray(r[0]) ? r[0] : [];
      var acct = r[1] && r[1].opened !== undefined ? r[1] : null;
      var codes = list.map(function (p) { return p.code; });
      if (!codes.length) { paint(list, {}, acct); return; }
      S.quote.realtime(codes).then(function (res) {
        if (disposed) return;
        paint(list, (res && res.quotes) || {}, acct);
      });
    }).catch(function (e) {
      rows.innerHTML = '';
      rows.appendChild(el('div', 'st-hint', '读持仓失败：' + ((e && e.message) || e)));
    });
  }

  tick();
  stOnTrade(tick);
  var timer = setInterval(tick, 20000);
  return function () {
    disposed = true;
    clearInterval(timer);
    var i = ST_TRADE_SUBS.indexOf(tick);
    if (i >= 0) ST_TRADE_SUBS.splice(i, 1);
  };   // ★ cleanup
};

// ─────────────────────────────────────────────────────────── ④ 模拟下单（按真实流程走一遍）
renderers['st-trade'] = (body) => {
  body.classList.add('st-body');
  var S = stApi();
  if (!S || !S.sim) { body.classList.add('st-empty-wrap'); stNeed(body, '模拟下单接口没接上：宿主是旧进程。重启工作台一次（不用重装）。'); return function () { }; }
  var wrap = el('div', 'st-wrap');
  body.appendChild(wrap);
  var disposed = false;
  var st = { acct: null, positions: [], orders: [], code: '', name: '', quote: null, side: 'buy', type: 'market', calc: null, pend: null };

  // 1) 开户卡（未开户时只显示这个）
  var openCard = el('div', 'st-card');
  openCard.appendChild(el('div', 'st-card-t', '开通模拟账户'));
  openCard.appendChild(el('div', 'st-note', '虚拟本金，不连券商、不动真钱。规则照 A 股来：100 股一手、T+1、佣金（万 2.5 / 最低 5 元）、印花税（卖出 0.05%）、过户费（十万分之一）。'));
  openCard.appendChild(el('div', 'st-note', '一手 = 100 股；高价股（比如茅台）一手要十几万，想试就先把本金设大一点，之后也能随时入金。'));
  var openRow = el('div', 'st-bar');
  var capInp = el('input', 'st-input short');
  capInp.type = 'number'; capInp.value = '100000'; capInp.min = '1000'; capInp.step = '10000'; capInp.title = '虚拟本金（元）';
  var openBtn = el('button', 'st-btn', '开通');
  openRow.appendChild(capInp);
  openRow.appendChild(el('span', 'st-hint inline', '元'));
  openRow.appendChild(openBtn);
  openCard.appendChild(openRow);
  openCard.style.display = 'none';
  wrap.appendChild(openCard);

  // 2) 主区：账户 → 流程 → 下单 → 成交 → 出入金
  var main = el('div', 'st-wrap');
  main.style.display = 'none';
  wrap.appendChild(main);

  var sum = el('div', 'st-sum');
  main.appendChild(sum);

  var flow = el('div', 'st-flow');
  main.appendChild(flow);

  var card = el('div', 'st-card');
  main.appendChild(card);

  var row1 = el('div', 'st-bar');
  var codeInp = el('input', 'st-input');
  codeInp.placeholder = '代码，如 600519';
  codeInp.title = '输入代码后回车查价';
  var getBtn = el('button', 'st-btn ghost', '查价');
  var qline = el('span', 'st-quote', '先填代码');
  row1.appendChild(codeInp); row1.appendChild(getBtn); row1.appendChild(qline);
  card.appendChild(row1);

  var row2 = el('div', 'st-bar');
  var segSide = el('div', 'st-seg');
  var bBuy = el('button', 'st-seg-btn on', '买入');
  var bSell = el('button', 'st-seg-btn', '卖出');
  segSide.appendChild(bBuy); segSide.appendChild(bSell);
  var segType = el('div', 'st-seg');
  var tMkt = el('button', 'st-seg-btn on', '市价');
  var tLim = el('button', 'st-seg-btn', '限价');
  segType.appendChild(tMkt); segType.appendChild(tLim);
  var limitInp = el('input', 'st-input short');
  limitInp.type = 'number'; limitInp.placeholder = '限价'; limitInp.title = '限价：买单不低于现价、卖单不高于现价才成交（模拟器不排队）';
  limitInp.style.display = 'none';
  row2.appendChild(segSide); row2.appendChild(segType); row2.appendChild(limitInp);
  card.appendChild(row2);

  var row3 = el('div', 'st-bar');
  var qtyInp = el('input', 'st-input short');
  qtyInp.type = 'number'; qtyInp.step = '100'; qtyInp.placeholder = '数量';
  qtyInp.title = 'A股 100 股一手，数量要是 100 的整数倍';
  var bMinus = el('button', 'st-btn tiny ghost', '−100');
  var bPlus = el('button', 'st-btn tiny ghost', '+100');
  var bMax = el('button', 'st-btn tiny ghost', '全仓');
  row3.appendChild(qtyInp); row3.appendChild(bMinus); row3.appendChild(bPlus); row3.appendChild(bMax);
  card.appendChild(row3);

  var est = el('div', 'st-est');
  card.appendChild(est);

  var note = el('div', 'st-note');
  card.appendChild(note);

  var mainBtn = el('button', 'st-btn st-main-btn', '买入');
  card.appendChild(mainBtn);

  var confirmBox = el('div', 'st-confirm');
  var confirmText = el('span', 'st-confirm-t', '');
  var okBtn = el('button', 'st-btn', '确认');
  var cancelBtn = el('button', 'st-btn ghost', '取消');
  confirmBox.appendChild(confirmText); confirmBox.appendChild(okBtn); confirmBox.appendChild(cancelBtn);
  confirmBox.style.display = 'none';
  card.appendChild(confirmBox);

  var orderCard = el('div', 'st-card');
  orderCard.appendChild(el('div', 'st-card-t', '成交记录（模拟）'));
  var orderRows = el('div', 'st-orders');
  orderCard.appendChild(orderRows);
  main.appendChild(orderCard);

  var xfer = el('div', 'st-bar st-xfer');
  var amtInp = el('input', 'st-input short');
  amtInp.type = 'number'; amtInp.placeholder = '金额';
  var inBtn = el('button', 'st-btn tiny ghost', '入金');
  var outBtn = el('button', 'st-btn tiny ghost', '出金');
  var resetBtn = el('button', 'st-btn tiny ghost st-danger', '重置');
  resetBtn.title = '清空持仓与成交记录，账户回到未开户（要按两次）';
  xfer.appendChild(el('span', 'st-hint inline', '资金'));
  xfer.appendChild(amtInp); xfer.appendChild(inBtn); xfer.appendChild(outBtn);
  xfer.appendChild(resetBtn);
  main.appendChild(xfer);

  // 3) 小拼装
  function cell(k, v, cls, ttl) {
    var it = el('div', 'st-sum-item');
    if (ttl) it.title = ttl;
    it.appendChild(el('span', 'st-sum-k', k));
    it.appendChild(el('span', 'st-sum-v' + (cls ? ' ' + cls : ''), v));
    return it;
  }

  var FLOW = [
    ['开户', '设一个虚拟本金，相当于去券商开户、绑银行卡'],
    ['入金', '把钱放进账户；随时能再加或取走'],
    ['下单', '填代码 / 方向 / 价格 / 数量：100 股一手，价格不能超涨跌停'],
    ['成交', '模拟器按现价即时成交，扣钱、扣费，生成成交回报'],
    ['T+1', '今天买的今天不能卖，明天开盘才变成「可用」'],
    ['卖出', '卖出回款进可用资金，这一笔的赚亏在这里结算'],
  ];

  function paintAccount(quotes) {
    var a = st.acct || {};
    var mkt = 0, pnl = 0;
    (st.positions || []).forEach(function (p) {
      var x = quotes[stSym(p.code)] || {};
      var price = stNum(x.price);
      mkt += price * stNum(p.shares);
      pnl += (price - stNum(p.cost)) * stNum(p.shares);
    });
    var cash = stNum(a.cash);
    var total = cash + mkt;
    var dep = stNum(a.deposited), wd = stNum(a.withdrawn);
    var ret = dep > 0 ? (total + wd - dep) / dep * 100 : 0;
    sum.innerHTML = '';
    sum.appendChild(cell('总资产', a.opened ? st2(total) : '--', '', '可用资金 + 持仓市值'));
    sum.appendChild(cell('可用资金', a.opened ? st2(cash) : '--', '', '能立刻拿来买股票的钱'));
    sum.appendChild(cell('持仓市值', stMoney(mkt)));
    sum.appendChild(cell('浮动盈亏', a.opened ? stSign(pnl) : '--', stCls(pnl)));
    sum.appendChild(cell('累计已实现', a.opened ? stSign(a.realized) : '--', stCls(a.realized), '卖出后落袋的盈亏，已经扣掉费用'));
    sum.appendChild(cell('收益率', a.opened ? stPct(ret) : '--', stCls(ret), '（总资产 + 累计出金 − 累计入金）/ 累计入金'));
  }

  function paintFlow() {
    var a = st.acct || {};
    var has = (st.orders || []).length > 0;
    var frozen = (st.positions || []).some(function (p) { return stNum(p.avail) < stNum(p.shares) - 1e-9; });
    var sold = (st.orders || []).some(function (o) { return o.side === 'sell'; });
    var done = [!!a.opened, !!a.opened, has, has, has && !frozen, sold];
    var cur = -1;
    for (var i = 0; i < done.length; i++) { if (!done[i]) { cur = i; break; } }
    flow.innerHTML = '';
    FLOW.forEach(function (f, i) {
      var it = el('button', 'st-flow-step' + (done[i] ? ' done' : '') + (i === cur ? ' cur' : ''), (i + 1) + ' ' + f[0]);
      it.title = f[1];
      it.addEventListener('click', function () { stToast(f[1]); });
      flow.appendChild(it);
    });
  }

  function paintOrders() {
    orderRows.innerHTML = '';
    if (!(st.orders || []).length) {
      orderRows.appendChild(el('div', 'st-hint inline', '还没有成交。第一笔买入会出现在这里。'));
      return;
    }
    st.orders.slice(0, 5).forEach(function (o) {
      var row = el('div', 'st-order');
      row.appendChild(el('span', 'st-order-side ' + (o.side === 'buy' ? 'up' : 'down'), o.side === 'buy' ? '买' : '卖'));
      row.appendChild(el('span', 'st-order-name', (o.name || o.code) + ' ' + o.code));
      row.appendChild(el('span', 'st-order-num', stNum(o.shares) + ' 股 @ ' + st2(o.price)));
      row.appendChild(el('span', 'st-order-num dim', '费 ' + st2(o.fee)));
      row.appendChild(el('span', 'st-order-num ' + stCls(o.realized_pnl), o.side === 'sell' ? stSign(o.realized_pnl) : ''));
      row.appendChild(el('span', 'st-order-time dim', String(o.created_at || '').slice(11, 16)));
      orderRows.appendChild(row);
    });
  }

  function paintEst(c) {
    est.innerHTML = '';
    note.textContent = '';
    if (!c) { est.appendChild(el('span', 'st-est-line', '填好数量后这里算：成交金额 / 费用 / 要花多少钱（或能回多少钱）')); return; }
    if (!c.ok) { est.appendChild(el('span', 'st-est-line bad', c.error || '这笔下不了')); return; }
    var f = c.fees || {};
    var line = el('div', 'st-est-line');
    line.appendChild(el('span', 'st-est-k', '金额'));
    line.appendChild(el('span', 'st-est-v', st2(c.amount)));
    line.appendChild(el('span', 'st-est-k', '费用'));
    line.appendChild(el('span', 'st-est-v', st2(f.total) + '（佣金 ' + st2(f.commission) + (f.stamp ? ' · 印花税 ' + st2(f.stamp) : '') + ' · 过户 ' + st2(f.transfer) + '）'));
    line.appendChild(el('span', 'st-est-k', c.side === 'buy' ? '需资金' : '净回款'));
    line.appendChild(el('span', 'st-est-v strong', st2(c.side === 'buy' ? c.need : c.net)));
    est.appendChild(line);
    var tips = [c.side === 'buy' ? ('最多可买 ' + c.maxQty + ' 股') : ('最多可卖 ' + c.maxQty + ' 股')];
    if (c.limitUp) tips.push('涨停 ' + st2(c.limitUp) + ' / 跌停 ' + st2(c.limitDown));
    est.appendChild(el('span', 'st-est-sub', tips.join(' · ')));
    note.textContent = (c.notes || []).join('；');
  }

  function paintBtn() {
    var q = stNum(qtyInp.value);
    mainBtn.textContent = (st.side === 'buy' ? '买入' : '卖出') + (q > 0 ? ' ' + q + ' 股' : '');
    mainBtn.classList.toggle('sell', st.side === 'sell');
    bMax.textContent = st.side === 'buy' ? '全仓' : '全部可卖';
  }

  function payload() {
    return {
      code: stCode(String(codeInp.value || '').trim()) || st.code,
      name: st.name || '',
      side: st.side,
      qty: stNum(qtyInp.value),
      orderType: st.type,
      limitPrice: st.type === 'limit' ? stNum(limitInp.value) : 0,
    };
  }

  // 4) 查价
  function loadQuote() {
    var code = stCode(String(codeInp.value || '').trim());
    if (!code) { stToast('先填代码', true); return; }
    qline.textContent = '取价中…';
    S.quote.realtime([code]).then(function (res) {
      if (disposed) return;
      var q = ((res && res.quotes) || {})[stSym(code)] || null;
      if (!q || !stNum(q.price)) { st.quote = null; qline.textContent = '取不到报价（代码不对 / 停牌 / 接口没响应）'; paintEst(null); return; }
      st.code = code; st.name = q.name || code; st.quote = q;
      codeInp.value = code;
      // 查了哪只，K线就跟到哪只（下单前先看图形，这是最自然的一条路）
      if (ST_SEL.code !== code) stSelect(code, st.name);
      qline.innerHTML = '';
      qline.appendChild(el('b', 'st-q-name', st.name));
      qline.appendChild(el('span', 'st-q-code', code));
      qline.appendChild(el('span', 'st-q-px ' + stCls(q.pct), st2(q.price)));
      qline.appendChild(el('span', 'st-q-pct ' + stCls(q.pct), stPct(q.pct)));
      if (!stNum(qtyInp.value)) qtyInp.value = '100';
      limitInp.value = String(st2(q.price));   // 换票就把限价重置成新现价，别拿旧价下单
      paintBtn();
      recalc();
    }).catch(function (e) { qline.textContent = '取价失败：' + ((e && e.message) || e); });
  }

  // 5) 试算（改数量/方向/价格都重算一次）
  var recTimer = 0;
  function recalc() {
    clearTimeout(recTimer);
    recTimer = setTimeout(function () {
      if (disposed) return;
      var p = payload();
      if (!p.code || !(p.qty > 0)) { paintEst(null); return; }
      if (p.code !== st.code) { paintEst(null); return; }   // 代码改了还没查价，先不给预估
      S.sim.preview(p).then(function (c) {
        if (disposed) return;
        st.calc = c;
        paintEst(c);
      }).catch(function (e) { paintEst({ ok: false, error: '试算失败：' + ((e && e.message) || e) }); });
    }, 260);
  }

  // 6) 下单：第一次点只算并展开确认，第二次点才真扣钱
  function arm() {
    var p = payload();
    if (!p.code) { stToast('先填代码并查价', true); return; }
    if (p.code !== st.code || !st.quote) { stToast('代码换了：先按回车查价，再下单', true); return; }
    if (!(p.qty > 0)) { stToast('填数量（100 的整数倍）', true); return; }
    mainBtn.disabled = true;
    S.sim.preview(p).then(function (c) {
      mainBtn.disabled = false;
      st.calc = c;
      paintEst(c);
      if (!c || !c.ok) { stToast((c && c.error) || '这笔下不了', true); return; }
      st.pend = p;
      confirmText.textContent = (c.side === 'buy' ? '确认买入 ' : '确认卖出 ') + c.name + ' ' + c.code + ' ' + p.qty + ' 股 @ ' + st2(c.price)
        + '，' + (c.side === 'buy' ? '扣 ' + st2(c.need) : '回款 ' + st2(c.net)) + '（含费用 ' + st2(c.fees.total) + '）';
      confirmBox.style.display = '';
      okBtn.focus();
    }).catch(function (e) { mainBtn.disabled = false; stToast('试算失败：' + ((e && e.message) || e), true); });
  }

  function doOrder() {
    var p = st.pend;
    if (!p) return;
    okBtn.disabled = true;
    S.sim.order(p).then(function (r) {
      if (disposed) return;
      okBtn.disabled = false;
      if (!r || r.error) { stToast((r && r.error) || '下单失败', true); return; }
      var f = r.fill || {};
      stToast((f.side === 'buy' ? '已买入 ' : '已卖出 ') + (f.name || f.code) + ' ' + f.qty + ' 股 @ ' + st2(f.price)
        + ' · 费用 ' + st2(f.feeTotal) + (f.side === 'sell' ? ' · 本次盈亏 ' + stSign(f.realized) : ''));
      st.pend = null;
      confirmBox.style.display = 'none';
      qtyInp.value = '';
      st.calc = null;
      paintBtn();
      paintEst(null);
      loadAccount();
      stAfterTrade(f);
    }).catch(function (e) { okBtn.disabled = false; stToast('下单失败：' + ((e && e.message) || e), true); });
  }

  // 7) 账户与开关
  function gate() {
    var opened = !!(st.acct && st.acct.opened);
    openCard.style.display = opened ? 'none' : '';
    main.style.display = opened ? '' : 'none';
  }

  function loadAccount() {
    return Promise.all([S.sim.account(), S.pos.list(), S.sim.orders(6)]).then(function (r) {
      if (disposed) return;
      st.acct = r[0] || {};
      st.positions = Array.isArray(r[1]) ? r[1] : [];
      st.orders = Array.isArray(r[2]) ? r[2] : [];
      gate(); paintFlow(); paintOrders();
      var codes = st.positions.map(function (p) { return p.code; });
      if (!codes.length) { paintAccount({}); return; }
      return S.quote.realtime(codes).then(function (res) {
        if (!disposed) paintAccount((res && res.quotes) || {});
      });
    }).catch(function (e) { stToast('读账户失败：' + ((e && e.message) || e), true); });
  }

  function setSide(side) {
    st.side = side;
    bBuy.classList.toggle('on', side === 'buy');
    bSell.classList.toggle('on', side === 'sell');
    st.pend = null;
    confirmBox.style.display = 'none';
    paintBtn(); recalc();
  }
  function setType(type) {
    st.type = type;
    tMkt.classList.toggle('on', type === 'market');
    tLim.classList.toggle('on', type === 'limit');
    limitInp.style.display = type === 'limit' ? '' : 'none';
    if (type === 'limit' && st.quote && !stNum(limitInp.value)) limitInp.value = String(st2(st.quote.price));
    st.pend = null;
    confirmBox.style.display = 'none';
    recalc();
  }

  // 8) 事件
  codeInp.addEventListener('keydown', function (e) { if (e.key === 'Enter') loadQuote(); });
  getBtn.addEventListener('click', loadQuote);
  bBuy.addEventListener('click', function () { setSide('buy'); });
  bSell.addEventListener('click', function () { setSide('sell'); });
  tMkt.addEventListener('click', function () { setType('market'); });
  tLim.addEventListener('click', function () { setType('limit'); });
  qtyInp.addEventListener('input', function () { paintBtn(); recalc(); });
  limitInp.addEventListener('input', recalc);
  bPlus.addEventListener('click', function () { qtyInp.value = String(Math.max(0, stNum(qtyInp.value)) + 100); paintBtn(); recalc(); });
  bMinus.addEventListener('click', function () { qtyInp.value = String(Math.max(0, stNum(qtyInp.value) - 100)); paintBtn(); recalc(); });
  bMax.addEventListener('click', function () {
    if (st.side === 'sell') {
      var mine = (st.positions || []).filter(function (x) { return x.code === (st.code || stCode(String(codeInp.value || '').trim())); })[0];
      qtyInp.value = String(mine ? stNum(mine.avail) : 0);
    } else if (st.calc && st.calc.ok) {
      qtyInp.value = String(st.calc.maxQty || 0);
    } else { stToast('先查价，才知道能买多少', true); return; }
    paintBtn(); recalc();
  });
  mainBtn.addEventListener('click', arm);
  okBtn.addEventListener('click', doOrder);
  cancelBtn.addEventListener('click', function () { st.pend = null; confirmBox.style.display = 'none'; });
  openBtn.addEventListener('click', function () {
    var v = stNum(capInp.value);
    if (v < 1000) { stToast('虚拟本金至少 1000 元', true); return; }
    openBtn.disabled = true;
    S.sim.open(v).then(function (r) {
      openBtn.disabled = false;
      if (r && r.error) { stToast(r.error, true); return; }
      stToast('开好了：虚拟本金 ' + st2(v) + ' 元，现在可以下单');
      loadAccount();
    }).catch(function (e) { openBtn.disabled = false; stToast('开户失败：' + ((e && e.message) || e), true); });
  });
  function xferDo(sign) {
    var v = stNum(amtInp.value);
    if (!(v > 0)) { stToast('填个金额', true); return; }
    var fn = sign > 0 ? S.sim.deposit : S.sim.withdraw;
    fn(v).then(function (r) {
      if (r && r.error) { stToast(r.error, true); return; }
      amtInp.value = '';
      stToast((sign > 0 ? '已入金 ' : '已出金 ') + st2(v) + ' 元');
      loadAccount();
    }).catch(function (e) { stToast('转账失败：' + ((e && e.message) || e), true); });
  }
  inBtn.addEventListener('click', function () { xferDo(1); });
  outBtn.addEventListener('click', function () { xferDo(-1); });

  var resetArmed = false;
  resetBtn.addEventListener('click', function () {
    if (!resetArmed) {
      resetArmed = true;
      resetBtn.textContent = '确认重置？';
      setTimeout(function () { if (!disposed) { resetArmed = false; resetBtn.textContent = '重置'; } }, 4000);
      return;
    }
    resetArmed = false;
    resetBtn.textContent = '重置';
    S.sim.reset().then(function (r) {
      if (r && r.error) { stToast(r.error, true); return; }
      st.orders = []; st.positions = []; st.pend = null;
      confirmBox.style.display = 'none';
      stToast('已重置：持仓与成交清空，可以重新开户');
      loadAccount();
    });
  });

  // 9) 盯盘/持仓点一行 → 这里自动带出代码
  var onSel = function () {
    if (disposed || !ST_SEL.code) return;
    if (stCode(String(codeInp.value || '').trim()) === ST_SEL.code) return;
    codeInp.value = ST_SEL.code;
    loadQuote();
  };
  stOnSelect(onSel);

  paintBtn();
  loadAccount();
  var timer = setInterval(function () { if (!disposed && !document.hidden) loadAccount(); }, 30000);
  return function () {
    disposed = true;
    clearInterval(timer);
    clearTimeout(recTimer);
    var i = ST_TRADE_SUBS.indexOf(loadAccount);
    if (i >= 0) ST_TRADE_SUBS.splice(i, 1);
    var j = ST_SUBS.indexOf(onSel);
    if (j >= 0) ST_SUBS.splice(j, 1);
  };   // ★ cleanup
};
