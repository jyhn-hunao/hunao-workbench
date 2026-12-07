/**
 * workbench 定制层自检。
 *
 * 不需要模型、不需要前端：只验「插件算出来对不对」。
 *   1. persona  —— 按设置.json 渲染人格卡，报字数与开头
 *   2. memory   —— 按场景目录组装 §〇 + _近期.md，报字数
 *   3. tool-policy —— 回归：patch 里不许再挂它（0.2.2 的 restrict 覆盖不到 agent / preset scope，
 *
 * 用法：
 *   node workbench\selfcheck.mjs
 * 环境变量：
 *   WORKBENCH_MEMORY_ROOT   场景记忆根目录
 *   WORKBENCH_PET_SETTINGS  人格设置文件
 *   DSH_DUMP_CONFIG         可选，`--dump-config` 的输出文件；给了才核工具名
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Windows 上 ESM 只认 file:// URL，绝对路径必须转。 */
const imp = (file) => import(pathToFileURL(file).href)

const here = path.dirname(fileURLToPath(import.meta.url))
const plugins = path.join(here, 'plugins')

const memoryRoot = process.env.WORKBENCH_MEMORY_ROOT
  ?? 'D:\\codeData\\myself\\luanyujia-workbench\\12-源码照搬\\引擎数据\\.dsh\\场景记忆'
const petSettings = process.env.WORKBENCH_PET_SETTINGS
  ?? 'D:\\codeData\\myself\\luanyujia-workbench\\12-源码照搬\\外壳\\data\\pet\\设置.json'

const SCENES = ['胡闹的大肥鱼', '程序开发', '生活', '社交', '记忆', '本地电脑', '自我复盘', '股市']

let failures = 0
const fail = (msg) => { failures += 1; console.log(`  ✗ ${msg}`) }
const ok = (msg) => console.log(`  ✓ ${msg}`)

console.log('=== 1. persona：从设置文件渲染人格卡 ===')
const persona = await imp(path.join(plugins, 'workbench-persona', 'index.js'))
if (!fs.existsSync(petSettings)) {
  fail(`设置文件不存在：${petSettings}`)
} else {
  const r = persona.preview(petSettings)
  if (!r.text) fail('渲染结果为空')
  else {
    ok(`渲染 ${r.chars} 字 / ${r.bytes} 字节`)
    console.log(`    开头：${r.text.slice(0, 60).replace(/\n/g, ' / ')}`)
    for (const label of ['我是谁', '性格', '说话', '我绝不会']) {
      if (!r.text.includes(`【${label}】`)) fail(`缺段【${label}】`)
    }
    ok('四段核心人格齐')
  }
}

console.log('=== 2. memory：按场景组装 §〇 + _近期.md ===')
const memory = await imp(path.join(plugins, 'workbench-memory', 'index.js'))
if (!fs.existsSync(memoryRoot)) {
  fail(`场景记忆根不存在：${memoryRoot}`)
} else {
  for (const scene of SCENES) {
    const dir = path.join(memoryRoot, scene)
    if (!fs.existsSync(dir)) { fail(`${scene}：目录不存在`); continue }
    const r = memory.preview({ memoryRoot, sceneDir: scene, budget: 4000 })
    if (r.静态字数 === 0 && r.动态字数 === 0) fail(`${scene}：两条都空`)
    else ok(`${scene}：§〇 ${r.静态字数} 字 + 近期 ${r.动态字数} 字`)
  }
}

console.log('=== 3. tool-policy：0.2.2 里已弃用（restrict 覆盖不到 agent / preset scope） ===')
const dumpPath = process.env.DSH_DUMP_CONFIG
if (!dumpPath || !fs.existsSync(dumpPath)) {
  console.log('  - 跳过（未给 DSH_DUMP_CONFIG）')
} else {
  const dump = fs.readFileSync(dumpPath, 'utf8')
  // 组合里出现过哪些工具包，用来核对「手的工具都在 preset 层挂上了」
  const pkgs = [...new Set([...dump.matchAll(/name:\s*'@deepseek-ai\/dsh-tool-([a-z0-9-]+)'/g)]
    .map((m) => m[1]))]
  console.log(`    组合里的工具包：${pkgs.join(', ')}`)
  // 编排类工具确实在组合里，但它们注册在 agent scope，restrict 挡不住 ⇒ 按纪律约束
  const delegation = pkgs.filter((p) => p === 'subagent' || p === 'agent-team' || p === 'workflow')
  if (delegation.length) ok(`编排工具在组合中（${delegation.join(', ')}）：靠纪律约束，不用 restrict 硬切`)
  else ok('组合里没有编排工具')
  // 关键回归：patch 里不许再出现 tool-policy 的启用行
  if (/\n\s*- id: tool-policy/.test(dump)) fail('patch 里还挂着 tool-policy —— 0.2.2 会封掉本场景自己的工具')
  else ok('patch 没挂 tool-policy（allow: [] 已按 2026-11-26 实测移除）')
}

console.log('=== 5. tool-policy 的行为：空 allow 必须硬拒 ===')
{
  const policy = await imp(path.join(plugins, 'workbench-tool-policy', 'index.js'))
  const mkCtx = (calls) => ({
    tools: { restrict: (f) => { calls.push(f); return () => {} } },
    effect: (fn) => { fn() },
  })
  // 5.1 两个名单都没给 → 不碰 registry（引擎的 restrict({}) 本身会 fail loud）
  const c1 = []
  policy.apply(mkCtx(c1), {})
  if (c1.length !== 0) fail('没给名单却调了 restrict')
  else ok('不给名单 → 不碰 registry')

  // 5.2 allow: [] 必须抛错：实测空 allow 连本场景自己注册的工具一起封，
  //     模型只剩文字协议，会把 tool call 写成 <|DSML|invoke> 原文漏进正文
  let threw = false
  try { policy.apply(mkCtx([]), { allow: [] }) } catch { threw = true }
  if (!threw) fail('allow: [] 没有抛错：它会静默封掉本场景自己的工具')
  else ok('allow: [] → 硬拒（不再允许空白名单）')

  // 5.3 deny 名单原样传，不自作主张改写
  const c3 = []
  policy.apply(mkCtx(c3), { deny: ['subagent'] })
  if (!c3[0] || c3[0].deny?.[0] !== 'subagent') fail('deny 没传进 restrict')
  else ok('deny → restrict({deny: [...]})')
}

console.log('=== 6. 四个插件的导出面 ===')
for (const name of ['workbench-persona', 'workbench-tool-policy', 'workbench-memory', 'workbench-capability']) {
  const mod = await imp(path.join(plugins, name, 'index.js'))
  if (typeof mod.apply !== 'function') fail(`${name} 缺 apply`)
  else if (typeof mod.name !== 'string') fail(`${name} 缺 name`)
  else ok(`${name}：name=${mod.name} inject=${JSON.stringify(mod.inject ?? [])}`)
}

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项未通过`)
process.exit(failures === 0 ? 0 : 1)

