// @功能台 {"name":"IPC 分区","group":"维护","freq":"按需","plain":"扫 main.js 的 ipcMain 注册点、按 channel 前缀列出来；把一组前缀的注册语句搬到 外壳\\ipc\\<文件>.js","why":"main.js 八千多行里三百多处 IPC 平铺，改一个通道要通读全文件；按前缀搬到域模块后，装配层只负责创建依赖 + 调 register","label":"IPC 分区"}
//
// ipc-split.mjs —— 把 main.js 里的 ipcMain.handle/on 注册语句搬到 外壳\ipc\<域>.js（2026-11-27 · M2 第四刀）
//
// 为什么按「语句」而不是按「行区间」切：
//   main.js 的 IPC 不是连续区块 —— service 创建（wechatSvc.createService(...)）、注释、小工具函数夹在中间，
//   按行切会把 createService 也搬走，而那些 service 还被退出清理 / 定时任务引用 ⇒ 只能搬「一条注册语句」。
//
// 三条硬约束：
//   ① **service 创建留在装配层**：搬走的是 ipcMain.handle(...)，不是 const xxx = createService(...)。
//      域模块通过 ctx 拿现成实例，不自己 new —— 否则退出清理与定时任务拿到的不是同一个对象。
//   ② **依赖一律显式入参**：模块签名 `module.exports = function register(ctx) { ... }`，
//      不许 require('../main')（会循环），不许读隐式全局。
//   ③ **跨行语句按括号配平识别**：`ipcMain.handle('a', (e) => {` 到 `});` 算一条，剥掉注释与字符串里的括号。
//
// 用法：
//   列                                              按前缀汇总（数量 / 行号跨度 / 跨行语句数）
//   拆 --前缀 social,qq-chat --as 社交 [--dry]      把前缀命中的语句搬走；--as 决定 外壳\ipc\<名>.js
//
// ⚠ 拆完必须补两处（工具会打印清单，但不替你做）：
//   1) main.js 原来位置换成 `require('./ipc/<名>')({ ...ctx });`
//   2) ctx 里把该域用到的 service / 常量 / 函数都列进去（工具会打印「本域引用了哪些段外标识符」）

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SHELL = path.join(HERE, '..', '外壳')
const MAIN = path.join(SHELL, 'main.js')
const IPC_DIR = path.join(SHELL, 'ipc')

const readText = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const writeText = (p, t) => fs.writeFileSync(p, t.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n'), 'utf8')

// 1. 剥注释与字符串内容：只留结构字符，避免文案里的括号干扰配平
function strip(line) {
  let s = line
  // 块注释（单行内）
  s = s.replace(/\/\*.*?\*\//g, '')
  // 行注释：跳过 http:// 这类
  const cIdx = s.search(/(^|[^:])\/\//)
  if (cIdx >= 0) {
    const at = s.indexOf('//', cIdx === 0 ? 0 : cIdx + 1)
    if (at >= 0) s = s.slice(0, at)
  }
  // 字符串内容清空（保留引号，长度不影响括号统计）
  s = s.replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/`(?:[^`\\]|\\.)*`/g, '``')
  return s
}

// 2. 扫出每条注册语句（含跨行），返回 { at, to, kind, ch, text }
//    边界不靠括号配平（main.js 里有跨行模板字符串、正则字面量，{ } ( ) 会骗过计数），
//    改用 V8 自己判定：从起始行起逐行加，直到 `new Function(片段)` 能编译通过 = 语句收尾。
//    安全：new Function 只编译不执行。
function stmtEnd(lines, i, N) {
  const cap = Math.min(i + 300, N)
  for (let j = i; j < cap; j++) {
    try {
      new Function(lines.slice(i, j + 1).join('\n'))
      return j
    } catch (e) { /* 没闭合就继续加行 */ }
  }
  return i
}

function scanStmts(lines) {
  const N = lines.length && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length
  const out = []
  for (let i = 0; i < N; i++) {
    const m = lines[i].match(/ipcMain\.(handle|on)\(\s*['"]([^'"]+)['"]/)
    if (!m) continue
    const j = stmtEnd(lines, i, N)
    out.push({ at: i, to: j, kind: m[1], ch: m[2], text: lines.slice(i, j + 1).join('\n') })
    i = j
  }
  return out
}

const prefixOf = (ch) => (ch.includes(':') ? ch.split(':')[0] : ch)

function loadMain() {
  const lines = readText(MAIN).split('\n')
  const N = lines.length && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length
  return { lines, N, stmts: scanStmts(lines) }
}

// 3. 列：按前缀汇总
function cmdList() {
  const { stmts, N } = loadMain()
  const byPre = {}
  for (const s of stmts) (byPre[prefixOf(s.ch)] = byPre[prefixOf(s.ch)] || []).push(s)
  const rows = Object.entries(byPre).sort((a, b) => b[1].length - a[1].length)
  console.log(`main.js ${N} 行 · IPC 注册 ${stmts.length} 处 · ${rows.length} 个前缀`)
  for (const [pre, arr] of rows) {
    const multi = arr.filter((s) => s.to > s.at).length
    console.log(
      String(arr.length).padStart(4) + ' 处  ' + pre.padEnd(14) +
      ' L' + (arr[0].at + 1) + '-' + (arr[arr.length - 1].to + 1) +
      '  跨行 ' + multi
    )
  }
  return 0
}

// 4. 拆：按前缀把语句搬进 外壳\ipc\<名>.js
function cmdSplit(prefixes, asName, dry) {
  if (!prefixes.length) return { ok: false, why: '要给 --前缀（逗号分隔，如 social,qq-chat）' }
  if (!/^[\u4e00-\u9fa5\w-]+$/.test(asName || '')) return { ok: false, why: '要给 --as <文件名，不带扩展名>' }
  const { lines, N, stmts } = loadMain()
  const hit = stmts.filter((s) => prefixes.includes(prefixOf(s.ch)))
  if (!hit.length) return { ok: false, why: '没有一条命中这些前缀：' + prefixes.join(',') }
  const chans = hit.map((s) => s.ch)
  const dup = chans.filter((c, i) => chans.indexOf(c) !== i)
  if (dup.length) return { ok: false, why: '这些 channel 重复注册：' + dup.join(',') }

  const outFile = path.join(IPC_DIR, asName + '.js')
  if (fs.existsSync(outFile) && !dry) return { ok: false, why: outFile + ' 已存在，先确认它是不是上一次拆剩下的' }

  // 4.1 生成域模块：语句原样搬，保住缩进与注释
    const body = hit.map((s) => s.text).join('\n')
  const head =
    '// ipc/' + asName + '.js —— 由 工具\\ipc-split.mjs 从 main.js 搬出（2026-11-27 · M2 第四刀）\n' +
    '//\n' +
    '// 只负责「把 IPC 通道接到 service 上」；service 实例、常量、日志一律经 ctx 进来，\n' +
    '// ⛔ 不 require(\'../main\')（会循环），⛔ 不在这里 new 任何 service（退出清理要拿同一个对象）。\n' +
    '// 搬出的 ' + hit.length + ' 个通道：' + chans.map((c) => c).join(' ') + '\n' +
    '\n' +
    'module.exports = function register(ctx) {\n' +
    '  const ipcMain = ctx.ipcMain\n'
  const text =
    head +
    '  // ↓↓↓ 以下语句从 main.js 原样搬出，改动请回原注释核对语义\n' +
    body.split('\n').map((l) => (l.trim() ? '  ' + l : l)).join('\n') +
    '\n};\n'

  // 4.2 main.js：删掉这些语句的行，留一行指路
  const drop = new Set()
  for (const s of hit) for (let k = s.at; k <= s.to; k++) drop.add(k)
  const keep = []
  for (let i = 0; i < N; i++) {
    if (drop.has(i)) {
      // 只在第一条之前留一行指路
      if (!keep.length || !/→ ipc\//.test(keep[keep.length - 1])) keep.push('// → ipc/' + asName + '.js（' + hit.length + ' 个通道已搬走）')
      continue
    }
    keep.push(lines[i])
  }

  // 4.3 段外标识符：给 ctx 用（只提示，不自动填）
  const residueNames = new Set()
  const bodyAll = hit.map((s) => s.text).join('\n')
  for (const m of bodyAll.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
    const n = m[1]
    if (['ipcMain', 'handle', 'on', 'const', 'let', 'var', 'function', 'return', 'true', 'false', 'null', 'undefined', 'if', 'else', 'for', 'await', 'async', 'typeof', 'new', 'this', 'require', 'module', 'exports'].includes(n)) continue
    if (/^[A-Z_]+$/.test(n) && !/[a-z]/.test(n)) residueNames.add(n)   // 常量
  }

  if (dry) {
    console.log('（dry）' + hit.length + ' 条语句 → ipc/' + asName + '.js（' + body.split('\n').length + ' 行）')
    console.log('（dry）main.js 将删 ' + drop.size + ' 行，剩 ' + keep.length + ' 行')
    hit.slice(0, 6).forEach((s) => console.log('  L' + (s.at + 1) + '-' + (s.to + 1) + '  ' + s.ch))
    if (hit.length > 6) console.log('  … 另 ' + (hit.length - 6) + ' 条')
    return { ok: true, chans }
  }

  fs.mkdirSync(IPC_DIR, { recursive: true })
  writeText(outFile, text)
  writeText(MAIN, keep.join('\n') + '\n')
  return { ok: true, chans, file: outFile, residue: [...residueNames] }
}

const argv = process.argv.slice(2)
const cmd = argv[0] || '列'
const dry = argv.includes('--dry')
const argOf = (k) => {
  const i = argv.indexOf(k)
  return i >= 0 ? argv[i + 1] : ''
}

if (cmd === '列') process.exit(cmdList())
else if (cmd === '拆') {
  const pre = argOf('--前缀').split(',').map((s) => s.trim()).filter(Boolean)
  const r = cmdSplit(pre, argOf('--as'), dry)
  if (!r.ok) {
    console.log('✗ ' + r.why)
    process.exit(2)
  }
  if (!dry) {
    console.log('✓ 搬出 ' + r.chans.length + ' 个通道 → ' + path.relative(path.join(HERE, '..'), r.file))
    console.log('⛔ 还差两步（工具不替你做）：')
    console.log('   1) main.js 原位置补 require(\'./ipc/' + argOf('--as') + '\')({ ipcMain, ...该域的 service 与常量 })')
    console.log('   2) ctx 里列全依赖：段内代码还引用了 ' + (r.residue.join(' ') || '（无大写常量）'))
  }
} else {
  console.log('未知子命令：' + cmd + '（可用：列 / 拆 --前缀 a,b --as <名> [--dry]）')
  process.exit(2)
}
