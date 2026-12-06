#!/usr/bin/env node
// @功能台 {"name":"她主动开口","group":"社交","freq":"daily","plain":"查她的劲儿攒到哪、能不能开口、上一次说的什么；手动「现在说一句」只是给引擎插件递个信号，真正的排消息与建档由 插件\\自动开口 做。","why":"她要像个独立虚拟人，不能只在你问的时候才说话；机制必须在引擎侧（source.kind=self-talk），壳里发 prompt 那套是伪造用户输入，已废弃。","label":"看劲儿/开口","timeout":660000,"args":["查"],"okCodes":[1]}
// speak.mjs —— 「胡闹的大肥鱼」的劲儿账面与手动开口（2026-11-27 重做）
//
// 旧做法（2026-11-25 ~ 11-27，已废弃）：这里 spawn 一个 prompt 发进独白会话等她回 ——
//   那条消息在引擎眼里是「用户说的话」，会话历史被污染，独白会话又没人格卡/记忆/关系卡。
//   现在机制搬到引擎插件 `插件\自动开口`（name=self-talk）：她自己 idle 时用 agent.followup
//   排一条 source.kind='self-talk' 的消息，pre-step 守卫，turn/end 收口，写 outbox 交壳投递。
//
// 这个工具只做四件事：
//   查       看劲儿、时段、能不能开口、上一次结果（读的是插件写的同一份账）
//   说       手动让她现在说一句 = 写 开口-立刻.json 递信号（插件 60 秒内接手）；--dry 只看判定
//   充值     调劲儿（调试 / 想让她现在说）
//   清       清空劲儿与开口记录
//
// 退出码：0 成功 · 1 没到时候（劲儿不够/时段不对/本小时说满/插件事没接手）· 2 参数或前置不成立
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import { port } from './machine-config.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const SHELL = path.join(ROOT, '外壳')
const PERSONA = '胡闹的大肥鱼'
const DATA_DIR = path.join(process.env.DSH_SHELL_DATA || path.join(SHELL, 'data'), 'pet')
const ENERGY_FILE = path.join(DATA_DIR, '劲儿.json')
const SETTINGS_FILE = path.join(DATA_DIR, '设置.json')
const STATE_FILE = path.join(DATA_DIR, '开口-状态.json')
const FORCE_FILE = path.join(DATA_DIR, '开口-立刻.json')
const OUTBOX_FILE = path.join(DATA_DIR, '开口-outbox.json')

/** 与 插件\自动开口\index.js 的 DEFAULTS 保持一致（设置.json 的 speak 段可覆盖） */
const DEFAULTS = {
  on: true,
  delivery: 'channel',
  wakeFrom: '08:30',
  wakeTo: '00:30',
  growPerHour: 24,
  speakMin: 55,
  speakCost: 55,
  maxPerHour: 2,
  minGapMin: 40,
}

const argv = process.argv.slice(2)
const cmd = String(argv[0] || '')
const has = (k) => argv.includes(k)
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] || d) : d }
const say = (s) => console.log(s)

function readText(file) { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }
function readJson(file, fb) { try { return JSON.parse(readText(file)) } catch { return fb } }
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, file)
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
  return v >= 0 && v <= 1440 ? v : fb
}

// 1. 配置（与插件同一份 设置.json 的 speak 段）
function speakCfg() {
  const s = readJson(SETTINGS_FILE, {}) || {}
  const sp = (s && typeof s.speak === 'object' && s.speak) ? s.speak : {}
  const out = Object.assign({}, DEFAULTS)
  for (const k of Object.keys(DEFAULTS)) {
    if (sp[k] !== undefined && sp[k] !== null && sp[k] !== '') out[k] = sp[k]
  }
  out.on = out.on !== false
  out.delivery = String(out.delivery) === 'panel' ? 'panel' : 'channel'
  out.wakeFromMin = parseHM(out.wakeFrom, 8 * 60 + 30)
  out.wakeToMin = parseHM(out.wakeTo, 24 * 60 + 30)
  out.growPerHour = Math.max(0, Number(out.growPerHour) || DEFAULTS.growPerHour)
  out.speakMin = Math.max(1, Number(out.speakMin) || DEFAULTS.speakMin)
  out.speakCost = Math.max(1, Number(out.speakCost) || DEFAULTS.speakCost)
  out.maxPerHour = Math.max(1, Number(out.maxPerHour) || DEFAULTS.maxPerHour)
  out.minGapMin = Math.max(0, Number(out.minGapMin) || 0)
  return out
}

// 2. 劲儿账：读 → 按时间补长 → 写回
function tickEnergy() {
  const cfg = speakCfg()
  const st = readJson(ENERGY_FILE, { energy: 0, lastAt: 0, lastSpokeAt: 0, hours: {} })
  if (!st || typeof st !== 'object') return { energy: 0, lastAt: Date.now(), lastSpokeAt: 0, hours: {} }
  if (st.hours == null || typeof st.hours !== 'object') st.hours = {}
  const now = Date.now()
  const last = Number(st.lastAt) || now
  st.energy = Math.min(100, Math.max(0, Number(st.energy) || 0) + Math.max(0, (now - last) / 3600000) * cfg.growPerHour)
  st.lastAt = now
  writeJson(ENERGY_FILE, st)
  return st
}

function isAwake(cfg, min) {
  const from = cfg.wakeFromMin
  const to = cfg.wakeToMin
  if (to >= 24 * 60) return min >= from || min < (to - 24 * 60)
  if (from <= to) return min >= from && min < to
  return min >= from || min < to
}

function canSpeak(cfg, st) {
  if (!cfg.on) return { ok: false, reason: '她主动开口是关的（设置 → 人格 → 她主动吗）' }
  if (!isAwake(cfg, nowMin())) return { ok: false, reason: '没到清醒时段（' + cfg.wakeFrom + '–' + cfg.wakeTo + '），她在睡' }
  if (Number(st.energy) < cfg.speakMin) return { ok: false, reason: '劲儿不够（' + Math.round(st.energy) + '/' + cfg.speakMin + '）' }
  const used = Number((st.hours || {})[hourKey()] || 0)
  if (used >= cfg.maxPerHour) return { ok: false, reason: '这一小时已经开口 ' + used + '/' + cfg.maxPerHour + ' 次' }
  const gap = Number(st.lastSpokeAt) ? Date.now() - Number(st.lastSpokeAt) : Infinity
  if (gap < cfg.minGapMin * 60000) return { ok: false, reason: '刚说过，还差 ' + Math.round((cfg.minGapMin * 60000 - gap) / 60000) + ' 分钟' }
  return { ok: true, reason: '可以开口（劲儿 ' + Math.round(st.energy) + '，本小时 ' + used + '/' + cfg.maxPerHour + '）' }
}

// 3. 查
function cmdQuery() {
  const cfg = speakCfg()
  const st = tickEnergy()
  const state = readJson(STATE_FILE, {}) || {}
  const outbox = readJson(OUTBOX_FILE, null)
  say('机制：引擎插件 self-talk（她自己 idle 时往 inbox 排一条 source.kind=self-talk 的消息，不是伪造用户输入）');
  say('去向：' + (cfg.delivery === 'channel' ? '社交通道优先（微信 → QQ → 飞书 → 其它）' : '只留工作台（面板上能看到，不发通道）'))
  say('劲儿：' + Math.round(Number(st.energy)) + ' / 100（每小时 +' + cfg.growPerHour + '，开口一次扣 ' + cfg.speakCost + '）');
  say('时段：' + (isAwake(cfg, nowMin()) ? '清醒（' + cfg.wakeFrom + '–' + cfg.wakeTo + '），可以开口' : '在睡（' + cfg.wakeFrom + '–' + cfg.wakeTo + '），这会儿不开口'))
  say('上次开口：' + (st.lastSpokeAt ? stamp(new Date(Number(st.lastSpokeAt))) : '还没主动说过'))
  const last = String(state.lastResult || '')
  const pendingLine = state.pending
    ? (state.pending.phase === 'queued' ? '排着一条，等她开始' : '正在说')
    : (last ? (last.startsWith('queued:') ? '上次排了一条（' + last.slice(7) + '）' : last) : '还没跑过')
  say('插件状态：' + pendingLine)
  if (state.lastText) say('上次说的：' + String(state.lastText).slice(0, 60))
  if (outbox && outbox.text) say('⚠ 有一条还没投递出去（壳没接手）：' + String(outbox.text).slice(0, 40) + ' —— 重启整壳后会自动发')
  const gate = canSpeak(cfg, st)
  say((gate.ok ? '✓ ' : '✗ ') + gate.reason)
  if (!gate.ok && Number(st.energy) < cfg.speakMin) {
    say('  还差 ' + Math.round(cfg.speakMin - Number(st.energy)) + ' 点，约 ' + ((cfg.speakMin - Number(st.energy)) / cfg.growPerHour).toFixed(1) + ' 小时攒够。想现在说：加 --劲 或 手动「说」')
  }
  return gate.ok ? 0 : 1
}

async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }

/** 引擎在不在（主动开口是引擎侧插件，引擎没跑就排不了） */
function engineAlive(ms = 1500) {
  return new Promise((resolve) => {
    let done = false
    const finish = (v) => { if (done) return; done = true; try { sock.destroy() } catch { /* 已经断了 */ } resolve(v) }
    const sock = net.connect(port('dsh'), '127.0.0.1')
    sock.setTimeout(ms)
    sock.once('connect', () => finish(true))
    sock.once('timeout', () => finish(false))
    sock.once('error', () => finish(false))
  })
}

// 4. 说：递信号，插件接手；等他确认排上、说完、投出去
async function cmdSay() {
  const dry = has('--dry')
  const timeoutSec = Number(val('--timeout', '90')) || 90
  const cfg = speakCfg()
  const st = tickEnergy()
  const gate = canSpeak(cfg, st)

  if (dry) {
    say('--dry：不递信号、不动劲儿。' + (gate.ok ? '现在可以开口' : '现在还不能：' + gate.reason))
    return gate.ok ? 0 : 1
  }

  // 手动「说」不看劲儿（用户自己点的），但仍尊重「关掉」与睡眠时段
  if (!cfg.on) { say('✗ ' + gate.reason); return 1 }

  if (!(await engineAlive())) {
    say('✗ 引擎没在跑（端口 ' + port('dsh') + ' 不通）：主动开口是引擎侧插件，引擎不在就排不了。先双击 12-源码照搬\\启动.vbs（⛔ 别在壳外单独起引擎）');
    return 2
  }

  const before = String((readJson(STATE_FILE, {}) || {}).lastResult || '')
  writeJson(FORCE_FILE, { at: Date.now(), by: 'cli' })
  say('✓ 已递信号：插件最多 60 秒内接手（她自己 idle 时才排，忙的时候等一会儿）')

  const started = Date.now()
  let sawQueue = false
  let saidMaybe = false
  const takeoverMs = 35 * 1000
  while (true) {
    const state = readJson(STATE_FILE, {}) || {}
    if (state.pending && !sawQueue) { sawQueue = true; say('· 已排上，等她说（' + String(state.lastResult || '') + '）') }
    if (!state.pending && String(state.lastResult || '') !== before) {
      if (String(state.lastResult) === 'quiet') { say('· 她说「不说了」（这次不扣劲儿，只是没说出来）'); return 0 }
      if (String(state.lastResult).startsWith('rollback') || String(state.lastResult) === 'stale') {
        say('✗ 没说出来：' + String(state.lastResult) + '（劲儿已还回去，下轮再试）'); return 1
      }
      if (state.lastText) {
        say('✓ 她开口了（' + String(state.lastText).length + ' 字）：' + String(state.lastText).slice(0, 80))
        say('  归档：场景记忆\\' + PERSONA + '\\开口\\ ；投递：壳轮询 outbox 后发通道')
        return 0
      }
      say('· 状态变了但没正文（' + String(state.lastResult) + '）'); return 1
    }
    // 引擎在跑但插件没接手：多半是改完没重启整壳（只重启引擎不算）
    if (!sawQueue && !saidMaybe && Date.now() - started > takeoverMs) {
      saidMaybe = true
      say('✗ 35 秒了插件没接手：要么还没重启整壳（改完必须重启，⛔ 只重启引擎不算），要么没装。')
      say('  查一下：node 12-源码照搬\\工具\\auto-speak.mjs --check')
      return 1
    }
    if (Date.now() - started > timeoutSec * 1000) { say('✗ 超过 ' + timeoutSec + ' 秒还没等到（信号还留着，下次 tick 会再试）'); return 1 }
    await sleep(3000)
  }
}

// 5. 充值 / 清空
function cmdBoost() {
  const n = Number(val('--劲', ''))
  if (!Number.isFinite(n) || n < 0 || n > 100) { say('✗ --劲 要 0~100 的数'); return 2 }
  const st = readJson(ENERGY_FILE, { energy: 0, lastAt: 0, lastSpokeAt: 0, hours: {} })
  st.energy = n
  st.lastAt = Date.now()
  writeJson(ENERGY_FILE, st)
  say('✓ 劲儿设为 ' + Math.round(st.energy) + ' / 100')
  return 0
}
function cmdReset() {
  writeJson(ENERGY_FILE, { energy: 0, lastAt: Date.now(), lastSpokeAt: 0, hours: {} })
  writeJson(STATE_FILE, { at: new Date().toISOString(), pending: null, lastResult: 'reset' })
  say('✓ 劲儿与开口记录已清空（从 0 重新攒）')
  return 0
}

const table = { 查: cmdQuery, 说: cmdSay, 充值: cmdBoost, 清: cmdReset }
if (!table[cmd]) {
  say('用法：node 工具\\speak.mjs 查 ｜ 说 [--dry] [--timeout 秒] ｜ 充值 --劲 N ｜ 清')
  process.exit(2)
}
Promise.resolve(table[cmd]()).then((code) => process.exit(code)).catch((e) => {
  say('✗ ' + ((e && e.message) || e))
  process.exit(1)
})
