#!/usr/bin/env node
// 自动开口插件「真跑一拍」预演（2026-11-27）
//
// 自检验的是结构，这个验的是**它真会不会排出一条消息**：假 ctx + 假 agent，
// 让它跑一次真实的 tick（读真 设置.json / 劲儿.json），看 agent.followup 收到的那条：
//   · role 是 user、source.kind 是 'self-talk'（不是伪造 'user'）
//   · 正文是 <self_talk> 包着的
//
// 不写劲儿、不写状态、不写日志（DSH_SELF_TALK_NO_SIDE_EFFECT=1），只读。
// 用法：node 12-源码照搬\插件\自动开口\dry-run.mjs
// 退出码：0 排上了 · 1 这一拍没排（看懂原因，多半是劲儿不够/时段不对，不是坏了）· 2 参数或加载失败
process.env.DSH_SELF_TALK_NO_SIDE_EFFECT = '1'

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
process.env.DSH_HOME = process.env.DSH_HOME || path.join(ROOT, '引擎数据', '.dsh')

const say = (s) => console.log(s)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const mod = await import(pathToFileURL(path.join(HERE, 'index.js')).href)

// 主会话 id（跟插件同一条路：设置 speak.sessionId → 当前场景.json）
const SETTINGS = path.join(ROOT, '外壳', 'data', 'pet', '设置.json')
const CUR = path.join(ROOT, '外壳', 'data', '当前场景.json')
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return fb } }
const cfgSession = ((readJson(SETTINGS, {}) || {}).speak || {}).sessionId || ''
const sid = cfgSession || String((readJson(CUR, {}) || {}).sessionId || '')
if (!sid) { say('✗ 找不到主会话 id（设置 speak.sessionId 与 当前场景.json 都是空）'); process.exit(2) }
say('· 主会话：' + sid)

const captured = []
const agent = {
  id: sid,
  status: 'idle',
  session: { id: sid },
  inbox: { nextTurn: [], nextStep: [], remove() { return true }, prepend() {} },
  followup(m) { captured.push(m) },
}
const listeners = []
const ctx = {
  effect(fn) {
    const r = fn()
    if (r && typeof r.next === 'function') r.next()
    return r
  },
  on(name, fn) { listeners.push({ name, fn }) },
  agents: { get(id) { return id === sid ? agent : undefined } },
  logger: { warn() {} },
}

try { mod.apply(ctx) } catch (e) { say('✗ apply 抛了：' + ((e && e.message) || e)); process.exit(2) }

say('· 挂上了（监听：' + listeners.map((l) => l.name).join(' / ') + '），等它跑首拍（8 秒）…')
await sleep(9500)

if (!captured.length) {
  const T = mod._test
  const st = T.readEnergy()
  const gate = T.canSpeak(T.speakCfg(), st)
  say('· 这一拍没排：' + gate.why)
  say('  （不是坏了 —— 判定没过就不该排。想现在看效果：node 12-源码照搬\\工具\\speak.mjs 充值 --劲 100 再跑本预演）')
  process.exit(1)
}

const m = captured[0]
let ok = true
if (!m || m.role !== 'user') { say('✗ role 不是 user：' + JSON.stringify(m && m.role)); ok = false }
if (!m || !m.source || m.source.kind !== 'self-talk') { say("✗ source.kind 不是 'self-talk'："); ok = false }
if (!m || !Array.isArray(m.content) || !String(m.content[0] && m.content[0].text || '').startsWith('<self_talk>')) { say('✗ 正文不是 <self_talk> 包着的'); ok = false }
if (!m || !m.id) { say('✗ 没有 id'); ok = false }

if (ok) {
  say('✓ 排上了一条（source.kind=' + m.source.kind + '，id=' + String(m.id).slice(0, 8) + '…）')
  say('--- 正文 ---')
  say(String(m.content[0].text))
  say('--- 完 ---')
} else {
  say('✗ 排的东西不对')
}
process.exit(ok ? 0 : 1)
