// 渲染分区 · screen（从 renderers.js 拆出 · 2026-11-27 · M2）
//
// 本组面板：screen
// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；
//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
// ============ screen：选股器（三引擎：情绪 / 超跌反弹 / 波段启动） ============
// 数据源：东方财富 clist 全市场排名（涨幅榜 + 跌幅榜双向扫描，真实行情）
// 引擎一「情绪」：涨跌家数、涨停/跌停数、连板高度 → 市场温度
// 引擎二「超跌反弹」：60日跌幅深 + 今日企稳（跌深反弹博弈）
// 引擎三「波段启动」：涨幅榜中趋势确立 + 放量（动量突破）
/* global MK_ACT, MK_OPP_SNAP, MK_ZT_SNAP, TIER_MINI, el, makeRadar, mkC6, mkOppScoreAll, mkPyRun, mkTierOf, mktColor, noBuy, panelHead, renderers, wbWarn, wireHeadNoDrag */
renderers.screen = (body, meta, panelHead) => {
  body.classList.add('screen-body');
  const K = window.app.stock;
  let tab = 'alert';   // alert(🔔提示) | sentiment | rebound | breakout
  let upList = [], downList = [];   // 全市场涨幅榜 / 跌幅榜缓存
  let r60List = [];                // 全市场 60 日跌幅榜（后端按东财 f24 升序，供超跌反弹用）
  // ★2026-10-16：**本地 60 日榜**（东财 clist 被 WAF 掐时的兜底）。
  //   背景：东财三个域名被秒断是常态（实测 0.4s RemoteDisconnected），而 `r60List` 原来**没有任何兜底**
  //   ——新浪的榜行 `r60=null` 给不出 60 日涨跌幅 ⇒「🔄 超跌反弹」在东财挂掉时永远是空的（"用了没效"）。
  //   做法：拿 `sector-data.js` 里自己盯的那些主板成分股（≈940 只，实测 150 只仅 1.4s），分批拉日K本地算
  //   `r60 = 现价/60 交易日前收盘 - 1`，结果累积进 localStorage；每轮扫描推进一批（96 只），
  //   约 10 轮扫完整池，之后每次扫描都是命中 kline_cache（当天已取过 ⇒ 秒回）。
  //   ⚠ 只在东财榜拿不到时才跑，且**休市不跑**（休市靠当天那次收盘快照）。
  var R60_KEY = 'scr_r60_local_v1';
  var R60_KEEP = -12;              // 只留 r60 ≤ -12% 的（超跌候选才有用；顺便把 localStorage 控制在几十 KB）
  let r60Local = {};               // code -> {name, r60, lastDay, ts}
  let r60Ptr = 0;                  // 轮询游标：每轮从池子不同位置开始，扫完整池
  try {
    const savedR60 = JSON.parse(localStorage.getItem(R60_KEY) || '{}');
    if (savedR60 && savedR60.pool && typeof savedR60.pool === 'object') {
      r60Local = savedR60.pool;
      r60Ptr = Number(savedR60.ptr) || 0;
    }
  } catch (e) { wbWarn(e) }
  const saveR60 = () => { try { localStorage.setItem(R60_KEY, JSON.stringify({ pool: r60Local, ptr: r60Ptr, ts: Date.now() })); } catch (e) { wbWarn(e) } };
  const bjToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const R60_UNIVERSE = (() => {
    const seen = {}, out = [];
    try {
      (typeof SECTOR_DATA !== 'undefined' ? SECTOR_DATA : []).forEach(sec => (sec.stocks || []).forEach(st => {
        const c = String((st && st.c) || '').replace(/^(sh|sz|bj)/i, '').replace(/\.(SH|SZ|BJ)$/i, '');
        if (!/^\d{6}$/.test(c) || seen[c] || noBuy(c)) return;
        seen[c] = 1; out.push({ code: c, name: (st && st.n) || '' });
      }));
    } catch (e) { wbWarn(e) }
    return out;
  })();
  // 推进一步本地扫描（4 轮 × 24 只 = 96 只）；返回本轮新增的候选数
  const sweepR60Local = async () => {
    if (disposed || !R60_UNIVERSE.length) return 0;
    let added = 0;
    const CH = 24;
    for (let r = 0; r < 4; r++) {
      if (disposed) break;
      const batch = [];
      for (let i = 0; i < CH; i++) batch.push(R60_UNIVERSE[(r60Ptr + i) % R60_UNIVERSE.length]);
      r60Ptr = (r60Ptr + CH) % R60_UNIVERSE.length;
      try {
        const res = await K.kline.batch(batch.map(x => x.code), 120);
        if (disposed) break;
        const data = (res && res.ok && res.data) || {};
        batch.forEach(x => {
          const kl = data[x.code];
          if (!kl || kl.length < 62) return;
          const lastDay = String(kl[kl.length - 1][0] || '');
          const c0 = Number(kl[kl.length - 61][2]), c1 = Number(kl[kl.length - 1][2]);
          const p0 = Number(kl[kl.length - 2] ? kl[kl.length - 2][2] : 0);
          if (!c0 || !c1) return;
          // 末根K线太旧（停牌/退市/长期没数据）→ 丢弃，别让 2023 年的"超跌"混进来
          const ageMs = Date.now() + 8 * 3600e3 - Date.parse(lastDay + 'T00:00:00Z');
          if (!isFinite(ageMs) || ageMs > 10 * 86400e3) return;
          const r60 = (c1 / c0 - 1) * 100;
          if (r60 > R60_KEEP || r60 < -90) { delete r60Local[x.code]; return; }
          r60Local[x.code] = { name: x.name, r60, lastDay, ts: Date.now(), pctK: p0 ? (c1 / p0 - 1) * 100 : null };
          added++;
        });
      } catch (e) { wbWarn(e) }
    }
    saveR60();
    return added;
  };
  // 把本地池子转成"榜行"形状（补现价/涨跌/换手/市值 —— 一次批量行情就够，只有几十只）
  const r60LocalRows = async () => {
    const codes = Object.keys(r60Local);
    if (!codes.length) return [];
    let qmap = {};
    try {
      const q = await K.quote.realtime(codes);
      if (disposed) return [];
      qmap = (q && q.quotes) || {};
    } catch (e) { wbWarn(e) }
    return codes.map(c => {
      const e = r60Local[c];
      const qq = qmap[c] || qmap[('sh' + c)] || qmap[('sz' + c)] || null;
      if (!qq) return null;                 // 行情都没拿到 ⇒ 这行没法判"企稳/市值"，直接不显示
      return {
        code: c, name: qq.name || e.name || c,
        price: Number(qq.price) || null,
        pct: isFinite(Number(qq.pct)) ? Number(qq.pct) : (e.pctK == null ? 0 : e.pctK),
        turn: Number(qq.turn) || 0,
        mcap: Number(qq.mcap) || 0,
        r60: e.r60, r60Local: true, r60Day: e.lastDay,
      };
    }).filter(Boolean);
  };
  let ztPool = [];                 // 真·全市场涨停池（东财 push2ex，经 scripts\mkt-fallback.py 取；样本口径的替代）
  let loading = false, ts = 0;
  let disposed = false;    // 场景隔离：切走场景后停止扫描/渲染

  // ---- 风险标的识别（供超跌反弹 / 波段启动过滤）----
  // ST / *ST / 退：涨跌停 5%，且多为重组或退市博弈，与"技术性超跌反弹"不是一回事
  const isST = (s) => /ST|退/.test(String((s && s.name) || ''));
  // 上市首日/次新：东财用 C 前缀（如 "C沈鼓"），注册制新股首日无涨跌幅限制，
  // 首日 +177% 被当成"波段启动"是纯噪音。注：仅匹配"单个 C/N + 中文名"，
  // 避免误伤 "NST"、"XD"、"ST" 这类正常前缀。
  const isIPO = (s) => /^(?:[CN](?!ST|XD))/.test(String((s && s.name) || ''));

  const wrap = el('div', 'scr-wrap');
  body.appendChild(wrap);
  // 2026-10-14：这层面板真正滚动的是 .panel-body（.scr-list 的 flex:1 在 auto 高度的父级里拿不到定高，
  // 所以它自己不滚）⇒ 给 body 打个标记，CSS 里关掉 scroll anchoring（见 styles.css .screen-body 段）。
  if (body && body.classList) body.classList.add('scr-body');

  // ---- 工具条：模式切换 + 刷新行情 → 统一放进「面板标题栏右侧」，不再占用内容区 ----
  // 原来内容区顶部有一行「🎯 选股器」大字标题，与面板标题重复，已删除。
  const modes = el('div', 'scr-modes');
  const modeBtns = {};
  const mkMode = (id, label, tip) => {
    const b = el('button', 'scr-mode' + (tab === id ? ' on' : ''), label);
    b.title = tip;
    b.addEventListener('click', () => { tab = id; syncModeHighlight(); render(); });
    modes.appendChild(b);
    modeBtns[id] = b;
    return b;
  };
  // 模式切换时蓝色高亮跟随当前 tab（原先只在创建时设置 class，点击后高亮不移动）
  const syncModeHighlight = () => {
    Object.keys(modeBtns).forEach(id => modeBtns[id].classList.toggle('on', id === tab));
  };
  mkMode('alert', '🛰️ 雷达提示', '规则盯盘 + 秒级雷达（已合并成一页）：持仓到价 / 急拉急跌 / 涨停潮 / 板块联动 / 机会票，纯本地不耗 token');
  mkMode('opp', '🚀 机会池', '拉涨即机会（全市场涨幅榜，涨幅 >0 全进池；已屏蔽创业板/科创板/北交所）：本地规则打分 + 六类动作，回答"能不能参与、以什么方式参与"');
  mkMode('sentiment', '📊 情绪', '全市场涨跌家数 / 涨停数 / 连板高度');
  mkMode('rebound', '🔄 超跌反弹', '60日跌幅深 + 企稳信号，博弈均值回归');
  mkMode('breakout', '🚀 波段启动', '低位 + 不追高：涨幅榜里筛「60日位置<50% 且 距 MA20 在 -8%~+5%」，按位置最低排序 · 回测口径 止盈+8%/止损−5%（2026-10-15 重做，理由见场景卡）');
  const refreshBtn = el('button', 'scr-refresh', '🔄 刷新行情');
  refreshBtn.title = '重新拉取全市场涨幅榜/跌幅榜（这次扫了什么，看左边的 ⓘ）';
  refreshBtn.addEventListener('click', () => scan());
  // ★2026-10-15（用户要求）：① 把「🔄 刷新行情」挪到标题行（「选股建议」那一排）——原来它自己占一整行；
  //   ② 旁边加一个 ⓘ 指示：**鼠标悬停显示「已扫描 400 只…」那段扫描口径**（原来那段文字占内容区 3 行）。
  //      ⓘ 点一下 = 把口径在内容区摊开／收起；扫描失败/⚠ 时自动摊开（报错不许藏在 tooltip 里）。
  const infoBtn = el('button', 'scr-info', 'ⓘ');
  infoBtn.title = '扫描口径（点过「刷新行情」后这里显示：扫了哪些榜、屏蔽了哪些板块）';
  if (panelHead) {
    panelHead.classList.add('scr-head');
    const titleActs = el('div', 'scr-head-title-acts');
    titleActs.appendChild(infoBtn);
    titleActs.appendChild(refreshBtn);
    panelHead.appendChild(titleActs);
    // 标题行同时是拖拽把手 ⇒ 塞进去的按钮必须阻断指针事件，否则"点了没反应"
    if (typeof wireHeadNoDrag === 'function') wireHeadNoDrag(titleActs);
    const acts = el('div', 'scr-head-acts');
    acts.appendChild(modes);
    panelHead.appendChild(acts);
  } else {
    // 兜底：拿不到标题栏时仍放在内容区顶部
    const top = el('div', 'scr-top');
    top.appendChild(modes);
    top.appendChild(infoBtn);
    top.appendChild(refreshBtn);
    wrap.appendChild(top);
  }

  // ---- 状态行 ----
  // ★2026-10-15：默认收起（内容只走 ⓘ 的 tooltip），点 ⓘ 摊开/收起 ⇒ 省下一整块内容区高度。
  const status = el('div', 'scr-status scr-status-hide', '点击「刷新行情」扫描全市场…');
  let statusMo = null;
  const infoTip = () => {
    const t = (status.textContent || '').replace(/\s+$/, '');
    infoBtn.title = t
      ? t.replace(/\s*\+\s*/g, '\n+ ').replace(/\s*·\s*/g, '\n· ')   // 换个行，长 tooltip 好读
      : '点击「刷新行情」扫描全市场…';
  };
  infoBtn.addEventListener('click', () => { status.classList.toggle('scr-status-hide'); infoTip(); });
  infoTip();
  try {
    statusMo = new MutationObserver(() => {
      infoTip();
      // 报错/异常：自动把口径摊开（宁可多占点高度，也不让失败信息藏在 tooltip 里）
      if (/失败|错误|⚠|超时|异常/.test(status.textContent || '')) status.classList.remove('scr-status-hide');
    });
    statusMo.observe(status, { childList: true, subtree: true, characterData: true });
  } catch (e) { statusMo = null; }
  wrap.appendChild(status);

  // ---- 结果容器 ----
  const list = el('div', 'scr-list');
  wrap.appendChild(list);
  // 2026-10-14：「提示」与「雷达」合并成一个页签 —— renderAlert 只重画"提示区"（规则 / 命中日志），
  // 雷达块由 renderAlertMerged 一次建好并常驻，20 秒自检不会把它冲掉（否则每 20 秒重建一次轮询器）。
  let alertHostRef = list;

  const fmt = (v, d = 2) => v == null ? '--' : Number(v).toFixed(d);
  const mkColor = v => mktColor(v);

  // ============ 打分引擎（移植自双引擎选股器：超跌反弹 + 波段启动，满分各100） ============
  const lin = (x, x0, x1, y0, y1) => {
    if (x1 === x0) return y1;
    const v = y0 + (x - x0) / (x1 - x0) * (y1 - y0);
    return Math.max(Math.min(v, Math.max(y0, y1)), Math.min(y0, y1));
  };
  const SMA = (arr, n) => { if (arr.length < n) return null; let s = 0; for (let i = arr.length - n; i < arr.length; i++) s += arr[i]; return s / n; };
  const EMA = (arr, n) => {
    const k = 2 / (n + 1); let ema = arr[0]; const out = [arr[0]];
    for (let i = 1; i < arr.length; i++) { ema = arr[i] * k + ema * (1 - k); out.push(ema); }
    return out;
  };
  const STD = (arr) => {
    const m = arr.reduce((a, b) => a + b, 0) / arr.length;
    return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length);
  };
  const sliceN = (arr, n) => arr.slice(-n);
  const macdInd = (closes) => {
    const e12 = EMA(closes, 12), e26 = EMA(closes, 26);
    const dif = e12.map((v, i) => v - e26[i]);
    const dea = EMA(dif, 9);
    const hist = dif.map((v, i) => (v - dea[i]) * 2);
    return { dif, dea, hist };
  };
  const rsiInd = (closes, n = 14) => {
    if (closes.length <= n) return null;
    let g = 0, l = 0;
    for (let i = closes.length - n; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) g += d; else l -= d;
    }
    if (g + l === 0) return 50;
    return 100 * g / (g + l);
  };
  const quantile = (arr, q) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const pos = (s.length - 1) * q;
    const base = Math.floor(pos), rest = pos - base;
    return s[base + 1] ? s[base] * (1 - rest) + s[base + 1] * rest : s[base];
  };
  const bollInd = (closes, n = 20) => {
    if (closes.length < n) return null;
    const mid = SMA(closes, n);
    const std = STD(sliceN(closes, n));
    return { mid, up: mid + 2 * std, dn: mid - 2 * std };
  };
  // 腾讯K线行 [date,o,c,h,l,v] → 打分用 {o,c,h,l,v,a}
  const toKL = (rows) => (rows || []).map(k => {
    const c = Number(k[2]);
    return { o: Number(k[1]), c, h: Number(k[3]), l: Number(k[4]), v: Number(k[5]) || 0, a: (Number(k[5]) || 0) * (c || 0) };
  });
  // 超跌反弹打分：超跌深度30 + 企稳确认35 + 反转催化20 + 风控15
  const analyzeA = (mk, rows) => {
    const kl = toKL(rows);
    const N = kl.length;
    if (N < 40) return null;
    const closes = kl.map(k => k.c), highs = kl.map(k => k.h), lows = kl.map(k => k.l), vols = kl.map(k => k.v);
    const C = closes[N - 1], H60 = Math.max(...highs.slice(-60)), L60 = Math.min(...lows.slice(-60));
    const ma5 = SMA(closes, 5), ma10 = SMA(closes, 10), ma20 = SMA(closes, 20), ma60 = N >= 60 ? SMA(closes, 60) : null;
    const sd20 = STD(sliceN(closes, 20));
    const z = (C - ma20) / (sd20 || 1);
    const bb = bollInd(closes, 20);
    const bwNow = bb ? (bb.up - bb.dn) / bb.mid : 0;
    const bwHist = [];
    for (let i = 20; i < N; i++) {
      const seg = closes.slice(i - 20, i);
      const mid = seg.reduce((a, b) => a + b, 0) / 20;
      const sd = STD(seg);
      bwHist.push((2 * sd * 2) / mid);
    }
    const bwQ30 = bwHist.length ? quantile(bwHist, 0.3) : 0;
    const volMA20 = SMA(vols, 20);
    const md = macdInd(closes);
    const r14 = rsiInd(closes, 14);
    const low3 = Math.min(lows[N - 3], lows[N - 2], lows[N - 1]);
    const lowPrev5 = Math.min(...lows.slice(N - 8, N - 3));
    const ret60 = (C - closes[N - 61]) / closes[N - 61] * 100;

    const drawdown = Math.max(0, (H60 - C) / H60 * 100);
    let s1 = lin(drawdown, 10, 35, 0, 30);
    let s2 = lin(z, 0, -2, 0, 30);
    const pos60 = (C - L60) / (H60 - L60 + 1e-9);
    let s3 = lin(pos60, 0.6, 0.25, 0, 30);
    const scoreDeep = Math.min(30, (s1 + s2 + s3) / 3);

    const maLong = N >= 130 ? SMA(closes, 130) : (N >= 60 ? SMA(closes, 60) : SMA(closes, 20));
    const longDown = maLong && ma60 && ma60 < maLong * 0.99;
    const stabOk = low3 > lowPrev5;
    const above5ok = C > ma5;
    const volRatio = vols[N - 1] / (volMA20 || 1);
    const inStateS1 = drawdown >= 12 && (longDown || ret60 <= -8) && (stabOk || above5ok || volRatio <= 0.8);
    if (!inStateS1) return null;

    let q1 = lin(bwNow / (bwQ30 + 1e-9), 2, 0.5, 0, 10);
    let q2 = lin(volRatio, 1.2, 0.5, 0, 9);
    let q3 = stabOk ? 6 : 0;
    let q4 = above5ok ? 5 : 0;
    const lowerShadow = (Math.min(kl[N - 1].o, C) - lows[N - 1]) / (highs[N - 1] - lows[N - 1] + 1e-9);
    let q5 = lowerShadow > 0.5 ? 5 : 0;
    const scoreStable = Math.min(35, q1 + q2 + q3 + q4 + q5);

    let r1 = 0;
    const last5Low = Math.min(...lows.slice(-5));
    r1 = (C <= L60 * 1.03 && last5Low <= L60 * 1.02) ? 5 : 0;
    const dif = md.dif[N - 1];
    const difPrev5 = Math.min(...md.dif.slice(-6, -1));
    const cLowPrev5 = Math.min(...lows.slice(-6, -1));
    let r2 = (last5Low < cLowPrev5 && dif > difPrev5) ? 5 : 0;
    let r3 = (r14 != null && r14 < 40 && r14 > 25) ? 5 : 0;
    let r4 = (volRatio > 1.5 && C >= kl[N - 1].o) ? 5 : 0;
    const scoreCat = Math.min(20, r1 + r2 + r3 + r4);

    let risk = 15;
    const amt = kl[N - 1].a;
    if (amt < 3000e4) risk -= 8;
    if (mk.mcap < 30e8 || mk.mcap > 500e8) risk -= 4;
    if (ret60 <= -45) risk -= 3;
    risk = Math.max(0, risk);

    const total = Math.round(scoreDeep + scoreStable + scoreCat + risk);
    return { total, scoreDeep, scoreStable, scoreCat, risk };
  };
  // 波段启动打分：方向30 + 回调充分20 + 资金量能30 + 安全边际20
  const analyzeB = (mk, rows) => {
    const kl = toKL(rows);
    const N = kl.length;
    if (N < 80) return null;
    const closes = kl.map(k => k.c), highs = kl.map(k => k.h), lows = kl.map(k => k.l), vols = kl.map(k => k.v);
    const C = closes[N - 1];
    const H60 = Math.max(...highs.slice(-60)), L60 = Math.min(...lows.slice(-60));
    const ma5 = SMA(closes, 5), ma10 = SMA(closes, 10), ma20 = SMA(closes, 20), ma60 = SMA(closes, 60);
    const ma130 = N >= 130 ? SMA(closes, 130) : ma60;
    const ma20prev5 = SMA(closes.slice(0, -5), 20);
    const md = macdInd(closes);
    const r14 = rsiInd(closes, 14);
    const volMA5 = SMA(vols, 5), volMA20 = SMA(vols, 20);
    const volRatio = vols[N - 1] / (volMA5 || 1);
    const ret60 = (C - closes[N - 61]) / closes[N - 61] * 100;
    const ret5 = (C - closes[N - 6]) / closes[N - 6] * 100;
    const drawdown = Math.max(0, (H60 - C) / H60 * 100);
    const pos60 = (C - L60) / (H60 - L60 + 1e-9);
    const longUp = ma60 >= ma130 * 0.97;
    const longDown = ma60 <= ma130 * 1.03;
    const low3 = Math.min(lows[N - 3], lows[N - 2], lows[N - 1]);
    const lowPrev5 = Math.min(...lows.slice(N - 8, N - 3));
    const stab = low3 > lowPrev5;
    const above5 = C > ma5;
    const breakMA20 = C > ma20 && vols[N - 1] > volMA20 * 1.1;

    let state = 'S5';
    const goldCross = md.dif[N - 1] > md.dea[N - 1];
    const aboveMA20 = C > ma20;
    if (longUp && aboveMA20 && (breakMA20 || goldCross)) state = 'S3';
    else if (longUp && drawdown >= 5 && drawdown <= 35 && (stab || above5 || ret5 > -2)) state = 'S2';
    else if (longDown && drawdown >= 12 && (stab || above5) && C > ma10) state = 'S4';
    else if (longUp && drawdown >= 4 && drawdown <= 40 && kl[N - 1].c >= kl[N - 1].o) state = 'S2';
    if (state === 'S5') return null;

    let dir = 0;
    if (longUp) dir += 16; else if (longDown) dir += 6; else dir += 11;
    const slope20 = (ma20 - ma20prev5) / (ma20prev5 || 1);
    if (slope20 > 0.002) dir += 10; else if (slope20 > -0.002) dir += 5; else dir += 1;
    const scoreDir = Math.min(30, dir);

    let pull = 0;
    if (state === 'S2') {
      if (drawdown >= 8 && drawdown <= 32) pull = lin(drawdown, 8, 22, 6, 18);
      else pull = 6;
      if (drawdown < 8) pull = 4;
      if (drawdown > 32) pull = 5;
    } else if (state === 'S3') {
      pull = C >= H60 * 0.97 ? 20 : 16;
    } else {
      pull = C >= H60 * 0.95 ? 18 : 12;
    }
    pull = Math.max(0, Math.min(20, pull));

    let fund = 0;
    if (volRatio >= 1.3 && volRatio <= 3.5) fund += 12; else if (volRatio > 0.8 && volRatio < 6) fund += 7; else fund += 2;
    const turn = mk.turn;
    if (turn >= 3 && turn <= 12) fund += 10; else if (turn >= 1 && turn <= 20) fund += 6; else fund += 2;
    // ★2026-10-15 体检：新浪兜底行没有主力净额（`main: null`），`Number(null)||0` ⇒ 恒走 `else fund += 1`
    //   ⇒ **同一只票在东财口径下比新浪口径高 7 分**（资金项满分 30），而 scoreCls 的 80/65/50 是绝对阈值
    //   ⇒ 降级到新浪时全页分数被系统性压低、颜色整体变差。区分"未知"与"真的是 0"：未知给中性 5。
    if (mk.mainKnown === false) fund += 5;
    else if (mk.main > 0) fund += 8;
    else fund += 1;
    const scoreFund = Math.min(30, fund);

    let safe = 0;
    if (r14 != null) { if (r14 >= 50 && r14 <= 72) safe = 8; else if (r14 >= 40 && r14 <= 80) safe = 5; else safe = 2; }
    const distHigh = (H60 - C) / H60 * 100;
    if (distHigh < 15) safe += 7; else if (distHigh < 30) safe += 4; else safe += 1;
    if (pos60 >= 0.35 && pos60 <= 0.88) safe += 5; else safe += 2;
    const scoreSafe = Math.min(20, safe);

    const total = Math.round(scoreDir + pull + scoreFund + scoreSafe);
    return { total, scoreDir, pull, scoreFund, scoreSafe };
  };
  const scoreCls = (s) => s >= 80 ? 'hi' : s >= 65 ? 'mid' : s >= 50 ? 'lo' : 'bad';
  // 对候选批量拉日K并打分，异步补到行内分数徽章
  const scoreBatch = async (rows, kind) => {
    if (!rows.length || disposed) return;
    // ★2026-10-15 体检修三处（都在这一页/超跌反弹共用的打分链路里）：
    //   ① 原来只给**前 20 只**打分，而列表有 30 只 ⇒ 第 21~30 行的徽章永远停在「…打分中…」，
    //      看着像卡住（今天实测有 10 行如此）。改成按 20 只一批**分块全打**（main.js 的批量接口上限是 24）。
    //   ② 拿不到 K 线 / K 线不足 40 根 / 形态是 S5（既没突破也没企稳）时**什么都不写** ⇒ 同样是永远转圈。
    //      现在明确写「—」并在 tooltip 里说清原因（"打分中"和"没有信号"是两回事）。
    //   ③ 主力净额缺失（新浪兜底）时把 `mainKnown=false` 传下去，别再白扣 7 分（见 analyzeB 里的说明）。
    const CH = 20;
    for (let i = 0; i < rows.length; i += CH) {
      if (disposed) return;
      const chunk = rows.slice(i, i + CH);
      const codes = chunk.map(r => r.code);
      let klMap = {}, failed = false;
      try {
        const res = await K.kline.batch(codes, 120);
        if (res && res.ok && res.data) klMap = res.data;
        else failed = true;
      } catch (e) { failed = true; }
      if (disposed) return;
      if (failed) {
        // 批量K线接口不存在（GUI 未重启加载 main.js）→ 徽章给出明确提示
        chunk.forEach(r => {
          const box = list.querySelector('.scr-score[data-code="' + r.code + '"]');
          if (box) {
            box.textContent = '重开';
            box.className = 'scr-score bad';
            box.title = '打分引擎需重启 GUI 后可用（main.js 已含批量K线接口）';
          }
        });
        return;
      }
      chunk.forEach(r => {
        const box = list.querySelector('.scr-score[data-code="' + r.code + '"]');
        const kl = klMap[r.code];
        if (!kl || kl.length < 40) {
          if (box) { box.textContent = '—'; box.className = 'scr-score bad'; box.title = 'K线不足 40 根（数据源没给到），这行不参与打分'; }
          return;
        }
        const mk = { mcap: Number(r.mcap) || 0, turn: Number(r.turn) || 0, main: Number(r.main) || 0, mainKnown: r.main != null };
        const sc = kind === 'rebound' ? analyzeA(mk, kl) : analyzeB(mk, kl);
        if (!box) return;
        if (!sc || !Number.isFinite(sc.total)) {
          box.textContent = '—';
          box.className = 'scr-score bad';
          box.title = '当前不是启动/企稳形态（S5）⇒ 只作观察，不参与排序';
          return;
        }
        box.textContent = sc.total;
        box.className = 'scr-score ' + scoreCls(sc.total);
        // ⚠两种打分函数返回的**字段名不同**（analyzeA: scoreDeep/scoreStable/scoreCat/risk；
        //   analyzeB: scoreDir/pull/scoreFund/scoreSafe）⇒ 分开拼，别混着读（混读会印出 undefined）
        box.title = kind === 'rebound'
          ? '总分 ' + sc.total + '/100　超跌深度 ' + sc.scoreDeep + '／企稳 ' + sc.scoreStable +
            '／催化 ' + sc.scoreCat + '／风控 ' + sc.risk
          : '总分 ' + sc.total + '/100　方向 ' + sc.scoreDir + '／回调 ' + sc.pull +
            '／资金 ' + sc.scoreFund + '／安全 ' + sc.scoreSafe +
            (mk.mainKnown ? '' : '　⚠数据源无主力净额，资金项按中性计');
      });
    }
  };

  // ---- 市场广度：真正有意义的情绪统计口径 ----
  // ★ 2026-09-21 修正：旧版直接用 up/(up+down+flat)，而 upList/downList 是「涨幅榜各 2 页」，
  //   两边各 120 只、去重后 240 只，up:down 恒为 120:120 → 温度恒等于 50%，
  //   "🔥偏热 / 🧊偏冷" 两个分支永远不会触发，那张卡片和那句解读等于空转。
  //   改用涨停/跌停家数 + 样本中位涨幅。
  // ★ 2026-10-14 修正（用户问"中位数涨幅是啥意思"，顺手查出**假信号**）：
  //   含义 = 「涨幅榜第 k 名」与「跌幅榜第 k 名」的中点（k = 两侧较短那侧的条数），量的是
  //     "最强的还在涨多少、最弱的跌到哪"之间的**缝**：缝宽 ⇒ 普涨/普跌（情绪极端），缝窄 ⇒ 分化。
  //   ⚠ 两侧**必须等深**才成立：深度不一样时结算点会整片滑进正区间 ⇒ 中位虚高。
  //     实测 2026-10-14：面板 11:19 报 6.49%、11:25 报 2.11%，而同一时刻按两侧各 200 只等深算是
  //     **+0.11%**（涨停 59 / 跌停 8，涨榜末名 +3.84% / 跌榜末名 −3.63%）⇒ 那两条"情绪偏热 ⇒ 减仓良机"
  //     是样本不均衡造出来的假信号。现在按 k = min(两侧) 等深结算，并在样本太浅时 ok=false（不判定）。
  const computeBreadth = () => {
    const uniq = [...new Map(upList.concat(downList).map(x => [x.code, x])).values()];
    const n = uniq.length;
    const upOnly = upList.filter(x => (Number(x.pct) || 0) > 0);     // 涨幅榜（按涨幅降序）
    const dnOnly = downList.filter(x => (Number(x.pct) || 0) < 0);   // 跌幅榜（按跌幅降序 = 涨幅升序）
    const k = Math.min(upOnly.length, dnOnly.length);                // 等深结算深度
    const ok = k >= 60;                                             // 两侧各 ≥60 只才认这个数
    if (!n) return { n: 0, ok: false, k: 0, upSide: 0, downSide: 0, limitUp: 0, limitDown: 0, median: 0, upRatio: 0, strongUp: 0, strongDown: 0 };
    const median = k ? ((Number(dnOnly[k - 1].pct) || 0) + (Number(upOnly[k - 1].pct) || 0)) / 2 : 0;
    return {
      n,
      ok,
      k,
      upSide: upOnly.length,
      downSide: dnOnly.length,
      limitUp: uniq.filter(x => (Number(x.pct) || 0) >= 9.8).length,
      limitDown: uniq.filter(x => (Number(x.pct) || 0) <= -9.8).length,
      median: median,
      upRatio: uniq.filter(x => (Number(x.pct) || 0) > 0).length / n,
      strongUp: uniq.filter(x => (Number(x.pct) || 0) >= 2).length,
      strongDown: uniq.filter(x => (Number(x.pct) || 0) <= -2).length
    };
  };

  // ---- 计算市场情绪 ----
  const computeSentiment = () => {
    const all = upList.concat(downList);
    let up = 0, down = 0, flat = 0, limitUp = 0, limitDown = 0;
    let topPct = [], bottomPct = [];
    all.forEach(s => {
      const p = Number(s.pct) || 0;
      if (p > 0) up++; else if (p < 0) down++; else flat++;
      if (p >= 9.8) limitUp++;
      if (p <= -9.8) limitDown++;
    });
    // 去重（涨幅榜/跌幅榜可能有交集）
    const seen = new Set(); const uniq = [];
    all.forEach(s => { if (!seen.has(s.code)) { seen.add(s.code); uniq.push(s); } });
    const sorted = uniq.slice().sort((a, b) => (Number(b.pct) || 0) - (Number(a.pct) || 0));
    topPct = sorted.slice(0, 5);
    bottomPct = sorted.slice(-5).reverse();
    const total = up + down + flat;
    return { up, down, flat, total, limitUp, limitDown, topPct, bottomPct, breadth: computeBreadth() };
  };

  // ---- 超跌反弹：全市场 60 日跌幅榜（按 f24 升序）中筛选企稳 ----
  const computeRebound = () => {
    // ★ 2026-09-21 修正：旧版在 downList（按"今日涨跌幅"排的跌幅榜）里按 r60 排序，
    //   而 r60 当时取的是东财 f22（多数标的恒为 0）再乘 100 → 所谓"60日-11%"实为 -0.11%，
    //   全市场 60 日跌幅实际只有 1% 上下，引擎等于在挑"今天跌得多的票"，不是超跌票。
    //   现改为消费 r60List（后端按 f24 真实 60 日涨跌幅升序扫描）。
    return r60List
      .filter(s => !noBuy(s.code))                     // 创业板/科创板：买不了，只当板块参考
      .filter(s => (Number(s.r60) || 0) <= -15)        // 真·超跌：60 日跌逾 15%
      .filter(s => (Number(s.r60) || 0) >= -75)        // 跌逾 75% 多为退市/重大违规，不是技术性超跌
      .filter(s => (Number(s.pct) || 0) > -3)          // 今日未继续大跌（企稳）
      .filter(s => (Number(s.pct) !== 0) || (Number(s.turn) > 0))   // 停牌守卫：今日无成交不算"企稳"
      .filter(s => (Number(s.mcap) || 0) > 8e8)        // 剔除 8 亿以下微盘（波动失真）
      .filter(s => !isST(s) && !isIPO(s))              // 剔除 ST/退市风险/上市首日
      // ★2026-10-15 回测修正排序方向（池＝榜单强势股 59 个交易日 · 次日开盘进场 · 5日内 +8%止盈/-5%止损）：
      //   升序（跌最深在前）止盈 34.1% / 单笔期望 +1.50%；原来的降序（跌最浅在前）只有 25.4% / +0.83%
      //   ⇒ 原注释写的是"跌最深在前"，代码却排成了"最浅在前"，这条 bug 让页面几乎白给一半胜率。
      .sort((a, b) => (Number(a.r60) || 0) - (Number(b.r60) || 0))  // 跌最深在前（r60 为负，越小越深）
      .slice(0, 30);
  };

  // ---- 波段启动：预选池 + 特征（★2026-10-15 口径重做，有回测依据）----
  // 回测（池＝236 只主板强势股｜2026-07-03~10-08 共 59 个交易日｜次日开盘进场｜5 日内 +8% 止盈 / −5% 止损｜同日先判止损）：
  //   旧口径（按今日涨幅降序取前 30）：止盈 32.9% / 止损 39.8% / 单笔期望 +0.94%
  //   新口径（60 日位置<50% 且 距 MA20 ≤5%，按"位置最低"排序）：止盈 **41.8%** / 止损 **23.9%** / 期望 **+2.78%**
  //   另测：单纯"上升结构（>MA20 且 MA5>MA10）"反而更差（5 日胜率 35.7% vs 基线 43.6%）⇒ **别把"趋势突破"当买点**；
  //        低位（60日位置<29.7%）59.8%、远离 20 日高（<-10%）55.4%、缩量（量比<1）49.9% 都优于基线。
  //   ⚠ 池子是"当天涨过 2% 的强势股"，属偏乐观样本 ⇒ **能用的是口径之间的相对差**，不是绝对值；未计手续费/滑点。
  //   数据：`<临时目录>
  const BR = { POOL: 60, SHOW: 30, POS_MAX: 50, MA20_MIN: -8, MA20_MAX: 5, TP: 8, SL: -5 };
  // 预选池：只用榜单字段（宽松），目的是把"今天在涨、且买得进"的票捞出来，真正的取舍交给 K 线特征
  const brPoolList = () => upList
    .filter(s => !noBuy(s.code))                     // 创业板/科创板/北交所：买不了，只当板块参考
    .filter(s => (Number(s.pct) || 0) >= 2 && !s.atLimit)   // 今日在涨、且没封死（封板买不进，开板即接盘）
    .filter(s => (Number(s.mcap) || 0) > 0)          // 排除退市/停牌
    .filter(s => !isST(s) && !isIPO(s))              // 剔除 ST/退市风险 + 上市首日
    .sort((a, b) => (Number(b.pct) || 0) - (Number(a.pct) || 0))
    .slice(0, BR.POOL);
  // 单只特征（K线不足 60 根返回 null）：60 日位置 / 距 MA20 / 量比
  const brFeature = (rawKl, price) => {
    const kl = toKL(rawKl);
    const N = kl.length;
    if (N < 60) return null;
    const closes = kl.map(k => k.c), highs = kl.map(k => k.h), lows = kl.map(k => k.l), vols = kl.map(k => k.v);
    const C = Number(price) || closes[N - 1];
    const h60 = Math.max.apply(null, highs.slice(-60)), l60 = Math.min.apply(null, lows.slice(-60));
    const ma5 = SMA(closes, 5), ma10 = SMA(closes, 10), ma20 = SMA(closes, 20);
    const vma5 = SMA(vols.slice(0, -1), 5);
    return {
      pos60: (C - l60) / (h60 - l60 + 1e-9) * 100,
      distMA20: ma20 ? (C / ma20 - 1) * 100 : 999,
      ma5, ma10, ma20,
      vr: vma5 ? vols[N - 1] / vma5 : 0,
      raw: rawKl,
    };
  };

  // ========================================================================
  // 🔔 提示：本地规则盯盘（2026-09-29 用户要求）
  // 定位：**纯本地程序，全程不调用 AI ⇒ 不消耗任何 token**。
  //   - 规则存 memories 表（scenario=stock, kind=alert_rules）⇒ AI 每天开盘前改那一行 JSON 就能换阈值，
  //     面板不用改代码、不用重启（重新打开提示页即读到）；
  //   - 面板每 20 秒用腾讯行情自检一次（带买卖五档 ⇒ 能读**封单**做炸板预警），命中写「提醒」并给页签打徽标；
  //   - 休市（含午休）不发请求，只刷新状态行。
  // ⚠ 定时器建在渲染器函数体内、由末尾 `return () => {…}` 清掉（check-gui 第 4 项按行区间校验）。
  // ========================================================================
  const ALERT_LOG_KEY = 'screen_alert_log_v1';
  const ALERT_STATE_KEY = 'screen_alert_state_v1';
  let alertRules = null;      // 规则数组（来自记忆表；为空则用预设）
  let alertMemId = null;      // 记忆表行 id（回写用）
  let alertQuotes = {};       // 最近一次监控行情（key = 腾讯符号，如 sz000823）
  let alertState = {};        // 规则上升沿状态（避免同一条件反复提醒）
  let alertLog = [];          // 已触发记录（新在前，留 60 条）
  const alertDraft = {};      // 添加规则表单草稿：20 秒重画一次也不丢输入（2026-10-13 加）
  let alertAt = 0;            // 最近一次检查时间
  let alertRulesAt = 0;       // ★2026-10-16：最近一次“重读规则表”的时间（休市降到 5 分钟一次）
  let alertNew = 0;           // 未读命中数（页签徽标）
  let alertTimer = null;      // 20 秒自检定时器

  // 与 main.js 的 conv() 完全对齐：用户写的代码 → 腾讯返回的 key
  const alertKey = (code) => {
    const c = String(code || '').trim().toUpperCase();
    if (c.endsWith('.SH')) return 'sh' + c.slice(0, -3);
    if (c.endsWith('.SZ')) return 'sz' + c.slice(0, -3);
    if (/^\d+$/.test(c)) return ('569'.indexOf(c.charAt(0)) >= 0 ? 'sh' : 'sz') + c;
    if (c.startsWith('US')) return 'us' + c.slice(2);
    if (c.startsWith('HK')) return 'hk' + c.slice(2);
    if (c.startsWith('SH') || c.startsWith('SZ')) return c.toLowerCase();
    return 'us' + c;
  };
  const R = (code, name, t, op, v, tag, note) => ({ code, name, t, op, v, tag, note, on: true });
  // 预设规则（2026-10-15 收盘调仓后持仓：汉缆股份 002498 1200 股 @5.798、协和电子 605258 300 股 @40.921、传艺科技 002866 200 股 @15.533；沃格光电 603773 已清仓）
  // ⚠ 这里只是"记忆里没有规则时"的种子；真正生效的口径在记忆 id=6（`scripts\提示规则.mjs --set/--add/--del`）。改持仓时两处一起改。
  const ALERT_DEFAULTS = [
    R('002866', '传艺科技', 'p', 'gte', 17.38, '持仓', '200股：反弹到 MA5 17.38（头上第一压力；MA10 16.60 刚丢）⇒ 先减 100，只留 100 看 18.6'),
    R('002866', '传艺科技', 'p', 'gte', 18.60, '持仓', '200股：到前高密集区 18.32~18.59 ⇒ 剩下 100 全清（上方 19.15 / 20.45）'),
    R('002866', '传艺科技', 'p', 'lte', 15.50, '持仓', '★200股：破 MA20 15.505 + 成本 15.533 双关 ⇒ 全清（13.68 起的反弹结构走坏，纪律 #15）'),
    R('605258', '协和电子', 'p', 'gte', 43.92, '持仓', '300股：到 10-15 高点 43.92 ⇒ 先减 150 落袋（成本 40.921，+7.3%）'),
    R('605258', '协和电子', 'p', 'gte', 45.77, '持仓', '★300股：到前高 45.77 ⇒ 剩下 150 全清（放量站稳才改看新高）'),
    R('605258', '协和电子', 'p', 'lte', 39.85, '持仓', '300股：破 MA5 39.85／MA10 40.25 一带 ⇒ 先减 150（10-15 低 39.59 是当日支撑）'),
    R('605258', '协和电子', 'p', 'lte', 38.90, '持仓', '★300股：破 MA20 38.913 ⇒ 全部清掉'),
    R('002498', '汉缆股份', 'p', 'gte', 6.11, '持仓', '1200股：反弹到 MA5 6.108／MA10 6.123 一带 ⇒ 先减 600（成本 5.798，均线全在头上）'),
    R('002498', '汉缆股份', 'p', 'gte', 6.37, '持仓', '1200股：到 MA20 6.372 ⇒ 再减 600 清光（上方 20 日高 7.15 / 60 日高 7.57）'),
    R('002498', '汉缆股份', 'p', 'lte', 5.60, '持仓', '★1200股：跌破 10-15 低 5.64（＝20 日最低）⇒ 全清止损，别摊平（纪律 #15、#16）'),
    R('*', '全市场中位涨幅', 'b', 'lte', -1.0, '大盘', '市场转冷（中位跌幅逾 1%）⇒ 禁止开新仓'),
    R('*', '全市场中位涨幅', 'b', 'gte', 1.0, '大盘', '情绪偏热（中位涨幅逾 1%）⇒ 注意追高风险'),
    R('*', '机会票扫描（波段启动）', 'opp', 'gte', 0, '机会', '拉涨即机会：涨幅 >0 全进池；弹窗只推 A 涨停/触板、B 急拉≥5%（双创/北交所已屏蔽）'),
    R('*', '机会票扫描（超跌企稳）', 'reb', 'gte', 0, '机会', '60 日跌 ≥40% ∧ 今日 >−3% ∧ 市值 >8 亿 ∧ 非 ST')
  ];
  const alertTypeLabel = (r) => {
    const opTxt = r.op === 'gte' ? '≥' : '≤';
    if (r.t === 'p') return '现价 ' + opTxt + ' ' + fmt(r.v);
    if (r.t === 'pct') return '当日涨幅 ' + opTxt + ' ' + fmt(r.v) + '%';
    if (r.t === 'turn') return '换手率 ' + opTxt + ' ' + fmt(r.v) + '%';
    if (r.t === 'seal') return '封单 ' + opTxt + ' ' + fmt(r.v / 1e4, 1) + ' 万手';
    if (r.t === 'b') return '中位涨幅 ' + opTxt + ' ' + fmt(r.v) + '%';    if (r.t === 'opp') return '自动扫描（波段启动口径）';
    if (r.t === 'reb') return '自动扫描（超跌企稳口径）';
    return '—';
  };
  const alertSealed = (q) => { const a0 = q && q.ask && q.ask[0]; return !!(a0 && Number(a0[0]) === 0); };
  // 命中值的人话（2026-10-14 修：'b' 类原来一律印成「现价 2.36000000000000003」——标签错 + 浮点毛刺）
  const alertValTxt = (r, cur) => {
    if (cur == null) return '';
    if (r.t === 'b') return '中位 ' + fmt(cur) + '%';
    if (r.t === 'p') return '现价 ' + fmt(cur);
    if (r.t === 'pct') return '当日涨幅 ' + fmt(cur) + '%';
    if (r.t === 'turn') return '换手 ' + fmt(cur) + '%';
    if (r.t === 'seal') return '封单 ' + fmt(cur / 1e4, 1) + ' 万手';
    if (r.t === 'opp' || r.t === 'reb') return cur + ' 只';
    return String(cur);
  };
  const alertOpps = (t) => {
    if (t === 'reb') {
      return (r60List || [])
        .filter(s => (Number(s.r60) || 0) <= -40)
        .filter(s => (Number(s.pct) || 0) > -3)
        .filter(s => (Number(s.mcap) || 0) > 8e8)
        .filter(s => !isST(s) && !isIPO(s))
        .sort((a, b) => (Number(a.r60) || 0) - (Number(b.r60) || 0))
        .slice(0, 6);
    }
    return (upList || [])
      .filter(s => (Number(s.pct) || 0) >= 2 && (Number(s.pct) || 0) <= 7)
      .filter(s => !s.atLimit)
      .filter(s => (Number(s.turn) || 0) >= 5)
      .filter(s => (Number(s.mcap) || 0) >= 20e8 && (Number(s.mcap) || 0) <= 200e8)
      .filter(s => !isST(s) && !isIPO(s))
      .sort((a, b) => (Number(b.turn) || 0) - (Number(a.turn) || 0))
      .slice(0, 6);
  };
  const alertCurTxt = (r) => {
    if (r.t === 'b') {
      const bd = computeBreadth();
      return '中位 ' + fmt(bd.median) + '%' + (bd.ok ? '（第' + bd.k + '名中点）' : ' ⚠样本仅 ' + bd.k + ' 对，暂不判定');
    }
    if (r.t === 'opp' || r.t === 'reb') return alertOpps(r.t).length + ' 只';
    const q = alertQuotes[alertKey(r.code)];
    if (!q) return '--';
    if (r.t === 'p') return fmt(q.price);
    if (r.t === 'pct') return fmt(q.pct) + '%';
    if (r.t === 'turn') return fmt(q.turn) + '%';
    if (r.t === 'seal') return alertSealed(q) ? fmt(Number((q.bid && q.bid[0] && q.bid[0][1]) || 0) / 1e4, 1) + ' 万手' : '未封板';
    return '--';
  };
  const alertSaveLog = () => { try { localStorage.setItem(ALERT_LOG_KEY, JSON.stringify(alertLog.slice(0, 60))); } catch (e) { wbWarn(e) } };
  const alertSaveState = () => { try { localStorage.setItem(ALERT_STATE_KEY, JSON.stringify(alertState)); } catch (e) { wbWarn(e) } };
  const alertWrite = async () => {
    try {
      const content = JSON.stringify(alertRules);
      if (alertMemId) await K.mem.update(alertMemId, { kind: 'alert_rules', title: '盯盘提示规则', content, tags: 'alert,提示' });
      else alertMemId = await K.mem.add({ kind: 'alert_rules', title: '盯盘提示规则', content, tags: 'alert,提示' });
    } catch (e) { wbWarn(e) }
  };
  const alertLoadRules = async () => {
    let rules = null, id = null;
    try {
      const rows = await K.mem.list('alert_rules');
      // ★2026-10-15：原来只认 `rows[0]`，而且 JSON 一坏就退回预设 + 清空 alertMemId
      //   ⇒ 此时用户点一下开关，alertWrite 会**新加一行**，记忆里就出现两行 alert_rules，之后取哪行看 id 顺序。
      //   现在：挑**第一行能解析出非空数组**的（坏行跳过），并记住它的 id 继续回写那一行。
      const cand = (rows || []).filter(r => r && r.content);
      for (const r of cand) {
        try {
          const p = JSON.parse(r.content);
          if (Array.isArray(p) && p.length) { rules = p; id = r.id; break; }
        } catch (e) { wbWarn(e) }
      }
    } catch (e) { wbWarn(e) }
    if (rules) alertRules = rules;
    else { alertRules = ALERT_DEFAULTS.map(x => Object.assign({}, x)); alertMemId = null; }
    if (id) alertMemId = id;
    if (!id) alertWrite();   // 首次：把预设写进记忆表，方便 AI 之后直接改
  };
  const alertLoadLog = () => {
    try {
      const p = JSON.parse(localStorage.getItem(ALERT_LOG_KEY) || '[]');
      if (Array.isArray(p)) alertLog = p;
      const s = JSON.parse(localStorage.getItem(ALERT_STATE_KEY) || '{}');
      if (s && typeof s === 'object') alertState = s;
    } catch (e) { alertLog = []; alertState = {}; }
  };
  const syncAlertBadge = () => {
    const b = modeBtns.alert;
    if (!b) return;
    b.textContent = alertNew > 0 ? '🛰️ 雷达提示 ' + alertNew : '🛰️ 雷达提示';
    b.classList.toggle('hit', alertNew > 0);
  };
  // ---- 置顶"最新命中"横幅（2026-10-14）----
  // 规则命中原先只落进页面最底部的「命中日志」，要往下翻才看得到；雷达命中也被埋在雷达块里。
  // 现在两边都往这一行推，且 sticky 在页面最上方 —— 盯盘时永远第一眼看到。
  let alertBarEl = null, alertBarLast = null;
  const paintAlertBar = () => {
    if (!alertBarEl) return;
    const d = alertBarLast;
    alertBarEl.innerHTML = '';
    if (!d) {
      alertBarEl.className = 'rd-alertbar empty';
      alertBarEl.appendChild(el('span', 't', '🛰️ 盯盘就绪：持仓到价 / 急拉急跌 / 涨停潮 / 板块联动 / 机会票，命中就弹在这一行'));
      return;
    }
    alertBarEl.className = 'rd-alertbar ' + (d.kind || 'info');
    alertBarEl.appendChild(el('span', 't', '[' + d.t + '] ' + (d.tag || '')));
    alertBarEl.appendChild(el('span', 'm', (d.title ? d.title + '　' : '') + (d.text || '')));
    if (alertLog.length) alertBarEl.appendChild(el('span', 'n', '规则命中 ' + alertLog.length + ' 条 ↓'));
    else alertBarEl.appendChild(el('span', 'n', '↓ 规则日志'));
  };
  const alertBarShow = (kind, tag, title, text, ts) => {
    const d = new Date(ts || Date.now());
    const p = (n) => (n < 10 ? '0' + n : '' + n);
    alertBarLast = { kind: kind, tag: tag, title: title, text: text,
      t: p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) };
    paintAlertBar();
  };
  const alertPush = (r, cur) => {
    alertLog.unshift({ ts: Date.now(), code: r.code, name: r.name || r.code, text: r.note || alertTypeLabel(r), cur: cur });
    if (alertLog.length > 60) alertLog.length = 60;
    alertNew++;
    alertSaveLog();
    syncAlertBadge();
    // 同步推到置顶横幅：跌破/止损类算风险（红），到价减仓算机会（绿）
    alertBarShow(r.op === 'lte' ? 'risk' : 'opp', '🔔 规则 · ' + (r.name || r.code),
      r.note || alertTypeLabel(r), alertValTxt(r, cur));
  };
  // 北京时间（不依赖本机时区）：工作日 09:15-11:35 / 12:55-15:05 才拉行情
  const alertBj = () => { const d = new Date(Date.now() + 8 * 3600e3); return { dow: d.getUTCDay(), hm: d.getUTCHours() * 100 + d.getUTCMinutes() }; };
  const isTradingTime = () => {
    const t = alertBj();
    if (t.dow === 0 || t.dow === 6) return false;
    return (t.hm >= 915 && t.hm <= 1135) || (t.hm >= 1255 && t.hm <= 1505);
  };
  const alertCheck = async (evaluate) => {
    if (disposed || !alertRules) return;
    const codes = [];
    alertRules.forEach(r => {
      if (r.on === false || !r.code || r.code === '*') return;
      if (['p', 'pct', 'seal', 'turn'].indexOf(r.t) < 0) return;
      if (codes.indexOf(r.code) < 0) codes.push(r.code);
    });
    if (codes.length) {
      try {
        const res = await K.quote.realtime(codes);
        Object.keys((res && res.quotes) || {}).forEach(k => { alertQuotes[k] = res.quotes[k]; });
      } catch (e) { wbWarn(e) }
    }
    alertAt = Date.now();
    // evaluate === false：只取数（显示"当前值"），**不判定** —— 休市时拿收盘价判"封单不足"会误报"炸板"
    if (evaluate === false) {
      if (tab === 'alert') renderAlert(); else syncAlertBadge();
      return;
    }
    alertRules.forEach(r => {
      if (r.on === false || r.t === 'opp' || r.t === 'reb') return;
      const key = r.code + '|' + r.t + '|' + r.op + '|' + r.v;
      let cur = null;
      if (r.t === 'b') {
        // 样本太浅（两侧取不到各 60 只）⇒ **不判定**，宁可漏报也不拿残缺样本报"情绪偏热"骗人减仓
        const bd = computeBreadth();
        if (!bd.ok) return;
        cur = bd.median;
      } else {
        const q = alertQuotes[alertKey(r.code)];
        if (!q) return;
        if (r.t === 'p') cur = Number(q.price);
        else if (r.t === 'pct') cur = Number(q.pct);
        else if (r.t === 'turn') cur = Number(q.turn);
        else if (r.t === 'seal') cur = alertSealed(q) ? Number((q.bid && q.bid[0] && q.bid[0][1]) || 0) : 0;
      }
      if (cur == null || isNaN(cur)) return;
      const fire = r.op === 'gte' ? cur >= r.v : cur <= r.v;
      if (fire && !alertState[key]) { alertState[key] = true; alertPush(r, cur); }
      else if (!fire && alertState[key]) alertState[key] = false;   // 条件解除 ⇒ 允许下次再报
    });
    alertSaveState();
    if (tab === 'alert') renderAlert(); else syncAlertBadge();
  };
  const alertTick = async () => {
    if (disposed) return;
    // ★2026-10-16（用户："非开盘的时间没必要一直刷新"）：休市时**不再每 20 秒读规则表 + 重画页面**——
    //   那只是本地 sqlite 读 + 整块 DOM 重建，对"固定分析面板"没有任何意义。改成 5 分钟一次（仍能及时
    //   反映 AI 在会话侧改的规则），其余时间直接返回、一次 DOM 都不碰。
    if (!isTradingTime()) {
      if (Date.now() - alertRulesAt < 300000) return;
      alertRulesAt = Date.now();
      await alertLoadRules();
      if (disposed) return;
      if (tab === 'alert') renderAlert();
      return;
    }
    // 盘中：每轮重读规则表（AI 改了记忆里那行 JSON ⇒ 20 秒内自动生效），然后判定
    await alertLoadRules();
    if (disposed) return;
    alertRulesAt = Date.now();
    alertCheck();
  };
  const renderAlert = () => {
    if (disposed) return;
    // 合并页里 list 指向"提示区"（alertHostRef）：雷达块在同一页上方，这里清场不会碰它
    const list = alertHostRef;
    // ⚠ 必须整体重画：清空提醒 / 停用 / ✕ / ＋添加 / 每 20 秒自检 都直接调这里；
    //    不清空就会把整页再叠一份（旧内容留在上面 ⇒ 看起来"点了没反应"）。2026-10-13 修。
    list.innerHTML = '';
    if (alertNew) { alertNew = 0; syncAlertBadge(); }
    const trading = isTradingTime();
    const head = el('div', 'scr-alert-head');
    head.appendChild(el('span', 'scr-alert-dot' + (trading ? ' on' : ''), trading ? '🟢 盯盘中' : '⚪ 休市'));
    head.appendChild(el('span', 'scr-meta-item', '最近检查 ' + (alertAt ? new Date(alertAt).toLocaleTimeString('zh-CN', { hour12: false }) : '--')));
    head.appendChild(el('span', 'scr-meta-item', '监控 ' + ((alertRules || []).filter(r => r.on !== false && r.code !== '*' && r.t !== 'b').length) + ' 只'));
    const bd = computeBreadth();
    if (bd.n) head.appendChild(el('span', 'scr-meta-item', '中位涨幅 ' + fmt(bd.median) + '%'));
    head.appendChild(el('span', 'scr-meta-item', '命中 ' + alertLog.length + ' 条'));
    list.appendChild(head);

    // ---- 命中提醒（新在前）----
    if (alertLog.length) {
      const box = el('div', 'scr-alert-log');
      alertLog.slice(0, 12).forEach(h => {
        const item = el('div', 'scr-alert-hit');
        item.appendChild(el('span', 'scr-alert-hit-time', new Date(h.ts).toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5)));
        item.appendChild(el('span', 'scr-alert-hit-name', h.name));
        item.appendChild(el('span', 'scr-alert-hit-cur', fmt(h.cur)));
        item.appendChild(el('span', 'scr-alert-hit-text', h.text));
        if (h.code && h.code !== '*') {
          item.classList.add('scr-sel');
          item.addEventListener('click', () => window.dispatchEvent(new CustomEvent('stockSelect', { detail: { code: h.code, name: h.name } })));
        }
        box.appendChild(item);
      });
      const clr = el('button', 'scr-rule-btn', '清空提醒');
      clr.addEventListener('click', () => { alertLog = []; alertSaveLog(); renderAlert(); });
      box.appendChild(clr);
      list.appendChild(box);
    } else {
      list.appendChild(el('div', 'scr-empty', '暂无命中。规则见下方，程序每 20 秒自检一次（休市不发请求）。'));
    }

    // ---- 机会票（复用两个引擎的口径，不是新算法）----
    const opps = alertOpps('opp'), rebs = alertOpps('reb');
    if (opps.length || rebs.length) {
      list.appendChild(el('div', 'scr-sec-title', '🎯 机会票（实时扫描）'));
      if (opps.length) {
        list.appendChild(el('div', 'scr-alert-sub', '波段启动候选 · ' + alertTypeLabel({ t: 'opp' })));
        const box = el('div', 'scr-list-inner');
        opps.forEach(s => box.appendChild(rowHtml(s, '换手 ' + fmt(s.turn) + '%', '市值 ' + fmt((Number(s.mcap) || 0) / 1e8, 1) + ' 亿')));
        list.appendChild(box);
      }
      if (rebs.length) {
        list.appendChild(el('div', 'scr-alert-sub', '超跌企稳候选 · ' + alertTypeLabel({ t: 'reb' })));
        const box2 = el('div', 'scr-list-inner');
        rebs.forEach(s => box2.appendChild(rowHtml(s, '60日 ' + fmt(s.r60) + '%', '市值 ' + fmt((Number(s.mcap) || 0) / 1e8, 1) + ' 亿')));
        list.appendChild(box2);
      }
    }

    // ---- 规则表 ----
    list.appendChild(el('div', 'scr-sec-title', '⚙️ 监控规则（' + ((alertRules || []).length) + ' 条）'));
    const order = { '持仓': 0, '大盘': 1, '机会': 2 };
    const rulesBox = el('div', 'scr-rules');
    const sorted = (alertRules || []).slice().sort((a, c) => ((order[a.tag] == null ? 9 : order[a.tag]) - (order[c.tag] == null ? 9 : order[c.tag])));
    sorted.forEach(r => {
      const row = el('div', 'scr-rule' + (r.on === false ? ' off' : ''));
      row.appendChild(el('span', 'scr-rule-code', r.code === '*' ? '扫描' : r.code));
      row.appendChild(el('span', 'scr-rule-name', r.name || ''));
      row.appendChild(el('span', 'scr-rule-cond', alertTypeLabel(r)));
      row.appendChild(el('span', 'scr-rule-val', alertCurTxt(r)));
      row.appendChild(el('span', 'scr-rule-tag', r.tag || ''));
      const tg = el('button', 'scr-rule-btn', r.on === false ? '启用' : '停用');
      tg.addEventListener('click', () => { r.on = (r.on === false); alertWrite(); renderAlert(); });
      row.appendChild(tg);
      const del = el('button', 'scr-rule-btn', '✕');
      del.addEventListener('click', () => { const i = alertRules.indexOf(r); if (i >= 0) alertRules.splice(i, 1); alertWrite(); renderAlert(); });
      row.appendChild(del);
      rulesBox.appendChild(row);
    });
    list.appendChild(rulesBox);

    // ---- 添加规则 ----
    const form = el('div', 'scr-rule-add');
    const iCode = el('input', 'scr-inp'); iCode.placeholder = '代码 600519'; iCode.value = alertDraft.code || '';
    iCode.addEventListener('input', () => { alertDraft.code = iCode.value; });
    const iName = el('input', 'scr-inp'); iName.placeholder = '名称（可空）'; iName.value = alertDraft.name || '';
    iName.addEventListener('input', () => { alertDraft.name = iName.value; });
    const iType = el('select', 'scr-inp');
    [['p', '价格'], ['pct', '涨幅%'], ['turn', '换手%']].forEach(p => { const o = el('option', '', p[1]); o.value = p[0]; iType.appendChild(o); });
    const iOp = el('select', 'scr-inp');
    [['gte', '≥ 涨到/超过'], ['lte', '≤ 跌到/低于']].forEach(p => { const o = el('option', '', p[1]); o.value = p[0]; iOp.appendChild(o); });
    const iVal = el('input', 'scr-inp'); iVal.placeholder = '阈值'; iVal.value = alertDraft.val || '';
    iVal.addEventListener('input', () => { alertDraft.val = iVal.value; });
    const iNote = el('input', 'scr-inp scr-inp-wide'); iNote.placeholder = '提醒语（可空）'; iNote.value = alertDraft.note || '';
    iNote.addEventListener('input', () => { alertDraft.note = iNote.value; });
    const addBtn = el('button', 'scr-rule-btn primary', '＋ 添加');
    addBtn.addEventListener('click', () => {
      const code = String(iCode.value || '').trim();
      const v = Number(iVal.value);
      if (!code || !isFinite(v)) { try { iCode.focus(); } catch (e) { wbWarn(e) } return; }
      alertRules.push({
        code, name: String(iName.value || '').trim() || code, t: iType.value, op: iOp.value, v,
        tag: '自定', note: String(iNote.value || '').trim() || ('到价提醒：' + alertTypeLabel({ t: iType.value, op: iOp.value, v })), on: true
      });
      alertWrite();
      alertDraft.code = ''; alertDraft.name = ''; alertDraft.val = ''; alertDraft.note = '';
      renderAlert();
      alertCheck(isTradingTime());
    });
    [iCode, iName, iType, iOp, iVal, iNote, addBtn].forEach(x => form.appendChild(x));
    list.appendChild(form);
    list.appendChild(el('div', 'scr-alert-note',
      '纯本地程序：每 20 秒用腾讯行情自检一次，不调用 AI、不消耗 token。规则存在记忆表 kind=alert_rules ⇒ AI 每天开盘前可直接改阈值。'));
  };

  // ---- 渲染 ----
  // 页签级资源：雷达的定时器只在「🛰️ 雷达」页签可见时跑，切走立刻停（否则每切一次就攒一批轮询器）
  let radarStop = null;
  const stopRadar = () => { if (radarStop) { try { radarStop(); } catch (e) { wbWarn(e) } radarStop = null; } };
  const renderRadar = () => { stopRadar(); radarStop = makeRadar(list); };
  // 「提示」页（2026-10-14 起＝雷达 + 提示合并页）：
  //   rz 雷达块：一次建好常驻（状态条/大卡片/持仓格/板块/事件流，自带 1.5s·3s·4s 轮询）
  //   az 提示区：规则编辑器 + 命中日志，每 20 秒只重画这一块
  const renderAlertMerged = () => {
    // 置顶横幅（sticky）：点它跳到底部命中日志
    const bar = el('div', 'rd-alertbar empty');
    alertBarEl = bar;
    bar.addEventListener('click', () => {
      const lg = (alertHostRef || list).querySelector('.scr-alert-log');
      if (lg && lg.scrollIntoView) { try { lg.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) { wbWarn(e) } }
    });
    list.appendChild(bar);
    const rz = el('div', 'rd-zone');
    const az = el('div', 'scr-alert-zone');
    list.appendChild(rz);
    list.appendChild(az);
    alertHostRef = az;
    stopRadar();
    radarStop = makeRadar(rz);
    if (radarStop && radarStop.setBridge) {
      radarStop.setBridge((ev) => alertBarShow(ev.kind, '🛰️ 雷达 · ' + (ev.tag || ''), ev.title, ev.text, ev.ts));
    }
    paintAlertBar();
    renderAlert();
  };
  const render = () => {
    if (disposed) return;
    stopRadar();
    stopOppPage();
    list.innerHTML = '';
    if (tab === 'alert') renderAlertMerged();
    else if (tab === 'opp') renderOpp();
    else if (tab === 'sentiment') renderSentiment();
    else if (tab === 'rebound') renderRebound();
    else if (tab === 'radar') renderRadar();
    else renderBreakout();
    // ★2026-10-15：切到"数据页"时顺手补一次数（盘中过期 60 秒就重扫；休市只补"不是今天的"）
    if (tab === 'sentiment' || tab === 'rebound' || tab === 'breakout') ensureFresh();
  };

  const rowHtml = (s, extra, extra2, scored) => {
    const row = el('div', 'scr-row');
    // 第一行：代码 + 名称 + 今日涨跌幅
    const top = el('div', 'scr-row-top');
    top.appendChild(el('span', 'scr-code', s.code));
    top.appendChild(el('span', 'scr-name', s.name || s.code));
    const pct = Number(s.pct) || 0;
    const pctEl = el('span', 'scr-pct', (pct >= 0 ? '+' : '') + fmt(pct) + '%');
    pctEl.style.color = mkColor(pct);
    top.appendChild(pctEl);
    // 打分徽章（占位，异步打分完成后填充）
    if (scored) {
      const box = el('span', 'scr-score');
      box.dataset.code = s.code;
      box.textContent = '…';
      box.title = '打分中…';
      top.appendChild(box);
    }
    row.appendChild(top);
    // 第二行：现价 + 附加指标（换手/60日/市值等）
    const meta = el('div', 'scr-row-meta');
    meta.appendChild(el('span', 'scr-meta-item', '现价 ' + fmt(s.price)));
    if (extra) meta.appendChild(el('span', 'scr-meta-item', extra));
    if (extra2) meta.appendChild(el('span', 'scr-meta-item', extra2));
    row.appendChild(meta);
    // 点击联动 K线图
    row.classList.add('scr-sel');
    row.title = '点击查看 ' + (s.name || s.code) + ' 的 K线分析';
    row.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('stockSelect', {
        detail: { code: s.code, name: s.name || s.code }
      }));
    });
    return row;
  };

  // ============ 🚀 机会池：单开一页（2026-10-14 二次修正）============
  // 用户原话：「我的意思是机会会放在情绪左边单开一页不是和情绪同步」
  // ⇒ ① 不再塞进「情绪」页签里当左栏（情绪页签回归单栏）；② 页签排在「情绪」**左边**；
  //    ③ **本页自己轮询榜单**，不依赖雷达页签是否开着 —— 切页签时 render() 会 stopRadar()，
  //       雷达的池子当场冻住，靠它同步会看到一潭死水。
  // 口径与雷达池子完全一致：拉涨即机会（pct>0 全进）、屏蔽创业板/科创板/北交所、按强度 A/B/C/D 分档。
  let oppPageTimer = null, oppPageSort = 'score', oppPageAt = 0, oppPageSrc = '', oppPageErr = '';
  try { oppPageSort = localStorage.getItem('scr_opp_sort') || 'score'; } catch (e) { wbWarn(e) }
  const stopOppPage = () => { if (oppPageTimer) { clearInterval(oppPageTimer); oppPageTimer = null; } };
  const oppClock = (ts) => {
    if (!ts) return '--';
    const d = new Date(ts), p = (n) => (n < 10 ? '0' + n : '' + n);
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  };
  const pollOppPage = async () => {
    if (disposed) return;
    // ★2026-10-15：休市不再每 8 秒拉（用户要求"不开盘＝固定面板"）。收盘后第一次照拉（拿收盘口径），
    //   之后 10 分钟内直接跳过 ⇒ 整晚最多几次请求，而不是几千次。
    if (!isTradingTime() && oppPageAt && Date.now() - oppPageAt < 10 * 60e3) return;
    try {
      let rows = [], src = '';
      const r = await K.market.rank({ type: 'up', pages: 2, sort: 'pct' });
      if (disposed) return;
      rows = (r && r.list) || [];
      src = (r && r.fromCache) ? '缓存' : '东财';
      if (!rows.length || (r && r.fromCache)) {
        const frk = await mkPyRun(['--rank', 'up', '--pages', '2']);   // 东财拿不到 ⇒ 新浪兜底（与雷达同一策略）
        if (disposed) return;
        if (frk && frk.ok && frk.list && frk.list.length) { rows = frk.list; src = frk.src === 'sina' ? '新浪' : '东财'; }
      }
      if (!rows.length) { oppPageErr = '榜单暂无数据（东财/新浪都没回）'; if (tab === 'opp') paintOppPage(false); return; }
      oppPageErr = '';
      const pool = {};
      rows.forEach((x) => {
        const code = mkC6(x.code);
        const pct = Number(x.pct) || 0;
        if (!code || !(pct > 0)) return;      // 拉涨即机会：>0 全进池，一只不漏
        if (noBuy(code)) return;              // 双创/北交所买不了：只作板块参考，不进机会
        const prev = MK_OPP_SNAP.pool[code];
        pool[code] = {
          code: code, name: x.name || code, pct: pct, price: Number(x.price) || 0,
          turn: Number(x.turn) || 0, mcap: Number(x.mcap) || 0, atLimit: !!x.atLimit,
          limitPct: Number(x.limitPct) || 0, tier: mkTierOf(x),
          first: (prev && prev.first) || Date.now(),
          hist: ((prev && prev.hist) || []).concat([pct]).slice(-8)
        };
      });
      MK_OPP_SNAP.pool = pool;
      MK_OPP_SNAP.boards = MK_OPP_SNAP.boards || [];
      MK_OPP_SNAP.ts = Date.now();
      MK_OPP_SNAP.src = src;
      oppPageAt = Date.now(); oppPageSrc = src;
      if (tab === 'opp') paintOppPage(false);
    } catch (e) {
      oppPageErr = String((e && e.message) || e);
      if (tab === 'opp') paintOppPage(false);
    }
  };
  const startOppPage = () => {
    stopOppPage();
    pollOppPage();                          // 立刻来一发，别让用户等 8 秒
    oppPageTimer = setInterval(pollOppPage, 8000);
  };
  const renderOpp = () => { paintOppPage(true); startOppPage(); };
  // 面板里"能滚的"不止一个（实测是外层 .panel-body 在滚，.scr-list 自己不高）⇒ 不猜是哪个，
  // 向上把所有可滚动祖先都收进来，统一定位/复位。
  const oppScrollHosts = () => {
    const out = [];
    let n = list;
    while (n && n !== document.documentElement) {
      const cs = getComputedStyle(n);
      if (/(auto|scroll)/.test(cs.overflowY) && n.scrollHeight - n.clientHeight > 4) out.push(n);
      n = n.parentElement;
    }
    return out;
  };
  // resetTop=true 只在"刚切进本页签"时用；定时刷新必须保留用户当前的滚动位置（否则每 8 秒被拽回顶部）
  const paintOppPage = (resetTop) => {
    const hosts = oppScrollHosts();
    const keeps = resetTop ? hosts.map(() => 0) : hosts.map(h => h.scrollTop);
    list.innerHTML = '';
    const arr = Object.keys(MK_OPP_SNAP.pool).map(k => MK_OPP_SNAP.pool[k]);
    list.appendChild(el('div', 'scr-sec-title', '🚀 机会池 · 拉涨即机会（' + arr.length + ' 只）'));
    list.appendChild(el('div', 'scr-sample', '口径：涨幅 >0 全部算机会，一只不漏；已屏蔽创业板/科创板/北交所（买不起，只作板块参考）。' +
      '（「雷达提示」页里的那个池只列 A/B 档＝弹窗口径，这里是完整体，所以两边只数不一样。）' +
      '更新 ' + oppClock(MK_OPP_SNAP.ts || oppPageAt) + (oppPageSrc ? ' · 榜单：' + oppPageSrc : '') +
      ' · 本页每 8 秒自己刷（不依赖雷达页签是否开着）'));
    if (oppPageErr) list.appendChild(el('div', 'scr-empty-small', '⚠ ' + oppPageErr));    if (!arr.length) {
      list.appendChild(el('div', 'scr-empty', '还没拉到在拉涨的票：开盘后这里每 8 秒扫一次全市场涨幅榜，涨幅 >0 的会自动进池。'));
      return;
    }
    const scored = mkOppScoreAll(arr, { boards: MK_OPP_SNAP.boards, zt: MK_ZT_SNAP });
    const acts = { board: 0, seal: 0, chase: 0, dip: 0, watch: 0, avoid: 0 };
    scored.forEach(z => { if (acts[z.r.act] != null) acts[z.r.act]++; });
    const tt = { A: 0, B: 0, C: 0, D: 0 };
    arr.forEach(x => { if (tt[x.tier] != null) tt[x.tier]++; });   // 分档直接从池子数，不信二手计数
    const sum = el('div', 'opp-pg-sum');
    ['A', 'B', 'C', 'D'].forEach(k => {
      if (!tt[k]) return;
      const g = el('span', 'rd-opp-tag rd-t' + k, k + ' ' + tt[k]);
      g.title = k + ' 档 = ' + (TIER_MINI[k] || '') + '，共 ' + tt[k] + ' 只';
      sum.appendChild(g);
    });
    ['board', 'seal', 'chase', 'dip', 'watch', 'avoid'].forEach(k => {
      if (!acts[k]) return;
      const c = el('span', 'mk-act mk-act-' + k, MK_ACT[k].t + ' ' + acts[k]);
      c.title = MK_ACT[k].d;
      sum.appendChild(c);
    });
    const sb = el('button', 'scr-refresh opp-pg-sort', oppPageSort === 'score' ? '排序：评分 ⇄' : '排序：涨幅 ⇄');
    sb.title = '评分＝能不能参与 / 以什么方式参与；涨幅＝今日强弱。点了立刻重排（记住选择）';
    sb.addEventListener('click', () => {
      oppPageSort = oppPageSort === 'score' ? 'pct' : 'score';
      try { localStorage.setItem('scr_opp_sort', oppPageSort); } catch (e2) { wbWarn(e2) }
      paintOppPage(true);
    });
    sum.appendChild(sb);
    list.appendChild(sum);
    const rows = scored.slice();
    if (oppPageSort === 'pct') rows.sort((a, b) => Number(b.x.pct) - Number(a.x.pct));
    rows.slice(0, 40).forEach(({ x, r }) => {
      const row = rowHtml(x, '换手 ' + fmt(x.turn, 1) + '%', '市值 ' + fmt((Number(x.mcap) || 0) / 1e8, 1) + ' 亿', true);
      const sc = row.querySelector('.scr-score');
      if (sc) { sc.textContent = r.s; sc.className = 'scr-score ' + scoreCls(r.s); sc.title = '打分 ' + r.s + '/100　' + r.say; }
      row.title = '点击看 K 线 ｜ ' + mkC6(x.code) + ' ' + (x.name || '') + ' ｜ 打分 ' + r.s + '/100（动能30+量价25+市值15+共振15+早板10−风险）' +
        '\n加分项：' + r.why.join(' · ') + (r.risk.length ? '\n风险项：' + r.risk.join(' · ') : '') + '\n本地规则相对排序，不是投资建议';
      const line = el('div', 'opp-line');
      line.appendChild(el('span', 'mk-act mk-act-' + r.act, MK_ACT[r.act].t));
      line.appendChild(el('span', 'opp-why', r.say + (r.risk.length ? '　⚠ ' + r.risk.join(' · ') : '')));
      row.appendChild(line);
      list.appendChild(row);
    });
    list.appendChild(el('div', 'scr-sample', '打分 = 动能30 + 量价25 + 市值15 + 共振15 + 早板10 − 风险（ST/爆量/连板/冲高回落/连阴）；' +
      '只回答"能不能参与、以什么方式参与"，是**本地规则相对排序**，不构成买卖建议。这里展示前 40 只，池内全程在雷达页签可见。'));
    // 重建后把滚动位置放回去（定时刷新不打断阅读；切页签时归零，标题/档位条一定看得见）
    hosts.forEach((h, i) => { if (h.scrollTop !== keeps[i]) h.scrollTop = keeps[i]; });
  };

  const renderSentiment = () => {
    if (!upList.length && !downList.length) {
      list.appendChild(el('div', 'scr-empty', '暂无数据，点击「刷新行情」扫描全市场。'));
      return;
    }
    const s = computeSentiment();
    // 2026-10-14 二次修正：机会池已从本页签**拆出去单开一页**（「🚀 机会池」，排在「情绪」左边），
    // 所以这里回归单栏（原来的 .scr-split 左池右情绪会让两半都变窄）。
    const L = list;            // 以下内容全部进本页签单栏
    // ★2026-10-15：模式与数据时间（盘中＝每 60 秒重扫；休市＝固定收盘快照）
    L.appendChild(el('div', 'scr-sample', dataStamp()));
    // 休市＝"固定分析面板"：补一块收盘总结，一眼看完今天（不再反复请求）
    if (!isTradingTime()) {
      const nZt = ztPool.length;
      const maxBoard = nZt ? Math.max.apply(null, ztPool.map(x => Number(x.days) || 0)) : 0;
      const bdSum = s.breadth || {};
      const lead = (MK_OPP_SNAP.boards || []).slice()
        .filter(b => Number(b.p) > 0).sort((a, b) => Number(b.p) - Number(a.p)).slice(0, 3)
        .map(b => b.n + ' +' + fmt(b.p) + '%').join('、');
      L.appendChild(el('div', 'scr-verdict',
        '📊 收盘总结：真涨停 ' + (nZt || '--') + ' 家' + (maxBoard ? '（最高 ' + maxBoard + ' 板）' : '') +
        '　中位涨幅 ' + ((Number(bdSum.median) || 0) >= 0 ? '+' : '') + fmt(bdSum.median) + '%' +
        (bdSum.ok === false ? '（⚠样本浅，不判定）' : '') +
        (lead ? '　领涨板块 ' + lead : '') +
        '　—— 收盘后本页不再自动更新，开盘（09:15）恢复每 60 秒重扫。'));
    }
    // 情绪总览卡
    const cards = el('div', 'scr-cards');
    const card = (label, val, color) => {
      const c = el('div', 'scr-card');
      c.appendChild(el('span', 'scr-card-label', label));
      const v = el('span', 'scr-card-val', val);
      if (color) v.style.color = color;
      c.appendChild(v);
      return c;
    };
    // 2026-10-14：「上涨/下跌家数」在"两端各取 2 页"的样本口径下恒为 200/200（页签自己都标了
    // 「不可外推为全市场」），摆在最显眼处反而是误导 ⇒ 换成真·全市场涨停池 + 最高连板高度；
    // 池子拿不到时退回样本口径并明确标注来源。
    const hasZt = ztPool.length > 0;
    if (hasZt) {
      const ztBoard = Math.max.apply(null, ztPool.map(x => Number(x.days) || 0));
      cards.appendChild(card('真·涨停', ztPool.length, '#e5484d'));
      cards.appendChild(card('最高连板', ztBoard + ' 板', '#e5484d'));
      cards.appendChild(card('样本涨停', s.limitUp, '#8a94a6'));
      cards.appendChild(card('样本跌停', s.limitDown, '#8a94a6'));
    } else {
      cards.appendChild(card('样本涨停', s.limitUp, '#e5484d'));
      cards.appendChild(card('样本跌停', s.limitDown, '#2ebd85'));
    }
    // 市场温度 = 样本中位涨跌幅（旧版是 up/total，因两端各取 2 页而恒为 50%）
    const b = s.breadth || {};
    const med = Number(b.median) || 0;
    const medCard = card('中位涨幅', (med >= 0 ? '+' : '') + fmt(med, 2) + '%' + (b.ok === false ? ' ⚠' : ''), mkColor(med));
    medCard.title = '样本 ' + (b.n || 0) + ' 只里「涨幅榜第 ' + (b.k || 0) + ' 名」与「跌幅榜第 ' + (b.k || 0) +
      ' 名」的中点：最强的一批还在涨多少、最弱的一批跌到哪。等权口径、不受极值影响；' +
      '两侧**等深**才准（深度不一样这个数会虚高）。' +
      (b.ok === false ? ' ⚠ 此刻两侧只取到各 ' + (b.k || 0) + ' 只（涨 ' + (b.upSide || 0) + ' / 跌 ' + (b.downSide || 0) + '），样本太浅，已暂停判定。' : '');
    cards.appendChild(medCard);
    L.appendChild(cards);

    // 情绪解读（用中位涨幅判定，避免"涨跌家数各半"的恒定中性）
    const temp = med;
    const verdict = el('div', 'scr-verdict',
      temp >= 1 ? '🔥 市场情绪偏热：中位个股涨逾 1%，赚钱效应扩散，注意追高风险。' :
      temp <= -1 ? '🧊 市场情绪偏冷：中位个股跌逾 1%，亏钱效应明显，防守为主，等待企稳信号。' :
      '⚖️ 市场情绪中性：中位个股涨跌在 ±1% 内，结构性行情，精选个股。');
    L.appendChild(verdict);
    // 样本说明（诚实标注统计口径）
    const seenSet = new Set(upList.concat(downList).map(x => x.code));
    L.appendChild(el('div', 'scr-sample',
      '统计口径：涨幅榜 + 跌幅榜共扫描 ' + seenSet.size + ' 只样本（' +
      ((upList[0] && upList[0].src === 'sina') ? '新浪实时榜兜底' : '东方财富') + '，各 2 页），非全市场精确值；' +
      '中位涨幅＝「涨幅榜第 ' + (b.k || 0) + ' 名」与「跌幅榜第 ' + (b.k || 0) + ' 名」的中点（两侧等深）' +
      (b.ok === false ? '，⚠ 此刻样本太浅已暂停判定' : '') + '；' +
      '其中涨停 ' + (b.limitUp || 0) + ' / 跌停 ' + (b.limitDown || 0) +
      '，涨逾2% ' + (b.strongUp || 0) + ' / 跌逾2% ' + (b.strongDown || 0) +
      '。注：样本近似涨跌各半，故「涨跌家数」不可外推为全市场；真·全市场口径看上方「真·涨停 / 最高连板」。'));

    // 领涨/领跌
    const twoCol = el('div', 'scr-two');
    const col = (title, arr, color) => {
      const d = el('div', 'scr-col');
      d.appendChild(el('div', 'scr-col-title', title));
      if (!arr.length) d.appendChild(el('div', 'scr-empty-small', '暂无'));
      arr.slice(0, 8).forEach(r => d.appendChild(rowHtml(r, '换手 ' + fmt(r.turn, 1) + '%')));
      return d;
    };
    twoCol.appendChild(col('🏆 领涨榜', s.topPct, '#e5484d'));
    twoCol.appendChild(col('📉 领跌榜', s.bottomPct, '#2ebd85'));
    L.appendChild(twoCol);

    // 涨停梯队打分（基础版，即时计算无需K线）：换手25 + 市值20 + 板块热度20 + 榜位35，满分100
    const uniqUp = [...new Map(upList.map(x => [x.code, x])).values()];
    const zt = uniqUp.filter(x => (Number(x.pct) || 0) >= 9.8).slice(0, 12);
    if (zt.length) {
      const hotmap = {};
      zt.forEach(x => { const k = (x.name || '').slice(0, 2); hotmap[k] = (hotmap[k] || 0) + 1; });
      L.appendChild(el('div', 'scr-sec-title', '🔥 涨停梯队打分（换手25 + 市值20 + 板块热度20 + 榜位35，满分100）'));
      zt.forEach(x => {
        const hs = Number(x.turn) || 0;
        const mcap = Number(x.mcap) || 0;
        const hot = hotmap[(x.name || '').slice(0, 2)] || 1;
        const pos = Math.max(0, 35 - uniqUp.indexOf(x) * 3);   // 涨幅榜越靠前强度越高
        let sc = 0;
        if (hs >= 5 && hs <= 15) sc += 25; else if (hs >= 2 && hs < 5) sc += 15; else if (hs > 15 && hs <= 25) sc += 15; else if (hs < 2) sc += 10; else sc += 12;
        if (mcap < 50e8) sc += 20; else if (mcap < 100e8) sc += 16; else if (mcap < 200e8) sc += 10; else sc += 4;
        if (hot >= 5) sc += 20; else if (hot >= 3) sc += 14; else if (hot === 2) sc += 8; else sc += 4;
        sc += pos;
        sc = Math.min(100, sc);
        const row = rowHtml(x,
          '换手 ' + fmt(hs, 1) + '%',
          mcap > 0 ? '市值 ' + fmt(mcap / 1e8, 0) + '亿' : null, true);
        const box = row.querySelector('.scr-score');
        if (box) {
          box.textContent = sc;
          box.className = 'scr-score ' + scoreCls(sc);
          box.title = '涨停打分 ' + sc + '/100（换手/市值/板块热度/榜位）';
        }
        L.appendChild(row);
      });
    }
  };

  const renderRebound = () => {
    if (!r60List.length) {
      // ★2026-10-16：说清"为什么没有"，别只让人点刷新 —— 东财不通时 r60 靠本地按日K算，
      //   要是连跌幅榜都拿不到，那就是整条网络断了，点刷新也没用。
      list.appendChild(el('div', 'scr-empty',
        '暂无 60 日跌幅榜数据' +
        (downList.length ? '（跌幅榜有 ' + downList.length + ' 只，但本地算 r60 失败：日K 取不到）'
                         : '（涨幅/跌幅榜都没取到，网络可能整条断了）') +
        '，点「🔄 刷新行情」重扫。'));
      return;
    }
    const rows = computeRebound();
    list.appendChild(el('div', 'scr-sec-title', '🔄 超跌反弹候选（60日跌幅深 + 今日企稳，前 30 · 右侧徽章为量化打分，满分100）'));
    list.appendChild(el('div', 'scr-sample', dataStamp()));
    if (!rows.length) {
      list.appendChild(el('div', 'scr-empty', '当前未筛选出符合条件的超跌反弹标的。'));
      return;
    }
    rows.forEach(r => {
      const r60 = Number(r.r60) || 0;
      list.appendChild(rowHtml(r,
        '60日 ' + fmt(r60, 1) + '%',
        '换手 ' + fmt(r.turn, 1) + '%', true));
    });
    scoreBatch(rows, 'rebound');   // 异步拉日K打分
    list.appendChild(el('div', 'scr-tip', '💡 打分 = 超跌深度30 + 企稳确认35 + 反转催化20 + 风控15。策略：跌透 + 企稳 + 资金回头，博 5~15% 反弹。非投资建议，注意止损。'));
  };

  const renderBreakout = () => {
    if (!upList.length) {
      list.appendChild(el('div', 'scr-empty', '暂无数据，点击「刷新行情」扫描全市场。'));
      return;
    }
    const pool = brPoolList();
    if (!pool.length) {
      list.appendChild(el('div', 'scr-empty', '当前未筛选出符合条件的标的（今日涨幅≥2% 的非封板票为空）。'));
      return;
    }
    list.appendChild(el('div', 'scr-sec-title',
      '🚀 波段启动候选（60 日位置 <' + BR.POS_MAX + '% 且 距 MA20 在 ' + BR.MA20_MIN + '%~+' + BR.MA20_MAX + '% · 按"位置最低"排序 · 参考 止盈 +' + BR.TP + '% / 止损 ' + BR.SL + '%）'));
    const note = el('div', 'scr-tip', '⏳ 正在按「低位 + 不追高」筛选：拉 ' + pool.length + ' 只日K 算 60 日位置 / 距 MA20 / 量比…');
    const box = el('div', 'scr-list-inner');
    list.appendChild(el('div', 'scr-sample', dataStamp()));
    list.appendChild(note);
    list.appendChild(box);
    brEnrich(pool, box, note);
  };
  // 异步：拉日K → 算特征 → 过滤排序 → 画行（徽章＝形态分，只作参考，不再是排序依据）
  const brEnrich = async (pool, box, note) => {
    const feats = {};
    const CH = 20;
    for (let i = 0; i < pool.length; i += CH) {
      if (disposed) return;
      const chunk = pool.slice(i, i + CH);
      let klMap = null;
      try {
        const res = await K.kline.batch(chunk.map(r => r.code), 120);
        if (res && res.ok && res.data) klMap = res.data;
      } catch (e) { wbWarn(e) }
      if (disposed) return;
      if (!klMap) {
        // K线接口不可用（GUI 未重启 / main.js 未加载）⇒ 老实退回"按涨幅列"，并说明没做低位筛选
        note.className = 'scr-tip bad';
        note.textContent = '⚠ K线接口不可用（需重启过 GUI 的 main.js）⇒ 本次只按涨幅列出，未做低位筛选';
        pool.slice(0, BR.SHOW).forEach(s => box.appendChild(rowHtml(s, '换手 ' + fmt(s.turn, 1) + '%', null, false)));
        return;
      }
      chunk.forEach(s => { const f = brFeature(klMap[s.code], s.price); if (f) feats[s.code] = f; });
    }
    if (disposed) return;
    let rows = pool
      .filter(s => feats[s.code] && feats[s.code].pos60 < BR.POS_MAX &&
        feats[s.code].distMA20 <= BR.MA20_MAX && feats[s.code].distMA20 >= BR.MA20_MIN)
      .sort((a, b) => feats[a.code].pos60 - feats[b.code].pos60)
      .slice(0, BR.SHOW);
    let relaxed = '';
    if (!rows.length) {
      relaxed = '（今日没有"低位且贴近 MA20"的票 ⇒ 放宽为"按贴近 MA20 排序"）';
      rows = pool.filter(s => feats[s.code])
        .sort((a, b) => Math.abs(feats[a.code].distMA20) - Math.abs(feats[b.code].distMA20))
        .slice(0, BR.SHOW);
    }
    note.className = 'scr-tip';
    note.textContent = '✅ 从 ' + pool.length + ' 只预选里筛出 ' + rows.length + ' 只' + relaxed +
      '　口径：60 日位置 <' + BR.POS_MAX + '% 且 距 MA20 在 ' + BR.MA20_MIN + '% ~ +' + BR.MA20_MAX +
      '% 之间（回测：止盈 40.0% / 止损 20.2% / 单笔期望 +2.99% · 徽章＝形态分仅供参考）';
    box.innerHTML = '';
    rows.forEach(s => {
      const f = feats[s.code];
      const row = rowHtml(s,
        '位置 ' + fmt(f.pos60, 0) + '% · 距MA20 ' + (f.distMA20 >= 0 ? '+' : '') + fmt(f.distMA20, 1) + '%',
        '量比 ' + fmt(f.vr, 2) + ' · 止盈 +' + BR.TP + '% / 止损 ' + BR.SL + '%', true);
      box.appendChild(row);
      const b = row.querySelector('.scr-score');
      if (b) {
        const sc = analyzeB({ mcap: Number(s.mcap) || 0, turn: Number(s.turn) || 0, main: Number(s.main) || 0, mainKnown: s.main != null }, f.raw);
        if (!sc || !Number.isFinite(sc.total)) {
          b.textContent = '—'; b.className = 'scr-score bad';
          b.title = '形态分：当前不是趋势启动形态（S5）';
        } else {
          b.textContent = sc.total; b.className = 'scr-score ' + scoreCls(sc.total);
          b.title = '形态分 ' + sc.total + '/100（方向' + sc.scoreDir + '/回调' + sc.pull + '/资金' + sc.scoreFund + '/安全' + sc.scoreSafe + '）' +
            '　⚠ 这是"趋势突破"口径，回测显示它与后续 5 日收益**负相关**，只作参考；本页排序用的是「位置最低」';
        }
      }
    });
  };

  // ---- 数据新鲜度：盘中密集扫 / 休市固定快照（★2026-10-15 用户要求）----
  // 用户原话："这些东西应该是开盘的时候进入密集工作，不开盘就是固定的分析面板总结"。
  // 所以：**开盘**＝每 60 秒自动重扫（只有正看着这三个数据页时才扫，避免后台白拉）；
  //       **休市**＝当天只扫一次拿收盘口径，之后**冻住**当固定分析面板（页头写明数据时间，别让人以为是实时）。
  const SCAN_TTL_LIVE = 60000;              // 盘中：数据超过 60 秒就重扫
  const SCAN_TTL_CLOSED = 12 * 3600e3;      // 休市：半天内不重复扫（当天收盘数据扫一次就够）
  let scanTimer = null;
  const dataAge = () => (ts ? Date.now() - ts : Infinity);
  const needScan = () => (!loading && (isTradingTime() ? dataAge() > SCAN_TTL_LIVE : dataAge() > SCAN_TTL_CLOSED));
  const ensureFresh = async () => { if (needScan()) await scan(); };
  const isToday = (t) => !!t && new Date(t).toDateString() === new Date().toDateString();
  // 页头那一行"现在是什么模式、数据是几点的"
  const dataStamp = () => {
    const live = isTradingTime();
    const head = live ? '🟢 盘中 · 每 60 秒自动重扫' : '📊 收盘快照（最近一个交易日的收盘口径）· 收盘后不再自动更新';
    const when = ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '--';
    return head + '　本轮取数 ' + when + (ts && !isToday(ts) ? '　⚠ 不是今天的（开盘后会自动补扫）' : '');
  };

  // ---- 扫描全市场 ----
  const scan = async () => {
    if (loading) return;
    loading = true;
    refreshBtn.disabled = true;
    refreshBtn.textContent = '⏳ 扫描中…';
    status.textContent = '正在拉取全市场涨幅榜 / 跌幅榜（东方财富）…';
    // ★2026-10-16：**不再先清空列表** —— 东财不通时这一趟要等满 20 秒外层超时，
    //   先清空的话整页空白 20 秒，看着就是"卡在扫描中"（用户截图里那个状态）。现在保留上一屏数据，
    //   扫描完由 render() 整页重画。
    try {
      const [upRes, downRes, r60Res] = await Promise.all([
        K.market.rank({ type: 'up', pages: 2 }),
        K.market.rank({ type: 'down', pages: 2 }),
        K.market.rank({ type: 'down', pages: 4, sort: 'r60' })   // 真·60日跌幅榜（f24 升序）
      ]);
      if (disposed) return;   // 场景已切走：丢弃结果
      upList = (upRes && upRes.list) || [];
      downList = (downRes && downRes.list) || [];
      r60List = (r60Res && r60Res.list) || [];
      ts = Date.now();
      const fromCache = (upRes && upRes.fromCache) || (downRes && downRes.fromCache) ||
        (r60Res && r60Res.fromCache);
      // 2026-10-14：东财 clist 被掐时主进程只会回放缓存 —— 缓存是"上一轮的榜"，
      // 对"波段启动 / 超跌反弹"这种当天信号几乎没用。这里补一层实时榜兜底（纯本地脚本，不耗 token）。
      let upSrc = '', downSrc = '';
      if (!upList.length || (upRes && upRes.fromCache)) {
        const fb = await mkPyRun(['--rank', 'up', '--pages', '2']);
        if (disposed) return;
        if (fb && fb.ok && fb.list && fb.list.length) { upList = fb.list; upSrc = fb.src === 'sina' ? '新浪' : '东财'; }
      }
      if (!downList.length || (downRes && downRes.fromCache)) {
        const fb = await mkPyRun(['--rank', 'down', '--pages', '2']);
        if (disposed) return;
        if (fb && fb.ok && fb.list && fb.list.length) { downList = fb.list; downSrc = fb.src === 'sina' ? '新浪' : '东财'; }
      }
      // ★2026-10-16：**60 日跌幅榜的本地兜底**（原来这一路完全没有兜底 —— 东财一挂，
      //   「🔄 超跌反弹」就永远是空的：新浪的榜行 `r60=null`，给不出 60 日涨跌幅）。
      //   做法：拿跌幅榜里那些票，批量取 120 根前复权日K，本地算 `r60 = 现价/60交易日前收盘-1`。
      //   腾讯日K 这条路是通的（面板其余取数都靠它），所以超跌反弹从此**不依赖东财**。
      let r60Src = '';
      if (!r60List.length && downList.length) {
        const cand = downList.slice(0, 90);
        const klMap = {};
        try {
          for (let i = 0; i < cand.length; i += 24) {
            const chunk = cand.slice(i, i + 24);
            const res = await K.kline.batch(chunk.map(x => x.code), 120);
            if (disposed) return;
            if (res && res.ok && res.data) Object.keys(res.data).forEach(k => { klMap[k] = res.data[k]; });
          }
        } catch (e) { wbWarn(e) }
        const local = [];
        cand.forEach(x => {
          const kl = klMap[x.code];
          if (!kl || kl.length < 62) return;
          const c0 = Number(kl[kl.length - 61][2]), c1 = Number(kl[kl.length - 1][2]);
          if (!c0 || !c1) return;
          local.push(Object.assign({}, x, { r60: (c1 / c0 - 1) * 100, r60Local: true }));
        });
        if (local.length) { r60List = local; r60Src = '本地按日K算'; }
      }
      // ★2026-10-16 第三级兜底：**本地扫自己盯的板块**（完全不依赖东财）。
      //   每轮推进 96 只（实测 150 只 1.4s），约 10 轮扫完 940 只；扫过的当天会命中 kline_cache ⇒ 之后秒回。
      if (!r60List.length && R60_UNIVERSE.length) {
        const added = await sweepR60Local();
        if (disposed) return;
        const rowsLocal = await r60LocalRows();
        if (disposed) return;
        if (rowsLocal.length) {
          r60List = rowsLocal;
          r60Src = '本地扫板块 ' + Object.keys(r60Local).length + ' 只候选' + (added ? '（本轮+' + added + '）' : '');
        }
      }
      const live = upSrc || downSrc;
      // 真·涨停池（全市场，含连板数）：情绪页签的"涨停数/连板高度"用它，比样本口径准
      const fbz = await mkPyRun(['--zt']);
      if (disposed) return;
      if (fbz && fbz.ok && fbz.list && fbz.list.length) {
        ztPool = fbz.list;
        // 顺带喂给机会池打分（连板高度是扣分项）：代码 -> 连板数
        try {
          MK_ZT_SNAP = {};
          ztPool.forEach(x => { const c = String(x.code || '').replace(/\.(SH|SZ|BJ)$/i, ''); if (c) MK_ZT_SNAP[c] = Number(x.days) || 1; });
        } catch (e) { wbWarn(e) }
      }
      status.textContent = (fromCache && !live ? '📦 网络受限，使用本地缓存数据 · ' : '') +
        '已扫描 ' + (upList.length + downList.length) + ' 只' + (live ? '（实时兜底·' + live + '）' : '') +
        ' + 60日跌幅榜 ' + r60List.length + ' 只' +
        (r60Src ? '（' + r60Src + '）' : (r60List.length && r60Res && r60Res.fromCache ? '（缓存）' : '')) +
        ' + 涨停池 ' + ztPool.length + ' 家' +
        '（' + new Date(ts).toLocaleTimeString('zh-CN', { hour12: false }) + '）· 已屏蔽 创业板(300/301)·科创板(688/689)·北交所(43/83/87/88/920)（仅作板块参考）· 点击股票联动 K线';
      render();
    } catch (ex) {
      status.textContent = '扫描失败：' + (ex && ex.message || ex);
      // ★2026-10-16：**失败也要让页面有东西看**（原来失败时因为开头清空过列表，整页空白）
      try { render(); } catch (e2) { wbWarn(e2) }
    } finally {
      // ★2026-10-16：收尾放 finally —— 原来那几处 `if (disposed) return` 会**跳过**下面三行，
      //   一旦中途返回，按钮就永远停在「⏳ 扫描中…」、`loading` 永远为 true ⇒ 之后所有自动重扫全被拦住。
      loading = false;
      refreshBtn.disabled = false;
      refreshBtn.textContent = '🔄 刷新行情';
    }
  };

  // 秒开：先用本地缓存的最近一次排名渲染（不联网），再后台扫描刷新
  const paintCached = async () => {
    try {
      const [up, down] = await Promise.all([
        K.market.rankCached('up'),
        K.market.rankCached('down')
      ]);
      if (disposed) return;
      if ((up && up.list && up.list.length) || (down && down.list && down.list.length)) {
        upList = (up && up.list) || [];
        downList = (down && down.list) || [];
        ts = Date.now();
        status.textContent = '📦 已显示本地缓存行情（' +
          new Date((up && up.ts) || (down && down.ts) || Date.now()).toLocaleTimeString('zh-CN', { hour12: false }) +
          '），正在后台刷新…';
        render();
      } else {
        // 无缓存（首次使用）：旧版这里什么都不画，而 scan() 要联网数秒 ⇒ 那几秒是纯空白，
        // 看着像"坏了"。现在先给一个明确的加载态。
        status.textContent = '⏳ 首次加载：正在扫描全市场行情，请稍候…';
        render();
      }
    } catch (e) { wbWarn(e) }
  };

  // 启动：先画本地缓存，再自动扫描一次；随后装上「🔔 提示」的规则盯盘（读记忆表规则 + 首检 + 20 秒自检）
  paintCached();
  scan();
  alertLoadLog();
  alertLoadRules().then(() => {
    if (disposed) return;
    syncAlertBadge();
    if (tab === 'alert') renderAlert();
    alertCheck(isTradingTime());   // 交易时段内才判定；休市只取一次数把"当前值"填上
  });
  alertTimer = setInterval(alertTick, 20000);
  // ★2026-10-15「开盘密集 / 休市固定」的自动重扫：每 20 秒看一眼要不要补数（真正的节流在 needScan 里：
  //   盘中 >60 秒才重扫、休市只补"不是今天"的那一次），而且**只有正看着数据页时才扫**（不看就不白拉）。
  scanTimer = setInterval(() => {
    if (disposed || loading) return;
    if (tab !== 'sentiment' && tab !== 'rebound' && tab !== 'breakout') return;
    // 收盘补扫一次：15:05 之后手上数据还是"今天盘中"的（<15:00）⇒ 补一次拿收盘终值，之后彻底冻住
    const bj = (t) => { const d = new Date(t + 8 * 3600e3); return d.getUTCHours() * 100 + d.getUTCMinutes(); };
    if (!isTradingTime() && bj(Date.now()) >= 1505 && ts && isToday(ts) && bj(ts) < 1500) { scan(); return; }
    if (needScan()) scan();
  }, 20000);

  // ---- 残留调试探针清扫（2026-10-14 用户报「左下角有个 PROBE…」）----
  // 来历：10:30 调面板布局时用一段**临时**探针在 <body> 上挂了个 position:fixed 的 DIV，每几秒刷新
  //   "win=… dpr=… grid=… | 趋势看板=… | 板块推荐=…" 这行面板尺寸。**探针代码本身早已删掉**，
  //   但「刷新面板」是**重新注入脚本、不重载页面** ⇒ 那个 setInterval 还活在页面里，隔一阵就把 DIV 挂回来。
  // 修法：做一次窄口径清扫，口径小到不可能误伤正常元素 —— 只删「body 直接子级 + 无 class + 无子元素
  //   + position:fixed + 文本以 "PROBE " 开头」的节点；每 5 秒扫一次，外挂探针再冒头也会被立刻清掉。
  //   （彻底清掉的办法仍是整页重载/GUI 重启，但那样要打断用户；这个守卫 5 秒内自愈、不用他动手。）
  const sweepProbe = () => {
    if (disposed) return;
    document.querySelectorAll('body > div').forEach(n => {
      if (n.className || n.children.length) return;
      if ((n.textContent || '').slice(0, 6) !== 'PROBE ') return;
      if (getComputedStyle(n).position !== 'fixed') return;
      n.remove();
    });
  };
  sweepProbe();
  const probeTimer = setInterval(sweepProbe, 15000);   // ★2026-10-16：5 秒 → 15 秒（只是防历史探针残留，不用这么勤）

  // 场景隔离：切走场景时停止后续渲染，并清掉盯盘定时器（check-gui 第 4 项）
  return () => {
    disposed = true;
    stopRadar();
    stopOppPage();
    if (probeTimer) clearInterval(probeTimer);
    if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
    if (statusMo) { try { statusMo.disconnect(); } catch (e) { wbWarn(e) } statusMo = null; }
    if (alertTimer) { clearInterval(alertTimer); alertTimer = null; }
  };
};
