#!/usr/bin/env node
// @功能台 {"name":"记忆归属判定","group":"memory","freq":"debug","plain":"只读：判断一段标题/正文该归人格、项目还是场景，并给出落库命令。","why":"人格场景做项目活时项目知识容易被写进人格记忆；写入前先判归属。","label":"记忆归属判定"}
// memory-attribution.mjs —— 记忆归属判定（2026-12-07）
//
// 为什么有它：人格场景（胡闹的大肥鱼）做 mlw 任务时，项目知识被 persona-memory.mjs / diary.mjs
//   写进 场景记忆\胡闹的大肥鱼\记忆\；人格场景又明确不注项目记忆，结果写错地方还读不回来。
//   这里把「这段话归谁」做成一个可复用判定：人格写入口、日记候选、场景写入、check 共用同一套。
//
// 判定优先级：--个人 > --项目 > 自动（项目名 + 技术信号）
//   project：改投 <项目根>\memory\（memory.mjs 写 --project）
//   persona：人格记忆（关于他/她、关系、情绪、约定）
//   ask：像项目知识但没点名项目 —— 先问，不猜
//
// 用法：
//   node 工具\memory-attribution.mjs                          # 自检三条样例
//   node 工具\memory-attribution.mjs 判 --标题 "mlw 本地库名与账号" --正文 "端口 5432" [--json]
//   node 工具\memory-attribution.mjs 判 --标题 "他今天在 mlw 加班" --json
//   node 工具\memory-attribution.mjs 判 --标题 "大屏地图改 2D" --项目 mlw
//   node 工具\memory-attribution.mjs 列
//
// 退出码：0 正常 / 2 参数不成立

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const DEFAULT_MEMROOT = process.env.DSH_SCENE_MEMORY || path.join(ROOT, '引擎数据', '.dsh', '场景记忆')
const MEM_TOOL = path.join(HERE, 'memory.mjs')

// 1. 词表：技术信号按强弱加权；个人信号压过技术信号时留在人格层
const TECH_STRONG = [
  '端口', '库名', '数据库', '数据源', '表名', '字段', '索引', '迁移', '脚本',
  '接口', 'API', '协议', '依赖', '构建', 'build', '编译', '打包', '部署', '环境变量',
  '配置', '报错', '异常', '堆栈', '日志', '缓存', '队列', '定时任务',
  '权限', '登录', '路由', '前端', '后端', 'SQL', 'Redis', 'Nacos', 'PostgreSQL',
  'MySQL', 'Maven', 'npm', 'pnpm', 'git', '提交', '分支', '代码', '函数', '模块',
  '架构', '本地化', '联调', '回滚', '兼容', '大屏',
]
const TECH_WEAK = ['文件', '目录', '路径', '版本', '服务', '测试', '修复', '改造', '升级', '页面', '组件', '地图', '导入', '导出']
const PERSONAL_STRONG = ['他', '她', '我', '我们', '你', '女友', '男朋友', '老婆', '老公', '妈妈', '爸爸', '朋友', '生日', '身体', '情绪', '关系', '约定', '答应']
const PERSONAL_WEAK = ['喜欢', '讨厌', '爱吃', '睡', '吃', '累', '开心', '难过', '生气', '感觉', '觉得', '梦', '日记', '心情', '陪', '聊', '说好', '习惯', '偏好', '害怕', '担心', '加班', '老板']
const PROJECT_WORDS = ['项目', '进度', '排期', '验收', '上线', '需求', '里程碑', '交付']

// 2. 类目词表：命中最多的落那个目录；同分按 CAT_ORDER 先后
const CAT_WORDS = {
  pitfalls: ['根因', '报错', '失败', '挂', '坑', '空白', '异常', '崩溃', '冲突', '回滚', '不生效', '丢', '兼容'],
  decisions: ['改成', '改为', '决定', '方案', '取舍', '不再', '去掉', '换成', '选型', '放弃', '迁移'],
  runbooks: ['端口', '启动', '账号', '密码', '库名', '环境', '部署', '命令', '配置', '安装', '依赖', '服务', '日志', '备份', '本地化', '联调'],
  function_realize: ['实现', '页面', '接口', '功能', '组件', '路由', '表单', '导入', '导出', '大屏', '地图', '改造'],
  interfaces: ['契约', '字段', 'API', '协议', '请求', '响应'],
  architecture: ['架构', '分层', '模块', '目录结构', '设计'],
  handoffs: ['交接', '状态', '收尾', '未完成', '下一步', '待办'],
}
const CAT_ORDER = ['pitfalls', 'runbooks', 'function_realize', 'decisions', 'interfaces', 'architecture', 'handoffs']

/* ------------------------------------------------------------ 基础 */

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}
function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }
function normText(s) { return String(s || '').replace(/\\/g, '/').toLowerCase() }

/** 项目登记表；只收有名字和 memoryRoot 的条目 */
export function loadProjects(memRoot = DEFAULT_MEMROOT) {
  const j = readJson(path.join(memRoot, '_共享记忆', '项目.json')) || {}
  const list = Array.isArray(j.projects) ? j.projects : []
  return list.map((p) => ({
    name: String(p.name || '').trim(),
    aliases: (Array.isArray(p.aliases) ? p.aliases : []).map(String).filter(Boolean),
    root: String(p.memoryRoot || (Array.isArray(p.paths) ? p.paths[0] : '') || '').trim(),
    memory: String(p.memory || '').trim(),
    paths: (Array.isArray(p.paths) ? p.paths : []).map(String),
    raw: p,
  })).filter((p) => p.name && p.root)
}

/** 命中词数：同一个词只算一次 */
function hitCount(text, words) {
  let n = 0
  for (const w of words) if (w && text.includes(w)) n += 1
  return n
}

/** 文本里命中的项目：按 name / aliases / 路径 三种写法，拉丁名按词边界 */
export function matchProjects(text, projects) {
  const s = String(text || '')
  const out = []
  for (const p of projects) {
    let hit = ''
    for (const n of [p.name].concat(p.aliases)) {
      if (!n) continue
      if (/^[A-Za-z0-9_.-]+$/.test(n)) {
        const re = new RegExp('(^|[^A-Za-z0-9_.-])' + escapeRe(n) + '($|[^A-Za-z0-9_.-])', 'i')
        if (re.test(s)) { hit = n; break }
      } else if (s.includes(n)) { hit = n; break }
    }
    if (!hit) {
      for (const pth of p.paths) {
        const n = normText(pth)
        if (n && normText(s).includes(n)) { hit = pth; break }
      }
    }
    if (hit) out.push(Object.assign({}, p, { hit }))
  }
  return out
}

/** 找一个唯一项目；0 条或多条都返回 null（不猜） */
export function findProject(text, memRoot = DEFAULT_MEMROOT) {
  const hits = matchProjects(text, loadProjects(memRoot))
  return hits.length === 1 ? hits[0] : null
}

/** 标题以项目名开头（只认标题，正文提到不算） */
function titleStartsWith(title, project) {
  const t = String(title || '').trim().toLowerCase()
  return [project.name].concat(project.aliases).some((n) => n && t.startsWith(String(n).toLowerCase()))
}

/** 技术 / 个人 / 项目词三路打分 */
function scoreOf(text) {
  return {
    tech: hitCount(text, TECH_STRONG) * 2 + hitCount(text, TECH_WEAK),
    personal: hitCount(text, PERSONAL_STRONG) * 2 + hitCount(text, PERSONAL_WEAK),
    projectWords: hitCount(text, PROJECT_WORDS),
  }
}

/** 类目：命中最多者胜；一个都没命中按 decisions */
function categoryOf(text) {
  let best = 'decisions'
  let bestScore = 0
  for (const cat of CAT_ORDER) {
    const n = hitCount(text, CAT_WORDS[cat])
    if (n > bestScore) { best = cat; bestScore = n }
  }
  return best
}

/* ------------------------------------------------------------ 判定 */

/**
 * 判一段记忆归谁。
 * @param {object} o
 * @param {string} o.title 标题（必填）
 * @param {string} [o.body] 正文 / 要点
 * @param {string} [o.memRoot] 场景记忆根
 * @param {string} [o.project] 显式项目名（--项目）
 * @param {boolean} [o.personal] 显式个人事实（--个人）
 * @returns {{target:'project'|'persona'|'ask', project?:object, category?:string, scores:object, reasons:string[]}}
 */
export function classifyMemory(o = {}) {
  const title = String(o.title || '').trim()
  const body = String(o.body || '').trim()
  const text = [title, body].filter(Boolean).join('\n')
  const scores = scoreOf(text)
  const projects = loadProjects(o.memRoot || DEFAULT_MEMROOT)
  const reasons = []

  // 1. 显式个人：不判项目，直接人格
  if (o.personal) return { target: 'persona', scores, reasons: ['显式 --个人'] }

  // 2. 显式项目：必须登记过，避免把 Typo 写进新建目录
  if (o.project) {
    const p = projects.find((x) => [x.name].concat(x.aliases).some((n) => String(n).toLowerCase() === String(o.project).toLowerCase()))
    if (!p) return { target: 'ask', scores, reasons: ['--项目「' + o.project + '」没在 项目.json 登记'] }
    return { target: 'project', project: p, category: categoryOf(text), scores, reasons: ['显式 --项目 ' + p.name] }
  }

  // 3. 自动：先看命中几个项目，多个就停下来问
  const hits = matchProjects(text, projects)
  if (hits.length > 1) {
    return { target: 'ask', scores, reasons: ['同时命中多个项目：' + hits.map((x) => x.name).join('、')] }
  }
  if (hits.length === 1) {
    const p = hits[0]
    const projectScore = scores.tech + scores.projectWords
    if (projectScore >= 2 && scores.personal <= projectScore) {
      reasons.push('命中项目名 ' + p.hit, '项目信号 ' + projectScore + ' / 个人信号 ' + scores.personal)
      return { target: 'project', project: p, category: categoryOf(text), scores, reasons }
    }
    if (projectScore >= 1 && scores.personal === 0 && titleStartsWith(title, p)) {
      reasons.push('标题以项目名开头且无个人信号')
      return { target: 'project', project: p, category: categoryOf(text), scores, reasons }
    }
    reasons.push('只提到项目名，没有项目知识信号')
    return { target: 'persona', project: p, scores, reasons }
  }

  // 4. 没点名项目：技术味重就先问，不猜
  if (scores.tech >= 2 && scores.personal <= 1) {
    reasons.push('技术信号 ' + scores.tech + ' 但没点名项目，不猜')
    return { target: 'ask', scores, reasons }
  }
  return { target: 'persona', scores, reasons: ['没有项目知识信号'] }
}

/* ------------------------------------------------------------ 写入项目记忆 */

/** 改投项目记忆：调 memory.mjs 写；body 走临时文件，支持多行 */
export function writeProjectMemory(o = {}) {
  const p = o.project
  if (!p || !p.root) return { code: 2, out: '✗ 缺项目根（project.root）' }
  const title = String(o.title || '').trim()
  const category = String(o.category || 'decisions')
  const points = Array.isArray(o.points) ? o.points.map(String).filter(Boolean) : []
  const body = String(o.body || '').trim()
  const evidence = Array.isArray(o.evidence) ? o.evidence.map(String).filter(Boolean) : []
  const args = [MEM_TOOL, '写', '--project', p.root, '--类', category, '--标题', title]
  let tmp = ''
  if (body) {
    tmp = path.join(os.tmpdir(), 'mem-attr-' + process.pid + '-' + Date.now() + '.md')
    fs.writeFileSync(tmp, '# ' + title + '\r\n\r\n' + body.replace(/\r?\n/g, '\r\n') + '\r\n', 'utf8')
    args.push('--正文', tmp)
  } else {
    args.push('--要点', points.join('|'))
  }
  for (const e of evidence) args.push('--证据', e)
  if (!evidence.length && o.noEvidence) args.push('--无证据', String(o.noEvidence))
  if (o.dry) args.push('--dry')
  let r
  try {
    r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 })
  } finally {
    if (tmp) { try { fs.unlinkSync(tmp) } catch { /* 临时文件删不掉不挡结果 */ } }
  }
  return { code: r.status == null ? 4 : r.status, out: String(r.stdout || '') + String(r.stderr || '') }
}

/** 给人看的落库命令（不执行） */
export function suggestCommand(project, category, title, points = []) {
  const p = project || {}
  const pts = points.length ? points.join('|') : '…'
  return 'node 12-源码照搬\\工具\\memory.mjs 写 --project "' + String(p.root || '<项目根>')
    + '" --类 ' + (category || 'decisions') + ' --标题 "' + String(title || '…') + '" --要点 "' + pts + '"'
}

/* ------------------------------------------------------------ CLI */

const argv = process.argv.slice(2)
const cmd = String(argv[0] || '')
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] || d) : d }
const has = (k) => argv.includes(k)

function printResult(r, title) {
  const p = r.project || {}
  if (has('--json')) {
    console.log(JSON.stringify({
      title, target: r.target, category: r.category || '',
      project: p.name ? { name: p.name, root: p.root, memory: p.memory || '' } : null,
      scores: r.scores || {}, reasons: r.reasons || [],
    }, null, 2))
    return
  }
  console.log('标题：' + title)
  console.log('归属：' + ({ project: '项目记忆', persona: '人格记忆', ask: '先问（不落盘）' }[r.target] || r.target)
    + (p.name ? ' · ' + p.name : '') + (r.category ? ' · ' + r.category : ''))
  console.log('分数：技术 ' + (r.scores.tech || 0) + ' / 个人 ' + (r.scores.personal || 0) + ' / 项目词 ' + (r.scores.projectWords || 0))
  console.log('理由：' + (r.reasons || []).join('；'))
  if (r.target === 'project') console.log('落库：' + suggestCommand(p, r.category, title))
  if (r.target === 'ask') console.log('处置：补 --项目 <名字> 或 --个人 再写')
}

function cmdJudge() {
  const title = String(val('--标题', '') || '').trim()
  if (!title) { console.error('✗ 缺 --标题'); return 2 }
  const bodyFile = String(val('--正文文件', '') || '').trim()
  const body = bodyFile ? (fs.existsSync(bodyFile) ? fs.readFileSync(bodyFile, 'utf8') : '') : String(val('--正文', '') || '')
  const r = classifyMemory({
    title, body,
    memRoot: val('--memroot', '') || DEFAULT_MEMROOT,
    project: String(val('--项目', '') || '').trim(),
    personal: has('--个人'),
  })
  printResult(r, title)
  return 0
}

function cmdList() {
  const list = loadProjects(val('--memroot', '') || DEFAULT_MEMROOT)
  if (!list.length) { console.log('（项目.json 里没有登记项目）'); return 0 }
  for (const p of list) console.log('- ' + p.name + (p.aliases.length ? '（别名：' + p.aliases.join('、') + '）' : '') + ' → ' + p.root)
  return 0
}

function selfTest() {
  const cases = [
    { title: 'mlw 本地库名与 PG 账号', body: '数据源端口 5432，账号 mlw/mlw' },
    { title: '他今天在 mlw 加班到很晚', body: '回来累得没吃饭' },
    { title: '本地 nacos、redis、PostgreSQL 今天都在跑', body: '端口 18840 / 6379 / 5432' },
  ]
  for (const c of cases) printResult(classifyMemory(Object.assign({ memRoot: DEFAULT_MEMROOT }, c)), c.title)
  return 0
}

// 被其它工具 import 时只导出函数，不跑 CLI（否则会把调用方的参数当自己的命令）
const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (IS_MAIN) {
  const table = { 判: cmdJudge, 列: cmdList }
  if (!cmd) process.exit(selfTest())
  if (!table[cmd]) { console.error('用法：memory-attribution.mjs [判 --标题 "…" [--正文 "…"] [--项目 x] [--个人] [--json] | 列]'); process.exit(2) }
  process.exit(table[cmd]())
}
