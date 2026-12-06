#!/usr/bin/env node
// @功能台 {"name":"上下文总线","group":"引擎","freq":"按需","plain":"把记忆回响 / 回信路由 / 社交策略的每轮注入合并成一条消息：统一排序、总预算、统一台账","why":"之前三个插件各追加一条 role:user，模型要分辨哪条是真用户，预算与去重也各算各的","label":"上下文总线","timeout":180000,"args":["--check"],"okCodes":[1]}
// context-bus.mjs —— 把 dsh-context-bus 装进当前 profile（2026-12-01）
//
// 为什么走 patch 的 `- insert:` 而不是 bundle：
//   三个业务插件（记忆回响 / 回信路由 / 社交策略）都是 insert 装进来的，装法保持一致；
//   insert 带完整 id + name 是「新增一条」，不会触发 `patch: entry not found`。
//
// ⚠ 顺序是这个插件能不能工作的前提：
//   `agent/pre-step` 是瀑布：先注册的插件包住后面的，处理阶段**最后**才轮到它 ——
//   只有最后处理，才收得齐别的插件在 await next() 期间 add 的段。
//   所以本脚本把总线段插在 patch 的**第一个 insert 之前**（= 最先注册）。
//
// 用法：
//   node 工具\context-bus.mjs --check                    只看状态（只读）
//   node 工具\context-bus.mjs --apply                    装插件 + 插到 patch 最前（enforce）
//   node 工具\context-bus.mjs --apply --profile workbench
//   node 工具\context-bus.mjs --mode shadow              只记日志、不接管（业务插件走老路）
//   node 工具\context-bus.mjs --off                      从 patch 摘掉（插件文件保留）
// ⚠ 装完/改完必须重启整壳（⛔ 不要只重启引擎，token 会失效）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __HERE = path.dirname(fileURLToPath(import.meta.url))
const DSH_HOME = process.env.DSH_HOME || process.env.DSH_CUSTOMER_HOME || path.join(__HERE, '..', '引擎数据', '.dsh')
const SRC = path.join(__HERE, '..', '插件', '上下文总线')
const argv = process.argv.slice(2)
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] || d) : d }
const on = (f) => argv.includes(f)
const PROFILE_NAME = String(val('--profile', process.env.DSH_PROFILE || 'workbench'))
const PROFILE = path.join(DSH_HOME, 'profiles', PROFILE_NAME)
const DEST = path.join(PROFILE, 'node_modules', 'dsh-context-bus')
const PATCH = path.join(PROFILE, 'cordis.patch.yml')
const LOG = path.join(DSH_HOME, 'logs', 'context-bus.jsonl')
const BEGIN = '# ---- 2026-12-01 上下文总线'
const budget = String(val('--budget', '6800'))
const mode = String(val('--mode', '') || '')

function patchText() {
  return fs.existsSync(PATCH) ? fs.readFileSync(PATCH, 'utf8') : ''
}

function blockOf(m) {
  return [
    BEGIN + '：把各插件每轮注入合并成一条消息（工具\\context-bus.mjs 装）----',
    '# 必须排在最前：agent/pre-step 是瀑布，最先注册的插件最后处理，才收得齐各插件的 add()',
    '- insert:',
    '    - id: context-bus',
    '      name: "dsh-context-bus"',
    '      config:',
    '        mode: ' + m,
    '        budget: ' + budget,
  ].join('\n')
}

/** 精确摘除：从 BEGIN 行删到 budget 行（含行尾换行），并吃掉前面的空行 */
function stripBlock(text) {
  const i = text.indexOf(BEGIN)
  if (i < 0) return text
  const b = text.indexOf('budget:', i)
  if (b < 0) return text
  const j = text.indexOf('\n', b)
  const end = j < 0 ? text.length : j + 1
  let start = i
  while (start > 0 && (text[start - 1] === '\n' || text[start - 1] === '\r')) start -= 1
  return text.slice(0, start) + '\n' + text.slice(end)
}

/** 插到第一个顶层 `- insert:` 之前；没有 insert 就追加到末尾 */
function insertFirst(text, block) {
  const m = /^- insert:/m.exec(text)
  if (!m) return text.replace(/\s*$/u, '\n') + block + '\n'
  return text.slice(0, m.index) + block + '\n\n' + text.slice(m.index)
}

function positionInfo(text) {
  const begin = text.indexOf(BEGIN)
  const mem = text.indexOf('dsh-memory-recall')
  const cmdpatch = text.indexOf('dsh-command-guard')
  return {
    registered: begin >= 0,
    beforeMemory: begin >= 0 && mem >= 0 ? begin < mem : null,
    beforeGuard: begin >= 0 && cmdpatch >= 0 ? begin < cmdpatch : null,
    firstInsert: /^- insert:/m.test(text),
  }
}

function logSummary() {
  const out = { lines: 0, merged: 0, shadow: 0, errors: 0, over: 0, avgSections: 0, avgChars: 0, last: null }
  let secSum = 0, charSum = 0, n = 0
  try {
    const rows = fs.readFileSync(LOG, 'utf8').trim().split(/\r?\n/).filter(Boolean)
    out.lines = rows.length
    for (const row of rows.slice(-300)) {
      try {
        const j = JSON.parse(row)
        if (j.ok === false) { out.errors += 1; continue }
        if (j.mode === 'shadow') { out.shadow += 1; continue }
        if (!j.merged) continue
        out.merged += 1
        if (j.over) out.over += 1
        secSum += (j.sections || []).length
        charSum += Number(j.total) || 0
        n += 1
        out.last = { at: j.at, sections: (j.sections || []).map((s) => s.id + ':' + s.chars), total: j.total, dropped: (j.dropped || []).map((s) => s.id) }
      } catch { /* 单行坏不挡统计 */ }
    }
    if (n) { out.avgSections = Math.round(secSum / n * 10) / 10; out.avgChars = Math.round(charSum / n) }
  } catch { /* 还没有记录 */ }
  return out
}

function statusInfo() {
  const text = patchText()
  const pos = positionInfo(text)
  return {
    at: Date.now(),
    installed: fs.existsSync(path.join(DEST, 'index.js')),
    registered: pos.registered,
    mode: (text.match(/id: context-bus[\s\S]*?mode: (\w+)/) || [])[1] || null,
    position: pos,
    log: logSummary(),
    profile: PROFILE,
  }
}

function status() {
  const s = statusInfo()
  if (on('--json')) { console.log(JSON.stringify(s)); return s.installed && s.registered && s.position.beforeMemory !== false }
  console.log('插件文件：' + (s.installed ? '已装 ' + DEST : '未装'))
  console.log('patch 登记：' + (s.registered ? '已登记' : '未登记') + (s.registered ? '（mode=' + (s.mode || '—') + '）' : ''))
  if (s.registered) {
    console.log('注册顺序：' + (s.position.beforeMemory === false
      ? '✗ 排在 memory-recall 之后 —— 收不齐别的插件，先 --apply 重插'
      : '✓ 在业务插件之前（最先注册、最后处理）'))
  }
  const L = s.log
  if (L.lines) {
    console.log('合并台账：' + L.lines + ' 条 · 合并 ' + L.merged + ' 轮 · 影子 ' + L.shadow + ' 轮 · 失败 ' + L.errors + ' 轮'
      + (L.merged ? ' · 平均 ' + L.avgSections + ' 段 / ' + L.avgChars + ' 字' + (L.over ? ' · 超预算 ' + L.over + ' 轮' : '') : ''))
    if (L.last) console.log('  最近：' + L.last.at + ' · ' + L.last.sections.join(' / ') + ' · 合计 ' + L.last.total + ' 字' + (L.last.dropped.length ? ' · 裁掉 ' + L.last.dropped.join(',') : ''))
  } else {
    console.log('合并台账：还没有（重启整壳后跑一轮会话再来看）')
  }
  console.log('profile：' + PROFILE)
  return s.installed && s.registered && s.position.beforeMemory !== false
}

if (!argv.length || on('--check')) process.exit(status() ? 0 : 1)

if (on('--off')) {
  const text = patchText()
  if (!text.includes(BEGIN)) { console.log('· patch 里本来就没有上下文总线'); process.exit(0) }
  fs.writeFileSync(PATCH, stripBlock(text), 'utf8')
  console.log('✓ 已从 patch 摘除（重启整壳后不再加载；插件文件保留以便回装）')
  process.exit(0)
}

if (on('--mode')) {
  if (!['shadow', 'enforce'].includes(mode)) { console.error('✗ --mode 只认 shadow / enforce'); process.exit(2) }
  if (!patchText().includes(BEGIN)) { console.error('✗ 还没装（先 --apply）'); process.exit(2) }
  fs.writeFileSync(PATCH, insertFirst(stripBlock(patchText()), blockOf(mode)), 'utf8')
  console.log('✓ 模式已改为 ' + mode + '（重启整壳后生效）')
  process.exit(0)
}

if (on('--apply')) {
  if (!fs.existsSync(path.join(SRC, 'index.js'))) { console.error('✗ 插件源不存在：' + SRC); process.exit(2) }
  // 1. 拷插件（不拷自检与说明，保持 node_modules 干净）
  fs.rmSync(DEST, { recursive: true, force: true })
  fs.mkdirSync(DEST, { recursive: true })
  for (const f of fs.readdirSync(SRC)) {
    if (f === 'selfcheck.mjs' || f === '说明.md') continue
    fs.copyFileSync(path.join(SRC, f), path.join(DEST, f))
  }
  // 2. patch 先摘后插：保证插在最前，mode 也一并刷新
  const m = mode === 'shadow' ? 'shadow' : 'enforce'
  let text = stripBlock(patchText())
  text = insertFirst(text, blockOf(m))
  fs.writeFileSync(PATCH, text, 'utf8')
  console.log('✓ 已装：' + DEST)
  console.log('✓ 已插到 patch 最前（mode=' + m + ' · budget=' + budget + '）—— 最先注册、最后处理')
  console.log('✓ profile：' + PROFILE)
  const s = statusInfo()
  if (s.position.beforeMemory === false) {
    console.error('✗ 顺序自检失败：总线段不在 memory-recall 之前，先排查 patch 再重启')
    process.exit(1)
  }
  console.log('⚠ 需要重启整壳才生效：双击 12-源码照搬\\启动.vbs（⛔ 不要只重启引擎）')
  console.log('  生效后先看 工具\\context-bus.mjs --check 的「合并台账」：合并 1 轮就说明接管成功')
  process.exit(0)
}

console.error('用法：node 工具\\context-bus.mjs --check | --apply [--profile workbench] | --mode shadow|enforce | --off')
process.exit(2)
