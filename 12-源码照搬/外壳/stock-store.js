// stock-store.js —— 股市场景的本地持久化层（market.db，node:sqlite，零依赖）
//
// 只干三件事，不做别的：
//   ① 用户数据：自选 / 持仓 / 成交 / 费率 / 账户 / 资产快照；
//   ② 行情缓存：报价 / K线 / 板块日快照 / 全市场榜单（抓取在 market-source.js）；
//   ③ 口径：同花顺那套（摊薄成本含费、T+1 可用量、印花税仅卖出）。
//
// 为什么不像旧版那样带 memory.db / chats.db：
//   记忆和会话已经归引擎（一条主会话 + 场景记忆），这里再存一套就是双份真相，
//   还会跟「换场景只换工作面」打架。原来 10 个 stock:mem / stock:chat 通道因此下线。
//
// 为什么 dataDir 由外部注入：安装版的数据在 %LOCALAPPDATA%，开发版在 外壳\data，
//   写死 __dirname 会让安装版往 resources 里写（只读目录，直接写失败）。
//
// ⛔ 本文件只管 SQLite；配置类的 JSON 落盘仍归 database.js，别混。
'use strict';

const path = require('path');
const fs = require('fs');

// node:sqlite 在 Node 24 内置；引擎/壳都没有它会直接抛，要说清是哪一环
let DatabaseSync = null;
try {
  DatabaseSync = require('node:sqlite').DatabaseSync;
} catch (e) {
  DatabaseSync = null;
}

const FEE_DEFAULTS = { commissionRate: 0.00025, commissionMin: 5, stampRate: 0.0005, transferRate: 0.00001 };
const r2 = function (v) { return Math.round((Number(v) || 0) * 100) / 100; };

function localDate() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function createStockStore(opts) {
  const o = opts || {};
  const dataDir = o.dataDir || path.join(__dirname, 'data');
  const onWarn = typeof o.onWarn === 'function' ? o.onWarn : function () { };
  const file = path.join(dataDir, 'market.db');
  let db = null;

  // 1) 打开：WAL + busy_timeout，多进程（壳 + 引擎插件）同时读写时等锁而不是报错
  function openDb() {
    if (db) return db;
    if (!DatabaseSync) throw new Error('node:sqlite 不可用：当前 Node 不带内置 SQLite（需要 Node 22.5+ / 24）');
    fs.mkdirSync(dataDir, { recursive: true });
    db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    migrate(db);
    return db;
  }

  // 2) 建表 + 补列（SQLite 没有 ADD COLUMN IF NOT EXISTS，只能查完再 ALTER）
  function migrate(d) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS watchlist (
        code   TEXT PRIMARY KEY,
        name   TEXT NOT NULL,
        added_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS positions (
        code     TEXT PRIMARY KEY,
        name     TEXT NOT NULL,
        shares   REAL NOT NULL DEFAULT 0,
        avail    REAL NOT NULL DEFAULT 0,
        cost     REAL NOT NULL DEFAULT 0,
        added_at TEXT NOT NULL,
        opened_at TEXT
      );
      CREATE TABLE IF NOT EXISTS trades (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        code      TEXT NOT NULL,
        name      TEXT NOT NULL,
        side      TEXT NOT NULL,
        shares    REAL NOT NULL,
        price     REAL NOT NULL,
        amount    REAL NOT NULL DEFAULT 0,
        commission REAL NOT NULL DEFAULT 0,
        stamp     REAL NOT NULL DEFAULT 0,
        transfer  REAL NOT NULL DEFAULT 0,
        fee       REAL NOT NULL DEFAULT 0,
        realized_pnl REAL NOT NULL DEFAULT 0,
        source    TEXT NOT NULL DEFAULT 'trade',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_trades_code ON trades(code);
      CREATE TABLE IF NOT EXISTS config (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS account (
        id       INTEGER PRIMARY KEY CHECK (id = 1),
        cash     REAL NOT NULL DEFAULT 0,
        total_asset REAL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sim_account (
        id         INTEGER PRIMARY KEY CHECK (id = 1),
        initial    REAL NOT NULL DEFAULT 0,
        cash       REAL NOT NULL DEFAULT 0,
        deposited  REAL NOT NULL DEFAULT 0,
        withdrawn  REAL NOT NULL DEFAULT 0,
        realized   REAL NOT NULL DEFAULT 0,
        fee_total  REAL NOT NULL DEFAULT 0,
        opened_at  TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS asset_snapshots (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        ts         TEXT NOT NULL,
        cash       REAL NOT NULL DEFAULT 0,
        mkt_value  REAL NOT NULL DEFAULT 0,
        total      REAL NOT NULL DEFAULT 0,
        day_pnl    REAL NOT NULL DEFAULT 0,
        day_pct    REAL NOT NULL DEFAULT 0,
        payload    TEXT NOT NULL DEFAULT '',
        UNIQUE (ts)
      );
      CREATE INDEX IF NOT EXISTS idx_asset_ts ON asset_snapshots(ts);
      -- 出入金流水：回填关机期间的快照要按时间倒推现金，没这张表就不准
      CREATE TABLE IF NOT EXISTS sim_cash_log (
        id     INTEGER PRIMARY KEY AUTOINCREMENT,
        ts     TEXT NOT NULL,
        delta  REAL NOT NULL,
        cash   REAL NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS quote_cache (
        code     TEXT NOT NULL,
        ts       TEXT NOT NULL,
        payload  TEXT NOT NULL,
        PRIMARY KEY (code, ts)
      );
      CREATE TABLE IF NOT EXISTS kline_cache (
        code    TEXT NOT NULL,
        period  TEXT NOT NULL DEFAULT 'day',
        ts      TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY (code, period)
      );
      CREATE TABLE IF NOT EXISTS rank_cache (
        type    TEXT NOT NULL,
        ts      TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY (type)
      );
      CREATE TABLE IF NOT EXISTS sector_daily (
        market    TEXT NOT NULL,
        date      TEXT NOT NULL,
        sector_id TEXT NOT NULL,
        ts        TEXT NOT NULL,
        payload   TEXT NOT NULL,
        PRIMARY KEY (market, date, sector_id)
      );
      CREATE INDEX IF NOT EXISTS idx_sector_daily_lookup ON sector_daily(market, date);
    `);
    // 2.1 老库补列（同花顺口径字段是后加的）
    const ensure = function (table, column, ddl) {
      try {
        const cols = d.prepare('PRAGMA table_info(' + table + ')').all();
        if (!cols.some(function (c) { return c.name === column; })) {
          d.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + ddl);
        }
      } catch (e) { onWarn('migrate', e); }
    };
    ensure('positions', 'avail', 'REAL NOT NULL DEFAULT 0');
    ensure('positions', 'opened_at', 'TEXT');
    ['amount', 'commission', 'stamp', 'transfer', 'fee', 'realized_pnl'].forEach(function (c) {
      ensure('trades', c, 'REAL NOT NULL DEFAULT 0');
    });
    ensure('trades', 'source', "TEXT NOT NULL DEFAULT 'trade'");
    // 2.2 kline_cache 早期没有 period 列：缺了它读写全抛 no such column
    try {
      const kcols = d.prepare('PRAGMA table_info(kline_cache)').all();
      if (kcols.length && !kcols.some(function (c) { return c.name === 'period'; })) {
        d.exec('DROP TABLE kline_cache');
        d.exec('CREATE TABLE kline_cache (code TEXT NOT NULL, period TEXT NOT NULL DEFAULT \'day\', ts TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (code, period))');
      }
    } catch (e) { onWarn('kline-migrate', e); }
    // 2.3 quote_cache 主键含毫秒时间戳 ⇒ 不清理就只增不减（实测 15 天 132MB）
    try {
      const n = d.prepare(
        'DELETE FROM quote_cache WHERE EXISTS ('
        + '  SELECT 1 FROM quote_cache q2 WHERE q2.code = quote_cache.code AND q2.ts > quote_cache.ts)'
      ).run();
      if (n && n.changes) onWarn('quote-cache', new Error('清理历史重复行 ' + n.changes + ' 条'));
    } catch (e) { onWarn('quote-cache', e); }
  }

  const now = function () { return new Date().toISOString(); };
  const mkt = function () { return openDb(); };

  // 3) 自选
  function setWatch(code, name) {
    mkt().prepare('INSERT OR REPLACE INTO watchlist(code,name,added_at) VALUES(?,?,?)').run(String(code), String(name || code), now());
    return listWatch();
  }
  function listWatch() {
    return mkt().prepare('SELECT * FROM watchlist ORDER BY added_at').all();
  }
  function removeWatch(code) {
    return mkt().prepare('DELETE FROM watchlist WHERE code=?').run(String(code)).changes;
  }

  // 4) 持仓
  function setPosition(code, name, shares, cost) {
    const sh = Number(shares) || 0;
    // 手工录入视为已结算：可用 = 持仓（否则会被 T+1 卡住卖不掉）
    mkt().prepare('INSERT OR REPLACE INTO positions(code,name,shares,avail,cost,added_at,opened_at) VALUES(?,?,?,?,?,?,?)')
      .run(String(code), String(name || code), sh, sh, Number(cost) || 0, now(), now());
    return listPositions();
  }
  function listPositions() {
    settleT1();
    return mkt().prepare('SELECT * FROM positions ORDER BY added_at').all();
  }
  function updatePosition(code, patch) {
    const p = patch || {};
    const cur = mkt().prepare('SELECT * FROM positions WHERE code=?').get(String(code));
    if (!cur) return null;
    const merged = Object.assign({}, cur, p);
    mkt().prepare('UPDATE positions SET name=?, shares=?, cost=? WHERE code=?')
      .run(merged.name, Number(merged.shares) || 0, Number(merged.cost) || 0, String(code));
    return mkt().prepare('SELECT * FROM positions WHERE code=?').get(String(code));
  }
  function removePosition(code) {
    return mkt().prepare('DELETE FROM positions WHERE code=?').run(String(code)).changes;
  }

  // 5) 费率与设置
  function getConfig(key, dflt) {
    try {
      const r = mkt().prepare('SELECT value FROM config WHERE key=?').get(key);
      return r == null ? dflt : r.value;
    } catch (e) { return dflt; }
  }
  function setConfig(key, value) {
    mkt().prepare('INSERT OR REPLACE INTO config(key,value,updated_at) VALUES(?,?,?)')
      .run(key, String(value == null ? '' : value), now());
    return value;
  }
  function getFeeConfig() {
    const out = {};
    Object.keys(FEE_DEFAULTS).forEach(function (k) {
      const v = Number(getConfig('fee.' + k, FEE_DEFAULTS[k]));
      out[k] = isFinite(v) && v >= 0 ? v : FEE_DEFAULTS[k];
    });
    return out;
  }
  function setFeeConfig(patch) {
    const cfg = Object.assign(getFeeConfig(), patch || {});
    Object.keys(FEE_DEFAULTS).forEach(function (k) {
      const v = Number(cfg[k]);
      setConfig('fee.' + k, isFinite(v) && v >= 0 ? v : FEE_DEFAULTS[k]);
    });
    return getFeeConfig();
  }
  // 一笔成交的费用：佣金双向有最低、印花税仅卖出、过户费双向
  function calcFees(side, amount) {
    const cfg = getFeeConfig();
    const amt = Math.max(0, Number(amount) || 0);
    if (amt <= 0) return { commission: 0, stamp: 0, transfer: 0, total: 0 };
    const commission = r2(Math.max(amt * cfg.commissionRate, cfg.commissionMin));
    const transfer = r2(amt * cfg.transferRate);
    const stamp = side === 'sell' ? r2(amt * cfg.stampRate) : 0;
    return { commission: commission, transfer: transfer, stamp: stamp, total: r2(commission + transfer + stamp) };
  }
  // T+1：跨自然日把持仓全部转成可用（简化按自然日，不接节假日日历）
  function settleT1() {
    const today = localDate();
    if (String(getConfig('trade.lastSettle', '') || '') === today) return false;
    mkt().prepare('UPDATE positions SET avail=shares').run();
    setConfig('trade.lastSettle', today);
    return true;
  }

  // 6) 交易：摊薄成本含费，卖出后按净回款递推（可为负，同花顺口径）
  function buyStock(code, name, shares, price) {
    const qty = Number(shares) || 0;
    const px = Number(price) || 0;
    if (qty <= 0 || px <= 0) return { error: '买入数量或价格无效' };
    settleT1();
    const d = mkt();
    const t = now();
    const amount = r2(qty * px);
    const fees = calcFees('buy', amount);
    const cur = d.prepare('SELECT * FROM positions WHERE code=?').get(String(code));
    if (cur) {
      const totalShares = Number(cur.shares) + qty;
      const newCost = (Number(cur.cost) * Number(cur.shares) + amount + fees.total) / totalShares;
      d.prepare('UPDATE positions SET name=?, shares=?, cost=? WHERE code=?').run(String(name || cur.name), totalShares, newCost, String(code));
    } else {
      d.prepare('INSERT INTO positions(code,name,shares,avail,cost,added_at,opened_at) VALUES(?,?,?,?,?,?,?)')
        .run(String(code), String(name || code), qty, 0, (amount + fees.total) / qty, t, t);
    }
    d.prepare('INSERT INTO trades(code,name,side,shares,price,amount,commission,stamp,transfer,fee,realized_pnl,source,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(String(code), String(name || code), 'buy', qty, px, amount, fees.commission, fees.stamp, fees.transfer, fees.total, 0, 'trade', t);
    adjustTotalAsset(-fees.total);   // 手续费是真实支出
    return listPositions();
  }
  function sellStock(code, name, shares, price) {
    const qty = Number(shares) || 0;
    const px = Number(price) || 0;
    if (qty <= 0 || px <= 0) return { error: '卖出数量或价格无效' };
    settleT1();
    const d = mkt();
    const cur = d.prepare('SELECT * FROM positions WHERE code=?').get(String(code));
    if (!cur) return { error: '未持有 ' + code + '，无法卖出' };
    const avail = Number(cur.avail) || 0;
    if (qty > avail + 1e-9) {
      return { error: 'T+1 限制：可用 ' + avail + ' 股（持仓 ' + cur.shares + ' 股，当日买入部分不可卖）' };
    }
    const t = now();
    const amount = r2(qty * px);
    const fees = calcFees('sell', amount);
    const net = amount - fees.total;
    const costBasis = Number(cur.cost) || 0;
    const realized = net - costBasis * qty;
    const remaining = Number(cur.shares) - qty;
    if (remaining <= 1e-9) {
      d.prepare('DELETE FROM positions WHERE code=?').run(String(code));
    } else {
      const newCost = (costBasis * Number(cur.shares) - net) / remaining;
      d.prepare('UPDATE positions SET shares=?, avail=?, cost=? WHERE code=?')
        .run(remaining, Math.max(0, avail - qty), newCost, String(code));
    }
    d.prepare('INSERT INTO trades(code,name,side,shares,price,amount,commission,stamp,transfer,fee,realized_pnl,source,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(String(cur.code || code), String(cur.name || name), 'sell', qty, px, amount, fees.commission, fees.stamp, fees.transfer, fees.total, r2(realized), 'trade', t);
    adjustTotalAsset(-fees.total);
    return listPositions();
  }
  function closePosition(code, price) {
    settleT1();
    const p = mkt().prepare('SELECT * FROM positions WHERE code=?').get(String(code));
    if (!p) return { error: '未持有 ' + code };
    const qty = Number(p.avail) || 0;
    if (qty <= 0) return { error: 'T+1：当前可用 0 股，无法卖出' };
    return sellStock(code, p.name, qty, Number(price) || 0);
  }
  function listTrades(limit) {
    return mkt().prepare('SELECT * FROM trades ORDER BY id DESC LIMIT ?').all(Number(limit) || 100);
  }
  function tradeStats() {
    const r = mkt().prepare(
      "SELECT COUNT(*) n, SUM(realized_pnl) realized, SUM(fee) fee,"
      + " SUM(CASE WHEN side='buy' THEN amount ELSE 0 END) bought,"
      + " SUM(CASE WHEN side='sell' THEN amount ELSE 0 END) sold FROM trades"
    ).get();
    return {
      count: Number(r.n) || 0,
      realized: r2(r.realized || 0),
      fee: r2(r.fee || 0),
      bought: r2(r.bought || 0),
      sold: r2(r.sold || 0),
    };
  }

  // 7) 行情缓存
  function cacheQuote(code, payload) {
    const d = mkt();
    const t = now();
    d.prepare('INSERT OR REPLACE INTO quote_cache(code,ts,payload) VALUES(?,?,?)').run(String(code), t, JSON.stringify(payload));
    // 只留最新一行，否则主键含毫秒时间戳 ⇒ 只增不减
    try { d.prepare('DELETE FROM quote_cache WHERE code=? AND ts<?').run(String(code), t); } catch (e) { onWarn('quote-cache', e); }
  }
  function latestQuote(code) {
    const r = mkt().prepare('SELECT payload, ts FROM quote_cache WHERE code=? ORDER BY ts DESC LIMIT 1').get(String(code));
    if (!r) return null;
    try { return Object.assign({ _ts: r.ts }, JSON.parse(r.payload)); } catch (e) { return null; }
  }
  function cacheKline(code, period, payload) {
    mkt().prepare('INSERT OR REPLACE INTO kline_cache(code,period,ts,payload) VALUES(?,?,?,?)')
      .run(String(code), String(period || 'day'), now(), JSON.stringify(payload));
  }
  function latestKline(code, period) {
    const r = mkt().prepare('SELECT payload, ts FROM kline_cache WHERE code=? AND period=? ORDER BY ts DESC LIMIT 1')
      .get(String(code), String(period || 'day'));
    if (!r) return null;
    try {
      const v = JSON.parse(r.payload);
      if (v && typeof v === 'object') v._ts = r.ts;
      return v;
    } catch (e) { return null; }
  }
  function cacheRank(type, payload) {
    mkt().prepare('INSERT OR REPLACE INTO rank_cache(type,ts,payload) VALUES(?,?,?)')
      .run(String(type || 'down'), now(), JSON.stringify(payload));
  }
  // 榜单没有 TTL 时会回放一个月前的榜 → 超过 12 小时当没有
  function latestRank(type, maxAgeMs) {
    const r = mkt().prepare('SELECT payload, ts FROM rank_cache WHERE type=?').get(String(type || 'down'));
    if (!r) return null;
    const age = Date.now() - new Date(r.ts).getTime();
    const limit = Number(maxAgeMs) || 12 * 3600e3;
    if (isFinite(age) && age > limit) return null;
    try { return JSON.parse(r.payload); } catch (e) { return null; }
  }
  function cacheSectorDaily(market, date, sectorId, payload) {
    mkt().prepare('INSERT OR REPLACE INTO sector_daily(market,date,sector_id,ts,payload) VALUES(?,?,?,?,?)')
      .run(String(market), String(date), String(sectorId), now(), JSON.stringify(payload));
  }
  function getSectorDaily(market, date) {
    const rows = mkt().prepare('SELECT sector_id, payload FROM sector_daily WHERE market=? AND date=?')
      .all(String(market), String(date));
    const out = {};
    rows.forEach(function (r) { try { out[r.sector_id] = JSON.parse(r.payload); } catch (e) { onWarn('sector', e); } });
    return out;
  }
  function listSectorDaily(market, sectorId, limit) {
    return mkt().prepare('SELECT date, payload FROM sector_daily WHERE market=? AND sector_id=? ORDER BY date DESC LIMIT ?')
      .all(String(market), String(sectorId), Number(limit) || 20)
      .map(function (r) {
        let p = null;
        try { p = JSON.parse(r.payload); } catch (e) { p = null; }
        return { date: r.date, payload: p };
      });
  }

  // 8) 账户：总资产是主字段（用户可编辑），现金是派生的
  function getAccount() {
    const r = mkt().prepare('SELECT cash, total_asset FROM account WHERE id=1').get();
    if (!r) return { cash: 0, total_asset: null };
    return { cash: Number(r.cash) || 0, total_asset: r.total_asset == null ? null : Number(r.total_asset) };
  }
  function initCash(amount) {
    const d = mkt();
    const cur = d.prepare('SELECT id, total_asset FROM account WHERE id=1').get();
    if (!cur) {
      d.prepare('INSERT INTO account(id,cash,total_asset,updated_at) VALUES(1,0,?,?)').run(Number(amount) || 0, now());
    } else if (cur.total_asset == null) {
      d.prepare('UPDATE account SET total_asset=?, cash=0, updated_at=? WHERE id=1').run(Number(amount) || 0, now());
    }
    return getAccount();
  }
  function setTotalAsset(amount) {
    const d = mkt();
    const v = Number(amount) || 0;
    if (d.prepare('SELECT id FROM account WHERE id=1').get()) {
      d.prepare('UPDATE account SET total_asset=?, updated_at=? WHERE id=1').run(v, now());
    } else {
      d.prepare('INSERT INTO account(id,cash,total_asset,updated_at) VALUES(1,0,?,?)').run(v, now());
    }
    return getAccount();
  }
  function adjustTotalAsset(delta) {
    const a = getAccount();
    const base = a.total_asset != null ? a.total_asset : (Number(a.cash) || 0);
    return setTotalAsset(r2(base + (Number(delta) || 0))).total_asset;
  }
  function getCash() { return getAccount().cash; }
  function setCash(amount) {
    const d = mkt();
    const v = Number(amount) || 0;
    if (d.prepare('SELECT id FROM account WHERE id=1').get()) {
      d.prepare('UPDATE account SET cash=?, updated_at=? WHERE id=1').run(v, now());
    } else {
      d.prepare('INSERT INTO account(id,cash,updated_at) VALUES(1,?,?)').run(v, now());
    }
    return v;
  }
  function adjustCash(delta) { return setCash(getCash() + (Number(delta) || 0)); }
  function addAssetSnapshot(snap) {
    const s = snap || {};
    mkt().prepare('INSERT OR REPLACE INTO asset_snapshots(ts,cash,mkt_value,total,day_pnl,day_pct,payload) VALUES(?,?,?,?,?,?,?)')
      .run(s.ts || now(), Number(s.cash) || 0, Number(s.mkt_value) || 0, Number(s.total) || 0,
        Number(s.day_pnl) || 0, Number(s.day_pct) || 0, s.payload ? JSON.stringify(s.payload) : '');
    return listAssetSnapshots(1)[0] || null;
  }
  function listAssetSnapshots(limit) {
    return mkt().prepare('SELECT ts,cash,mkt_value,total,day_pnl,day_pct,payload FROM asset_snapshots ORDER BY ts DESC LIMIT ?')
      .all(Number(limit) || 50)
      .map(function (r) {
        let p = null;
        if (r.payload) { try { p = JSON.parse(r.payload); } catch (e) { p = null; } }
        return Object.assign({}, r, { payload: p });
      });
  }

  // 10) 模拟盘：真实现金账户 —— 买入扣钱、卖出回款、市值另算
  //
  // 与 6) 的「记账」不同：记账只扣手续费，钱不变；模拟盘按真实流程走一遍：
  //   开户 → 入金 → 下单（手数 / 涨跌停 / 限价可成交性 / 资金够不够）→ 成交 → T+1 → 卖出结算。
  // 规则按品种分：A股 100 股一手、T+1、±10%（创业板/科创板 20%、北交所 30%、ST 5%）；
  //   港股/美股简化成 100 股 / 1 股、T+0、无涨跌停，费用仍按 A 股费率近似（面板会写明）。
  const SIM_DEFAULT_CAPITAL = 100000;

  function simRow() { return mkt().prepare('SELECT * FROM sim_account WHERE id=1').get(); }
  function simAccount() {
    const r = simRow();
    if (!r) return { opened: false, initial: 0, cash: 0, deposited: 0, withdrawn: 0, realized: 0, feeTotal: 0, openedAt: '' };
    return {
      opened: true,
      initial: r2(r.initial),
      cash: r2(r.cash),
      deposited: r2(r.deposited),
      withdrawn: r2(r.withdrawn),
      realized: r2(r.realized),
      feeTotal: r2(r.fee_total),
      openedAt: r.opened_at || '',
    };
  }
  function simOpen(initial) {
    if (simRow()) return { error: '模拟账户已经开过了（想重来点「重置」）' };
    const cap = r2(Math.max(1000, Number(initial) || SIM_DEFAULT_CAPITAL));
    const t = now();
    mkt().prepare('INSERT INTO sim_account(id,initial,cash,deposited,withdrawn,realized,fee_total,opened_at,updated_at) VALUES(1,?,?,?,0,0,0,?,?)')
      .run(cap, cap, cap, t, t);
    return { ok: true, account: simAccount() };
  }
  // 入金传正数、出金传负数（IPC 层负责取符号）
  function simTransfer(delta) {
    const d = r2(delta);
    if (!d) return { error: '金额不能为 0' };
    const a = simRow();
    if (!a) return { error: '还没开户' };
    const cash = r2(Number(a.cash) + d);
    if (cash < 0) return { error: '可用资金不够，最多取出 ' + r2(a.cash) };
    mkt().prepare('UPDATE sim_account SET cash=?, deposited=?, withdrawn=?, updated_at=? WHERE id=1')
      .run(cash,
        d > 0 ? r2(Number(a.deposited) + d) : Number(a.deposited),
        d < 0 ? r2(Number(a.withdrawn) - d) : Number(a.withdrawn),
        now());
    // 留一条流水：开机回填要用它把「某天收盘时的现金」倒推出来
    try { mkt().prepare('INSERT INTO sim_cash_log(ts,delta,cash) VALUES(?,?,?)').run(now(), d, cash); }
    catch (e) { onWarn('cash-log', e); }
    return { ok: true, account: simAccount() };
  }
  // 重置：清仓 + 清空成交 + 账户回到未开户（两步确认在面板上，这里只认一次调用）
  function simReset() {
    const d = mkt();
    d.exec('BEGIN IMMEDIATE');
    try {
      d.prepare('DELETE FROM positions').run();
      d.prepare('DELETE FROM trades').run();
      d.prepare('DELETE FROM sim_account').run();
      d.exec('COMMIT');
    } catch (e) {
      try { d.exec('ROLLBACK'); } catch (e2) { onWarn('sim-rollback', e2); }
      return { error: '重置失败（已回滚）：' + ((e && e.message) || e) };
    }
    return { ok: true, account: simAccount() };
  }

  function marketOf(code) {
    const t = String(code || '').trim().toUpperCase();
    if (/^HK\d+/.test(t)) return 'HK';
    if (/^(SH|SZ|BJ)\d{6}/.test(t) || /^\d{6}(\.(SH|SZ|BJ))?$/.test(t)) return 'A';
    return 'US';
  }
  // 一只票的交易规则：手数 / 是否 T+1 / 涨跌停幅度
  function lotOf(code, name) {
    const mk = marketOf(code);
    if (mk === 'US') return { market: 'US', lot: 1, t1: false, limitPct: 0, label: '美股', settle: 'T+0' };
    if (mk === 'HK') return { market: 'HK', lot: 100, t1: false, limitPct: 0, label: '港股', settle: 'T+0' };
    const t = String(code || '').toUpperCase().replace(/\.(SH|SZ|BJ)$/, '').replace(/^(SH|SZ|BJ)/, '');
    const st = /ST/i.test(String(name || ''));
    const pct = st ? 5 : (/^(4|8)/.test(t) ? 30 : (/^(300|301|688|689)/.test(t) ? 20 : 10));
    return { market: 'A', lot: 100, t1: true, limitPct: pct, label: 'A股', settle: 'T+1' };
  }
  function isTradingTime() {
    const d = new Date();
    if (d.getDay() === 0 || d.getDay() === 6) return false;
    const m = d.getHours() * 60 + d.getMinutes();
    return (m >= 570 && m <= 690) || (m >= 780 && m <= 900);
  }
  function maxBuyQty(cash, price, lot) {
    if (!(price > 0) || !(cash > 0)) return 0;
    let q = Math.floor(cash / price / lot) * lot;
    while (q > 0) {
      const amt = r2(q * price);
      if (amt + calcFees('buy', amt).total <= cash + 1e-6) break;
      q -= lot;
    }
    return Math.max(0, q);
  }

  // 下单前算一遍：能不能成交、成交价多少、费用多少、钱够不够 —— 面板与 AI 共用
  function simCalc(order, quote) {
    const o = order || {};
    const q = quote || {};
    const code = String(o.code || '').trim();
    const side = o.side === 'sell' ? 'sell' : 'buy';
    const rules = lotOf(code, o.name || q.name);
    const price = r2(q.price);
    const prevClose = r2(price - (Number(q.chg) || 0));
    const res = {
      ok: true, error: '', code: code, name: String(o.name || q.name || code), side: side, rules: rules,
      price: price, prevClose: prevClose,
      limitUp: rules.limitPct ? r2(prevClose * (1 + rules.limitPct / 100)) : null,
      limitDown: rules.limitPct ? r2(prevClose * (1 - rules.limitPct / 100)) : null,
      amount: 0, fees: { commission: 0, stamp: 0, transfer: 0, total: 0 }, need: 0, net: 0, maxQty: 0,
      notes: [], quoteFrom: String(q._from || 'live'),
    };
    const fail = function (msg) { res.ok = false; res.error = msg; return res; };
    // 1) 账户与报价
    const acct = simAccount();
    if (!acct.opened) return fail('模拟账户还没开：先设个虚拟本金开通（不连券商、不动真钱）');
    if (!(price > 0)) return fail('取不到现价（可能停牌 / 代码不对 / 接口没响应）');
    // 2) 涨跌停：现价越界直接说清（模拟器不做集合竞价）
    if (rules.limitPct) {
      if (price > res.limitUp + 0.005) return fail('现价 ' + price + ' 已高于涨停价 ' + res.limitUp + '，行情异常');
      if (price < res.limitDown - 0.005) return fail('现价 ' + price + ' 已低于跌停价 ' + res.limitDown + '，行情异常');
    }
    // 3) 限价单：模拟器不排队，价格不占优就是不会成交
    const lp = r2(o.limitPrice);
    if (o.orderType === 'limit' && lp > 0) {
      if (side === 'buy' && lp < price - 0.005) return fail('限价 ' + lp + ' 低于现价 ' + price + '：真实盘会挂着等成交，模拟器不排队——改价或选市价');
      if (side === 'sell' && lp > price + 0.005) return fail('限价 ' + lp + ' 高于现价 ' + price + '：真实盘会挂着等成交，模拟器不排队——改价或选市价');
      if (rules.limitPct && side === 'buy' && lp > res.limitUp + 0.005) return fail('限价超过涨停价 ' + res.limitUp);
      if (rules.limitPct && side === 'sell' && lp < res.limitDown - 0.005) return fail('限价低于跌停价 ' + res.limitDown);
    }
    // 4) 数量上限：买看钱，卖看可用（T+1）
    const pos = mkt().prepare('SELECT * FROM positions WHERE code=?').get(code);
    const avail = pos ? Number(pos.avail) || 0 : 0;
    res.maxQty = side === 'buy' ? maxBuyQty(acct.cash, price, rules.lot) : avail;
    const qty = Number(o.qty) || 0;
    if (!(qty > 0)) return fail('数量要大于 0');
    if (qty % rules.lot !== 0) {
      const fullSell = side === 'sell' && Math.abs(qty - avail) < 1e-9;   // 清仓可以带零股
      if (!fullSell) return fail(rules.label + '按手交易：数量要是 ' + rules.lot + ' 的整数倍' + (side === 'sell' ? '（清仓可一次卖光，含零股）' : ''));
    }
    // 5) 金额与费用
    const amount = r2(qty * price);
    const fees = calcFees(side, amount);
    res.amount = amount;
    res.fees = fees;
    if (side === 'buy') {
      res.need = r2(amount + fees.total);
      if (res.need > acct.cash + 1e-6) return fail('可用资金不足：这笔要 ' + res.need + '，账上只有 ' + acct.cash + '（少 ' + r2(res.need - acct.cash) + '）');
    } else {
      if (!pos) return fail('没有 ' + code + ' 的持仓，不能卖');
      if (qty > avail + 1e-9) {
        return fail('T+1：可用只有 ' + avail + ' 股（持仓 ' + pos.shares + ' 股，今天买的明天才能卖）');
      }
      res.net = r2(amount - fees.total);
    }
    // 6) 提示（不是错误）
    if (rules.limitPct && res.limitUp && Math.abs(price - res.limitUp) < 0.005) res.notes.push('现价就在涨停价 ' + res.limitUp + '：真实盘大概率排不上队');
    if (!isTradingTime()) res.notes.push('现在不在交易时段（9:30-11:30 / 13:00-15:00），按最新价模拟成交');
    if (rules.market !== 'A') res.notes.push(rules.label + '：' + rules.lot + ' 股一手、' + rules.settle + '，费用按 A 股费率近似');
    if (res.quoteFrom === 'cache') res.notes.push('上游没响应，用的是上一次缓存价（' + price + '）');
    return res;
  }

  // 真正成交：一个事务里改持仓 + 账户 + 成交记录，任何一步失败整体回滚
  function simOrder(order, quote) {
    const c = simCalc(order, quote);
    if (!c.ok) return { error: c.error, calc: c };
    const o = order || {};
    const qty = Number(o.qty) || 0;
    const side = c.side;
    const px = c.price;
    const amount = c.amount;
    const fees = c.fees;
    settleT1();
    const d = mkt();
    const t = now();
    let realized = 0;
    d.exec('BEGIN IMMEDIATE');
    try {
      const cur = d.prepare('SELECT * FROM positions WHERE code=?').get(c.code);
      const a = d.prepare('SELECT * FROM sim_account WHERE id=1').get();
      if (side === 'buy') {
        if (cur) {
          const total = Number(cur.shares) + qty;
          const newCost = (Number(cur.cost) * Number(cur.shares) + amount + fees.total) / total;
          // T+0 市场（港股/美股）当天买的当天可卖：可用跟着加；A股留到次日结转
          const newAvail = c.rules.t1 ? Number(cur.avail) : Number(cur.avail) + qty;
          d.prepare('UPDATE positions SET name=?, shares=?, avail=?, cost=? WHERE code=?')
            .run(String(c.name || cur.name || c.code), total, newAvail, newCost, c.code);
        } else {
          d.prepare('INSERT INTO positions(code,name,shares,avail,cost,added_at,opened_at) VALUES(?,?,?,?,?,?,?)')
            .run(c.code, c.name || c.code, qty, c.rules.t1 ? 0 : qty, (amount + fees.total) / qty, t, t);
        }
        d.prepare('UPDATE sim_account SET cash=?, fee_total=?, updated_at=? WHERE id=1')
          .run(r2(Number(a.cash) - amount - fees.total), r2(Number(a.fee_total) + fees.total), t);
      } else {
        const costBasis = Number(cur.cost) || 0;
        realized = r2(amount - fees.total - costBasis * qty);
        const remaining = Number(cur.shares) - qty;
        if (remaining <= 1e-9) {
          d.prepare('DELETE FROM positions WHERE code=?').run(c.code);
        } else {
          d.prepare('UPDATE positions SET shares=?, avail=?, cost=? WHERE code=?')
            .run(remaining, Math.max(0, Number(cur.avail) - qty),
              (costBasis * Number(cur.shares) - (amount - fees.total)) / remaining, c.code);
        }
        d.prepare('UPDATE sim_account SET cash=?, fee_total=?, realized=?, updated_at=? WHERE id=1')
          .run(r2(Number(a.cash) + amount - fees.total), r2(Number(a.fee_total) + fees.total),
            r2(Number(a.realized) + realized), t);
      }
      d.prepare('INSERT INTO trades(code,name,side,shares,price,amount,commission,stamp,transfer,fee,realized_pnl,source,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(c.code, c.name || c.code, side, qty, px, amount, fees.commission, fees.stamp, fees.transfer, fees.total, realized, 'sim', t);
      d.exec('COMMIT');
    } catch (e) {
      try { d.exec('ROLLBACK'); } catch (e2) { onWarn('sim-rollback', e2); }
      return { error: '下单失败（已回滚，钱没动）：' + ((e && e.message) || e), calc: c };
    }
    return {
      ok: true,
      fill: {
        code: c.code, name: c.name, side: side, qty: qty, price: px, amount: amount,
        commission: fees.commission, stamp: fees.stamp, transfer: fees.transfer, feeTotal: fees.total,
        realized: realized, ts: t,
      },
      calc: c,
      account: simAccount(),
      position: mkt().prepare('SELECT * FROM positions WHERE code=?').get(c.code) || null,
    };
  }
  function listSimTrades(limit) {
    return mkt().prepare("SELECT * FROM trades WHERE source='sim' ORDER BY id DESC LIMIT ?").all(Number(limit) || 20);
  }
  function listCashLog(limit) {
    return mkt().prepare('SELECT ts,delta,cash FROM sim_cash_log ORDER BY id DESC LIMIT ?').all(Number(limit) || 200);
  }

  // 9) 收工
  function close() {
    if (db) { try { db.close(); } catch (e) { onWarn('close', e); } db = null; }
  }
  process.on('exit', close);

  return {
    file: file,
    setWatch: setWatch, listWatch: listWatch, removeWatch: removeWatch,
    setPosition: setPosition, listPositions: listPositions, updatePosition: updatePosition, removePosition: removePosition,
    getFeeConfig: getFeeConfig, setFeeConfig: setFeeConfig, calcFees: calcFees, settleT1: settleT1,
    getConfig: getConfig, setConfig: setConfig,
    buyStock: buyStock, sellStock: sellStock, closePosition: closePosition,
    listTrades: listTrades, tradeStats: tradeStats,
    // 模拟盘（第 10 节）：账户 / 出入金 / 重置 / 试算 / 下单 / 成交记录
    simAccount: simAccount, simOpen: simOpen, simTransfer: simTransfer, simReset: simReset,
    simCalc: simCalc, simOrder: simOrder, listSimTrades: listSimTrades, listCashLog: listCashLog,
    lotOf: lotOf, SIM_DEFAULT_CAPITAL: SIM_DEFAULT_CAPITAL,
    cacheQuote: cacheQuote, latestQuote: latestQuote,
    cacheKline: cacheKline, latestKline: latestKline,
    cacheRank: cacheRank, latestRank: latestRank,
    cacheSectorDaily: cacheSectorDaily, getSectorDaily: getSectorDaily, listSectorDaily: listSectorDaily,
    initCash: initCash, getCash: getCash, getAccount: getAccount, setCash: setCash,
    setTotalAsset: setTotalAsset, adjustCash: adjustCash, adjustTotalAsset: adjustTotalAsset,
    addAssetSnapshot: addAssetSnapshot, listAssetSnapshots: listAssetSnapshots,
    close: close,
  };
}

module.exports = createStockStore;
