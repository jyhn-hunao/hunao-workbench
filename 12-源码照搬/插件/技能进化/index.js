// 技能进化 · 采集器 —— DSH 引擎插件
//
// 为什么需要它：SKILL.md 只靠手写，真对话里踩过的坑回不去。宿主要判断「哪一轮值得复盘」，
// 就必须先看到每轮的 steps（用户说了什么、调了哪些工具、哪一步失败、有没有被纠正）。
//
// 挂载点：`session/event`（引擎每写一条会话事件都会广播，见 dsh-workspace-changes 的同一用法）。
// 只做三件事：累积 → 打分 → 够格落盘。**不调模型、不碰 ledger**：
//   - 落盘目录是 `技能进化/待复盘/`，收编与建议由 `工具/skill-evolution.mjs` 那一个写入口做
//   - 任何异常都吞掉并记一行日志，绝不阻断对话（采集失败不能影响用户干活）
//
// 打分口径（阈值 5，可在 技能进化/设置.json 改）：
//   textLengthScore 0/1/2（<400 / <1500 / ≥1500 字）
//   turnScore       0/1/2（<2 / <6 / ≥6 步）
//   toolCallScore   0/1/2/3（0 / 1-2 / 3-5 / ≥6 次）
//   toolDiversityScore 0/1/2（1 / 2 / ≥3 种工具）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'skill-evolution'

const DEFAULT_SETTINGS = { enabled: true, threshold: 5, maxSteps: 40, keepDays: 14 }
const CORRECTION_RE = /不对|错了|不是这个|别这样|不要这样|我说过|重来|你又|改一下|纠正|no,|wrong|instead/i
const DIRECTIVE_RE = /以后|每次|从现在起|必须|记住|一律|always|never|必须都/i
const MAX_TEXT = 600

function dshHome() {
  const fromEnv = process.env.DSH_HOME || process.env.DSH_CUSTOMER_HOME || ''
  if (fromEnv) return fromEnv
  // 兜底：插件装在 <DSH_HOME>/profiles/<profile>/node_modules/dsh-skill-evolution ⇒ 向上四级
  try { return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..') } catch { return '' }
}
function rootDir() { return path.join(dshHome(), '技能进化') }
function pendingDir() { return path.join(rootDir(), '待复盘') }

function readSettings() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(rootDir(), '设置.json'), 'utf8'))
    return {
      enabled: j.enabled !== false,
      threshold: Number.isFinite(j.threshold) ? Math.max(0, Math.min(12, j.threshold)) : DEFAULT_SETTINGS.threshold,
      maxSteps: Number.isFinite(j.maxSteps) ? Math.max(5, Math.min(200, j.maxSteps)) : DEFAULT_SETTINGS.maxSteps,
      keepDays: Number.isFinite(j.keepDays) ? Math.max(1, Math.min(365, j.keepDays)) : DEFAULT_SETTINGS.keepDays,
    }
  } catch { return { ...DEFAULT_SETTINGS } }
}

// ContentBlock[] → 纯文本（只取 text 块；图片/工具块不参与打分，免得虚高）
function textOf(message) {
  if (!message) return ''
  if (typeof message === 'string') return message
  const content = message.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const b of content) {
    if (b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
  }
  return parts.join('\n')
}
function sourceKind(message) {
  const s = message && message.source
  if (typeof s === 'string') return s
  if (s && typeof s === 'object' && typeof s.kind === 'string') return s.kind
  return 'user'
}
const nowIso = () => new Date().toISOString()
const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n) : t }

export function apply(ctx) {
  const dir = pendingDir()
  try { fs.mkdirSync(dir, { recursive: true }) } catch { /* 只读盘也能跑，settle 时会再建 */ }
  const buffers = new Map()
  const settled = new Set()
  const log = (m) => { try { if (ctx && ctx.logger && typeof ctx.logger.info === 'function') ctx.logger.info('[skill-evolution] ' + m) } catch { /* 日志失败不影响 */ } }

  try {
    ctx.on('session/event', (session, event) => {
      try { handle(session, event) } catch (e) { log('采集失败：' + clip((e && e.message) || e, 160)) }
    })
    log('已挂载 → ' + dir)
  } catch (e) {
    log('挂载失败（引擎事件契约变了？）：' + clip((e && e.message) || e, 160))
  }

  // 1. 新回合：开一个空 buffer（同一会话上一轮没收尾的直接丢掉，不串轮）
  function handle(session, event) {
    const sid = String((session && session.id) || '')
    const type = String((event && event.type) || '')
    const data = (event && event.data) || {}
    if (!sid) return
    if (type === 'turn/start') {
      buffers.set(sid, newBuf(sid, Number(data.turn) || 0))
      return
    }
    const b = buffers.get(sid)
    if (!b) return
    if (type === 'turn/end') {
      settle(sid, b, Number(data.turn) || b.turn)
      buffers.delete(sid)
      return
    }
    if (type === 'user/message') onUser(b, data)
    else if (type === 'assistant/message') onAssistant(b, data)
    else if (type === 'tool/call') onCall(b, data)
    else if (type === 'tool/result') onResult(b, data)
  }

  function newBuf(sid, turn) {
    return { sessionId: sid, turn, startedAt: nowIso(), title: '', steps: [], calls: 0, failures: 0, chars: 0, names: new Set() }
  }

  // 2. 三类 step：用户 / 助手 / 工具（工具按 callId 配对，result 回来才定 ok）
  function push(b, step) {
    if (b.steps.length >= 200) return null
    b.steps.push(step)
    return step
  }
  function onUser(b, msg) {
    const text = clip(textOf(msg), MAX_TEXT)
    if (!text) return
    const source = sourceKind(msg)
    const human = source === 'user' || source === 'human'
    b.chars += text.length
    const step = push(b, { index: b.steps.length + 1, kind: 'user', source: human ? 'human' : 'context', text, at: nowIso() })
    if (step && human && CORRECTION_RE.test(text)) { b.signals = b.signals || []; b.signals.push('correction'); b.correctedAt = step.index }
    if (step && human && DIRECTIVE_RE.test(text)) { b.signals = b.signals || []; b.signals.push('directive') }
  }
  function onAssistant(b, data) {
    const text = clip(textOf(data.message), MAX_TEXT)
    if (!text) return
    b.chars += text.length
    push(b, { index: b.steps.length + 1, kind: 'assistant', text, at: nowIso() })
  }
  function onCall(b, data) {
    const name = clip(data.name, 60)
    b.calls += 1
    b.names.add(name)
    const args = clip(String(data.arguments || '').replace(/\s+/g, ' '), 160)
    push(b, { index: b.steps.length + 1, kind: 'tool', name, callId: String(data.callId || ''), ok: null, args, text: '', at: nowIso() })
  }
  function onResult(b, data) {
    const msg = data.message || {}
    const callId = String(msg.toolCallId || '')
    const step = b.steps.find((s) => s.kind === 'tool' && s.callId === callId && s.ok === null)
    if (!step) return
    const ok = msg.isError !== true
    step.ok = ok
    step.text = clip(textOf(msg), 240)
    if (!ok) {
      b.failures += 1
      if (String(data.error && data.error.code || '')) step.error = clip(data.error.code, 60)
    }
  }

  // 3. 结算：打分 → 够格才落盘（阈值从 设置.json 读，改完下一轮就生效）
  function settle(sid, b, turn) {
    const st = readSettings()
    if (!st.enabled) return
    if (!b.steps.length) return
    const key = sid + ':' + turn
    if (settled.has(key)) return
    const score = scoreOf(b, st)
    if (score.score < st.threshold) return
    settled.add(key)
    const traj = buildTrajectory(sid, b, turn, score, st)
    try {
      fs.mkdirSync(dir, { recursive: true })
      const name = safe(sid).slice(0, 8) + '__' + turn + '__' + Date.now() + '.json'
      const file = path.join(dir, name)
      const tmp = file + '.tmp-' + process.pid
      fs.writeFileSync(tmp, JSON.stringify(traj, null, 2) + '\n', 'utf8')
      fs.renameSync(tmp, file)
      if (Math.random() < 0.08) sweep(st.keepDays)
    } catch (e) { log('落盘失败：' + clip((e && e.message) || e, 160)) }
  }

  function buildTrajectory(sid, b, turn, score, st) {
    const steps = b.steps.slice(0, st.maxSteps)
    const signals = cleanSignals([
      ...(b.signals || []),
      ...(b.failures ? ['tool-failure'] : []),
      ...(b.calls >= 4 && !b.failures ? ['procedure'] : []),
      ...(!b.failures && steps.some((s) => s.kind === 'assistant') ? ['success'] : []),
      ...(b.failures && b.names.size >= 2 ? ['approach-change'] : []),
    ])
    const annotations = []
    for (const s of steps) {
      if (s.kind === 'tool' && s.ok === false) annotations.push({ step: s.index, signal: 'tool-failure', note: (s.name || '工具') + (s.error ? ' · ' + s.error : '') + (s.text ? '：' + clip(s.text, 120) : '') })
      if (s.kind === 'user' && s.index === b.correctedAt) annotations.push({ step: s.index, signal: 'correction', note: clip(s.text, 160) })
    }
    return {
      sessionId: sid,
      sessionTitle: clip(b.title, 80),
      workspace: '',
      turn,
      startedAt: b.startedAt,
      endedAt: nowIso(),
      stats: { turns: 1, steps: steps.length, toolCalls: b.calls, toolFailures: b.failures, chars: b.chars, tools: [...b.names].slice(0, 12) },
      score,
      steps,
      signals,
      annotations: annotations.slice(0, 40),
      annotationCount: Math.min(annotations.length, 40),
      outcome: 'pending',
      createdAt: nowIso(),
    }
  }

  function scoreOf(b, st) {
    const steps = b.steps.length
    const d = b.names.size
    const textLengthScore = b.chars >= 1500 ? 2 : b.chars >= 400 ? 1 : 0
    const turnScore = steps >= 6 ? 2 : steps >= 2 ? 1 : 0
    const toolCallScore = b.calls >= 6 ? 3 : b.calls >= 3 ? 2 : b.calls >= 1 ? 1 : 0
    const toolDiversityScore = d >= 3 ? 2 : d === 2 ? 1 : 0
    return {
      score: textLengthScore + turnScore + toolCallScore + toolDiversityScore,
      threshold: st.threshold,
      textLengthScore, turnScore, toolCallScore, toolDiversityScore,
    }
  }

  // 4. 清老文件：待复盘只留 keepDays 内的（收编过的早被工具挪走了）
  function sweep(keepDays) {
    try {
      const cutoff = Date.now() - keepDays * 86400000
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.json')) continue
        const full = path.join(dir, f)
        try { if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full) } catch { /* 单个删不掉不影响 */ }
      }
    } catch { /* 目录读不到就跳过 */ }
  }
}

function cleanSignals(arr) {
  return [...new Set((arr || []).filter(Boolean))]
}
function safe(s) { return String(s || '').replace(/[^\w\-]/g, '_') }
