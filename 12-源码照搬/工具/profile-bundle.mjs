#!/usr/bin/env node
/**
 * 个性化包 v1 · 换机迁移（2026-12-03）
 *
 * 定位：把「我是谁、我记得什么、我会什么」打成一个 tar.gz 搬到另一台机器。
 * 三个包的分工：
 *   - 安装包（electron-builder）解决「程序装得上」
 *   - 记忆包（memory-bundle.mjs）解决「同机全量兜底」，**含项目记忆**
 *   - 个性化包（本工具）解决「换机还是原来那个她」，**不含项目记忆**（换机后项目不同，搬过去是幽灵数据）
 *
 * 带：场景记忆（去项目记忆 / 去项目登记）、人格设置、关系情绪、聊天档案（按会话合并）、
 *     记忆机制配置、界面个性化、技能、规范、AGENTS.md、表情包；生图配置脱敏（去 apiKey）。
 * 不带：项目记忆、需求库、引擎会话、通道账号、密钥、日志、机器配置。
 *
 * 用法：
 *   node profile-bundle.mjs 导出 [--到 <目录>] [--不压缩] [--json]
 *   node profile-bundle.mjs 列表 --包 <包目录或 .tar.gz>
 *   node profile-bundle.mjs 核对 --包 <包目录或 .tar.gz>
 *   node profile-bundle.mjs 恢复 --包 <包目录或 .tar.gz> [--模式 合并|覆盖]
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath as __f2u } from 'node:url'
import { sha256, exists, stamp, walk, junk, targetOf, openPack, readManifest, verifyPack, vacuumInto, mergeChatArchive, chatArchiveCounts } from './profile-bundle-lib.mjs'

// 1. 根与路径（--root > env > 工具上一级）；一律绝对路径，子进程 cwd 与 env 不会叠成两层
const flag = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : '' }
const __HERE = path.dirname(__f2u(import.meta.url))
const ROOT = path.resolve(flag('--root') || process.env.DSH_WORKBENCH_ROOT || path.resolve(__HERE, '..'))
const DSH = process.env.DSH_HOME || path.join(ROOT, '引擎数据', '.dsh')
const DATA = process.env.DSH_SHELL_DATA || path.join(ROOT, '外壳', 'data')
const OUT = path.join(ROOT, '发布', '个性化包')
const ARCHIVE = path.join(DSH, '社交档案', 'chat-archive.db')
const SCHEMA_VERSION = 2
const APP_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, '外壳', 'package.json'), 'utf8')).version || '' } catch { return '' }
})()

// 2. 打包范围（唯一真源）：一组 = 源目录 + 包内前缀 + 白名单/排除
const GROUPS = [
  {
    id: 'scene-memory', label: '场景记忆', base: path.join(DSH, '场景记忆'), prefix: '场景记忆',
    // ⛔ 项目记忆与项目登记不进包：换机后项目不同
    skip: (rel) => /(^|\/)项目记忆(\/|$)/.test(rel) || rel === '_共享记忆/项目.json',
  },
  { id: 'pet', label: '人格与场景设置', base: path.join(DATA, 'pet'), prefix: '设置/pet', only: ['设置.json', '定时.json', '劲儿.json', '自主记忆.json'] },
  { id: 'social', label: '关系与情绪', base: DATA, prefix: '设置', only: ['社交关系.json', '社交情绪.json', '社交会话.json'] },
  { id: 'memory-config', label: '记忆机制配置', base: DATA, prefix: '设置', only: ['记忆代谢.json', '记忆整理.json'] },
  { id: 'ui', label: '界面个性化', base: DATA, prefix: '设置', only: ['scene-tab-order.json', '工具策略.json'] },
  { id: 'skill', label: '技能', base: path.join(DSH, 'skills'), prefix: '技能' },
  { id: 'standard', label: '规范', base: path.join(DSH, 'standards'), prefix: '规范' },
  { id: 'rule', label: '规则入口', base: DSH, prefix: '', only: ['AGENTS.md'] },
  { id: 'sticker', label: '表情包', base: path.join(DATA, 'stickers'), prefix: '素材/表情包' },
]

const EXCLUDED = [
  '项目记忆（场景记忆\\*\\项目记忆\\**）与项目登记（_共享记忆\\项目.json）——换机后项目不同',
  '引擎会话（.dsh\\sessions）与附件（.dsh\\attachments）——聊天原文另存 数据\\聊天档案.db，那个带',
  '会话绑定（会话归属.json / 当前场景.json / windows.json / sidebar-state.json）',
  '通道账号（微信通道.json / QQ能力.json / QQ群聊.json / 桥接.json）',
  '密钥（.credentials.yaml；生图配置已剔除 apiKey）',
  '工作数据（需求库.db / 需求附件 / 历史 / 主会话备份）',
  '运行态（logs / crash-* / 自动维护.log / 定时-已跑.json / 开口-立刻.json / 待批准.json）',
  '机器配置（机器配置.json：路径 / 端口 / 项目登记）',
]

/** 某组当前该带的文件（白名单优先，其次递归 + skip + 垃圾过滤） */
function filesOf(g) {
  return g.only
    ? g.only.map((n) => ({ p: path.join(g.base, n), rel: n })).filter((f) => exists(f.p))
    : walk(g.base, (rel) => junk(rel) || (g.skip ? g.skip(rel) : false))
}

// 3. 导出：暂存用 ASCII 根（tar -C 中文参数在 GBK 下会坏），成品再改名成中文
function cmdExport() {
  const to = flag('--到') || OUT
  const noZip = process.argv.includes('--不压缩')
  const json = process.argv.includes('--json')
  const host = os.hostname().replace(/[^\w.-]/g, '_')
  const name = '个性化包-' + host + '-' + stamp()
  const stagingRoot = path.join(ROOT, '.profile-pack-' + Date.now())
  const pkg = path.join(stagingRoot, 'profile')
  const entries = []
  const counts = {}
  const missing = []

  const add = (srcAbs, rel, cls) => {
    const t = path.join(pkg, ...rel.split('/'))
    fs.mkdirSync(path.dirname(t), { recursive: true })
    fs.copyFileSync(srcAbs, t)
    entries.push({ p: rel, sha256: sha256(srcAbs), size: fs.statSync(srcAbs).size, class: cls })
    counts[cls] = (counts[cls] || 0) + 1
  }

  try {
    for (const g of GROUPS) {
      const files = filesOf(g)
      if (!files.length) { missing.push(g.label); continue }
      for (const f of files) add(f.p, (g.prefix ? g.prefix + '/' : '') + f.rel, g.id)
    }

    // 生图配置：剔掉 apiKey 再进包（换机不带密钥；恢复时保留目标机自己的 key）
    const qwen = path.join(DATA, 'qwen-image.json')
    if (exists(qwen)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(qwen, 'utf8'))
        delete cfg.apiKey
        const t = path.join(pkg, '设置', 'qwen-image.json')
        fs.mkdirSync(path.dirname(t), { recursive: true })
        fs.writeFileSync(t, JSON.stringify(cfg, null, 2) + '\n', 'utf8')
        entries.push({ p: '设置/qwen-image.json', sha256: sha256(t), size: fs.statSync(t).size, class: 'social', redacted: 'apiKey' })
        counts.social = (counts.social || 0) + 1
      } catch { missing.push('生图配置（读不动，跳过）') }
    }

    // 聊天档案：VACUUM INTO 出快照（直接拷 .db 会丢 -wal 里未落盘的消息，实测 0.94 MB 在 wal）
    if (exists(ARCHIVE)) {
      try {
        const t = path.join(pkg, '数据', '聊天档案.db')
        fs.mkdirSync(path.dirname(t), { recursive: true })
        vacuumInto(ARCHIVE, t)
        const c = chatArchiveCounts(t) || { chats: 0, messages: 0 }
        entries.push({ p: '数据/聊天档案.db', sha256: sha256(t), size: fs.statSync(t).size, class: 'chat-archive', counts: c })
        counts['chat-archive'] = 1
      } catch (e) { missing.push('聊天档案（读不动：' + String(e.message).slice(0, 60) + '）') }
    }

    const manifest = {
      schemaVersion: SCHEMA_VERSION, kind: 'profile-bundle', generator: '工具/profile-bundle.mjs 导出',
      generatedAt: stamp(), machine: os.hostname(), appVersion: APP_VERSION, entries, excluded: EXCLUDED,
    }
    fs.writeFileSync(path.join(pkg, '清单.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
    fs.writeFileSync(path.join(pkg, '恢复说明.md'), noteOf(manifest, counts, missing), 'utf8')

    fs.mkdirSync(to, { recursive: true })
    let finalPath
    if (noZip) {
      finalPath = path.join(to, name)
      fs.renameSync(pkg, finalPath)
    } else {
      const tgzTmp = path.join(stagingRoot, 'out.tgz')
      const r = spawnSync('tar', ['-czf', tgzTmp, '-C', stagingRoot, 'profile'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      if (r.status !== 0) throw new Error('tar 压缩失败（退出码 ' + r.status + '）：' + String(r.stderr || '').slice(0, 300))
      // 自检不用 tar -tzf：Windows tar 列中文名按控制台代码页（GBK）输出，Node 按 UTF-8 解码读不到。
      // 改成真解包一遍，断言 清单.json 与中文目录都在（顺带验证客户机能不能解开）。
      const verifyDir = path.join(stagingRoot, 'verify')
      fs.mkdirSync(verifyDir)
      const vx = spawnSync('tar', ['-xzf', 'out.tgz', '-C', 'verify'], { cwd: stagingRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      const unpacked = path.join(verifyDir, 'profile')
      const okPack = vx.status === 0 && exists(path.join(unpacked, '清单.json')) && exists(path.join(unpacked, '场景记忆'))
      fs.rmSync(verifyDir, { recursive: true, force: true })
      if (!okPack) throw new Error('压缩包自检失败（解包 exit ' + vx.status + '）：清单或中文目录缺失')
      finalPath = path.join(to, name + '.tar.gz')
      fs.renameSync(tgzTmp, finalPath)
    }

    const mb = (fs.statSync(finalPath).size / 1024 / 1024).toFixed(2)
    if (json) {
      console.log(JSON.stringify({ ok: true, path: finalPath, entries: entries.length, counts, missing, sizeMB: Number(mb) }))
    } else {
      console.log('✓ 已导出：' + finalPath + '（' + entries.length + ' 个文件 / ' + mb + ' MB）')
      console.log('  分类：' + Object.keys(counts).map((k) => k + ' ' + counts[k]).join(' · '))
      if (missing.length) console.log('  · 没有内容、已跳过：' + missing.join('、'))
      console.log('  核对：node 工具\\profile-bundle.mjs 核对 --包 "' + finalPath + '"')
    }
    return 0
  } finally {
    try { fs.rmSync(stagingRoot, { recursive: true, force: true }) } catch { /* 暂存清不掉不挡交付 */ }
  }
}

/** 恢复说明：人看的，写清带什么、不带什么、怎么恢复、恢复后做什么 */
function noteOf(m, counts, missing) {
  return `# 个性化包 · ${m.generatedAt}

来源：${m.machine} · 工作台 ${m.appVersion || '未知版本'} · schema v${m.schemaVersion}
内容：${Object.keys(counts).map((k) => k + ' ' + counts[k]).join(' · ')}（共 ${m.entries.length} 个文件）
${missing.length ? '\n没有内容、已跳过：' + missing.join('、') + '\n' : ''}
## 里面是什么
- \`场景记忆\\\`：人格卡、各场景 §〇 交接、决策/坑/通知、日记、近期、索引、_共享记忆
- \`设置\\pet\\\`：persona / routes / 审批 / 定时 / 劲儿 / 自主记忆
- \`设置\\\`：社交关系 / 社交情绪 / 社交会话 / 记忆代谢 / 记忆整理 / 场景顺序 / 工具策略 / 生图配置（已去 apiKey）
- \`技能\\\`、\`规范\\\`、\`AGENTS.md\`
- \`素材\\表情包\\\`
- \`数据\\聊天档案.db\`：聊天原文 + 回复状态（SQLite 快照，已合并 -wal；恢复时按会话合并，不覆盖本机同步游标）

## 里面没有什么（换机不该带的）
${m.excluded.map((x) => '- ' + x).join('\n')}

## 怎么恢复
\`node 工具\\profile-bundle.mjs 恢复 --包 "<本包>" --模式 合并\`（默认合并：只补缺、不覆盖）
或 \`--模式 覆盖\`（先自动快照当前到 发布\\个性化包\\恢复前备份-<时间>\\，再替换）。

## 恢复后必做
1. 重启整壳（人格卡 / routes / 关系都是启动时读）
2. \`node 工具\\scene-memory.mjs check --all\`（结构闸，恢复时已自动跑一次）
3. 检查 \`设置\\pet\\定时.json\` 里的路径类任务（复盘目录等是本机路径）
4. 生图配置只恢复非密钥字段；密钥由本机自己配
`
}

// 4. 列表：给功能台/人看包摘要
function cmdList() {
  const { dir, cleanup } = openPack(ROOT, flag('--包'))
  try {
    const m = readManifest(dir, SCHEMA_VERSION)
    const bad = verifyPack(dir, m)
    const counts = {}
    for (const e of m.entries) counts[e.class] = (counts[e.class] || 0) + 1
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify({ ok: !bad.length, machine: m.machine, generatedAt: m.generatedAt, appVersion: m.appVersion, entries: m.entries.length, counts, excluded: m.excluded, bad }))
    } else {
      console.log('包：' + m.machine + ' · ' + m.generatedAt + ' · 工作台 ' + (m.appVersion || '未知') + ' · schema v' + m.schemaVersion)
      console.log('条目：' + m.entries.length + ' 个（' + Object.keys(counts).map((k) => k + ' ' + counts[k]).join(' · ') + '）')
      if (bad.length) { console.log('✗ 校验不过 ' + bad.length + ' 项：'); bad.slice(0, 10).forEach((b) => console.log('  ' + b)) } else console.log('✓ 校验通过')
    }
    return bad.length ? 1 : 0
  } finally { cleanup() }
}

// 5. 核对：包 vs 本机（缺失 exit 1，变了/新增只报告）
function cmdCheck() {
  const { dir, cleanup } = openPack(ROOT, flag('--包'))
  try {
    const m = readManifest(dir, SCHEMA_VERSION)
    const bad = verifyPack(dir, m)
    if (bad.length) { console.error('✗ 包自校验不过：'); bad.forEach((b) => console.error('  ' + b)); return 2 }
    let same = 0
    const changed = []
    const missing = []
    const live = new Map()
    for (const g of GROUPS) {
      for (const f of filesOf(g)) live.set((g.prefix ? g.prefix + '/' : '') + f.rel, f.p)
    }
    live.set('设置/qwen-image.json', path.join(DATA, 'qwen-image.json'))
    for (const e of m.entries) {
      // 聊天档案不比 sha（VACUUM 重写过文件），比会话数与消息条数
      if (e.class === 'chat-archive') {
        const c = chatArchiveCounts(ARCHIVE)
        if (!c) missing.push(e.p)
        else {
          const pk = e.counts || {}
          if (c.messages !== pk.messages) changed.push(e.p + '（本机 ' + c.messages + ' 条 / 包 ' + pk.messages + ' 条）')
          else same++
        }
        continue
      }
      const cur = live.get(e.p)
      if (!cur || !exists(cur)) { missing.push(e.p); continue }
      if (e.redacted) { same++; live.delete(e.p); continue }   // 脱敏条目不比 sha
      if (sha256(cur) !== e.sha256) changed.push(e.p)
      else same++
      live.delete(e.p)
    }
    const added = [...live.keys()]
    console.log('核对：一致 ' + same + ' · 变了 ' + changed.length + ' · 缺失 ' + missing.length + ' · 新增 ' + added.length)
    if (changed.length) { console.log('\n· 变了（打包后本机改过，属正常演进）：'); changed.slice(0, 10).forEach((x) => console.log('  ' + x)); if (changed.length > 10) console.log('  …共 ' + changed.length + ' 个') }
    if (missing.length) { console.log('\n✗ 缺失（本机比包少——恢复可捞回）：'); missing.forEach((x) => console.log('  ' + x)) }
    if (added.length) { console.log('\n· 新增（打包后新写的，包里没有）：'); added.slice(0, 10).forEach((x) => console.log('  ' + x)); if (added.length > 10) console.log('  …共 ' + added.length + ' 个') }
    return missing.length ? 1 : 0
  } finally { cleanup() }
}

// 6. 恢复：先验包 → 先快照 → 合并/覆盖 → 结构闸 → 记忆回响重装
function cmdRestore() {
  const mode = flag('--模式') || '合并'
  if (mode !== '合并' && mode !== '覆盖') { console.error('✗ --模式 只认 合并 / 覆盖'); return 2 }
  const { dir, cleanup } = openPack(ROOT, flag('--包'))
  try {
    const m = readManifest(dir, SCHEMA_VERSION)
    const bad = verifyPack(dir, m)
    if (bad.length) { console.error('✗ 包自校验不过，拒绝恢复：'); bad.forEach((b) => console.error('  ' + b)); return 2 }

    // 6.1 快照：只备份本次真的会被覆盖的目标文件
    const backup = path.join(OUT, '恢复前备份-' + stamp())
    const backed = []
    for (const e of m.entries) {
      const t = targetOf(DSH, DATA, e.p)
      if (!t) continue
      // 聊天档案要连 -wal / -shm 一起快照，只备份 .db 回滚会缺最近消息
      const suffixes = e.class === 'chat-archive' ? ['', '-wal', '-shm'] : ['']
      for (const suf of suffixes) {
        if (!exists(t + suf)) continue
        const b = path.join(backup, ...(e.p + suf).split('/'))
        fs.mkdirSync(path.dirname(b), { recursive: true })
        fs.copyFileSync(t + suf, b)
        backed.push(e.p + suf)
      }
    }
    if (backed.length) console.log('· 恢复前已快照 ' + backed.length + ' 个将被覆盖的文件 → ' + backup)

    let n = 0
    let skipped = 0
    const warnings = []
    for (const e of m.entries) {
      const t = targetOf(DSH, DATA, e.p)
      if (!t) { warnings.push('未知条目（跳过）：' + e.p); continue }
      // 6.2 聊天档案：目标没有就直接放；有就按会话合并（不换文件，引擎在跑也安全）
      if (e.class === 'chat-archive') {
        const src = path.join(dir, ...e.p.split('/'))
        try {
          if (!exists(t)) {
            fs.mkdirSync(path.dirname(t), { recursive: true })
            fs.copyFileSync(src, t)
          } else {
            warnings.push('聊天档案合并：' + mergeChatArchive(src, t).join(' · '))
          }
          n++
        } catch (err) { warnings.push('聊天档案没并成：' + err.message + '（退出工作台后再导入一次）') }
        continue
      }
      // 6.3 生图配置：只并非密钥字段，目标机的 apiKey 保留
      if (e.p === '设置/qwen-image.json') {
        try {
          const src = JSON.parse(fs.readFileSync(path.join(dir, ...e.p.split('/')), 'utf8'))
          const dst = exists(t) ? JSON.parse(fs.readFileSync(t, 'utf8')) : {}
          delete src.apiKey
          fs.mkdirSync(path.dirname(t), { recursive: true })
          fs.writeFileSync(t, JSON.stringify(Object.assign({}, dst, src), null, 2) + '\n', 'utf8')
          n++
        } catch (err) { warnings.push('生图配置合并失败：' + err.message) }
        continue
      }
      if (mode === '合并' && exists(t)) { skipped++; continue }
      fs.mkdirSync(path.dirname(t), { recursive: true })
      fs.copyFileSync(path.join(dir, ...e.p.split('/')), t)
      n++
    }
    console.log('✓ 已恢复 ' + n + ' 个文件（' + mode + '模式），跳过 ' + skipped + ' 个已存在')
    if (warnings.length) { console.log('\n⚠ 注意：'); warnings.forEach((w) => console.log('  ' + w)) }

    // 6.4 结构闸：best effort，失败只提示不阻断
    const check = spawnSync(process.execPath, [path.join(__HERE, 'scene-memory.mjs'), 'check', '--all'], {
      cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
      env: Object.assign({}, process.env, { DSH_WORKBENCH_ROOT: ROOT }),
    })
    if (check.status === 0) console.log('· 场景记忆结构闸：通过')
    else {
      const out = (String(check.stdout || '') + String(check.stderr || '')).trim()
      console.log('⚠ 场景记忆结构闸未过（exit ' + check.status + '）：' + (out ? '\n  ' + out.split(/\r?\n/).slice(-6).join('\n  ') : '无输出（多为场景目录还没建，重启整壳后再跑一次 check --all）'))
    }

    // 6.5 记忆回响：包不带 profiles，按本机引擎形态重装一次
    const echo = path.join(__HERE, 'memory-echo.mjs')
    if (exists(echo)) {
      const echoArgs = ['--apply']
      try {
        const mc = JSON.parse(fs.readFileSync(path.join(DSH, '机器配置.json'), 'utf8'))
        if (mc.engineVariant === 'fork') echoArgs.push('--profile', 'workbench')
      } catch { /* 没机器配置就按 bundle 默认装 */ }
      const er = spawnSync(process.execPath, [echo, ...echoArgs], {
        cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
        env: Object.assign({}, process.env, { DSH_WORKBENCH_ROOT: ROOT }),
      })
      console.log(er.status === 0 ? '· 记忆回响：已按本机引擎形态重装' : '⚠ 记忆回响重装未过（exit ' + er.status + '）：重启后到功能台「记忆回响」卡点一次「装/修」')
    }

    console.log('\n下一步：')
    console.log('  1. 重启整壳（人格卡 / routes / 关系都是启动时读）')
    console.log('  2. 检查 设置\\pet\\定时.json 里带路径的任务（复盘目录等是本机路径）')
    console.log('  3. 密钥不随包搬：生图 / 模型 key 在本机自己配')
    return 0
  } finally { cleanup() }
}

// 7. 命令分发
const cmd = process.argv[2] || ''
try {
  if (cmd === '导出' || cmd === 'export') process.exit(cmdExport())
  if (cmd === '列表' || cmd === 'list') process.exit(cmdList())
  if (cmd === '核对' || cmd === 'check') process.exit(cmdCheck())
  if (cmd === '恢复' || cmd === 'restore') process.exit(cmdRestore())
} catch (e) {
  console.error('✗ ' + (e && e.message ? e.message : e))
  process.exit(2)
}
console.error('用法：node profile-bundle.mjs <导出|列表|核对|恢复> [--包 <目录或 .tar.gz>] [--模式 合并|覆盖] [--到 <目录>] [--不压缩] [--json]')
console.error('  导出：人格 / 场景记忆（去项目记忆）/ 关系情绪 / 技能 / 规范 / 表情包 → 一个 tar.gz')
console.error('  列表 --包 <路径>：来源机器 / 时间 / 条目数 / 排除项 / 校验')
console.error('  核对 --包 <路径>：包 vs 本机，缺失 exit 1')
console.error('  恢复 --包 <路径> [--模式 合并|覆盖]：先快照再落盘，默认合并（只补缺）')
process.exit(2)
