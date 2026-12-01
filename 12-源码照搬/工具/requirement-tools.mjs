// @功能台 {"name":"安装需求工具","group":"引擎插件","freq":"按需","plain":"把需求台账的增删改查工具装进 DSH profile","why":"让工作台 agent 能直接读改需求库；装完需重启整壳","label":"安装 / 检查"}
// requirement-tools.mjs —— 把 dsh-requirements 装进当前 profile（2026-11-30）
//
// 用法：
//   node 12-源码照搬\工具\requirement-tools.mjs --check
//   node 12-源码照搬\工具\requirement-tools.mjs --apply
//   node 12-源码照搬\工具\requirement-tools.mjs --off
//   node 12-源码照搬\工具\requirement-tools.mjs --apply --profile web
// ⚠ 插件在引擎启动时加载：装完/改完必须重启整壳（启动.vbs），不要只重启引擎。
// 默认 profile = workbench（fork 引擎）；bundled 引擎用 --profile web。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __HERE = path.dirname(fileURLToPath(import.meta.url))
const DSH_HOME = process.env.DSH_HOME || process.env.DSH_CUSTOMER_HOME || path.join(__HERE, '..', '引擎数据', '.dsh')
const SRC = path.join(__HERE, '..', '插件', '需求工具')
const argv = process.argv.slice(2)
const PROFILE_NAME = (() => {
  const i = argv.indexOf('--profile')
  return String((i >= 0 ? argv[i + 1] : '') || process.env.DSH_PROFILE || 'workbench')
})()
const PROFILE = path.join(DSH_HOME, 'profiles', PROFILE_NAME)
const DEST = path.join(PROFILE, 'node_modules', 'dsh-requirements')
const PATCH = path.join(PROFILE, 'cordis.patch.yml')
const MARK = 'dsh-requirements'
const ID = 'requirements-ledger'
const DB = path.join(__HERE, '..', '外壳', 'data', '需求库.db')

function patchText() {
  return fs.existsSync(PATCH) ? fs.readFileSync(PATCH, 'utf8') : ''
}

function dbInfo() {
  try {
    const stat = fs.statSync(DB)
    return { exists: true, bytes: stat.size, file: DB }
  } catch {
    return { exists: false, file: DB }
  }
}

function statusInfo() {
  const installed = fs.existsSync(path.join(DEST, 'index.js'))
  const text = patchText()
  const registered = text.includes('name: "' + MARK + '"')
  return { installed: installed, registered: registered, pluginPath: DEST, patch: PATCH, profile: PROFILE, db: dbInfo() }
}

function status() {
  const s = statusInfo()
  if (argv.includes('--json')) {
    console.log(JSON.stringify(s, null, 0))
    return s.installed && s.registered
  }
  console.log('插件文件：' + (s.installed ? '已装 ' + DEST : '未装'))
  console.log('patch 登记：' + (s.registered ? '已登记' : '未登记'))
  console.log('profile：' + PROFILE)
  console.log('需求库：' + (s.db.exists ? '已建 ' + Math.round((s.db.bytes || 0) / 1024) + ' KB · ' + s.db.file : '未建（首次工具调用自动建表）'))
  return s.installed && s.registered
}

function patchBlock() {
  return [
    '',
    '# ---- 2026-11-30 需求工具：需求台账增删改查（工具\\requirement-tools.mjs 装）----',
    '- insert:',
    '    - id: ' + ID,
    '      name: "' + MARK + '"',
    ''
  ].join('\n')
}

function ensurePatch() {
  if (!fs.existsSync(PATCH)) throw new Error('profile 里没有 cordis.patch.yml：' + PATCH + '（先确认 --profile 是否正确）')
  const text = patchText()
  if (text.includes('name: "' + MARK + '"')) return false
  fs.writeFileSync(PATCH, text.replace(/\s*$/u, '\n') + patchBlock(), 'utf8')
  return true
}

function removePatch() {
  const text = patchText()
  if (!text.includes('name: "' + MARK + '"')) return false
  const next = text.replace(/\r?\n# ---- 2026-11-30 需求工具[^\n]*\r?\n- insert:\r?\n    - id: requirements-ledger\r?\n      name: "dsh-requirements"\r?\n?/u, '\n')
  fs.writeFileSync(PATCH, next, 'utf8')
  return true
}

function copyPlugin() {
  if (!fs.existsSync(path.join(SRC, 'index.js'))) throw new Error('插件源不存在：' + SRC)
  fs.rmSync(DEST, { recursive: true, force: true })
  fs.mkdirSync(DEST, { recursive: true })
  for (const f of fs.readdirSync(SRC)) {
    if (f === 'selfcheck.mjs') continue
    fs.copyFileSync(path.join(SRC, f), path.join(DEST, f))
  }
}

if (argv.includes('--check') || !argv.length) process.exit(status() ? 0 : 1)

if (argv.includes('--off')) {
  const removed = removePatch()
  console.log(removed ? '✓ 已从 patch 摘除（重启整壳后不再加载；插件文件保留）' : '· patch 里本来就没有 ' + MARK)
  process.exit(0)
}

if (argv.includes('--apply')) {
  try {
    copyPlugin()
    const added = ensurePatch()
    console.log('✓ 已装：' + DEST)
    console.log((added ? '✓ 已登记' : '· 已经登记过') + ' cordis.patch.yml（profile=' + PROFILE_NAME + '）')
    console.log('· 需求库：' + (dbInfo().exists ? DB : '尚未建（首次调用工具时自动建表）'))
    console.log('⚠ 需要重启整壳才生效：双击 12-源码照搬\\启动.vbs（⛔ 不要只重启引擎）')
    process.exit(0)
  } catch (e) {
    console.error('✗ 安装失败：' + String((e && e.message) || e))
    process.exit(2)
  }
}

console.error('用法：node 12-源码照搬\\工具\\requirement-tools.mjs --check | --apply [--profile web] | --off')
process.exit(2)
