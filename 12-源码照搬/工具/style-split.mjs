// @功能台 {"name":"样式分区","group":"维护","freq":"按需","plain":"列样式表的分段与行数；按清单把样式切成分区文件，并自动接好 index.html 的加载顺序","why":"styles.css 九千行、改一个面板也要整文件 diff；按段切开后改哪块只看哪个文件，顺序由清单保证","label":"样式分区"}
//
// style-split.mjs —— styles.css 按段切到 外壳\renderer\styles-<组>.css（2026-11-27 · M2）
//
// 与「渲染拆分」的区别，先记住这三条：
//   ① **顺序就是语义**：同一个选择器在文件里被反复重定义（L5318 起是三套覆盖层），
//      拆开后 index.html 必须按原序加载，否则被覆盖的规则反过来压住新的，界面直接变样。
//      ⇒ 所以只能按**连续区间**切，不能按"面板域"重组；分组只是把相邻的段打包。
//   ② 切点必须在大括号深度 0 处，否则会把一条规则劈成两个文件（两边都语法错）。
//   ③ CSS 变量是级联解析的，不依赖文本顺序；但同名变量后定义覆盖前定义 ⇒ 同样靠保序。
//
// 用法：列 | 拆 [--dry]
//   清单真源：外壳\renderer\style-partitions.json（groups 按序覆盖 1..N，第一组 inMain 留主文件）

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const RENDERER = path.join(HERE, '..', '外壳', 'renderer')
const CSS = path.join(RENDERER, 'styles.css')
const INDEX = path.join(RENDERER, 'index.html')
const PLAN = path.join(RENDERER, 'style-partitions.json')

const readText = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const writeText = (p, t) => fs.writeFileSync(p, t.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n'), 'utf8')

// 0. 已拆标记：拆过之后 styles.css 只剩 base + 这句哨兵，原文不在了
const SENTINEL = '其余样式已按顺序拆到'
const isSplit = () => fs.existsSync(CSS) && readText(CSS).includes(SENTINEL)

// 1. 算每行开始前的大括号深度（剥掉注释与字符串，避免 { } 出现在文案里造成误判）
function depthMap(lines) {
  let d = 0
  const at = []
  for (let i = 0; i < lines.length; i++) {
    at[i] = d
    const s = lines[i]
      .replace(/\/\*.*?\*\//g, '')
      .replace(/"[^"]*"/g, '""')
      .replace(/'[^']*'/g, "''")
    for (const c of s) {
      if (c === '{') d++
      else if (c === '}') d--
    }
  }
  return { at, end: d }
}

function loadPlan() {
  if (!fs.existsSync(PLAN)) return null
  try {
    return JSON.parse(readText(PLAN))
  } catch (e) {
    return { bad: e.message }
  }
}

// 2. 预检：区间首尾相接、切点深度 0、全文深度配平
function validate(lines, plan) {
  const errs = []
  const { at, end } = depthMap(lines)
  // 文件末尾的换行会让 split 多出一个空元素，不算一行
  const N = lines.length && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length
  if (end !== 0) errs.push('全文大括号不配平（结束深度 ' + end + '）')
  let expect = 1
  for (const g of plan.groups) {
    if (!g.name) errs.push('有一组没写 name')
    if (g.from !== expect) errs.push(g.name + ' 起点 ' + g.from + ' ≠ 上一组结束+1（' + expect + '）')
    if (g.to < g.from) errs.push(g.name + ' 区间反了：' + g.from + '-' + g.to)
    if (at[g.from - 1] !== 0) errs.push(g.name + ' 起点 L' + g.from + ' 不在深度 0（深度 ' + at[g.from - 1] + '）')
    if (g.to < N && at[g.to] !== 0) errs.push(g.name + ' 结束 L' + g.to + ' 的下一行不在深度 0（深度 ' + at[g.to] + '）')
    expect = g.to + 1
  }
  if (expect !== N + 1) errs.push('清单没覆盖到最后一行（最后一组结束 ' + (expect - 1) + '，全文 ' + N + '）')
  return errs
}

function cmdList() {
  const lines = readText(CSS).split('\n')
  const plan = loadPlan()
  // 已拆过：原文不在了，改列分区文件（再按原清单校验只会报「没覆盖到最后一行」）
  if (isSplit()) {
    console.log('✓ 已拆过：styles.css 只剩 base（' + lines.length + ' 行，含哨兵注释）')
    const parts = (plan && plan.groups ? plan.groups : []).filter((g) => !g.inMain)
    parts.forEach((g) => {
      const p = path.join(RENDERER, 'styles-' + g.name + '.css')
      const n = fs.existsSync(p) ? readText(p).split('\n').length : 0
      console.log('  ' + String(n).padStart(5) + ' 行（含 6 行说明头）  styles-' + g.name + '.css  原 L' + g.from + '-' + g.to)
    })
    console.log('清单 ' + parts.length + ' 个分区 · 顺序 = 加载顺序（index.html）· 要重拆先恢复原文')
    return 0
  }
  const { end } = depthMap(lines)
  console.log('styles.css ' + lines.length + ' 行 · 结束深度 ' + end + (plan && plan.groups ? ' · 清单 ' + plan.groups.length + ' 组' : ' · 还没有清单'))
  if (!plan || !plan.groups) {
    console.log('先写 style-partitions.json，或按章级 banner 手工定区间。')
    return 0
  }
  const errs = validate(lines, plan)
  plan.groups.forEach((g) => {
    const n = g.to - g.from + 1
    console.log('  ' + String(n).padStart(5) + ' 行  ' + g.name.padEnd(14) + ' L' + g.from + '-' + g.to + (g.inMain ? '  [留主文件]' : ''))
  })
  const over = plan.groups.filter((g) => !g.inMain && g.to - g.from + 1 > 1500)
  if (over.length) console.log('⚠ 超过 1500 行的组：' + over.map((g) => g.name + '(' + (g.to - g.from + 1) + ')').join('、'))
  if (errs.length) {
    console.log('✗ 清单有问题：')
    errs.forEach((e) => console.log('  ' + e))
    return 1
  }
  console.log('✓ 清单自洽：区间首尾相接、切点都在深度 0')
  return 0
}

function cmdSplit(dry) {
  const lines = readText(CSS).split('\n')
  const plan = loadPlan()
  if (!plan || !plan.groups) return { ok: false, why: '没有 外壳/renderer/style-partitions.json' }
  // 原文已经拆走，再跑只会把 styles.css 覆盖成空壳、把分区文件写成重复片段
  if (isSplit()) return { ok: false, why: '已经拆过（styles.css 只剩 base + 哨兵注释），重跑会写出重复片段；要重拆先把原文恢复回来' }
  const errs = validate(lines, plan)
  if (errs.length) return { ok: false, why: '清单有问题：' + errs.join('；') }

  const groups = plan.groups
  const main = groups.filter((g) => g.inMain)[0]
  const parts = groups.filter((g) => !g.inMain)

  const out = []
  for (const g of parts) {
    const body = lines.slice(g.from - 1, g.to).join('\n')
    const head =
      '/* 样式分区 · ' + g.name + '（从 styles.css 拆出 · 2026-11-27 · M2）\n' +
      '   原始位置 L' + g.from + '-' + g.to + '。\n' +
      '   ⚠ 加载顺序就是语义：本文件里的规则会覆盖前面文件里的同名选择器，\n' +
      '     顺序颠倒界面直接变样 —— 顺序由 index.html 与 style-partitions.json 保证，别单改一处。 */\n\n'
    out.push({ g, text: head + body + '\n' })
  }

  const mainText = main
    ? lines.slice(main.from - 1, main.to).join('\n') +
      '\n\n/* 其余样式已按顺序拆到 styles-<组>.css（2026-11-27 · M2；清单见 style-partitions.json，\n' +
      '   ⛔ 那张清单的顺序 = 加载顺序，动它等于改覆盖关系） */\n'
    : ''

  if (dry) {
    console.log('（dry）主文件保留 L' + main.from + '-' + main.to + '（' + (main.to - main.from + 1) + ' 行）')
    out.forEach((o) => console.log('  → styles-' + o.g.name + '.css  ' + (o.g.to - o.g.from + 1) + ' 行'))
    console.log('（dry）index.html 将按序插入 ' + parts.length + ' 个 <link>')
    return { ok: true }
  }

  out.forEach((o) => writeText(path.join(RENDERER, 'styles-' + o.g.name + '.css'), o.text))
  writeText(CSS, mainText)

  // 3. 接线：index.html 在 styles.css 之后按序插 link（已接过就不重复插）
  let html = readText(INDEX)
  const anchor = '<link rel="stylesheet" href="styles.css" />'
  if (!html.includes(anchor)) return { ok: false, why: 'index.html 里找不到 ' + anchor }
  const already = parts.some((p) => html.includes('styles-' + p.name + '.css'))
  if (!already) {
    const tags = parts.map((p) => '  <link rel="stylesheet" href="styles-' + p.name + '.css" />').join('\n')
    html = html.replace(anchor, anchor + '\n' + tags)
    writeText(INDEX, html)
  }

  return { ok: true, files: out.map((o) => ({ name: o.g.name, lines: o.g.to - o.g.from + 1 })) }
}

const argv = process.argv.slice(2)
const cmd = argv[0] || '列'
const dry = argv.includes('--dry')

if (cmd === '列') process.exit(cmdList())
else if (cmd === '拆') {
  const r = cmdSplit(dry)
  if (!r.ok) {
    console.log('✗ ' + r.why)
    process.exit(2)
  }
  if (!dry) {
    r.files.forEach((f) => console.log('✓ styles-' + f.name + '.css  ' + f.lines + ' 行'))
    console.log('✓ styles.css 只剩共享段；index.html 已按序接线')
  }
} else {
  console.log('未知子命令：' + cmd + '（可用：列 / 拆 [--dry]）')
  process.exit(2)
}
