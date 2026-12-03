#!/usr/bin/env node
// @功能台 {"name":"任务总线","group":"memory","freq":"rare","plain":"壳 → 引擎的任务投递与等待：写收件箱、读状态、取消；日记/复盘/周记都走它，不再冒充用户 prompt。","why":"任务必须有类型、有完成语义；靠 marker 找 transcript 回合会在文案一改就失效。","label":"任务","timeout":960000}
// task-client.mjs —— 壳侧任务客户端（P1，2026-12-03）
//
// 协议在 @workbench/contracts/tasks.js；引擎侧执行在 插件\自动开口\tasks.js。
// 壳只做两件事：submit 写 任务\收件箱\<id>.json；wait 读 任务\状态\<id>.json。
// ⛔ 不读 transcript、不拼 prompt 标记、不判断回合。
//
// 用法：
//   node 工具\task-client.mjs submit --kind diary --session <id> --prompt-file <path> [--timeout 900]
//   node 工具\task-client.mjs wait <id> [--timeout 900] [--json]
//   node 工具\task-client.mjs run --kind review --session <id> --prompt-file <path> [--timeout 900]
//   node 工具\task-client.mjs status <id> | list | cancel <id>
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const C = require(path.join(HERE, '..', '共享', 'contracts', 'index.js'))

const argv = process.argv.slice(2)
const has = (f) => argv.includes(f)
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] ?? d) : d }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function inboxFile(id) { return path.join(C.paths.taskInbox(), id + '.json') }
function statusFile(id) { return path.join(C.paths.taskStatus(), id + '.json') }
function workingFile(id) { return path.join(C.paths.taskWorking(), id + '.json') }
function cancelFile(id) { return path.join(C.paths.taskCancel(), id + '.json') }

export function submit(input) {
  const task = C.tasks.makeTask(input)
  const v = C.tasks.validateTask(task)
  if (!v.ok) throw new Error('任务不合法：' + v.error)
  if (!C.json.write(inboxFile(task.id), task)) throw new Error('写收件箱失败：' + inboxFile(task.id))
  return task
}

export function status(id) {
  return C.json.read(statusFile(id), null)
}

export function list() {
  const out = []
  try {
    for (const f of fs.readdirSync(C.paths.taskStatus())) {
      if (!f.endsWith('.json')) continue
      const s = C.json.read(path.join(C.paths.taskStatus(), f), null)
      if (s) out.push(s)
    }
  } catch { /* 没有状态目录就是空 */ }
  try {
    for (const f of fs.readdirSync(C.paths.taskInbox())) {
      if (!f.endsWith('.json')) continue
      const t = C.json.read(path.join(C.paths.taskInbox(), f), null)
      if (t && !out.some((s) => s.id === t.id)) {
        out.push({ v: C.tasks.TASK_VERSION, id: t.id, kind: t.kind, sessionId: t.sessionId, title: t.title || '', state: 'queued', createdAt: t.createdAt })
      }
    }
  } catch { /* 没有收件箱就是空 */ }
  return out.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
}

export function cancel(id) {
  if (!id) throw new Error('cancel 需要 task id')
  return C.json.write(cancelFile(id), { id, at: new Date().toISOString() })
}

/** 等一个任务收口；只读状态文件，不猜回合 */
export async function wait(id, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : C.tasks.DEFAULT_TIMEOUT_MS
  const intervalMs = Number(opts.intervalMs) > 0 ? Number(opts.intervalMs) : 1000
  const started = Date.now()
  while (Date.now() - started <= timeoutMs) {
    const s = status(id)
    if (s && C.tasks.isTerminal(s.state)) {
      return Object.assign({ ok: s.state === 'done' }, s)
    }
    // 任务还没被引擎取走时，状态文件可能不存在；继续等，不提前判失败
    await sleep(intervalMs)
  }
  return { ok: false, id, state: 'timeout', error: '等待超过 ' + Math.round(timeoutMs / 1000) + ' 秒' }
}

export async function submitAndWait(input) {
  const task = submit(input)
  const timeoutMs = Number(input.timeoutMs) > 0 ? Number(input.timeoutMs) + 5000 : undefined
  const s = await wait(task.id, { timeoutMs })
  return Object.assign({ task }, s)
}

function readPrompt() {
  const file = val('--prompt-file', '')
  if (file) {
    const txt = C.json.readText(file)
    if (!txt) throw new Error('读不到 prompt 文件：' + file)
    return txt
  }
  const inline = val('--prompt', '')
  if (!inline) throw new Error('需要 --prompt-file 或 --prompt')
  return String(inline)
}

async function main() {
  const cmd = argv[0] || 'list'
  if (cmd === 'submit' || cmd === 'run') {
    const task = submit({
      kind: val('--kind', ''),
      sessionId: val('--session', ''),
      prompt: readPrompt(),
      title: val('--title', ''),
      timeoutMs: Number(val('--timeout', '900')) * 1000,
      payload: {},
    })
    if (cmd === 'submit') { console.log(JSON.stringify(task, null, 2)); return 0 }
    const s = await wait(task.id, { timeoutMs: task.timeoutMs })
    console.log(JSON.stringify(s, null, 2))
    return s.ok ? 0 : 1
  }
  if (cmd === 'wait') {
    const id = argv[1]
    if (!id) throw new Error('wait 需要 task id')
    const s = await wait(id, { timeoutMs: Number(val('--timeout', '900')) * 1000 })
    console.log(JSON.stringify(s, null, 2))
    return s.ok ? 0 : 1
  }
  if (cmd === 'status') {
    const s = status(argv[1])
    console.log(JSON.stringify(s, null, 2))
    return s ? 0 : 1
  }
  if (cmd === 'cancel') {
    const ok = cancel(argv[1])
    console.log(ok ? '✓ 已写取消标记' : '✗ 写取消标记失败')
    return ok ? 0 : 1
  }
  if (cmd === 'list') {
    console.log(JSON.stringify(list(), null, 2))
    return 0
  }
  throw new Error('未知命令：' + cmd)
}

if (import.meta.url === (process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '')) {
  main().then((code) => { process.exitCode = code }).catch((e) => {
    console.error('✗ ' + String((e && e.message) || e))
    process.exitCode = 2
  })
}

// 便于自检直接调用
export { inboxFile, statusFile, workingFile, cancelFile }
