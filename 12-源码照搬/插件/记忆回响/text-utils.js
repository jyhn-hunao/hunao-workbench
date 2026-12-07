// 记忆回响 · 纯文本工具（2026-12-07 从 index.js 拆出）
//
// 只放不依赖 DSH 路径 / 缓存的纯函数：文本截断、§〇 取段、用户话提取、分词、
// 项目条目打分、项目薄卡状态、注入分段统计。
// 为什么单拆：index.js 超 1500 行红线；这些函数没有状态，抽出来还能被自检直接 import。
import fs from 'node:fs'
import path from 'node:path'

/** 与引擎同口径的 cwd 编码：`\ / :` 连续段并成一个 `-`，非 ASCII → `~` + 大写 hex（不补尾 ~），两侧补 `--`
    例：`D:\codeData\workData\workCode\mlw` → `--D-codeData-workData-workCode-mlw--`
        `12-源码照搬` → `12-~6E90~7801~7167~642C`（每个汉字前一个 ~，末字后无 ~） */
export function encodeCwdDir(p) {
  const s = String(p || '').replace(/[\\/]+$/, '')
  if (!s) return ''
  let body = ''
  for (const ch of s) {
    const cp = ch.codePointAt(0)
    if (ch === '\\' || ch === '/' || ch === ':') {
      if (!body.endsWith('-')) body += '-'
    } else if (cp > 0x7f) {
      body += '~' + cp.toString(16).toUpperCase().padStart(4, '0')
    } else {
      body += ch
    }
  }
  return '--' + body + '--'
}


/** 去掉派生文件头（`# 标题`、`>` 说明行），只留正文 */
export function stripHead(text) {
  const lines = String(text || '').split(/\r?\n/)
  let i = 0
  while (i < lines.length && (!lines[i].trim() || /^[#>]/.test(lines[i].trim()))) i++
  return lines.slice(i).join('\n').trim()
}

/** 近期只注入未完成事项：长期/对话摘要由 related 按需命中，避免每轮重复。
 *  文件本身仍保留完整内容，工具和「读」还能查；这里只收窄注入面。 */
export function compactRecent(text) {
  const t = stripHead(text)
  const i = t.indexOf('## 答应没办')
  return i >= 0 ? t.slice(i).trim() : ''
}

/** 取 §〇：从 `## §〇` 到下一个同级标题；没有就退回文件前 1.2 KB */
export function sectionZero(text) {
  const i = text.indexOf('## §〇')
  if (i < 0) return stripHead(text).slice(0, 1200)
  const j = text.indexOf('\n## ', i + 5)
  const body = text.slice(i, j > 0 ? j : undefined).trim()
  return body.replace(/^##\s*§〇[^\r\n]*\r?\n+/, '')
}

/** §〇 截断保尾（2026-11-14）：「下一步·卡点」在 §〇 末尾，头截会把最要紧的先截掉 */
export function tailOf(text, n) {
  const t = String(text || '')
  if (Buffer.byteLength(t, 'utf8') <= n) return t
  const head = Buffer.from(t, 'utf8').subarray(0, 120).toString('utf8').replace(/\uFFFD$/, '')
  const tail = Buffer.from(t, 'utf8').subarray(-(n - Buffer.byteLength(head, 'utf8') - 40)).toString('utf8').replace(/^\uFFFD+/, '')
  return head + '\n…（§〇 中段省略，保留末尾「下一步·卡点」；全文用 scene-memory.mjs 读）…\n' + tail
}

/** 头截：人格卡整张要进上下文，按字节上限切，别切出半个汉字（切掉才提示去哪里读全文） */
export function headOf(text, n) {
  const t = String(text || '')
  if (Buffer.byteLength(t, 'utf8') <= n) return t
  const cut = Buffer.from(t, 'utf8').subarray(0, n).toString('utf8').replace(/\uFFFD+$/, '')
  return cut.trimEnd() + '\n…（人格卡后段省略；全文用 scene-memory.mjs 读 --场景 胡闹的大肥鱼 --节 §〇）…'
}

/** 面板交接：取「面板职责」「这次在做」「下一步 / 卡点」三节；都没有才退回文件尾 maxBytes
//  换会话不再往会话里塞开场消息（2026-11-17）⇒ 交接改由本插件每轮注入。
//  不整篇灌：全文常带「记忆联动」一串绝对路径，每轮占预算但没有当轮价值。 */
export function panelHandoff(scene, panel, maxBytes = 700, root = '') {
  if (!panel) return ''
  const p = path.join(root, scene, '面板交接', String(panel) + '.md')
  let raw = ''
  try { raw = fs.readFileSync(p, 'utf8') } catch { return '' }
  const section = (name) => {
    const i = raw.indexOf('## ' + name)
    if (i < 0) return ''
    const j = raw.indexOf('\n## ', i + 5)
    return raw.slice(i, j > 0 ? j : undefined).trim()
  }
  const parts = [section('面板职责'), section('这次在做'), section('下一步 / 卡点')].filter(Boolean)
  const body = parts.length ? parts.join('\n\n') : tailOf(stripHead(raw), maxBytes)
  return body.replace(/^## /gm, '### ').slice(0, maxBytes)
}

/** 用户这轮说的话（兼容 content 是字符串或 [{type:'text',text}]） */
export function userText(messages) {
  const parts = []
  for (const m of messages || []) {
    if (!m || (m.role && m.role !== 'user')) continue
    const c = m.content
    if (typeof c === 'string') parts.push(c)
    else if (Array.isArray(c)) c.forEach((x) => { if (x && x.type === 'text' && x.text) parts.push(String(x.text)) })
  }
  return parts.join('\n')
}

export function grams(s) {
  const out = new Set()
  for (const r of String(s || '').toLowerCase().match(/[\u4e00-\u9fff]+/g) || []) {
    for (let i = 0; i < r.length - 1; i++) out.add(r.slice(i, i + 2))
  }
  for (const w of String(s || '').toLowerCase().match(/[a-z0-9][a-z0-9_.-]{2,}/g) || []) out.add(w)
  return out
}


/** 预算溢出时不要硬切尾巴：人格卡、能力边界在头，收工规则在尾，先保这三头。
 *  业务场景当前约 2–3 KB；只有面板交接/近期/项目条目突然变长时才会走到这里。 */
export function fitText(text, maxChars = 4000) {
  const t = String(text || '')
  if (t.length <= maxChars) return t
  const notice = '\n…（中段省略：优先保留人格卡、能力边界与收工规则）…\n'
  const tailChars = Math.min(360, Math.max(0, maxChars - notice.length - 200))
  const headChars = Math.max(0, maxChars - notice.length - tailChars)
  let head = t.slice(0, headChars)
  const headCut = Math.max(head.lastIndexOf('\n'), head.lastIndexOf('。'))
  if (headCut >= Math.floor(headChars * 0.7)) head = head.slice(0, headCut + 1)
  let tail = tailChars > 0 ? t.slice(-tailChars) : ''
  const tailStart = Math.max(tail.indexOf('\n'), tail.indexOf('。'))
  if (tailStart > 0 && tailStart < Math.floor(tailChars * 0.3)) tail = tail.slice(tailStart + 1)
  return head + notice + tail
}


/** 场景一句话：summary 去掉「<场景名>：」前缀（业务场景的 description 常这么开头，不去就「生活：生活：…」） */
export function onceLine(s) {
  const name = String((s && s.name) || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return String((s && s.summary) || '').replace(new RegExp('^' + name + '：'), '').trim()
}


export function stripFm(t) {
  return String(t || '').replace(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/, '').trim()
}


/** 整段 → 分段（2026-11-25）：按 `## ` 级标题切块（人格卡 / 能力边界 / 面板交接 / §〇 / 近期 /
    相关条目 / 项目记忆 / 收工规则）。界面「注入台账」靠它标这一轮到底带了哪些段、各多少字。
    只统计已进上下文的最终文本（fitText 之后），不反推原始体量。 */
export function splitParts(text) {
  const out = []
  let cur = { title: '开头', body: [] }
  for (const line of String(text || '').split('\n')) {
    if (/^##\s/.test(line)) {
      if (cur.body.length || cur.title !== '开头') out.push(cur)
      cur = { title: line.replace(/^##\s*/, '').trim(), body: [line] }
    } else {
      cur.body.push(line)
    }
  }
  out.push(cur)
  // 只有标题行、没有正文的段并回上一段：`_近期.md` 自带 `## 答应没办`，「近期」段本来就是个容器
  const merged = []
  for (const p of out) {
    if (p.body.length <= 1 && merged.length) { merged[merged.length - 1].body.push.apply(merged[merged.length - 1].body, p.body); continue }
    merged.push(p)
  }
  return merged
    .map((p) => {
      const t = p.body.join('\n').replace(/^\n+/, '').replace(/\n+$/, '')
      // label 给界面 chip 用：去掉括号里的长解释（「本轮相关条目（关键词命中…）」→「本轮相关条目」）
      const label = (p.title.replace(/[（(].*$/, '').trim().slice(0, 14) || p.title)
      return { title: p.title, label, chars: t.length, bytes: Buffer.byteLength(t, 'utf8'), text: t }
    })
    .filter((p) => p.chars > 0)
}


/** 与 工具\memory.mjs 的 tokenize 同口径：中文二字词 + 英文/数字词 */
export function projGrams(text) {
  const out = new Set()
  const s = String(text || '').toLowerCase()
  for (const run of s.match(/[\u4e00-\u9fff]+/g) || []) {
    if (run.length === 1) out.add(run)
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2))
  }
  for (const w of s.match(/[a-z0-9][a-z0-9_.\-/]{1,}/g) || []) out.add(w)
  return [...out]
}


export const PROJ_WEIGHT = { title: 5, tags: 4, headings: 3, description: 2, body: 1 }

export function scoreProjectDoc(doc, tokens) {
  const fields = {
    title: String(doc.title || '').toLowerCase(),
    tags: (Array.isArray(doc.tags) ? doc.tags.join(' ') : '').toLowerCase(),
    headings: (Array.isArray(doc.headings) ? doc.headings.join(' ') : '').toLowerCase(),
    description: String(doc.description || '').toLowerCase(),
    body: String(doc.body || '').toLowerCase(),
  }
  let score = 0
  let hit = 0
  let titleHit = false
  for (const t of tokens) {
    let any = false
    for (const [name, hay] of Object.entries(fields)) {
      let c = 0
      let i = hay.indexOf(t)
      while (i >= 0) { c++; i = hay.indexOf(t, i + t.length) }
      if (!c) continue
      any = true
      score += c * PROJ_WEIGHT[name]
      if (name === 'title') titleHit = true
    }
    if (any) hit++
  }
  if (!hit) return null
  return { score, hit, titleHit }
}


/** 项目正文 → 代谢单元：与 外壳\memory-metabolism.js 的 projectMetaOf 同一口径
    （unitId = mem:项目·<名字>/memory/<路径>；S 起点与「架构/接口豁免」也由核心算，插件不另存） */
export function projectMetaFor(d, project, doc) {
  if (!d || typeof d.projectMetaOf !== 'function') return null
  try {
    return d.projectMetaOf(project, doc, 'memory/' + String(doc.path || '').replace(/\\/g, '/'))
  } catch { return null }
}


/** 项目薄卡的「当前状态」最多 3 行、260 字：每轮都有个落脚点，但别把薄卡整张灌进去 */
export function projectStatus(project, maxChars = 260) {
  let raw = ''
  try { raw = fs.readFileSync(project.card, 'utf8') } catch { return '' }
  const i = raw.indexOf('## 当前状态')
  if (i < 0) return ''
  const j = raw.indexOf('\n## ', i + 5)
  const body = raw.slice(i, j > 0 ? j : undefined).replace(/^##[^\r\n]*\r?\n+/, '').trim()
  return body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 3).join('\n').slice(0, maxChars)
}

/** 真注入之后记一次「顺利想起」（good）：只记真的进了上下文的条目（被预算截掉的不算）；
    冷却（默认 60 分）与冻结线都由 外壳\memory-metabolism.js 管，这里不另存口径。 */
export function reviewInjected(text, items, opts = {}) {
  const noLog = !!(opts && opts.noLog)
  const decay = opts && opts.decay
  if (noLog || !items || !items.length) return 0
  const d = decay
  if (!d) return 0
  let st = null
  try { st = d.loadState() } catch { return 0 }
  if (!st || String(st.settings.mode) !== 'on') return 0   // shadow / off 只算不写
  let n = 0
  items.forEach((it) => {
    try {
      if (!it || !it.meta) return
      const title = String((it.e && it.e.title) || '')
      if (title && String(text || '').indexOf(title) < 0) return
      const r = d.review(it.meta, 'good')
      if (r && r.ok && !r.skipped) n++
    } catch { /* 可静默：单条失败不影响注入 */ }
  })
  return n
}

