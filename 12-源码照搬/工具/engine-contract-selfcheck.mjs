#!/usr/bin/env node
// @功能台 {"name":"引擎契约自检","group":"guard","freq":"按需","plain":"只读核对工作台与引擎的扩展点契约：装配/可见性/每轮/拒绝/观测五个点是否还在，插件是否真注入过，场景与会话绑定是否对得上。","why":"引擎整目录替换，扩展点改名或插件契约变化时插件会静默失效；升级前后各跑一次才能定位断在哪。","label":"跑一遍"}
// engine-contract-selfcheck.mjs —— 工作台 ⇄ DSH 引擎的扩展点契约探针（2026-11-26）
//
// 为什么单独一份：
//   selfcheck.mjs 管环境、engine-after.mjs 管上游锚点与 patch、sessions.mjs 管会话绑定，
//   但没有一处回答「工作台概念挂的那几个扩展点还在不在、注入到底发生了没有」。
//   「已挂载」日志只能证明插件被加载，证明不了 pre-step 契约没变——
//   契约一变，插件会静默退回 next()：对话照常，记忆不注入。
//
// 只读：不启引擎、不重启整壳、不改 profile、不写会话、不联网。
// 用法：
//   node 12-源码照搬\工具\engine-contract-selfcheck.mjs            # 人读
//   node 12-源码照搬\工具\engine-contract-selfcheck.mjs --json      # 机器读
//   node 12-源码照搬\工具\engine-contract-selfcheck.mjs --基线      # 存升级前基线（外壳\data\引擎契约-基线.json）
//   node 12-源码照搬\工具\engine-contract-selfcheck.mjs --对基线    # 与基线逐点对比，打印变了哪几点
//   node … --strict                                   # 提醒也当失败（CI 用）
// 退出码：0 无失败 / 1 有失败（--strict 时含提醒）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 1. 路径：一律按本文件位置推导，安装版走 DSH_SHELL_DATA / DSH_HOME
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')                       // 12-源码照搬
const ENGINE = process.env.DSH_ENGINE_DIR || path.join(ROOT, '引擎')
const SHELL = path.join(ROOT, '外壳')
const SCEN_DIR = path.join(SHELL, 'scenarios')
const DATA = process.env.DSH_SHELL_DATA || path.join(SHELL, 'data')
const DSH_HOME = process.env.DSH_HOME || process.env.DSH_CUSTOMER_HOME || path.join(ROOT, '引擎数据', '.dsh')
const PROFILE = path.join(DSH_HOME, 'profiles', 'web')
const PATCH = path.join(PROFILE, 'cordis.patch.yml')
const BASELINE = path.join(DATA, '引擎契约-基线.json')
const LOGS = path.join(DSH_HOME, 'logs')

const argv = process.argv.slice(2)
const WANT_JSON = argv.includes('--json')
const WANT_BASE = argv.includes('--基线')
const WANT_DIFF = argv.includes('--对基线')
const STRICT = argv.includes('--strict')

// 2. 小工具：只读文件系统，失败一律给出「读不到」而不是吞掉
function readText(p) {
  try { return fs.readFileSync(p, 'utf8') } catch { return '' }
}
function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return null }
}
function isFile(p) {
  try { return fs.statSync(p).isFile() } catch { return false }
}
function mtime(p) {
  try { return fs.statSync(p).mtimeMs } catch { return 0 }
}
function rel(p) {
  return path.relative(ROOT, p).split(path.sep).join('/')
}
function ago(ms) {
  const t = Date.now() - ms
  if (!ms) return '—'
  if (t < 0) return '刚刚'
  const min = Math.floor(t / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return min + ' 分钟前'
  const hr = Math.floor(min / 60)
  if (hr < 24) return hr + ' 小时前'
  return Math.floor(hr / 24) + ' 天前'
}
function tailJsonl(file, n) {
  const rows = readText(file).trim().split(/\r?\n/).filter(Boolean).slice(-(n || 300))
  const out = []
  for (const row of rows) { try { out.push(JSON.parse(row)) } catch { /* 单行坏不影响整份 */ } }
  return out
}
function nowText() {
  const d = new Date()
  const p = (x) => String(x).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

// 3. 引擎就位：两套布局都认；打包版还要 node_modules 完整（与 engine-bootstrap.js 同源判据）
function engineInfo() {
  const layouts = [
    { layout: '打包版', entry: path.join('lib', 'bin.js') },
    { layout: '源码版', entry: path.join('apps', 'cli', 'lib', 'bin.js') },
  ]
  for (const l of layouts) {
    const entry = path.join(ENGINE, l.entry)
    if (!isFile(entry)) continue
    const pkg = readJson(path.join(ENGINE, 'package.json')) || {}
    const depsOk = isFile(path.join(ENGINE, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'package.json'))
    return {
      ok: l.layout === '源码版' || depsOk,
      layout: l.layout,
      entry: l.entry,
      version: String(pkg.version || '?'),
      depsOk: depsOk,
      text: l.layout === '源码版' || depsOk ? '' : '入口在，但缺 @deepseek-ai/dsh-app-boot（node_modules 不完整）',
    }
  }
  return { ok: false, layout: '', entry: '', version: '?', depsOk: false, text: '引擎目录里没有 lib/bin.js 或 apps/cli/lib/bin.js' }
}

// 4. 扩展点文档：优先中文 cookbook；引擎包不带文档时，静态核对降级为 skip（运行时证据照判）
const DOC_CANDIDATES = [
  'docs/cookbook/extension-cookbook.zh.md',
  'docs/cookbook/extension-cookbook.md',
  'docs/architecture.zh.md',
  'docs/architecture.md',
]
function docInfo() {
  for (const d of DOC_CANDIDATES) {
    const p = path.join(ENGINE, d)
    if (isFile(p)) return { path: p, text: readText(p) }
  }
  return null
}

// 5. 契约点：五类语义 + 生命周期，一一对应「工作台概念 → 合法载体」
const POINTS = [
  { id: 'C1', cls: '装配', name: 'systemPrompt.section', needles: ['ctx.systemPrompt.section()'], level: 'plan' },
  { id: 'C2', cls: '可见性', name: 'tools.restrict', needles: ['ctx.tools.restrict()'], level: 'plan' },
  { id: 'C3', cls: '每轮', name: 'agent/pre-step', needles: ['agent/pre-step'], level: 'must' },
  { id: 'C4', cls: '拒绝', name: 'tools.guard / pre-execute', needles: ['ctx.tools.guard()', 'tools/pre-execute'], level: 'must' },
  { id: 'C5', cls: '观测', name: 'session/event', needles: ['session/event'], level: 'plan' },
  { id: 'C6', cls: '生命周期', name: 'agent/created', needles: ['agent/created'], level: 'plan' },
]

// 6. 私有插件：文件在 + patch 里登记，两个都算落位
const PLUGINS = [
  { pkg: 'dsh-memory-recall', label: '记忆回响' },
  { pkg: 'dsh-social-policy', label: '社交策略' },
  { pkg: 'dsh-chat-archive', label: '聊天档案' },
  { pkg: 'dsh-reply-router', label: '回信路由' },
  { pkg: 'dsh-self-talk', label: '自动开口/任务总线' },
]

// 7. 逐点核对
const rows = []

function push(id, kind, cls, name, level, status, detail) {
  rows.push({ id, kind, cls, name, level, status, detail })
}

function checkEngine() {
  const eng = engineInfo()
  push('C0', 'engine', '就位', '引擎入口', 'must', eng.ok ? 'pass' : 'fail',
    eng.ok ? (eng.version + ' · ' + eng.layout + '（' + eng.entry + '）') : eng.text)
  return eng
}

function checkPoints(doc) {
  for (const pt of POINTS) {
    let status = 'skip'
    let detail = '引擎包未带扩展点文档，静态无从核对（运行时证据另判）'
    if (doc) {
      const hit = pt.needles.find((n) => doc.text.includes(n))
      if (hit) {
        status = 'pass'
        detail = '文档命中'
      } else {
        status = pt.level === 'must' ? 'fail' : 'warn'
        detail = '文档里找不到 ' + pt.needles.join(' / ') + '：扩展点可能改名或移除'
      }
    }
    push(pt.id, 'point', pt.cls, pt.name, pt.level, status, detail)
  }
}

function checkPlugins() {
  const patch = readText(PATCH)
  const missing = []
  const unregistered = []
  for (const p of PLUGINS) {
    if (!isFile(path.join(PROFILE, 'node_modules', p.pkg, 'index.js'))) missing.push(p.label)
    else if (!patch.includes('name: "' + p.pkg + '"')) unregistered.push(p.label)
  }
  let status = 'pass'
  let detail = PLUGINS.length + '/' + PLUGINS.length + ' 已装 · patch 已登记'
  if (missing.length) { status = 'fail'; detail = '未装：' + missing.join(' / ') + '（跑对应 工具\\*.mjs --apply）' }
  else if (unregistered.length) { status = 'warn'; detail = '已装但 patch 未登记：' + unregistered.join(' / ') }
  push('P1', 'plugin', '插件', '私有插件落位', 'must', status, detail)
}

function checkPreStepRuntime() {
  const mount = readText(path.join(LOGS, 'memory-recall.log'))
  const mounted = mount.includes('已挂载')
  const modeHit = (mount.match(/已挂载 mode=(\w+)/) || [])[1] || ''
  const inj = tailJsonl(path.join(LOGS, 'memory-recall.jsonl'))
  const lastOk = inj.slice().reverse().find((r) => r && r.ok)
  const recent = lastOk && (Date.now() - Date.parse(lastOk.at) < 72 * 3600 * 1000)
  if (!mounted) {
    push('R3', 'runtime', '每轮', '注入真的发生', 'must', 'fail', '没有「已挂载」记录：插件未被引擎加载（重启整壳后再看）')
    return
  }
  if (!recent) {
    push('R3', 'runtime', '每轮', '注入真的发生', 'must', 'warn', '已挂载' + (modeHit ? ' mode=' + modeHit : '') + '，但近 72h 没有注入记录（面板发一条消息再看）')
    return
  }
  const who = [lastOk.scene || '—', lastOk.panel ? '面板 ' + lastOk.panel : ''].filter(Boolean).join(' · ')
  push('R3', 'runtime', '每轮', '注入真的发生', 'must', 'pass',
    '已挂载' + (modeHit ? ' mode=' + modeHit : '') + ' · 最近注入 ' + ago(Date.parse(lastOk.at)) + '（' + who + ' · ' + (lastOk.bytes || 0) + ' B）')
}

function checkGuardRuntime() {
  const rowsLog = tailJsonl(path.join(LOGS, 'reply-router.jsonl'))
  const guard = rowsLog.slice().reverse().find((r) => r && r.kind === 'guard')
  if (!guard) {
    push('R4', 'runtime', '拒绝', '硬闸真的挂上', 'must', 'warn', '还没有 guard 记录（重启整壳后产生）')
    return
  }
  if (guard.registered === true) {
    push('R4', 'runtime', '拒绝', '硬闸真的挂上', 'must', 'pass', 'guard registered:true · ' + ago(Date.parse(guard.at)))
  } else {
    push('R4', 'runtime', '拒绝', '硬闸真的挂上', 'must', 'fail', 'guard registered:false（' + (guard.reason || 'tools.guard 不可用') + '）')
  }
}

function checkScenes() {
  let files = []
  try { files = fs.readdirSync(SCEN_DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_')) } catch { files = [] }
  if (!files.length) {
    push('D1', 'data', '场景', '场景与会话绑定', 'must', 'fail', '没读到场景 JSON：' + rel(SCEN_DIR))
    return
  }
  let ai = 0
  const bad = []
  for (const f of files) {
    const j = readJson(path.join(SCEN_DIR, f))
    if (!j || !Array.isArray(j.panels)) { bad.push(f + '（解析失败）'); continue }
    for (const p of j.panels) {
      if (!p || p.type !== 'harness' || !p.sessionId) continue
      ai++
      if (!p.sessionTitle) bad.push(f + ':' + (p.id || '?') + ' 缺 sessionTitle')
      if (!/^session-/.test(String(p.sessionId))) bad.push(f + ':' + (p.id || '?') + ' sessionId 形状不对')
    }
  }
  push('D1', 'data', '场景', '场景与会话绑定', 'must', bad.length ? 'fail' : 'pass',
    bad.length ? bad.join('；') : files.length + ' 份场景 JSON · ' + ai + ' 个 AI 面板三字段齐')
}

function checkDerived() {
  const out = path.join(DATA, '场景能力.json')
  const src = path.join(SHELL, 'scene-capability.js')
  if (!isFile(out)) {
    push('D2', 'data', '场景', '能力派生文件', 'should', 'warn', '还没生成：跑 工具\\scene-capability.mjs 生成')
    return
  }
  const gap = mtime(src) - mtime(out)
  if (gap > 1000) {
    push('D2', 'data', '场景', '能力派生文件', 'should', 'warn', '比 scene-capability.js 旧 ' + ago(mtime(src)) + ' 的改动：跑 工具\\scene-capability.mjs 生成')
    return
  }
  push('D2', 'data', '场景', '能力派生文件', 'should', 'pass', '已是最新（' + ago(mtime(out)) + ' 生成）')
}

function checkEventStream() {
  const p = path.join(DATA, '事件流.jsonl')
  if (!isFile(p)) {
    push('D3', 'data', '观测', '统一事件流', 'plan', 'todo', '计划项：session/event → data\\事件流.jsonl（还没建）')
    return
  }
  const n = readText(p).trim().split(/\r?\n/).filter(Boolean).length
  push('D3', 'data', '观测', '统一事件流', 'plan', 'pass', n + ' 行 · ' + ago(mtime(p)))
}

// 8. 基线：升级前存，升级后对；状态变了的就是这次要改的地方
function baselineOf() {
  return {
    at: new Date().toISOString(),
    engine: { version: engineInfo().version, layout: engineInfo().layout },
    rows: rows.map((r) => ({ id: r.id, name: r.name, status: r.status, detail: r.detail })),
  }
}
function saveBaseline() {
  try {
    fs.mkdirSync(DATA, { recursive: true })
    fs.writeFileSync(BASELINE, JSON.stringify(baselineOf(), null, 2) + '\n', 'utf8')
    return true
  } catch { return false }
}
function diffBaseline() {
  const b = readJson(BASELINE)
  if (!b || !Array.isArray(b.rows)) return null
  const old = new Map(b.rows.map((r) => [r.id, r]))
  const changed = []
  for (const r of rows) {
    const o = old.get(r.id)
    if (!o) { changed.push({ id: r.id, name: r.name, from: '新增', to: r.status, detail: r.detail }); continue }
    if (o.status !== r.status) changed.push({ id: r.id, name: r.name, from: o.status, to: r.status, detail: r.detail })
  }
  return { at: b.at, version: (b.engine || {}).version || '?', changed }
}

// 9. 汇总与渲染
const STATUS_MARK = { pass: '✓', warn: '⚠', fail: '✗', todo: '—', skip: '·' }
const STATUS_CN = { pass: '通过', warn: '提醒', fail: '失败', todo: '待启用', skip: '未核对' }

function render(eng, diff, doc) {
  const c = { pass: 0, warn: 0, fail: 0, todo: 0, skip: 0 }
  for (const r of rows) c[r.status] = (c[r.status] || 0) + 1
  console.log('引擎契约自检（只读）  ' + nowText())
  console.log('引擎：' + (eng.version || '?') + ' · ' + (eng.layout || '未就位') + (eng.entry ? '（' + eng.entry + '）' : ''))
  console.log('扩展点文档：' + (doc ? rel(doc.path) : '引擎包未带（静态核对降级，运行时证据照判）'))
  const groups = [
    ['引擎与契约点（工作台概念 → 合法载体）', ['engine', 'point']],
    ['运行时证据（只看「已挂载」不算过）', ['runtime']],
    ['落位与数据', ['plugin', 'data']],
  ]
  for (const g of groups) {
    const list = rows.filter((r) => g[1].includes(r.kind))
    if (!list.length) continue
    console.log(g[0])
    for (const r of list) {
      console.log('  ' + STATUS_MARK[r.status] + ' ' + r.id + ' ' + pad(r.cls, 8) + ' ' + pad(r.name, 26) + ' ' + r.detail)
    }
  }
  console.log('汇总：' + STATUS_CN.pass + ' ' + c.pass + ' · ' + STATUS_CN.warn + ' ' + c.warn + ' · ' + STATUS_CN.fail + ' ' + c.fail + ' · ' + STATUS_CN.todo + ' ' + c.todo + (c.skip ? ' · ' + STATUS_CN.skip + ' ' + c.skip : ''))
  if (WANT_DIFF) {
    if (!diff) console.log('对基线：没有基线文件（先在升级前跑 --基线）：' + rel(BASELINE))
    else if (!diff.changed.length) console.log('对基线：' + diff.version + ' · ' + diff.at + ' → 现在，逐点一致')
    else {
      console.log('对基线：' + diff.version + ' · ' + diff.at + ' → 现在，变了 ' + diff.changed.length + ' 点')
      for (const x of diff.changed) console.log('  ' + x.id + ' ' + x.name + '：' + x.from + ' → ' + x.to + '　' + x.detail)
    }
  }
  console.log('下一步：node 12-源码照搬\\外壳\\scripts\\sessions.mjs --check（会话真的还在才算过）')
  return c
}
function widthOf(s) {
  let w = 0
  for (const ch of String(s)) {
    const code = ch.codePointAt(0)
    w += (code >= 0x2e80 && code <= 0x9fff) || (code >= 0xff00 && code <= 0xff60) || (code >= 0x3000 && code <= 0x303f) ? 2 : 1
  }
  return w
}
function pad(s, n) {
  return String(s) + ' '.repeat(Math.max(0, n - widthOf(s)))
}

// 10. 主流程
const eng = checkEngine()
const doc = docInfo()
checkPoints(doc)
checkPlugins()
checkPreStepRuntime()
checkGuardRuntime()
checkScenes()
checkDerived()
checkEventStream()

let saved = false
if (WANT_BASE) saved = saveBaseline()
const diff = WANT_DIFF ? diffBaseline() : null

const counts = WANT_JSON
  ? (() => {
      const c = { pass: 0, warn: 0, fail: 0, todo: 0, skip: 0 }
      for (const r of rows) c[r.status] = (c[r.status] || 0) + 1
      return c
    })()
  : render(eng, diff, doc)

if (WANT_JSON) {
  console.log(JSON.stringify({
    at: new Date().toISOString(),
    engine: { root: rel(ENGINE), version: eng.version, layout: eng.layout, entry: eng.entry, ok: eng.ok },
    doc: doc ? rel(doc.path) : '',
    rows: rows,
    counts: counts,
    baseline: WANT_BASE ? (saved ? rel(BASELINE) : '写入失败') : '',
    diff: diff,
  }, null, 2))
}
if (WANT_BASE) console.log(saved ? '基线已存：' + rel(BASELINE) : '基线写入失败：' + rel(BASELINE))

process.exitCode = counts.fail > 0 || (STRICT && counts.warn > 0) ? 1 : 0
