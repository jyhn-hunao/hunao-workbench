#!/usr/bin/env node
// @功能台 {"name":"技能进化","group":"记忆","freq":"常用","plain":"技能管理与自进化：技能列表 / 建议 / 草稿 / 回测 / 版本 / 回收站","why":"技能不再只靠手写：真对话里的坑能回到 SKILL.md，改之前先回测","label":"技能进化"}
/**
 * skill-evolution.mjs —— 技能管理与自进化（等价 dsh-mnemon 的 skills Source，落到本工作台）
 *
 * 为什么要有它：工作台的技能（`引擎数据/.dsh/skills/<名>/SKILL.md`）一直是手写的，
 * 写完就死；真对话里踩过的坑、纠正过的做法，回不到 SKILL.md。这套机制补上闭环：
 *   记录轨迹 → 打分够格 → 建议 → 草稿 → 回测 → 采纳（写回 SKILL.md 并留版本）
 *
 * 分工（别越层）：
 *   - 插件 `插件/技能进化/index.js` 只做采集：每轮把 steps 写进 `技能进化/待复盘/`，不碰 ledger
 *   - 本脚本是 ledger / evals / versions / trash 的唯一写入口（全部加锁）
 *   - 面板只读 + 调本脚本（`外壳/main.js` 的 skills:* IPC），渲染层不拼业务逻辑
 *
 * 数据根：`<DSH_HOME>/技能进化/`
 *   ledger.json        建议 / 草稿 / 复盘 / 版本 / 轨迹摘要 / 策略
 *   evals.json         用例 + 回测
 *   待复盘/            插件落盘的原始轨迹（收进来后进 轨迹/）
 *   轨迹/<id>.json     被收下的完整轨迹（steps + annotations）
 *   版本/<键>/<id>.md  历史 SKILL.md 正文
 *   回收站/<id>.json + 回收站/<id>/   删掉的技能（不是真删）
 *
 * 用法（详细见 `帮助`）：node 12-源码照搬\工具\skill-evolution.mjs 概览 --json
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

// 1. 常量：数据根与文件（DSH_HOME 与插件同一套算法，见插件 dshHome()）
const WORKBENCH = process.env.DSH_WORKBENCH_ROOT || path.resolve(HERE, '..')
function dshHome() {
  const fromEnv = process.env.DSH_HOME || process.env.DSH_CUSTOMER_HOME || ''
  if (fromEnv) return fromEnv
  return path.join(WORKBENCH, '引擎数据', '.dsh')
}
const DSH_HOME = dshHome()
const AGENTS_HOME = process.env.DSH_AGENTS_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '', '.agents')
const DATA = path.join(DSH_HOME, '技能进化')
const F_LEDGER = path.join(DATA, 'ledger.json')
const F_EVALS = path.join(DATA, 'evals.json')
const F_SETTINGS = path.join(DATA, '设置.json')
const D_PENDING = path.join(DATA, '待复盘')
const D_TRAJ = path.join(DATA, '轨迹')
const D_VERSION = path.join(DATA, '版本')
const D_TRASH = path.join(DATA, '回收站')
const F_LOCK = path.join(DATA, '.lock')
// 采集器插件：源在「插件\技能进化」，装到 profile 的 node_modules 才被引擎加载
const PLUGIN_SRC = path.join(WORKBENCH, '插件', '技能进化')
const PROFILE = path.join(DSH_HOME, 'profiles', 'web')
const PLUGIN_DEST = path.join(PROFILE, 'node_modules', 'dsh-skill-evolution')
const PATCH_FILE = path.join(PROFILE, 'cordis.patch.yml')
const PLUGIN_MARK = 'dsh-skill-evolution'

const SKILL_ROOTS = [
  { kind: 'project-dsh', rank: 100, where: '工作区/.dsh/skills' },
  { kind: 'project-agents', rank: 200, where: '工作区/.agents/skills' },
  { kind: 'user-dsh', rank: 400, where: '<DSH_HOME>/skills' },
  { kind: 'user-agents', rank: 500, where: '<AGENTS_HOME>/skills' },
]
const EVOLUTION_SIGNALS = ['correction', 'directive', 'tool-failure', 'approach-change', 'procedure', 'skill-gap', 'skill-misleading', 'success']
const OPEN_STATUSES = new Set(['pending', 'drafting', 'review'])
const DEFAULT_POLICY = { allowCreate: true, allowUpdate: true, minConfidence: 0.6, expiryDays: 7, maxPendingPerSession: 5 }
const DISMISS_COOLDOWN_MS = 6 * 60 * 60 * 1000
const MAX_TRAJ = 60
const MAX_VERSIONS = 30
const RUN_STALE_MS = 45 * 60 * 1000

// 2. 小工具：时间 / 哈希 / 读写 / 参数
const nowIso = () => new Date().toISOString()
const sha256 = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex')
const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n) + '…' : t }
const oneLine = (s, n) => clip(String(s == null ? '' : s).replace(/\r?\n/g, ' ').trim(), n)

function ensureDirs() {
  for (const d of [DATA, D_PENDING, D_TRAJ, D_VERSION, D_TRASH]) fs.mkdirSync(d, { recursive: true })
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}
function writeJson(file, value) {
  ensureDirs()
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, file)
}
// 技能正文用原子写，保留 UTF-8 无 BOM；换行沿用原文件的风格（新文件用 LF）
function writeText(file, text, eol) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const body = eol === '\r\n' ? String(text).replace(/\r?\n/g, '\r\n') : String(text).replace(/\r\n/g, '\n')
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, body, 'utf8')
  fs.renameSync(tmp, file)
}
const detectEol = (text) => (/\r\n/.test(String(text || '')) ? '\r\n' : '\n')

const argv = process.argv.slice(2)
const val = (k) => { const i = argv.indexOf(k); return i >= 0 ? String(argv[i + 1] || '') : '' }
const flag = (k) => argv.includes(k)
function inputJson() {
  const src = val('--输入')
  if (!src) throw new Error('缺 --输入 <文件|->')
  const txt = src === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(src, 'utf8')
  try { return JSON.parse(txt) } catch (e) { throw new Error('--输入 不是合法 JSON：' + oneLine(e.message, 120)) }
}
// 正文三写法：`-` 读 stdin；`@路径` 读文件；其它当内联文本（字面 \n 转真换行）
function bodyArg() {
  const src = val('--正文')
  if (!src) return ''
  if (src === '-') return fs.readFileSync(0, 'utf8')
  if (src.startsWith('@')) {
    const f = src.slice(1)
    if (!fs.existsSync(f)) throw new Error('正文文件不存在：' + f)
    return fs.readFileSync(f, 'utf8')
  }
  return src.replace(/\\n/g, '\n')
}
const out = (obj) => process.stdout.write(JSON.stringify(obj, null, 2) + '\n')
const say = (s) => process.stdout.write(String(s) + '\n')
function fail(msg, code = 1) { process.stderr.write(String(msg) + '\n'); process.exit(code) }

// 3. 锁：ledger / evals 的所有写走同一把文件锁（跨进程）
function lockTake() {
  ensureDirs()
  try {
    const fd = fs.openSync(F_LOCK, 'wx')
    fs.writeSync(fd, String(process.pid))
    fs.closeSync(fd)
    return true
  } catch (e) {
    // 上次进程死掉留下的锁：30 秒算过期，直接接管（不让人永远卡在「正在写」）
    try {
      const st = fs.statSync(F_LOCK)
      if (Date.now() - st.mtimeMs > 30000) { fs.unlinkSync(F_LOCK); return lockTake() }
    } catch { return lockTake() }
    return false
  }
}
function withLock(fn) {
  let got = false
  for (let i = 0; i < 60; i++) {
    if (lockTake()) { got = true; break }
    // 忙等 100ms：主线程不能 Atomics.wait，这里只要阻塞一小会儿
    const t0 = Date.now()
    while (Date.now() - t0 < 100) { /* 等锁 */ }
  }
  if (!got) throw new Error('技能进化正在被另一个进程写入，稍后再试')
  try { return fn() } finally { try { fs.unlinkSync(F_LOCK) } catch { /* 已不在 */ } }
}

// 4. 数据模型：ledger / evals（懒加载 + 兜底，坏文件不抛给用户）
function ledgerDefault() {
  return { version: 1, generation: 0, policy: { ...DEFAULT_POLICY }, suggestions: [], drafts: [], reviews: [], versions: [], trajectories: [], installs: [] }
}
function evalsDefault() { return { version: 1, cases: [], runs: [] } }
function ledger() {
  const j = readJson(F_LEDGER, null)
  const d = ledgerDefault()
  if (!j || typeof j !== 'object') return d
  return { ...d, ...j, policy: { ...d.policy, ...(j.policy || {}) } }
}
function saveLedger(l) { l.generation = (Number(l.generation) || 0) + 1; writeJson(F_LEDGER, l) }
function evals() {
  const j = readJson(F_EVALS, null)
  const d = evalsDefault()
  if (!j || typeof j !== 'object') return d
  return { ...d, ...j }
}
function saveEvals(e) { writeJson(F_EVALS, e) }

// 5. 技能名 / 键 / 路径
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
function validName(n) { return NAME_RE.test(String(n || '')) && String(n).length <= 64 }
function keyOf(root, name) { return root + ':' + name }
function splitKey(key) {
  const i = String(key || '').indexOf(':')
  if (i < 0) return { root: '', name: '' }
  return { root: String(key).slice(0, i), name: String(key).slice(i + 1) }
}
function safeDir(key) { return String(key).replace(/[:\\/]/g, '_').replace(/[^\w.\-]/g, '_') }

// 6. 技能目录：四根扫描（project 优先）
function rootsOf(workspace) {
  const out = []
  for (const r of SKILL_ROOTS) {
    let dir = ''
    if (r.kind === 'user-dsh') dir = path.join(DSH_HOME, 'skills')
    else if (r.kind === 'user-agents') dir = path.join(AGENTS_HOME, 'skills')
    else if (workspace) dir = path.join(workspace, r.kind === 'project-dsh' ? '.dsh' : '.agents', 'skills')
    if (!dir) continue
    out.push({ kind: r.kind, rank: r.rank, dir, where: r.where })
  }
  return out
}

// frontmatter：只认 name / description / disable-model-invocation / user-invocable
function parseFront(text) {
  const src = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const m = src.match(/^---\n([\s\S]*?)\n---\n?/)
  if (!m) return { front: {}, body: src, hasFront: false }
  const front = {}
  const lines = m[1].split('\n')
  let lastKey = ''
  for (const line of lines) {
    const kv = line.match(/^([A-Za-z0-9_\-]+)\s*:\s*(.*)$/)
    if (kv) {
      lastKey = kv[1]
      front[lastKey] = kv[2].replace(/^['"]|['"]$/g, '').trim()
    } else if (lastKey && /^\s+/.test(line)) {
      front[lastKey] = (front[lastKey] + ' ' + line.trim()).trim()
    }
  }
  return { front, body: src.slice(m[0].length), hasFront: true }
}
function invocationOf(front) {
  const dmi = String(front['disable-model-invocation'] || '').toLowerCase()
  const ui = String(front['user-invocable'] || '').toLowerCase()
  return { modelInvocable: !(dmi === 'true' || dmi === 'yes'), userInvocable: !(ui === 'false' || ui === 'no') }
}
function frontBlock(text) {
  const m = String(text || '').replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n?/)
  return m ? m[1] : ''
}
function hasFront(text) { return /^---\n/.test(String(text || '').replace(/\r\n/g, '\n')) }
function stitchFront(front, body) { return '---\n' + front + '\n---\n\n' + String(body || '').replace(/^\n+/, '') }
function withInvocation(text, want) {
  const src = String(text || '').replace(/\r\n/g, '\n')
  const m = src.match(/^---\n([\s\S]*?)\n---\n?/)
  const fm = m ? m[1] : ''
  const rest = m ? src.slice(m[0].length) : src
  const keep = fm.split('\n').filter((line) => !/^(disable-model-invocation|user-invocable)\s*:/i.test(line))
  const add = []
  if (want.modelInvocable === false) add.push('disable-model-invocation: true')
  if (want.userInvocable === false) add.push('user-invocable: false')
  const block = keep.concat(add).join('\n').replace(/\n{2,}/g, '\n')
  return '---\n' + block + '\n---\n' + rest.replace(/^\n+/, '\n')
}

// 扫描一个根：目录布局 `<root>/<name>/SKILL.md` 与单文件 `<root>/<name>.md`
function scanRoot(root) {
  const list = []
  let entries = []
  try { entries = fs.readdirSync(root.dir, { withFileTypes: true }) } catch { return list }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    let file = ''
    let layout = ''
    if (e.isDirectory()) { file = path.join(root.dir, e.name, 'SKILL.md'); layout = 'bundle' }
    else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) { file = path.join(root.dir, e.name); layout = 'file' }
    else continue
    let raw = ''
    try { raw = fs.readFileSync(file, 'utf8') } catch { continue }
    const { front } = parseFront(raw)
    const name = String(front.name || (layout === 'file' ? e.name.replace(/\.md$/, '') : e.name)).trim()
    if (!name) continue
    list.push({
      name,
      root: root.kind,
      rank: root.rank,
      path: file,
      layout,
      dir: layout === 'bundle' ? path.dirname(file) : root.dir,
      hash: sha256(raw),
      bytes: Buffer.byteLength(raw, 'utf8'),
      description: oneLine(front.description || '', 300),
      ...invocationOf(front),
      eol: detectEol(raw),
      mtime: fs.statSync(file).mtime.toISOString(),
    })
  }
  return list
}

// 目录视图：同名按 rank 生效，低优先的标 shadowedBy
function readCatalog(workspace) {
  const roots = rootsOf(workspace)
  const all = []
  for (const r of roots) for (const s of scanRoot(r)) all.push(s)
  // 键先算出来：后面比较遮蔽关系要用 winner.key，不能等到最后才补
  for (const s of all) s.key = keyOf(s.root, s.name)
  const best = new Map()
  for (const s of all) {
    const cur = best.get(s.name)
    if (!cur || s.rank < cur.rank) best.set(s.name, s)
  }
  for (const s of all) {
    const winner = best.get(s.name)
    if (winner && winner.key !== s.key && winner.rank <= s.rank) s.shadowedBy = winner.key
  }
  return { roots, skills: all, active: [...best.values()] }
}
function findSkill(catalog, key) {
  const s = catalog.skills.find((x) => x.key === key)
  if (!s) throw new Error('找不到技能：' + key + '（可能被删/改名了，刷新一次）')
  return s
}
function readSkillDoc(skill) {
  const raw = fs.readFileSync(skill.path, 'utf8')
  const { front, body } = parseFront(raw)
  return { ...skill, front, body, content: raw, hash: sha256(raw) }
}
function requireHash(skill, expected) {
  const cur = fs.readFileSync(skill.path, 'utf8')
  if (!expected || sha256(cur) !== expected) throw new Error(skill.name + ' 已被别处改过（hash 不一致）；刷新后重试，不覆盖别人的修改')
  return cur
}
function validateContent(content, name) {
  const { front } = parseFront(content)
  if (!front.name) throw new Error('SKILL.md 缺 frontmatter 的 name')
  if (front.name !== name) throw new Error('frontmatter 的 name（' + front.name + '）与技能名（' + name + '）不一致')
  if (!front.description || !front.description.trim()) throw new Error('SKILL.md 缺 frontmatter 的 description（模型靠它决定用不用）')
}

// 7. 版本：每次写都留一份，单技能最多 30 份，original 永久保留
function versionDir(key) { return path.join(D_VERSION, safeDir(key)) }
function recordVersion(l, key, content, reason, previous, links = {}) {
  const now = Date.now()
  const make = (body, why, extra, offset) => {
    const hash = sha256(body)
    const id = (now + offset).toString(36) + '-' + hash.slice(0, 8)
    const v = { id, skillKey: key, hash, bytes: Buffer.byteLength(body, 'utf8'), reason: why, createdAt: new Date(now + offset).toISOString(), ...extra }
    fs.mkdirSync(versionDir(key), { recursive: true })
    writeText(path.join(versionDir(key), id + '.md'), body, '\n')
    l.versions.unshift(v)
    return v
  }
  const existing = l.versions.filter((v) => v.skillKey === key)
  if (existing.length === 0 && previous !== undefined && sha256(previous) !== sha256(content)) make(previous, 'original', {}, 0)
  const version = make(content, reason, links, 1)
  const mine = l.versions.filter((v) => v.skillKey === key)
  if (mine.length > MAX_VERSIONS) {
    const removable = mine.filter((v) => v.reason !== 'original').slice(MAX_VERSIONS - 1)
    for (const old of removable) { try { fs.unlinkSync(path.join(versionDir(key), old.id + '.md')) } catch { /* 已不在 */ } }
    l.versions = l.versions.filter((v) => !removable.includes(v))
  }
  return version
}
function versionContent(v) { return fs.readFileSync(path.join(versionDir(v.skillKey), v.id + '.md'), 'utf8') }

// 自己实现递归复制：Windows 上 fs.cpSync 在「目标不存在」时会静默不复制（实测），
// 回收站是唯一一份备份，不能赌库的行为
function copyTree(src, dest) {
  const st = fs.statSync(src)
  if (st.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true })
    for (const name of fs.readdirSync(src)) copyTree(path.join(src, name), path.join(dest, name))
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(src, dest)
  }
}

// 8. 回收站：删技能 = 挪目录（可还原），不是 rm
function trashSkill(skill) {
  const id = nowIso().replace(/[^0-9]/g, '').slice(0, 14) + '-' + crypto.randomUUID().slice(0, 8)
  const target = path.join(D_TRASH, id)
  fs.mkdirSync(target, { recursive: true })
  const src = skill.layout === 'bundle' ? path.dirname(skill.path) : skill.path
  const storedAs = path.basename(src)
  if (skill.layout === 'bundle') {
    const dest = path.join(target, storedAs)
    copyTree(src, dest)
    // 复制完必须能读到 SKILL.md，否则宁可报错也别把正文弄丢
    if (!fs.existsSync(path.join(dest, 'SKILL.md'))) throw new Error('回收站复制失败（目录为空）：' + dest)
  } else {
    fs.copyFileSync(src, path.join(target, storedAs))
  }
  const meta = { id, name: skill.name, root: skill.root, layout: skill.layout, originalPath: src, storedAs, kind: skill.layout === 'file' ? 'file' : 'bundle', at: nowIso(), bytes: skill.bytes }
  writeJson(path.join(D_TRASH, id + '.json'), meta)
  fs.rmSync(src, { recursive: true, force: true })
  return meta
}
function trashEntries() {
  const list = []
  let files = []
  try { files = fs.readdirSync(D_TRASH).filter((f) => f.endsWith('.json')) } catch { return list }
  for (const f of files) {
    const j = readJson(path.join(D_TRASH, f), null)
    if (j && j.id) list.push(j)
  }
  return list.sort((a, b) => String(b.at).localeCompare(String(a.at)))
}

// 9. 策略与建议准入（dsh-mnemon 的 admitReview 等价）
function policyFrom(l) {
  const p = l.policy || {}
  const pick = (k, min, max) => {
    const v = p[k]
    return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : DEFAULT_POLICY[k]
  }
  return {
    allowCreate: p.allowCreate !== false,
    allowUpdate: p.allowUpdate !== false,
    minConfidence: pick('minConfidence', 0, 1),
    expiryDays: Math.round(pick('expiryDays', 1, 90)),
    maxPendingPerSession: Math.round(pick('maxPendingPerSession', 1, 20)),
  }
}
function expireSuggestions(l, now = new Date()) {
  for (const s of l.suggestions) {
    if (OPEN_STATUSES.has(s.status) && s.expiresAt && Date.parse(s.expiresAt) <= now.getTime()) {
      s.status = 'expired'
      s.updatedAt = now.toISOString()
    }
    // 起草时进程死掉会永远停在 drafting：15 分钟没人接手就当没发生
    if (s.status === 'drafting' && Date.parse(s.updatedAt || s.createdAt) < now.getTime() - 15 * 60 * 1000) {
      s.status = s.draftId ? 'review' : 'pending'
      s.updatedAt = now.toISOString()
      s.lastError = s.lastError || '起草超时（进程可能已重启）'
    }
  }
}
function cleanSignals(arr) {
  return [...new Set((arr || []).filter((v) => EVOLUTION_SIGNALS.includes(v)))]
}
function similarCase(cases, name, title, prompt) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}]/gu, '')
  const t = norm(title), p = norm(prompt)
  return cases.find((c) => c.skillName === name && (norm(c.title) === t || norm(c.prompt) === p))
}
function sameSuggestionSkill(l, s, catalog, skill) {
  if (s.skillKey === undefined) return true
  if (s.skillKey === skill.key) return true
  if (catalog.skills.some((x) => x.key === s.skillKey)) return false
  return true
}

function admitReview(ctx, input) {
  const { l, e, policy, catalog } = ctx
  const at = ctx.now.toISOString()
  const reviewId = crypto.randomUUID()
  const trajectoryId = crypto.randomUUID()
  const trajIn = input.trajectory || {}
  const stepIndexes = new Set((trajIn.steps || []).map((s) => s.index))
  const stepsOf = (arr) => [...new Set((arr || []).filter((v) => Number.isInteger(v) && stepIndexes.has(v)))].sort((a, b) => a - b)
  const allowed = (action) => (action === 'create' ? policy.allowCreate : policy.allowUpdate)
  const skipped = []
  const insertedRows = []
  let inserted = 0
  let updated = 0
  let casesAdded = 0

  expireSuggestions(l, ctx.now)
  const batch = new Map()
  for (const raw of input.suggestions || []) {
    const name = String(raw.skillName || '').trim()
    if (!validName(name)) { skipped.push({ skillName: name, action: raw.action, reason: 'invalid_name' }); continue }
    if (raw.action !== 'create' && raw.action !== 'update') { skipped.push({ skillName: name, action: String(raw.action), reason: 'invalid_action' }); continue }
    if (!String(raw.summary || '').trim() || !Number.isFinite(raw.confidence)) { skipped.push({ skillName: name, action: raw.action, reason: 'missing_or_invalid_fields' }); continue }
    if (!stepsOf(raw.steps).length) { skipped.push({ skillName: name, action: raw.action, reason: 'no_evidence' }); continue }
    const existing = catalog.active.find((s) => s.name === name)
    const action = existing ? 'update' : 'create'
    if (!allowed(action)) { skipped.push({ skillName: name, action, reason: 'suggestion_type_disabled' }); continue }
    if (raw.action === 'update' && !existing) { skipped.push({ skillName: name, action: raw.action, reason: 'unknown_skill' }); continue }
    const k = name + '::' + action
    if (!batch.has(k) || raw.confidence >= batch.get(k).confidence) batch.set(k, { ...raw, skillName: name, action })
  }

  const touched = []
  for (const p of batch.values()) {
    const confidence = Math.min(1, Math.max(0, Number(p.confidence)))
    const evidence = { trajectoryId, steps: stepsOf(p.steps) }
    if (confidence < policy.minConfidence) { skipped.push({ skillName: p.skillName, action: p.action, reason: 'low_confidence' }); continue }
    const skill = catalog.active.find((s) => s.name === p.skillName)
    const same = (s) => s.skillName === p.skillName && s.action === p.action && (!skill || sameSuggestionSkill(l, s, catalog, skill))
    const dismissed = l.suggestions.find((s) => same(s) && s.status === 'dismissed' && s.sourceSessionId === input.review.sessionId && ctx.now.getTime() - Date.parse(s.updatedAt) < DISMISS_COOLDOWN_MS)
    if (dismissed) { skipped.push({ skillName: p.skillName, action: p.action, reason: 'recently_dismissed' }); continue }
    const open = l.suggestions.find((s) => same(s) && OPEN_STATUSES.has(s.status))
    if (open) {
      open.evidence = [...open.evidence, evidence].slice(-12)
      open.signals = cleanSignals([...open.signals, ...(p.signals || [])])
      if (open.status === 'pending' && confidence >= open.confidence) {
        open.summary = clip(p.summary, 600)
        if (String(p.rationale || '').trim()) open.rationale = clip(p.rationale, 2000)
        open.confidence = confidence
        open.reviewId = reviewId
        if (skill) { open.skillKey = skill.key; open.skillFileHash = skill.hash }
        updated++
      } else skipped.push({ skillName: p.skillName, action: p.action, reason: open.status === 'pending' ? 'duplicate_lower_confidence' : 'in_progress' })
      open.updatedAt = at
      touched.push(open)
      continue
    }
    const row = {
      id: crypto.randomUUID(), skillName: p.skillName, action: p.action,
      ...(p.action === 'create' && p.targetRoot ? { targetRoot: p.targetRoot } : {}),
      summary: clip(p.summary, 600),
      ...(String(p.rationale || '').trim() ? { rationale: clip(p.rationale, 2000) } : {}),
      confidence, signals: cleanSignals(p.signals), evidence: [evidence],
      ...(skill ? { skillKey: skill.key, skillFileHash: skill.hash } : {}),
      sourceSessionId: input.review.sessionId,
      ...(input.review.sessionTitle ? { sourceSessionTitle: input.review.sessionTitle } : {}),
      reviewId, status: 'pending', createdAt: at, updatedAt: at,
      expiresAt: new Date(ctx.now.getTime() + policy.expiryDays * 86400000).toISOString(),
    }
    l.suggestions.unshift(row)
    insertedRows.push(row.id)
    touched.push(row)
    inserted++
  }

  // 每会话 pending 上限：超出的按「低置信 + 老」先过期
  const pendingMine = l.suggestions.filter((s) => s.status === 'pending' && s.sourceSessionId === input.review.sessionId)
  if (pendingMine.length > policy.maxPendingPerSession) {
    const excess = [...pendingMine].sort((a, b) => a.confidence - b.confidence || Date.parse(a.createdAt) - Date.parse(b.createdAt)).slice(0, pendingMine.length - policy.maxPendingPerSession)
    for (const s of excess) { s.status = 'expired'; s.updatedAt = at }
  }

  // 用例：复盘顺手把可复跑的检查项带进来（相似的不重复加，单技能上限 40）
  const caseIds = []
  for (const raw of input.cases || []) {
    const name = String(raw.skillName || '').trim()
    const title = clip(raw.title, 120)
    const prompt = clip(raw.prompt, 4000)
    const checks = (raw.checks || []).filter((c) => String(c.text || '').trim()).slice(0, 8).map((c) => ({ id: crypto.randomUUID(), text: clip(c.text, 300), must: c.must === true }))
    if (!validName(name) || !title || !prompt || !checks.length) { skipped.push({ skillName: name, reason: 'invalid_case' }); continue }
    if (!allowed(catalog.active.some((s) => s.name === name) ? 'update' : 'create')) { skipped.push({ skillName: name, reason: 'suggestion_type_disabled' }); continue }
    if (similarCase(e.cases, name, title, prompt)) { skipped.push({ skillName: name, reason: 'similar_case' }); continue }
    if (e.cases.filter((c) => c.skillName === name).length >= 40) { skipped.push({ skillName: name, reason: 'case_limit' }); continue }
    if (!checks.some((c) => c.must)) checks[0].must = true
    const sug = touched.find((s) => s.skillName === name)
    e.cases.unshift({ id: crypto.randomUUID(), skillName: name, title, prompt, checks, origin: { kind: 'review', trajectoryId, steps: stepsOf(raw.steps), ...(sug ? { suggestionId: sug.id } : {}) }, enabled: true, createdAt: at, updatedAt: at })
    caseIds.push(e.cases[0].id)
    casesAdded++
  }

  // 注解：只留合法 step + 合法 signal，且挂到提到它的建议上
  const annotations = (input.annotations || []).filter((a) => stepIndexes.has(a.step) && EVOLUTION_SIGNALS.includes(a.signal)).slice(0, 60).map((a) => {
    const linked = touched.filter((s) => s.evidence.some((r) => r.trajectoryId === trajectoryId && r.steps.includes(a.step))).map((s) => s.id)
    return { step: a.step, signal: a.signal, note: clip(a.note, 400), ...(linked.length ? { suggestionIds: linked } : {}) }
  })
  const outcome = input.review.outcome === 'error' ? 'error' : (touched.length > 0 || casesAdded > 0 ? 'suggested' : 'nothing')
  const trajectory = {
    ...trajIn, id: trajectoryId, annotations, annotationCount: annotations.length,
    signals: cleanSignals(annotations.map((a) => a.signal)),
    suggestionIds: touched.map((s) => s.id), caseIds, reviewId, outcome, pinned: false, createdAt: at,
    ...(input.review.summary ? { reviewSummary: clip(input.review.summary, 600) } : {}),
  }
  const summary = trajSummary(trajectory)

  // 轨迹上限：最多 60 条，被 open 建议引用的不删
  const cited = new Set(l.suggestions.filter((s) => OPEN_STATUSES.has(s.status)).flatMap((s) => (s.evidence || []).map((r) => r.trajectoryId)))
  l.trajectories.unshift(summary)
  const removed = []
  const over = l.trajectories.length - MAX_TRAJ
  if (over > 0) {
    const candidates = l.trajectories.filter((t) => !t.pinned && !cited.has(t.id)).slice(-over)
    for (const t of candidates) { removed.push(t.id); try { fs.unlinkSync(path.join(D_TRAJ, t.id + '.json')) } catch { /* 已不在 */ } }
    l.trajectories = l.trajectories.filter((t) => !removed.includes(t.id))
  }
  l.reviews.unshift({
    ...input.review, id: reviewId, outcome, suggestions: inserted + updated, cases: casesAdded, trajectoryId,
    ...(touched.length ? { suggestionIds: touched.map((s) => s.id) } : {}),
  })
  l.reviews = l.reviews.slice(0, 120)

  fs.mkdirSync(D_TRAJ, { recursive: true })
  writeJson(path.join(D_TRAJ, trajectoryId + '.json'), trajectory)
  return { result: { reviewId, trajectoryId, suggestionIds: touched.map((s) => s.id), createdSuggestionIds: insertedRows, inserted, updated, casesAdded, skipped }, removed }
}
function trajSummary(t) {
  return {
    id: t.id, sessionId: t.sessionId, sessionTitle: t.sessionTitle, workspace: t.workspace,
    startedAt: t.startedAt, endedAt: t.endedAt, stats: t.stats, score: t.score, signals: t.signals,
    annotationCount: t.annotationCount, suggestionIds: t.suggestionIds, caseIds: t.caseIds,
    reviewId: t.reviewId, outcome: t.outcome, pinned: !!t.pinned, createdAt: t.createdAt,
    reviewSummary: t.reviewSummary,
  }
}

// 10. 回测：起 / 进 / 完；打分口径与面板一致
function caseWeight(checks) { return checks.reduce((s, c) => s + (c.must ? 2 : 1), 0) }
function caseScore(entry, checksMap) {
  const w = caseWeight(entry.checks)
  const got = entry.checks.reduce((s, c) => s + (checksMap.get(c.id) ? (c.must ? 2 : 1) : 0), 0)
  const verdict = entry.checks.every((c) => !c.must || checksMap.get(c.id)) ? 'pass' : 'fail'
  return { score: w ? got / w : 0, verdict }
}
function runScore(results) {
  const usable = results.filter((r) => Number.isFinite(r.score))
  const errors = results.filter((r) => r.verdict === 'error').length
  if (!usable.length) return errors ? { errors } : {}
  return {
    passRate: usable.filter((r) => r.verdict === 'pass').length / usable.length,
    score: usable.reduce((s, r) => s + r.score, 0) / usable.length,
    ...(errors ? { errors } : {}),
  }
}
function staleRun(run, now = Date.now()) {
  if (run.status === 'running' && Date.parse(run.startedAt) < now - RUN_STALE_MS) {
    return { ...run, status: 'interrupted', finishedAt: run.finishedAt || new Date().toISOString(), error: run.error || '回测超过 45 分钟没结束；重跑一次' }
  }
  return run
}
function caseSignature(cases) {
  return JSON.stringify([...cases].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((c) => [c.id, c.skillName, c.title, c.prompt, c.context || '', c.enabled, c.requiresVision === true, c.checks.map((k) => [k.id, k.text, k.must])]))
}
// 自动采纳的严格对比：模型相同 / 用例全覆盖 / 逐条 fullyGraded / 不许回退
function compareRuns(cases, baseline, draft, casesHash) {
  const un = { outcome: 'unmeasured' }
  if (!cases.length) return un
  if (cases.some((c) => !c.enabled || c.requiresVision === true || !c.checks.length)) return un
  const ids = new Set(cases.map((c) => c.id))
  if (ids.size !== cases.length) return un
  if (!baseline || !draft || !baseline.model || !draft.model) return un
  if (baseline.model.provider !== draft.model.provider || baseline.model.model !== draft.model.model || (baseline.model.reasoningEffort || '') !== (draft.model.reasoningEffort || '')) return un
  const complete = (run) => {
    if (run.status !== 'completed' || run.casesHash !== casesHash || run.errors) return undefined
    if (run.caseIds.length !== ids.size || new Set(run.caseIds).size !== ids.size) return undefined
    if (run.results.length !== ids.size || (run.progress || {}).done !== ids.size) return undefined
    const map = new Map(run.results.map((r) => [r.caseId, r]))
    if (map.size !== ids.size) return undefined
    for (const c of cases) {
      const r = map.get(c.id)
      if (!r || r.fullyGraded !== true || r.verdict === 'error' || r.unmeasuredReason || r.error || !Number.isFinite(r.score)) return undefined
      const cm = new Map((r.checks || []).map((k) => [k.checkId, k.pass]))
      if (cm.size !== c.checks.length || c.checks.some((k) => typeof cm.get(k.id) !== 'boolean')) return undefined
      const expect = caseScore(c, cm)
      if (Math.abs(r.score - expect.score) > 1e-8 || r.verdict !== expect.verdict) return undefined
    }
    return map
  }
  const before = complete(baseline)
  const after = complete(draft)
  if (!before || !after) return un
  const b = cases.reduce((s, c) => s + before.get(c.id).score, 0) / cases.length
  const d = cases.reduce((s, c) => s + after.get(c.id).score, 0) / cases.length
  const regressed = cases.some((c) => {
    const left = before.get(c.id), right = after.get(c.id)
    const rm = new Map(right.checks.map((k) => [k.checkId, k.pass]))
    return right.score + 1e-8 < left.score || left.checks.some((k) => k.pass && !rm.get(k.checkId))
  })
  return { outcome: regressed ? 'regressed' : 'not-worse', baselineScore: b, draftScore: d }
}

// 11. 概览 / 列表（面板首屏，压到一次 IPC 拿全）
function overview(workspace) {
  const l = ledger()
  const e = evals()
  const catalog = readCatalog(workspace)
  expireSuggestions(l)
  const now = Date.now()
  const pendingFiles = (() => { try { return fs.readdirSync(D_PENDING).filter((f) => f.endsWith('.json')) } catch { return [] } })()
  const runs = e.runs.map((r) => staleRun(r, now))
  const attention = []
  for (const s of l.suggestions.filter((x) => x.status === 'pending')) attention.push({ kind: 'suggestion', id: s.id, skillName: s.skillName, title: oneLine(s.summary, 90), at: s.updatedAt })
  for (const d of l.drafts.filter((x) => x.status === 'ready')) attention.push({ kind: 'draft', id: d.id, skillName: d.skillName, title: oneLine(d.notes || d.skillName, 90), at: d.updatedAt })
  const finished = runs.filter((r) => r.status === 'completed' && r.target.kind === 'current' && r.score !== undefined)
  for (const name of new Set(finished.map((r) => r.skillName))) {
    const arr = finished.filter((r) => r.skillName === name)
    if (arr.length >= 2 && arr[0].score < arr[1].score - 0.05) attention.push({ kind: 'regression', id: arr[0].id, skillName: name, title: Math.round(arr[1].score * 100) + ' → ' + Math.round(arr[0].score * 100), at: arr[0].finishedAt || arr[0].startedAt })
  }
  attention.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  return {
    ok: true,
    dataRoot: DATA,
    workspace: workspace || '',
    policy: policyFrom(l),
    counts: {
      skills: catalog.active.length,
      shadowed: catalog.skills.length - catalog.active.length,
      pending: l.suggestions.filter((s) => s.status === 'pending').length,
      drafting: l.suggestions.filter((s) => s.status === 'drafting').length,
      drafts: l.drafts.filter((d) => d.status === 'ready').length,
      trajectories: l.trajectories.length,
      toReview: pendingFiles.length,
      cases: e.cases.filter((c) => c.enabled).length,
      runsRunning: runs.filter((r) => r.status === 'running').length,
      trash: trashEntries().length,
      versions: l.versions.length,
    },
    ...(l.reviews[0] ? { lastReviewAt: l.reviews[0].at } : {}),
    attention: attention.slice(0, 20),
    reviews: l.reviews.slice(0, 10),
  }
}

function skillList(workspace) {
  const catalog = readCatalog(workspace)
  const l = ledger()
  const e = evals()
  expireSuggestions(l)
  const stats = {}
  for (const s of catalog.skills) {
    if (stats[s.name]) continue
    const loaded = catalog.active.find((x) => x.name === s.name)
    stats[s.name] = {
      open: l.suggestions.filter((x) => x.skillName === s.name && OPEN_STATUSES.has(x.status)).length,
      cases: e.cases.filter((c) => c.skillName === s.name && c.enabled).length,
      versions: l.versions.filter((v) => v.skillKey === (loaded ? loaded.key : '')).length,
    }
    const last = e.runs.find((r) => r.skillName === s.name && r.status === 'completed' && r.target.kind === 'current' && r.target.hash === (loaded && loaded.hash))
    if (last) { if (last.passRate !== undefined) stats[s.name].lastPassRate = last.passRate; if (last.score !== undefined) stats[s.name].lastScore = last.score; stats[s.name].lastRunAt = last.finishedAt }
  }
  return {
    ok: true, workspace: workspace || '', dataRoot: DATA,
    roots: catalog.roots.map((r) => ({ kind: r.kind, dir: r.dir, exists: fs.existsSync(r.dir) })),
    skills: catalog.skills.map((s) => ({
      key: s.key, name: s.name, root: s.root, path: s.path, layout: s.layout, dir: s.dir,
      hash: s.hash, bytes: s.bytes, description: s.description, mtime: s.mtime,
      modelInvocable: s.modelInvocable, userInvocable: s.userInvocable,
      shadowedBy: s.shadowedBy || '', stats: stats[s.name] || {},
    })).sort((a, b) => (a.shadowedBy ? 1 : 0) - (b.shadowedBy ? 1 : 0) || a.name.localeCompare(b.name)),
  }
}

// 12. 命令实现：技能读写
function cmdCreate() {
  const name = val('--名')
  if (!validName(name)) throw new Error('技能名只能是小写字母 / 数字 / 单连字符（≤64）')
  const workspace = val('--工作区')
  const rootKind = val('--根') || 'user-dsh'
  const roots = rootsOf(workspace)
  const root = roots.find((r) => r.kind === rootKind)
  if (!root) throw new Error('未知技能根：' + rootKind + '（可选 ' + roots.map((r) => r.kind).join(' / ') + '）')
  const catalog = readCatalog(workspace)
  if (catalog.skills.some((s) => s.name === name)) throw new Error(name + ' 已存在（' + catalog.skills.find((s) => s.name === name).key + '）')
  const desc = oneLine(val('--描述'), 300) || '（还没写 description：模型不知道什么时候用它，赶紧补）'
  const body = bodyArg() || defaultSkill(name, desc)
  // 正文两种写法都收：完整 SKILL.md（含 frontmatter）直接用；只给正文就用 --描述 拼头
  const content = hasFront(body)
    ? body
    : stitchFront('name: ' + name + '\ndescription: ' + desc, String(body).trim())
  validateContent(content, name)
  return withLock(() => {
    const file = path.join(root.dir, name, 'SKILL.md')
    if (fs.existsSync(file) || fs.existsSync(path.join(root.dir, name + '.md'))) throw new Error(name + ' 已存在于 ' + rootKind)
    writeText(file, content, '\n')
    const l = ledger()
    const v = recordVersion(l, keyOf(rootKind, name), content, 'create')
    saveLedger(l)
    return { ok: true, key: keyOf(rootKind, name), path: file, version: v.id }
  })
}
function defaultSkill(name, desc) {
  return ['# ' + name, '', desc, '', '1. 先读场景 §〇 接手。', '2. 按步骤做，做完把结论写回 §〇。', ''].join('\n')
}
function cmdSave() {
  const key = val('--键')
  const workspace = val('--工作区')
  return withLock(() => {
    const catalog = readCatalog(workspace)
    const skill = findSkill(catalog, key)
    const previous = requireHash(skill, val('--预期hash'))
    let content = bodyArg()
    if (!content) throw new Error('缺 --正文 <文本|@文件|->')
    // 只给正文时沿用磁盘上现有的 frontmatter（改内容不必每次把 name/description 抄一遍）
    if (!hasFront(content)) content = stitchFront(frontBlock(previous), content)
    validateContent(content, skill.name)
    writeText(skill.path, content, detectEol(previous))
    const l = ledger()
    const v = recordVersion(l, key, content, 'edit', previous)
    saveLedger(l)
    return { ok: true, key, hash: sha256(content), version: v.id }
  })
}
function cmdInvocation() {
  const key = val('--键')
  const workspace = val('--工作区')
  const want = {}
  if (val('--模型')) want.modelInvocable = val('--模型') !== 'off'
  if (val('--用户')) want.userInvocable = val('--用户') !== 'off'
  return withLock(() => {
    const catalog = readCatalog(workspace)
    const skill = findSkill(catalog, key)
    const previous = requireHash(skill, val('--预期hash'))
    const cur = invocationOf(parseFront(previous).front)
    const content = withInvocation(previous, { modelInvocable: want.modelInvocable === undefined ? cur.modelInvocable : want.modelInvocable, userInvocable: want.userInvocable === undefined ? cur.userInvocable : want.userInvocable })
    validateContent(content, skill.name)
    writeText(skill.path, content, detectEol(previous))
    const l = ledger()
    recordVersion(l, key, content, 'invocation', previous)
    saveLedger(l)
    return { ok: true, key, hash: sha256(content), ...invocationOf(parseFront(content).front) }
  })
}
function cmdDelete() {
  const key = val('--键')
  const workspace = val('--工作区')
  return withLock(() => {
    const catalog = readCatalog(workspace)
    const skill = findSkill(catalog, key)
    const previous = requireHash(skill, val('--预期hash'))
    const l = ledger()
    if (!l.versions.some((v) => v.skillKey === key)) recordVersion(l, key, previous, 'original')
    const meta = trashSkill(skill)
    const at = nowIso()
    for (const s of l.suggestions) {
      if (s.skillKey === key && s.action === 'update' && OPEN_STATUSES.has(s.status)) { s.status = 'invalidated'; s.updatedAt = at }
    }
    saveLedger(l)
    return { ok: true, trashedTo: meta.id, name: skill.name }
  })
}
function cmdRestoreVersion() {
  const key = val('--键')
  const vid = val('--版本')
  const workspace = val('--工作区')
  return withLock(() => {
    const catalog = readCatalog(workspace)
    const skill = findSkill(catalog, key)
    const previous = requireHash(skill, val('--预期hash'))
    const l = ledger()
    const v = l.versions.find((x) => x.skillKey === key && x.id === vid)
    if (!v) throw new Error('找不到版本：' + vid)
    const content = versionContent(v)
    validateContent(content, skill.name)
    writeText(skill.path, content, detectEol(previous))
    recordVersion(l, key, content, 'restore', previous, { note: vid })
    saveLedger(l)
    return { ok: true, key, hash: sha256(content), from: vid }
  })
}

// 13. 命令实现：回收站
function cmdTrash(purge) {
  const id = val('--id')
  if (purge) {
    return withLock(() => {
      if (id) {
        const e = trashEntries().find((x) => x.id === id)
        if (!e) throw new Error('回收站里没有 ' + id)
        fs.rmSync(path.join(D_TRASH, id), { recursive: true, force: true })
        try { fs.unlinkSync(path.join(D_TRASH, id + '.json')) } catch { /* 已不在 */ }
        return { ok: true, purged: [id] }
      }
      const all = trashEntries()
      for (const e of all) {
        fs.rmSync(path.join(D_TRASH, e.id), { recursive: true, force: true })
        try { fs.unlinkSync(path.join(D_TRASH, e.id + '.json')) } catch { /* 已不在 */ }
      }
      return { ok: true, purged: all.map((x) => x.id) }
    })
  }
  if (!id) return { ok: true, entries: trashEntries() }
  const workspace = val('--工作区')
  return withLock(() => {
    const entry = trashEntries().find((x) => x.id === id)
    if (!entry) throw new Error('回收站里没有 ' + id)
    const name = val('--名') || entry.name
    if (!validName(name)) throw new Error('名字不合法：' + name)
    const rootKind = val('--根') || entry.root
    if (!SKILL_ROOTS.some((r) => r.kind === rootKind)) throw new Error('未知技能根：' + rootKind)
    const root = rootsOf(workspace).find((r) => r.kind === rootKind)
    if (!root) throw new Error('这个根在当前工作区不可用：' + rootKind)
    const dir = path.join(root.dir, entry.kind === 'file' ? name + '.md' : name)
    if (fs.existsSync(dir)) throw new Error('目标位置已有同名技能：' + dir)
    const from = path.join(D_TRASH, id, entry.storedAs || path.basename(entry.originalPath))
    if (!fs.existsSync(from)) throw new Error('回收站里的正文不见了：' + from)
    fs.mkdirSync(path.dirname(dir), { recursive: true })
    if (entry.kind === 'file') {
      let content = fs.readFileSync(from, 'utf8')
      if (name !== entry.name) content = setFrontName(content, name)
      writeText(dir, content, detectEol(content))
    } else {
      const dest = path.join(root.dir, name)
      copyTree(path.join(D_TRASH, id, entry.storedAs || path.basename(entry.originalPath)), dest)
      if (name !== entry.name) {
        const f = path.join(dest, 'SKILL.md')
        writeText(f, setFrontName(fs.readFileSync(f, 'utf8'), name), '\n')
      }
    }
    fs.rmSync(path.join(D_TRASH, id), { recursive: true, force: true })
    try { fs.unlinkSync(path.join(D_TRASH, id + '.json')) } catch { /* 已不在 */ }
    const l = ledger()
    const key = keyOf(rootKind, name)
    const target = entry.kind === 'file' ? dir : path.join(dir, 'SKILL.md')
    recordVersion(l, key, fs.readFileSync(target, 'utf8'), 'restore')
    saveLedger(l)
    return { ok: true, key, path: target }
  })
}
function setFrontName(text, name) {
  const src = String(text || '').replace(/\r\n/g, '\n')
  const m = src.match(/^---\n([\s\S]*?)\n---\n?/)
  if (!m) return '---\nname: ' + name + '\ndescription: （待补）\n---\n\n' + src
  const fm = m[1].split('\n').map((line) => (/^name\s*:/i.test(line) ? 'name: ' + name : line)).join('\n')
  return '---\n' + fm + '\n---\n' + src.slice(m[0].length)
}

// 14. 命令实现：轨迹（插件落盘的待复盘 + 已收进 ledger 的）
function pendingFiles() {
  try { return fs.readdirSync(D_PENDING).filter((f) => f.endsWith('.json')).sort() } catch { return [] }
}
function cmdTraj(collect) {
  const id = val('--id')
  if (id) {
    const file = path.join(D_TRAJ, id + '.json')
    if (!fs.existsSync(file)) throw new Error('找不到轨迹：' + id)
    return readJson(file, null)
  }
  if (collect) {
    // 把 待复盘/ 里的原始轨迹收进 ledger（不是建建议），去重后清空目录
    return withLock(() => {
      const l = ledger()
      const got = []
      for (const f of pendingFiles()) {
        const j = readJson(path.join(D_PENDING, f), null)
        if (!j || !j.id) { try { fs.unlinkSync(path.join(D_PENDING, f)) } catch { /* 坏文件 */ } continue }
        if (l.trajectories.some((t) => t.id === j.id)) { try { fs.unlinkSync(path.join(D_PENDING, f)) } catch { /* 已收过 */ } continue }
        fs.mkdirSync(D_TRAJ, { recursive: true })
        writeJson(path.join(D_TRAJ, j.id + '.json'), j)
        l.trajectories.unshift(trajSummary(j))
        got.push(j.id)
        try { fs.unlinkSync(path.join(D_PENDING, f)) } catch { /* 收完删掉 */ }
      }
      if (got.length) saveLedger(l)
      return { ok: true, collected: got.length, ids: got }
    })
  }
  const l = ledger()
  const now = Date.now()
  const pend = pendingFiles().map((f) => {
    const j = readJson(path.join(D_PENDING, f), null) || {}
    return { id: j.id || f.replace(/\.json$/, ''), sessionId: j.sessionId, sessionTitle: j.sessionTitle, turn: j.turn, stats: j.stats, score: j.score, signals: j.signals, startedAt: j.startedAt, endedAt: j.endedAt, pending: true }
  })
  return {
    ok: true,
    toReview: pend,
    collected: l.trajectories.map((t) => ({ ...t, status: staleTraj(t, now) })),
    policy: policyFrom(l),
  }
}
function staleTraj(t, now) {
  if (t.expiresAt && Date.parse(t.expiresAt) <= now) return 'expired'
  return t.reviewed ? 'reviewed' : 'open'
}

// 15. 命令实现：复盘批（写轨迹 + 建议 + 用例，一个入口）
function cmdReviewBatch() {
  const input = inputJson()
  if (!input.review || !input.trajectory || !Array.isArray(input.trajectory.steps)) throw new Error('输入需要 review + trajectory(steps[])')
  input.review.sessionId = oneLine(input.review.sessionId || input.trajectory.sessionId, 120)
  if (!input.review.sessionId) throw new Error('缺 sessionId（不知道是哪一轮，建议没法归因）')
  return withLock(() => {
    const l = ledger()
    const e = evals()
    const catalog = readCatalog(val('--工作区') || input.trajectory.workspace || '')
    const r = admitReview({ l, e, policy: policyFrom(l), catalog, now: new Date() }, input)
    saveEvals(e)
    saveLedger(l)
    return { ok: true, ...r }
  })
}

// 16. 命令实现：建议
function cmdSuggestions() {
  const l = ledger()
  expireSuggestions(l)
  const id = val('--id')
  if (!id) {
    const status = val('--状态')
    const list = status ? l.suggestions.filter((s) => s.status === status) : l.suggestions
    return { ok: true, policy: policyFrom(l), suggestions: list.slice(0, 200) }
  }
  const s = l.suggestions.find((x) => x.id === id)
  if (!s) throw new Error('找不到建议：' + id)
  const traj = (s.evidence || []).flatMap((r) => {
    const f = path.join(D_TRAJ, r.trajectoryId + '.json')
    if (!fs.existsSync(f)) return []
    const t = readJson(f, null)
    return t ? [{ id: t.id, sessionTitle: t.sessionTitle, steps: (t.steps || []).filter((st) => r.steps.some((i) => Math.abs(i - st.index) <= 1)), annotations: t.annotations || [] }] : []
  })
  return { ok: true, suggestion: s, trajectories: traj, drafts: l.drafts.filter((d) => d.suggestionId === id) }
}
function cmdSuggestionAct(action) {
  const id = val('--id')
  const act = action || val('--动作')
  const status = val('--状态')
  return withLock(() => {
    const l = ledger()
    expireSuggestions(l)
    const s = l.suggestions.find((x) => x.id === id)
    if (!s) throw new Error('找不到建议：' + id)
    const at = nowIso()
    if (act === '弃' || act === 'dismiss') {
      if (!OPEN_STATUSES.has(s.status)) throw new Error('这条建议已经是 ' + s.status)
      if (s.status === 'drafting') throw new Error('正在起草，等它写完再处理')
      s.status = 'dismissed'
      for (const d of l.drafts) if (d.suggestionId === id && d.status === 'ready') { d.status = 'discarded'; d.updatedAt = at }
    } else if (act === '删' || act === 'delete') {
      if (s.status === 'drafting') throw new Error('正在起草，等它写完再处理')
      l.suggestions = l.suggestions.filter((x) => x.id !== id)
      l.drafts = l.drafts.filter((d) => d.suggestionId !== id)
    } else if (status) {
      if (!['pending', 'drafting', 'review'].includes(status)) throw new Error('状态不允许：' + status)
      if (status === 'drafting' && !['pending', 'review'].includes(s.status)) throw new Error('只有开放的建议能标起草')
      s.status = status
      if (status === 'drafting') delete s.lastError
      if (status === 'pending' && s.status === 'review') delete s.draftId
    } else throw new Error('缺 --动作 弃|删 或 --状态')
    s.updatedAt = at
    saveLedger(l)
    return { ok: true, suggestion: s }
  })
}

// 17. 命令实现：草稿
function cmdDrafts() {
  const l = ledger()
  const id = val('--id')
  if (!id) return { ok: true, drafts: l.drafts.slice(0, 200).map((d) => ({ ...d, hash: sha256(d.content) })), suggestions: l.suggestions.slice(0, 100) }
  const d = l.drafts.find((x) => x.id === id)
  if (!d) throw new Error('找不到草稿：' + id)
  return { ok: true, draft: { ...d, hash: sha256(d.content) }, runs: (d.runIds || []).flatMap((rid) => { const r = evals().runs.find((x) => x.id === rid); return r ? [staleRun(r)] : [] }) }
}
function cmdDraftSave() {
  const input = inputJson()
  if (!validName(input.skillName)) throw new Error('缺合法 skillName')
  return withLock(() => {
    const l = ledger()
    const e = evals()
    const catalog = readCatalog(val('--工作区') || '')
    const now = new Date()
    const prior = input.draftId ? l.drafts.find((d) => d.id === input.draftId) : undefined
    if (input.draftId && !prior) throw new Error('找不到草稿：' + input.draftId)
    const sug = input.suggestionId ? l.suggestions.find((s) => s.id === input.suggestionId) : undefined
    if (input.suggestionId && !sug) throw new Error('找不到建议：' + input.suggestionId)
    if (sug && sug.skillName !== input.skillName) throw new Error('建议属于另一个技能')
    const loaded = catalog.active.find((s) => s.name === input.skillName)
    if (input.expectedBaseHash !== undefined && (loaded ? loaded.hash : null) !== input.expectedBaseHash) throw new Error('技能在起草期间被改过；按当前文件重来')
    const content = String(input.content || '')
    validateContent(content, input.skillName)
    for (const d of l.drafts) if (d.status === 'ready' && d.skillName === input.skillName && d.suggestionId === input.suggestionId) { d.status = 'discarded'; d.updatedAt = now.toISOString() }
    const draft = {
      id: crypto.randomUUID(),
      ...(input.suggestionId ? { suggestionId: input.suggestionId } : {}),
      skillName: input.skillName,
      action: loaded ? 'update' : 'create',
      ...(loaded ? { baseKey: loaded.key, baseHash: loaded.hash } : { targetRoot: input.targetRoot || (sug && sug.targetRoot) || 'user-dsh' }),
      content,
      notes: clip(input.notes || '', 2000),
      changes: (input.changes || []).map((c) => clip(c, 300)).filter(Boolean).slice(0, 12),
      guidance: (input.guidance || []).map((c) => clip(c, 2000)).filter(Boolean).slice(-8),
      status: 'ready', runIds: [], createdAt: now.toISOString(), updatedAt: now.toISOString(),
    }
    l.drafts.unshift(draft)
    if (sug) { sug.status = 'review'; sug.draftId = draft.id; sug.updatedAt = now.toISOString(); delete sug.lastError }
    saveLedger(l)
    return { ok: true, draft }
  })
}
function cmdDraftAct(action) {
  const id = val('--id')
  const act = action || val('--动作')
  const content = bodyArg()
  return withLock(() => {
    const l = ledger()
    const d = l.drafts.find((x) => x.id === id)
    if (!d || d.status !== 'ready') throw new Error('只有待审的草稿能改/弃')
    if (act === '改' || act === 'edit') {
      if (!content) throw new Error('缺 --正文 <文件|->')
      validateContent(content, d.skillName)
      d.content = content
      d.updatedAt = nowIso()
    } else {
      d.status = 'discarded'
      d.updatedAt = nowIso()
      const s = l.suggestions.find((x) => x.id === d.suggestionId)
      if (s && s.status === 'review') { s.status = 'pending'; delete s.draftId; s.updatedAt = d.updatedAt }
    }
    saveLedger(l)
    return { ok: true, draft: d }
  })
}

// 18. 命令实现：用例
function cmdCases(remove) {
  const e = evals()
  const name = val('--技能')
  if (val('--id')) {
    const id = val('--id')
    if (remove || flag('删') || val('--动作') === 'delete') {
      return withLock(() => {
        const ev = evals()
        if (!ev.cases.some((c) => c.id === id)) throw new Error('找不到用例：' + id)
        ev.cases = ev.cases.filter((c) => c.id !== id)
        saveEvals(ev)
        return { ok: true, deleted: id }
      })
    }
    const c = e.cases.find((x) => x.id === id)
    if (!c) throw new Error('找不到用例：' + id)
    return { ok: true, case: c }
  }
  const enabled = e.cases.filter((c) => c.enabled && c.skillName === name)
  return { ok: true, cases: name ? e.cases.filter((c) => c.skillName === name) : e.cases.slice(0, 200), casesHash: enabled.length ? sha256(caseSignature(enabled)) : '' }
}
function cmdCaseSave() {
  const input = inputJson()
  if (!validName(input.skillName)) throw new Error('用例必须属于一个合法技能名')
  return withLock(() => {
    const e = evals()
    const existing = input.id ? e.cases.find((c) => c.id === input.id) : undefined
    if (input.id && !existing) throw new Error('找不到用例：' + input.id)
    if (!existing && e.cases.filter((c) => c.skillName === input.skillName).length >= 40) throw new Error('单技能最多 40 条用例')
    const title = clip(input.title, 120)
    const prompt = clip(input.prompt, 4000)
    if (!title || !prompt) throw new Error('用例要有标题和任务')
    const checks = (input.checks || []).map((c) => ({ id: (c.id || '').trim() || crypto.randomUUID(), text: clip(c.text, 300), must: c.must === true })).filter((c) => c.text).slice(0, 8)
    if (!checks.length) throw new Error('至少一条检查项')
    if (!checks.some((c) => c.must)) checks[0].must = true
    const at = nowIso()
    const entry = {
      id: existing ? existing.id : crypto.randomUUID(),
      skillName: input.skillName, title, prompt,
      ...(String(input.context || '').trim() ? { context: clip(input.context, 4000) } : {}),
      ...(input.requiresVision === true ? { requiresVision: true } : {}),
      checks, origin: existing ? existing.origin : { kind: 'manual' },
      enabled: input.enabled === undefined ? (existing ? existing.enabled : true) : !!input.enabled,
      createdAt: existing ? existing.createdAt : at, updatedAt: at,
    }
    e.cases = existing ? e.cases.map((c) => (c.id === entry.id ? entry : c)) : [entry, ...e.cases]
    saveEvals(e)
    return { ok: true, case: entry }
  })
}

// 19. 命令实现：回测
function targetContent(workspace, skillName, target) {
  if (!target || target.kind === 'none') return { target: { kind: 'none' } }
  const l = ledger()
  if (target.kind === 'draft') {
    const d = l.drafts.find((x) => x.id === target.draftId)
    if (!d || d.skillName !== skillName) throw new Error('草稿不属于这个技能')
    return { content: d.content, target: { kind: 'draft', draftId: d.id, hash: sha256(d.content) } }
  }
  if (target.kind === 'version') {
    const v = l.versions.find((x) => x.id === target.versionId)
    if (!v) throw new Error('找不到版本：' + target.versionId)
    const content = versionContent(v)
    return { content, target: { kind: 'version', versionId: v.id, skillKey: v.skillKey, hash: v.hash } }
  }
  const catalog = readCatalog(workspace)
  const s = catalog.active.find((x) => x.name === skillName)
  if (!s) throw new Error(skillName + ' 现在没有文件可测（测草稿或空目标）')
  return { content: readSkillDoc(s).content, target: { kind: 'current', skillKey: s.key, hash: s.hash } }
}
function cmdRunStart() {
  const skillName = val('--技能')
  if (!validName(skillName)) throw new Error('缺 --技能 <名>')
  const ids = String(val('--用例') || '').split(',').map((s) => s.trim()).filter(Boolean)
  if (!ids.length) throw new Error('缺 --用例 <id,id>')
  const targetRaw = val('--目标') || 'current'
  let target = { kind: 'current' }
  if (targetRaw.startsWith('draft:')) target = { kind: 'draft', draftId: targetRaw.slice(6) }
  else if (targetRaw.startsWith('version:')) target = { kind: 'version', versionId: targetRaw.slice(8) }
  else if (targetRaw === 'none') target = { kind: 'none' }
  const workspace = val('--工作区')
  return withLock(() => {
    const e = evals()
    const cases = ids.map((id) => e.cases.find((c) => c.id === id && c.skillName === skillName)).filter(Boolean)
    if (cases.length !== ids.length || !cases.length) throw new Error('有 caseId 不属于这个技能，或不存在')
    const casesHash = sha256(caseSignature(cases))
    if (val('--用例hash') && val('--用例hash') !== casesHash) throw new Error('用例在回测开始前变了；重新选')
    const run = {
      id: crypto.randomUUID(), skillName, target, status: 'running',
      progress: { done: 0, total: cases.length }, caseIds: ids, casesHash,
      ...(val('--模型') ? { model: parseModel(val('--模型')) } : {}),
      results: [], startedAt: nowIso(),
    }
    // 目标正文一起存：回测期间技能被改也能证明当时测的是哪一版
    const res = targetContent(workspace, skillName, target)
    run.target = res.target
    e.runs.unshift(run)
    saveEvals(e)
    if (target.kind === 'draft') {
      const l = ledger()
      const d = l.drafts.find((x) => x.id === target.draftId)
      if (d) { d.runIds = [...d.runIds, run.id].slice(-12); saveLedger(l) }
    }
    return { ok: true, run }
  })
}
function parseModel(raw) {
  const s = String(raw || '')
  const i = s.indexOf('/')
  if (i < 0) return { provider: 'unknown', model: s }
  return { provider: s.slice(0, i), model: s.slice(i + 1) }
}
function cmdRunProgress() {
  const id = val('--id')
  const input = inputJson()
  if (!input.caseId) throw new Error('缺 caseId')
  return withLock(() => {
    const e = evals()
    const run = e.runs.find((x) => x.id === id)
    if (!run || run.status !== 'running') throw new Error('回测不在跑：' + id)
    if (!run.caseIds.includes(input.caseId)) throw new Error('这个 caseId 不在本次回测里')
    const checks = (input.checks || []).map((c) => ({ checkId: String(c.checkId || ''), pass: c.pass === true, note: clip(c.note || '', 300) })).filter((c) => c.checkId)
    const cm = new Map(checks.map((c) => [c.checkId, c.pass]))
    const entry = e.cases.find((c) => c.id === input.caseId)
    const graded = entry ? caseScore(entry, cm) : { score: Number(input.score) || 0, verdict: input.verdict === 'fail' ? 'fail' : 'pass' }
    const result = {
      caseId: input.caseId,
      steps: (input.steps || []).map((s) => clip(s, 400)).slice(0, 20),
      answer: clip(input.answer || '', 2000),
      checks, note: clip(input.note || '', 500),
      score: inputsScore(input.score, graded.score),
      verdict: input.verdict || graded.verdict,
      fullyGraded: input.fullyGraded === undefined ? true : !!input.fullyGraded,
      ...(input.unmeasuredReason ? { unmeasuredReason: input.unmeasuredReason } : {}),
      ...(input.error ? { error: clip(input.error, 500) } : {}),
    }
    run.results = [...run.results.filter((r) => r.caseId !== result.caseId), result]
    run.progress = { done: run.results.length, total: run.progress.total }
    saveEvals(e)
    return { ok: true, run: { id: run.id, progress: run.progress } }
  })
}
function inputsScore(given, computed) { return Number.isFinite(given) ? Math.min(1, Math.max(0, Number(given))) : computed }
function cmdRunFinish() {
  const id = val('--id')
  const status = val('--状态') || 'completed'
  return withLock(() => {
    const e = evals()
    const run = e.runs.find((x) => x.id === id)
    if (!run) throw new Error('找不到回测：' + id)
    if (run.status !== 'running') return { ok: true, run: staleRun(run) }
    run.status = status
    run.finishedAt = nowIso()
    if (val('--错误')) run.error = clip(val('--错误'), 500)
    if (run.results.length) { const s = runScore(run.results); delete run.passRate; delete run.score; Object.assign(run, s) }
    saveEvals(e)
    return { ok: true, run }
  })
}
function cmdRuns() {
  const e = evals()
  const name = val('--技能')
  const id = val('--id')
  if (id) {
    const run = e.runs.find((r) => r.id === id)
    if (!run) throw new Error('找不到回测：' + id)
    return { ok: true, run: staleRun(run) }
  }
  return { ok: true, runs: e.runs.filter((r) => !name || r.skillName === name).slice(0, 60).map((r) => staleRun(r)) }
}

// 20. 命令实现：采纳（写回 SKILL.md；自动采纳要过严格对比）
function cmdAdopt() {
  const id = val('--草稿')
  const workspace = val('--工作区')
  return withLock(() => {
    const l = ledger()
    const d = l.drafts.find((x) => x.id === id)
    if (!d || d.status !== 'ready') throw new Error('只有待审的草稿能采纳')
    let autoResult
    if (val('--自动') === 'on' || flag('--自动')) {
      const e = evals()
      const cases = e.cases.filter((c) => c.skillName === d.skillName && c.enabled)
      const casesHash = sha256(caseSignature(cases))
      const before = e.runs.find((r) => r.id === val('--基线'))
      const after = e.runs.find((r) => r.id === val('--回测'))
      autoResult = compareRuns(cases, before, after, casesHash)
      const sug = l.suggestions.find((s) => s.id === d.suggestionId)
      const draftHash = sha256(d.content)
      const ok = sug && sug.status === 'review' && sug.draftId === d.id && Date.parse(sug.expiresAt) > Date.now() &&
        val('--草稿hash') === draftHash && val('--用例hash') === casesHash &&
        before && after && before.skillName === d.skillName && after.skillName === d.skillName &&
        Date.parse(before.startedAt) >= Date.parse(d.createdAt) && Date.parse(after.startedAt) >= Date.parse(d.createdAt) &&
        after.target.kind === 'draft' && after.target.draftId === d.id && after.target.hash === draftHash &&
        (d.action === 'update' ? (before.target.kind === 'current' && before.target.hash === d.baseHash) : before.target.kind === 'none') &&
        autoResult.outcome === 'not-worse'
      if (!ok) throw new Error('草稿 / 用例 / 回测结果有变化，自动采纳需要人工审一次')
    }
    const catalog = readCatalog(workspace)
    let key, previous
    if (d.action === 'update') {
      const base = findSkill(catalog, d.baseKey)
      previous = requireHash(base, d.baseHash)
      writeText(base.path, d.content, detectEol(previous))
      key = base.key
    } else {
      const rootKind = val('--根') || d.targetRoot || 'user-dsh'
      const root = rootsOf(workspace).find((r) => r.kind === rootKind)
      if (!root) throw new Error('未知技能根：' + rootKind)
      if (catalog.active.some((s) => s.name === d.skillName)) throw new Error(d.skillName + ' 现在已存在；按 update 重起一次草稿')
      const file = path.join(root.dir, d.skillName, 'SKILL.md')
      if (fs.existsSync(file) || fs.existsSync(path.join(root.dir, d.skillName + '.md'))) throw new Error(d.skillName + ' 已存在于 ' + rootKind)
      writeText(file, d.content, '\n')
      key = keyOf(rootKind, d.skillName)
    }
    const v = recordVersion(l, key, d.content, 'evolution', previous, { draftId: d.id, ...(d.suggestionId ? { suggestionId: d.suggestionId } : {}) })
    d.status = 'adopted'
    d.updatedAt = nowIso()
    const sug = d.suggestionId ? l.suggestions.find((s) => s.id === d.suggestionId) : undefined
    if (sug) {
      sug.status = 'adopted'
      sug.updatedAt = d.updatedAt
      if (autoResult) {
        const event = { at: d.updatedAt, stage: 'adopted', ...(Number.isFinite(autoResult.baselineScore) ? { baselineScore: autoResult.baselineScore } : {}), ...(Number.isFinite(autoResult.draftScore) ? { draftScore: autoResult.draftScore } : {}) }
        sug.autoAdoption = [...(sug.autoAdoption || []), event].slice(-16)
      }
    }
    saveLedger(l)
    return { ok: true, key, version: v.id, ...(autoResult ? { auto: autoResult } : {}) }
  })
}

// 21. 待办：把「够格复盘 / 起草 / 跑回测」推到场景会话（文件留言，不阻塞）
function cmdTodo() {
  const scene = val('--场景') || '记忆'
  const kind = val('--类型') || '复盘'
  const id = val('--id')
  let text = ''
  if (kind === '起草' || kind === 'draft') {
    const l = ledger()
    const s = l.suggestions.find((x) => x.id === id)
    if (!s) throw new Error('找不到建议：' + id)
    text = '【技能进化】请起草建议 ' + id + '（技能 ' + s.skillName + '，' + (s.action === 'create' ? '新建' : '修改') + '）。\n' +
      '1. 读 `node 12-源码照搬\\工具\\skill-evolution.mjs 建议 看 --id ' + id + ' --json`：里面有证据轨迹、被纠正的那一步。\n' +
      '2. 按证据写完整 SKILL.md（含 frontmatter 的 name/description），落成草稿：\n' +
      '   `node 12-源码照搬\\工具\\skill-evolution.mjs 草稿存 --输入 <json>`，json 至少含 {skillName, suggestionId:"' + id + '", content, notes, changes:[…]}；修改类要带 expectedBaseHash（当前技能 hash）。\n' +
      '3. 写不出就从证据里挑最具体的一条，别编。'
    return { ok: true, todo: true, kind, msg: '已把起草任务推给「' + scene + '」', text, scene }
  }
  if (kind === '回测' || kind === 'run') {
    const l = ledger()
    const d = l.drafts.find((x) => x.id === id)
    const skillName = val('--技能') || (d ? d.skillName : '')
    if (!validName(skillName)) throw new Error('缺技能名')
    const e = evals()
    const cases = e.cases.filter((c) => c.skillName === skillName && c.enabled)
    if (!cases.length) throw new Error(skillName + ' 还没有用例：先在 建议 页让 AI 复盘产出用例')
    const target = d ? ('draft:' + d.id) : 'current'
    text = '【技能进化】请跑一轮回测：技能 ' + skillName + '，目标 ' + target + '，' + cases.length + ' 条用例。\n' +
      '1. 起：`node 12-源码照搬\\工具\\skill-evolution.mjs 回测起 --技能 ' + skillName + ' --用例 ' + cases.map((c) => c.id).join(',') + ' --目标 ' + target + ' --模型 <provider/model>`\n' +
      '2. 逐条：`回测进 --id <runId> --输入 <json>`（按用例的 checks 判 pass/fail，别自己改判定）\n' +
      '3. 收：`回测完 --id <runId> --状态 completed`\n' +
      '跑完在面板「回测」页能看到分数；低于基线就别采纳。'
    return { ok: true, todo: true, kind, msg: '已把回测任务推给「' + scene + '」', text, scene }
  }
  const n = pendingFiles().length
  if (!n) return { ok: true, todo: false, msg: '没有待复盘的轨迹' }
  const pend = pendingFiles().slice(0, 5).map((f) => readJson(path.join(D_PENDING, f), {}) || {})
  const lines = pend.map((t) => '- ' + String(t.sessionTitle || t.sessionId || '') + ' · ' + (t.stats ? ('轮 ' + t.stats.turns + ' / 工具 ' + t.stats.toolCalls + ' / 失败 ' + (t.stats.toolFailures || 0)) : '') + ' · ' + (t.signals || []).join(','))
  text = '【技能进化】有 ' + n + ' 条轨迹够格复盘（' + DATA.replace(/\\/g, '/') + '/待复盘）。' +
    '\n请读 `12-源码照搬\\工具\\skill-evolution.mjs` 的 `帮助`，按 `复盘批 --输入 <json>` 的格式落建议；没有值得沉淀的就回一句「无需进化」。' +
    '\n本次轨迹：\n' + lines.join('\n')
  // 发消息是纯文件追加：不阻塞面板，下一轮由记忆回响插件带进上下文
  try {
    const tool = path.join(HERE, 'send-message.mjs')
    if (fs.existsSync(tool)) spawnSync(process.execPath || 'node', [tool, '--to', scene, text], { windowsHide: true, stdio: 'ignore' })
  } catch { /* 留言失败不影响看板 */ }
  return { ok: true, todo: true, pending: n, scene, text }
}

// 22. 自检：结构 / 索引 / 四根 / 数据可解析
function cmdCheck() {
  const problems = []
  ensureDirs()
  const l = ledger()
  const e = evals()
  if (!Array.isArray(l.suggestions) || !Array.isArray(l.drafts) || !Array.isArray(l.versions)) problems.push('ledger.json 结构不对（suggestions/drafts/versions 要是数组）')
  if (!Array.isArray(e.cases) || !Array.isArray(e.runs)) problems.push('evals.json 结构不对（cases/runs 要是数组）')
  for (const v of l.versions) {
    if (!fs.existsSync(path.join(versionDir(v.skillKey), v.id + '.md'))) problems.push('版本正文丢了：' + v.skillKey + ' / ' + v.id)
  }
  const catalog = readCatalog(val('--工作区'))
  const roots = catalog.roots
  // 根不存在是正常状态（新建技能时才生成），只进提示，不算问题
  const notes = roots.filter((r) => !fs.existsSync(r.dir)).map((r) => '技能根还没建（新建即生成）：' + r.kind + ' → ' + r.dir)
  const pend = pendingFiles()
  for (const f of pend) {
    const j = readJson(path.join(D_PENDING, f), null)
    if (!j || !j.id) problems.push('待复盘里有坏文件：' + f)
  }
  return {
    ok: problems.length === 0,
    dataRoot: DATA,
    counts: { skills: catalog.active.length, suggestions: l.suggestions.length, drafts: l.drafts.length, versions: l.versions.length, cases: e.cases.length, runs: e.runs.length, trash: trashEntries().length, toReview: pend.length },
    roots: roots.map((r) => ({ kind: r.kind, dir: r.dir, exists: fs.existsSync(r.dir) })),
    problems,
    notes,
  }
}

// 22.5 采集器：装 / 卸 / 状态 / 设置
// 插件在引擎启动时加载，所以装完必须重启整壳；这里只管落位与登记，不碰引擎进程
function patchBody() {
  try { return fs.readFileSync(PATCH_FILE, 'utf8') } catch { return '' }
}
function settingsDoc() {
  const s = readJson(F_SETTINGS, null)
  const base = { enabled: true, threshold: 5, maxSteps: 40, keepDays: 14 }
  return s && typeof s === 'object' ? Object.assign(base, s) : base
}
function pluginInfo() {
  const installed = fs.existsSync(path.join(PLUGIN_DEST, 'index.js'))
  const registered = patchBody().includes(PLUGIN_MARK)
  const toReview = pendingFiles().length
  return {
    ok: true,
    installed, registered, active: installed && registered,
    plugin: PLUGIN_DEST, source: PLUGIN_SRC, patch: PATCH_FILE,
    settings: settingsDoc(), toReview,
    hint: installed && registered ? '已装并登记；改过插件或 patch 要重启整壳' : '未生效：先 `安装`',
  }
}
function ensurePatch() {
  const body = patchBody()
  if (body.includes(PLUGIN_MARK)) return false
  const block = [
    '',
    '# ---- 2026-11-26 技能进化采集器：按轮打分，够格就落「待复盘」交复盘（工具\\skill-evolution.mjs 安装）----',
    '- insert:',
    '    - id: skill-evolution',
    '      name: "' + PLUGIN_MARK + '"',
    '',
  ].join('\n')
  fs.writeFileSync(PATCH_FILE, body.replace(/\s*$/u, '\n') + block, 'utf8')
  return true
}
function cmdInstall() {
  if (!fs.existsSync(path.join(PLUGIN_SRC, 'index.js'))) throw new Error('插件源不存在：' + PLUGIN_SRC)
  if (!fs.existsSync(PROFILE)) throw new Error('profile 还没建（先启动过一次整壳）：' + PROFILE)
  fs.rmSync(PLUGIN_DEST, { recursive: true, force: true })
  fs.mkdirSync(PLUGIN_DEST, { recursive: true })
  for (const f of ['index.js', 'package.json']) {
    const src = path.join(PLUGIN_SRC, f)
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(PLUGIN_DEST, f))
  }
  ensureDirs()
  if (!fs.existsSync(F_SETTINGS)) writeJson(F_SETTINGS, settingsDoc())
  const added = ensurePatch()
  return Object.assign(pluginInfo(), { addedPatch: added, note: '已装。⚠ 重启整壳才生效（双击启动.vbs）；⛔ 不要只重启引擎' })
}
function cmdUninstall() {
  const body = patchBody()
  if (body.includes(PLUGIN_MARK)) {
    const cut = /\n# ---- 2026-11-26 技能进化采集器[^\n]*\n- insert:\n    - id: skill-evolution\n      name: "dsh-skill-evolution"\n?/u
    fs.writeFileSync(PATCH_FILE, body.replace(cut, '\n'), 'utf8')
  }
  return Object.assign(pluginInfo(), { note: '已从 patch 摘除（插件文件保留以便回装）；重启整壳后不再采集' })
}
function cmdSettings() {
  const cur = settingsDoc()
  const next = { enabled: cur.enabled, threshold: cur.threshold, maxSteps: cur.maxSteps, keepDays: cur.keepDays }
  const sw = val('--开关')
  if (sw) next.enabled = !/^(off|0|false|关|停)$/i.test(sw)
  const th = Number(val('--阈值'))
  if (Number.isFinite(th) && th > 0) next.threshold = Math.max(1, Math.min(12, Math.round(th)))
  const ms = Number(val('--步数'))
  if (Number.isFinite(ms) && ms > 0) next.maxSteps = Math.max(8, Math.min(200, Math.round(ms)))
  const kd = Number(val('--保留'))
  if (Number.isFinite(kd) && kd > 0) next.keepDays = Math.max(1, Math.min(120, Math.round(kd)))
  ensureDirs()
  writeJson(F_SETTINGS, next)
  return Object.assign(pluginInfo(), { saved: next, note: '设置已写；插件下一轮读文件时生效（不用重启）' })
}

// 23. 帮助
function usage() {
  return [
    'skill-evolution.mjs —— 技能管理与自进化（记录轨迹 / 建议 / 草稿 / 回测 / 版本 / 回收站）',
    '',
    '看：',
    '  概览 [--json]                         首页计数 + 待处理（面板首屏）',
    '  列表 [--json] [--工作区 <根>]          四个技能根里的全部技能（含被遮蔽的）',
    '  看 --键 <root:name> [--json]           正文 + 版本列表',
    '  版本 --键 <root:name>                  历史版本（不含正文）',
    '  版本看 --键 <k> --版本 <id>            某个版本的正文',
    '  用例 [--技能 <名>] [--json]',
    '  回测 [--技能 <名>] [--id <runId>] [--json]',
    '  轨迹 [--json]                          待复盘 + 已收的轨迹',
    '  轨迹看 --id <id>',
    '  回收站 [--json]                        已删技能（可还原）',
    '',
    '技能写（都会留版本 + 过 hash 栅栏）：',
    '  建 --名 <n> [--根 user-dsh] [--描述 "..."] [--正文 <file|->] [--工作区 <根>]',
    '  存 --键 <k> --预期hash <h> --正文 <file|->',
    '  用 --键 <k> --预期hash <h> [--模型 on|off] [--用户 on|off]    模型可调用 / /菜单可见',
    '  删 --键 <k> --预期hash <h>            进回收站（不 rm）',
    '  版本恢复 --键 <k> --版本 <id> --预期hash <h>',
    '  回收站恢复 --id <id> [--根 <root>] [--名 <n>]',
    '  回收站清空 [--id <id>]                真删（不可恢复）',
    '',
    '进化（模型/人调；输入都是 JSON）：',
    '  复盘批 --输入 <json|->                 写轨迹 + 建议 + 用例（admitReview 等价）',
    '  建议 [--状态 pending] [--json] / 建议看 --id <id>',
    '  建议 弃 --id <id> | 建议 删 --id <id> | 建议 标 --id <id> --状态 pending|drafting|review',
    '  草稿 [--id <id>] / 草稿存 --输入 <json> / 草稿改 --id <id> --正文 <file|-> / 草稿弃 --id <id>',
    '  用例存 --输入 <json> / 用例删 --id <id>',
    '  回测起 --技能 <n> --用例 <id,id> --目标 current|draft:<id>|version:<id>|none [--模型 provider/model]',
    '  回测进 --id <runId> --输入 <json>     逐个用例写结果',
    '  回测完 --id <runId> --状态 completed|error|interrupted',
    '  采纳 --草稿 <id> [--根 <root>] [--自动 --基线 <runId> --回测 <runId> --用例hash <h> --草稿hash <h>]',
    '  待办 [--场景 记忆]                    把够格复盘的轨迹推给场景会话',
    '  自检                                  数据根 / 结构 / 版本正文 / 技能根',
    '',
    '采集器（插件在引擎启动时加载，装完必须重启整壳）：',
    '  安装                                  插件落位 node_modules + 登记 cordis.patch.yml',
    '  卸载                                  从 patch 摘除（文件保留，可回装）',
    '  状态 [--json]                         装没装 / 登记没登记 / 设置 / 待复盘条数',
    '  设置 [--开关 on|off] [--阈值 5] [--步数 40] [--保留 14]   打分阈值与开关',
    '',
    '数据根：' + DATA,
  ].join('\n')
}

// 24. CLI 分派
function main() {
  const cmd = argv[0] || ''
  const sub = argv[1] || ''
  const jsonOut = flag('--json')
  try {
    if (!cmd || cmd === '帮助' || cmd === '--help') { say(usage()); process.exit(0) }
    if (cmd === '自检') return out(cmdCheck())
    if (cmd === '安装') return out(cmdInstall())
    if (cmd === '卸载') return out(cmdUninstall())
    if (cmd === '状态') return out(pluginInfo())
    if (cmd === '设置') return out(cmdSettings())
    if (cmd === '概览') {
      const o = overview(val('--工作区'))
      return jsonOut ? out(o) : say(['技能 ' + o.counts.skills + '（被遮蔽 ' + o.counts.shadowed + '）· 建议 ' + o.counts.pending + ' · 草稿 ' + o.counts.drafts + ' · 待复盘 ' + o.counts.toReview + ' · 用例 ' + o.counts.cases + ' · 回收站 ' + o.counts.trash, '数据根：' + o.dataRoot].join('\n'))
    }
    if (cmd === '列表') {
      const o = skillList(val('--工作区'))
      if (jsonOut) return out(o)
      return say(o.skills.map((s) => [s.key, s.shadowedBy ? '(被 ' + s.shadowedBy + ' 遮蔽)' : '', s.description].join(' · ')).join('\n') || '（没有技能）')
    }
    if (cmd === '看') {
      const catalog = readCatalog(val('--工作区'))
      const s = readSkillDoc(findSkill(catalog, val('--键')))
      const l = ledger()
      const o = { ok: true, skill: s, versions: l.versions.filter((v) => v.skillKey === s.key), suggestions: l.suggestions.filter((x) => x.skillName === s.name).slice(0, 20) }
      return jsonOut ? out(o) : say(s.content)
    }
    if (cmd === '建') return out(cmdCreate())
    if (cmd === '存') return out(cmdSave())
    if (cmd === '用') return out(cmdInvocation())
    if (cmd === '删') return out(cmdDelete())
    if (cmd === '版本') {
      if (sub === '看') {
        const l = ledger()
        const v = l.versions.find((x) => x.id === val('--版本') && x.skillKey === val('--键'))
        if (!v) throw new Error('找不到版本')
        return jsonOut ? out({ ok: true, version: v, content: versionContent(v) }) : say(versionContent(v))
      }
      if (sub === '恢复') return out(cmdRestoreVersion())
      const l = ledger()
      return out({ ok: true, versions: l.versions.filter((v) => v.skillKey === val('--键')) })
    }
    if (cmd === '回收站') return out(cmdTrash(false))
    if (cmd === '回收站恢复') return out(cmdTrash(false))
    if (cmd === '回收站清空') return out(cmdTrash(true))
    if (cmd === '轨迹') return out(cmdTraj(sub === '收'))
    if (cmd === '复盘批') return out(cmdReviewBatch())
    if (cmd === '建议') {
      if (sub === '看') return out(cmdSuggestions())
      if (sub === '弃' || sub === '删' || sub === '标') return out(cmdSuggestionAct(sub))
      return out(cmdSuggestions())
    }
    if (cmd === '建议看') return out(cmdSuggestions())
    if (cmd === '建议弃') return out(cmdSuggestionAct('弃'))
    if (cmd === '建议删') return out(cmdSuggestionAct('删'))
    if (cmd === '草稿') {
      if (sub === '存') return out(cmdDraftSave())
      if (sub === '改' || sub === '弃') return out(cmdDraftAct(sub))
      return out(cmdDrafts())
    }
    if (cmd === '草稿存') return out(cmdDraftSave())
    if (cmd === '用例') {
      if (sub === '存') return out(cmdCaseSave())
      if (sub === '删') return out(cmdCases(true))
      return out(cmdCases(false))
    }
    if (cmd === '用例存') return out(cmdCaseSave())
    if (cmd === '用例删') return out(cmdCases(true))
    if (cmd === '回测起') return out(cmdRunStart())
    if (cmd === '回测进') return out(cmdRunProgress())
    if (cmd === '回测完') return out(cmdRunFinish())
    if (cmd === '回测') return out(cmdRuns())
    if (cmd === '采纳') return out(cmdAdopt())
    if (cmd === '待办') return out(cmdTodo())
    fail('未知命令：' + cmd + '（`帮助` 看用法）', 2)
  } catch (e) {
    fail('✗ ' + String((e && e.message) || e), 1)
  }
}
main()
