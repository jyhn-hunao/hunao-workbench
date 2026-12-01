#!/usr/bin/env node
/**
 * 技能进化 · 采集器自检 —— 用假 ctx + 假事件跑一遍，验证「够格的轮会被落盘、不够格的不落」
 *
 * 为什么要有它：插件只在真对话里跑，引擎事件契约一变就静默失效；这里用最小 mock 把它钉住。
 * 隔离：把 DSH_HOME 指到临时目录，不碰真实 技能进化/ 数据。
 *
 * 用法：node 12-源码照搬\插件\技能进化\selfcheck.mjs
 * @功能台 {"name":"技能进化采集自检","group":"记忆","freq":"低频","plain":"用假事件跑一遍采集器：够格的轮落盘、不够格的不落、坏事件不抛","why":"引擎升级后验证 session/event 契约没漂","label":"技能进化采集自检"}
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-evo-check-'))
process.env.DSH_HOME = path.join(tmp, '.dsh')
fs.mkdirSync(path.join(process.env.DSH_HOME, '技能进化'), { recursive: true })

const results = []
const ok = (name, pass, note) => results.push({ name, pass, note: note || '' })

const mod = await import(pathToFileURL(path.join(HERE, 'index.js')).href)
ok('导出 name', mod.name === 'skill-evolution', mod.name)
ok('导出 apply', typeof mod.apply === 'function')

// ---- 假引擎：一个只会转发事件的 ctx ----
const handlers = []
const logs = []
const ctx = {
  logger: { info: (m) => logs.push(String(m)) },
  on: (name, fn) => { if (name === 'session/event') handlers.push(fn) },
}
mod.apply(ctx)
ok('挂了 session/event', handlers.length === 1, String(handlers.length))
ok('启动日志有已挂载', logs.some((l) => l.includes('已挂载')), logs.join(' | '))

const session = { id: 'session-00000000-0000-0000-0000-000000000000' }
const emit = (type, data) => { for (const h of handlers) h(session, { type, data }) }

let seq = 0
const userText = '先读 §〇 再动代码，别每次都跳过前置检查；这次又错了，改一下'
const asstText = '好的，我先读 §〇，再按步骤动代码。'
const longToolOut = '结果：'.padEnd(30, 'x')

// ---- 第 1 轮：够格（文本长 + 多工具 + 一次失败 + 用户纠正）----
emit('turn/start', { turn: 11 })
emit('user/message', { content: [{ type: 'text', text: userText }], source: { kind: 'user' } })
for (let i = 0; i < 5; i++) {
  const callId = 'call-' + (++seq)
  emit('tool/call', { turn: 11, step: 1, callId, name: i % 2 ? 'Read' : 'Bash', arguments: '{"cmd":"ls"}' })
  emit('tool/result', { turn: 11, step: 1, message: { toolCallId: callId, isError: i === 2, content: [{ type: 'text', text: longToolOut }] } })
}
emit('assistant/message', { turn: 11, step: 2, message: { content: [{ type: 'text', text: asstText }] }, stream: [] })
emit('turn/end', { turn: 11, reason: { kind: 'done' } })
emit('turn/end', { turn: 11, reason: { kind: 'done' } })   // 重复 turn/end 只能写一次

// ---- 第 2 轮：不够格（一句话、无工具）----
emit('turn/start', { turn: 12 })
emit('user/message', { content: [{ type: 'text', text: '嗯' }], source: { kind: 'user' } })
emit('assistant/message', { turn: 12, step: 1, message: { content: [{ type: 'text', text: '好' }] }, stream: [] })
emit('turn/end', { turn: 12, reason: { kind: 'done' } })

// ---- 第 3 轮：坏事件不能抛 ----
emit('user/message', null)
emit('tool/result', { message: null })

const pending = path.join(process.env.DSH_HOME, '技能进化', '待复盘')
const files = fs.readdirSync(pending).filter((f) => f.endsWith('.json'))
ok('够格的轮落盘了', files.length === 1, 'files=' + files.length)
if (files.length === 1) {
  const t = JSON.parse(fs.readFileSync(path.join(pending, files[0]), 'utf8'))
  ok('轨迹有 steps', Array.isArray(t.steps) && t.steps.length > 0, 'steps=' + (t.steps && t.steps.length))
  ok('分数达到阈值', t.score && t.score.score >= t.score.threshold, JSON.stringify(t.score))
  ok('识别到 tool-failure', (t.signals || []).includes('tool-failure'), (t.signals || []).join(','))
  ok('识别到 correction', (t.signals || []).includes('correction'), (t.signals || []).join(','))
  ok('失败的工具有 ok=false', (t.steps || []).some((s) => s.kind === 'tool' && s.ok === false))
  ok('统计有工具数', t.stats && t.stats.toolCalls === 5, JSON.stringify(t.stats))
}
ok('坏事件没抛', true)

const failed = results.filter((r) => !r.pass)
for (const r of results) console.log((r.pass ? '✓ ' : '✗ ') + r.name + (r.note ? ' · ' + r.note : ''))
console.log(failed.length ? ('\n' + failed.length + ' 项没过') : '\n全部通过')
fs.rmSync(tmp, { recursive: true, force: true })
process.exit(failed.length ? 1 : 0)
