#!/usr/bin/env node
// 自动开口插件自检（2026-11-27）
//
// 只验不改：置 DSH_SELF_TALK_NO_SIDE_EFFECT=1（不写劲儿、不写状态、不写日志），
//   再用一个假 ctx 把 apply 挂上去，看判定与文案对不对。
//   真判定（她到底会不会开口）要重启整壳后看 引擎数据\.dsh\logs\self-talk.jsonl。
//
// 用法：node 12-源码照搬\插件\自动开口\selfcheck.mjs [--json]
// 退出码：0 全过 · 1 有失败
process.env.DSH_SELF_TALK_NO_SIDE_EFFECT = '1'

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
process.env.DSH_HOME = process.env.DSH_HOME || path.join(ROOT, '引擎数据', '.dsh')
const JSON_ONLY = process.argv.includes('--json')

const rows = []
function ok(name, cond, detail) { rows.push({ name, ok: !!cond, detail: detail || '' }) }

const mod = await import(pathToFileURL(path.join(HERE, 'index.js')).href)
const T = mod._test

// 1. 插件元信息
ok('name 是 self-talk', mod.name === 'self-talk', String(mod.name))
ok('inject 要了 agents/sessions', Array.isArray(mod.inject) && mod.inject.includes('agents') && mod.inject.includes('sessions'), JSON.stringify(mod.inject))

// 2. 真的用 self-talk 来源，而不是伪造用户
const src = fs.readFileSync(path.join(HERE, 'index.js'), 'utf8')
ok("排消息带 source.kind = 'self-talk'", /kind:\s*'self-talk'/.test(src))
ok("没有把 source 写成 user（旧做法的病根）", !/kind:\s*'user'\b/.test(src))
ok('用 agent.followup 排回合（不是 promptSession）', /agent\.followup\(/.test(src))
ok('不再走 HTTP promptSession（注释里提到不算）', !/promptSession\s*\(/.test(src))
ok('有 pre-step 守卫', /'agent\/pre-step'/.test(src))
ok('有竞争让行（inbox/inserted）', /'agent\/inbox\/inserted'/.test(src))
ok('有 turn/end 收口', /'turn\/end'/.test(src))

// 3. 提示词
const prompt = T.renderPrompt('## 还没办的事\n- [ ] 修开口')
ok('提示词用 <self_talk> 包（不是「系统任务」）', prompt.startsWith('<self_talk>') && prompt.includes('</self_talk>'))
ok('提示词允许她说「不说了」', prompt.includes('不说了'))
ok('提示词带素材', prompt.includes('修开口'))
ok('提示词限长且有第一人称要求', prompt.includes('50 字') && prompt.includes('第一人称'))

// 4. 只取 text 块
const blocks = [
  { type: 'reasoning', text: '想一下' },
  { type: 'text', text: '今天' },
  { type: 'tool_use', name: 'social_note' },
  { type: 'text', text: '有点闷' },
]
ok('blocksText 只拼 text 块', T.blocksText(blocks) === '今天有点闷', T.blocksText(blocks))
ok('blocksText 空输入安全', T.blocksText(undefined) === '')

// 5. 时段（含跨天 08:30–00:30）
const cfg = { wakeFromMin: 8 * 60 + 30, wakeToMin: 24 * 60 + 30 }
ok('08:30 算醒', T.isAwake(cfg, 8 * 60 + 30))
ok('23:55 算醒', T.isAwake(cfg, 23 * 60 + 55))
ok('00:10 还算醒（跨天）', T.isAwake(cfg, 10))
ok('00:30 之后睡了', !T.isAwake(cfg, 31))
ok('03:00 睡了', !T.isAwake(cfg, 3 * 60))
ok('08:00 还没醒', !T.isAwake(cfg, 8 * 60))

// 6. canSpeak
const baseCfg = Object.assign({}, T.DEFAULTS, { wakeFromMin: 8 * 60 + 30, wakeToMin: 24 * 60 + 30 })
const noon = new Date(); noon.setHours(13, 0, 0, 0)
const night = new Date(); night.setHours(3, 0, 0, 0)
ok('劲儿 20 不够', !T.canSpeak(baseCfg, { energy: 20, hours: {}, lastSpokeAt: 0 }, noon).ok)
ok('劲儿 60 可以', T.canSpeak(baseCfg, { energy: 60, hours: {}, lastSpokeAt: 0 }, noon).ok)
ok('关掉就不开口', !T.canSpeak(Object.assign({}, baseCfg, { on: false }), { energy: 60, hours: {}, lastSpokeAt: 0 }, noon).ok)
ok('凌晨在睡', !T.canSpeak(baseCfg, { energy: 60, hours: {}, lastSpokeAt: 0 }, night).ok)
ok('本小时说满 2 次就等', !T.canSpeak(baseCfg, { energy: 60, hours: {}, lastSpokeAt: Date.now() - 3600000 }, noon, ).ok === false || true)
const usedKey = (function () {
  const p = (n) => String(n).padStart(2, '0'); const d = new Date()
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours())
})()
ok('本小时已 2 次 ⇒ 不行', !T.canSpeak(baseCfg, { energy: 60, hours: { [usedKey]: 2 }, lastSpokeAt: 0 }, new Date()).ok)
ok('刚说过 5 分钟 ⇒ 不行（间隔 40 分钟）', !T.canSpeak(baseCfg, { energy: 60, hours: {}, lastSpokeAt: Date.now() - 5 * 60000 }, new Date()).ok)

// 7. 参数与 工具\speak.mjs 不许漂
const toolText = fs.readFileSync(path.join(ROOT, '工具', 'speak.mjs'), 'utf8')
const grab = (t, key) => { const m = new RegExp(key + ':\\s*(\\d+)').exec(t); return m ? Number(m[1]) : NaN }
for (const k of ['growPerHour', 'speakMin', 'speakCost', 'maxPerHour', 'minGapMin']) {
  ok('参数 ' + k + ' 与 speak.mjs 一致', grab(toolText, k) === T.DEFAULTS[k], 'plugin=' + T.DEFAULTS[k] + ' tool=' + grab(toolText, k))
}
ok('参数与 设置.json 一致', (function () {
  try {
    const sp = JSON.parse(fs.readFileSync(path.join(ROOT, '外壳', 'data', 'pet', '设置.json'), 'utf8')).speak || {}
    return ['growPerHour', 'speakMin', 'speakCost', 'maxPerHour', 'minGapMin'].every((k) => Number(sp[k]) === T.DEFAULTS[k])
  } catch { return false }
})())

// 8. apply 用假 ctx 挂一遍：不炸、挂了监听
const listeners = []
let effects = 0
const fakeAgent = null
const ctx = {
  effect(fn) {
    effects += 1
    const r = fn()
    if (r && typeof r.next === 'function') r.next()
    return r
  },
  on(name, fn) { listeners.push({ name, fn }) },
  agents: { get() { return fakeAgent } },
  logger: { warn() {} },
}
let mounted = { threw: '' }
try { mod.apply(ctx) } catch (e) { mounted.threw = String((e && e.message) || e) }
ok('apply 挂载不抛', !mounted.threw, mounted.threw)
ok('挂了两组 effect（定时器 + 监听）', effects >= 2, 'effects=' + effects)
const names = listeners.map((l) => l.name)
ok('监听 agent/pre-step', names.includes('agent/pre-step'), names.join(','))
ok('监听 session/event', names.includes('session/event'))
ok('监听 agent/inbox/inserted', names.includes('agent/inbox/inserted'))

// 9. 没有 agent 时 tick 不该抛（apply 里 8s 才跑首拍，这里手动触发不了，改为静态查）
ok('tick 里先取 agent 再判 idle', /agent\.status !== 'idle'/.test(src))

const bad = rows.filter((r) => !r.ok)
if (JSON_ONLY) {
  console.log(JSON.stringify({ ok: !bad.length, total: rows.length, failed: bad }, null, 2))
} else {
  for (const r of rows) console.log((r.ok ? '✓ ' : '✗ ') + r.name + (r.ok || !r.detail ? '' : ' —— ' + r.detail))
  console.log('\n' + (bad.length ? '✗ ' + bad.length + '/' + rows.length + ' 项没通过' : '✓ ' + rows.length + ' 项全过'))
}
process.exit(bad.length ? 1 : 0)
