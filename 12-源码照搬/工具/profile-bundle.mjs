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
 * 带：场景记忆（去项目记忆 / 去项目登记 / 去索引与会话映射）、人格设置、桌宠身体（只外观物理动作，不含它自带的记忆与人格投影）、
 *     关系情绪与社交回复口径、记忆机制配置（含自动维护）、界面与通道偏好、安全闸门（去本机代理段）、
 *     技能与技能进化经验、规范、AGENTS.md、表情包、聊天档案（按会话合并）；生图配置脱敏（去 apiKey）。
 * 不带：项目记忆、需求库、引擎会话、通道账号、密钥与本机审批授权、日志、机器配置、派生索引。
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
const SCHEMA_VERSION = 3
const APP_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, '外壳', 'package.json'), 'utf8')).version || '' } catch { return '' }
})()

// 1.1 插件版本（2026-12-03）：指南要求换机前「记录插件版本」。
//     只读 package.json 的 name@version，不把插件代码打进包（代码跟安装包/仓库走）。
function readPluginVersions() {
  const roots = [path.join(ROOT, '引擎定制', 'plugins'), path.join(ROOT, '插件')]
  const out = {}
  for (const dir of roots) {
    let list = []
    try { list = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const ent of list) {
      if (!ent.isDirectory()) continue
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, ent.name, 'package.json'), 'utf8'))
        const key = String(pkg.name || ent.name)
        out[key] = String(pkg.version || '')
      } catch { /* 没 package.json 的目录跳过 */ }
    }
  }
  return out
}

// 2. 打包范围（唯一真源）：一组 = 源目录 + 包内前缀 + 白名单/排除
const GROUPS = [
  {
    id: 'scene-memory', label: '场景记忆', base: path.join(DSH, '场景记忆'), prefix: '场景记忆',
    // ⛔ 项目记忆与项目登记不进包：换机后项目不同
    // ⛔ 镜像索引 / 会话映射 / 状态 / 日志不进包：换机必重建，带过去只会注入失效映射
    // ⛔ 社交关系/情绪在共享层是 data 真源的镜像（data 组已带），镜像副本不重复打包
    // ⛔ 其他会话临时交接文档是零散会话的本机现场，换机不适用
    skip: (rel) => /(^|\/)项目记忆(\/|$)/.test(rel)
      || rel === '_共享记忆/项目.json'
      || /^_共享记忆\/(索引\.(json|md)|记忆地图\.json|场景目录\.json|聊天档案-状态\.json|社交策略-状态\.json|社交会话\.json|社交回复\.json|社交关系\.json|社交情绪\.json|微信会话\.json|_召回\.log)$/.test(rel)
      || /^其他会话临时项目信息交接文档(\/|$)/.test(rel),
  },
  // 人格本体：persona / body / speak / quiet / routes / approval 都在这一个 json 里
  { id: 'pet', label: '人格与场景设置', base: path.join(DATA, 'pet'), prefix: '设置/pet',
    only: ['设置.json', '定时.json', '劲儿.json', '自主记忆.json', '自主记忆游标.json'] },
  // 桌宠身体：只带外观 / 物理 / 动画权重 / 字体 / 语音这些身体参数与自定义动作。
  // ⛔ memory.json / todos.json 是 dsh-pet 独立模式自带的那套人格与待办，工作台模式下记忆归场景记忆，不带。
  // ⛔ main-config.jsonc 的 whisperPrompt 是工作台人格投影（pet-persona.js 写），单走特殊处理剔掉。
  { id: 'pet-body', label: '桌宠身体', base: path.join(DSH, 'dsh-pet'), prefix: '桌宠',
    skip: (rel) => /^(logs\.txt|standalone-runtime\.json|上游监控\.json|main-config\.jsonc|memory\.json|todos\.json)$/.test(rel) || /\.before-appearance$/.test(rel) || /^voice-cache\//.test(rel) },
  // 社交会话.json 不带：key 是本机 sessionId，通道身份已在 数据/聊天档案.db 的 chats 里
  { id: 'social', label: '关系与情绪', base: DATA, prefix: '设置', only: ['社交关系.json', '社交情绪.json', '社交回复.json'] },
  { id: 'memory-config', label: '记忆机制配置', base: DATA, prefix: '设置', only: ['记忆代谢.json', '记忆整理.json', '自动维护.json'] },
  { id: 'ui', label: '界面与通道偏好', base: DATA, prefix: '设置', only: ['scene-tab-order.json', '工具策略.json', '通道优先级.json', '自动换会话.json'] },
  // 技能进化：只带开关；待复盘是带本机 sessionId 的轨迹转储，轨迹 / 版本 / 回收站同理，恢复后自己重新积累
  { id: 'skill-evo', label: '技能进化', base: path.join(DSH, '技能进化'), prefix: '技能进化',
    skip: (rel) => rel !== '设置.json' },
  { id: 'skill', label: '技能', base: path.join(DSH, 'skills'), prefix: '技能' },
  { id: 'standard', label: '规范', base: path.join(DSH, 'standards'), prefix: '规范' },
  { id: 'rule', label: '规则入口', base: DSH, prefix: '', only: ['AGENTS.md'] },
  { id: 'sticker', label: '表情包', base: path.join(DATA, 'stickers'), prefix: '素材/表情包' },
]

const EXCLUDED = [
  '项目记忆（场景记忆\\*\\项目记忆\\**）与项目登记（_共享记忆\\项目.json）——换机后项目不同',
  '引擎会话（.dsh\\sessions）与附件（.dsh\\attachments）——聊天原文另存 数据\\聊天档案.db，那个带',
  '会话绑定（会话归属.json / 社交会话.json / 当前场景.json / windows.json / sidebar-state.json）——key 是本机 sessionId，通道身份在 聊天档案.db 的 chats 里',
  '共享层镜像（_共享记忆\\社交关系.json / 社交情绪.json）——真源在 data\\，data 组已带，镜像副本不重复打包',
  '其他会话临时交接文档——零散会话的本机现场，换机不适用',
  '通道账号（微信通道.json / QQ能力.json / QQ群聊.json / 桥接.json / bili-account.json）——换机要重新扫码登录',
  '密钥与授权（.credentials.yaml；生图配置已剔除 apiKey；安全资产.json 是本机审批指纹，带过去等于继承授权）',
  '工作数据（需求库.db / 需求附件 / 历史 / 主会话备份）',
  '运行态（logs / crash-* / 自动维护.log / 定时-已跑.json / 开口-立刻.json / 待批准.json / 巡检.json / 通道游标.json）',
  '桌宠独立那套（dsh-pet\\memory.json / todos.json）—— 是 dsh-pet 自带记忆与待办，工作台模式下人格与记忆都归工作台（pet\\设置.json + 场景记忆 + 聊天档案）',
  '桌宠人格投影（main-config.jsonc 的 whisperPrompt）—— 重启整壳时 pet-persona 会按本机人格重写',
  '引擎派生（profiles / storages / llm-deepseek 缓存 / 语音缓存；恢复时 memory-echo --apply 会重装 profiles）',
  '机器配置（机器配置.json：路径 / 端口 / 引擎形态 / 项目登记）',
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

    // 功能台偏好：只带 ui（confirmAgain / showWhy）与参数，last 是执行记录不进包
    const ftFile = path.join(DATA, '功能台.json')
    if (exists(ftFile)) {
      try {
        const j = JSON.parse(fs.readFileSync(ftFile, 'utf8'))
        const keep = {}
        if (j.ui && Object.keys(j.ui).length) keep.ui = j.ui
        if (j.params && Object.keys(j.params).length) keep.params = j.params
        if (Object.keys(keep).length) {
          const t = path.join(pkg, '设置', '功能台.json')
          fs.mkdirSync(path.dirname(t), { recursive: true })
          fs.writeFileSync(t, JSON.stringify(keep, null, 2) + '\n', 'utf8')
          entries.push({ p: '设置/功能台.json', sha256: sha256(t), size: fs.statSync(t).size, class: 'ui', redacted: 'last' })
          counts.ui = (counts.ui || 0) + 1
        }
      } catch { missing.push('功能台偏好（读不动，跳过）') }
    }

    // 安全闸门：带对外拦截口径与兜底话术；qq 段是本机代理端口，不进包
    const gateFile = path.join(DATA, '安全闸门.json')
    if (exists(gateFile)) {
      try {
        const j = JSON.parse(fs.readFileSync(gateFile, 'utf8'))
        delete j.qq
        const t = path.join(pkg, '设置', '安全闸门.json')
        fs.mkdirSync(path.dirname(t), { recursive: true })
        fs.writeFileSync(t, JSON.stringify(j, null, 2) + '\n', 'utf8')
        entries.push({ p: '设置/安全闸门.json', sha256: sha256(t), size: fs.statSync(t).size, class: 'safety', redacted: 'qq' })
        counts.safety = (counts.safety || 0) + 1
      } catch { missing.push('安全闸门（读不动，跳过）') }
    }

    // 桌宠主配置：只带身体（size / physics / animationWeights / font / voice / clickSound…）。
    // whisperPrompt 是工作台人格的投影，带了会和恢复后的 pet\设置.json 形成两份人格；重启整壳时 pet-persona 会按本机人格重写。
    const petCfg = path.join(DSH, 'dsh-pet', 'main-config.jsonc')
    if (exists(petCfg)) {
      try {
        const c = JSON.parse(fs.readFileSync(petCfg, 'utf8'))
        for (const p of (c.pets || [])) delete p.whisperPrompt
        const t = path.join(pkg, '桌宠', 'main-config.jsonc')
        fs.mkdirSync(path.dirname(t), { recursive: true })
        fs.writeFileSync(t, JSON.stringify(c, null, 2) + '\n', 'utf8')
        entries.push({ p: '桌宠/main-config.jsonc', sha256: sha256(t), size: fs.statSync(t).size, class: 'pet-body', redacted: 'whisperPrompt' })
        counts['pet-body'] = (counts['pet-body'] || 0) + 1
      } catch { missing.push('桌宠主配置（读不动，跳过）') }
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
      generatedAt: stamp(), machine: os.hostname(), appVersion: APP_VERSION, plugins: readPluginVersions(), entries, excluded: EXCLUDED,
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
插件：${Object.keys(m.plugins || {}).length ? Object.keys(m.plugins).map((k) => k + '@' + (m.plugins[k] || '?')).join(' · ') : '（本机没登记插件版本）'}
内容：${Object.keys(counts).map((k) => k + ' ' + counts[k]).join(' · ')}（共 ${m.entries.length} 个文件）
${missing.length ? '\n没有内容、已跳过：' + missing.join('、') + '\n' : ''}
## 里面是什么
- \`场景记忆\\\`：人格卡、各场景 §〇 交接、决策/坑/通知、日记、近期、定稿、_共享记忆（只带内容，不带索引/会话映射）
- \`设置\\pet\\\`：persona / routes / 审批 / 定时 / 劲儿 / 自主记忆 + 学习游标
- \`桌宠\\\`：外观 / 物理 / 动画权重 / 字体 / 语音 + 自定义动作（人格 prompt 不打包，重启整壳时按本机人格重写）
- \`设置\\\`：社交关系 / 社交情绪 / 社交回复 / 记忆代谢 / 记忆整理 / 自动维护 / 场景顺序 / 工具策略 / 通道优先级 / 自动换会话 / 功能台偏好 / 安全闸门（去本机代理段）/ 生图配置（去 apiKey）
- \`技能\\\`、\`技能进化\\\`（开关 + 待复盘）、\`规范\\\`、\`AGENTS.md\`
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
5. 对照插件版本：上面「插件」一行是本机导出时的版本；恢复机缺哪个、版本不同，先补插件再验人格（插件不同，注入与工具面对不上）
6. 「她还是她」四项核对（指南交接清单，逐条看一眼，不对就先修再继续用）：
   - 称呼：她叫你什么、自称什么，跟导出前一致（不是默认「主人」）
   - 旧记忆：抽 2 条旧事问她，能说出来；不是只记得最近几条
   - 删除：导出前明确删掉的事，她不再提；回收站里也没被恢复回来
   - 主动限制：免打扰时段 / 每小时次数 / 审批档位跟导出前一致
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
    const plugins = m.plugins || {}
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify({ ok: !bad.length, machine: m.machine, generatedAt: m.generatedAt, appVersion: m.appVersion, entries: m.entries.length, counts, plugins, excluded: m.excluded, bad }))
    } else {
      console.log('包：' + m.machine + ' · ' + m.generatedAt + ' · 工作台 ' + (m.appVersion || '未知') + ' · schema v' + m.schemaVersion)
      console.log('插件：' + (Object.keys(plugins).length ? Object.keys(plugins).map((k) => k + '@' + (plugins[k] || '?')).join(' · ') : '（没记录；旧包）'))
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
      // 脱敏条目（apiKey / last / qq 段）：只核目标文件在不在，不比 sha
      if (e.redacted) {
        const t = targetOf(DSH, DATA, e.p)
        if (t && exists(t)) same++; else missing.push(e.p)
        continue
      }
      const cur = live.get(e.p)
      if (!cur || !exists(cur)) { missing.push(e.p); continue }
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
      // 6.3b 功能台偏好：只并非 ui / params，本机的 last 执行记录保留
      if (e.p === '设置/功能台.json') {
        try {
          const src = JSON.parse(fs.readFileSync(path.join(dir, ...e.p.split('/')), 'utf8'))
          const dst = exists(t) ? JSON.parse(fs.readFileSync(t, 'utf8')) : {}
          if (src.ui) dst.ui = Object.assign({}, dst.ui || {}, src.ui)
          if (src.params) dst.params = Object.assign({}, dst.params || {}, src.params)
          fs.mkdirSync(path.dirname(t), { recursive: true })
          fs.writeFileSync(t, JSON.stringify(dst, null, 2) + '\n', 'utf8')
          n++
        } catch (err) { warnings.push('功能台偏好合并失败：' + err.message) }
        continue
      }
      // 6.3c 安全闸门：包的拦截口径生效，但本机 qq 代理段必须留着，否则通道断
      if (e.p === '设置/安全闸门.json') {
        try {
          const src = JSON.parse(fs.readFileSync(path.join(dir, ...e.p.split('/')), 'utf8'))
          const dst = exists(t) ? JSON.parse(fs.readFileSync(t, 'utf8')) : {}
          const merged = Object.assign({}, dst, src)
          if (dst.qq) merged.qq = dst.qq
          fs.mkdirSync(path.dirname(t), { recursive: true })
          fs.writeFileSync(t, JSON.stringify(merged, null, 2) + '\n', 'utf8')
          n++
        } catch (err) { warnings.push('安全闸门合并失败：' + err.message) }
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
    console.log('  4. 桌宠人格 prompt 不打包：重启整壳时 pet-persona 会按本机人格重写（恢复后就对了）')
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
