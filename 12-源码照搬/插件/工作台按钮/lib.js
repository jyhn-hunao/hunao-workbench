// 工作台按钮 · 实现层（2026-11-30）
//
// 边界：
//   · 只服务「右侧工具条 rail」上的按钮，不替代各场景面板本身；
//   · 优先复用壳里已有的数据面（场景配置 / 场景能力 / 桌宠设置 / 桌宠形象 / 社交状态 / 社交回复 / 外发闸门 /
//     QQ能力 / QQ群聊 / 微信通道 / 桥接），不另写一份配置真源；
//   · 写操作只写各模块白名单字段；危险项（端口 / 自动维护 / 安全闸门 / 删除 / 批准）要求 confirm=true；
//   · 失败一律返回 ok:false + error，不伪造成功。

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const MAX_BUFFER = 8 * 1024 * 1024

function exists(p) {
  try { return fs.existsSync(p) } catch { return false }
}

function dshHome() {
  const env = process.env.DSH_HOME || process.env.DSH_CUSTOMER_HOME || ''
  if (env) return env
  const installed = path.resolve(PLUGIN_DIR, '..', '..', '..', '..')
  const source = path.resolve(PLUGIN_DIR, '..', '..', '引擎数据', '.dsh')
  try {
    if (fs.existsSync(path.join(installed, 'profiles'))) return installed
    if (fs.existsSync(path.join(source, 'profiles'))) return source
  } catch { /* 路径探测失败按安装位置兜底 */ }
  return installed
}

function projectRoot() {
  return path.resolve(dshHome(), '..', '..')
}

function shellRoot() {
  return path.join(projectRoot(), '外壳')
}

function dataDir() {
  return process.env.DSH_SHELL_DATA || path.join(shellRoot(), 'data')
}

function readJson(file, fallback) {
  try {
    let raw = fs.readFileSync(file, 'utf8')
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1)
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (fs.existsSync(file)) {
    try { fs.copyFileSync(file, file + '.bak') } catch { /* 备份失败不阻塞，调用方仍能写 */ }
  }
  const text = JSON.stringify(value, null, 2) + '\n'
  const tmp = file + '.tmp-' + Date.now()
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, file)
}

function deepMerge(a, b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return b === undefined ? a : b
  const out = Array.isArray(a) ? a.slice() : Object.assign({}, a || {})
  for (const k of Object.keys(b)) out[k] = deepMerge(out[k], b[k])
  return out
}

function clamp(n, lo, hi) {
  const x = Number(n)
  if (!Number.isFinite(x)) return lo
  return Math.max(lo, Math.min(hi, x))
}

function bool(v, fallback) {
  if (typeof v === 'boolean') return v
  if (v === undefined || v === null) return !!fallback
  return v !== false && v !== 0 && !/^(?:false|0|off|no)$/i.test(String(v).trim())
}

function str(v, fallback) {
  const s = String(v === undefined || v === null ? '' : v).trim()
  return s || (fallback || '')
}

function arrText(v, max, each) {
  const list = Array.isArray(v) ? v : String(v || '').split(/[|,，]/)
  return list.map((x) => str(x).slice(0, each || 40)).filter(Boolean).slice(0, max || 30)
}

function fileOf(rel) {
  return path.join(shellRoot(), rel)
}

function loadShell(rel) {
  const file = fileOf(rel)
  if (!exists(file)) throw new Error('模块没找到：' + file + '（先确认工作台源码完整）')
  return createRequire(import.meta.url)(file)
}

function runNode(rel, args, timeout) {
  const script = path.join(projectRoot(), rel)
  return new Promise((resolve) => {
    if (!exists(script)) {
      resolve({ ok: false, error: '脚本没找到：' + script })
      return
    }
    const env = Object.assign({}, process.env, { DSH_HOME: dshHome() })
    execFile(process.execPath, [script].concat(args || []), {
      cwd: projectRoot(),
      env,
      encoding: 'utf8',
      timeout: timeout || 120000,
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
    }, (err, stdout, stderr) => {
      const out = String(stdout || '').trim()
      const errText = String(stderr || '').trim()
      resolve({
        ok: !err,
        code: err ? (err.code || 1) : 0,
        stdout: out.slice(-12000),
        stderr: errText.slice(-12000),
        error: err ? (errText || String(err.message || err)).slice(-1200) : '',
      })
    })
  })
}

async function runNodeJson(rel, args, timeout) {
  const r = await runNode(rel, args, timeout)
  if (!r.ok) return r
  try { return { ok: true, data: JSON.parse(r.stdout), raw: r.stdout } }
  catch { return { ok: false, error: '脚本输出不是 JSON：' + r.stdout.slice(0, 800), raw: r.stdout } }
}

// ---------- 1. 场景配置 / 场景能力（所有 scene-cfg:* 与「能力」按钮） ----------

let _cfg = null
let _abil = null

function cfgSvc() {
  if (_cfg) return _cfg
  _cfg = loadShell('scene-config.js')({
    dataDir: dataDir(),
    dshHome: dshHome(),
    reviewDir: reviewDir(),
  })
  return _cfg
}

function reviewDir() {
  const mc = readJson(path.join(dshHome(), '机器配置.json'), {}) || {}
  return str(mc.reviewDir) || path.join(projectRoot(), '自我复盘')
}

function abilSvc() {
  if (_abil) return _abil
  _abil = loadShell('scene-capability.js')({ dataDir: dataDir() })
  return _abil
}

function sceneConfig(action, args) {
  const a = args || {}
  const scene = str(a.scene)
  const key = str(a.key)
  try {
    const svc = cfgSvc()
    if (action === 'list') {
      if (!scene) return { ok: false, error: '要传 scene（code-dev / console / life / memory / pc-cleanup / pet / self-review / social）' }
      return { ok: true, scene, items: svc.list(scene) }
    }
    if (action === 'get') {
      if (!scene || !key) return { ok: false, error: '要传 scene 和 key' }
      return svc.read(scene, key)
    }
    if (action === 'save') {
      if (!scene || !key) return { ok: false, error: '要传 scene、key、patch' }
      if (!a.patch || typeof a.patch !== 'object' || Array.isArray(a.patch)) return { ok: false, error: 'patch 必须是对象' }
      const cur = svc.read(scene, key)
      if (!cur || !cur.ok) return cur || { ok: false, error: '读不到这一项' }
      if (cur.kind !== 'edit') {
        return {
          ok: false,
          error: '「' + (cur.title || key) + '」不是可编辑设置项，不能走 workbench_scene.save',
          suggest: openHint(cur.open || key),
        }
      }
      if (cur.danger && a.confirm !== true) {
        return { ok: false, error: '「' + (cur.title || key) + '」是危险项，必须 confirm=true 才写', needConfirm: true }
      }
      const allowed = (cur.fields || []).map((f) => f.p)
      const unknown = Object.keys(a.patch).filter((k) => !allowed.includes(k))
      if (!allowed.length || !Object.keys(a.patch).length) {
        return { ok: false, error: '这一项没有可写字段（先 action=get 看 fields）', fields: allowed }
      }
      if (unknown.length) {
        return { ok: false, error: '这些字段不在「' + (cur.title || key) + '」的字段表：' + unknown.join(' / ') + '；先 action=get 看 fields', fields: allowed }
      }
      const r = svc.save(scene, key, a.patch)
      if (!r || !r.ok) return r || { ok: false, error: '保存失败' }
      return Object.assign({}, r, { read: svc.read(scene, key) })
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
  return { ok: false, error: '未知 action：' + action }
}

function engineBrief(e) {
  if (!e) return null
  return {
    登记: e['登记'],
    可派活: e['可派活'],
    能力: (e['能力'] || []).map((x) => ({ 名: x['名'], 分类: x['分类'], 入口: x['入口'] })),
  }
}

function sceneBrief(s, withEngine) {
  if (!s) return null
  const out = {
    id: s.id,
    name: s.name,
    summary: s.summary,
    memoryDir: s.memoryDir,
    mainPanel: s.mainPanel,
    panels: (s.panels || []).map((p) => ({ id: p.id, title: p.title, type: p.type })),
    rail: (s.entries || []).map((e) => ({ label: e.label, desc: e.desc, action: e.action })),
    settings: (s.settings || []).map((x) => ({ key: x.key, title: x.title, kind: x.kind })),
    commands: s.commands || [],
    mechanisms: s.mechanisms || [],
  }
  if (withEngine) out.engine = engineBrief(s.engine)
  return out
}

function sceneAbility(action, args) {
  const a = args || {}
  try {
    const svc = abilSvc()
    if (action === 'ability') {
      if (a.query) {
        const hit = svc.find(String(a.query))
        return { ok: true, mode: 'find', result: hit ? { scene: sceneBrief(hit.scene, true), score: hit.score, matched: hit.matched } : null }
      }
      if (a.scene) return { ok: true, mode: 'one', scene: sceneBrief(svc.list(String(a.scene)), true) }
      const all = svc.all() || []
      return { ok: true, mode: 'all', engine: engineBrief(all[0] && all[0].engine), scenes: all.map((s) => sceneBrief(s, false)) }
    }
    if (action === 'find') {
      if (!a.query) return { ok: false, error: '要传 query（一句原话）' }
      const hit = svc.find(String(a.query))
      return { ok: true, result: hit ? { scene: sceneBrief(hit.scene, true), score: hit.score, matched: hit.matched } : null }
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
  return { ok: false, error: '未知 action：' + action }
}

// ---------- 2. rail 审计（按钮 → 工具映射） ----------

function scenarioFiles() {
  const dir = path.join(shellRoot(), 'scenarios')
  try {
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.json') && f.charAt(0) !== '_')
      .map((f) => path.join(dir, f))
  } catch { return [] }
}

function toolForItem(it) {
  const open = str(it && it.open)
  const target = str(it && it.target)
  if (it && it.kind === 'drawer') {
    if (target === 'cd-req') return 'requirements_list / requirements_get / requirements_create / requirements_update / requirements_delete（已有）'
    return ''
  }
  if (open === 'newMainConversation') return 'workbench_conversation · new'
  if (open.startsWith('scene-abil:')) return 'workbench_scene · ability'
  if (open === 'scene-cfg:life:lifeRhythm') return 'workbench_life · rhythm_get / rhythm_save'
  if (open === 'scene-cfg:life:lifeCfg') return 'workbench_life · get / save'
  if (open.startsWith('scene-cfg:')) return 'workbench_scene · get / save'
  const map = {
    openPetSettings: 'workbench_pet · settings_get / settings_set',
    openPetAppearance: 'workbench_pet · appearance_get / appearance_set',
    openSocialReplySettings: 'workbench_social · reply_get / reply_set',
    openSocialRelationSettings: 'workbench_social · relation_get / relation_set / emotion_set / emotion_reset',
    openChatArchive: 'chat_*（已有）+ workbench_social · archive_status / archive_set / archive_sync',
    openDispatchBoard: 'workbench_ops · dispatch_list / dispatch_approve / dispatch_ignore / watch',
    openChannelOrder: 'workbench_social · order_get / order_set / order_probe',
    openQqChannelSettings: 'workbench_social · qq_get / qq_autoload_set / qq_routes_get / qq_routes_add / qq_routes_remove / qq_routes_ensure',
    openQqReplySettings: 'workbench_social · qq_reply_get / qq_reply_set',
    openWechatSettings: 'workbench_social · wechat_get / wechat_set',
    openSnowLumaConsole: 'workbench_social · console_status',
    openOutboundSettings: 'workbench_social · outbound_get / outbound_set / outbound_status / outbound_audit',
  }
  return map[open] || ''
}

function openHint(open) {
  const o = str(open)
  if (o === 'openPetSettings') return '改用 workbench_pet 的 settings_get / settings_set'
  if (o === 'openPetAppearance') return '改用 workbench_pet 的 appearance_get / appearance_set'
  if (o === 'openSocialReplySettings') return '改用 workbench_social 的 reply_get / reply_set'
  if (o === 'openSocialRelationSettings') return '改用 workbench_social 的 relation_get / relation_set / emotion_set'
  if (o === 'openOutboundSettings') return '改用 workbench_social 的 outbound_get / outbound_set / outbound_status / outbound_audit'
  if (o === 'openChatArchive') return '聊天档案已有 chat_*；状态 / 设置 / 同步走 workbench_social 的 archive_status / archive_set / archive_sync'
  if (o === 'openDispatchBoard') return '改用 workbench_ops 的 dispatch_list / dispatch_approve'
  if (o === 'openChannelOrder') return '改用 workbench_social 的 order_get / order_set / order_probe'
  if (o === 'openQqChannelSettings') return '改用 workbench_social 的 qq_get / qq_autoload_set / qq_routes_*'
  if (o === 'openQqReplySettings') return '改用 workbench_social 的 qq_reply_get / qq_reply_set'
  if (o === 'openWechatSettings') return '改用 workbench_social 的 wechat_get / wechat_set'
  if (o === 'openSnowLumaConsole') return '改用 workbench_social 的 console_status'
  if (o === 'openLifeConfig') return '改用 workbench_life 的 get / save'
  if (o === 'openLifeRhythm') return '改用 workbench_life 的 rhythm_get / rhythm_save'
  return ''
}

function railMap(args) {
  const a = args || {}
  const only = str(a.scene)
  const out = []
  for (const file of scenarioFiles()) {
    const sc = readJson(file, null)
    if (!sc || (only && String(sc.id || '') !== only)) continue
    for (const panel of (sc.panels || [])) {
      if (!panel || String(panel.type || '') !== 'rail') continue
      const buttons = []
      for (const it of (panel.items || [])) {
        const tool = toolForItem(it)
        buttons.push({
          label: str(it.label),
          kind: str(it.kind),
          open: str(it.open) || (it.target ? 'drawer:' + it.target : ''),
          title: str(it.title),
          tool: tool,
          covered: !!tool,
        })
      }
      out.push({
        scene: str(sc.id, path.basename(file, '.json')),
        name: str(sc.name),
        panel: str(panel.id),
        title: str(panel.title),
        buttons,
        covered: buttons.filter((b) => b.covered).length,
        total: buttons.length,
        gaps: buttons.filter((b) => !b.covered).map((b) => b.label + '（' + (b.open || b.kind) + '）'),
      })
    }
  }
  const gaps = []
  for (const r of out) for (const g of r.gaps) gaps.push(r.scene + ' / ' + g)
  return { ok: true, scenes: out, gaps, covered: out.reduce((n, r) => n + r.covered, 0), total: out.reduce((n, r) => n + r.total, 0) }
}

// ---------- 3. 生活（生活设置 / 节奏） ----------

function lifeDir() {
  return path.join(dshHome(), '场景记忆', '生活')
}

function lifeFile(name) {
  return path.join(lifeDir(), name)
}

const LIFE_DEFAULTS = {
  content: {
    enabled: true,
    dailyMax: 2,
    deepRead: 1,
    taste: { like: [], block: [] },
    sources: [{ id: 'bili-hot', name: 'B站热门', platform: 'bilibili', kind: 'popular', weight: 3, limit: 12, enabled: true }],
  },
  publish: { ownerMid: '', commentEnabled: true, dmEnabled: true, dynamicEnabled: true },
  rhythm: {
    browse: { from: '09:00', to: '23:30', minEnergy: 25, growPerHour: 6, cost: 25 },
    comment: { enabled: true, hourMax: 12, dayMax: 30, cooldownSec: 120, videoCooldownDays: 7 },
    hail: { enabled: true, perDay: 2, channel: 'auto' },
  },
}

function lifeRead() {
  const content = deepMerge(LIFE_DEFAULTS.content, readJson(lifeFile('内容源.json'), {}) || {})
  const publish = deepMerge(LIFE_DEFAULTS.publish, readJson(lifeFile('发布.json'), {}) || {})
  const rhythm = deepMerge(LIFE_DEFAULTS.rhythm, readJson(lifeFile('节奏.json'), {}) || {})
  const quota = readJson(lifeFile('发布额度.json'), null)
  let account = null
  try {
    const a = readJson(path.join(dataDir(), 'bili-account.json'), null) || {}
    account = { mid: str(a.dedeUserID || a.mid), at: Number(a.at || 0), hasSessdata: !!a.sessdata }
  } catch { account = null }
  return { ok: true, content, publish, rhythm, quota, account, memDir: lifeDir() }
}

function normContent(input, base) {
  const c = deepMerge(base || LIFE_DEFAULTS.content, input || {})
  c.enabled = bool(c.enabled, true)
  c.dailyMax = clamp(c.dailyMax, 0, 10)
  c.deepRead = clamp(c.deepRead, 0, 5)
  c.taste = {
    like: arrText(c.taste && c.taste.like, 40, 24),
    block: arrText(c.taste && c.taste.block, 40, 24),
  }
  const sources = Array.isArray(c.sources) ? c.sources : []
  c.sources = sources.slice(0, 30).map((s) => {
    const o = s && typeof s === 'object' ? s : {}
    return {
      id: str(o.id || o.name).slice(0, 80),
      name: str(o.name || o.id).slice(0, 120),
      platform: str(o.platform, 'bilibili').slice(0, 30),
      kind: str(o.kind, 'popular').slice(0, 30),
      weight: clamp(o.weight, 0, 10),
      limit: clamp(o.limit, 1, 50),
      enabled: bool(o.enabled, true),
    }
  }).filter((s) => s.id && s.name)
  return c
}

function normPublish(input, base) {
  const p = deepMerge(base || LIFE_DEFAULTS.publish, input || {})
  return {
    ownerMid: String(p.ownerMid || '').replace(/\D/g, '').slice(0, 24),
    commentEnabled: bool(p.commentEnabled, true),
    dmEnabled: bool(p.dmEnabled, true),
    dynamicEnabled: bool(p.dynamicEnabled, true),
  }
}

function normRhythm(input, base) {
  const r = deepMerge(base || LIFE_DEFAULTS.rhythm, input || {})
  const time = (v, dflt) => {
    const s = str(v, dflt)
    return /^[0-2][0-9]:[0-5][0-9]$/.test(s) ? s : dflt
  }
  return {
    browse: {
      from: time(r.browse && r.browse.from, '09:00'),
      to: time(r.browse && r.browse.to, '23:30'),
      minEnergy: clamp(r.browse && r.browse.minEnergy, 0, 100),
      growPerHour: clamp(r.browse && r.browse.growPerHour, 0, 100),
      cost: clamp(r.browse && r.browse.cost, 0, 100),
    },
    comment: {
      enabled: bool(r.comment && r.comment.enabled, true),
      hourMax: clamp(r.comment && r.comment.hourMax, 0, 100),
      dayMax: clamp(r.comment && r.comment.dayMax, 0, 500),
      cooldownSec: clamp(r.comment && r.comment.cooldownSec, 0, 3600),
      videoCooldownDays: clamp(r.comment && r.comment.videoCooldownDays, 0, 365),
    },
    hail: {
      enabled: bool(r.hail && r.hail.enabled, true),
      perDay: clamp(r.hail && r.hail.perDay, 0, 50),
      channel: str(r.hail && r.hail.channel, 'auto').slice(0, 20),
    },
  }
}

function lifeAction(action, args) {
  const a = args || {}
  try {
    if (action === 'get' || action === 'rhythm_get' || action === 'account') {
      const all = lifeRead()
      if (action === 'rhythm_get') return { ok: true, rhythm: all.rhythm }
      if (action === 'account') return { ok: true, account: all.account }
      return all
    }
    if (action === 'save' || action === 'rhythm_save') {
      const p = a.patch && typeof a.patch === 'object' && !Array.isArray(a.patch) ? a.patch : null
      if (!p) return { ok: false, error: 'patch 必须是对象' }
      const cur = lifeRead()
      // rhythm_save 只认 rhythm；save 认 content / publish / rhythm
      if (action === 'rhythm_save') {
        if (!p.rhythm) return { ok: false, error: 'rhythm_save 要传 patch.rhythm' }
        writeJsonAtomic(lifeFile('节奏.json'), normRhythm(p.rhythm, cur.rhythm))
      } else {
        let wrote = 0
        if (p.content && typeof p.content === 'object') {
          writeJsonAtomic(lifeFile('内容源.json'), normContent(p.content, cur.content))
          wrote++
        }
        if (p.publish && typeof p.publish === 'object') {
          writeJsonAtomic(lifeFile('发布.json'), normPublish(p.publish, cur.publish))
          wrote++
        }
        if (p.rhythm && typeof p.rhythm === 'object') {
          writeJsonAtomic(lifeFile('节奏.json'), normRhythm(p.rhythm, cur.rhythm))
          wrote++
        }
        if (!wrote) return { ok: false, error: '没写：patch 里没有 content / publish / rhythm' }
      }
      return Object.assign({ ok: true }, lifeRead(), { file: lifeDir() })
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
  return { ok: false, error: '未知 action：' + action }
}

// ---------- 4. 桌宠（人格 / 形象 / 派发） ----------

let _pet = null
let _petLook = null
let _petPersona = null

function petSvc() {
  if (!_pet) _pet = loadShell('pet-settings.js')
  return _pet
}

function petLookSvc() {
  if (!_petLook) _petLook = loadShell('pet-appearance.js')
  return _petLook
}

function petPersonaSvc() {
  if (!_petPersona) _petPersona = loadShell('pet-persona.js')
  return _petPersona
}

// 桌宠身体的薄客户端：只走壳托管的独立模式（standalone-runtime.json 由 dsh-pet 自己写出）。
// 引擎插件模式没有本地 runtime 文件，直接回 null，让调用方明确报「身体没连上」。
let _petBody = null
let _petBodyKey = ''

function petBodyClient() {
  const body = (petSvc().getSettings() || {}).body || {}
  const mode = str(body.mode, 'auto')
  const base = str(body.base, '')
  if (mode === 'engine' || (mode === 'auto' && base)) return null
  const j = readJson(path.join(dshHome(), 'dsh-pet', 'standalone-runtime.json'), null)
  if (!j || !j.port || !j.token) return null
  const key = String(j.port) + ':' + String(j.token) + ':' + (str(body.pet, 'main') || 'main')
  if (_petBody && _petBodyKey === key) return _petBody
  _petBody = loadShell('pet-body.js').createClient({
    base: 'http://127.0.0.1:' + j.port + '/dsh-pet-7340',
    pet: str(body.pet, 'main') || 'main',
    token: String(j.token),
    mode: 'standalone',
  })
  _petBodyKey = key
  return _petBody
}

async function petBodyAction(action, p, a) {
  const client = petBodyClient()
  if (!client) return { ok: false, error: '桌面身体没连上（独立模式未启动，或当前是引擎插件模式）' }
  // 移动 / 抛掷 / 点播前先叫醒：睡着时 /anim 会被 resting 门禁拒掉，位移也会让睡姿错位。
  const needsAwake = action === 'body_move' || action === 'body_throw' || action === 'body_anim'
  if (needsAwake && client.isResting && client.isResting()) {
    try { await client.wake() } catch { /* 叫醒失败仍继续，让底层返回真实原因 */ }
  }
  if (action === 'body_move') return client.position(p.x, p.y, p.mode, p.duration)
  if (action === 'body_throw') return client.throwPet(p.angle, p.power)
  if (action === 'body_pose') return client.pose()
  if (action === 'body_status') return client.status()
  if (action === 'body_environment') return client.environment(!!p.fresh)
  if (action === 'body_sleep') return client.sleep()
  if (action === 'body_wake') return client.wake()
  if (action === 'body_playback') return client.playback(p.playbackId, p.waitMs)
  if (action === 'body_lock') return client.lock(p.ttl)
  if (action === 'body_unlock') return client.unlock(p.lockId)
  if (action === 'body_bubble_clear') return client.clearBubble()
  if (action === 'body_anim') {
    const r = await client.anim(p.name)
    if (!r || r.ok === false || !p.wait) return r
    const done = await client.playback(r.playbackId, p.waitMs)
    return Object.assign({}, r, { playback: done })
  }
  if (action === 'body_say') {
    return client.say(p.text, { duration: p.duration, anim: p.anim, speak: p.speak })
  }
  return { ok: false, error: '未知身体动作：' + action }
}

async function petAction(action, args) {
  const a = args || {}
  try {
    if (action === 'settings_get') {
      const svc = petSvc()
      const settings = svc.getSettings()
      return {
        ok: true,
        settings,
        files: { 默认值: svc.DEFAULT_FILE, 运行值: svc.DATA_FILE },
        scenes: svc.listScenes(),
        persona: svc.personaStats ? svc.personaStats() : null,
      }
    }
    if (action === 'settings_set') {
      const p = a.patch && typeof a.patch === 'object' && !Array.isArray(a.patch) ? a.patch : null
      if (!p) return { ok: false, error: 'patch 必须是对象（只认 persona / body / socialEcho / tools / routes / approval / channels / memory / quiet / speak / log）' }
      const svc = petSvc()
      const r = svc.setSettings(p)
      if (!r || !r.ok) return r || { ok: false, error: '保存失败' }
      let synced = null
      if (p.persona !== undefined || p.body !== undefined) {
        try {
          synced = petPersonaSvc().sync({
            settings: svc.getSettings(),
            petId: (svc.getSettings().body || {}).pet,
            dshHome: dshHome(),
            logger: null,
          })
        } catch (e) {
          synced = { ok: false, error: String((e && e.message) || e) }
        }
      }
      return { ok: true, settings: r.settings, file: r.file, synced, restartBody: p.body !== undefined }
    }
    if (action === 'appearance_get') {
      const body = (petSvc().getSettings() || {}).body || {}
      return petLookSvc().snapshot({ dshHome: dshHome(), body, proc: null, runtime: null })
    }
    if (action === 'appearance_set') {
      const p = a.patch && typeof a.patch === 'object' && !Array.isArray(a.patch) ? a.patch : null
      if (!p) return { ok: false, error: 'patch 必须是对象（display / size / sizePercent / position / fixedEnabled / font / balanceEnabled / 多宠等基础字段）' }
      const body = (petSvc().getSettings() || {}).body || {}
      const r = petLookSvc().save({ dshHome: dshHome(), petId: str(body.pet, 'main'), patch: p })
      if (r && r.ok && r.changed) r.restartBody = '需要重启桌面身体（界面「形象」保存会自动重启；这里只落盘）'
      return r
    }
    if (action.indexOf('body_') === 0) {
      const p = a.patch && typeof a.patch === 'object' && !Array.isArray(a.patch) ? a.patch : {}
      return petBodyAction(action, p, a)
    }
    if (action === 'persona_sync') {
      const svc = petSvc()
      const r = petPersonaSvc().sync({
        settings: svc.getSettings(),
        petId: (svc.getSettings().body || {}).pet,
        dshHome: dshHome(),
        logger: null,
      })
      return r
    }
    if (action === 'dispatch_list') {
      return runNodeJson('工具/pet.mjs', ['待批准', '--json'])
    }
    if (action === 'dispatch_approve' || action === 'dispatch_ignore') {
      if (a.confirm !== true) {
        return { ok: false, error: '批准 / 忽略派发必须由用户明确点头，并传 confirm=true', needConfirm: true }
      }
      const id = str(a.id)
      if (!id) return { ok: false, error: '要传待批准 id（先 dispatch_list）' }
      const cmd = action === 'dispatch_approve' ? '批准' : '忽略'
      return runNode('工具/pet.mjs', [cmd, id])
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
  return { ok: false, error: '未知 action：' + action }
}

// ---------- 5. 社交（表达 / 关系 / 边界 / 通道 / 控制台） ----------

let _social = null
let _reply = null
let _gate = null
let _bridge = null
let _qqMedia = null
let _qqGroup = null
let _wechat = null
let _qqRoutes = null
let _archive = null

function socialSvc() {
  if (!_social) _social = loadShell('social-state.js')
  return _social
}

function replySvc() {
  if (!_reply) _reply = loadShell('social-reply.js')
  return _reply
}

function gateSvc() {
  if (!_gate) _gate = loadShell('outbound-gate.js')
  return _gate
}

// 表情包公共层（2026-12-02）：图库 + 选图 + 生图，所有通道通用。
let _sticker = null
function stickerSvc() {
  if (!_sticker) _sticker = loadShell('sticker-service.js')
  return _sticker
}

function bridgeSvc() {
  if (!_bridge) _bridge = loadShell('bridge.js')
  return _bridge
}

function qqMediaSvc() {
  if (!_qqMedia) _qqMedia = loadShell('qq-capability.js').createService({ dshHome: dshHome() })
  return _qqMedia
}

function qqGroupSvc() {
  if (!_qqGroup) _qqGroup = loadShell('qq-group.js').createService({ dshHome: dshHome(), media: qqMediaSvc() })
  return _qqGroup
}

function wechatSvc() {
  if (!_wechat) _wechat = loadShell('wechat-channel.js').createService({})
  return _wechat
}

function qqRoutesSvc() {
  if (!_qqRoutes) {
    _qqRoutes = loadShell('qq-session.js').createService({
      dshHome: dshHome(),
      scenariosDir: path.join(shellRoot(), 'scenarios'),
    })
  }
  return _qqRoutes
}

function archiveSvc() {
  if (!_archive) _archive = loadShell('social-profile.js').createService({ dshHome: dshHome() })
  return _archive
}

function orderFile() {
  return path.join(dataDir(), '通道优先级.json')
}

const CH_KEYS = ['wechat', 'qq', 'feishu', 'other']
const ORDER_DEFAULTS = {
  order: CH_KEYS.slice(),
  enabled: true,
  wechat: { chatId: 'filehelper', name: '文件传输助手' },
  qq: {},
  feishu: { enabled: false, note: 'dsh-im 未装；装了把凭据绑在 设置 → IM机器人' },
  other: { kind: 'bili-dm' },
}

function readOrder() {
  const c = readJson(orderFile(), null) || {}
  const order = Array.isArray(c.order) && c.order.length
    ? c.order.filter((k) => CH_KEYS.includes(k))
    : ORDER_DEFAULTS.order.slice()
  for (const k of CH_KEYS) if (!order.includes(k)) order.push(k)
  return Object.assign({}, ORDER_DEFAULTS, c, { order, enabled: c.enabled !== false })
}

function writeOrder(patch) {
  const p = patch && typeof patch === 'object' ? patch : {}
  const cur = readOrder()
  const order = Array.isArray(p.order) ? p.order.filter((k) => CH_KEYS.includes(k)) : cur.order
  for (const k of CH_KEYS) if (!order.includes(k)) order.push(k)
  const next = Object.assign({}, cur, { order, enabled: p.enabled !== undefined ? bool(p.enabled, true) : cur.enabled })
  writeJsonAtomic(orderFile(), next)
  return next
}

function qqBridgeFile() {
  return path.join(os.homedir(), '.dsh', 'qq-bridge.config.json')
}

function qqGet() {
  const bridgeCfg = bridgeSvc().readConfig() || {}
  const qq = readJson(qqBridgeFile(), {}) || {}
  const routes = qq.routes && typeof qq.routes === 'object' ? qq.routes : {}
  const privateRoutes = routes.private && typeof routes.private === 'object' ? routes.private : {}
  const groupRoutes = routes.group && typeof routes.group === 'object' ? routes.group : {}
  return {
    ok: true,
    autoLoad: {
      mode: str(bridgeCfg.autoLoadMode, 'uin'),
      uin: str(bridgeCfg.autoLoadUin),
      qq: bridgeCfg.autoLoadQq !== false,
      probe: bridgeCfg.autoLoadProbe === undefined ? null : !!bridgeCfg.autoLoadProbe,
    },
    bridge: {
      enabled: bridgeCfg.enabled !== false,
      file: path.join(dataDir(), '桥接.json'),
    },
    qqBridge: {
      enabled: qq.enabled !== false,
      selfUin: str(qq.selfUin),
      groupOnlyWhenAt: qq.groupOnlyWhenAt !== false,
      groupUins: Array.isArray(qq.groupUins) ? qq.groupUins.length : 0,
      routeCount: Object.keys(privateRoutes).length + Object.keys(groupRoutes).length,
      routeKeys: Object.keys(privateRoutes).concat(Object.keys(groupRoutes)).slice(0, 8),
      workspaceCwd: str(qq.workspaceCwd),
    },
  }
}

function qqAutoLoadSet(patch, confirm) {
  const p = patch && typeof patch === 'object' ? patch : {}
  const mode = str(p.mode).toLowerCase()
  if (!['uin', 'all', 'off'].includes(mode)) return { ok: false, error: 'mode 只能是 uin / all / off' }
  const uin = String(p.uin || '').replace(/\D/g, '')
  if (mode === 'uin' && !/^\d{5,12}$/.test(uin)) return { ok: false, error: 'uin 要 5–12 位数字' }
  if (mode === 'off' && confirm !== true) return { ok: false, error: '关闭 QQ 自动接入要 confirm=true', needConfirm: true }
  const next = { autoLoadMode: mode, autoLoadUin: uin, autoLoadQq: mode !== 'off' }
  if (typeof p.probe === 'boolean') next.autoLoadProbe = p.probe
  bridgeSvc().writeConfig(next)
  return Object.assign({ ok: true }, qqGet(), { note: '已写 桥接.json；QQ 注入器要重启桥接或整壳后按新号生效' })
}

async function socialAction(action, args) {
  const a = args || {}
  try {
    if (action === 'order_get') return { ok: true, config: readOrder(), file: orderFile() }
    if (action === 'order_set') {
      const p = a.patch && typeof a.patch === 'object' ? a.patch : null
      if (!p) return { ok: false, error: 'patch 必须是对象（order 数组 / enabled）' }
      return { ok: true, config: writeOrder(p), file: orderFile() }
    }
    if (action === 'outbound_get') {
      const cfg = gateSvc().readConfig()
      const st = gateSvc().inspect ? safeCall(() => gateSvc().inspect()) : null
      return { ok: true, config: cfg, status: st }
    }
    if (action === 'outbound_set') {
      const p = a.patch && typeof a.patch === 'object' ? a.patch : null
      if (!p) return { ok: false, error: 'patch 必须是对象（enabled / mode / channels / action / replyFallback / allowPhrases / qq）' }
      const cur = gateSvc().readConfig()
      const next = deepMerge(cur, p)
      const weakening = next.enabled === false || next.mode === 'shadow'
      if (weakening && a.confirm !== true) return { ok: false, error: '关闭总开关或切 shadow 要 confirm=true', needConfirm: true }
      const written = gateSvc().writeConfig(next)
      if (!written) return { ok: false, error: '写不进 安全闸门.json' }
      return { ok: true, config: gateSvc().readConfig(), note: '已写 安全闸门.json；QQ 代理热切换需界面保存或重启整壳' }
    }
    if (action === 'reply_get') {
      const p = replySvc().readPolicy()
      return { ok: true, policy: p, file: replySvc().POLICY_FILE }
    }
    if (action === 'reply_set') {
      const p = a.patch && typeof a.patch === 'object' ? a.patch : null
      if (!p) return { ok: false, error: 'patch 必须是对象' }
      const cur = replySvc().readPolicy()
      const next = deepMerge(cur, p)
      const saved = replySvc().writePolicy(next)
      return { ok: true, policy: replySvc().readPolicy(), file: replySvc().POLICY_FILE, saved }
    }
    if (action === 'relation_get') {
      const all = socialSvc().summary()
      return { ok: true, relation: all }
    }
    if (action === 'relation_set') {
      const p = a.patch && typeof a.patch === 'object' ? a.patch : null
      if (!p) return { ok: false, error: 'patch 必须是对象（key 或 channel/chatType/chatId，+ familiarity / affinity / note / preferredName 等）' }
      const r = socialSvc().savePerson(p)
      return r
    }
    if (action === 'emotion_set') {
      const p = a.patch && typeof a.patch === 'object' ? a.patch : null
      if (!p) return { ok: false, error: 'patch 必须是对象（label / intensity / cause）' }
      return socialSvc().setMood(p)
    }
    if (action === 'emotion_reset') return socialSvc().resetMood()
    if (action === 'qq_get') return qqGet()
    if (action === 'qq_autoload_set') return qqAutoLoadSet(a.patch, a.confirm)
    if (action === 'qq_routes_get') return qqRoutesSvc().status()
    if (action === 'qq_routes_add') {
      if (a.confirm !== true) return { ok: false, error: '新接入一条 QQ 聊天会建独立会话并改 routes，要 confirm=true', needConfirm: true }
      const p = a.patch && typeof a.patch === 'object' ? a.patch : {}
      const r = await qqRoutesSvc().add(p)
      return Object.assign({ ok: true }, r)
    }
    if (action === 'qq_routes_remove') {
      if (a.confirm !== true) return { ok: false, error: '移除 QQ 会话路由要 confirm=true（只解除路由，不删聊天记录）', needConfirm: true }
      const p = a.patch && typeof a.patch === 'object' ? a.patch : {}
      const r = await qqRoutesSvc().remove(p)
      return Object.assign({ ok: true }, r)
    }
    if (action === 'qq_routes_ensure') {
      if (a.confirm !== true) return { ok: false, error: '把共用路由迁成独立会话会建多条会话，要 confirm=true', needConfirm: true }
      const r = await qqRoutesSvc().ensureAll()
      return Object.assign({ ok: true }, r)
    }
    if (action === 'archive_status') {
      return { ok: true, status: archiveSvc().statusGet() }
    }
    if (action === 'archive_settings') {
      return { ok: true, settings: archiveSvc().settingsGet() }
    }
    if (action === 'archive_set') {
      const p = a.patch && typeof a.patch === 'object' ? a.patch : null
      if (!p) return { ok: false, error: 'patch 必须是对象（enabled / autoStart / intervalMs / source 等档案设置）' }
      if (p.enabled === false && a.confirm !== true) return { ok: false, error: '关闭聊天档案要 confirm=true', needConfirm: true }
      return archiveSvc().settingsSave(p)
    }
    if (action === 'archive_sync') {
      return await archiveSvc().syncOnce('manual')
    }
    if (action === 'sticker_list') {
      const all = stickerSvc().list()
      const lim = Math.max(1, Math.min(200, Number(a.count) || 40))
      return {
        ok: true,
        total: all.length,
        // category 必须带上：AI 下一步要按分类挑图 / 指定分类生成，只有图名没法定位。
        data: all.slice(0, lim).map((e) => ({ name: e.name, category: e.category, desc: e.desc, source: e.source })),
        dirs: stickerSvc().status().dirs
      }
    }
    if (action === 'sticker_status') return Object.assign({ ok: true }, stickerSvc().status())
    if (action === 'sticker_pick') {
      const hit = stickerSvc().pick(a.label || a.emotion || '', a.situation || '')
      if (!hit) return { ok: false, error: '图库里没有匹配的表情，可以换关键词或先生成一张' }
      return { ok: true, name: hit.name, file: hit.file, desc: hit.desc, source: hit.source }
    }
    if (action === 'sticker_generate') {
      // 没配 Key 不报死：直接退成「从图库挑」，并把怎么补 Key 说清楚（AI 一次调用总能拿到图）。
      // mode=pool 是「有 Key 也只想用现成图」：工具描述承诺了这条，别只认没 Key。
      const mode = String(a.mode || '').trim();
      const conf = stickerSvc().status().qwen || {}
      if (mode === 'pool' || !conf.configured) {
        const picked = stickerSvc().pickRandom(a.count || 4, a.category)
        return {
          ok: picked.length > 0,
          fromPool: true,
          note: picked.length
            ? (conf.configured ? '按 mode=pool 只从图库挑；要新画一张就去掉 mode' : '未配置千问 Key，已从图库挑；到社交工具条「表情包」里填一次 Key 就能生成新图')
            : '工作台图库是空的，也没配置千问 Key；先填 Key 或往 data\\stickers 放图',
          category: picked.length ? picked[0].category : '',
          files: picked.map((e) => e.file)
        }
      }
      return await stickerSvc().generate({
        label: a.label || a.emotion || '',
        prompt: a.prompt,
        count: a.count || 4,
        category: a.category,
        apiKey: a.apiKey,
        baseUrl: a.baseUrl,
        model: a.model
      })
    }
    if (action === 'order_probe') {
      return runNodeJson('工具/channel-send.mjs', ['探测', '--json'])
    }
    if (action === 'outbound_status') {
      const st = gateSvc().inspect ? gateSvc().inspect() : null
      return { ok: true, status: st, file: gateSvc().paths.config }
    }
    if (action === 'outbound_audit') {
      const file = gateSvc().paths.audit
      try {
        const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).slice(-30)
          .map((x) => { try { return JSON.parse(x) } catch { return { raw: x.slice(0, 300) } } })
        return { ok: true, file, rows: lines }
      } catch (e) {
        return { ok: true, file, rows: [], note: '还没有审计记录（或文件不存在）' }
      }
    }
    if (action === 'qq_reply_get') {
      return {
        ok: true,
        media: qqMediaSvc().settingsGet(),
        group: qqGroupSvc().settingsGet(),
      }
    }
    if (action === 'qq_reply_set') {
      const p = a.patch && typeof a.patch === 'object' ? a.patch : null
      if (!p) return { ok: false, error: 'patch 必须是对象（group / media）' }
      const results = {}
      if (p.group && typeof p.group === 'object') results.group = qqGroupSvc().settingsSave(p.group)
      if (p.media && typeof p.media === 'object') results.media = qqMediaSvc().settingsSave(p.media)
      if (!Object.keys(results).length) return { ok: false, error: 'patch 里没有 group / media' }
      return { ok: true, results, media: qqMediaSvc().settingsGet(), group: qqGroupSvc().settingsGet(), note: '已写 QQ群聊 / QQ能力 配置；运行中的服务需重载或重启整壳' }
    }
    if (action === 'wechat_get') {
      const r = await wechatSvc().settingsGet()
      return Object.assign({ ok: true }, r, { service: '微信通道' })
    }
    if (action === 'wechat_set') {
      const p = a.patch && typeof a.patch === 'object' ? a.patch : null
      if (!p) return { ok: false, error: 'patch 必须是对象（账号 / 群聊 / 原生功能 / 回复长度等鲸鲸设置字段）' }
      const r = await wechatSvc().settingsSave(p)
      return Object.assign({ ok: true }, r, { note: '已写微信通道配置；运行中的桥接需重载' })
    }
    if (action === 'console_status') {
      return consoleStatus()
    }
    if (action === 'overview') return overview()
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
  return { ok: false, error: '未知 action：' + action }
}

async function consoleStatus() {
  const cfg = bridgeSvc().readConfig() || {}
  let st = null
  try { st = await bridgeSvc().createService({}).status() } catch (e) { st = { ok: false, error: String((e && e.message) || e) } }
  if (st && typeof st === 'object') {
    delete st.credentials
    delete st.password
    delete st.passwordHint
  }
  return {
    ok: true,
    url: 'http://127.0.0.1:' + (Number(cfg.port) || 5099),
    enabled: cfg.enabled !== false,
    status: st,
    note: '控制台密码在界面「控制台」弹窗里显示；工具不把密码放进对话',
  }
}

function overview() {
  const q = qqGet()
  const gate = gateSvc().readConfig()
  const policy = replySvc().readPolicy()
  let rel = null
  try { rel = socialSvc().summary() } catch { rel = null }
  return {
    ok: true,
    order: readOrder(),
    qq: q.qqBridge,
    autoLoad: q.autoLoad,
    outbound: { enabled: gate.enabled, mode: gate.mode },
    reply: policy,
    relation: rel,
    console: { url: 'http://127.0.0.1:' + (Number((bridgeSvc().readConfig() || {}).port) || 5099) },
  }
}

// ---------- 6. 运维（派发巡检 / 自动维护） ----------

function opsAction(action, args) {
  const a = args || {}
  try {
    if (action === 'dispatch_list') return runNodeJson('工具/pet.mjs', ['待批准', '--json'])
    if (action === 'dispatch_approve' || action === 'dispatch_ignore') {
      if (a.confirm !== true) return { ok: false, error: '批准 / 忽略派发必须由用户明确点头，并传 confirm=true', needConfirm: true }
      const id = str(a.id)
      if (!id) return { ok: false, error: '要传待批准 id（先 dispatch_list）' }
      return runNode('工具/pet.mjs', [action === 'dispatch_approve' ? '批准' : '忽略', id])
    }
    if (action === 'watch') return runNodeJson('工具/watchdog.mjs', ['--json'])
    if (action === 'maintenance_status') return runNodeJson('工具/auto-maintain.mjs', ['status', '--json'])
    if (action === 'maintenance_run') {
      if (a.confirm !== true) return { ok: false, error: '跑自动维护会改记忆 / 索引，要 confirm=true', needConfirm: true }
      const what = str(a.what || a.target).toLowerCase()
      if (what !== 'tidy' && what !== 'inspect') return { ok: false, error: 'what 只能是 tidy / inspect' }
      return runNode('工具/auto-maintain.mjs', ['run', '--' + what], 180000)
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
  return { ok: false, error: '未知 action：' + action }
}

// ---------- 7. 会话（新对话） ----------

function petPanel() {
  const file = path.join(shellRoot(), 'scenarios', 'pet.json')
  const sc = readJson(file, null) || {}
  const panel = (sc.panels || []).find((p) => String(p.id || '') === 'pet-ai') || null
  return panel
}

async function conversationAction(action, args) {
  const a = args || {}
  try {
    if (action === 'info') {
      const panel = petPanel()
      const ids = new Set()
      for (const f of scenarioFiles()) {
        const sc = readJson(f, null)
        if (!sc) continue
        for (const p of (sc.panels || [])) {
          if (String(p.type || '') === 'harness' && p.sessionId) ids.add(String(p.sessionId))
        }
      }
      return {
        ok: true,
        main: panel ? { panelId: panel.id, sessionId: panel.sessionId, sessionTitle: panel.sessionTitle } : null,
        distinctSessions: Array.from(ids),
        count: ids.size,
      }
    }
    if (action === 'new') {
      if (a.confirm !== true) return { ok: false, error: '新建主会话会换掉所有场景的 AI 面板，必须由用户明确要求并传 confirm=true', needConfirm: true }
      const panel = petPanel()
      if (!panel || !panel.sessionId) return { ok: false, error: '找不到 pet-ai 主会话，不能换绑' }
      const oldId = String(panel.sessionId)
      const title = str(a.title) || ('胡闹的大肥鱼-对话-' + stamp())
      const created = await createSession(title)
      const m = String(created.stdout || '').match(/sessionId\s*=\s*(session-[0-9a-fA-F-]+)/)
      if (!created.ok || !m) return { ok: false, error: '建会话失败：' + (created.error || created.stdout || '没拿到 sessionId') }
      const newId = m[1]
      const mod = await import(pathToFileURL(path.join(shellRoot(), 'scripts', 'main-session-bind.mjs')).href + '?t=' + Date.now())
      const rebound = mod.rebind({
        shellRoot: shellRoot(),
        scenariosDir: path.join(shellRoot(), 'scenarios'),
        activeFile: path.join(dataDir(), '当前场景.json'),
        oldId,
        newId,
        newTitle: title,
        dry: false,
      })
      if (!rebound || !rebound.ok) return { ok: false, error: '换绑失败：' + ((rebound && rebound.err) || '未知'), oldId, newId }
      return { ok: true, oldId, newId, title, changed: rebound.changed, backups: rebound.backups, note: '所有场景已换到新会话；界面下一次切换 / 刷新整壳后显示' }
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
  return { ok: false, error: '未知 action：' + action }
}

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes())
}

function createSession(title) {
  return runNode('外壳/scripts/create-session.mjs', ['--title', title], 120000)
}

function safeCall(fn) {
  try { return fn() } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
}

function awaitMaybe(v) {
  return v && typeof v.then === 'function' ? v : Promise.resolve(v)
}

export {
  railMap,
  sceneConfig,
  sceneAbility,
  lifeAction,
  petAction,
  socialAction,
  opsAction,
  conversationAction,
  dshHome,
  shellRoot,
  dataDir,
}
