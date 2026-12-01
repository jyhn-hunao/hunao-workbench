#!/usr/bin/env node
// @功能台 {"name":"设置自检","group":"设置","freq":"按需","plain":"在临时目录里把设置面板每一项读一遍、原样存一遍、再拿非法值试一遍，确认能改的能改、该拒的会拒。","why":"设置面板以前没有回归网，字段表一改只能靠手点；2026-12-01 补上。","label":"跑一遍"}
// 设置自检（2026-12-01）
//   只碰临时目录：造一份 data/ 与 .dsh/，跑完删掉，绝不读写真实配置。
//   判据：能列的能列 / 能读的能读 / 原样保存字节不变 / 非法值必被拒且文件不动 /
//        未知键被丢弃 / 定时任务能加能删、坏时间坏内容要拒 / 机器配置的装机字段洗不掉 / 端口五格齐全。
//   用法：node 工具\settings-selfcheck.mjs [--json]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { port } from './machine-config.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SHELL = path.resolve(HERE, '..', '外壳')
const require = createRequire(import.meta.url)
const createSceneConfig = require(path.join(SHELL, 'scene-config.js'))

const AS_JSON = process.argv.includes('--json')
const results = []
let fail = 0
function ok(name, extra) {
  results.push({ ok: true, name, extra: extra || '' })
  if (!AS_JSON) console.log('✓ ' + name + (extra ? ' — ' + extra : ''))
}
function bad(name, extra) {
  fail++
  results.push({ ok: false, name, extra: extra || '' })
  if (!AS_JSON) console.log('✗ ' + name + (extra ? ' — ' + extra : ''))
}
function check(name, cond, extra) { if (cond) ok(name, extra); else bad(name, extra) }

// 临时工作区：data / .dsh / 复盘目录各自独立，跑完整个删掉
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cfgcheck-'))
const DATA = path.join(TMP, 'data')
const DSH = path.join(TMP, '.dsh')
fs.mkdirSync(DATA, { recursive: true })
fs.mkdirSync(DSH, { recursive: true })
for (const d of ['pet']) fs.mkdirSync(path.join(DATA, d), { recursive: true })

const MACHINE = path.join(DSH, '机器配置.json')
const MACHINE_SEED = {
  workbenchRoot: 'D:\\装机路径\\工作台',
  repoRoot: 'D:\\装机路径',
  codeRoot: 'D:\\code',
  nodeExe: 'D:\\node\\node.exe',
  engineVersion: '9.9.9',
  engineVariant: 'fork',
  ports: { dsh: port('dsh'), site: port('site'), preview: port('preview'), webAi: port('webAi'), wechat: port('wechat') }
}
fs.writeFileSync(MACHINE, JSON.stringify(MACHINE_SEED, null, 2).replace(/\n/g, '\r\n') + '\r\n', 'utf8')

const svc = createSceneConfig({ dataDir: DATA, dshHome: DSH, reviewDir: path.join(TMP, 'review') })

function readBytes(f) { try { return fs.readFileSync(f) } catch { return null } }
// 两边都不存在也算「没动」：空项跳过时文件本来就没建出来
function sameBytes(a, b) {
  if (!a && !b) return true
  if (!a || !b) return false
  return a.length === b.length && a.equals(b)
}

// 定时任务的种子要先造好：第 2 步读字段时它就得在，否则 dyn 字段是空的
const timerFile = path.join(DATA, 'pet', '定时.json')
fs.writeFileSync(timerFile, JSON.stringify({ tasks: [
  { id: 'a', title: '体检', time: '09:30', text: '查记忆', enabled: true },
  { id: 'b', title: '巡检', time: '18:00', text: '看派发', enabled: true }
] }, null, 2).replace(/\n/g, '\r\n') + '\r\n', 'utf8')

// 1. 场景与条目能列
const scenes = svc.scenes()
check('场景清单非空', Array.isArray(scenes) && scenes.length > 0, scenes.join(' / '))
const editItems = []
for (const sid of scenes) {
  const items = svc.list(sid)
  if (!Array.isArray(items) || !items.length) { bad('场景「' + sid + '」列不出条目'); continue }
  for (const it of items) if (it.kind === 'edit') editItems.push({ sid, key: it.key, title: it.title })
}
check('可改项都列得出来', editItems.length > 0, editItems.length + ' 项')

// 2. 每一项都读得动，字段非空
const readable = []
for (const it of editItems) {
  const r = svc.read(it.sid, it.key)
  if (!r || !r.ok) { bad('读「' + it.title + '」', r && r.error); continue }
  if (!Array.isArray(r.fields) || !r.fields.length) { bad('「' + it.title + '」字段为空'); continue }
  readable.push({ it, r })
}
check('每一项都能读', readable.length === editItems.length, readable.length + '/' + editItems.length)

// 3. 原样保存：连存两次，字节必须一样（不漂形状、不多空格、不多字段）
function patchOf(fields) {
  const p = {}
  for (const f of fields) {
    if (f.t === 'bool') { p[f.p] = !!f.value; continue }
    const s = f.value === undefined || f.value === null ? '' : String(f.value)
    if (s === '') continue            // 没配过的格不提交，免得被判「不能为空」
    p[f.p] = s
  }
  return p
}
for (const { it, r } of readable) {
  const file = r.file
  const patch = patchOf(r.fields)
  if (!Object.keys(patch).length) {
    // 空项 = 文件还没生成：拿表里的最小值/第一个选项填一格，验证「保存能把文件建出来」
    const filler = {}
    for (const f of r.fields) {
      if (f.t === 'bool') { filler[f.p] = true; break }
      if (f.t === 'num') { filler[f.p] = String(f.min != null ? f.min : 1); break }
      if (f.t === 'select') { filler[f.p] = String((f.options && f.options[0] && f.options[0].v) || ''); break }
      if (f.t === 'text') { filler[f.p] = '1'; break }
    }
    const cf = svc.save(it.sid, it.key, filler)
    check('「' + it.title + '」空项能建出来', !!(cf && cf.ok) && !!readBytes(r.file), cf && cf.error)
    continue
  }
  const s1 = svc.save(it.sid, it.key, patch)
  if (!s1 || !s1.ok) { bad('「' + it.title + '」原样保存', s1 && s1.error); continue }
  const b1 = readBytes(file)
  const s2 = svc.save(it.sid, it.key, patch)
  if (!s2 || !s2.ok) { bad('「' + it.title + '」二次保存', s2 && s2.error); continue }
  const b2 = readBytes(file)
  check('「' + it.title + '」原样保存字节不变', sameBytes(b1, b2))
}

// 4. 非法值必被拒，且文件一个字节不动
function badValueFor(f) {
  if (f.t === 'num') return f.max != null ? String(Number(f.max) + 1) : 'abc'
  if (f.t === 'select') return '__不存在的选项__'
  if (f.t === 'path') return 'relative\\dir'
  return ''
}
let rejected = 0
let tried = 0
for (const { it, r } of readable) {
  for (const f of r.fields) {
    const v = badValueFor(f)
    if (!v) continue
    tried++
    const before = readBytes(r.file)
    const s = svc.save(it.sid, it.key, { [f.p]: v })
    const after = readBytes(r.file)
    if (s && s.ok) { bad('「' + it.title + ' · ' + f.label + '」非法值没被拒', v); continue }
    if (!sameBytes(before, after)) { bad('「' + it.title + ' · ' + f.label + '」被拒后文件被动过'); continue }
    rejected++
  }
}
check('非法值全部被拒且文件不动', rejected === tried, rejected + '/' + tried)

// 5. 未知键被丢弃：传表里没有的键，应当拒（没有可存字段），装机参数原样
const beforeMachine = readBytes(MACHINE)
const hack = svc.save('code-dev', 'ports', { workbenchRoot: 'HACK', wechatAdapter: 1234 })
check('未知键不落盘', hack && !hack.ok, hack && hack.error)
check('装机字段没被动', sameBytes(beforeMachine, readBytes(MACHINE)))

// 6. 端口五格齐全（含微信适配器）
const ports = svc.read('code-dev', 'ports')
const portKeys = ports && ports.ok ? ports.fields.map((f) => f.p) : []
const wantPorts = ['ports.dsh', 'ports.site', 'ports.preview', 'ports.webAi', 'ports.wechat']
check('端口五格齐全', wantPorts.every((k) => portKeys.indexOf(k) >= 0), portKeys.join(','))

// 7. 定时任务：加、删、坏时间、坏内容（种子文件在第 2 步之前就造好了，这里接着用）
fs.writeFileSync(timerFile, JSON.stringify({ tasks: [
  { id: 'a', title: '体检', time: '09:30', text: '查记忆', enabled: true },
  { id: 'b', title: '巡检', time: '18:00', text: '看派发', enabled: true }
] }, null, 2).replace(/\n/g, '\r\n') + '\r\n', 'utf8')
const add1 = svc.addTimer({ time: '20:00', text: '提醒喝水' })
check('定时任务能加', add1 && add1.ok && add1.count === 3, add1 && (add1.count || add1.error))
const add2 = svc.addTimer({ time: '25:00', text: '坏时间' })
check('坏时间被拒', add2 && !add2.ok, add2 && add2.error)
const add3 = svc.addTimer({ time: '08:00', text: '  ' })
check('空内容被拒', add3 && !add3.ok, add3 && add3.error)
const del1 = svc.removeTimer(99)
check('越界删除被拒', del1 && !del1.ok, del1 && del1.error)
const del2 = svc.removeTimer(0)
check('定时任务能删', del2 && del2.ok, del2 && del2.removed)
const timerData = JSON.parse(fs.readFileSync(timerFile, 'utf8'))
check('删的就是第一条', Array.isArray(timerData.tasks) && timerData.tasks.length === 2 &&
  timerData.tasks.every((t) => t.id !== 'a'), timerData.tasks.map((t) => t.id).join(','))

// 8. bool 只收真布尔：传字符串必须被拒（!!'false' 是 true，会把开关静默打开）
const autoR = svc.read('memory', 'auto')
const boolF = autoR && autoR.ok ? autoR.fields.find((f) => f.t === 'bool') : null
if (boolF) {
  const rb = svc.save('memory', 'auto', { [boolF.p]: 'false' })
  check('bool 传字符串被拒', !!(rb && !rb.ok), rb && rb.error)
} else bad('找不到 bool 字段可测')

// 9. 缩进不漂：1 空格缩进的文件存完还得是 1 空格（原来固定 2 空格，改一个数就整文件 diff）
const toolsFile = path.join(DATA, '工具策略.json')
fs.writeFileSync(toolsFile, '{\r\n "maxRunning": 2\r\n}\r\n', 'utf8')
const tp = svc.read('console', 'tools')
const tPatch = tp && tp.ok ? patchOf(tp.fields) : {}
const ts = Object.keys(tPatch).length ? svc.save('console', 'tools', tPatch) : null
const toolLines = fs.readFileSync(toolsFile, 'utf8').split(/\r?\n/)
const lead = (toolLines[1] || '').match(/^ +/)
check('1 空格缩进没被改成 2 空格', !!(ts && ts.ok) && !!lead && lead[0].length === 1, lead && (lead[0].length + ' 空格'))

// 10. open 项都有真入口：渲染层里那个函数得真的在，否则点了只弹「入口还没接上」
const RENDER = path.join(SHELL, 'renderer')
const renderSrc = fs.readdirSync(RENDER).filter((f) => f.endsWith('.js'))
  .map((f) => fs.readFileSync(path.join(RENDER, f), 'utf8')).join('\n')
const missingOpen = []
for (const sid of scenes) {
  for (const it of svc.list(sid)) {
    if (it.kind !== 'open' || !it.open) continue
    const re = new RegExp('(window\\.' + it.open + '\\s*=|function\\s+' + it.open + '\\b)')
    if (!re.test(renderSrc)) missingOpen.push(it.open + '（' + it.title + '）')
  }
}
check('open 入口都有函数', missingOpen.length === 0, missingOpen.join('、'))

// 11. 乐观锁：拿旧文本去写、盘上已经变过，必须拒（别拿旧值把人家的改动盖回去）
const { createDatabase } = require(path.join(SHELL, 'database.js'))
const lockFile = path.join(DATA, '锁测试.json')
fs.writeFileSync(lockFile, '{"a":1}', 'utf8')
const lockDb = createDatabase({
  fsx: {
    readText: (q) => { try { return fs.readFileSync(q, 'utf8') } catch { return null } },
    writeText: (q, t) => fs.writeFileSync(q, t, 'utf8')
  },
  keepBackup: false
})
fs.writeFileSync(lockFile, '{"a":2}', 'utf8')          // 别人刚改过
const lw = lockDb.write(lockFile, '{"a":1,"b":3}', { allowFields: ['b'], baseText: '{"a":1}' })
check('乐观锁拦住旧文本覆盖', !!(lw && !lw.ok), lw && lw.err)
check('被拦后文件没动', fs.readFileSync(lockFile, 'utf8') === '{"a":2}')
const lw2 = lockDb.write(lockFile, '{"a":2,"b":3}', { allowFields: ['b'], baseText: '{"a":2}' })
check('基准一致时正常写入', !!(lw2 && lw2.ok), lw2 && lw2.err)

// 收尾
try { fs.rmSync(TMP, { recursive: true, force: true }) } catch { /* 临时目录删不掉不影响结论 */ }

if (AS_JSON) {
  console.log(JSON.stringify({ ok: fail === 0, total: results.length, failed: fail, results }, null, 2))
} else {
  console.log('---')
  const pass = results.filter((x) => x.ok).length
  console.log(fail === 0 ? '✓ 全部通过（' + pass + ' 项）' : '✗ 失败 ' + fail + ' 项 / 共 ' + results.length + ' 项')
}
process.exit(fail === 0 ? 0 : 1)
