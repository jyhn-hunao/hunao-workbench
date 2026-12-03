#!/usr/bin/env node
// @功能台 {"name":"装自动开口","group":"社交","freq":"rare","plain":"把 插件\\自动开口（含任务总线 tasks.js）装进引擎 profile 并登记 cordis.patch.yml；--check 只查装没装、是不是最新。","why":"主动开口与壳→引擎任务都走引擎侧 source.kind；装完必须重启整壳才生效。","label":"自动开口","timeout":60000}
// auto-speak.mjs —— 把「她自己开口」这个引擎侧插件装进 DSH profile（2026-11-27）
//
// 为什么要有它：主动开口从「壳里 spawn 一个脚本、往会话发 prompt」改成「引擎插件在 idle 时
//   往 agent 的 inbox 排一条 source.kind=self-talk 的消息」。插件在引擎进程里，必须装进
//   <DSH_HOME>/profiles/<profile>/node_modules/dsh-self-talk 并在 cordis.patch.yml 登记。
//   装到哪个 profile：默认 web（bundled 引擎）；fork 引擎的定制 profile 是 workbench，
//   两种引擎都可能跑时两边都要 `--apply --profile ...`，装完重启整壳。
//
// 用法：
//   node 12-源码照搬\工具\auto-speak.mjs --check     查：源在不在、装没装、是不是最新、patch 有没有登记
//   node 12-源码照搬\工具\auto-speak.mjs --apply     装：拷目录 + 追加 patch 块（幂等）
//   node 12-源码照搬\工具\auto-speak.mjs --off       摘：从 patch 去掉（插件文件留着，方便回装）
//
// 退出码：0 正常 · 1 检查不过 · 2 参数/前置不成立
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__HERE, '..')
const DSH_HOME = process.env.DSH_HOME || process.env.DSH_CUSTOMER_HOME || path.join(ROOT, '引擎数据', '.dsh')
const SRC = path.join(ROOT, '插件', '自动开口')
const argv = process.argv.slice(2)
const on = (f) => argv.includes(f)
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] || d) : d }

const PROFILE_NAME = String(val('--profile', process.env.DSH_PROFILE || 'web'))
const PROFILE = path.join(DSH_HOME, 'profiles', PROFILE_NAME)
const DEST = path.join(PROFILE, 'node_modules', 'dsh-self-talk')
const PATCH = path.join(PROFILE, 'cordis.patch.yml')
const MARK = 'dsh-self-talk'
/** 装机时要带上的文件（自检脚本不进 profile） */
const FILES = ['index.js', 'tasks.js', 'package.json']

function patchText() { try { return fs.readFileSync(PATCH, 'utf8') } catch { return '' } }
function sha(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12) } catch { return '' }
}

function status() {
  const rows = []
  let ok = true
  for (const f of FILES) {
    if (!fs.existsSync(path.join(SRC, f))) { rows.push('✗ 源缺 ' + f); ok = false; continue }
    if (!fs.existsSync(path.join(DEST, f))) { rows.push('✗ 没装 ' + f); ok = false; continue }
    const a = sha(path.join(SRC, f)); const b = sha(path.join(DEST, f))
    if (a && b && a !== b) { rows.push('⚠ ' + f + ' 装了但不是最新（源 ' + a + ' / 装 ' + b + '）'); ok = false } else { rows.push('✓ ' + f) }
  }
  if (patchText().includes(MARK)) rows.push('✓ 已登记 cordis.patch.yml')
  else { rows.push('✗ patch 里没登记（重启也加载不到）'); ok = false }
  console.log('profile：' + PROFILE)
  console.log(rows.join('\n'))
  console.log(ok ? '✓ 自动开口装好了' : '⚠ 没装好：跑 node 12-源码照搬\\工具\\auto-speak.mjs --apply')
  return ok
}

function ensurePatch() {
  let text = patchText()
  if (text.includes(MARK)) return 'already'
  const block = [
    '',
    '# ---- 2026-11-27 自动开口：她自己想说话时往主会话 inbox 排一条 source.kind=self-talk 的消息（工具\\auto-speak.mjs 装）----',
    '- insert:',
    '    - id: self-talk',
    '      name: "' + MARK + '"',
    '',
  ].join('\n')
  fs.writeFileSync(PATCH, text.replace(/\s*$/u, '\n') + block, 'utf8')
  return 'inserted'
}

if (on('--check') || !argv.length) process.exit(status() ? 0 : 1)

if (on('--off')) {
  const text = patchText()
  if (!text.includes(MARK)) { console.log('· patch 里本来就没有 ' + MARK); process.exit(0) }
  const next = text.replace(/\n# ---- 2026-11-27 自动开口[^\n]*\n- insert:\n    - id: self-talk\n      name: "dsh-self-talk"\n?/u, '\n')
  fs.writeFileSync(PATCH, next, 'utf8')
  console.log('✓ 已从 patch 摘除（重启整壳后不再加载；插件文件保留以便回装）')
  process.exit(0)
}

if (on('--apply')) {
  if (!fs.existsSync(path.join(SRC, 'index.js'))) { console.error('✗ 插件源不存在：' + SRC); process.exit(2) }
  fs.rmSync(DEST, { recursive: true, force: true })
  fs.mkdirSync(DEST, { recursive: true })
  for (const f of FILES) {
    if (!fs.existsSync(path.join(SRC, f))) continue
    fs.copyFileSync(path.join(SRC, f), path.join(DEST, f))
  }
  const r = ensurePatch()
  console.log('✓ 已装：' + DEST)
  console.log('✓ cordis.patch.yml ' + (r === 'inserted' ? '已登记' : '本来就有（没重复加）'))
  console.log('✓ profile：' + PROFILE)
  console.log('⚠ 需要重启整壳才生效：双击 12-源码照搬\\启动.vbs（⛔ 不要只重启引擎）')
  process.exit(0)
}

console.error('用法：node 12-源码照搬\\工具\\auto-speak.mjs --check | --apply | --off [--profile web]')
process.exit(2)
