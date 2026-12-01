// requirement-sql.js —— 从完整 SQL 里识别「相关表」（2026-11-30）
//
// 用途：需求记录第 ④ 段不再让人一张表一张表、一个字段一个字段手填。
// 用户粘贴完整建表 / 改表 SQL，这里解析出表名、字段、类型、NOT NULL、DEFAULT、
// 注释、索引与 REFERENCES；SQL 可以只有一张表，也可以是多张表。
//
// 支持的范围：CREATE TABLE / CREATE VIRTUAL TABLE / CREATE INDEX / ALTER TABLE ADD|MODIFY|CHANGE|RENAME。
// 不追求 SQL 方言全覆盖，只做「够填需求记录」的结构提取；解析失败不抛错，返回空数组。
// 文本里可能带 -- 注释、/* */ 注释、引号标识符（"x" / `x` / [x]），都按 SQL 习惯忽略。
'use strict'

const STOP_WORDS = new Set([
  'NOT', 'NULL', 'DEFAULT', 'PRIMARY', 'UNIQUE', 'REFERENCES', 'CHECK', 'COLLATE',
  'CONSTRAINT', 'GENERATED', 'AUTO_INCREMENT', 'AUTOINCREMENT', 'COMMENT', 'ON',
  'AS', 'STORED', 'VIRTUAL', 'AFTER', 'FIRST', 'IDENTITY'
])

const CONSTRAINT_WORDS = /^(?:PRIMARY\s+KEY|UNIQUE|KEY|INDEX|CONSTRAINT|FOREIGN\s+KEY|CHECK|FULLTEXT|SPATIAL|EXCLUDE)\b/i

function isSpace(ch) { return /\s/.test(ch || '') }

// 1. 按顶层分号切语句：字符串、括号、注释里的分号不算
function splitStatements(sql) {
  const out = []
  let buf = ''
  let quote = ''
  let depth = 0
  let lineComment = false
  let blockComment = false
  const text = String(sql || '')
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const next = text[i + 1]
    if (lineComment) {
      buf += ch
      if (ch === '\n') lineComment = false
      continue
    }
    if (blockComment) {
      buf += ch
      if (ch === '*' && next === '/') { buf += next; i++; blockComment = false }
      continue
    }
    if (quote) {
      buf += ch
      if (ch === '\\' && quote !== ']' && next) { buf += next; i++; continue }
      if (ch === quote) {
        if (next === quote) { buf += next; i++; continue }
        quote = ''
      }
      continue
    }
    if (ch === '-' && next === '-') { lineComment = true; buf += '--'; i++; continue }
    if (ch === '/' && next === '*') { blockComment = true; buf += '/*'; i++; continue }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; buf += ch; continue }
    if (ch === '[') { quote = ']'; buf += ch; continue }
    if (ch === '(') { depth++; buf += ch; continue }
    if (ch === ')') { if (depth > 0) depth--; buf += ch; continue }
    if (ch === ';' && depth === 0) {
      if (buf.trim()) out.push(buf)
      buf = ''
      continue
    }
    buf += ch
  }
  if (buf.trim()) out.push(buf)
  return out
}

// 2. 按顶层逗号切字段：括号、字符串、注释里的逗号不算
function splitTop(text) {
  const out = []
  let buf = ''
  let quote = ''
  let depth = 0
  let lineComment = false
  let blockComment = false
  const s = String(text || '')
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    const next = s[i + 1]
    if (lineComment) {
      buf += ch
      if (ch === '\n') lineComment = false
      continue
    }
    if (blockComment) {
      buf += ch
      if (ch === '*' && next === '/') { buf += next; i++; blockComment = false }
      continue
    }
    if (quote) {
      buf += ch
      if (ch === '\\' && quote !== ']' && next) { buf += next; i++; continue }
      if (ch === quote) {
        if (next === quote) { buf += next; i++; continue }
        quote = ''
      }
      continue
    }
    if (ch === '-' && next === '-') { lineComment = true; buf += '--'; i++; continue }
    if (ch === '/' && next === '*') { blockComment = true; buf += '/*'; i++; continue }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; buf += ch; continue }
    if (ch === '[') { quote = ']'; buf += ch; continue }
    if (ch === '(') { depth++; buf += ch; continue }
    if (ch === ')') { if (depth > 0) depth--; buf += ch; continue }
    if (ch === ',' && depth === 0) {
      out.push(buf)
      buf = ''
      // 行尾注释常写在逗号后面：`id INT, -- 主键`。它属于上一个字段，先挂回去，
      // 这样字段说明不会跑到下一个字段身上。
      let j = i + 1
      while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++
      if (s[j] === '-' && s[j + 1] === '-') {
        let nl = s.indexOf('\n', j)
        if (nl < 0) nl = s.length
        if (out.length) out[out.length - 1] += '\n' + s.slice(j, nl)
        i = nl >= s.length ? s.length : nl
        continue
      }
      continue
    }
    buf += ch
  }
  out.push(buf)
  return out
}

// 3. 去掉语句开头的注释，免得 CREATE 前面带一段说明就匹配不上
function dropLeadingComments(text) {
  let s = String(text || '').replace(/^\uFEFF/, '').trim()
  while (s) {
    if (s.startsWith('--')) {
      const nl = s.indexOf('\n')
      if (nl < 0) return ''
      s = s.slice(nl + 1).trim()
      continue
    }
    if (s.startsWith('/*')) {
      const end = s.indexOf('*/')
      if (end < 0) return ''
      s = s.slice(end + 2).trim()
      continue
    }
    if (s[0] === '#') {
      const nl = s.indexOf('\n')
      if (nl < 0) return ''
      s = s.slice(nl + 1).trim()
      continue
    }
    break
  }
  return s
}

// 4. 读标识符：支持 schema.table、双引号 / 反引号 / 方括号，返回结束位置
function readIdent(text, start) {
  const s = String(text || '')
  let i = Number(start) || 0
  const parts = []
  while (i < s.length) {
    while (i < s.length && isSpace(s[i])) i++
    if (i >= s.length) break
    let part = ''
    const ch = s[i]
    if (ch === '"' || ch === '`') {
      const quote = ch
      i++
      while (i < s.length) {
        if (s[i] === quote) {
          if (s[i + 1] === quote) { part += quote; i += 2; continue }
          i++
          break
        }
        if (s[i] === '\\' && quote !== ']' && s[i + 1]) { part += s[i + 1]; i += 2; continue }
        part += s[i]
        i++
      }
    } else if (ch === '[') {
      i++
      while (i < s.length) {
        if (s[i] === ']') {
          if (s[i + 1] === ']') { part += ']'; i += 2; continue }
          i++
          break
        }
        part += s[i]
        i++
      }
    } else {
      while (i < s.length && !/[\s(),;.]/.test(s[i])) { part += s[i]; i++ }
    }
    if (!part) break
    parts.push(part)
    let save = i
    while (i < s.length && isSpace(s[i])) i++
    if (s[i] === '.') { i++; continue }
    i = save
    break
  }
  return { name: parts.join('.'), next: i }
}

// 5. 找配对的右括号；字符串 / 注释里的括号不算
function findCloseParen(text, openIndex) {
  const s = String(text || '')
  let depth = 0
  let quote = ''
  let lineComment = false
  let blockComment = false
  for (let i = Number(openIndex) || 0; i < s.length; i++) {
    const ch = s[i]
    const next = s[i + 1]
    if (lineComment) { if (ch === '\n') lineComment = false; continue }
    if (blockComment) { if (ch === '*' && next === '/') { i++; blockComment = false } continue }
    if (quote) {
      if (ch === '\\' && quote !== ']' && next) { i++; continue }
      if (ch === quote) {
        if (next === quote) { i++; continue }
        quote = ''
      }
      continue
    }
    if (ch === '-' && next === '-') { lineComment = true; i++; continue }
    if (ch === '/' && next === '*') { blockComment = true; i++; continue }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '[') { quote = ']'; continue }
    if (ch === '(') depth++
    if (ch === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

// 6. 找行注释起点（引号里的 -- 不算）
function findLineComment(text) {
  const s = String(text || '')
  let quote = ''
  let blockComment = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    const next = s[i + 1]
    if (blockComment) { if (ch === '*' && next === '/') { i++; blockComment = false } continue }
    if (quote) {
      if (ch === '\\' && quote !== ']' && next) { i++; continue }
      if (ch === quote) {
        if (next === quote) { i++; continue }
        quote = ''
      }
      continue
    }
    if (ch === '/' && next === '*') { blockComment = true; i++; continue }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '[') { quote = ']'; continue }
    if (ch === '-' && next === '-') return i
  }
  return -1
}

function unquoteSql(raw) {
  let s = String(raw || '').trim()
  if (!s) return ''
  const first = s[0]
  if ((first === "'" || first === '"' || first === '`') && s[s.length - 1] === first) {
    s = s.slice(1, -1)
    s = s.split(first + first).join(first)
  } else if (first === '[' && s[s.length - 1] === ']') {
    s = s.slice(1, -1).split(']]').join(']')
  }
  return s.trim()
}

// 7. 清理一个字段片段：拆出前置注释、后置注释、COMMENT '...'
function cleanItem(raw) {
  let s = String(raw || '').trim()
  const lead = []
  while (s) {
    if (s.startsWith('--')) {
      const nl = s.indexOf('\n')
      const line = nl < 0 ? s.slice(2) : s.slice(2, nl)
      lead.push(line.trim())
      s = nl < 0 ? '' : s.slice(nl + 1).trim()
      continue
    }
    if (s.startsWith('/*')) {
      const end = s.indexOf('*/')
      if (end < 0) { s = ''; break }
      s = s.slice(end + 2).trim()
      continue
    }
    break
  }
  let desc = ''
  const at = findLineComment(s)
  if (at >= 0) {
    desc = s.slice(at + 2).trim()
    s = s.slice(0, at).trim()
  }
  const cm = /COMMENT\s+('(?:''|[^'])*'|"(?:""|[^"])*")/i.exec(s)
  if (cm) {
    desc = desc || unquoteSql(cm[1])
    s = (s.slice(0, cm.index) + s.slice(cm.index + cm[0].length)).trim()
  }
  return { code: s, desc: desc, lead: lead }
}

function isConstraint(code) {
  return CONSTRAINT_WORDS.test(String(code || '').trim())
}

// 表级 PRIMARY KEY (a, b)：把这些字段标成必填（PRIMARY KEY 隐含 NOT NULL）
function markPrimaryColumns(code, table) {
  if (!/\bPRIMARY\s+KEY\b/i.test(String(code || ''))) return
  const text = String(code || '')
  const open = text.indexOf('(')
  if (open < 0) return
  const close = findCloseParen(text, open)
  if (close < 0) return
  const names = splitTop(text.slice(open + 1, close)).map(function (raw) {
    const id = readIdent(raw, 0)
    return id.name ? id.name.toLowerCase() : ''
  }).filter(Boolean)
  if (!names.length || !table || !Array.isArray(table.fields)) return
  table.fields.forEach(function (f) {
    if (names.indexOf(String(f.name || '').toLowerCase()) >= 0) f.required = true
  })
}

function refsIn(text) {
  const out = []
  const s = String(text || '')
  const re = /\bREFERENCES\b/ig
  let m
  while ((m = re.exec(s))) {
    const id = readIdent(s, m.index + m[0].length)
    if (id.name) out.push(id.name)
    re.lastIndex = Math.max(re.lastIndex, id.next)
  }
  return out
}

// 8. 类型与约束分界：按第一个「约束关键字」切开，VARCHAR(255) / DOUBLE PRECISION 都保留
function splitTypeFlags(rest) {
  const s = String(rest || '')
  if (!s) return { type: '', flags: '' }
  const firstWord = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s)
  if (firstWord && STOP_WORDS.has(firstWord[0].toUpperCase())) return { type: '', flags: s }
  let depth = 0
  let quote = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    const next = s[i + 1]
    if (quote) {
      if (ch === '\\' && quote !== ']' && next) { i++; continue }
      if (ch === quote) {
        if (next === quote) { i++; continue }
        quote = ''
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '[') { quote = ']'; continue }
    if (ch === '(') { depth++; continue }
    if (ch === ')') { if (depth > 0) depth--; continue }
    if (depth === 0 && isSpace(ch)) {
      const tail = s.slice(i)
      const wm = /^\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(tail)
      if (wm && STOP_WORDS.has(wm[1].toUpperCase())) {
        return { type: s.slice(0, i).trim(), flags: tail.trim() }
      }
    }
  }
  return { type: s.trim(), flags: '' }
}

// 9. 读 DEFAULT 后面的表达式：支持字符串、括号函数、CURRENT_TIMESTAMP 等
function readDefaultExpr(text) {
  const s = String(text || '')
  let i = 0
  while (i < s.length && isSpace(s[i])) i++
  if (i >= s.length) return ''
  const ch = s[i]
  if (ch === "'" || ch === '"' || ch === '`') {
    const quote = ch
    let out = ch
    i++
    while (i < s.length) {
      out += s[i]
      if (s[i] === '\\' && s[i + 1]) { out += s[i + 1]; i += 2; continue }
      if (s[i] === quote) {
        if (s[i + 1] === quote) { out += s[i + 1]; i += 2; continue }
        i++
        break
      }
      i++
    }
    return out
  }
  if (ch === '(') {
    const close = findCloseParen(s, i)
    return close < 0 ? s.slice(i) : s.slice(i, close + 1)
  }
  let depth = 0
  let quote = ''
  let out = ''
  for (; i < s.length; i++) {
    const c = s[i]
    if (quote) {
      out += c
      if (c === '\\' && quote !== ']' && s[i + 1]) { out += s[i + 1]; i++; continue }
      if (c === quote) {
        if (s[i + 1] === quote) { out += s[i + 1]; i++; continue }
        quote = ''
      }
      continue
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; out += c; continue }
    if (c === '[') { quote = ']'; out += c; continue }
    if (c === '(') depth++
    if (c === ')') { if (depth > 0) depth--; out += c; continue }
    if (depth === 0 && (isSpace(c) || c === ',')) break
    out += c
  }
  return out
}

// 10. 解析一个字段：名称、类型、NOT NULL、DEFAULT、注释、REFERENCES
function parseColumnCode(code, desc) {
  const text = String(code || '').trim()
  if (!text) return null
  const id = readIdent(text, 0)
  if (!id.name) return null
  const name = id.name
  const rest = text.slice(id.next).trim()
  const tf = splitTypeFlags(rest)
  const flags = tf.flags || ''
  const required = /\bNOT\s+NULL\b/i.test(flags) || /\bPRIMARY\s+KEY\b/i.test(flags)
  let def = ''
  const dm = /\bDEFAULT\b/i.exec(flags)
  if (dm) {
    const raw = readDefaultExpr(flags.slice(dm.index + dm[0].length)).trim()
    if (raw && raw.toUpperCase() !== 'NULL') def = raw
  }
  return {
    name: name,
    type: tf.type || '',
    required: required,
    def: def,
    desc: String(desc || '').trim(),
    refs: refsIn(text)
  }
}

// 11. 解析表体：字段 + 表级约束（PRIMARY KEY / UNIQUE / FOREIGN KEY 等）
function parseBody(body, table, api) {
  const items = splitTop(body)
  items.forEach(function (raw) {
    const c = cleanItem(raw)
    let desc = c.desc
    if (c.lead.length) {
      const leadText = c.lead.join(' ').trim()
      if (!desc) desc = leadText
    }
    if (!c.code) return
    if (isConstraint(c.code)) {
      api.addIndex(table, c.code)
      markPrimaryColumns(c.code, table)
      refsIn(c.code).forEach(function (ref) { api.ensure(ref, '仅关联') })
      return
    }
    const f = parseColumnCode(c.code, desc)
    if (!f) return
    const refs = f.refs || []
    delete f.refs
    api.addField(table, f, true)
    refs.forEach(function (ref) {
      api.ensure(ref, '仅关联')
      api.addIndex(table, 'FOREIGN KEY (' + f.name + ') REFERENCES ' + ref)
    })
  })
}

function makeApi() {
  const tables = []
  const map = Object.create(null)

  function keyOf(name) { return String(name || '').trim().toLowerCase() }

  function ensure(name, action) {
    const clean = String(name || '').trim()
    if (!clean) return null
    const key = keyOf(clean)
    let t = map[key]
    if (!t) {
      t = { name: clean, action: action || '新建', indexes: '', fields: [], source: 'sql' }
      map[key] = t
      tables.push(t)
      return t
    }
    if (action === '新建') t.action = '新建'
    else if (t.action === '仅关联' && action === '改字段') t.action = '改字段'
    return t
  }

  function addField(table, field, replace) {
    if (!table || !field || !field.name) return
    const key = keyOf(field.name)
    const at = table.fields.findIndex(function (f) { return keyOf(f.name) === key })
    if (at >= 0) {
      if (replace) table.fields[at] = field
      return
    }
    if (table.fields.length >= 200) return
    table.fields.push(field)
  }

  function addIndex(table, text) {
    const v = String(text || '').trim()
    if (!table || !v) return
    if (!table.indexes) table.indexes = v
    else if (table.indexes.indexOf(v) < 0) table.indexes += '; ' + v
  }

  return { tables, ensure, addField, addIndex }
}

function parseVirtual(stmt, api) {
  const m = /^\s*CREATE\s+VIRTUAL\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(stmt)
  if (!m) return
  const id = readIdent(stmt, m[0].length)
  if (!id.name) return
  const t = api.ensure(id.name, '新建')
  const using = /\bUSING\s+([A-Za-z0-9_]+)/i.exec(stmt.slice(id.next))
  if (using) api.addIndex(t, 'VIRTUAL TABLE USING ' + using[1])
  // fts5(text, content='messages', ...) 里第一个裸标识符是索引列；content=/tokenize= 这类是选项
  const open = stmt.indexOf('(', id.next)
  if (open < 0) return
  const close = findCloseParen(stmt, open)
  if (close < 0) return
  splitTop(stmt.slice(open + 1, close)).forEach(function (raw) {
    const c = cleanItem(raw)
    const code = String(c.code || '').trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(code)) return
    api.addField(t, { name: code, type: 'TEXT', required: false, def: '', desc: c.desc || '' }, true)
  })
}

function parseCreate(stmt, api) {
  const m = /^\s*CREATE\s+(?:UNLOGGED\s+|TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(stmt)
  if (!m) return
  const id = readIdent(stmt, m[0].length)
  if (!id.name) return
  const table = api.ensure(id.name, '新建')
  if (!/^\s*\(/.test(stmt.slice(id.next))) return
  const open = stmt.indexOf('(', id.next)
  if (open < 0) return
  const close = findCloseParen(stmt, open)
  if (close < 0) return
  parseBody(stmt.slice(open + 1, close), table, api)
}

function parseIndex(stmt, api) {
  const m = /^\s*CREATE\s+(UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(stmt)
  if (!m) return
  const idx = readIdent(stmt, m[0].length)
  if (!idx.name) return
  const on = /\bON\b/i.exec(stmt.slice(idx.next))
  if (!on) return
  const tableId = readIdent(stmt, idx.next + on.index + 2)
  if (!tableId.name) return
  const open = stmt.indexOf('(', tableId.next)
  if (open < 0) return
  const close = findCloseParen(stmt, open)
  if (close < 0) return
  const cols = stmt.slice(open + 1, close).replace(/\s+/g, ' ').trim()
  const table = api.ensure(tableId.name, '改字段')
  api.addIndex(table, (m[1] ? 'UNIQUE ' : '') + 'INDEX ' + idx.name + '(' + cols + ')')
}

function parseAlter(stmt, api) {
  const m = /^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?/i.exec(stmt)
  if (!m) return
  const id = readIdent(stmt, m[0].length)
  if (!id.name) return
  const table = api.ensure(id.name, '改字段')
  const rest = stmt.slice(id.next).trim()

  const add = /^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(rest)
  if (add) {
    let body = rest.slice(add[0].length).trim()
    if (body[0] === '(' && body[body.length - 1] === ')') body = body.slice(1, -1)
    if (isConstraint(body)) {
      api.addIndex(table, body)
      markPrimaryColumns(body, table)
      refsIn(body).forEach(function (ref) { api.ensure(ref, '仅关联') })
    } else {
      parseBody(body, table, api)
    }
    return
  }

  const mod = /^MODIFY\s+(?:COLUMN\s+)?/i.exec(rest)
  if (mod) {
    parseBody(rest.slice(mod[0].length), table, api)
    return
  }

  const alterCol = /^ALTER\s+(?:COLUMN\s+)?/i.exec(rest)
  if (alterCol) {
    api.addIndex(table, rest)
    return
  }

  const change = /^CHANGE\s+(?:COLUMN\s+)?/i.exec(rest)
  if (change) {
    const oldId = readIdent(rest, change[0].length)
    if (oldId.name) parseBody(rest.slice(oldId.next), table, api)
    return
  }

  const rename = /^RENAME\s+TO\s+/i.exec(rest)
  if (rename) {
    const to = readIdent(rest, rename[0].length)
    if (to.name) api.addIndex(table, 'RENAME TO ' + to.name)
    return
  }

  const drop = /^DROP\s+(?:COLUMN\s+)?/i.exec(rest)
  if (drop) {
    const col = readIdent(rest, drop[0].length)
    if (col.name) api.addIndex(table, 'DROP COLUMN ' + col.name)
  }
}

function parseSql(sql) {
  const text = String(sql || '')
  if (!text.trim()) return []
  const api = makeApi()
  const statements = splitStatements(text)
  statements.forEach(function (raw) {
    const stmt = dropLeadingComments(raw)
    if (!stmt) return
    if (/^\s*CREATE\b/i.test(stmt)) {
      if (/^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(stmt)) { parseVirtual(stmt, api); return }
      if (/^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(stmt)) parseIndex(stmt, api)
      else parseCreate(stmt, api)
      return
    }
    if (/^\s*ALTER\s+TABLE\b/i.test(stmt)) parseAlter(stmt, api)
  })
  return api.tables.map(function (t) {
    return {
      name: t.name,
      action: t.action,
      indexes: t.indexes,
      source: 'sql',
      fields: t.fields.map(function (f) {
        return {
          name: f.name,
          type: f.type || '',
          required: !!f.required,
          def: f.def || '',
          desc: f.desc || ''
        }
      })
    }
  })
}

module.exports = { parseSql, splitStatements }
