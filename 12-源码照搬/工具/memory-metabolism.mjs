#!/usr/bin/env node
// @功能台 {"name":"记忆代谢","group":"记忆","freq":"按需","plain":"看每条记忆的牢固度/难度/可提取度，冻结与解冻，改模式与冻结线","why":"记忆不该只按天数排序：久不提要淡，想起一次要拉回来；冻结不等于删除","label":"看记忆寿命"}
/**
 * 记忆代谢 · 命令行（2026-11-27）
 *
 * 真源在 外壳\memory-metabolism.js（公式 / 扫描 / 状态）；这里只做参数与打印，面板走同一条 IPC。
 *
 * 用法：
 *   node memory-metabolism.mjs                     # 同 报告：总数 / 冻结 / 30 天后 / 平均 R + 前 30 条
 *   node memory-metabolism.mjs 报告 [--场景 X] [--只看冻结] [--词 "关键词"] [--条 200] [--json]
 *   node memory-metabolism.mjs 列   [同上]          # 报告 的别名
 *   node memory-metabolism.mjs 查 --id "mem:记忆/决策/x.md" [--json]
 *   node memory-metabolism.mjs 复习 --id "…" [--评分 good|hard] [--json]   # good = 解冻 / 想起一次
 *   node memory-metabolism.mjs 重置 --id "…"        # 删掉这条的代谢记录（回到按创建日重算）
 *   node memory-metabolism.mjs 设 --模式 on|shadow|off [--冻结线 0.5] [--冷却 60] [--权重 0.6]
 *   node memory-metabolism.mjs 自检 [--json]
 *
 * 模式：on 生效 / shadow 只算不拦（注入照旧）/ off 关闭
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import memoryDecay from '../外壳/memory-metabolism.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ARGV = process.argv.slice(2)

function flagOn(name) { return ARGV.includes(name) }
function val(name) {
  const i = ARGV.indexOf(name)
  if (i >= 0 && i + 1 < ARGV.length) return ARGV[i + 1]
  const eq = ARGV.find((a) => a.startsWith(name + '='))
  return eq ? eq.slice(name.length + 1) : ''
}
function jsonOn() { return flagOn('--json') }
function fail(msg, code) { console.error('✗ ' + msg); return code == null ? 2 : code }
function out(obj) { process.stdout.write(JSON.stringify(obj, null, 2) + '\n') }

function coreOf() {
  const root = (val('--root') || '').trim()
  if (!root) return memoryDecay
  const workbench = path.resolve(root)
  return memoryDecay.createCore({
    shellDir: path.join(workbench, '外壳'),
    memRoot: path.join(workbench, '引擎数据', '.dsh', '场景记忆'),
  })
}

function argOf(o) {
  const r = {}
  const scene = (val('--场景') || '').trim()
  if (scene) r.scene = scene
  const q = (val('--词') || val('--query') || '').trim()
  if (q) r.q = q
  if (flagOn('--只看冻结') || flagOn('--冻结')) r.frozenOnly = true
  const n = Number(val('--条'))
  if (Number.isFinite(n) && n > 0) r.limit = n
  return r
}

function bar(x, n) {
  const k = Math.max(0, Math.min(n, Math.round(Number(x) * n)))
  return '█'.repeat(k) + '·'.repeat(n - k)
}
function pad(s, n) { s = String(s == null ? '' : s); return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length) }
function padL(s, n) { s = String(s == null ? '' : s); return s.length >= n ? s : ' '.repeat(n - s.length) + s }
/** 条目路径：场景条目是相对场景目录；项目正文带项目根（否则 memory/ 路径看不出是哪个项目） */
function fullPathOf(u) {
  const rel = String((u && u.rel) || '').replace(/\\/g, '/')
  if (!rel) return ''
  return u.root ? String(u.root).replace(/\\/g, '/') + '/' + rel : rel
}

function printRows(d) {
  const st = d.settings || {}
  console.log('记忆代谢 · 模式 ' + (st.mode || '?') + ' · 冻结线 ' + Number(st.freezeBelow || 0).toFixed(2)
    + ' · 冷却 ' + (st.cooldownMin || 0) + ' 分 · 注入权重 ' + Number(st.weight || 0).toFixed(2))
  console.log('共 ' + d.counts.total + ' 条 · 冻结 ' + d.counts.frozen + ' · 豁免 ' + d.counts.exempt
    + ' · ' + d.aheadDays + ' 天后将冻结 ' + d.counts.willFreeze + ' · 平均 R ' + d.counts.avgR)
  if (!d.units.length) {
    console.log('· 没有符合条件的条目')
    return
  }
  console.log('')
  console.log('  ' + pad('状态', 6) + padL('R', 6) + '  ' + pad('R' + d.aheadDays, 7) + padL('S', 7) + padL('D', 7) + padL('次数', 6) + '  ' + pad('上次', 12) + '场景 / 类型 · 标题')
  d.units.forEach((u) => {
    const state = u.frozen ? '冻结' : (u.exempt ? '豁免' : (u.willFreeze ? '将冻' : '正常'))
    console.log('  ' + pad(state, 6) + padL(u.R.toFixed(2), 6) + '  ' + pad(u.R30 == null ? '—' : u.R30.toFixed(2), 7)
      + padL(u.S.toFixed(1), 7) + padL(u.D.toFixed(1), 7) + padL(u.reps, 6) + '  ' + pad(u.lastReview || '—', 12)
      + u.scene + ' / ' + u.kind + ' · ' + u.title)
    console.log('        ' + bar(u.R, 10) + '  ' + fullPathOf(u))
  })
  if (d.filtered > d.units.length) console.log('\n· 只显示前 ' + d.units.length + ' 条（共 ' + d.filtered + ' 条命中，--条 改上限）');
}

function cmdReport() {
  const core = coreOf()
  const d = core.report(Object.assign(argOf(), { aheadDays: 30 }))
  if (jsonOn()) { out(d); return 0 }
  printRows(d)
  return 0
}

function cmdGet() {
  const id = (val('--id') || '').trim()
  if (!id) return fail('缺 --id "mem:<场景>/<相对路径>"')
  const core = coreOf()
  const st = core.loadState()
  const meta = core.scan().filter((m) => m.id === id)[0]
  if (!meta) return fail('找不到这条记忆：' + id, 3)
  const u = core.decorate(meta, st, Date.now(), 30)
  if (jsonOn()) { out({ ok: true, unit: u, settings: st.settings }); return 0 }
  console.log(u.scene + ' / ' + u.kind + ' · ' + u.title)
  console.log('  路径 ' + fullPathOf(u))
  const why = u.exempt ? ' · 豁免（定论/核心）' : (u.frozen ? ' · 已冻结（查询仍可见）' : '')
  console.log(`  S ${u.S} 天 · D ${u.D} · R ${u.R.toFixed(3)} · ${u.ageDays} 天没想起 · 想起 ${u.reps} 次${why}`)
  return 0
}

function cmdReview() {
  const id = (val('--id') || '').trim()
  if (!id) return fail('缺 --id "mem:<场景>/<相对路径>"')
  const rating = (val('--评分') || 'good').trim()
  if (rating !== 'good' && rating !== 'hard') return fail('--评分 只能是 good（顺利想起/解冻）或 hard（费劲查到）')
  const core = coreOf()
  const r = core.reviewById(id, rating)
  if (!r.ok) return fail(r.err || '没写成', 1)
  if (jsonOn()) { out(r); return 0 }
  console.log((r.skipped ? '· 冷却中，这次不重复计' : '✓ 已记一次想起（' + rating + '）') + ' · S ' + r.unit.S + ' 天 · R ' + r.unit.R.toFixed(3) + (r.unit.frozen ? ' · 仍冻结' : ''))
  return 0
}

function cmdReset() {
  const id = (val('--id') || '').trim()
  if (!id) return fail('缺 --id "mem:<场景>/<相对路径>"')
  const r = coreOf().reset(id)
  if (!r.ok) return fail(r.err || '没写成', 1)
  if (jsonOn()) { out(r); return 0 }
  console.log(r.removed ? '✓ 已清掉这条的代谢记录（会按创建日重算）' : '· 本来就没有记录')
  return 0
}

function cmdSet() {
  const patch = {}
  if (val('--模式')) patch.mode = val('--模式').trim()
  if (val('--冻结线')) patch.freezeBelow = Number(val('--冻结线'))
  if (val('--冷却')) patch.cooldownMin = Number(val('--冷却'))
  if (val('--权重')) patch.weight = Number(val('--权重'))
  if (!Object.keys(patch).length) return fail('给一个要改的：--模式 / --冻结线 / --冷却 / --权重')
  const r = coreOf().setSettings(patch)
  if (!r.ok) return fail(r.err || '没写成', 1)
  if (jsonOn()) { out(r); return 0 }
  console.log('✓ 已保存 · 模式 ' + r.settings.mode + ' · 冻结线 ' + r.settings.freezeBelow.toFixed(2)
    + ' · 冷却 ' + r.settings.cooldownMin + ' 分 · 权重 ' + r.settings.weight.toFixed(2))
  return 0
}

function cmdSelfTest() {
  const r = coreOf().selfTest()
  if (jsonOn()) { out(r); return r.ok ? 0 : 1 }
  r.checks.forEach((c) => console.log((c.ok ? '✓ ' : '✗ ') + c.name + (c.got ? '  → ' + c.got : '')))
  console.log('')
  console.log(r.ok ? '自检通过：' + r.checks.length + ' 项' : '自检失败：' + r.checks.filter((c) => !c.ok).length + ' 项')
  return r.ok ? 0 : 1
}

function main() {
  const cmd = (ARGV[0] && !ARGV[0].startsWith('--')) ? ARGV[0] : '报告'
  if (cmd === '报告' || cmd === '列') return cmdReport()
  if (cmd === '查') return cmdGet()
  if (cmd === '复习') return cmdReview()
  if (cmd === '重置') return cmdReset()
  if (cmd === '设') return cmdSet()
  if (cmd === '自检') return cmdSelfTest()
  if (cmd === '路径') { out(coreOf().paths); return 0 }
  return fail('不认识的命令：' + cmd + '（报告 / 列 / 查 / 复习 / 重置 / 设 / 自检 / 路径）')
}

process.exit(main())
