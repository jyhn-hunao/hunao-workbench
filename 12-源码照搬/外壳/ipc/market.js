// ipc/market.js —— 由 工具\ipc-split.mjs 从 main.js 搬出（2026-11-27 · M2 第四刀）
//
// 只负责「把 IPC 通道接到 service 上」；service 实例、常量、日志一律经 ctx 进来，
// ⛔ 不 require('../main')（会循环），⛔ 不在这里 new 任何 service（退出清理要拿同一个对象）。
// 搬出的 45 个通道：stock:mem:add stock:mem:list stock:mem:update stock:mem:delete stock:chat:create stock:chat:list stock:chat:messages stock:chat:send stock:chat:delete stock:chat:rename stock:watch:set stock:watch:list stock:watch:remove stock:pos:set stock:pos:list stock:pos:update stock:pos:remove stock:trade:buy stock:trade:sell stock:trade:close stock:trade:list stock:trade:stats stock:fee:get stock:fee:set stock:quote:cache stock:quote:latest stock:kline:cache stock:kline:latest stock:sector:daily:set stock:sector:daily:get stock:sector:daily:history stock:acct:init stock:acct:cash stock:acct:account stock:acct:set-total stock:acct:set-cash stock:acct:adjust stock:acct:snapshot stock:acct:snapshots stock:script:run stock:quote:realtime stock:kline:history stock:kline:batch stock:market:rank stock:market:rankCached

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain
  const stockStore = ctx.stockStore;
  const normScenario = ctx.normScenario;
  const { spawn } = require('child_process');
  const warnOnce = ctx.warnOnce;
  const PYTHON = ctx.PYTHON;
  const klineCacheFresh = ctx.klineCacheFresh;
  // ↓↓↓ 以下语句从 main.js 原样搬出，改动请回原注释核对语义
  ipcMain.handle('stock:mem:add', (e, m) => stockStore.addMemory(Object.assign({}, m || {}, { scenario: normScenario(m && m.scenario) })));
  ipcMain.handle('stock:mem:list', (e, kind, scenario) => stockStore.listMemories(kind, normScenario(scenario)));
  ipcMain.handle('stock:mem:update', (e, id, patch) => stockStore.updateMemory(id, patch));
  ipcMain.handle('stock:mem:delete', (e, id) => stockStore.deleteMemory(id));
  ipcMain.handle('stock:chat:create', (e, scenario, title) => stockStore.createSession(normScenario(scenario), title));
  ipcMain.handle('stock:chat:list', (e, scenario) => stockStore.listSessions(normScenario(scenario)));
  ipcMain.handle('stock:chat:messages', (e, sid) => stockStore.getMessages(sid));
  ipcMain.handle('stock:chat:send', (e, sid, role, content) => stockStore.addMessage(sid, role, content));
  ipcMain.handle('stock:chat:delete', (e, sid) => stockStore.deleteSession(sid));
  ipcMain.handle('stock:chat:rename', (e, sid, title) => stockStore.renameSession(sid, title));
  ipcMain.handle('stock:watch:set', (e, code, name) => stockStore.setWatch(code, name));
  ipcMain.handle('stock:watch:list', () => stockStore.listWatch());
  ipcMain.handle('stock:watch:remove', (e, code) => stockStore.removeWatch(code));
  ipcMain.handle('stock:pos:set', (e, code, name, shares, cost) => stockStore.setPosition(code, name, shares, cost));
  ipcMain.handle('stock:pos:list', () => stockStore.listPositions());
  ipcMain.handle('stock:pos:update', (e, code, patch) => stockStore.updatePosition(code, patch));
  ipcMain.handle('stock:pos:remove', (e, code) => stockStore.removePosition(code));
  ipcMain.handle('stock:trade:buy', (e, code, name, shares, price) => stockStore.buyStock(code, name, shares, price));
  ipcMain.handle('stock:trade:sell', (e, code, name, shares, price) => stockStore.sellStock(code, name, shares, price));
  ipcMain.handle('stock:trade:close', (e, code, price) => stockStore.closePosition(code, price));
  ipcMain.handle('stock:trade:list', (e, limit) => stockStore.listTrades(limit));
  ipcMain.handle('stock:trade:stats', () => stockStore.tradeStats());
  ipcMain.handle('stock:fee:get', () => stockStore.getFeeConfig());
  ipcMain.handle('stock:fee:set', (e, patch) => stockStore.setFeeConfig(patch));
  ipcMain.handle('stock:quote:cache', (e, code, payload) => stockStore.cacheQuote(code, payload));
  ipcMain.handle('stock:quote:latest', (e, code) => stockStore.latestQuote(code));
  ipcMain.handle('stock:kline:cache', (e, code, period, payload) => stockStore.cacheKline(code, period, payload));
  ipcMain.handle('stock:kline:latest', (e, code, period) => stockStore.latestKline(code, period));
  ipcMain.handle('stock:sector:daily:set', (e, market, date, snapshots) => {
    // snapshots = { sectorId: { avg, up, down, quotes } }
    if (!snapshots || typeof snapshots !== 'object') return { ok: false };
    Object.keys(snapshots).forEach(sid => {
      try { stockStore.cacheSectorDaily(market, date, sid, snapshots[sid]); } catch (ex) { warnOnce("main", ex) }
    });
    return { ok: true, n: Object.keys(snapshots).length };
  });
  ipcMain.handle('stock:sector:daily:get', (e, market, date) => stockStore.getSectorDaily(market, date));
  ipcMain.handle('stock:sector:daily:history', (e, market, sectorId, limit) => stockStore.listSectorDaily(market, sectorId, limit));
  ipcMain.handle('stock:acct:init', (e, amount) => stockStore.initCash(amount));
  ipcMain.handle('stock:acct:cash', () => stockStore.getCash());
  ipcMain.handle('stock:acct:account', () => stockStore.getAccount());
  ipcMain.handle('stock:acct:set-total', (e, amount) => stockStore.setTotalAsset(amount));
  ipcMain.handle('stock:acct:set-cash', (e, amount) => stockStore.setCash(amount));
  ipcMain.handle('stock:acct:adjust', (e, delta) => stockStore.adjustCash(delta));
  ipcMain.handle('stock:acct:snapshot', (e, snap) => stockStore.addAssetSnapshot(snap));
  ipcMain.handle('stock:acct:snapshots', (e, limit) => stockStore.listAssetSnapshots(limit));
  ipcMain.handle('stock:script:run', (e, script) => new Promise((resolve) => {
    if (!script || typeof script !== 'string') return resolve({ ok: false, out: '', err: '脚本为空' });
    // 用 utf-8 环境变量避免中文乱码
    const env = Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' });
    const proc = spawn(PYTHON, ['-c', script], { env, windowsHide: true });
    let out = '', err = '';
    proc.stdout.on('data', d => { out += String(d); });
    proc.stderr.on('data', d => { err += String(d); });
    const timer = setTimeout(() => { proc.kill(); resolve({ ok: false, out, err: err + '\n[超时 30s 已终止]' }); }, 30000);
    proc.on('close', code => {
      clearTimeout(timer);
      resolve({ ok: code === 0, out, err });
    });
    proc.on('error', ex => {
      clearTimeout(timer);
      resolve({ ok: false, out, err: String(ex && ex.message || ex) });
    });
  }));
  ipcMain.handle('stock:quote:realtime', (e, codes) => new Promise((resolve) => {
    const list = Array.isArray(codes) ? codes.filter(c => typeof c === 'string' && c) : [];
    if (!list.length) return resolve({ ok: true, quotes: {} });
    const script = `
  import json, requests, concurrent.futures
  def conv(code):
      code = str(code).strip().upper()
      if code.endswith('.SH'): return 'sh' + code[:-3]
      if code.endswith('.SZ'): return 'sz' + code[:-3]
      if code.isdigit():
          return ('sh' if code[0] in '569' else 'sz') + code
      if code.startswith('US'): return 'us' + code[2:]   # 美股：qt.gtimg.cn 要求 usAAPL（代码保持大写）
      if code.startswith('HK'): return 'hk' + code[2:]
      if code.startswith(('SH','SZ')): return code.lower()
      return 'us' + code
  codes = [conv(c) for c in "__CODES__"]
  H = {'User-Agent': 'Mozilla/5.0'}
  def fetch(batch):
      url = 'https://qt.gtimg.cn/q=' + ','.join(batch)
      r = requests.get(url, timeout=8, headers=H)
      r.encoding = 'gbk'
      out = {}
      for line in r.text.strip().split(';'):
          if '=' not in line: continue
          sym = line.split('=')[0].strip()
          if sym.startswith('v_'): sym = sym[2:]
          parts = line.split('=')[1].strip().strip('"').split('~')
          if len(parts) > 45:
              out[sym] = {
                  'name': parts[1], 'price': parts[3], 'preclose': parts[4],
                  'open': parts[5], 'chg': parts[31], 'pct': parts[32],
                  'high': parts[33], 'low': parts[34],
                  'vol': parts[36], 'amount': parts[37], 'turn': parts[38],
                  'mcap': parts[45],
                  'bid': [[parts[9+2*k], parts[10+2*k]] for k in range(5)],
                  'ask': [[parts[19+2*k], parts[20+2*k]] for k in range(5)]
              }
      return out
  batches = [codes[i:i+60] for i in range(0, len(codes), 60)]
  out = {}
  with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
      for r in ex.map(fetch, batches):
          out.update(r)
  print(json.dumps({'ok': True, 'quotes': out}, ensure_ascii=False))
  `;
    const env = Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' });
    const proc = spawn(PYTHON, ['-c', script.replace('"__CODES__"', JSON.stringify(list))], { env, windowsHide: true });
    let out = '', err = '';
    proc.stdout.on('data', d => { out += String(d); });
    proc.stderr.on('data', d => { err += String(d); });
    const timer = setTimeout(() => { proc.kill(); resolve({ ok: false, quotes: {}, err: err + '\n[超时 15s]' }); }, 15000);
    proc.on('close', () => {
      clearTimeout(timer);
      try {
        const data = JSON.parse(out.trim().split('\n').pop());
        resolve(data);
      } catch (ex) {
        resolve({ ok: false, quotes: {}, err: out + err });
      }
    });
    proc.on('error', ex => {
      clearTimeout(timer);
      resolve({ ok: false, quotes: {}, err: String(ex && ex.message || ex) });
    });
  }));
  ipcMain.handle('stock:kline:history', (e, code, period, count, force) => new Promise((resolve) => {
    const sym = String(code || '').trim();
    if (!sym) return resolve({ ok: false, err: 'empty code' });
    const per = ['day', 'week', 'month'].includes(period) ? period : 'day';
    const cnt = Math.max(10, Math.min(500, Number(count) || 120));
    // 1) 先读本地持久缓存（分时周期 force=true 强制拉最新：分时只在当天有效）
    const cached = stockStore.latestKline(sym, per);
    if (!force && klineCacheFresh(cached)) {
      // 分时只在当天有效，缓存里有则带上；没有则置空由前端重取
      return resolve(cached);
    }
    // 2) 未命中 → 请求腾讯接口
    // 代码转腾讯格式：600519 -> sh600519；000001.SH -> sh000001；美股 AAPL -> usAAPL
    let tk = sym.toUpperCase();
    if (tk.endsWith('.SH')) tk = 'sh' + tk.slice(0, -3);
    else if (tk.endsWith('.SZ')) tk = 'sz' + tk.slice(0, -3);
    else if (/^\d+$/.test(tk)) tk = (tk[0] === '6' || tk[0] === '9' ? 'sh' : 'sz') + tk;
    else if (/^(SH|SZ|HK)\d+/.test(tk)) tk = tk.toLowerCase();   // 已带 A股/港股前缀(如 SH600519)
    else tk = 'us' + tk;   // 纯字母美股 ticker（SHOP/USB 等以 sh/us 开头也是美股）
    const fq = 'qfq';   // 前复权
    const script = `
  import json, requests
  # tk 已由 Node 侧转成腾讯格式（sh600519 / usAAPL），这里不再二次转换
  # （之前 conv() 会把小写转大写，腾讯接口大小写敏感导致 K线永远拉空）
  sym = '${tk}'
  H = {'User-Agent': 'Mozilla/5.0'}
  out = {'ok': True, 'code': sym, 'kline': [], 'minute': None, 'date': None}
  try:
      # 日/周/月 K 线（前复权）。主域名偶发 501 反爬（返回 JS 跳转页 → json() 抛错），
      # 自动换备用域名 proxy.finance.qq.com 重试（接口路径一致，返回结构相同）
      host = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get'
      fallback = 'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get'
      node = {}
      for u in [host, fallback]:
          try:
              url = '%s?param=%s,%s,,,%d,%s' % (u, sym, '${per}', ${cnt}, '${fq}')
              d = requests.get(url, timeout=8, headers=H).json()
              node = d.get('data', {}).get(sym, {})
              if isinstance(node, dict) and node:
                  break
              node = {}
          except Exception:
              node = {}
      if isinstance(node, dict):
          key = 'qfq%s' % '${per}' if 'qfq%s' % '${per}' in node else '${per}'
          out['kline'] = node.get(key, [])
  except Exception as ex:
      out['err'] = str(ex)[:200]
  try:
      # 当日分时（data.data 才是数组，data.date 是日期）
      u2 = 'https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=%s' % sym
      m = requests.get(u2, timeout=8, headers=H).json()
      node2 = m.get('data', {}).get(sym, {})
      if isinstance(node2, dict):
          inner = node2.get('data', {})
          if isinstance(inner, dict):
              out['minute'] = inner.get('data', [])
              out['date'] = inner.get('date', '')
  except Exception as ex:
      out['minute'] = None
  print(json.dumps(out, ensure_ascii=False))
  `;
    const env = Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' });
    const proc = spawn(PYTHON, ['-c', script], { env, windowsHide: true });
    let out = '', err = '';
    proc.stdout.on('data', d => { out += String(d); });
    proc.stderr.on('data', d => { err += String(d); });
    const timer = setTimeout(() => { proc.kill(); resolve({ ok: false, err: err + '\n[超时 12s]' }); }, 12000);
    proc.on('close', () => {
      clearTimeout(timer);
      try {
        const data = JSON.parse(out.trim().split('\n').pop());
        // 3) 成功后写入持久缓存（kline 非空才写）
        if (data && data.ok && data.kline && data.kline.length) {
          try { stockStore.cacheKline(sym, per, data); } catch (ex) { warnOnce("main", ex) }
        }
        resolve(data);
      }
      catch (ex) { resolve({ ok: false, err: out + err }); }
    });
    proc.on('error', ex => {
      clearTimeout(timer);
      resolve({ ok: false, err: String(ex && ex.message || ex) });
    });
  }));
  ipcMain.handle('stock:kline:batch', (e, codes, count) => new Promise((resolve) => {
    const list = (Array.isArray(codes) ? codes : []).filter(c => typeof c === 'string' && /^[\w.\-]+$/.test(c)).slice(0, 24);
    if (!list.length) return resolve({ ok: false, data: {} });
    const cnt = Math.max(30, Math.min(180, Number(count) || 120));
    const out = {};
    const need = [];
    list.forEach(code => {
      const cached = stockStore.latestKline(code, 'day');
      // ★2026-10-15：批量路径也要判时效 —— 这里喂的是选股器打分（超跌反弹 / 波段启动的均线、60 日位置），
      //   原来只要求"≥40 根"就算命中 ⇒ 拿到几天前的K线照算，特征全是旧的。
      if (cached && cached.kline && cached.kline.length >= 40 && klineCacheFresh(cached)) out[code] = cached.kline;
      else need.push(code);
    });
    if (!need.length) return resolve({ ok: true, data: out, fromCache: true });
    const tks = need.map(code => {
      let tk = String(code).toUpperCase();
      if (tk.endsWith('.SH')) tk = 'sh' + tk.slice(0, -3);
      else if (tk.endsWith('.SZ')) tk = 'sz' + tk.slice(0, -3);
      else if (/^\d+$/.test(tk)) tk = (tk[0] === '6' || tk[0] === '9' ? 'sh' : 'sz') + tk;
      else if (/^(SH|SZ|HK)\d+/.test(tk)) tk = tk.toLowerCase();
      else tk = 'us' + tk;
      return tk;
    });
    const script = `
  import json, requests, concurrent.futures
  H = {'User-Agent': 'Mozilla/5.0'}
  TKS = ${JSON.stringify(tks)}
  CNT = ${cnt}
  def fetch(tk):
      # 主域名偶发 501 反爬 → 自动换备用域名重试（2026-09-18）
      hosts = ['https://web.ifzq.gtimg.cn/appstock/app/fqkline/get',
               'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get']
      for u in hosts:
          try:
              url = '%s?param=%s,day,,,%d,qfq' % (u, tk, CNT)
              d = requests.get(url, timeout=8, headers=H).json()
              node = d.get('data', {}).get(tk, {})
              if isinstance(node, dict):
                  k = node.get('qfqday') or node.get('day') or []
                  if k:
                      return (tk, k)
          except Exception:
              pass
      return (tk, [])
  with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
      raw = dict(ex.map(fetch, TKS))
  print(json.dumps(raw, ensure_ascii=False))
  `;
    const env = Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' });
    const proc = spawn(PYTHON, ['-c', script], { env, windowsHide: true });
    let outp = '', errs = '';
    proc.stdout.on('data', d => { outp += String(d); });
    proc.stderr.on('data', d => { errs += String(d); });
    const timer = setTimeout(() => { proc.kill(); resolve({ ok: false, data: out, err: errs + ' [batch超时]' }); }, 15000);
    proc.on('close', () => {
      clearTimeout(timer);
      try {
        const raw = JSON.parse(outp.trim().split('\n').pop());
        Object.keys(raw).forEach((tk, i) => {
          const code = need[i];
          if (raw[tk] && raw[tk].length) {
            out[code] = raw[tk];
            try { stockStore.cacheKline(code, 'day', { ok: true, code: tk, kline: raw[tk], minute: [], date: '' }); } catch (ex) { warnOnce("main", ex) }
          }
        });
        resolve({ ok: true, data: out });
      } catch (ex) { resolve({ ok: false, data: out, err: String(ex && ex.message || ex) }); }
    });
    proc.on('error', ex => { clearTimeout(timer); resolve({ ok: false, data: out, err: String(ex && ex.message || ex) }); });
  }));
  ipcMain.handle('stock:market:rank', (e, opts) => new Promise((resolve) => {
    // type: up|down（今日涨跌幅方向）；sort: 'pct'（默认，按今日涨跌幅）| 'r60'（按 60 日涨跌幅）
    const o = Object.assign({ type: 'down', pages: 2, sort: 'pct' }, opts || {});
    // ★ 2026-09-21 字段勘误（实测东财 clist，fltt=2）：
    //   f24 = 60 日涨跌幅（百分比，如 -56.68 即 -56.68%），与腾讯日K实算 60 日涨跌幅 24/25 只精确吻合 → 「超跌」必须用它；
    //   f22 ≠ 60 日涨跌幅（多数标的恒为 0，全市场极值仅 ±2%），旧代码用 f22 且再乘 100，
    //      导致「60日 -11%」实际是 -0.11%，超跌反弹引擎的「超跌深度」从根上就是假的。
    //   fltt=2 已返回百分比，禁止再乘 100。
    const fields = 'f12,f14,f2,f3,f4,f5,f6,f8,f9,f10,f15,f16,f17,f18,f20,f21,f23,f24,f25,f62';
    // 已移除 f22：它常被误当成"60日涨跌幅"，实测多数标的恒为 0、全市场极值仅 ±2%，无用。
    // f15 = 当日最高价（用于判定"是否封在涨停板上"，见下方 atLimit）
    // 排序方向由服务端 po 参数决定：po=1 降序 / po=0 升序
    // 注意：之前恒用 po=1，导致"跌幅榜"实际返回的是涨幅榜，超跌反弹引擎拿到错误数据。
    // 东财对极简 UA（Mozilla/5.0）会直接断连，必须用完整浏览器 UA + 重试
    const byR60 = o.sort === 'r60';
    const sort = byR60 ? 'f24' : 'f3';
    // 按 60 日排序时：永远取"跌得最深"的一批（升序），与 up/down 无关
    const order = byR60 ? 'asc' : (o.type === 'up' ? 'desc' : 'asc');
    const po = byR60 ? '0' : (o.type === 'up' ? '1' : '0');
    // 缓存键带上排序维度，避免两种榜单互相覆盖
    const cacheKey = byR60 ? 'r60' : String(o.type || 'down');
    const script = `
  import json, requests, concurrent.futures, time
  H = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/<IP> Safari/537.36',
       'Referer': 'https://quote.eastmoney.com/',
       'Accept': '*/*', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
       'Connection': 'keep-alive'}
  FIELDS = '${fields}'
  # 东财会对部分入口域名直接断连（push2 实测 RemoteDisconnected）→ 多域名依次重试，任一可用即可
  HOSTS = ['push2.eastmoney.com', 'push2delay.eastmoney.com', '82.push2.eastmoney.com']
  def fetch(page):
      for host in HOSTS:
          url = ('https://%s/api/qt/clist/get?pn=%d&pz=60&po=${po}&np=1&fltt=2&invt=2'
                 '&fid=%s&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23&fields=%s') % (host, page, '${sort}', FIELDS)
          # ★2026-10-16：东财被 WAF 掐时是**秒断**（实测 3 个域名各 ~0.4s 就 RemoteDisconnected），
          #   而这里原来"每域名重试 2 次 + 每次 sleep 1 秒 + 逐页串行"⇒ pages=4 的 60 日榜必然跑满
          #   外层 20 秒超时，面板就一直显示「⏳ 扫描中…」（用户截图里就是这个状态）。
          #   现改成：每域名只试一次、sleep 0.2、**多页并行** ⇒ 东财不通时 ~1 秒就返回空、立刻走新浪兜底。
          for attempt in range(1):
              try:
                  r = requests.get(url, timeout=6, headers=H)
                  diff = (r.json().get('data') or {}).get('diff', []) or []
                  if diff:
                      return diff
              except Exception:
                  pass
              time.sleep(0.2)
      return []
  with concurrent.futures.ThreadPoolExecutor(max_workers=4) as _ex:
      pages = list(_ex.map(fetch, range(1, ${Math.max(1, o.pages || 2)} + 1)))
  rows = []
  for pg in pages:
      for d in pg:
          code = d.get('f12') or ''
          if not code: continue
          try:
              price = float(d.get('f2') if d.get('f2') not in (None, '-') else 0)
          except Exception: price = 0
          try:
              pct = float(d.get('f3') if d.get('f3') not in (None, '-') else 0)
          except Exception: pct = 0
          try:
              # f24 = 60日涨跌幅，fltt=2 下已是百分比数值（-56.68 即 -56.68%），不可再乘 100
              r60 = float(d.get('f24') if d.get('f24') not in (None, '-') else 0)
          except Exception: r60 = 0
          try:
              mv = float(d.get('f62')) if d.get('f62') not in (None, '-') else 0
          except Exception:
              mv = 0
          try:
              hi = float(d.get('f15') if d.get('f15') not in (None, '-') else 0)
          except Exception: hi = 0
          # 涨停识别：涨跌幅上限随板块不同（主板 10% / 创业板·科创板 20% / 北交所 30% / **ST 5%**），
          # 用固定 9.8% 一刀切会把 20% 限制板上的 +11% 误判成"已封板买不进"。
          # ★2026-10-15 补 ST 分支：mkt-fallback.py 的 limit_pct() 早就有 ST=5%，两边口径必须一致
          #   （否则同一只 ST 票在主通道与兜底通道下 atLimit/分档 会不一样）。
          _nm = str(d.get('f14') or '')
          lim = 5.0 if ('ST' in _nm.upper() or '退' in _nm) else (30.0 if code[:2] in ('43', '83', '87', '92') else (20.0 if code[:3] in ('300', '301', '688', '689') else 10.0))
          # price == high 即"当前价即当日最高"（封在板上 / 或最高价回落前的高点），10 元股容差约 0.03%
          atLimit = bool(hi > 0 and price >= hi * 0.9997 and pct >= lim * 0.92)
          rows.append({
              'code': code, 'name': d.get('f14') or '', 'price': price, 'pct': pct,
              'chg': d.get('f4'), 'vol': d.get('f5'), 'amount': d.get('f6'),
              'turn': d.get('f8'), 'mcap': d.get('f20'), 'r60': r60,
              'high': hi, 'limitPct': lim, 'atLimit': atLimit,
              'high52': d.get('f15'), 'low52': d.get('f16'),
              'main': mv
          })
  # 本地二次排序（接口已排序，但保险）：按 r60 时以 60 日涨跌幅升序
  if '${byR60 ? 'r60' : order}' == 'r60':
      rows.sort(key=lambda x: x['r60'])
  elif '${order}' == 'asc':
      rows.sort(key=lambda x: x['pct'])
  else:
      rows.sort(key=lambda x: x['pct'], reverse=True)
  print(json.dumps({'ok': True, 'type': '${o.type}', 'list': rows, 'ts': __import__('time').time()}, ensure_ascii=False))
  `;
    const env = Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' });
    const proc = spawn(PYTHON, ['-c', script], { env, windowsHide: true });
    let out = '', err = '';
    proc.stdout.on('data', d => { out += String(d); });
    proc.stderr.on('data', d => { err += String(d); });
    const timer = setTimeout(() => {
      proc.kill();
      // 超时：回退到本地缓存（避免接口限流时白屏）
      const cached = stockStore.latestRank(cacheKey);
      if (cached && cached.list && cached.list.length) {
        resolve(Object.assign({ ok: true, fromCache: true }, cached));
      } else {
        resolve({ ok: false, list: [], err: err + '\n[超时 20s]' });
      }
    }, 20000);
    proc.on('close', () => {
      clearTimeout(timer);
      try {
        const data = JSON.parse(out.trim().split('\n').pop());
        if (data.ok && data.list && data.list.length) {
          try { stockStore.cacheRank(cacheKey, { list: data.list, ts: data.ts }); } catch (ex) { warnOnce("main", ex) }
        } else {
          // 拉取失败但缓存有 → 用缓存
          const cached = stockStore.latestRank(cacheKey);
          if (cached && cached.list && cached.list.length) {
            return resolve(Object.assign({ ok: true, fromCache: true }, cached));
          }
        }
        resolve(data);
      } catch (ex) {
        const cached = stockStore.latestRank(cacheKey);
        if (cached && cached.list && cached.list.length) {
          resolve(Object.assign({ ok: true, fromCache: true }, cached));
        } else {
          resolve({ ok: false, list: [], err: out + err });
        }
      }
    });
    proc.on('error', ex => {
      clearTimeout(timer);
      const cached = stockStore.latestRank(cacheKey);
      if (cached && cached.list && cached.list.length) {
        resolve(Object.assign({ ok: true, fromCache: true }, cached));
      } else {
        resolve({ ok: false, list: [], err: String(ex && ex.message || ex) });
      }
    });
  }));
  ipcMain.handle('stock:market:rankCached', (e, type) => stockStore.latestRank(type));
};
