#!/usr/bin/env node
// @功能台 {"name":"工位探针","group":"guard","freq":"weekly","plain":"检查一个 agent 多工位有没有接错：会话绑定 / 工位状态 / 八个工位各自注入什么","why":"绑错或注空都不报错，只会安静地记错桌子","label":"跑一遍"}
// 工位探针 —— 「一个 agent 多工位」的接线检查（2026-11-27）
//
// 为什么有它：改成 7 个面板共用一条会话以后，绑错 / 注空 / 注错工位**都不会报错**，
// 只会「安静地记错桌子」——唯一能感觉到的现象是「它怎么突然说起别的场景的事」。
// 所以把三件能自动判的事做成一条命令：
//   ① 绑定：除多项目管理外，所有对话面板必须指向同一条主会话（sessions.mjs --check 只核每条自洽，
//      查不出「本该是同一条却指向了不同」）；
//   ② 状态：data\当前场景.json 的 sessionId 必须等于那条主会话，否则工位卡与工位记忆注不进去；
//   ③ 注入：每个工位各预演一次，看 §〇 / 面板交接 / 近期 / 工位卡 / 串味 / 预算。
//   再拿真实流水（logs\memory-recall.jsonl）对账：哪些工位真跑过、有没有失败。
//
// 为什么不做「起引擎各发一句话」：那要第二个引擎共享同一份场景记忆根，并发写索引 / 会话落盘
// 的风险大于收益。注入文本由插件纯函数算出（preview），引擎只负责搬进上下文；预演对了 +
// 流水里有真实 scene 记录，就够判「注得对」。要看真机行为，重启整壳后在 8 个工位各说一句，
// 再跑本脚本看 ④ 的流水即可。
//
// 用法：
//   node 12-源码照搬\工具\workstation-probe.mjs                    # 人类读，有问题 exit 1
//   node 12-源码照搬\工具\workstation-probe.mjs --json             # 机器读
//   node 12-源码照搬\工具\workstation-probe.mjs --词 "B站关注"      # 带检索词预演「本轮相关条目」
//   node 12-源码照搬\工具\workstation-probe.mjs --home <DSH_HOME>   # 换 home（安装版 / 测试 home）
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] || d) : d }
const JSON_OUT = argv.includes('--json')

// 1. 三个路径（都能用参数 / env 覆盖；默认按源码布局推导）
const DSH = path.resolve(val('--home', process.env.DSH_HOME || path.join(ROOT, '引擎数据', '.dsh')))
const MEM = path.resolve(val('--记忆根', process.env.WORKBENCH_MEMORY_ROOT || path.join(DSH, '场景记忆')))
const STATE = path.resolve(val('--state', process.env.WORKBENCH_SCENE_STATE || path.join(ROOT, '外壳', 'data', '当前场景.json')))
// 插件按 env 找记忆根；本脚本自己设，并关掉它的日志 —— 预演不该产生注入流水 / 项目召回流水
process.env.DSH_HOME = DSH
process.env.WORKBENCH_MEMORY_ROOT = MEM
process.env.DSH_MEMORY_RECALL_NO_LOG = '1'

const QUERY = String(val('--词', val('--query', '')))

// 2. 场景目录（壳侧唯一真源）与注入器（引擎侧唯一实现）
const abil = require(path.join(ROOT, '外壳', 'scene-capability.js'))({
  dataDir: process.env.DSH_SHELL_DATA || path.join(ROOT, '外壳', 'data'),
  dshHome: DSH,
  reviewDir: '',
})
const scenes = abil.all()
const { preview, capOf, DEV_SCENES } = await import(pathToFileURL(path.join(ROOT, '插件', '记忆回响', 'index.js')).href)

// 3. 主会话：7 个工位的 mainSessionId 里出现次数最多的那条
//    ⛔ 不猜、不写死 id：换机器 / 换会话后自动跟上
const counts = new Map()
for (const s of scenes) {
  const id = String(s.mainSessionId || '')
  if (id) counts.set(id, (counts.get(id) || 0) + 1)
}
const mainEntry = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] || ['', 0]
const MAIN = mainEntry[0]

// 4. 面板绑定：除 multiProject（多项目管理，路由角色）外，都该指向主会话
function bindRows() {
  const dir = path.join(ROOT, '外壳', 'scenarios')
  const out = []
  let files = []
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('_')) } catch { return out }
  for (const f of files) {
    let j = null
    try { j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\uFEFF/, '')) } catch { continue }
    for (const p of j.panels || []) {
      if (!p.sessionId) continue
      out.push({
        scene: String(j.id || f.replace(/\.json$/, '')),
        panel: String(p.id || ''),
        title: String(p.title || p.id || ''),
        id: String(p.sessionId),
        kind: String(p.type || ''),
        multi: !!p.multiProject,
      })
    }
  }
  return out
}

// 5. 工位状态：壳写的 data\当前场景.json
//    sessionId 对不上 = 工位卡注不进去（engine 只认它自己那条会话来吃这条状态）
function stateCheck() {
  if (!fs.existsSync(STATE)) return { exists: false, probs: [], hard: 0 }
  let j = null
  try { j = JSON.parse(fs.readFileSync(STATE, 'utf8').replace(/^\uFEFF/, '')) } catch (e) {
    return { exists: true, bad: 'JSON 写坏了：' + String((e && e.message) || e), probs: [], hard: 1 }
  }
  const probs = []
  if (String(j.sessionId || '') !== MAIN) {
    probs.push({ hard: true, why: 'sessionId 是 ' + (j.sessionId || '(空)') + '，不是主会话 → 工位卡与工位记忆都注不进去' })
  }
  if (!String(j.card || '').includes('【当前工位：')) probs.push({ hard: true, why: 'card 为空或格式不对（注入的「当前工位」段会是空的）' })
  if (!j.sceneDir) probs.push({ hard: true, why: 'sceneDir 为空' })
  else if (!fs.existsSync(path.join(MEM, String(j.sceneDir)))) probs.push({ hard: true, why: '记忆目录不存在：' + path.join(MEM, String(j.sceneDir)) })
  if (Number.isFinite(j.at) && Date.now() - j.at > 3 * 24 * 3600 * 1000) {
    probs.push({ hard: false, why: '超过 3 天（引擎会当陈货丢掉，回落成按目录遍历顺序认场景）' })
  }
  const sc = scenes.find((s) => s.id === j.sceneId)
  if (sc && j.panel && String(j.panel) !== String(sc.mainPanel)) {
    probs.push({ hard: false, why: 'panel 写的是「' + j.panel + '」，该工位主面板 id 是「' + sc.mainPanel + '」→ 面板交接按 <id>.md 找，会读不到' })
  }
  return { exists: true, data: j, probs, hard: probs.filter((p) => p.hard).length }
}

// 6. 单工位预演：注入文本由插件纯函数算出，与真机同一份代码
//    串味判据：文本里出现的 场景记忆\<目录>\ 只该是本工位（别的目录出现 = 注错了桌子）
function probeSeat(s) {
  const dir = path.join(MEM, String(s.memoryDir || ''))
  const exists = !!s.memoryDir && fs.existsSync(dir)
  if (!s.mainSessionId) {
    return { s, dir, exists, skip: true, why: '没有对话面板（在这个工位本来就不跟 AI 说话）' }
  }
  const hit = { scene: String(s.memoryDir || ''), panel: String(s.mainPanel || ''), pin: String(s.mainPin || ''), card: String(s.card || '') }
  let pv
  try { pv = preview(hit, QUERY, []) } catch (e) {
    return { s, dir, exists, probs: [{ hard: true, why: '预演抛错：' + String((e && e.message) || e) }] }
  }
  const seg = (fn) => { const p = (pv.parts || []).find(fn); return p ? { title: p.title, chars: p.chars, bytes: p.bytes } : null }
  const seat = seg((p) => p.title === '当前工位')
  const zero = seg((p) => p.title.startsWith('场景 §〇'))
  const handoff = seg((p) => p.title.startsWith('面板交接'))
  const recent = seg((p) => p.title.includes('近期') || p.title.includes('答应没办'))
  const related = seg((p) => p.title.includes('相关条目'))
  const project = seg((p) => p.title.includes('项目记忆'))
  // 规范段（2026-11-27 加）：跨项目跟人走的铁律 + 偏好卡 + 栈纲要。
  // 2026-11-30 懒注入：只有开发工位注全文，其余工位改「可查上下文」索引（段里给 standards-card.mjs 的读法）。
  const spec = seg((p) => p.title.startsWith('个人规范'))
  const index = seg((p) => p.title.startsWith('可查上下文'))
  // 预算不写死：跟插件 capOf 同一份真源（改上限只改插件一处，探针不会误报超预算）
  const budget = capOf({ scene: String(s.memoryDir || '') })
  // 串味判据只看注入头：正文里本来就会提到别的工作位（「手有什么」让人去读人格层索引，
  // §〇 正文也可能引用别的场景），扫全文必然误报。真正能证明「注错桌子」的只有这一段。
  const head = ((String(pv.text || '').match(/【(?:记忆回想|人格回想) · 场景：([^·】]+)/) || [])[1] || '').trim()
  const notes = []
  const probs = []
  if (!exists) probs.push({ hard: true, why: '记忆目录不存在：' + dir })
  if (!pv.text) probs.push({ hard: true, why: '注入为空（这一轮什么都不注入）' })
  if (pv.text && !head) probs.push({ hard: true, why: '注入头没有【记忆回想 · 场景：…】（分不清这段属于哪个工位）' })
  if (head && head !== s.memoryDir) probs.push({ hard: true, why: '注错了桌子：注入头写「' + head + '」，本该是「' + s.memoryDir + '」' })
  if (pv.text && !seat) probs.push({ hard: true, why: '没有「当前工位」段（模型不知道自己在哪张桌子）' })
  if (pv.text && !zero) probs.push({ hard: true, why: '没有 §〇 段（工位记忆接不上）' })
  const devSeat = DEV_SCENES.has(String(s.memoryDir || ''))
  if (pv.text && devSeat && !spec) probs.push({ hard: true, why: '开发工位没有「个人规范」段（该注全文的地方注空了）' })
  if (pv.text && !devSeat && !index) probs.push({ hard: true, why: '非开发工位没有「可查上下文」段（规范 / §〇 全文都没给读法，等于断供）' })
  if (pv.text && !devSeat && index && !String(pv.text).includes('standards-card.mjs')) probs.push({ hard: true, why: '可查索引里缺规范读法（模型不知道规范去哪拿）' })
  if (zero && zero.chars < 120) probs.push({ hard: false, why: '§〇 只有 ' + zero.chars + ' 字，偏空' })
  // 面板交接缺失不是错：这几个工位从来没写过（只有 程序开发 / 胡闹的大肥鱼 有）。
  // 但要说出来 —— 切过去时新会话没有「上次做到哪」可接。
  if (pv.text && !handoff) notes.push('面板交接\\' + (s.mainPanel || '?') + '.md 还没写过：切到这个工位没有「上次做到哪」可接')
  // 「近期」只注入「答应没办」，业务场景没有这一节很正常，不算问题
  if (pv.truncated) probs.push({ hard: false, why: '超预算被截断（' + pv.chars + ' 字 / 上限 ' + budget + '）' })
  return { s, dir, exists, pv: { chars: pv.chars, bytes: pv.bytes, truncated: pv.truncated }, seat, zero, handoff, recent, related, project, spec, index, budget, probs, notes }
}

// 7. 真实流水：哪些工位真跑过、有没有失败（重启整壳后才有内容）
function ledger() {
  const f = path.join(DSH, 'logs', 'memory-recall.jsonl')
  if (!fs.existsSync(f)) return { lines: 0, scenes: {}, errors: 0, last: null }
  const rows = fs.readFileSync(f, 'utf8').trim().split(/\r?\n/).filter(Boolean).slice(-300)
  const byScene = {}
  let errors = 0
  let last = null
  for (const r of rows) {
    try {
      const j = JSON.parse(r)
      if (j.scene) byScene[j.scene] = (byScene[j.scene] || 0) + 1
      if (j.ok === false) errors++
      last = j
    } catch { /* 单行坏不挡统计 */ }
  }
  return { lines: rows.length, scenes: byScene, errors, last }
}

const binds = bindRows()
// 只有 harness 是「AI 对话面板」，必须指向主会话；通道 / 消息流面板是另一类，同挂就算对齐
const badBind = binds.filter((b) => b.kind === 'harness' && !b.multi && b.id !== MAIN)
const state = stateCheck()
const seats = scenes.map(probeSeat)
const led = ledger()
const hard = badBind.length + (state.hard || 0) + seats.reduce((n, x) => n + ((x.probs || []).filter((p) => p.hard).length), 0)

// 8. 输出
const pad = (s, n) => {
  const t = String(s == null ? '' : s)
  // 中文按 2 格算，否则表格一定歪
  let w = 0
  for (const ch of t) w += /[\u4e00-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1
  return t + ' '.repeat(Math.max(1, n - w))
}
const segLine = (x) => {
  const p = []
  p.push('§〇 ' + (x.zero ? x.zero.chars : 0))
  p.push('规范 ' + (x.spec ? x.spec.chars : (x.index ? '查' : 0)))
  p.push('交接 ' + (x.handoff ? x.handoff.chars : 0))
  p.push('近期 ' + (x.recent ? x.recent.chars : 0))
  p.push('工位卡 ' + (x.seat ? x.seat.chars : 0))
  p.push('相关 ' + (x.related ? x.related.chars : 0))
  if (x.index) p.push('可查 ' + x.index.chars)
  if (x.project) p.push('项目 ' + x.project.chars)
  return p.join(' · ')
}

if (JSON_OUT) {
  console.log(JSON.stringify({
    at: new Date().toISOString(), home: DSH, memoryRoot: MEM, stateFile: STATE, mainSession: MAIN,
    bindings: binds, state, seats: seats.map((x) => ({
      id: x.s.id, name: x.s.name, memoryDir: x.s.memoryDir, panel: x.s.mainPanel, session: x.s.mainSessionId,
      dir: x.dir, exists: x.exists, skip: !!x.skip, why: x.why || '', chars: x.pv ? x.pv.chars : 0,
      truncated: !!(x.pv && x.pv.truncated),
      segs: x.pv ? { zero: x.zero && x.zero.chars, handoff: x.handoff && x.handoff.chars, recent: x.recent && x.recent.chars, seat: x.seat && x.seat.chars, related: x.related && x.related.chars, project: x.project && x.project.chars } : null,
      probs: x.probs || [], notes: x.notes || [],
    })), ledger: led, hard,
  }, null, 2))
  process.exit(hard ? 1 : 0)
}

console.log('工位探针 · ' + new Date().toLocaleString('zh-CN'))
console.log('  引擎 home  ' + DSH)
console.log('  记忆根     ' + MEM)
console.log('  状态文件   ' + STATE)
console.log('  主会话     ' + (MAIN ? MAIN + '（' + mainEntry[1] + ' 个工位指向它）' : '✗ 一个工位都没绑会话'))
console.log('')

console.log('① 会话绑定（除多项目管理外都该指向同一条）')
const okb = binds.filter((b) => b.kind === 'harness' && !b.multi && b.id === MAIN)
if (okb.length) console.log('  ✓ ' + okb.length + ' 个 AI 对话面板 → 主会话：' + okb.map((b) => b.scene + '/' + b.panel).join(' · '))
const chans = binds.filter((b) => b.kind !== 'harness' && b.kind !== '' && b.id === MAIN)
if (chans.length) console.log('  ✓ 同挂主会话的通道 / 消息流面板：' + chans.map((b) => b.scene + '/' + b.panel + '（' + b.kind + '）').join(' · '))
const multi = binds.filter((b) => b.kind === 'harness' && b.multi)
if (multi.length) console.log('  ○ 豁免（多项目管理，路由角色，独立会话）：' + multi.map((b) => b.scene + '/' + b.panel + ' → ' + b.id.replace(/^session-/, '').slice(0, 8) + '…').join(' · '))
for (const b of badBind) console.log('  ✗ ' + b.scene + '/' + b.panel + ' → ' + b.id + '（不是主会话）')
if (!binds.length) console.log('  ✗ 一个 harness 面板都没找到')
console.log('')

console.log('② 工位状态')
if (state.bad) console.log('  ✗ ' + state.bad)
else if (!state.exists) console.log('  ○ 还没写过（壳启动后切一次场景就会生成；在那之前引擎按目录顺序认场景，不报错但不准）')
else {
  const d = state.data
  console.log('  ' + (state.hard ? '✗' : '✓') + ' ' + (d.sceneDir || '?') + ' · ' + (Number.isFinite(d.at) ? new Date(d.at).toLocaleString('zh-CN') : '时间未知') + ' · panel「' + (d.panel || '?') + '」')
  for (const p of state.probs) console.log('    ' + (p.hard ? '✗' : '⚠') + ' ' + p.why)
}
console.log('')

console.log('③ 各工位注入预演' + (QUERY ? '（检索词「' + QUERY + '」）' : '（无检索词：不带「本轮相关条目」，其余段都算）'))
console.log('  ' + pad('工位', 14) + pad('场景id', 14) + pad('面板', 10) + pad('总字数', 9) + '分段')
for (const x of seats) {
  if (x.skip) { console.log('  ○ ' + pad(x.s.name, 14) + pad(x.s.id, 14) + pad('—', 10) + pad('—', 9) + x.why); continue }
  const bad = x.probs.filter((p) => p.hard).length
  const soft = x.probs.filter((p) => !p.hard).length
  const mark = bad ? '✗' : (soft ? '⚠' : '✓')
  console.log('  ' + mark + ' ' + pad(x.s.name, 14) + pad(x.s.id, 14) + pad(x.s.mainPanel || '—', 10) + pad(x.pv ? x.pv.chars : 0, 9) + (x.pv ? segLine(x) : '—'))
  for (const p of x.probs) console.log('      ' + (p.hard ? '✗' : '⚠') + ' ' + p.why)
  for (const n of (x.notes || [])) console.log('      ○ ' + n)
}
console.log('')

console.log('④ 真实流水（logs\\memory-recall.jsonl 最近 ' + led.lines + ' 段）')
if (!led.lines) console.log('  ○ 还没有记录（重启整壳、在工位里说一句话之后再看）')
else {
  console.log('  ' + Object.keys(led.scenes).map((k) => k + ' ×' + led.scenes[k]).join(' · '))
  if (led.errors) console.log('  ✗ 有 ' + led.errors + ' 段注入失败（看 logs\\memory-recall.log）')
  const seen = new Set(Object.keys(led.scenes))
  const missing = scenes.filter((s) => s.mainSessionId && !seen.has(s.memoryDir))
  if (missing.length) console.log('  ○ 还没跑过：' + missing.map((s) => s.name).join('、') + '（在这些工位各说一句才会留下记录）')
  if (led.last) console.log('  最近一段：' + (led.last.at || '') + ' · ' + (led.last.scene || '?') + ' · ' + (led.last.bytes || 0) + ' B · ' + (led.last.mode || '?'))
}
console.log('')

if (hard) console.log('✗ ' + hard + ' 处硬问题（会话绑错 / 状态对不上 / 注入为空 / 串味）——先修再重启整壳')
else console.log('✓ 接线没问题：绑定、工位状态、七个工位的注入内容都对得上')
process.exit(hard ? 1 : 0)
