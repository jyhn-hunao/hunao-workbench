'use strict'
// tasks.js —— 壳 → 引擎的任务协议 v1（2026-12-03）
//
// 边界：壳只写「收件箱」文件；引擎插件只写「状态」文件。
// 任务不冒充用户消息：引擎用 agent.followup + source.kind = task:<kind> 投递，
// 回合结束由插件按 messageId 收口，壳不再解析 transcript。
const crypto = require('node:crypto')

const TASK_VERSION = 1
const KINDS = Object.freeze(['diary', 'weekly', 'review', 'dispatch', 'receipt', 'channel'])
const TERMINAL = Object.freeze(['done', 'failed', 'cancelled', 'expired'])
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000

function nowIso() {
  return new Date().toISOString()
}

function clean(v) {
  return typeof v === 'string' && v.trim() ? v.trim() : ''
}

function makeTask(input) {
  const o = input || {}
  return {
    v: TASK_VERSION,
    id: clean(o.id) || 'task-' + crypto.randomUUID(),
    kind: clean(o.kind),
    sessionId: clean(o.sessionId),
    prompt: typeof o.prompt === 'string' ? o.prompt : '',
    title: clean(o.title),
    payload: o.payload && typeof o.payload === 'object' ? o.payload : {},
    timeoutMs: Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : DEFAULT_TIMEOUT_MS,
    createdAt: clean(o.createdAt) || nowIso(),
  }
}

function validateTask(t) {
  if (!t || typeof t !== 'object') return { ok: false, error: 'task 不是对象' }
  if (t.v !== TASK_VERSION) return { ok: false, error: '版本不是 ' + TASK_VERSION }
  if (!clean(t.id) || !/^[A-Za-z0-9_-]{8,80}$/.test(t.id)) return { ok: false, error: 'id 非法' }
  if (KINDS.indexOf(t.kind) < 0) return { ok: false, error: 'kind 非法：' + String(t.kind) }
  if (!clean(t.sessionId)) return { ok: false, error: 'sessionId 为空' }
  if (typeof t.prompt !== 'string' || !t.prompt.trim()) return { ok: false, error: 'prompt 为空' }
  if (!(Number(t.timeoutMs) > 0)) return { ok: false, error: 'timeoutMs 非法' }
  if (!clean(t.createdAt)) return { ok: false, error: 'createdAt 为空' }
  return { ok: true, error: '' }
}

function sourceKind(kind) {
  return 'task:' + clean(kind)
}

function kindOfSource(kind) {
  const m = /^task:([a-z-]+)$/.exec(clean(kind))
  return m ? m[1] : ''
}

function isTerminal(state) {
  return TERMINAL.indexOf(String(state || '')) >= 0
}

module.exports = {
  TASK_VERSION,
  KINDS,
  TERMINAL,
  DEFAULT_TIMEOUT_MS,
  nowIso,
  makeTask,
  validateTask,
  sourceKind,
  kindOfSource,
  isTerminal,
}
