/**
 * 个性化包 · 共享零件（2026-12-03）
 * 只放「遍历 / 校验 / 解包 / 路径映射」这些无状态函数；主流程在 profile-bundle.mjs。
 * 拆开的原因：主脚本要压在一笔提交 400 行硬上限内，这些函数与业务无关、可单独审。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

// node:sqlite 是实验特性，顶层 import 会连带打出 ExperimentalWarning；只在真用到时加载
const sqlite = () => createRequire(import.meta.url)('node:sqlite')

export const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
export const exists = (p) => { try { return fs.existsSync(p) } catch { return false } }
export const stamp = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/** 递归收文件；skip(rel) 命中就整支跳过。rel 一律用 / 分隔 */
export function walk(dir, skip) {
  const out = []
  if (!exists(dir)) return out
  const rec = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name
      if (skip && skip(r)) continue
      const p = path.join(d, e.name)
      if (e.isDirectory()) rec(p, r)
      else if (e.isFile()) out.push({ p, rel: r })
    }
  }
  rec(dir, '')
  return out
}

/** 备份 / 临时 / 系统垃圾：任何组都不带。后缀允许中文段（如 .bak-20261201-注入块） */
export const junk = (rel) => /(^|\/)(\.DS_Store|desktop\.ini|Thumbs\.db)$/.test(rel) || /\.(bak|bak-[^\s/]+|tmp)(\.|$)/i.test(rel)

/** 包内 rel → 本机绝对路径；认不出的前缀返回 null */
export function targetOf(dsh, data, rel) {
  const parts = rel.split('/')
  const kind = parts[0]
  const rest = parts.slice(1)
  if (kind === '场景记忆') return path.join(dsh, '场景记忆', ...rest)
  if (kind === '桌宠') return path.join(dsh, 'dsh-pet', ...rest)
  if (kind === '技能进化') return path.join(dsh, '技能进化', ...rest)
  if (kind === '技能') return path.join(dsh, 'skills', ...rest)
  if (kind === '规范') return path.join(dsh, 'standards', ...rest)
  if (kind === '设置') {
    if (rest[0] === 'pet') return path.join(data, 'pet', ...rest.slice(1))
    return path.join(data, ...rest)
  }
  if (kind === '素材' && rest[0] === '表情包') return path.join(data, 'stickers', ...rest.slice(1))
  if (rel === '数据/聊天档案.db') return path.join(dsh, '社交档案', 'chat-archive.db')
  if (rel === 'AGENTS.md') return path.join(dsh, 'AGENTS.md')
  return null
}

/**
 * 打开包：目录直接用；.tar.gz 解到 ASCII 临时目录再找 profile\。
 * 不用 tar 的中文路径参数：Windows 下会按 GBK 传参导致客户机解包 Invalid argument。
 */
export function openPack(root, input) {
  if (!input) throw new Error('缺 --包')
  if (!exists(input)) throw new Error('包不存在：' + input)
  if (fs.statSync(input).isDirectory()) {
    if (!exists(path.join(input, '清单.json'))) throw new Error('这个目录里没有 清单.json，不是个性化包：' + input)
    return { dir: input, cleanup: () => {} }
  }
  const tmp = path.join(root, '.profile-open-' + Date.now())
  fs.mkdirSync(tmp, { recursive: true })
  fs.copyFileSync(input, path.join(tmp, 'in.tgz'))
  const r = spawnSync('tar', ['-xzf', 'in.tgz', '-C', '.'], { cwd: tmp, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  if (r.status !== 0) {
    fs.rmSync(tmp, { recursive: true, force: true })
    throw new Error('解包失败（tar 退出码 ' + r.status + '）：' + String(r.stderr || '').slice(0, 300))
  }
  const dir = path.join(tmp, 'profile')
  if (!exists(path.join(dir, '清单.json'))) {
    fs.rmSync(tmp, { recursive: true, force: true })
    throw new Error('解出来的包里没有 清单.json')
  }
  return { dir, cleanup: () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* 临时目录清不掉不挡主流程 */ } } }
}

/** 清单必须是对的文件类型，且不能比本工具新（老工具不猜新格式） */
export function readManifest(dir, schemaVersion) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, '清单.json'), 'utf8'))
  if (m.kind !== 'profile-bundle') throw new Error('清单 kind 不是 profile-bundle：' + m.kind)
  if (Number(m.schemaVersion) > schemaVersion) throw new Error('包 schema v' + m.schemaVersion + ' 比本工具新（v' + schemaVersion + '）：换新工具再恢复')
  return m
}

/** 逐文件 sha256 + 路径合法性（防路径穿越） */
export function verifyPack(dir, m) {
  const bad = []
  for (const e of m.entries || []) {
    const rel = String(e.p || '').replaceAll('\\', '/')
    if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.split('/').includes('..')) { bad.push('非法路径：' + e.p); continue }
    const p = path.join(dir, ...rel.split('/'))
    if (!exists(p)) { bad.push('缺文件：' + rel); continue }
    if (sha256(p) !== e.sha256) bad.push('校验不符：' + rel)
  }
  return bad
}

/** 表有哪些列；表不存在返回 [] */
function colsOf(db, schema, table) {
  try {
    return db.prepare('SELECT name FROM pragma_table_info(?, ?)').all(table, schema).map((c) => c.name)
  } catch { return [] }
}

/**
 * 聊天档案：把包里的库合并进本机库（不替换文件，引擎在跑也安全）。
 * - chats 按 chat_key upsert（补 display_name / 计数 / 最后时间）
 * - messages 按 dedup_key 去重，全文索引由 messages_ai 触发器自动维护
 * - summaries 按 (chat_key,kind,day) 去重；memories / deleted_ranges 按内容去重
 * - sync_state 一律不动：那是本机同步游标，覆盖会重拉或漏拉
 * 返回每张表的增量，给人看。
 */
export function mergeChatArchive(pkgDb, dstDb) {
  const { DatabaseSync } = sqlite()
  const db = new DatabaseSync(dstDb, { timeout: 8000 })
  const report = []
  try {
    db.exec("ATTACH DATABASE '" + String(pkgDb).replaceAll("'", "''") + "' AS pkg")
    const plan = [
      { t: 'chats', conflict: 'chat_key', update: true },
      { t: 'messages', conflict: 'dedup_key', skip: ['id'] },
      { t: 'summaries', conflict: 'chat_key,kind,day', skip: ['id'] },
      { t: 'memories', notExists: ['scope', 'chat_key', 'text'], skip: ['id'] },
      { t: 'deleted_ranges', notExists: ['chat_key', 'from_ts', 'to_ts'], skip: ['id'] },
    ]
    for (const p of plan) {
      const src = colsOf(db, 'pkg', p.t)
      const dst = colsOf(db, 'main', p.t)
      if (!src.length || !dst.length) { report.push(p.t + ' 跳过（一边缺表）'); continue }
      const cols = src.filter((c) => dst.includes(c) && !(p.skip || []).includes(c))
      if (!cols.length) continue
      const list = cols.map((c) => '"' + c + '"').join(',')
      let sql
      if (p.conflict) {
        const keys = p.conflict.split(',')
        const upsert = p.update
          ? ' ON CONFLICT(' + p.conflict + ') DO UPDATE SET ' + cols.filter((c) => !keys.includes(c)).map((c) => '"' + c + '"=excluded."' + c + '"').join(',')
          : ' ON CONFLICT(' + p.conflict + ') DO NOTHING'
        sql = 'INSERT INTO main."' + p.t + '"(' + list + ') SELECT ' + list + ' FROM pkg."' + p.t + '" WHERE 1' + upsert
      } else {
        const cond = p.notExists.map((c) => 'm."' + c + '"=s."' + c + '"').join(' AND ')
        sql = 'INSERT INTO main."' + p.t + '"(' + list + ') SELECT ' + list + ' FROM pkg."' + p.t + '" s'
          + ' WHERE NOT EXISTS (SELECT 1 FROM main."' + p.t + '" m WHERE ' + cond + ')'
      }
      const r = db.prepare(sql).run()
      report.push(p.t + ' +' + (r.changes || 0))
    }
    db.exec('DETACH pkg')
    return report
  } finally { db.close() }
}

/** 库里有几个会话 / 几条消息（核对用，不依赖 sha） */
export function chatArchiveCounts(dbPath) {
  if (!exists(dbPath)) return null
  const { DatabaseSync } = sqlite()
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 4000 })
  try {
    return {
      chats: db.prepare('SELECT count(*) c FROM chats').get().c,
      messages: db.prepare('SELECT count(*) c FROM messages').get().c,
    }
  } catch { return null } finally { db.close() }
}

/** 生成一致快照：直接拷 .db 会丢 -wal 里未落盘的数据，VACUUM INTO 一步合干净 */
export function vacuumInto(srcDb, dstDb) {
  const { DatabaseSync } = sqlite()
  if (exists(dstDb)) fs.rmSync(dstDb, { force: true })
  const db = new DatabaseSync(srcDb, { readOnly: true, timeout: 8000 })
  try { db.exec("VACUUM INTO '" + String(dstDb).replaceAll("'", "''") + "'") } finally { db.close() }
}
