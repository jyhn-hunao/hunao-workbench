// 自动开口 —— DSH 引擎插件：她自己想说话时，往 agent 的 inbox 排一条「不是人说的」消息（2026-11-27）
//
// 2026-12-03：同一插件里加任务总线（tasks.js）——壳写 任务\收件箱，引擎用
//   agent.followup + source.kind=task:<kind> 投递，按 messageId 收口；日记/复盘不再走
//   session/prompt 冒充用户，也不再解 transcript。
//
// 为什么重做（2026-11-27）：旧做法是壳里 spawn `工具\speak.mjs`，走 HTTP `promptSession` 往独白会话
//   发一条 prompt 等她回。那条消息的 source.kind = 'user' —— 在引擎眼里就是「人说的话」：
//     · 会话历史被污染成「用户让 AI 说一句」（独白会话 152 条 user/message 全是这种）
//     · 抢的是人类输入通道的语义（人类说话时自动工作该让行，伪造的不会让）
//     · 独白会话没人格卡 / 没记忆注入 / 没关系与情绪卡，说出来不像她（只能手工摘 6 行人格）
//     · 靠 marker 字符串在事件流里定位，脆弱；60 秒等不到就 exit 1，劲儿不扣也不重试
//
// 官方范式（`@deepseek-ai/dsh-goal-round-driver` 与 `dsh-schedule` 都这么做）：
//   1. 排消息用 `agent.followup(message)`：独立开一个 turn，不打断正在跑的回合，不占人类输入
//   2. 消息带 `source.kind`（`MessageSourceMap` 是 merge-extensible，每个 producer 声明自己的 kind）——
//      这里用 'self-talk'，引擎与前端都能认出「这不是用户说的」
//   3. `agent/pre-step` 做竞态守卫（过期就 reject，并把同批其它消息放回去）
//   4. `agent/inbox/inserted` 监听竞争输入 → 真人说话了就撤掉自己那条（人类工作优先）
//   5. `session/event` 的 `turn/end` 收口，取本轮最后一段 assistant 文本
//
// 分工（引擎为基础、外壳为定制层）：
//   插件：攒劲儿判定 → 排消息 → 抓产出 → 归档 + 写 outbox（纯引擎机制，不碰外部通道）
//   外壳：轮询 outbox → 工具\channel-send.mjs 投递 → 失败记未送出（`main.js` 的 deliverSpeakOutbox）
//   工具：`speak.mjs` 只剩 查 / 手动开口 / 充值 / 清
//
// 数据（单一真源都在 外壳\data\pet\）：
//   设置.json    speak 段：on / delivery / wakeFrom / wakeTo / growPerHour / speakMin / speakCost / maxPerHour / minGapMin
//   劲儿.json    energy / lastAt / lastSpokeAt / hours
//   开口-状态.json  pending / lastAt / lastResult / lastText（重启后能接上，不会双开）
//   开口-立刻.json  {at} —— 手动开口信号，tick 读到就跳过判定排一次（读后即删）
//   开口-outbox.json {at,text,file} —— 给壳投递；壳发完删掉
//
// 失败绝不阻断对话：任何异常只记一行日志（DSH_HOME\logs\self-talk.jsonl），不抛。
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { createTaskBus } from './tasks.js'

export const name = 'self-talk'
export const inject = ['agents', 'sessions']

/** 自检时置 1：只算判定，不写状态、不发消息 */
const NO_SIDE_EFFECT = !!process.env.DSH_SELF_TALK_NO_SIDE_EFFECT

const PERSONA = '胡闹的大肥鱼'

// 共享契约包（2026-12-03）：路径 / JSON / 版本只此一份，插件不再自己拼 dshHome/shellData。
// 定位只做一次：env 优先；源码版与安装版各一条兜底，找不到就明确报错，不静默落到别的 home。
function sharedDir() {
  const fromEnv = String(process.env.WORKBENCH_SHARED_DIR || '').trim()
  if (fromEnv) return fromEnv
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(here, '..', '..', '共享', 'contracts'),
    path.resolve(here, '..', '..', '..', '..', '..', '..', '共享', 'contracts'),
  ]
  for (const p of candidates) {
    try { if (fs.existsSync(path.join(p, 'index.js'))) return p } catch { /* 继续找下一条 */ }
  }
  return candidates[0]
}
const C = createRequire(import.meta.url)(path.join(sharedDir(), 'index.js'))
function dshHome() { return C.paths.dshHome() }
function memRoot() { return C.paths.memoryRoot() }
function shellData() { return C.paths.shellData() }

const PET = path.join(shellData(), 'pet')
const SETTINGS = path.join(PET, '设置.json')
const ENERGY = path.join(PET, '劲儿.json')
const STATE = path.join(PET, '开口-状态.json')
const FORCE = path.join(PET, '开口-立刻.json')
const OUTBOX = path.join(PET, '开口-outbox.json')
const RECALLED = path.join(PET, '开口-想起.json')
const CUR_SCENE = path.join(shellData(), '当前场景.json')
const SPEAK_DIR = path.join(memRoot(), PERSONA, '开口')
const SPEAK_IDX = path.join(SPEAK_DIR, '_索引.md')

/** 默认参数（设置.json 的 speak 段可覆盖；这是「一天说几次」的唯一人话口径） */
const DEFAULTS = {
  on: true,
  delivery: 'channel',
  sessionId: '',
  wakeFrom: '08:30',
  wakeTo: '00:30',
  growPerHour: 24,     // 每小时攒 24 点：约 2.3 小时攒够一次，清醒时段一天 5~6 次
  speakMin: 55,
  speakCost: 55,
  maxPerHour: 2,
  minGapMin: 40,       // 两次之间至少隔 40 分钟，别刚说完又来
}

const TICK_MS = 60 * 1000
const STALE_MS = 10 * 60 * 1000   // 排了 10 分钟还没走完 ⇒ 当过期撤掉

// ---------- 小工具 ----------
function readText(file) { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }
const readJson = C.json.read
function writeJson(file, data) {
  if (NO_SIDE_EFFECT) return
  C.json.write(file, data)
}
function fileStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes())
}
function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}
function hourKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + d.getHours()
}
function nowMin(d = new Date()) { return d.getHours() * 60 + d.getMinutes() }

function parseHM(s, fb) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim())
  if (!m) return fb
  const v = Number(m[1]) * 60 + Number(m[2])
  return v >= 0 && v <= 24 * 60 ? v : fb
}

/** 安静地记一行（有 ctx.logger 就一并记，引擎日志里也能看到） */
function note(ctx, rec) {
  if (NO_SIDE_EFFECT) return
  try {
    const dir = path.join(dshHome(), 'logs')
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(path.join(dir, 'self-talk.jsonl'),
      JSON.stringify(Object.assign({ at: new Date().toISOString() }, rec)) + '\n', 'utf8')
  } catch { /* 日志写不进不影响开口 */ }
  try { if (ctx && ctx.logger && rec.level === 'warn') ctx.logger.warn('self-talk: ' + (rec.why || '')) } catch { /* 同左 */ }
}

// ---------- 设置与劲儿 ----------
function speakCfg() {
  const s = readJson(SETTINGS, {}) || {}
  const sp = (s && typeof s.speak === 'object' && s.speak) ? s.speak : {}
  const out = Object.assign({}, DEFAULTS)
  for (const k of Object.keys(DEFAULTS)) {
    if (sp[k] !== undefined && sp[k] !== null && sp[k] !== '') out[k] = sp[k]
  }
  out.on = out.on !== false
  out.delivery = String(out.delivery) === 'panel' ? 'panel' : 'channel'
  out.sessionId = String(out.sessionId || '')
  out.wakeFromMin = parseHM(out.wakeFrom, 8 * 60 + 30)
  out.wakeToMin = parseHM(out.wakeTo, 24 * 60 + 30)
  out.growPerHour = Math.max(0, Number(out.growPerHour) || DEFAULTS.growPerHour)
  out.speakMin = Math.max(1, Number(out.speakMin) || DEFAULTS.speakMin)
  out.speakCost = Math.max(1, Number(out.speakCost) || DEFAULTS.speakCost)
  out.maxPerHour = Math.max(1, Number(out.maxPerHour) || DEFAULTS.maxPerHour)
  out.minGapMin = Math.max(0, Number(out.minGapMin) || 0)
  return out
}

function readEnergy() {
  const st = readJson(ENERGY, { energy: 0, lastAt: 0, lastSpokeAt: 0, hours: {} })
  if (!st || typeof st !== 'object') return { energy: 0, lastAt: 0, lastSpokeAt: 0, hours: {} }
  if (st.hours == null || typeof st.hours !== 'object') st.hours = {}
  return st
}
function tickEnergy(cfg) {
  const st = readEnergy()
  const now = Date.now()
  const last = Number(st.lastAt) || now
  const grown = Math.max(0, (now - last) / 3600000) * cfg.growPerHour
  st.energy = Math.min(100, Math.max(0, Number(st.energy) || 0) + grown)
  st.lastAt = now
  writeJson(ENERGY, st)
  return st
}
function spendEnergy(cfg, delta, spoke) {
  const st = readEnergy()
  st.energy = Math.min(100, Math.max(0, Number(st.energy) || 0) + delta)
  if (spoke) {
    st.lastSpokeAt = Date.now()
    st.hours = st.hours || {}
    const hk = hourKey()
    st.hours[hk] = Number(st.hours[hk] || 0) + 1
    const keys = Object.keys(st.hours).sort().slice(-48)
    const keep = {}
    for (const k of keys) keep[k] = st.hours[k]
    st.hours = keep
  }
  writeJson(ENERGY, st)
  return st
}

/** 清醒时段（支持跨天：wakeTo 24:30 = 次日 00:30） */
function isAwake(cfg, min) {
  const from = cfg.wakeFromMin
  const to = cfg.wakeToMin
  if (to >= 24 * 60) return min >= from || min < (to - 24 * 60)
  if (from <= to) return min >= from && min < to
  return min >= from || min < to
}

function canSpeak(cfg, st, d = new Date()) {
  if (cfg.on === false) return { ok: false, why: '她主动开口是关的（设置 → 人格 → 她主动吗）' }
  if (!isAwake(cfg, nowMin(d))) return { ok: false, why: '没到清醒时段（' + cfg.wakeFrom + '–' + cfg.wakeTo + '）' }
  if (Number(st.energy) < cfg.speakMin) return { ok: false, why: '劲儿不够（' + Math.round(st.energy) + '/' + cfg.speakMin + '）' }
  const used = Number((st.hours || {})[hourKey(d)] || 0)
  if (used >= cfg.maxPerHour) return { ok: false, why: '这一小时已经开口 ' + used + '/' + cfg.maxPerHour + ' 次' }
  const gapMs = Number(st.lastSpokeAt) ? (Date.now() - Number(st.lastSpokeAt)) : Infinity
  if (gapMs < cfg.minGapMin * 60000) {
    return { ok: false, why: '刚说过，还差 ' + Math.round((cfg.minGapMin * 60000 - gapMs) / 60000) + ' 分钟' }
  }
  return { ok: true, why: '可以（劲儿 ' + Math.round(st.energy) + '，本小时 ' + used + '/' + cfg.maxPerHour + '）' }
}

// ---------- 忽然想起（记忆代谢，2026-11-27） ----------
// 为什么：开口素材原来只有「待办 / 今天聊过 / 今天刷到」——她主动说的每句都关于今天。
// 这里按牢固度挑一条「快忘还没忘」的旧事（R 在冻结线与 0.9 之间、至少 14 天没被提起），
// 只在人格/生活两个场景里挑（不把干活的坑说出来）；7 天内不重复；想起来一次记 good（S 变长）。
const OLD_MIN_DAYS = 14
const OLD_REPEAT_MS = 7 * 86400000
// 只挑「有话说」的类型；通道对话的标题是时间戳，念出来不像回忆
const OLD_KINDS = new Set(['日记', '记忆', '决策', '坑', '定论'])

let DECAY_CORE = null
let DECAY_TRIED = false
function decayOf() {
  if (DECAY_TRIED) return DECAY_CORE
  DECAY_TRIED = true
  try {
    DECAY_CORE = createRequire(import.meta.url)(path.join(shellData(), '..', 'memory-metabolism.js'))
  } catch { DECAY_CORE = null }
  return DECAY_CORE
}

function recalledMap() {
  try {
    const j = JSON.parse(fs.readFileSync(RECALLED, 'utf8'))
    return (j && j.items) || {}
  } catch { return {} }
}

function rememberRecalled(id) {
  if (NO_SIDE_EFFECT) return
  try {
    const now = Date.now()
    const items = recalledMap()
    const cut = now - 60 * 86400000
    Object.keys(items).forEach((k) => { if (!(Number(items[k]) >= cut)) delete items[k] })
    items[id] = now
    fs.mkdirSync(PET, { recursive: true })
    fs.writeFileSync(RECALLED, JSON.stringify({ version: 1, items: items }, null, 2) + '\n', 'utf8')
  } catch { /* 记不住这次挑选不影响开口 */ }
}

/** 挑一条旧事：返回 { title, ageDays, scene } 或 null（预演模式只挑不复习） */
function oldMemoryOf() {
  const d = decayOf()
  if (!d) return null
  let st = null
  try { st = d.loadState() } catch { return null }
  if (!st || String(st.settings.mode) === 'off') return null
  const now = Date.now()
  const skip = recalledMap()
  const rows = []
  d.scan().forEach((m) => {
    if (m.profile !== 'persona' && m.profile !== 'life') return
    if (!OLD_KINDS.has(m.kind)) return
    const u = d.decorate(m, st, now, 0)
    if (u.exempt || u.frozen) return
    if (u.ageDays < OLD_MIN_DAYS) return
    if (u.R < Number(st.settings.freezeBelow) || u.R > 0.9) return
    const last = Number(skip[u.id] || 0)
    if (last && now - last < OLD_REPEAT_MS) return
    rows.push({ meta: m, unit: u })
  })
  if (!rows.length) return null
  rows.sort((a, b) => b.unit.R - a.unit.R)
  const pick = rows[Math.floor(Math.random() * Math.min(10, rows.length))]
  if (!NO_SIDE_EFFECT) {
    try { if (d.review(pick.meta, 'good').ok) rememberRecalled(pick.unit.id) } catch { /* 复习失败也照样说 */ }
  }
  return { title: pick.unit.title, ageDays: pick.unit.ageDays, scene: pick.unit.scene }
}

// ---------- 素材 ----------
/** 素材只取最相关的 5 行内：这条 prompt 会留在会话历史里，越短越不碍眼 */
function collectMaterial(personaMem) {
  const today = fileStamp().slice(0, 10)
  const clip = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 70)
  const rows = []
  // 1. 忽然想起：旧事优先，它是「她会想起」的唯一来源
  const old = oldMemoryOf()
  if (old) rows.push('## 忽然想起', '- ' + clip(old.title) + '（' + old.ageDays + ' 天前 · ' + old.scene + '）')
  const todo = readText(path.join(personaMem, '_待办.md')).split(/\r?\n/)
    .filter((l) => /^- \[ \]/.test(l.trim())).slice(0, 2).map(clip)
  if (todo.length) rows.push('## 还没办', todo.join('\n'))
  const pick = (file, label, n) => {
    const lines = readText(file).split(/\r?\n/).filter((l) => l.startsWith('- ') && l.includes(today)).slice(-n).map(clip)
    if (lines.length) rows.push('## ' + label, lines.join('\n'))
  }
  pick(path.join(personaMem, '对话', '_索引.md'), '今天聊过', 2)
  pick(path.join(memRoot(), '生活', '内容', '_索引.md'), '今天刷到', 1)
  return rows.join('\n')
}

/** 口吻与长度也吃人格卡：styleGuard 是唯一长度真源，这里不另写一套 50 字 */
function personaGuard() {
  const j = readJson(SETTINGS, null)
  const g = (j && j.persona && j.persona.styleGuard) || {}
  return {
    maxChars: Number(g.maxChars) > 0 ? Number(g.maxChars) : 60,
    maxSentences: Number(g.maxSentences) > 0 ? Number(g.maxSentences) : 2
  }
}

/** 提示词：不是「系统任务」，是「你自己想说话了」；不想说允许只回「不说了」 */
function renderPrompt(material) {
  const guard = personaGuard()
  const lines = [
    '<self_talk>',
    '这会儿没人找你。是你自己想说话。',
    '',
    '不是回答谁，也不是汇报工作 —— 就是忽然想到点什么，想说给主人听。',
    ''
  ]
  if (material) lines.push('你手边这些（能提就提，不提也行）：', material, '')
  lines.push(
    '1. 第一人称，像随口想到就说，不带「收到」「好的」「我来」这种应答腔。',
    '2. ' + guard.maxSentences + ' 句以内，最多 ' + guard.maxChars + ' 字。用你平时说话的样子。',
    '3. 真没什么想说的，就只回三个字：不说了。',
    '',
    '直接说，不要标题、不要解释、不要复述这些要求。',
    '</self_talk>'
  )
  return lines.join('\n')
}

/** 归档一句（一件一件事：一个文件一条，索引一行） */
function archiveSay(text) {
  if (NO_SIDE_EFFECT) return ''
  const ts = fileStamp()
  const file = path.join(SPEAK_DIR, ts + '.md')
  fs.mkdirSync(SPEAK_DIR, { recursive: true })
  fs.writeFileSync(file, ('---\nat: ' + stamp() + '\n---\n\n' + text + '\n').replace(/\n/g, '\r\n'), 'utf8')
  if (!fs.existsSync(SPEAK_IDX)) fs.writeFileSync(SPEAK_IDX, '# 开口索引\r\n\r\n> 一行一条：时间 · 首行。只追加。\r\n\r\n', 'utf8')
  const head = String(text || '').replace(/\s+/g, ' ').trim()
  const line = '- ' + stamp() + ' · ' + (head.length > 60 ? head.slice(0, 60) + '…' : head)
  const cur = readText(SPEAK_IDX)
  if (!cur.includes(line)) fs.writeFileSync(SPEAK_IDX, cur.replace(/\s*$/, '\r\n') + line + '\r\n', 'utf8')
  return file
}

/** 取一条 assistant 消息里的正文（只要 text 块，推理与工具调用不算） */
function blocksText(content) {
  let out = ''
  for (const b of (Array.isArray(content) ? content : [])) {
    if (b && b.type === 'text' && typeof b.text === 'string') out += b.text
  }
  return out.trim()
}

// ---------- 插件主体 ----------
export function apply(ctx) {
  // 未说出口 / 说了的两种收尾
  let pending = null   // { id, at, phase, turn, texts }

  function readState() { return readJson(STATE, {}) || {} }
  function writeState(patch) {
    const cur = readState()
    writeJson(STATE, Object.assign(cur, patch, { at: new Date().toISOString() }))
  }

  /** 主会话：设置里显式写的优先；否则跟当前工位 —— 路由角色那种独立会话不往那儿开口 */
  function mainSessionId(cfg) {
    if (cfg && cfg.sessionId) return cfg.sessionId
    const cur = readJson(CUR_SCENE, {}) || {}
    // 比的是面板 id（当前场景.json 里 sceneId 是场景、panel 才是面板）。历史上面板 id 写成 cd-ai-home；
    // 该面板 2026-11-27 已下线，这条判据成了恒假的兜底，保留是为了将来若再出现路由面板不改代码。
    if (String(cur.panel || '') === 'cd-ai-home') return ''
    return String(cur.sessionId || '')
  }

  function rollback(why) {
    if (!pending) return
    const cfg = speakCfg()
    // 排消息时已扣劲儿；没说出来就还回去（不记 lastSpokeAt —— 她没说过话）
    spendEnergy(cfg, Number(pending.cost) || 0, false)
    note(ctx, { level: 'info', kind: 'rollback', why: why || '', id: pending.id })
    pending = null
    writeState({ pending: null, lastResult: 'rollback:' + (why || '') })
  }

  /** 真人有话说 ⇒ 让行：只在自己那条还排着（queued）时撤，已经在说就不打断 */
  function yieldTo(agent, other) {
    if (!pending || pending.phase !== 'queued') return
    if (other && other.id === pending.id) return
    try { agent.inbox.remove(pending.id) } catch { /* 已被领取就撤不掉，也就算了 */ }
    rollback('human-input')
    note(ctx, { level: 'info', kind: 'yield', why: '有人说话了，这条让行' })
  }

  function openMouth(agent, cfg, reason) {
    const st = tickEnergy(cfg)
    const gate = reason === 'force' ? { ok: true, why: '手动' } : canSpeak(cfg, st)
    if (!gate.ok) return { ok: false, why: gate.why }

    const prompt = renderPrompt(collectMaterial(path.join(memRoot(), PERSONA)))
    const now = Date.now()
    const message = Object.freeze({
      id: randomUUID(),
      role: 'user',
      content: Object.freeze([Object.freeze({ type: 'text', text: prompt })]),
      source: Object.freeze({ kind: 'self-talk', at: now, scene: PERSONA }),
    })

    try {
      agent.followup(message)
    } catch (e) {
      note(ctx, { level: 'warn', kind: 'queue-failed', why: String((e && e.message) || e) })
      return { ok: false, why: '排队失败：' + String((e && e.message) || e) }
    }

    // 先预留劲儿（只扣分，不记 spoke —— 还没说出口）；说出来才记 spoke，被撤/过期就还回去
    spendEnergy(cfg, -cfg.speakCost, false)
    pending = { id: message.id, at: now, phase: 'queued', turn: 0, texts: [], cost: cfg.speakCost }
    writeState({ pending: { id: message.id, at: now, phase: 'queued' }, lastResult: 'queued:' + gate.why })
    note(ctx, { level: 'info', kind: 'queue', id: message.id, why: gate.why + ' / ' + reason })
    return { ok: true, why: gate.why }
  }

  function settle(reason) {
    if (!pending) return
    const cfg = speakCfg()
    const body = (pending.texts || []).slice().reverse().find((t) => t) || ''
    const aborted = !!(reason && (reason.kind === 'aborted' || reason.kind === 'max-tokens'))
    const quiet = !body || /^不说了[。！]?$/.test(body.replace(/[\s「」“”]/g, ''))

    if (aborted) { rollback('aborted:' + (reason && reason.kind)); return }
    if (quiet) {
      // 她选择不说：劲儿还回去，但记 lastSpokeAt 走冷却，免得每分钟又问一次
      spendEnergy(cfg, Number(pending.cost) || 0, true)
      pending = null
      writeState({ pending: null, lastResult: 'quiet' })
      note(ctx, { level: 'info', kind: 'quiet', why: '她说不想说' })
      return
    }

    let file = ''
    try { file = archiveSay(body) } catch (e) {
      // 归档写不了就别投递：说过的话不能凭空消失，也不重复
      note(ctx, { level: 'warn', kind: 'archive-failed', why: String((e && e.message) || e) })
      rollback('archive-failed')
      return
    }
    spendEnergy(cfg, 0, true)   // 真的说出口了，补记 lastSpokeAt / 本小时计数
    const deliver = cfg.delivery !== 'panel'
    if (deliver) writeJson(OUTBOX, { at: new Date().toISOString(), text: body, file: file })
    pending = null
    writeState({ pending: null, lastResult: (deliver ? 'deliver' : 'panel'), lastText: body })
    note(ctx, { level: 'info', kind: 'spoke', chars: body.length, file: file, deliver: deliver })
  }

  /** 一分钟一拍：安静、没在说、劲儿够了就排一条 */
  function tick() {
    resumeOnce()
    let cfg
    try { cfg = speakCfg() } catch (e) { note(ctx, { level: 'warn', kind: 'cfg-failed', why: String(e && e.message) }); return }
    if (!cfg.on) return

    const sid = mainSessionId(cfg)
    if (!sid) return
    let agent
    try { agent = ctx.agents.get(sid) } catch { return }
    if (!agent || agent.status !== 'idle') return

    // 已经在等她说完
    if (pending) {
      if (Date.now() - pending.at > STALE_MS) {
        try { agent.inbox.remove(pending.id) } catch { /* 已走完就走完了 */ }
        rollback('stale')
      }
      return
    }

    // 手动信号优先（用户自己点「现在说一句」）
    let force = false
    try {
      if (fs.existsSync(FORCE)) {
        force = true
        if (!NO_SIDE_EFFECT) fs.rmSync(FORCE, { force: true })
      }
    } catch { /* 删不掉就下次再说 */ }

    try { openMouth(agent, cfg, force ? 'force' : 'tick') } catch (e) {
      note(ctx, { level: 'warn', kind: 'tick-failed', why: String((e && e.message) || e) })
    }
  }

  // 1. 定时器（卸载时自动清）
  ctx.effect(() => {
    const timer = setInterval(tick, TICK_MS)
    // 起来先补一拍：别等到下一分钟
    setTimeout(tick, 8000)
    return () => { clearInterval(timer) }
  })

  // 2. 事件
  ctx.effect(function* () {
    // 她自己被释放了就清账
    ctx.on('agent/disposed', ({ agent }) => {
      if (pending) { pending = null; writeState({ pending: null, lastResult: 'disposed' }) }
    })

    // 有人往 nextTurn 里塞了非自己的消息 ⇒ 让行（人类工作优先）
    ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      if (!pending) return
      if (message.id === pending.id) return
      if (!agent.inbox.nextTurn.some((c) => c.id === message.id)) return
      yieldTo(agent, message)
    })

    // 抓这条消息走完的一轮
    ctx.on('session/event', (session, event) => {
      if (!pending) return
      try {
        const agent = ctx.agents.get(session.id)
        if (!agent || agent.session !== session) return
        const data = event.data || {}
        switch (event.type) {
          case 'user/message':
            if (data.id === pending.id) pending.phase = 'admitted'
            return
          case 'step/start':
            if (pending.phase === 'admitted' && data.turn !== undefined) pending.turn = Number(data.turn)
            return
          case 'assistant/message': {
            if (pending.phase !== 'admitted' && pending.phase !== 'claimed') return
            const t = blocksText((data.message || data).content)
            if (t) pending.texts.push(t)
            return
          }
          case 'turn/end':
            if (pending.phase !== 'admitted' && pending.phase !== 'claimed') return
            settle(data.reason || {})
            return
          default: return
        }
      } catch (e) {
        note(ctx, { level: 'warn', kind: 'event-failed', why: String((e && e.message) || e) })
      }
    })

    // 守卫：过期就拒，并把同批别的消息放回去（照 goal-round-driver 的 restoreOtherClaimed）
    ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
      if (!pending) return next()
      const mine = (messages || []).find((m) => m && m.id === pending.id)
      if (!mine) return next()
      if (Date.now() - pending.at > STALE_MS) {
        for (const m of (messages || []).filter((x) => x.id !== pending.id).toReversed()) {
          if (agent.inbox.nextStep.some((c) => c.id === m.id) || agent.inbox.nextTurn.some((c) => c.id === m.id)) continue
          try { agent.inbox.prepend('next-step', m) } catch { /* 放不回去就算了 */ }
        }
        const cost = Number(pending.cost) || 0
        pending = null
        note(ctx, { level: 'info', kind: 'stale-reject', why: '排队超时' })
        spendEnergy(speakCfg(), cost, false)   // 过期没说出口：劲儿还回去
        writeState({ pending: null, lastResult: 'stale' })
        return { kind: 'reject' }
      }
      pending.phase = 'claimed'
      return next()
    })
  })

  // 3. 重启接上：pending 还排着就继续等；已经不在 inbox 就当丢了（放到首拍做，那时 agent 才建好）
  let resumed = false
  function resumeOnce() {
    if (resumed) return
    resumed = true
    try {
      const st = readState()
      if (st && st.pending && st.pending.id) {
        const cfg = speakCfg()
        const sid = mainSessionId(cfg)
        const agent = sid ? ctx.agents.get(sid) : undefined
        if (agent && agent.inbox.nextTurn.some((m) => m.id === st.pending.id)) {
          pending = { id: st.pending.id, at: Number(st.pending.at) || Date.now(), phase: 'queued', turn: 0, texts: [], cost: cfg.speakCost }
          note(ctx, { level: 'info', kind: 'resumed', id: st.pending.id })
        } else {
          writeState({ pending: null, lastResult: 'lost-on-restart' })
        }
      }
    } catch { /* 接不上就从头来 */ }
  }

  note(ctx, { level: 'info', kind: 'mounted', why: '自动开口已挂载（引擎侧，source.kind=self-talk）' })

  // 4. 任务总线（P1）：壳写 任务\收件箱，引擎用 agent.followup + source.kind=task:<kind> 投递，
  //    回合结束由 tasks.js 按 messageId 收口。和「她想说话」共用同一个 agent，但队列分开。
  createTaskBus(ctx, { C, note, blocksText })
}

/** 自检用：不经过引擎，直接验证判定与文案（selfcheck.mjs 只读这些） */
export const _test = { DEFAULTS, speakCfg, readEnergy, tickEnergy, spendEnergy, isAwake, canSpeak, collectMaterial, renderPrompt, blocksText }
