/**
 * 股市场景的 AI 侧能力（工作台定制层 · 第 5 个插件）。
 *
 * 为什么需要这一层：面板再漂亮，AI 也看不见行情——IPC 只在渲染进程和主进程之间跑，
 * 模型那边一个数都拿不到。这个插件把「同一份数据」接到工具面：
 *
 *   quote_snapshot   一次拿多只票的快照（现价 / 涨跌 / 成交额 / 五档）
 *   watchlist_read   自选 + 持仓 + 浮盈 + 账户，一起给
 *   kline_summary    均线 / 60 日分位 / 区间高低，回答「这票是不是超跌」
 *   rank_list        全市场榜单（涨幅 / 跌幅 / 60日强势 / 涨停），回答「我该看哪些」
 *   sim_account      模拟盘账户：本金 / 可用 / 持仓 / 已实现 / 收益率 / 最近成交
 *   sim_trade        模拟下单（买卖都是虚拟本金），规则与面板同一份实现
 *
 * 三条纪律：
 *   ① 抓取调壳里的 `market-source.js`（唯一一份实现），不在这里再写一套解析；
 *   ② 自选 / 持仓 / 成交的写入口只有壳与 `stock-store.js`：面板点了才写，AI 只经 sim_trade 下单
 *      （模拟盘、用户明确要求才调），绝不自己编持仓；
 *   ③ 缓存写的是同一个 market.db，面板和 AI 读到的是同一个数。
 *
 * @module @workbench/dsh-workbench-market
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

export const name = 'workbench-market'

/** 只挂工具注册表；不碰别的东西。 */
export const inject = ['tools']

const require = createRequire(import.meta.url)

/**
 * 解析 `@deepseek-ai/dsh-tools`。
 * 为什么不能直接 `import '@deepseek-ai/dsh-tools'`：plugin 被 deploy 拷进 profile 的
 * `node_modules/@workbench/`，那里是 pnpm 虚拟仓，没有把 dsh-tools 提升到可裸解析的位置
 * ⇒ 静态 import 会 ERR_MODULE_NOT_FOUND 把整条 preset 挂载失败。
 * 所以改成「按顺序找」：env 指定的引擎根（壳注入，最稳）→ 本机引擎默认位置 → 自身。
 */
function loadDefineTool() {
  const tried = []
  // 1) 壳注入的引擎根（bundled 与 fork 都对）
  const root = String(process.env.WORKBENCH_ENGINE_ROOT ?? '').trim()
  if (root) {
    try {
      const m = createRequire(path.join(root, 'package.json'))('@deepseek-ai/dsh-tools')
      if (m && typeof m.defineTool === 'function') return m.defineTool
    } catch (error) { tried.push(root + '：' + (error?.code ?? error)) }
  }
  // 2) 本机源码版默认位置（引擎与外壳同级）
  try {
    const m = createRequire(path.join(process.env.WORKBENCH_SHELL_DIR || '', 'package.json'))('@deepseek-ai/dsh-tools')
    if (m && typeof m.defineTool === 'function') return m.defineTool
  } catch (error) { tried.push('外壳目录：' + (error?.code ?? error)) }
  // 3) 自己（profile 已装好 dsh-tools 时）
  try {
    const m = require('@deepseek-ai/dsh-tools')
    if (m && typeof m.defineTool === 'function') return m.defineTool
  } catch (error) { tried.push('自身：' + (error?.code ?? error)) }
  throw new Error('找不到 @deepseek-ai/dsh-tools（行情工具装不上）：' + (tried.join(' / ') || '没给 WORKBENCH_ENGINE_ROOT'))
}

// ---------------------------------------------------------------- 路径与连接

/** market.db 的位置：壳注入 WORKBENCH_STOCK_DB；没有就退回壳数据目录。 */
function dbFile() {
  const direct = String(process.env.WORKBENCH_STOCK_DB ?? '').trim()
  if (direct) return direct
  const dir = String(process.env.WORKBENCH_SHELL_DATA ?? '').trim()
  return dir ? path.join(dir, 'market.db') : ''
}

/** 行情抓取实现：壳注入绝对路径（引擎与壳必须用同一份）。 */
function marketSource() {
  const file = String(process.env.WORKBENCH_MARKET_SOURCE ?? '').trim()
  if (!file || !fs.existsSync(file)) {
    throw new Error('找不到 market-source.js（WORKBENCH_MARKET_SOURCE 未注入或文件不存在）：行情工具不可用')
  }
  return require(file)
}

/**
 * 模拟盘：账户与下单规则只有壳里那一份 `stock-store.js`。
 * 这里不重写费用/手数/T+1 —— 重写一次，AI 的数和面板的数就会分叉。
 */
let storeInst = null
function stockStore() {
  if (storeInst) return storeInst
  const file = String(process.env.WORKBENCH_STOCK_STORE ?? '').trim()
  if (!file || !fs.existsSync(file)) {
    throw new Error('找不到 stock-store.js（WORKBENCH_STOCK_STORE 未注入）：模拟下单不可用')
  }
  const dir = path.dirname(dbFile() || '')
  if (!dir) throw new Error('没配 market.db 路径（WORKBENCH_STOCK_DB），模拟下单不可用')
  const factory = require(file)
  storeInst = factory({ dataDir: dir, onWarn: () => {} })
  return storeInst
}

let conn = null
let connBroken = ''
let exitHooked = false/** 惰性打开：没调工具就不碰磁盘。读写都开，缓存要落盘。 */
function db() {
  if (conn) return conn
  if (connBroken) throw new Error(connBroken)
  const file = dbFile()
  if (!file) throw new Error('没配 market.db 路径（WORKBENCH_STOCK_DB），行情工具不可用')
  try {
    const { DatabaseSync } = require('node:sqlite')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    conn = new DatabaseSync(file)
    conn.exec('PRAGMA journal_mode = WAL;')
    conn.exec('PRAGMA busy_timeout = 5000;')
    // 进程退出时收尾：WAL 不 close 会把 -wal/-shm 留在盘上，测试与备份会撞 EBUSY
    if (!exitHooked) {
      exitHooked = true
      process.on('exit', () => { try { conn?.close() } catch { /* 已经关了 */ } })
    }
    return conn
  } catch (error) {
    connBroken = `打开 market.db 失败：${error?.message ?? error}`
    throw new Error(connBroken)
  }
}

/** 表可能还没建（用户第一次进股市场景之前）⇒ 一律当空，不报错。 */
function rows(sql, ...args) {
  try { return db().prepare(sql).all(...args) } catch { return [] }
}
function row(sql, ...args) {
  try { return db().prepare(sql).get(...args) ?? null } catch { return null }
}
function exec(sql, ...args) {
  try { db().prepare(sql).run(...args); return true } catch { return false }
}

// ---------------------------------------------------------------- 小工具

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
const r2 = (v) => Math.round(num(v) * 100) / 100
const today = () => new Date().toISOString().slice(0, 10)

function money(v) {
  const n = num(v)
  if (Math.abs(n) >= 1e8) return (n / 1e8).toFixed(2) + '亿'
  if (Math.abs(n) >= 1e4) return (n / 1e4).toFixed(2) + '万'
  return n.toFixed(0)
}

function sign(v) {
  const n = num(v)
  return n > 0 ? '+' + n.toFixed(2) : n.toFixed(2)
}

/** 代码统一成「腾讯符号」再换回用户写法，保证工具返回的 code 是用户输入那一版。 */
function tencentOf(code, source) {
  return source.toTencentCode(code)
}

// ---------------------------------------------------------------- 缓存（与壳同表同写法）

function cacheQuotes(quotes) {
  const t = new Date().toISOString()
  Object.keys(quotes).forEach((sym) => {
    const q = quotes[sym]
    exec('INSERT OR REPLACE INTO quote_cache(code,ts,payload) VALUES(?,?,?)', sym, t, JSON.stringify(q))
    exec('DELETE FROM quote_cache WHERE code=? AND ts<?', sym, t)
  })
}

function cacheKline(code, payload) {
  exec('INSERT OR REPLACE INTO kline_cache(code,period,ts,payload) VALUES(?,?,?,?)',
    code, 'day', new Date().toISOString(), JSON.stringify(payload))
}

/** K线缓存是否够新：同一天写的才算（分时/当日K只在当天有效）。 */
function klineFresh(node) {
  if (!node || !Array.isArray(node.kline) || !node.kline.length) return false
  return String(node._ts ?? '').slice(0, 10) === today()
}

function parseBar(bar) {
  const arr = Array.isArray(bar) ? bar : []
  return {
    date: String(arr[0] ?? ''),
    open: num(arr[1]),
    close: num(arr[2]),
    high: num(arr[3]),
    low: num(arr[4]),
    volume: num(arr[5]),
  }
}

function avg(list, n) {
  if (list.length < n) return null
  const slice = list.slice(-n)
  return r2(slice.reduce((a, b) => a + b, 0) / n)
}

// ---------------------------------------------------------------- 工具

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  const defineTool = loadDefineTool()

  // 1) 快照：多只票一次拿全（AI 最常用的那个）
  ctx.tools.register(defineTool({
    name: 'quote_snapshot',
    description: '取 A股/港股/美股的实时行情快照（可能延迟，接口无授权）。用在「现在多少钱」「涨了多少」「成交量多大」这类问题。',
    parameters: {
      codes: {
        type: 'array',
        items: { type: 'string' },
        required: true,
        description: '股票代码，可写 600519 / 000001.SZ / HK00700 / AAPL，一次最多 40 个',
      },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => {
        const rows = Array.isArray(value?.rows) ? value.rows : []
        if (!rows.length) return [{ type: 'text', text: value?.err ? `没取到行情：${value.err}` : '没取到行情（代码为空或接口无响应）' }]
        const lines = rows.map((r) => `${r.name || r.code} ${r.code}  ${r.price}  ${sign(r.pct)}%  额 ${money(r.amount)}  换手 ${num(r.turn)}%`)
        const tail = value.partial ? `\n注意：部分批次失败（${value.partial}）` : ''
        return [{ type: 'text', text: lines.join('\n') + tail }]
      },
    },
    async execute(args) {
      const source = marketSource()
      const list = (Array.isArray(args.codes) ? args.codes : []).map((c) => String(c)).filter(Boolean).slice(0, 40)
      if (!list.length) return { rows: [], fetchedAt: new Date().toISOString(), err: 'codes 为空' }
      const res = await source.fetchQuotes(list)
      if (res.ok) cacheQuotes(res.quotes)
      const bySym = res.quotes ?? {}
      const rows = list.map((code) => {
        const q = bySym[tencentOf(code, source)]
        if (!q) return { code, name: '', price: 0, pct: 0, chg: 0, amount: 0, turn: 0, high: 0, low: 0, open: 0, missing: true }
        return {
          code, name: q.name, price: q.price, pct: q.pct, chg: q.chg,
          open: q.open, high: q.high, low: q.low,
          amount: q.amount, turn: q.turn, vol: q.vol, mcap: q.mcap,
        }
      })
      return { rows, fetchedAt: res.fetchedAt ?? new Date().toISOString(), partial: res.partial ?? '', err: res.ok ? '' : (res.err ?? '') }
    },
  }))

  // 2) 自选 + 持仓 + 浮盈 + 账户：回答「我的票怎么样 / 今天赚了没」
  ctx.tools.register(defineTool({
    name: 'watchlist_read',
    description: '读用户的自选股与持仓（本地模拟盘：股数 / 成本 / 浮盈 / 账户现金与总资产），并附上这些票的最新报价。只读，不下单。',
    parameters: {},
    output: {
      schema: { type: 'json' },
      render: (_args, value) => {
        const lines = []
        const watch = Array.isArray(value?.watch) ? value.watch : []
        const pos = Array.isArray(value?.positions) ? value.positions : []
        lines.push(`自选 ${watch.length} 只 · 持仓 ${pos.length} 只`)
        if (pos.length) {
          lines.push('— 持仓 —')
          pos.forEach((p) => lines.push(`${p.name || p.code} ${p.code}  ${p.shares}股 成本 ${r2(p.cost)}  现价 ${p.price || '--'}  浮盈 ${sign(p.pnl)}（${sign(p.pnlPct)}%）`))
        }
        if (watch.length) {
          lines.push('— 自选 —')
          watch.forEach((w) => lines.push(`${w.name || w.code} ${w.code}  ${w.price || '--'}  ${sign(w.pct)}%`))
        }
        const a = value?.account ?? {}
        lines.push(`账户：总资产 ${a.totalAsset == null ? '未设置' : r2(a.totalAsset)} · 现金 ${r2(a.cash)} · 持仓市值 ${r2(a.mktValue)}`)
        if (value?.fetchedAt) lines.push(`报价时间 ${value.fetchedAt}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute() {
      const source = marketSource()
      const watch = rows('SELECT code,name FROM watchlist ORDER BY added_at').map((r) => ({ code: r.code, name: r.name }))
      const positions = rows('SELECT code,name,shares,avail,cost FROM positions ORDER BY added_at').map((r) => ({
        code: r.code, name: r.name, shares: num(r.shares), avail: num(r.avail), cost: num(r.cost),
      }))
      const codes = [...new Set([...watch.map((w) => w.code), ...positions.map((p) => p.code)])]
      let quotes = {}
      let fetchedAt = ''
      if (codes.length) {
        const res = await source.fetchQuotes(codes)
        if (res.ok) { quotes = res.quotes; cacheQuotes(quotes); fetchedAt = res.fetchedAt ?? '' }
      }
      const q = (code) => quotes[tencentOf(code, source)] ?? null
      const watchOut = watch.map((w) => {
        const x = q(w.code)
        return { code: w.code, name: w.name || (x?.name ?? ''), price: x?.price ?? null, pct: x?.pct ?? null }
      })
      let mktValue = 0
      const posOut = positions.map((p) => {
        const x = q(p.code)
        const price = x ? num(x.price) : 0
        const mv = r2(price * p.shares)
        mktValue += mv
        const pnl = r2((price - p.cost) * p.shares)
        return {
          code: p.code, name: p.name || (x?.name ?? ''), shares: p.shares, avail: p.avail, cost: r2(p.cost),
          price: price || null, mktValue: mv, pnl,
          pnlPct: p.cost > 0 && price > 0 ? r2((price - p.cost) / p.cost * 100) : null,
        }
      })
      const acct = row('SELECT cash,total_asset FROM account WHERE id=1')
      const stats = row(
        "SELECT COUNT(*) n, SUM(realized_pnl) realized, SUM(fee) fee FROM trades"
      )
      return {
        watch: watchOut,
        positions: posOut,
        account: {
          cash: num(acct?.cash),
          totalAsset: acct?.total_asset == null ? null : num(acct.total_asset),
          mktValue: r2(mktValue),
        },
        stats: { count: num(stats?.n), realized: r2(stats?.realized), fee: r2(stats?.fee) },
        fetchedAt,
      }
    },
  }))

  // 3) K线摘要：均线 / 60 日分位 / 区间高低 —— 判断超跌、位置、趋势
  ctx.tools.register(defineTool({
    name: 'kline_summary',
    description: '取日K（前复权）并算好均线、60 日分位、区间高低与连涨连跌天数，用来判断趋势/位置/超跌。不要用它算精确回测。',
    parameters: {
      code: { type: 'string', required: true, description: '股票代码，如 600519 / 000001.SZ / AAPL' },
      days: { type: 'integer', description: '回溯交易日数，默认 120，范围 20~500' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => {
        if (value?.err) return [{ type: 'text', text: `没取到K线：${value.err}` }]
        const lines = [
          `${value.name || value.code} ${value.code}  收盘 ${value.last}  ${sign(value.pct)}%`,
          `均线：MA5 ${value.ma5 ?? '--'} / MA10 ${value.ma10 ?? '--'} / MA20 ${value.ma20 ?? '--'} / MA60 ${value.ma60 ?? '--'}`,
          `区间：${value.days} 日最高 ${value.high} 最低 ${value.low} · 60 日分位 ${value.pct60 ?? '--'}% · 60 日涨跌 ${sign(value.r60)}%`,
          `节奏：连涨 ${value.upStreak} 天 / 连跌 ${value.downStreak} 天 · 区间内上涨 ${value.upDays} 天下跌 ${value.downDays} 天`,
        ]
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args) {
      const source = marketSource()
      const code = String(args.code ?? '').trim()
      if (!code) return { err: 'code 为空' }
      const days = Math.max(20, Math.min(500, Number(args.days) || 120))
      // 1) 先看当天缓存，够长就直接用
      let node = null
      const cachedRaw = row('SELECT payload,ts FROM kline_cache WHERE code=? AND period=?', code, 'day')
      if (cachedRaw) {
        try {
          const parsed = JSON.parse(cachedRaw.payload)
          parsed._ts = cachedRaw.ts
          if (klineFresh(parsed) && Array.isArray(parsed.kline) && parsed.kline.length >= days) node = parsed
        } catch { node = null }
      }
      // 2) 回源
      if (!node) {
        node = await source.fetchKline(code, 'day', days)
        if (node?.ok && node.kline?.length) cacheKline(code, node)
      }
      const bars = (node?.kline ?? []).map(parseBar).filter((b) => b.date && b.close > 0)
      if (!bars.length) return { code, err: node?.err || '接口没返回K线（代码可能不对，或上游限流）' }
      const closes = bars.map((b) => b.close)
      const last = bars[bars.length - 1]
      const prev = bars.length > 1 ? bars[bars.length - 2] : null
      const win = bars.slice(-days)
      const high = r2(Math.max(...win.map((b) => b.high)))
      const low = r2(Math.min(...win.map((b) => b.low)))
      // 60 日分位：当前价在区间里的位置（0=最低，100=最高）
      const pct60 = high > low ? r2((last.close - low) / (high - low) * 100) : null
      const back60 = bars.length > 61 ? bars[bars.length - 61] : bars[0]
      // 连涨连跌：按收盘价逐日比
      let up = 0
      let down = 0
      for (let i = bars.length - 1; i > 0; i--) {
        if (bars[i].close > bars[i - 1].close) { if (down) break; up++ }
        else if (bars[i].close < bars[i - 1].close) { if (up) break; down++ }
        else break
      }
      // 名称优先从自选/持仓里认（不再多发一次行情请求）
      const named = row('SELECT name FROM watchlist WHERE code=?', code) || row('SELECT name FROM positions WHERE code=?', code)
      return {
        code,
        name: named?.name ?? '',
        days: win.length,
        last: r2(last.close),
        pct: prev && prev.close > 0 ? r2((last.close - prev.close) / prev.close * 100) : 0,
        ma5: avg(closes, 5), ma10: avg(closes, 10), ma20: avg(closes, 20), ma60: avg(closes, 60),
        high, low, pct60,
        r60: back60 && back60.close > 0 ? r2((last.close - back60.close) / back60.close * 100) : 0,
        upStreak: up, downStreak: down,
        upDays: win.filter((b) => b.close >= b.open).length,
        downDays: win.filter((b) => b.close < b.open).length,
        bars: win.length,
        from: node?._ts ? 'cache' : 'live',
      }
    },
  }))

  // 4) 榜单：回答「我该看哪些」——给市场事实，不替用户挑股
  ctx.tools.register(defineTool({
    name: 'rank_list',
    description: '拉全市场榜单：涨幅榜 / 跌幅榜 / 近 60 日强势 / 今日涨停。用户问「现在有什么可看的」「哪些票涨得好」「今天有涨停吗」时先拉这个，再按需 quote_snapshot / kline_summary 细看。只陈述市场事实，不荐股、不预测。',
    parameters: {
      kind: { type: 'string', description: 'up=涨幅榜（默认） / down=跌幅榜 / r60=近60日强势 / limit=今日涨停' },
      limit: { type: 'integer', description: '返回条数，默认 20，最大 50' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => {
        if (value?.err) return [{ type: 'text', text: `没取到榜单：${value.err}` }]
        const rowsOut = Array.isArray(value?.rows) ? value.rows : []
        if (!rowsOut.length) return [{ type: 'text', text: '榜单为空（这会儿没有符合的票，或上游限流）' }]
        const head = ({ up: '涨幅榜', down: '跌幅榜', r60: '近 60 日强势', limit: '今日涨停' })[value.kind] || '榜单'
        const lines = rowsOut.map((r, i) => `${i + 1}. ${r.name} ${r.code}  ${r.price}  ${sign(r.pct)}%  额 ${money(r.amount)}  换手 ${r.turn}%${r.r60 ? '  60日 ' + sign(r.r60) + '%' : ''}`)
        return [{ type: 'text', text: `${head}（共 ${value.total} 只，列出前 ${rowsOut.length}）\n` + lines.join('\n') }]
      },
    },
    async execute(args) {
      const source = marketSource()
      const kinds = ['up', 'down', 'r60', 'limit']
      const kind = kinds.includes(String(args.kind ?? '')) ? String(args.kind) : 'up'
      const n = Math.max(1, Math.min(50, Number(args.limit) || 20))
      const opt = kind === 'r60'
        ? { sort: 'r60', pages: 2 }
        : { type: kind === 'down' ? 'down' : 'up', sort: 'pct', pages: 2 }
      const res = await source.fetchRank(opt)
      let list = Array.isArray(res.list) ? res.list : []
      if (kind === 'limit') list = list.filter((x) => x.atLimit)
      return {
        kind,
        total: list.length,
        ts: res.ts ?? null,
        err: res.ok ? '' : (res.err ?? ''),
        rows: list.slice(0, n).map((x) => ({
          code: x.code, name: x.name, price: r2(x.price), pct: r2(x.pct),
          amount: num(x.amount), turn: r2(x.turn), r60: r2(x.r60), atLimit: !!x.atLimit,
        })),
      }
    },
  }))

  // 5) 模拟盘账户：本金 / 可用 / 持仓浮盈 / 已实现 / 收益率 / 最近成交
  ctx.tools.register(defineTool({
    name: 'sim_account',
    description: '读股市模拟盘账户：虚拟本金、可用资金、持仓与浮盈、累计已实现、收益率、最近成交。用户问「我模拟盘赚了没 / 还有多少钱 / 持仓怎么样」时用。只读，不下单。',
    parameters: {},
    output: {
      schema: { type: 'json' },
      render: (_args, value) => {
        if (value?.opened === false) return [{ type: 'text', text: '模拟账户还没开：去「模拟下单」面板设个虚拟本金开通。' }]
        const lines = [
          `虚拟本金 ${r2(value.initial)} · 总资产 ${r2(value.total)} · 可用 ${r2(value.cash)} · 市值 ${r2(value.mktValue)}`,
          `浮动 ${sign(value.pnl)} · 已实现 ${sign(value.realized)} · 收益率 ${sign(value.retPct)}% · 累计费用 ${r2(value.feeTotal)}`,
        ]
        const pos = Array.isArray(value?.positions) ? value.positions : []
        if (pos.length) {
          lines.push('— 持仓 —')
          pos.forEach((p) => lines.push(`${p.name || p.code} ${p.code}  ${p.shares}股（可用 ${p.avail}） 成本 ${r2(p.cost)} 现价 ${p.price ?? '--'} 浮盈 ${sign(p.pnl)}`))
        }
        const trades = Array.isArray(value?.trades) ? value.trades : []
        if (trades.length) {
          lines.push('— 最近成交 —')
          trades.forEach((t) => lines.push(`${t.side === 'buy' ? '买' : '卖'} ${t.name || t.code} ${t.shares}股 @ ${r2(t.price)} 费 ${r2(t.fee)}${t.side === 'sell' ? ' 盈亏 ' + sign(t.realized_pnl) : ''}`))
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute() {
      const store = stockStore()
      const a = store.simAccount()
      const positions = store.listPositions().map((p) => ({
        code: p.code, name: p.name, shares: num(p.shares), avail: num(p.avail), cost: r2(p.cost),
      }))
      let quotes = {}
      if (positions.length) {
        try {
          const res = await marketSource().fetchQuotes(positions.map((p) => p.code))
          if (res.ok) quotes = res.quotes
        } catch { /* 没报价就按成本价算，别把整个账户读挂了 */ }
      }
      const source = marketSource()
      let mktValue = 0
      let pnl = 0
      positions.forEach((p) => {
        const price = quotes[tencentOf(p.code, source)]?.price ?? p.cost
        p.price = r2(price)
        p.mktValue = r2(price * p.shares)
        p.pnl = r2((price - p.cost) * p.shares)
        mktValue += p.mktValue
        pnl += p.pnl
      })
      const total = r2(num(a.cash) + mktValue)
      const base = num(a.deposited)
      const trades = store.listSimTrades(8).map((t) => ({
        side: t.side, code: t.code, name: t.name, shares: num(t.shares), price: r2(t.price),
        fee: r2(t.fee), realized_pnl: r2(t.realized_pnl), ts: t.created_at,
      }))
      return {
        opened: !!a.opened, initial: a.initial, cash: a.cash, deposited: a.deposited, withdrawn: a.withdrawn,
        realized: a.realized, feeTotal: a.feeTotal, mktValue: r2(mktValue), pnl: r2(pnl), total,
        retPct: base > 0 ? r2((total + num(a.withdrawn) - base) / base * 100) : 0,
        positions, trades,
      }
    },
  }))

  // 6) 模拟下单：与面板同一套规则（stock-store.js），只在用户明确要求时调
  ctx.tools.register(defineTool({
    name: 'sim_trade',
    description: '在股市模拟盘买卖（虚拟本金，不连券商、不动真钱）。只有用户明确说「模拟买 / 模拟卖某只票 N 股」时才调用；成交前把价格、金额、费用说清楚，成交后报成交价与剩余可用资金。规则与面板一致：A股 100 股一手、T+1、涨跌停、佣金最低 5 元。',
    parameters: {
      code: { type: 'string', required: true, description: '股票代码，如 600519 / 000001.SZ / AAPL' },
      side: { type: 'string', required: true, description: 'buy = 买入，sell = 卖出' },
      qty: { type: 'integer', required: true, description: '股数；A股是 100 的整数倍（清仓可含零股）' },
      order_type: { type: 'string', description: 'market = 市价（默认，按现价成交）/ limit = 限价' },
      limit_price: { type: 'number', description: '限价单价格；市价单不填。买单限价低于现价、卖单高于现价时模拟器不排队、不会成交' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => {
        if (value?.error) return [{ type: 'text', text: `没成交：${value.error}` }]
        const f = value.fill ?? {}
        const lines = [
          `${f.side === 'buy' ? '买入' : '卖出'} ${f.name} ${f.code} ${f.qty} 股 @ ${r2(f.price)}`,
          `金额 ${r2(f.amount)} · 费用 ${r2(f.feeTotal)}（佣金 ${r2(f.commission)}${f.stamp ? ' / 印花税 ' + r2(f.stamp) : ''} / 过户 ${r2(f.transfer)}）`,
        ]
        if (f.side === 'sell') lines.push(`本次已实现 ${sign(f.realized)}`)
        lines.push(`成交后可用 ${r2(value.account?.cash)}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args) {
      const store = stockStore()
      const source = marketSource()
      const code = String(args.code ?? '').trim()
      if (!code) return { error: 'code 为空' }
      if (!store.simAccount().opened) return { error: '模拟账户还没开：让用户在「模拟下单」面板设本金开通' }
      const qty = Number(args.qty)
      if (!(qty > 0)) return { error: 'qty 要是正数' }
      const res = await source.fetchQuotes([code])
      const quote = res.ok ? (res.quotes[tencentOf(code, source)] ?? null) : null
      if (!quote) return { error: `取不到 ${code} 的报价（代码不对 / 停牌 / 接口没响应）` }
      if (res.ok) cacheQuotes(res.quotes)
      const out = store.simOrder({
        code,
        name: quote.name ?? '',
        side: args.side === 'sell' ? 'sell' : 'buy',
        qty,
        orderType: args.order_type === 'limit' ? 'limit' : 'market',
        limitPrice: num(args.limit_price),
      }, quote)
      if (out.error) return { error: out.error, calc: out.calc }
      return out
    },
  }))

  // 插件被卸载 / 重载时收尾：不关连接会留下 -wal/-shm，热更新与备份会撞 EBUSY
  return function dispose() {
    try { conn?.close() } catch { /* 已经关了 */ }
    conn = null
    try { storeInst?.close() } catch { /* 已经关了 */ }
    storeInst = null
  }
}

