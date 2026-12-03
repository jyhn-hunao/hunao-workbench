// market-source.js —— 行情抓取（唯一一份实现，壳与引擎插件共用）
//
// 为什么单独一层：面板要报价、AI 要报价，两边不能各抓一套——口径一歪，
// 面板显示 12.30、AI 说 12.28，用户第一反应是「这软件坏了」。
// 所以：谁要数据都调这里；缓存落 market.db，两边读同一张表。
//
// 纪律：
//   ① 零依赖，只用 Node 内置 https / zlib（旧实现靠 Python + requests，装机版没有 Python 就整块死）；
//   ② 不读不写任何文件，不碰数据库 —— 纯「代码 → 数据」；
//   ③ 接口挂了要说清是哪一环（超时 / 断连 / 反爬 / 结构变了），别静默返回空。
//
// 数据源（均为公开行情页，无授权、有频控）：
//   腾讯 qt.gtimg.cn            实时快照（GBK 编码，必须按 gbk 解）
//   腾讯 web.ifzq.gtimg.cn      K线（前复权）+ 当日分时；主域 501 时换 proxy.finance.qq.com
//   东财 push2.eastmoney.com    全市场榜单（涨幅 / 跌幅 / 60日跌幅）
'use strict';

const https = require('https');
const zlib = require('zlib');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const DEFAULT_TIMEOUT = 8000;

// 1) 一次 GET：跟随跳转、解压、限时、返回 Buffer
function get(url, options) {
  const opt = options || {};
  const headers = Object.assign({
    'User-Agent': UA,
    'Accept': '*/*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Referer': 'https://quote.eastmoney.com/',
  }, opt.headers || {});
  const timeout = opt.timeout || DEFAULT_TIMEOUT;
  const depth = opt.redirects == null ? 3 : opt.redirects;
  return new Promise(function (resolve, reject) {
    const req = https.get(url, { headers: headers }, function (res) {
      const code = res.statusCode || 0;
      // 1.1 跳转：东财偶发 302，跟着走，最多 3 跳
      if (code >= 300 && code < 400 && res.headers.location && depth > 0) {
        res.resume();
        const next = new URL(res.headers.location, url).href;
        return resolve(get(next, Object.assign({}, opt, { redirects: depth - 1 })));
      }
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      let stream = res;
      if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      const chunks = [];
      stream.on('data', function (d) { chunks.push(d); });
      stream.on('end', function () {
        resolve({ status: code, buf: Buffer.concat(chunks), headers: res.headers });
      });
      stream.on('error', function (e) { reject(new Error('响应解码失败：' + ((e && e.message) || e))); });
    });
    req.on('error', function (e) { reject(new Error('请求失败：' + ((e && e.message) || e))); });
    req.setTimeout(timeout, function () { req.destroy(new Error('超时 ' + timeout + 'ms')); });
  });
}

// 2) GBK 解码：腾讯的行情文本是 GBK；没有完整 ICU 时退回 utf-8（名字会花，价格不受影响）
let gbk = null;
let gbkBroken = false;
function decodeGbk(buf) {
  if (gbkBroken) return buf.toString('utf8');
  if (!gbk) {
    try { gbk = new TextDecoder('gbk'); } catch (e) { gbkBroken = true; return buf.toString('utf8'); }
  }
  return gbk.decode(buf);
}

// 3) 代码 → 腾讯符号：600519 / 600519.SH / SH600519 / 000001.SZ / AAPL / HK00700
function toTencentCode(code) {
  let tk = String(code == null ? '' : code).trim().toUpperCase();
  if (!tk) return '';
  if (tk.endsWith('.SH')) return 'sh' + tk.slice(0, -3);
  if (tk.endsWith('.SZ')) return 'sz' + tk.slice(0, -3);
  if (tk.endsWith('.BJ')) return 'bj' + tk.slice(0, -3);
  if (/^\d+$/.test(tk)) {
    const head = tk[0];
    if (head === '6' || head === '9') return 'sh' + tk;
    if (head === '4' || head === '8') return 'bj' + tk;
    return 'sz' + tk;
  }
  if (/^(SH|SZ|BJ|HK)\d+/.test(tk)) return tk.toLowerCase();
  return 'us' + tk;   // 其余按美股 ticker（腾讯要求 usAAPL，保持大写）
}

// 4) 单行报价 → 结构化快照（腾讯 ~ 分隔，字段位置是接口契约，不是猜的）
function parseQuoteLine(line) {
  if (!line || line.indexOf('=') < 0) return null;
  const left = line.split('=')[0].trim();
  const sym = left.replace(/^v_/, '');
  const body = line.slice(line.indexOf('=') + 1).trim().replace(/^"|"$/g, '');
  const p = body.split('~');
  if (p.length < 46) return null;
  const num = function (i) { const v = Number(p[i]); return isFinite(v) ? v : 0; };
  const bid = [];
  const ask = [];
  for (let k = 0; k < 5; k++) {
    bid.push([p[9 + 2 * k] || '', p[10 + 2 * k] || '']);
    ask.push([p[19 + 2 * k] || '', p[20 + 2 * k] || '']);
  }
  return {
    sym: sym,
    name: p[1] || '',
    price: num(3),
    preclose: num(4),
    open: num(5),
    chg: num(31),
    pct: num(32),
    high: num(33),
    low: num(34),
    vol: num(36),
    amount: num(37),
    turn: num(38),
    mcap: num(45),
    bid: bid,
    ask: ask,
    ts: new Date().toISOString(),
  };
}

// 5) 批量报价：60 个一批、6 路并行（腾讯单次扛不住太多符号）
async function fetchQuotes(codes) {
  const list = (Array.isArray(codes) ? codes : []).filter(function (c) { return typeof c === 'string' && c.trim(); });
  if (!list.length) return { ok: true, quotes: {}, fetchedAt: new Date().toISOString() };
  const syms = [];
  const seen = new Set();
  list.forEach(function (c) {
    const s = toTencentCode(c);
    if (s && !seen.has(s)) { seen.add(s); syms.push(s); }
  });
  const batches = [];
  for (let i = 0; i < syms.length; i += 60) batches.push(syms.slice(i, i + 60));
  const quotes = {};
  const errors = [];
  const run = async function (batch) {
    try {
      const url = 'https://qt.gtimg.cn/q=' + batch.join(',');
      const r = await get(url, { timeout: 8000 });
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      const text = decodeGbk(r.buf);
      text.split(';').forEach(function (line) {
        const q = parseQuoteLine(line);
        if (q) quotes[q.sym] = q;
      });
    } catch (e) {
      errors.push((e && e.message) || String(e));
    }
  };
  // 5.1 分批跑，每批 6 路
  for (let i = 0; i < batches.length; i += 6) {
    await Promise.all(batches.slice(i, i + 6).map(run));
  }
  if (!Object.keys(quotes).length && errors.length) {
    return { ok: false, quotes: {}, err: errors.slice(0, 3).join(' / '), fetchedAt: new Date().toISOString() };
  }
  return {
    ok: true,
    quotes: quotes,
    partial: errors.length ? errors.slice(0, 3).join(' / ') : '',
    fetchedAt: new Date().toISOString(),
  };
}

// 6) K线 + 当日分时：日/周/月前复权；主域 501 反爬时自动换备用域
async function fetchKline(code, period, count) {
  const sym = toTencentCode(code);
  if (!sym) return { ok: false, err: 'empty code' };
  const per = ['day', 'week', 'month'].includes(period) ? period : 'day';
  const cnt = Math.max(10, Math.min(500, Number(count) || 120));
  const hosts = [
    'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get',
    'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get',
  ];
  const out = { ok: true, code: sym, kline: [], minute: null, date: null, fetchedAt: new Date().toISOString() };
  let lastErr = '';
  // 6.1 日/周/月 K
  for (const host of hosts) {
    try {
      const url = host + '?param=' + encodeURIComponent(sym + ',' + per + ',,,' + cnt + ',qfq');
      const r = await get(url, { timeout: 8000, headers: { Referer: 'https://gu.qq.com/' } });
      if (r.status !== 200) { lastErr = 'K线 HTTP ' + r.status; continue; }
      const doc = JSON.parse(r.buf.toString('utf8'));
      const node = doc && doc.data && doc.data[sym];
      if (node && typeof node === 'object') {
        const key = 'qfq' + per;
        out.kline = node[key] || node[per] || [];
        if (out.kline.length) break;
      }
    } catch (e) {
      lastErr = (e && e.message) || String(e);
    }
  }
  if (!out.kline.length && lastErr) out.err = lastErr;
  // 6.2 当日分时（失败不影响 K 线）
  try {
    const u2 = 'https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=' + sym;
    const m = await get(u2, { timeout: 8000, headers: { Referer: 'https://gu.qq.com/' } });
    const doc2 = JSON.parse(m.buf.toString('utf8'));
    const node2 = doc2 && doc2.data && doc2.data[sym];
    if (node2 && node2.data && typeof node2.data === 'object') {
      out.minute = node2.data.data || [];
      out.date = node2.data.date || '';
    }
  } catch (e) {
    out.minuteErr = (e && e.message) || String(e);
  }
  return out;
}

// 7) 全市场榜单：涨幅 / 跌幅 / 60 日跌幅（东财被 WAF 秒断时换域名重试）
// 2.9 涨停幅度：主板 10 / 创业板·科创板 20 / 北交所 30 / ST 5
function limitPctOf(code, name) {
  const up = String(name || '').toUpperCase();
  return (up.indexOf('ST') >= 0 || String(name || '').indexOf('退') >= 0) ? 5
    : (['43', '83', '87', '92'].indexOf(code.slice(0, 2)) >= 0 ? 30
      : (['300', '301', '688', '689'].indexOf(code.slice(0, 3)) >= 0 ? 20 : 10));
}

// 2.10 榜单备胎：新浪。东财整段断连时顶上（2026-12-03 实报 socket hang up）；
//      只有涨/跌榜，没有 60 日 —— 60 日仍认东财，抓不到就用缓存。
async function fetchRankSina(o, errors) {
  const asc = o.type === 'up' ? '0' : '1';
  const pages = Math.max(1, Math.min(3, Number(o.pages) || 2));
  const out = [];
  for (let page = 1; page <= pages; page++) {
    const url = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData'
      + '?page=' + page + '&num=100&sort=changepercent&asc=' + asc + '&node=hs_a&symbol=&_s_r_a=page';
    try {
      const r = await get(url, { timeout: 6000, headers: { Referer: 'https://finance.sina.com.cn/' } });
      if (r.status !== 200) { errors.push('sina HTTP ' + r.status); continue; }
      const arr = JSON.parse(r.buf.toString('utf8'));
      (Array.isArray(arr) ? arr : []).forEach(function (d) {
        const code = String(d.code || '');
        const name = String(d.name || '');
        const price = Number(d.trade);
        if (!code || !(price > 0)) return;
        const lim = limitPctOf(code, name);
        const high = Number(d.high);
        const pct = Number(d.changepercent);
        out.push({
          code: code, name: name, price: price, pct: pct, chg: Number(d.pricechange),
          vol: Number(d.volume), amount: Number(d.amount), turn: Number(d.turnoverratio),
          mcap: 0, r60: 0, high: high, limitPct: lim,
          atLimit: high > 0 && price >= high * 0.9997 && pct >= lim * 0.92,
          main: 0,
        });
      });
    } catch (e) {
      errors.push('sina：' + ((e && e.message) || e));
    }
  }
  return out;
}

async function fetchRank(options) {
  const o = Object.assign({ type: 'down', pages: 2, sort: 'pct' }, options || {});
  const byR60 = o.sort === 'r60';
  const fid = byR60 ? 'f24' : 'f3';
  const order = byR60 ? 'asc' : (o.type === 'up' ? 'desc' : 'asc');
  const po = byR60 ? '0' : (o.type === 'up' ? '1' : '0');
  const fields = 'f12,f14,f2,f3,f4,f5,f6,f8,f9,f10,f15,f16,f17,f18,f20,f21,f23,f24,f25,f62';
  const hosts = ['push2.eastmoney.com', 'push2delay.eastmoney.com', '82.push2.eastmoney.com'];
  const pages = Math.max(1, Math.min(6, Number(o.pages) || 2));
  const errors = [];

  const one = async function (page) {
    for (const host of hosts) {
      try {
        const url = 'https://' + host + '/api/qt/clist/get?pn=' + page + '&pz=60&po=' + po
          + '&np=1&fltt=2&invt=2&fid=' + fid + '&fs=' + encodeURIComponent('m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23')
          + '&fields=' + fields;
        const r = await get(url, { timeout: 6000 });
        if (r.status !== 200) { errors.push(host + ' HTTP ' + r.status); continue; }
        const doc = JSON.parse(r.buf.toString('utf8'));
        const diff = (doc && doc.data && doc.data.diff) || [];
        if (diff.length) return diff;
      } catch (e) {
        errors.push(host + '：' + ((e && e.message) || e));
      }
    }
    return [];
  };

  const pagesData = await Promise.all(Array.from({ length: pages }, function (_, i) { return one(i + 1); }));
  const rows = [];
  pagesData.forEach(function (pg) {
    (pg || []).forEach(function (d) {
      const code = d.f12 || '';
      if (!code) return;
      const f = function (k) { const v = Number(d[k]); return isFinite(v) ? v : 0; };
      const name = String(d.f14 || '');
      const lim = limitPctOf(code, name);
      const price = f('f2');
      const high = f('f15');
      const pct = f('f3');
      // 停牌 / 退市整理期会给 0 价：榜单里不留（否则「60日强势」头部全是 0 元退市股）
      if (!(price > 0)) return;
      rows.push({
        code: code, name: name, price: price, pct: pct, chg: d.f4,
        vol: d.f5, amount: d.f6, turn: d.f8, mcap: f('f20'),
        r60: f('f24'), high: high, limitPct: lim,
        atLimit: high > 0 && price >= high * 0.9997 && pct >= lim * 0.92,
        main: f('f62'),
      });
    });
  });
  // 60 日榜按 r60 从高到低（强势）；涨/跌榜按涨跌幅，跌榜是升序（负得最多在前）
  rows.sort(function (a, b) {
    if (byR60) return b.r60 - a.r60;
    return order === 'asc' ? a.pct - b.pct : b.pct - a.pct;
  });
  if (!rows.length) {
    // 东财整段不可用：涨/跌榜换新浪再试一次（60 日榜没有备胎，只能等缓存）
    if (!byR60) {
      const alt = await fetchRankSina(o, errors);
      if (alt.length) {
        return { ok: true, type: o.type, list: alt, ts: Date.now() / 1000, source: 'sina' };
      }
    }
    return { ok: false, type: o.type, list: [], err: errors.slice(0, 3).join(' / ') || '榜单为空' };
  }
  return { ok: true, type: o.type, list: rows, ts: Date.now() / 1000 };
}

module.exports = {
  toTencentCode: toTencentCode,
  fetchQuotes: fetchQuotes,
  fetchKline: fetchKline,
  fetchRank: fetchRank,
  _internals: { get: get, decodeGbk: decodeGbk, parseQuoteLine: parseQuoteLine },
};
