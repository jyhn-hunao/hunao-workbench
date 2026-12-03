#!/usr/bin/env node
// 契约包自检：路径（env / 源码兜底）/ JSON（BOM / 备份 / 严格读）/ 版本。
// 用法：node 12-源码照搬\共享\contracts\selfcheck.mjs
// 退出码：0 全过 / 1 有失败。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const c = require(path.join(HERE, 'index.js'))

let pass = 0
let fail = 0
function ok(name, fn) {
  try {
    const v = fn()
    if (v === false) throw new Error('返回 false')
    pass++
    console.log('✓ ' + name)
  } catch (e) {
    fail++
    console.log('✗ ' + name + '：' + String((e && e.message) || e))
  }
}
function eq(actual, expected, name) {
  ok(name, () => {
    if (String(actual) !== String(expected)) throw new Error('期望 ' + expected + '，实际 ' + actual)
  })
}

const KEYS = ['DSH_HOME', 'DSH_CUSTOMER_HOME', 'DSH_SHELL_DIR', 'DSH_SHELL_DATA', 'WORKBENCH_MEMORY_ROOT', 'WORKBENCH_SHARED_DIR']
const saved = {}
for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k] }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-contracts-'))
try {
  // 1. env 优先
  const dsh = path.join(tmp, 'engine', '.dsh')
  const shell = path.join(tmp, 'shell')
  const data = path.join(shell, 'data')
  const mem = path.join(tmp, 'memory')
  const shared = path.join(tmp, 'shared')
  process.env.DSH_HOME = dsh
  process.env.DSH_SHELL_DIR = shell
  process.env.DSH_SHELL_DATA = data
  process.env.WORKBENCH_MEMORY_ROOT = mem
  process.env.WORKBENCH_SHARED_DIR = shared
  eq(c.paths.dshHome(), path.resolve(dsh), 'env: dshHome')
  eq(c.paths.shellDir(), path.resolve(shell), 'env: shellDir')
  eq(c.paths.shellData(), path.resolve(data), 'env: shellData')
  eq(c.paths.memoryRoot(), path.resolve(mem), 'env: memoryRoot')
  eq(c.paths.sharedDir(), path.resolve(shared), 'env: sharedDir')
  eq(c.paths.projectRoot(), path.dirname(path.resolve(shell)), 'env: projectRoot')
  eq(c.paths.petData('设置.json'), path.join(path.resolve(data), 'pet', '设置.json'), 'env: petData')
  eq(c.paths.sceneState(), path.join(path.resolve(data), '当前场景.json'), 'env: sceneState')
  eq(c.paths.sceneAbility(), path.join(path.resolve(data), '场景能力.json'), 'env: sceneAbility')

  // 2. 源码兜底（不设 env）
  for (const k of KEYS) delete process.env[k]
  ok('兜底: dshHome 指向 引擎数据/.dsh', () => path.basename(c.paths.dshHome()) === '.dsh' && path.basename(path.dirname(c.paths.dshHome())) === '引擎数据')
  ok('兜底: shellDir 指向 外壳', () => path.basename(c.paths.shellDir()) === '外壳')
  ok('兜底: shellData = 外壳/data', () => c.paths.shellData() === path.join(c.paths.shellDir(), 'data'))
  ok('兜底: memoryRoot = DSH_HOME/场景记忆', () => c.paths.memoryRoot() === path.join(c.paths.dshHome(), '场景记忆'))
  ok('兜底: sharedDir = 本目录', () => path.resolve(c.paths.sharedDir()) === path.resolve(HERE))

  // 3. JSON
  const file = path.join(tmp, 'json', 'a.json')
  eq(c.json.read(file, 'missing'), 'missing', 'json: 读不到返回 fallback')
  eq(c.json.write(file, { a: 1, b: '中文' }), true, 'json: 写入成功')
  eq(c.json.read(file, null).b, '中文', 'json: 中文往返')
  eq(c.json.exists(file), true, 'json: exists')
  fs.writeFileSync(file, '\uFEFF{"a":2}\n', 'utf8')
  eq(c.json.read(file, null).a, 2, 'json: 去 BOM')
  c.json.write(file, { a: 3 })
  ok('json: 第二次写留 .bak', () => fs.existsSync(file + '.bak') && c.json.read(file + '.bak', null).a === 2)
  fs.writeFileSync(file, 'not-json', 'utf8')
  ok('json: readStrict 对坏 JSON 抛错', () => {
    let threw = false
    try { c.json.readStrict(file) } catch { threw = true }
    if (!threw) throw new Error('没有抛错')
  })

  // 4. 任务协议
  const task = c.tasks.makeTask({ kind: 'diary', sessionId: 'session-a', prompt: '写今天的日记', title: '2026-12-03' })
  ok('tasks: makeTask 产出 v1', () => task.v === 1 && /^task-/.test(task.id) && task.kind === 'diary')
  eq(c.tasks.validateTask(task).ok, true, 'tasks: 合法任务通过')
  ok('tasks: 非法 kind 拒绝', () => c.tasks.validateTask({ ...task, kind: 'nope' }).ok === false)
  ok('tasks: 空 prompt 拒绝', () => c.tasks.validateTask({ ...task, prompt: '  ' }).ok === false)
  eq(c.tasks.sourceKind('review'), 'task:review', 'tasks: source kind')
  eq(c.tasks.kindOfSource('task:weekly'), 'weekly', 'tasks: 反解 source kind')
  ok('tasks: done 是终态 / running 不是', () => c.tasks.isTerminal('done') && !c.tasks.isTerminal('running'))
  process.env.DSH_SHELL_DATA = data
  eq(c.paths.taskInbox(), path.join(path.resolve(data), '任务', '收件箱'), 'env: taskInbox')
  eq(c.paths.taskStatus(), path.join(path.resolve(data), '任务', '状态'), 'env: taskStatus')

  // 5. 版本
  ok('version: 主版本相同通过', () => c.version.assertCompatible('0.2.0', '0.1.0') === true)
  ok('version: 主版本不同抛错', () => {
    let threw = false
    try { c.version.assertCompatible('1.0.0', '0.1.0') } catch { threw = true }
    if (!threw) throw new Error('没有抛错')
  })
  ok('version: 当前版本是三段式', () => /^\d+\.\d+\.\d+$/.test(c.VERSION))
} finally {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* 清理失败不影响结论 */ }
}

console.log('')
console.log((fail ? '✗' : '✓') + ' 契约包自检：' + pass + ' 通过 / ' + fail + ' 失败')
process.exitCode = fail ? 1 : 0
