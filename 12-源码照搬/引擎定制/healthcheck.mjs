#!/usr/bin/env node
// @功能台 {"name":"场景体检","group":"引擎定制","freq":"按需","plain":"核对唯一 agent preset（pet）的装配（挂没挂、必填项、隔离、记忆目录）","why":"改完 preset 不用起引擎去点，一条命令看全表","label":"场景体检"}
// 场景体检 —— 不用起引擎，直接读 cordis.patch.yml，把唯一 agent preset 的装配摊开对账。
//
// 为什么要有它：preset 是嵌套 YAML，漏一行 / 少一个 isolate /
//   写错 sceneDir，肉眼看不出，要起引擎才知道（还有的只在真跑对话时才暴露）。
//   这里把「每个场景挂了什么、还缺什么」一次性摊成表，改完跑一次就行。
//
// 用法：
//   node 12-源码照搬\引擎定制\healthcheck.mjs
//   node 12-源码照搬\引擎定制\healthcheck.mjs --patch <别的 patch> --memory <场景记忆根>
//
// 退出码：0 无硬问题；1 有硬问题（缺必填项 / 缺 isolate / 场景记忆目录不存在）。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')                       // 12-源码照搬
const argv = process.argv.slice(2)
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] || d) : d }
const PATCH = val('--patch', path.join(HERE, 'profile', 'cordis.patch.yml'))
const MEMORY = val('--memory', path.join(ROOT, '引擎数据', '.dsh', '场景记忆'))

// 「场景该有什么」的判据：只写职责上必须有的；其余一律算可选，不误报。
//   * 每个场景必须有：本场景记忆、AGENTS 指令、时间、压缩（否则长对话会炸）
// 每个 preset 的基础行。2026-11-26 去掉 memory：§〇 / 近期改用全局 dsh-memory-recall 注入
//（一个 agent 多工位 —— 主会话挂在上游 standard preset 上，那边没有 workbench 的插件，
//  再让每个 preset 各挂一份 memory 只会让主会话读不到）。
const BASE = ['agent-instructions', 'time-context', 'compaction']
// 2026-11-30：引擎只剩一个 agent preset（pet）；8 个 UI 场景共用它，不再有 7 个「手」preset。
const EXPECT = {
  pet: {
    role: '唯一 agent',
    need: ['tool-pwsh', 'tool-fs', 'tool-fs-search', 'tool-jobs', 'tool-schedule', 'tool-skill',
      'tool-ask-user', 'tool-todo', 'tool-web', 'present'],
  },
}

// 1. 解析 patch：按缩进认「preset → plugins 顶层项 → 组内项」
const text = fs.readFileSync(PATCH, 'utf8')
const lines = text.split('\n')
const presets = []
let cur = null
let inPlugins = false
for (const raw of lines) {
  const line = raw.replace(/\s+$/, '')
  const head = line.match(/^(\s*)- id: preset-([a-z-]+)$/)
  if (head) {
    cur = { key: head[2], blocks: [] }
    presets.push(cur)
    inPlugins = false
    continue
  }
  if (!cur) continue
  if (/^\s*plugins:\s*$/.test(line)) { inPlugins = true; continue }
  // 顶层 plugin（缩进 10），组内项缩进更深，归到当前块
  const item = line.match(/^( {10})- id: ([a-z0-9-]+)$/)
  if (inPlugins && item) {
    cur.blocks.push({ id: item[2], lines: [line] })
    continue
  }
  if (inPlugins && cur.blocks.length) cur.blocks[cur.blocks.length - 1].lines.push(line)
}
// 2. 每个块里抽出 name / sceneDir / isolate / 必填 config / disabled
const blocksOf = (p) => p.blocks.map((b) => {
  const body = b.lines.join('\n')
  return {
    id: b.id,
    name: (body.match(/\n\s+name: '([^']+)'/) ?? [])[1] ?? '',
    sceneDir: (body.match(/sceneDir: (\S+)/) ?? [])[1] ?? '',
    isolate: /isolate:/.test(body),
    subagent: body.match(/toolName: ([a-z_]+)/)?.[1] ?? '',
    hasProvider: /\n\s+provider: spawn|\n\s+provider: fork/.test(body),
    hasSample: /sampleOverCapGlobResults:/.test(body),
    hasParallel: /allowParallelInProgress:/.test(body),
  }
})

// 3. 逐场景对账
const problems = []
const warnings = []
console.log('=== 场景体检（' + path.basename(PATCH) + '）===')
console.log('场景'.padEnd(12) + '职责'.padEnd(12) + '插件  工具面')
for (const p of presets) {
  const bl = blocksOf(p)
  const ids = bl.map((b) => b.id)
  const exp = EXPECT[p.key]
  if (!exp) { warnings.push(`${p.key}：没有职责表，跳过判据`); continue }
  const tools = bl.filter((b) => b.name.startsWith('@deepseek-ai/dsh-tool'))
    .map((b) => b.name.replace('@deepseek-ai/dsh-tool-', ''))
    .filter((n) => n !== 'subagent')
  const missing = [...BASE, ...exp.need].filter((id) => !ids.some((x) => x === id || (id === 'delegation' && x === 'delegation')))
  console.log(p.key.padEnd(12) + exp.role.padEnd(12) + String(bl.length).padEnd(6) + tools.join(' / '))
  if (missing.length) problems.push(`${p.key}（${exp.role}）缺：${missing.join('、')}`)

  // 场景记忆目录：2026-11-26 起 sceneDir 转「可选」——
  // §〇 / 近期由全局 dsh-memory-recall 按「当前工位」注（一个 agent 多工位），
  // preset 不再各写一份；这里只在有人写了时核目录存在，没写不算问题。
  const mem = bl.find((b) => b.sceneDir)
  if (mem && !fs.existsSync(path.join(MEMORY, mem.sceneDir))) {
    problems.push(`${p.key}：sceneDir「${mem.sceneDir}」目录不存在`)
  }

  // compaction 组必须有 isolate（否则引擎报 Preset services require isolate realms）
  const comp = bl.find((b) => b.id === 'compaction')
  if (comp && !comp.isolate) problems.push(`${p.key}：compaction 组缺 isolate`)
  // tool-fs-search / tool-todo 的必填 config
  const fss = bl.find((b) => b.id === 'tool-fs-search')
  if (fss && !fss.hasSample) problems.push(`${p.key}：tool-fs-search 缺 sampleOverCapGlobResults`)
  const todo = bl.find((b) => b.id === 'tool-todo')
  if (todo && !todo.hasParallel) problems.push(`${p.key}：tool-todo 缺 allowParallelInProgress`)
  // delegation 组：provider 必填 + 必须 isolate
  const del = bl.find((b) => b.id === 'delegation')
  if (del) {
    if (!del.isolate) problems.push(`${p.key}：delegation 组缺 isolate`)
    if (!del.hasProvider) problems.push(`${p.key}：delegation 里的 tool-subagent 缺 provider`)
  }
}
console.log('')

// 4. 全局红线：不许再有 tool-policy（0.2.2 会封掉本场景自己的工具）
const policyRows = lines.filter((l) => /^\s*- id: tool-policy$/.test(l)).length
console.log('=== 全局检查 ===')
if (policyRows) problems.push(`patch 里还有 ${policyRows} 处 tool-policy（0.2.2 的 restrict 管不到 agent / preset scope）`)
else console.log('  ✓ 没有 tool-policy 残行')
const modelRow = lines.find((l) => /- id: agent-default-model$/.test(l))
console.log(modelRow ? '  ✓ agent-default-model 显式写在本 profile（不靠 base 默认）' : '  ⚠ 没写 agent-default-model，将落回 base 默认（没有 reasoningEffort: high）')
console.log('  场景数：' + presets.length + '（工作台场景 ' + presets.filter((p) => EXPECT[p.key]).length + '）')

// 4.5 社交通道：社交场景的收发能力全在这些包 + patch 登记上，少一个就「说得出来做不出来」。
//     这一节查的是**已部署的 profile**（包在 node_modules 里、登记在部署后的 patch 里），
//     不是源 patch —— 源 patch 只是模板，没装包时查它必然报缺。
//     依赖是 pnpm 装的（两个 bundle），三个引擎侧插件由 deploy.mjs 转调各自的安装脚本拷进来；
//     ⛔ 在 profile 里跑一次 `dsh plugin add` 会把手拷的插件当 extraneous 删掉——删了就在这里报出来。
const HOME = val('--home', path.join(ROOT, '引擎数据', '.dsh'))
const PILOT = val('--profile', 'workbench')
const PROFILE_DIR = path.join(HOME, 'profiles', PILOT)
const CHANNEL_BUNDLES = ['@xmanrui/dsh-im', 'dsh-onebot-channel']
const CHANNEL_PLUGINS = [
  { dir: 'dsh-chat-archive', row: 'dsh-chat-archive', why: '翻不了历史聊天档案' },
  { dir: 'dsh-social-policy', row: 'dsh-social-policy', why: '社交会话没有回复卡（语气/关系不落地）' },
  { dir: 'dsh-reply-router', row: 'dsh-reply-router', why: '面板消息可能被误发到 QQ / 通道' },
]
const pkgFile = path.join(PROFILE_DIR, 'package.json')
const deployedPatch = path.join(PROFILE_DIR, 'cordis.patch.yml')
if (fs.existsSync(pkgFile) && fs.existsSync(deployedPatch)) {
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'))
  const bundles = (pkg?.dsh?.profile?.bundles ?? [])
  const bundleMissing = CHANNEL_BUNDLES.filter((b) => !bundles.includes(b))
  if (bundleMissing.length) problems.push(`package.json 的 bundles 缺：${bundleMissing.join('、')}（社交场景没有收发通道）`)
  else console.log('  ✓ 社交通道 bundle 已登记：' + CHANNEL_BUNDLES.join(' + '))
  const plugMissing = CHANNEL_PLUGINS.filter((p) => !fs.existsSync(path.join(PROFILE_DIR, 'node_modules', p.dir, 'package.json')))
  for (const p of plugMissing) problems.push(`node_modules 缺 ${p.dir}（${p.why}）—— 重跑 deploy.mjs`)
  if (!plugMissing.length) console.log('  ✓ 三个引擎侧社交插件都在 node_modules')
  const deployedText = fs.readFileSync(deployedPatch, 'utf8')
  const rowMissing = CHANNEL_PLUGINS.filter((p) => !new RegExp(`name: "${p.row}"`).test(deployedText))
  if (rowMissing.length) problems.push(`patch 没登记：${rowMissing.map((p) => p.row).join('、')}—— 重跑 deploy.mjs`)
  else console.log('  ✓ 三个引擎侧社交插件都已登记 patch')

  // 记忆注入器（2026-11-26 一个 agent 多工位）：§〇 / 近期 / 人格卡只由 dsh-memory-recall 一处注。
  // preset 层的 workbench-memory 已摘（主会话挂在上游 standard preset，那边没有 workbench 的插件），
  // 所以它一旦 skip 某一段，那一段就真的没人注 —— 主会话整段记忆空白，界面看不出来。
  if (!/name: "dsh-memory-recall"/.test(deployedText)) {
    problems.push('patch 没登记 dsh-memory-recall（记忆注入整段缺失）—— 重跑 deploy.mjs')
  } else {
    const skipBlock = /name: "dsh-memory-recall"[\s\S]{0,500}?skip:([\s\S]{0,200}?)\n\s*\S/.exec(deployedText)
    if (skipBlock) {
      const keys = (skipBlock[1].match(/- ['"]?([^'"\n]+)['"]?/g) ?? []).join(' ')
      problems.push(`dsh-memory-recall 配了 skip（${keys}）：preset 层已不挂 workbench-memory，被跳过的段就没人注`)
    } else {
      console.log('  ✓ 记忆注入器 dsh-memory-recall 已登记且没 skip（§〇 / 近期 / 人格卡都有来源）')
    }
  }
} else {
  warnings.push(`没找到已部署的 profile（${PROFILE_DIR}），跳过社交通道检查`)
}

console.log('')
if (warnings.length) { console.log('=== 提示 ==='); for (const w of warnings) console.log('  · ' + w); }
if (problems.length) {
  console.log('=== 硬问题（' + problems.length + '）===')
  for (const p of problems) console.log('  ✗ ' + p)
  process.exit(1)
}
console.log('✓ 唯一 agent preset 装配齐全，必填与隔离都对得上')
