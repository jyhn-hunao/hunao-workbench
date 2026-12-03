#!/usr/bin/env node
// 任务总线自检：不启动引擎，用假 ctx / 假 agent 走一遍
// 收件箱 → followup(source.kind=task:diary) → turn/end → 状态 done；再验真人让行与坏件。
// 用法：node 12-源码照搬\插件\自动开口\tasks-selfcheck.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const C = require(path.join(HERE, '..', '..', '共享', 'contracts', 'index.js'))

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-task-'))
const saved = {}
for (const k of ['DSH_HOME', 'DSH_SHELL_DIR', 'DSH_SHELL_DATA', 'WORKBENCH_MEMORY_ROOT', 'WORKBENCH_SHARED_DIR']) saved[k] = process.env[k]
process.env.DSH_HOME = path.join(tmp, 'engine', '.dsh')
process.env.DSH_SHELL_DIR = path.join(tmp, 'shell')
process.env.DSH_SHELL_DATA = path.join(tmp, 'shell', 'data')
process.env.WORKBENCH_MEMORY_ROOT = path.join(tmp, 'memory')
process.env.WORKBENCH_SHARED_DIR = path.join(HERE, '..', '..', '共享', 'contracts')

const { createTaskBus } = await import(pathToFileURL(path.join(HERE, 'tasks.js')).href)

const handlers = new Map()
const agent = {
  id: 'agent-1',
  status: 'idle',
  session: { id: 's1' },
  last: null,
  inbox: {
    nextTurn: [],
    nextStep: [],
    remove(id) { const i = this.nextTurn.findIndex((m) => m && m.id === id); if (i >= 0) this.nextTurn.splice(i, 1) },
    prepend() {},
  },
  followup(msg) { this.last = msg; this.inbox.nextTurn.push(msg); this.status = 'running' },
}
const ctx = {
  agents: { get: (id) => (id === 's1' ? agent : null) },
  on: (ev, cb) => handlers.set(ev, cb),
  effect: (fn) => {
    if (fn && fn.constructor && fn.constructor.name === 'GeneratorFunction') {
      const it = fn()
      it.next()
    }
  },
  logger: { warn() {} },
}
const bus = createTaskBus(ctx, {
  C,
  note: () => {},
  blocksText: (content) => (Array.isArray(content) ? content : []).filter((b) => b && b.type === 'text').map((b) => b.text).join('').trim(),
})

function put(task) {
  C.json.write(path.join(C.paths.taskInbox(), task.id + '.json'), task)
}
function statusOf(id) {
  return C.json.read(path.join(C.paths.taskStatus(), id + '.json'), null)
}
function resetAgent() {
  agent.status = 'idle'
  agent.last = null
  agent.inbox.nextTurn.length = 0
  agent.inbox.nextStep.length = 0
}
function fire(ev, arg1, arg2) {
  const fn = handlers.get(ev)
  if (!fn) throw new Error('没注册事件 ' + ev)
  return fn(arg1, arg2)
}

try {
  // 1. 正常一轮
  const t1 = C.tasks.makeTask({ kind: 'diary', sessionId: 's1', prompt: '写今天的日记', title: '2026-12-03' })
  put(t1)
  bus.poll()
  ok('任务被投递为 task:diary', () => agent.last && agent.last.source && agent.last.source.kind === 'task:diary')
  ok('状态先到 queued', () => statusOf(t1.id) && statusOf(t1.id).state === 'queued')
  ok('收件箱已移走 / 处理中在位', () => !fs.existsSync(path.join(C.paths.taskInbox(), t1.id + '.json')) && fs.existsSync(path.join(C.paths.taskWorking(), t1.id + '.json')))

  fire('session/event', agent.session, { type: 'user/message', data: { id: t1.id } })
  fire('session/event', agent.session, { type: 'step/start', data: { turn: 3 } })
  fire('session/event', agent.session, { type: 'assistant/message', data: { turn: 3, message: { role: 'assistant', content: [{ type: 'text', text: '今天写了边界。' }] } } })
  fire('session/event', agent.session, { type: 'turn/end', data: { turn: 3, reason: { kind: 'stop' } } })
  const s1 = statusOf(t1.id)
  ok('turn/end 后状态 done', () => s1 && s1.state === 'done')
  ok('正文按 messageId 收口', () => s1 && s1.text === '今天写了边界。')
  ok('处理中已清掉', () => !fs.existsSync(path.join(C.paths.taskWorking(), t1.id + '.json')))

  // 2. 真人在排队时说话 ⇒ 任务让行
  resetAgent()
  const t2 = C.tasks.makeTask({ kind: 'review', sessionId: 's1', prompt: '复盘' })
  put(t2)
  bus.poll()
  const other = { id: 'human-1' }
  agent.inbox.nextTurn.push(other)
  fire('agent/inbox/inserted', { agent, message: other })
  ok('真人插入后任务取消', () => statusOf(t2.id) && statusOf(t2.id).state === 'cancelled' && /human-input/.test(statusOf(t2.id).error))

  // 3. 坏件：非法 kind 进坏件区
  resetAgent()
  const bad = C.tasks.makeTask({ id: 'task-bad-kind-1', kind: 'diary', sessionId: 's1', prompt: 'x' })
  bad.kind = 'nope'
  put(bad)
  bus.poll()
  ok('非法任务标 failed', () => statusOf(bad.id) && statusOf(bad.id).state === 'failed')
  ok('非法任务移出收件箱', () => !fs.existsSync(path.join(C.paths.taskInbox(), bad.id + '.json')))
} finally {
  for (const k of Object.keys(saved)) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* 清理失败不影响结论 */ }
}

console.log('')
console.log((fail ? '✗' : '✓') + ' 任务总线自检：' + pass + ' 通过 / ' + fail + ' 失败')
process.exitCode = fail ? 1 : 0
