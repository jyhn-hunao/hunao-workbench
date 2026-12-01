// memory-echo.mjs —— 把「每轮注入场景记忆」的引擎插件装进当前 profile（2026-11-13）
//
// 为什么不手改 profile：引擎升级会整目录替换，安装/回退要能一条命令重来。
// 用法：
//   node 工具\memory-echo.mjs --check                       # 只看装没装、什么模式（只读）
//   node 工具\memory-echo.mjs --apply                       # 拷插件 + 写 cordis.patch.yml（enforce）
//   node 工具\memory-echo.mjs --apply --profile workbench   # 装进 fork 引擎的定制 profile（自动跳过重复段）
//   node 工具\memory-echo.mjs --mode shadow                 # 改成只记日志、不注入
//   node 工具\memory-echo.mjs --off                         # 从 patch 里摘掉（下次重启生效）
// ⚠ 插件在引擎启动时加载：装完/改完必须重启整壳（⛔ 不要只重启引擎，token 会失效）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __HERE = path.dirname(fileURLToPath(import.meta.url))
// 安装版：工具在 resources\工具，引擎 home 由壳的 DSH_HOME 指定；源码版仍按 12-源码照搬 推导
const DSH_HOME = process.env.DSH_HOME || process.env.DSH_CUSTOMER_HOME || path.join(__HERE, '..', '引擎数据', '.dsh')
const SRC = path.join(__HERE, '..', '插件', '记忆回响')
const argv = process.argv.slice(2)
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] || d) : d }
// 装到哪个 profile：默认 web（npm 引擎那套）；fork 引擎的定制 profile 是 workbench
const PROFILE_NAME = String(val('--profile', process.env.DSH_PROFILE || 'web'))
const PROFILE = path.join(DSH_HOME, 'profiles', PROFILE_NAME)
const DEST = path.join(PROFILE, 'node_modules', 'dsh-memory-recall')
const PATCH = path.join(PROFILE, 'cordis.patch.yml')
const MARK = 'dsh-memory-recall'
const INJECT_LOG = path.join(DSH_HOME, 'logs', 'memory-recall.jsonl')
// 2026-11-26 一个 agent 多工位：原来 workbench profile 跳过「人格卡 / §〇 / 近期」，指望
// preset 层的 workbench-memory 注；实测主会话挂在**上游 standard preset**上（bundle 自带，
// 不含 workbench 的插件）⇒ 跳过就真的没人注，主会话记忆整段空白。
// 所以两个 profile 都不跳：注入器只留这一个（它按会话认当前工位，见 index.js 的 activeSceneState）。
const SKIP = []

const mode = (argv.includes('--mode') ? argv[argv.indexOf('--mode') + 1] : '') || ''
const on = (f) => argv.includes(f)

function patchText() {
  return fs.existsSync(PATCH) ? fs.readFileSync(PATCH, 'utf8') : ''
}

function injectSummary() {
  let lines = 0, errors = 0, last = null
  const scenes = {}
  const modes = {}
  try {
    const rows = fs.readFileSync(INJECT_LOG, 'utf8').trim().split(/\r?\n/).filter(Boolean)
    lines = rows.length
    for (const row of rows.slice(-500)) {
      try {
        const j = JSON.parse(row)
        if (j.ok === false) errors++
        if (j.scene) scenes[j.scene] = (scenes[j.scene] || 0) + 1
        if (j.mode) modes[j.mode] = (modes[j.mode] || 0) + 1
        last = j
      } catch { /* 单行坏不挡统计 */ }
    }
  } catch { /* 还没有记录 */ }
  return {
    path: INJECT_LOG, lines: lines, errors: errors,
    scenes: scenes, modes: modes,
    last: last ? { at: last.at, scene: last.scene, panel: last.panel, mode: last.mode, bytes: last.bytes } : null,
  }
}

function statusInfo() {
  const inst = fs.existsSync(path.join(DEST, 'index.js'))
  const inPatch = patchText().includes(MARK)
  const m = (patchText().match(new RegExp('name: "' + MARK + '"[\\s\\S]*?mode: (\\w+)')) || [])[1] || ''
  return {
    at: Date.now(), installed: inst, registered: inPatch,
    mode: m || (inPatch ? 'enforce' : null),
    source: PATCH, pluginPath: DEST, inject: injectSummary(),
  }
}
function status() {
  const s = statusInfo()
  if (argv.includes('--json')) { console.log(JSON.stringify(s, null, 0)); return s.installed && s.registered }
  console.log('插件文件：' + (s.installed ? '已装 ' + DEST : '未装'))
  console.log('patch 登记：' + (s.registered ? '已登记' : '未登记'))
  console.log('注入模式：' + (s.mode || '—'))
  const inj = s.inject || {}
  if (inj.lines) {
    console.log('注入记录：' + inj.lines + ' 轮' + (inj.errors ? '（失败 ' + inj.errors + ' 轮）' : '') + ' · 最近 ' + (inj.last ? (inj.last.at + ' · ' + inj.last.scene + ' · ' + inj.last.mode + ' · ' + inj.last.bytes + ' B') : '—'))
    console.log('  按场景：' + Object.keys(inj.scenes || {}).map((k) => k + '×' + inj.scenes[k]).join(' / '))
  } else {
    console.log('注入记录：还没有（重启整壳后跑一轮会话再来看）')
  }
  console.log('profile：' + PROFILE)
  return s.installed && s.registered
}

function ensurePatch(m) {
  let text = patchText()
  if (text.includes(MARK)) {
    text = text.replace(new RegExp('(name: "' + MARK + '"[\\s\\S]*?mode: )\\w+'), '$1' + m)
    fs.writeFileSync(PATCH, text, 'utf8')
    return 'updated'
  }
  const block = [
    '',
    '# ---- 2026-11-13 记忆回响：每轮用户发言前注入 面板交接 / 相关条目 / 能力边界（工具\\memory-echo.mjs 装）----',
    '- insert:',
    '    - id: memory-recall',
    '      name: "' + MARK + '"',
    '      config:',
    '        mode: ' + m,
    ...(SKIP.length ? ['        skip:', ...SKIP.map((k) => "          - '" + k + "'")] : []),
    '',
  ].join('\n')
  fs.writeFileSync(PATCH, text.replace(/\s*$/u, '\n') + block, 'utf8')
  return 'inserted'
}

if (on('--check') || !argv.length) process.exit(status() ? 0 : 1)

if (on('--off')) {
  const text = patchText()
  if (!text.includes(MARK)) { console.log('· patch 里本来就没有 ' + MARK); process.exit(0) }
  const next = text.replace(/\n# ---- 2026-11-13 记忆回响[^\n]*\n- insert:\n    - id: memory-recall\n      name: "dsh-memory-recall"\n      config:\n        mode: \w+\n?/u, '\n')
  fs.writeFileSync(PATCH, next, 'utf8')
  console.log('✓ 已从 patch 摘除（重启整壳后不再加载；插件文件保留以便回装）')
  process.exit(0)
}

if (on('--mode')) {
  if (!['shadow', 'enforce'].includes(mode)) { console.error('✗ --mode 只认 shadow / enforce'); process.exit(2) }
  if (!patchText().includes(MARK)) { console.error('✗ 还没装（先 --apply）'); process.exit(2) }
  ensurePatch(mode)
  console.log('✓ 模式已改为 ' + mode + '（重启整壳后生效）')
  process.exit(0)
}

if (on('--apply')) {
  if (!fs.existsSync(path.join(SRC, 'index.js'))) { console.error('✗ 插件源不存在：' + SRC); process.exit(2) }
  fs.rmSync(DEST, { recursive: true, force: true })
  fs.mkdirSync(DEST, { recursive: true })
  for (const f of fs.readdirSync(SRC)) {
    if (f === 'selfcheck.mjs') continue
    fs.copyFileSync(path.join(SRC, f), path.join(DEST, f))
  }
  ensurePatch(mode === 'shadow' ? 'shadow' : 'enforce')
  console.log('✓ 已装：' + DEST)
  console.log('✓ 已登记 cordis.patch.yml（mode=' + (mode === 'shadow' ? 'shadow' : 'enforce')
    + (SKIP.length ? ' · 跳过 ' + SKIP.join(' / ') + '（这些由引擎侧插件负责）' : '') + '）')
  console.log('✓ profile：' + PROFILE)
  console.log('⚠ 需要重启整壳才生效：双击 12-源码照搬\\启动.vbs（⛔ 不要只重启引擎）')
  process.exit(0)
}

console.error('用法：node 工具\\memory-echo.mjs --check | --apply | --mode shadow|enforce | --off')
process.exit(2)
