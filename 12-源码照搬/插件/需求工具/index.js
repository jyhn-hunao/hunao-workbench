// 需求工具 —— DSH 引擎插件（2026-11-30）
//
// 定位：把「程序开发 · 需求记录」接到 DSH 的工具面。
//   · 数据仍是 外壳\data\需求库.db（同一个 SQLite 台账），不是工作台记忆；
//   · 提供五件工具：requirements_list / requirements_get / requirements_create /
//     requirements_update / requirements_delete；
//   · 写入走 requirement-store.js 的 create / save / remove（标题校验、编号生成、SQL 自动识别相关表都在那边）；
//   · 更新采用「读整行 → 合字段 → 整行保存」，避免漏字段把已有验收 / 风险清空。
//
// 失败口径：需求库文件找不到 / node:sqlite 不可用 / 参数不合法 → 返回 ok:false + error，
// 不伪造成功，也不自行补数据。
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

export const name = 'requirements-ledger'
export const inject = ['tools']

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const TEXT_KEYS = ['title', 'project', 'project_name', 'module', 'priority', 'status',
  'background', 'goal', 'out_scope', 'features', 'acceptance', 'dod', 'impact', 'invariants',
  'risk', 'note', 'changes', 'tables_sql', 'migration_sql', 'rollback_sql']
const SECTION_KEYS = [
  ['background', '背景'],
  ['goal', '目标'],
  ['features', '功能点'],
  ['acceptance', '验收标准'],
  ['impact', '影响面']
]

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

function shellRoot() {
  return path.resolve(dshHome(), '..', '..', '外壳')
}

function libFile() {
  return path.join(shellRoot(), 'requirement-store.js')
}

function loadLib() {
  const file = libFile()
  if (!fs.existsSync(file)) {
    return { ok: false, error: '需求库没找到：' + file + '（先确认工作台目录完整）' }
  }
  try {
    return { ok: true, lib: createRequire(import.meta.url)(file) }
  } catch (e) {
    return { ok: false, error: '加载需求库失败：' + String((e && e.message) || e) }
  }
}

function makeService(lib, logger) {
  return lib.createService({
    dataDir: path.join(shellRoot(), 'data'),
    log: function (msg) {
      try { if (logger && typeof logger.info === 'function') logger.info(msg) } catch { /* logger 不可用 */ }
    }
  })
}

function serviceOf(ctx, key) {
  if (typeof ctx.get === 'function') {
    const registered = ctx.get(key)
    if (registered !== undefined && registered !== null) return registered
  }
  return ctx[key]
}

function has(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function pad2(n) { return String(n).padStart(2, '0') }

function fmtDate(ts) {
  const n = Number(ts) || 0
  if (!n) return ''
  const d = new Date(n)
  return String(d.getFullYear()).slice(2) + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
    + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
}

function brief(text, max) {
  const s = String(text == null ? '' : text).replace(/\r/g, '').trim()
  return s.length > max ? s.slice(0, max) + '…' : s
}

function statusOf(row) { return String((row && row.status) || '待开发') }

function tablesOf(row) {
  return Array.isArray(row && row.tables) ? row.tables : []
}

function tableSummary(t) {
  const fields = Array.isArray(t && t.fields) ? t.fields : []
  if (!fields.length) return (t && t.name) || '（未命名表）'
  const names = fields.slice(0, 8).map(function (f) { return f.name }).filter(Boolean)
  return ((t && t.name) || '（未命名表）') + '（' + names.join('、') + (fields.length > 8 ? ' … 共 ' + fields.length + ' 字段' : '') + '）'
}

function warningsOf(row) {
  const out = []
  SECTION_KEYS.forEach(function (pair) {
    if (!String((row && row[pair[0]]) || '').trim()) out.push(pair[1] + '为空')
  })
  if (!tablesOf(row).length) out.push('相关表为空（涉及建表 / 改表时请补 tables_sql）')
  return out
}

function fmtList(value) {
  const v = value || {}
  if (v.ok === false) return '需求查询失败：' + (v.error || '未知原因')
  const lines = ['需求台账 · 共 ' + Number(v.total || 0) + ' 条'
    + (v.filters && v.filters.length ? '（筛选：' + v.filters.join(' / ') + '）' : '')
    + (Number(v.total || 0) > Number(v.count || 0) ? '，本页 ' + Number(v.count || 0) + ' 条' : '')]
  ;(v.rows || []).forEach(function (r) {
    lines.push('-' + (r.code || '') + ' [' + statusOf(r) + '] ' + (r.title || '（未填标题）')
      + ' | ' + (r.project_name || r.project || '未填项目')
      + (r.priority ? ' | ' + r.priority : '')
      + ' | 建于 ' + (fmtDate(r.created_at) || '—')
      + (r.tableCount ? ' | ' + r.tableCount + ' 张表' : '')
      + (r.imageCount ? ' | ' + r.imageCount + ' 图' : ''))
  })
  if (!lines.length || !(v.rows || []).length) lines.push('没有匹配的需求。')
  return lines.join('\n')
}

// 图都在工作台数据目录的同一条需求文件夹里 → 返回该目录；分散在多处（老数据）→ ''
function uiDirOf(ui) {
  const dirs = []
  ;(ui || []).forEach(function (im) {
    const p = String(im && im.path ? im.path : '')
    if (!p) return
    const d = path.dirname(p)
    if (dirs.indexOf(d) < 0) dirs.push(d)
  })
  return dirs.length === 1 ? dirs[0] : ''
}

function fmtDetail(value) {
  const v = value || {}
  if (v.ok === false) return '需求读取失败：' + (v.error || '未知原因')
  const r = v.row || {}
  const lines = [
    '需求 ' + (r.code || '') + ' · ' + (r.title || '（未填标题）'),
    '状态：' + statusOf(r) + ' · 优先级：' + (r.priority || '-') + ' · 项目：' + (r.project_name || r.project || '未填项目') + ' · 模块：' + (r.module || '-'),
    '创建：' + (fmtDate(r.created_at) || '—') + ' · 更新：' + (fmtDate(r.updated_at) || '—')
  ]
  if (r.background) lines.push('', '【背景】', r.background)
  if (r.goal) lines.push('', '【目标】', r.goal)
  if (r.out_scope) lines.push('', '【范围外】', r.out_scope)
  if (r.features) lines.push('', '【功能点】', r.features)
  const ui = Array.isArray(r.ui) ? r.ui : []
  if (ui.length) {
    const dir = uiDirOf(ui)
    if (dir) {
      // 图片统一存在工作台数据目录的 <需求编号> 文件夹：只给目录 + 文件名，AI 直接进目录看
      lines.push('', '【UI 参考图】（可选字段；图片目录：' + dir + '，实现前先进目录逐张看）')
      ui.forEach(function (im) {
        lines.push('- ' + path.basename(im.path || im.rel || '')
          + (im.name ? '（原名 ' + im.name + '）' : '') + (im.note ? '  ← ' + im.note : ''))
      })
    } else {
      lines.push('', '【UI 参考图】（可选字段，本机绝对路径；实现前先看图）')
      ui.forEach(function (im) {
        lines.push('- ' + (im.path || im.rel || im.name || '')
          + (im.name ? '（' + im.name + '）' : '') + (im.note ? '  ← ' + im.note : ''))
      })
    }
  }
  const tables = tablesOf(r)
  if (tables.length || r.tables_sql) {
    lines.push('', '【相关表】')
    tables.forEach(function (t) { lines.push('- ' + tableSummary(t) + (t.action ? '（' + t.action + '）' : '')) })
    if (r.tables_sql) lines.push('建表 / 改表 SQL：', brief(r.tables_sql, 4000))
  }
  if (r.migration_sql) lines.push('', '【迁移 SQL】', brief(r.migration_sql, 2000))
  if (r.rollback_sql) lines.push('【回滚 SQL】', brief(r.rollback_sql, 2000))
  if (r.acceptance) lines.push('', '【验收标准】', r.acceptance)
  if (r.dod) lines.push('', '【完成定义】', r.dod)
  if (r.impact) lines.push('', '【涉及文件 / 接口】', r.impact)
  if (r.invariants) lines.push('', '【不可动清单】', r.invariants)
  if (r.risk) lines.push('', '【风险与回滚】', r.risk)
  if (r.note) lines.push('', '【备注】', r.note)
  if (r.changes) lines.push('', '【变更记录】', r.changes)
  const warnings = warningsOf(r)
  if (warnings.length) lines.push('', '待补：' + warnings.join('；'))
  return lines.join('\n')
}

function fmtSaved(value, action) {
  const v = value || {}
  if (v.ok === false) return '需求' + action + '失败：' + (v.error || '未知原因')
  const r = v.row || {}
  const lines = ['已' + action + '：' + (r.code || '') + ' · ' + (r.title || '')]
  if (v.warnings && v.warnings.length) lines.push('待补：' + v.warnings.join('；'))
  return lines.join('\n')
}

function fmtDeleted(value) {
  const v = value || {}
  if (v.ok === false) return '需求删除失败：' + (v.error || '未知原因')
  return '已删除：' + (v.code || '') + ' · ' + (v.title || '')
}

function resolveTarget(svc, a) {
  const rawId = a && a.id
  let id = Number(rawId) || 0
  let code = String((a && a.code) || '').trim()
  if (!id && !code && typeof rawId === 'string' && rawId.trim()) {
    const s = rawId.trim()
    if (/^REQ-/i.test(s)) code = s
  }
  if (!id && !code) return { ok: false, error: '需要 id 或 code（如 12 或 REQ-20261130-01）' }
  if (!id) {
    const l = svc.list({ q: code })
    const hit = (l.rows || []).filter(function (x) { return String(x.code || '').toLowerCase() === code.toLowerCase() })[0]
    if (!hit) return { ok: false, error: '没有编号为 ' + code + ' 的需求' }
    id = Number(hit.id)
  }
  const g = svc.get(id)
  if (!g || !g.ok) return { ok: false, error: (g && g.err) || '没有这条需求' }
  return { ok: true, row: g.row }
}

function textProps(keys) {
  const out = {
    title: { type: 'string', description: '一句话说清要做什么（必填）' },
    project: { type: 'string', description: '项目根目录，例如 D:\\codeData\\myself\\mlw' },
    project_name: { type: 'string', description: '项目显示名，例如 mlw' },
    module: { type: 'string', description: '模块 / 功能名' },
    priority: { type: 'string', description: 'P0 / P1 / P2 / P3，默认 P2' },
    status: { type: 'string', description: '待开发 / 开发中 / 待验收 / 已完成 / 搁置 / 取消，默认 待开发' },
    background: { type: 'string', description: '② 背景：现状问题、为什么做' },
    goal: { type: 'string', description: '② 目标：做完后能干什么（可观测结果）' },
    out_scope: { type: 'string', description: '② 范围外：这次明确不做什么' },
    features: { type: 'string', description: '③ 功能点：一行一条，F1 [必须] …' },
    tables_sql: { type: 'string', description: '④ 相关表：完整 CREATE TABLE / ALTER TABLE SQL（一张或多张表，自动解析成表卡）' },
    migration_sql: { type: 'string', description: '④ 迁移 SQL（可执行）' },
    rollback_sql: { type: 'string', description: '④ 回滚 SQL' },
    acceptance: { type: 'string', description: '⑤ 验收标准：A1 对应 F1，写正常 / 边界 / 异常' },
    dod: { type: 'string', description: '⑤ 完成定义：什么算做完' },
    impact: { type: 'string', description: '⑥ 涉及文件 / 接口 / 依赖' },
    invariants: { type: 'string', description: '⑥ 不可动清单' },
    risk: { type: 'string', description: '⑥ 风险与回滚' },
    note: { type: 'string', description: '⑦ 备注' },
    changes: { type: 'string', description: '⑦ 变更记录：谁改了什么、为什么' }
  }
  const picked = {}
  keys.forEach(function (k) { if (out[k]) picked[k] = out[k] })
  return picked
}

function tableSchema() {  return {
    type: 'array',
    description: '可选，结构化表卡；一般直接给 tables_sql 即可。每项 { name, action, indexes, fields[] }。',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string' },
        action: { type: 'string', description: '新建 / 改字段 / 仅关联' },
        indexes: { type: 'string' },
        fields: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              name: { type: 'string' },
              type: { type: 'string' },
              required: { type: 'boolean' },
              def: { type: 'string' },
              desc: { type: 'string' }
            }
          }
        }
      },
      required: ['name']
    }
  }
}

// UI 参考图（可选）：只在需求要还原界面 / 有设计稿时才传，纯逻辑需求不传
function uiImagesSchema() {
  return {
    type: 'array',
    items: { type: 'string' },
    description: '可选：本机图片绝对路径（png/jpg/jpeg/webp/gif/bmp，单张 ≤20 MB，最多 12 张）。'
      + '工具会把图按需求编号复制进 外壳\\data\\需求附件\\<编号> 并挂到这条需求的 UI 参考图；纯逻辑需求不要传。'
  }
}

function toolDefs(svc) {
  const out = []
  const meta = svc.meta()
  const statuses = ((meta && meta.statuses) || [])
  const priorities = ((meta && meta.priorities) || [])

  out.push({
    name: 'requirements_list',
    description:
      '查程序开发需求台账（SQLite，独立于工作台记忆）。用户问「有哪些需求 / 某项目还有什么没做 / 查一下需求」时用。'
      + '\n支持关键词、状态、项目、项目名过滤；只返回摘要，详情用 requirements_get。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        q: { type: 'string', description: '搜索标题 / 编号 / 模块 / 背景 / 功能点' },
        status: { type: 'string', description: '按状态精确筛选：' + statuses.join(' / ') },
        project: { type: 'string', description: '项目根目录精确筛选；未填项目传 __none__' },
        project_name: { type: 'string', description: '按项目显示名包含匹配（如 mlw）' },
        limit: { type: 'number', description: '最多返回几条，默认 30，最大 200' }
      }
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtList(value) }]
    },
    execute: async (args) => {
      try {
        const a = args || {}
        const status = String(a.status || '').trim()
        if (status && statuses.indexOf(status) < 0) {
          return { ok: false, error: '状态不合法：' + status + '；可用：' + statuses.join(' / ') }
        }
        const project = String(a.project || '').trim()
        const r = svc.list({
          q: String(a.q || ''),
          status: status,
          project: project
        })
        let rows = r.rows || []
        const projectName = String(a.project_name || '').trim().toLowerCase()
        if (projectName) rows = rows.filter(function (x) {
          return String(x.project_name || '').toLowerCase().indexOf(projectName) >= 0
        })
        const total = rows.length
        const limit = Math.max(1, Math.min(200, Number(a.limit) || 30))
        const filters = []
        if (a.q) filters.push('关键词=' + a.q)
        if (status) filters.push('状态=' + status)
        if (project) filters.push('项目=' + (project === '__none__' ? '未填项目' : project))
        if (a.project_name) filters.push('项目名=' + a.project_name)
        return { ok: true, total: total, count: Math.min(total, limit), filters: filters, rows: rows.slice(0, limit) }
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) }
      }
    }
  })

  out.push({
    name: 'requirements_get',
    description:
      '读一条需求的完整 7 段内容（背景 / 目标 / 功能点 / 相关表与 SQL / 验收 / 影响面 / 备注）。'
      + '\n用户要「看某条需求 / 按编号找需求 / 把需求细节拿出来」时用；参数传 id 或 code。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'number', description: '需求 id' },
        code: { type: 'string', description: '需求编号，如 REQ-20261130-01' }
      }
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtDetail(value) }]
    },
    execute: async (args) => {
      try {
        const target = resolveTarget(svc, args || {})
        if (!target.ok) return { ok: false, error: target.error }
        return { ok: true, row: target.row, warnings: warningsOf(target.row) }
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) }
      }
    }
  })

  out.push({
    name: 'requirements_create',
    description:
      '新增一条程序开发需求。标题必填；按 7 段模板填背景 / 目标 / 功能点 / 相关表 / 验收 / 影响面，越完整实现偏差越小。'
      + '\n涉及建表或改表时，把完整 SQL 放进 tables_sql（一张或多张表），会自动解析成表卡；不要逐字段手抄。'
      + '\n需求要还原界面时再传 ui_images（本机图片绝对路径）；纯逻辑需求不传。'
      + '\n写入的是需求台账，不是工作台记忆。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: Object.assign(textProps(TEXT_KEYS), { tables: tableSchema(), ui_images: uiImagesSchema() }),
      required: ['title']
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtSaved(value, '新增') }]
    },
    execute: async (args) => {
      try {
        const a = args || {}
        if (a.status && statuses.indexOf(String(a.status)) < 0) {
          return { ok: false, error: '状态不合法：' + a.status + '；可用：' + statuses.join(' / ') }
        }
        if (a.priority && priorities.indexOf(String(a.priority)) < 0) {
          return { ok: false, error: '优先级不合法：' + a.priority + '；可用：' + priorities.join(' / ') }
        }
        const payload = {}
        TEXT_KEYS.forEach(function (k) { if (has(a, k)) payload[k] = a[k] })
        if (Array.isArray(a.tables)) payload.tables = a.tables
        const r = svc.create(payload)
        if (!r || !r.ok) return { ok: false, error: (r && r.err) || '写入失败' }
        // UI 参考图（可选）：先落需求，再往这条需求里补图（附件目录 + 元数据）
        const extra = []
        const imgPaths = Array.isArray(a.ui_images)
          ? a.ui_images.filter(function (p) { return String(p || '').trim() }) : []
        if (imgPaths.length) {
          const ar = svc.addImages(r.id, imgPaths)
          if (!ar || !ar.ok) extra.push('UI 参考图没加上：' + ((ar && ar.err) || '未知'))
          else if (ar.skipped && ar.skipped.length) extra.push('部分图没加上：' + ar.skipped.join('；'))
        }
        const g = svc.get(r.id)
        if (!g || !g.ok) return { ok: true, id: r.id, code: r.code, warnings: ['需求已写入，但回读失败：' + ((g && g.err) || '未知')].concat(extra) }
        return { ok: true, id: r.id, code: r.code, row: g.row, warnings: warningsOf(g.row).concat(extra) }
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) }
      }
    }
  })

  out.push({
    name: 'requirements_update',
    description:
      '修改一条需求。只传要改的字段（如 status / features / acceptance / tables_sql），其余字段保留原值。'
      + '\n传 id 或 code 定位；改标题、状态、验收、相关表都走这里。删除请用 requirements_delete（需要 confirm）。'
      + '\n要把界面参考图挂到这条需求上时传 ui_images（本机绝对路径）；纯逻辑需求不用传。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: Object.assign(textProps(TEXT_KEYS), {
        id: { type: 'number', description: '需求 id' },
        code: { type: 'string', description: '需求编号' },
        tables: tableSchema(),
        ui_images: uiImagesSchema()
      })
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtSaved(value, '更新') }]
    },
    execute: async (args) => {
      try {
        const a = args || {}
        if (a.status && statuses.indexOf(String(a.status)) < 0) {
          return { ok: false, error: '状态不合法：' + a.status + '；可用：' + statuses.join(' / ') }
        }
        if (a.priority && priorities.indexOf(String(a.priority)) < 0) {
          return { ok: false, error: '优先级不合法：' + a.priority + '；可用：' + priorities.join(' / ') }
        }
        const target = resolveTarget(svc, a)
        if (!target.ok) return { ok: false, error: target.error }
        const row = target.row
        const payload = Object.assign({}, row)
        payload.id = row.id
        TEXT_KEYS.forEach(function (k) { if (has(a, k)) payload[k] = a[k] })
        if (Array.isArray(a.tables)) payload.tables = a.tables
        // 改 SQL 但没同时给结构化表 → 清空旧表，让 save 按新 SQL 重新识别
        if (has(a, 'tables_sql') && !Array.isArray(a.tables)) payload.tables = []
        const r = svc.save(payload)
        if (!r || !r.ok) return { ok: false, error: (r && r.err) || '保存失败' }
        // UI 参考图（可选）：追加进这条需求（不清掉已有的图）
        const extra = []
        const imgPaths = Array.isArray(a.ui_images)
          ? a.ui_images.filter(function (p) { return String(p || '').trim() }) : []
        if (imgPaths.length) {
          const ar = svc.addImages(row.id, imgPaths)
          if (!ar || !ar.ok) extra.push('UI 参考图没加上：' + ((ar && ar.err) || '未知'))
          else if (ar.skipped && ar.skipped.length) extra.push('部分图没加上：' + ar.skipped.join('；'))
        }
        const g = svc.get(row.id)
        if (!g || !g.ok) return { ok: true, id: row.id, code: row.code, warnings: ['已保存，但回读失败：' + ((g && g.err) || '未知')].concat(extra) }
        return { ok: true, id: row.id, code: row.code, row: g.row, warnings: warningsOf(g.row).concat(extra) }
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) }
      }
    }
  })

  out.push({
    name: 'requirements_delete',
    description:
      '删除一条需求。必须由用户明确要求删除，且 confirm=true 才执行；不要自行清理需求台账。'
      + '\n删之前建议先 requirements_get 确认编号与标题；删除会同时清掉该需求的编辑草稿。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'number', description: '需求 id' },
        code: { type: 'string', description: '需求编号' },
        confirm: { type: 'boolean', description: '必须显式传 true；缺省或 false 直接拒绝删除' }
      }
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtDeleted(value) }]
    },
    execute: async (args) => {
      try {
        const a = args || {}
        if (a.confirm !== true) {
          return { ok: false, error: '删除需求需要 confirm=true，且必须先得到用户的明确删除指令' }
        }
        const target = resolveTarget(svc, a)
        if (!target.ok) return { ok: false, error: target.error }
        const r = svc.remove(target.row.id)
        if (!r || !r.ok) return { ok: false, error: (r && r.err) || '删除失败' }
        return { ok: true, id: target.row.id, code: target.row.code, title: target.row.title }
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) }
      }
    }
  })

  return out
}

export function apply(ctx) {
  let service = null
  try {
    const lib = loadLib()
    if (!lib.ok) throw new Error(lib.error)
    service = makeService(lib.lib, ctx.logger)
  } catch (e) {
    try { ctx.logger.warn('[requirements] 初始化失败：' + String((e && e.message) || e)) } catch { /* logger 不可用 */ }
    return
  }
  try {
    const tools = serviceOf(ctx, 'tools')
    if (!tools || typeof tools.register !== 'function') throw new Error('tools service 不可用')
    const defs = toolDefs(service)
    for (const def of defs) {
      try {
        const dispose = tools.register(def)
        if (typeof dispose === 'function' && typeof ctx.effect === 'function') {
          ctx.effect(() => dispose, 'requirements: ' + def.name)
        }
      } catch (e) {
        try { ctx.logger.warn('[requirements] 注册 ' + def.name + ' 失败：' + String((e && e.message) || e)) } catch { /* logger 不可用 */ }
      }
    }
    try { ctx.logger.info('[requirements] 已注册 ' + defs.length + ' 个需求台账工具') } catch { /* logger 不可用 */ }
  } catch (e) {
    try { ctx.logger.warn('[requirements] 工具注册失败：' + String((e && e.message) || e)) } catch { /* logger 不可用 */ }
  }
}

export const _test = {
  toolDefs,
  resolveTarget,
  warningsOf,
  fmtList,
  fmtDetail,
  tableSummary
}
