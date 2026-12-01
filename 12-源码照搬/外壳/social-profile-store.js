// social-profile-store.js —— 聊天长期档案的 SQLite 数据面（2026-11-19）
//
// 定位：档案检索层，不是第二大脑。
//   · DSH 会话继续负责当前对话、人格与推理；
//   · 这里只保存「谁在哪个聊天里说过什么」的原文、日期、发送人、chat_key；
//   · 普通闲聊不查本库；只有「昨天/上次/谁说过/原话/某天」这类历史意图才由 DSH 工具查。
//
// 为什么是 node:sqlite：
//   · 当前工作台 Electron 43 内置 Node 24.18，node:sqlite + FTS5 trigram 实测可用；
//   · 不引 better-sqlite3 等原生依赖，避免换机器/升级引擎时重新编译。
// 设计口径：
//   · 原文与日期必须可回溯；message_id/seq/hash 三路去重；
//   · FTS5 用 trigram，中文按子串匹配；精确原话另走 instr，不依赖向量；
//   · 表结构只此一份，外壳服务与 DSH 插件都 require 本文件，禁止复制第二套建表 SQL。
'use strict'

const fs = require('fs')
const path = require('path')

const DB_REL = path.join('社交档案', 'chat-archive.db')
const FTS_TRIGRAM = "tokenize='trigram'"

function dbFile(dshHome) {
  return path.join(String(dshHome || ''), DB_REL)
}

function openDb(file, opts) {
  let DatabaseSync
  try {
    ({ DatabaseSync } = require('node:sqlite'))
  } catch (e) {
    throw new Error('当前 Node 不支持 node:sqlite：' + String((e && e.message) || e))
  }
  const o = opts || {}
  const dir = path.dirname(file)
  if (!o.readOnly) fs.mkdirSync(dir, { recursive: true })
  let db
  try {
    db = new DatabaseSync(file, o.readOnly ? { readOnly: true } : {})
  } catch (e) {
    // node:sqlite 旧版本不接受 options 时退回普通打开；只读意图由调用方保证。
    db = new DatabaseSync(file)
  }
  if (!o.readOnly) {
    db.exec('PRAGMA journal_mode=WAL')
    db.exec('PRAGMA synchronous=NORMAL')
    db.exec('PRAGMA busy_timeout=5000')
    ensureSchema(db)
  }
  return db
}

function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chats (
      chat_key TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      account TEXT NOT NULL DEFAULT '',
      chat_type TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      current_session_id TEXT NOT NULL DEFAULT '',
      first_ts INTEGER NOT NULL DEFAULT 0,
      last_ts INTEGER NOT NULL DEFAULT 0,
      message_count INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS chats_session ON chats(current_session_id);
    CREATE INDEX IF NOT EXISTS chats_last ON chats(last_ts DESC);

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_key TEXT NOT NULL,
      session_id TEXT NOT NULL DEFAULT '',
      direction TEXT NOT NULL DEFAULT 'in',
      sender_id TEXT NOT NULL DEFAULT '',
      sender_name TEXT NOT NULL DEFAULT '',
      ts INTEGER NOT NULL,
      day TEXT NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      raw_json TEXT NOT NULL DEFAULT '',
      source_message_id TEXT NOT NULL DEFAULT '',
      source_seq TEXT NOT NULL DEFAULT '',
      reply_to TEXT NOT NULL DEFAULT '',
      dedup_key TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS messages_chat_ts ON messages(chat_key, ts);
    CREATE INDEX IF NOT EXISTS messages_chat_day ON messages(chat_key, day, ts);
    CREATE INDEX IF NOT EXISTS messages_day ON messages(day, ts);
    CREATE INDEX IF NOT EXISTS messages_sender ON messages(sender_id);

    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      text,
      content='messages',
      content_rowid='id',
      ${FTS_TRIGRAM}
    );
    CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
      INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
    END;
    CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
    END;
    CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE OF text ON messages BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
      INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
    END;

    CREATE TABLE IF NOT EXISTS summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      from_ts INTEGER NOT NULL,
      to_ts INTEGER NOT NULL,
      day TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      msg_count INTEGER NOT NULL DEFAULT 0,
      first_msg_id INTEGER NOT NULL DEFAULT 0,
      last_msg_id INTEGER NOT NULL DEFAULT 0,
      generated_at INTEGER NOT NULL DEFAULT 0,
      UNIQUE(chat_key, kind, day)
    );
    CREATE INDEX IF NOT EXISTS summaries_chat_day ON summaries(chat_key, day);

    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL,
      chat_key TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'fact',
      text TEXT NOT NULL,
      evidence_ids TEXT NOT NULL DEFAULT '[]',
      confidence REAL NOT NULL DEFAULT 0.6,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS memories_scope ON memories(scope, status);
    CREATE INDEX IF NOT EXISTS memories_chat ON memories(chat_key, status);

    CREATE TABLE IF NOT EXISTS sync_state (
      chat_key TEXT PRIMARY KEY,
      last_source_id TEXT NOT NULL DEFAULT '',
      last_ts INTEGER NOT NULL DEFAULT 0,
      initial_done INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    -- 删除墓碑（2026-11-30）：用户在面板里删掉的时段，同步时必须继续拦住。
    -- 只记 [from_ts, to_ts) 与原因，不记正文；一条删除操作一行，量很小。
    CREATE TABLE IF NOT EXISTS deleted_ranges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_key TEXT NOT NULL,
      from_ts INTEGER NOT NULL DEFAULT 0,
      to_ts INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS deleted_ranges_chat ON deleted_ranges(chat_key, from_ts, to_ts);
  `)
}

function nowMs() { return Date.now() }

function dayOf(ts) {
  const n = Number(ts) || 0
  if (!n) return ''
  // 聊天按用户本地（中国标准时间，无夏令时）记日；不依赖宿主机时区。
  return new Date(n + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

function timeOf(ts) {
  const n = Number(ts) || 0
  if (!n) return ''
  const d = new Date(n + 8 * 3600 * 1000)
  const p = (v) => (v < 10 ? '0' : '') + v
  return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes())
}

function chatKey(channel, chatType, chatId) {
  const ch = String(channel || 'qq').toLowerCase()
  const t = String(chatType || 'private') === 'group' ? 'group' : 'private'
  return ch + ':' + t + ':' + String(chatId || '')
}

function parseChatKey(key) {
  const s = String(key || '')
  const m = /^([^:]+):(private|group):(.+)$/.exec(s)
  if (!m) return null
  return { channel: m[1], chatType: m[2], chatId: m[3], chatKey: s }
}

function normalizeChatInput(v) {
  return String(v || '').trim()
}

function upsertChat(db, row) {
  const r = row || {}
  const key = String(r.chatKey || chatKey(r.channel, r.chatType, r.chatId))
  const p = parseChatKey(key)
  if (!p) throw new Error('chat_key 非法：' + key)
  const at = Number(r.updatedAt) || nowMs()
  db.prepare(`
    INSERT INTO chats(chat_key, channel, account, chat_type, chat_id, display_name,
      current_session_id, first_ts, last_ts, message_count, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chat_key) DO UPDATE SET
      channel=excluded.channel,
      account=excluded.account,
      chat_type=excluded.chat_type,
      chat_id=excluded.chat_id,
      display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name ELSE chats.display_name END,
      current_session_id=CASE WHEN excluded.current_session_id<>'' THEN excluded.current_session_id ELSE chats.current_session_id END,
      first_ts=CASE WHEN chats.first_ts=0 AND excluded.first_ts>0 THEN excluded.first_ts WHEN excluded.first_ts>0 AND excluded.first_ts<chats.first_ts THEN excluded.first_ts ELSE chats.first_ts END,
      last_ts=CASE WHEN excluded.last_ts>chats.last_ts THEN excluded.last_ts ELSE chats.last_ts END,
      updated_at=excluded.updated_at
  `).run(
    key, p.channel, String(r.account || ''), p.chatType, p.chatId,
    String(r.displayName || '').slice(0, 200), String(r.currentSessionId || ''),
    Number(r.firstTs) || 0, Number(r.lastTs) || 0, Number(r.messageCount) || 0, at
  )
  return key
}

function setChatSession(db, key, sessionId) {
  db.prepare('UPDATE chats SET current_session_id=?, updated_at=? WHERE chat_key=?').run(String(sessionId || ''), nowMs(), String(key || ''))
}

function insertMessage(db, row) {
  const r = row || {}
  const key = String(r.chatKey || '')
  if (!key) return { inserted: false, error: '缺 chat_key' }
  const ts = Number(r.ts) || nowMs()
  const day = String(r.day || dayOf(ts))
  // 1. 先过删除墓碑：人删掉的时段，同步再灌回来也必须拦住（不然「删除」是假的）
  if (isDeletedAt(db, key, ts)) return { inserted: false, blocked: true }
  const text = String(r.text == null ? '' : r.text)
  const srcId = String(r.sourceMessageId == null ? '' : r.sourceMessageId)
  const srcSeq = String(r.sourceSeq == null ? '' : r.sourceSeq)
  const dedup = String(r.dedupKey || (key + ':' + (srcId || srcSeq || (ts + ':' + text))))
  const raw = r.raw === undefined ? '' : (typeof r.raw === 'string' ? r.raw : JSON.stringify(r.raw))
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO messages(chat_key, session_id, direction, sender_id, sender_name,
      ts, day, text, raw_json, source_message_id, source_seq, reply_to, dedup_key, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const out = stmt.run(
    key, String(r.sessionId || ''), String(r.direction || 'in'), String(r.senderId || ''),
    String(r.senderName || '').slice(0, 200), ts, day, text, String(raw).slice(0, 20000),
    srcId, srcSeq, String(r.replyTo || ''), dedup, nowMs()
  )
  return { inserted: Number(out.changes || 0) > 0, id: Number(out.lastInsertRowid || 0) }
}

function insertMany(db, rows) {
  const list = Array.isArray(rows) ? rows : []
  if (!list.length) return 0
  let n = 0
  db.exec('BEGIN')
  try {
    for (const row of list) {
      const r = insertMessage(db, row)
      if (r.inserted) n++
    }
    db.exec('COMMIT')
  } catch (e) {
    try { db.exec('ROLLBACK') } catch (e2) { /* 回滚失败不盖住原错误 */ }
    throw e
  }
  return n
}

function refreshChatAggregates(db, key) {
  const k = String(key || '')
  if (!k) return
  const row = db.prepare(`
    SELECT COUNT(*) AS n, MIN(ts) AS first_ts, MAX(ts) AS last_ts
    FROM messages WHERE chat_key=?
  `).get(k)
  db.prepare('UPDATE chats SET message_count=?, first_ts=?, last_ts=?, updated_at=? WHERE chat_key=?')
    .run(Number((row && row.n) || 0), Number((row && row.first_ts) || 0), Number((row && row.last_ts) || 0), nowMs(), k)
}

function getSyncState(db, key) {
  const row = db.prepare('SELECT * FROM sync_state WHERE chat_key=?').get(String(key || ''))
  return row || { chat_key: String(key || ''), last_source_id: '', last_ts: 0, initial_done: 0, updated_at: 0 }
}

function setSyncState(db, key, patch) {
  const cur = getSyncState(db, key)
  const p = patch || {}
  db.prepare(`
    INSERT INTO sync_state(chat_key, last_source_id, last_ts, initial_done, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(chat_key) DO UPDATE SET
      last_source_id=excluded.last_source_id,
      last_ts=excluded.last_ts,
      initial_done=excluded.initial_done,
      updated_at=excluded.updated_at
  `).run(
    String(key || ''),
    p.lastSourceId === undefined ? String(cur.last_source_id || '') : String(p.lastSourceId || ''),
    p.lastTs === undefined ? Number(cur.last_ts || 0) : Number(p.lastTs || 0),
    p.initialDone === undefined ? Number(cur.initial_done || 0) : (p.initialDone ? 1 : 0),
    nowMs()
  )
}

function escapeLike(v) {
  return String(v || '').replace(/[\\%_]/g, (s) => '\\' + s)
}

// ---------------- 删除 / 导出 / 保留策略（2026-11-30）----------------
// 口径：
//   · 删除 = 从本库里拿掉原文 + 记一条墓碑，之后同步不再灌回来；
//   · 墓碑只记时段与原因，不记正文；同聊天相邻/重叠的时段会合并，避免越删越多行；
//   · 导出与删除都只碰本库 chat-archive.db，绝不写 SnowLuma / 微信源库。

function isDeletedAt(db, chatKey, ts) {
  const key = String(chatKey || '')
  if (!key) return false
  const n = Number(ts) || 0
  const hit = db.prepare(
    'SELECT 1 AS x FROM deleted_ranges WHERE chat_key=? AND ?>=from_ts AND ?<to_ts LIMIT 1'
  ).get(key, n, n)
  return !!hit
}

function addDeletedRange(db, opts) {
  const o = opts || {}
  const key = String(o.chatKey || '')
  if (!key) throw new Error('删除墓碑缺 chat_key')
  const from = Math.max(0, Number(o.fromMs) || 0)
  const to = Math.max(from + 1, Number(o.toMs) || (from + 1))
  const reason = String(o.reason || '').slice(0, 60)
  // 1. 与同聊天的旧时段重叠/相接就并成一段：从=最小，到=最大
  const rows = db.prepare('SELECT id, from_ts, to_ts FROM deleted_ranges WHERE chat_key=? AND from_ts<=? AND to_ts>=?').all(key, to, from)
  if (rows.length) {
    const lo = Math.min(from, ...rows.map((r) => Number(r.from_ts) || 0))
    const hi = Math.max(to, ...rows.map((r) => Number(r.to_ts) || 0))
    db.prepare('DELETE FROM deleted_ranges WHERE chat_key=? AND from_ts<=? AND to_ts>=?').run(key, to, from)
    db.prepare('INSERT INTO deleted_ranges(chat_key, from_ts, to_ts, reason, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(key, lo, hi, reason, nowMs())
    return { ok: true, fromTs: lo, toTs: hi }
  }
  db.prepare('INSERT INTO deleted_ranges(chat_key, from_ts, to_ts, reason, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(key, from, to, reason, nowMs())
  return { ok: true, fromTs: from, toTs: to }
}

function listDeletedRanges(db, chatKey) {
  const key = String(chatKey || '')
  const rows = key
    ? db.prepare('SELECT * FROM deleted_ranges WHERE chat_key=? ORDER BY from_ts').all(key)
    : db.prepare('SELECT * FROM deleted_ranges ORDER BY created_at DESC LIMIT 200').all()
  return rows.map((r) => ({
    id: Number(r.id), chatKey: r.chat_key, fromTs: Number(r.from_ts || 0), toTs: Number(r.to_ts || 0),
    reason: r.reason || '', createdAt: Number(r.created_at || 0)
  }))
}

// 删除前先算清楚：会删多少条、覆盖哪几天、涉及几个聊天
function rangeStats(db, opts) {
  const o = opts || {}
  const chat = String(o.chatKey || '')
  const from = Number(o.fromMs) || 0
  const to = Number(o.toMs) || 0
  const f = []
  const p = []
  if (chat) { f.push('chat_key=?'); p.push(chat) }
  if (from) { f.push('ts>=?'); p.push(from) }
  if (to) { f.push('ts<?'); p.push(to) }
  const w = f.length ? 'WHERE ' + f.join(' AND ') : ''
  const row = db.prepare(`SELECT COUNT(*) AS n, MIN(ts) AS a, MAX(ts) AS b, COUNT(DISTINCT chat_key) AS c FROM messages ${w}`).get(...p) || {}
  const days = db.prepare(`SELECT COUNT(DISTINCT day) AS n FROM messages ${w}`).get(...p) || {}
  return {
    count: Number(row.n || 0),
    chats: Number(row.c || 0),
    days: Number(days.n || 0),
    firstTs: Number(row.a || 0),
    lastTs: Number(row.b || 0),
    chatKeys: db.prepare(`SELECT DISTINCT chat_key FROM messages ${w}`).all(...p).map((r) => r.chat_key)
  }
}

// 导出用：按时间正序取原文（limit 只是护栏，不是分页）
function exportRows(db, opts) {
  const o = opts || {}
  const chat = String(o.chatKey || '')
  const from = Number(o.fromMs) || 0
  const to = Number(o.toMs) || 0
  const limit = Math.max(1, Math.min(200000, Number(o.limit) || 100000))
  const f = []
  const p = []
  if (chat) { f.push('chat_key=?'); p.push(chat) }
  if (from) { f.push('ts>=?'); p.push(from) }
  if (to) { f.push('ts<?'); p.push(to) }
  const w = f.length ? 'WHERE ' + f.join(' AND ') : ''
  return db.prepare(`
    SELECT id, chat_key, ts, day, sender_id, sender_name, text, direction, source_message_id
    FROM messages ${w} ORDER BY ts ASC, id ASC LIMIT ?
  `).all(...p, limit).map((r) => ({
    id: Number(r.id), chatKey: r.chat_key, ts: Number(r.ts || 0), day: r.day || '',
    time: timeOf(r.ts), senderId: r.sender_id || '', sender: r.sender_name || r.sender_id || '',
    text: r.text || '', direction: r.direction || 'in', sourceMessageId: r.source_message_id || ''
  }))
}

// 真删：先数、再删、最后记墓碑；返回删了多少
function deleteMessages(db, opts) {
  const o = opts || {}
  const chat = String(o.chatKey || '')
  const from = Number(o.fromMs) || 0
  const to = Number(o.toMs) || 0
  const reason = String(o.reason || 'manual')
  if (!chat && !from && !to) throw new Error('不给范围就删整库：拒绝执行')
  const stats = rangeStats(db, { chatKey: chat, fromMs: from, toMs: to })
  const f = []
  const p = []
  if (chat) { f.push('chat_key=?'); p.push(chat) }
  if (from) { f.push('ts>=?'); p.push(from) }
  if (to) { f.push('ts<?'); p.push(to) }
  const w = f.length ? 'WHERE ' + f.join(' AND ') : ''
  const endTs = to || (nowMs() + 1)
  db.exec('BEGIN')
  try {
    db.prepare(`DELETE FROM messages ${w}`).run(...p)
    // 墓碑按聊天分开记：全库范围删除时给每个受影响聊天各记一段
    if (chat) addDeletedRange(db, { chatKey: chat, fromMs: from, toMs: endTs, reason })
    else for (const key of stats.chatKeys) addDeletedRange(db, { chatKey: key, fromMs: from, toMs: endTs, reason })
    db.exec('COMMIT')
  } catch (e) {
    try { db.exec('ROLLBACK') } catch (e2) { /* 回滚失败不盖住原错误 */ }
    throw e
  }
  if (chat) refreshChatAggregates(db, chat)
  else for (const c of listChats(db)) refreshChatAggregates(db, c.chatKey)
  return { ok: true, deleted: stats.count, stats }
}

// 删整个聊天：删到此刻为止的历史，新消息仍会照常归档
function deleteChat(db, chatKey, reason) {
  const key = String(chatKey || '')
  if (!key) throw new Error('没说删哪个聊天')
  const now = nowMs()
  const out = deleteMessages(db, { chatKey: key, fromMs: 0, toMs: now, reason: reason || 'delete-chat' })
  db.prepare('DELETE FROM chats WHERE chat_key=?').run(key)
  // 同步游标推到此刻：不重放，也不假装从没同步过
  const st = getSyncState(db, key)
  setSyncState(db, key, { lastTs: Math.max(Number(st.last_ts || 0), now), initialDone: true })
  return { ok: true, chatKey: key, deleted: out.deleted }
}

// 保留策略：按天数算「会删哪些聊天、多少条」，先预览再执行
function retentionStats(db, opts) {
  const o = opts || {}
  const days = Math.max(0, Number(o.days) || 0)
  if (!days) return { days: 0, cutoff: 0, chats: [], total: 0 }
  const cutoff = nowMs() - days * 24 * 3600 * 1000
  const rows = db.prepare(`
    SELECT chat_key, COUNT(*) AS n, MIN(ts) AS a, MAX(ts) AS b
    FROM messages WHERE ts < ? GROUP BY chat_key ORDER BY n DESC
  `).all(cutoff)
  const chats = rows.map((r) => ({
    chatKey: r.chat_key, count: Number(r.n || 0), firstTs: Number(r.a || 0), lastTs: Number(r.b || 0)
  }))
  return { days, cutoff, chats, total: chats.reduce((s, x) => s + x.count, 0) }
}

function applyRetention(db, opts) {
  const o = opts || {}
  const st = retentionStats(db, o)
  if (!st.days) return { ok: true, days: 0, deleted: 0, cutoff: 0 }
  let deleted = 0
  for (const c of st.chats) {
    const r = deleteMessages(db, { chatKey: c.chatKey, fromMs: 0, toMs: st.cutoff, reason: 'retention-' + st.days + 'd' })
    deleted += r.deleted
  }
  return { ok: true, days: st.days, deleted, cutoff: st.cutoff, chats: st.chats.length }
}

function ftsPhrase(q) {
  // 只把整段作为短语；双引号转义，避免 MATCH 语法被用户输入改写。
  return '"' + String(q || '').replace(/"/g, '""') + '"'
}

function dateStartMs(date) {
  const d = String(date || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return 0
  const n = Date.parse(d + 'T00:00:00+08:00')
  return Number.isFinite(n) ? n : 0
}

function dateEndMs(date) {
  const start = dateStartMs(date)
  return start ? start + 24 * 3600 * 1000 : 0
}

function listChats(db) {
  return db.prepare(`
    SELECT chat_key, channel, account, chat_type, chat_id, display_name, current_session_id,
      first_ts, last_ts, message_count, updated_at
    FROM chats ORDER BY last_ts DESC
  `).all().map((r) => ({
    chatKey: r.chat_key,
    channel: r.channel,
    account: r.account,
    chatType: r.chat_type,
    chatId: r.chat_id,
    displayName: r.display_name || (r.chat_type === 'group'
      ? ('群 ' + r.chat_id)
      : (({ qq: 'QQ', wechat: '微信', feishu: '飞书' }[String(r.channel || '')] || String(r.channel || '聊天')) + ' ' + r.chat_id)),
    sessionId: r.current_session_id || '',
    firstTs: Number(r.first_ts || 0),
    lastTs: Number(r.last_ts || 0),
    messageCount: Number(r.message_count || 0),
    updatedAt: Number(r.updated_at || 0)
  }))
}

function resolveChat(db, input, sessionId) {
  const v = normalizeChatInput(input)
  if (v) {
    const exact = db.prepare('SELECT chat_key FROM chats WHERE chat_key=?').get(v)
    if (exact) return { ok: true, chatKey: exact.chat_key }
    const rows = db.prepare(`
      SELECT chat_key, display_name, chat_id FROM chats
      WHERE display_name LIKE ? ESCAPE '\\' OR chat_id=?
      ORDER BY last_ts DESC LIMIT 6
    `).all('%' + escapeLike(v) + '%', v.replace(/\D/g, ''))
    if (rows.length === 1) return { ok: true, chatKey: rows[0].chat_key }
    if (rows.length > 1) return { ok: false, error: '聊天名不唯一，请改用 chat_key', candidates: rows.map((r) => ({ chatKey: r.chat_key, name: r.display_name, chatId: r.chat_id })) }
    return { ok: false, error: '没找到这个聊天：' + v }
  }
  if (sessionId) {
    const rows = db.prepare('SELECT chat_key, display_name FROM chats WHERE current_session_id=?').all(String(sessionId))
    if (rows.length === 1) return { ok: true, chatKey: rows[0].chat_key }
    if (rows.length > 1) return { ok: false, error: '当前 DSH 会话对应多个聊天，请传 chat', candidates: rows.map((r) => ({ chatKey: r.chat_key, name: r.display_name })) }
  }
  return { ok: false, error: '没说哪个聊天，且当前会话没有唯一绑定；请传 chat（chat_key 或名称）' }
}

function getChat(db, key) {
  const r = db.prepare('SELECT * FROM chats WHERE chat_key=?').get(String(key || ''))
  if (!r) return null
  return {
    chatKey: r.chat_key, channel: r.channel, account: r.account, chatType: r.chat_type,
    chatId: r.chat_id, displayName: r.display_name, sessionId: r.current_session_id,
    firstTs: Number(r.first_ts || 0), lastTs: Number(r.last_ts || 0), messageCount: Number(r.message_count || 0)
  }
}

function searchMessages(db, opts) {
  const o = opts || {}
  const chat = String(o.chatKey || '')
  const query = String(o.query || '').trim()
  const from = Number(o.fromMs) || 0
  const to = Number(o.toMs) || 0
  const sender = String(o.sender || '').trim()
  const limit = Math.max(1, Math.min(200, Number(o.limit) || 30))
  const context = Math.max(0, Math.min(6, Number(o.context) || 0))
  const filters = []
  const params = []
  if (chat) { filters.push('m.chat_key=?'); params.push(chat) }
  if (from) { filters.push('m.ts>=?'); params.push(from) }
  if (to) { filters.push('m.ts<?'); params.push(to) }
  if (sender) { filters.push('(m.sender_name LIKE ? ESCAPE \'\\\' OR m.sender_id=?)'); params.push('%' + escapeLike(sender) + '%', sender) }
  let rows = []
  if (query) {
    try {
      rows = db.prepare(`
        SELECT m.id, m.chat_key, m.ts, m.day, m.sender_id, m.sender_name, m.text, m.direction,
          m.source_message_id
        FROM messages m JOIN messages_fts f ON f.rowid=m.id
        WHERE messages_fts MATCH ? AND ${filters.length ? filters.join(' AND ') : '1=1'}
        ORDER BY bm25(messages_fts, 1.0), m.ts DESC LIMIT ?
      `).all(ftsPhrase(query), ...params, limit)
    } catch (e) {
      rows = []
    }
  }
  if (!rows.length) {
    const q = String(query || '')
    if (q) {
      rows = db.prepare(`
        SELECT m.id, m.chat_key, m.ts, m.day, m.sender_id, m.sender_name, m.text, m.direction,
          m.source_message_id
        FROM messages m
        WHERE m.text LIKE ? ESCAPE '\\' ${filters.length ? 'AND ' + filters.join(' AND ') : ''}
        ORDER BY m.ts DESC LIMIT ?
      `).all('%' + escapeLike(q) + '%', ...params, limit)
    }
  }
  return rows.map((r) => decorate(db, r, context))
}

function recentMessages(db, opts) {
  const o = opts || {}
  const chat = String(o.chatKey || '')
  const limit = Math.max(1, Math.min(300, Number(o.limit) || 40))
  const rows = db.prepare(`
    SELECT id, chat_key, ts, day, sender_id, sender_name, text, direction, source_message_id
    FROM messages
    ${chat ? 'WHERE chat_key=?' : ''}
    ORDER BY ts DESC, id DESC LIMIT ?
  `).all(...(chat ? [chat, limit] : [limit]))
  return rows.map((r) => decorate(db, r, 0))
}

function quoteLookup(db, opts) {
  const o = opts || {}
  const chat = String(o.chatKey || '')
  const phrase = String(o.phrase || '').trim()
  const from = Number(o.fromMs) || 0
  const to = Number(o.toMs) || 0
  const sender = String(o.sender || '').trim()
  const limit = Math.max(1, Math.min(100, Number(o.limit) || 10))
  if (!phrase) return []
  const filters = ['instr(m.text, ?) > 0']
  const params = [phrase]
  if (chat) { filters.push('m.chat_key=?'); params.push(chat) }
  if (from) { filters.push('m.ts>=?'); params.push(from) }
  if (to) { filters.push('m.ts<?'); params.push(to) }
  if (sender) { filters.push('(m.sender_name LIKE ? ESCAPE \'\\\' OR m.sender_id=?)'); params.push('%' + escapeLike(sender) + '%', sender) }
  return db.prepare(`
    SELECT m.id, m.chat_key, m.ts, m.day, m.sender_id, m.sender_name, m.text, m.direction,
      m.source_message_id
    FROM messages m
    WHERE ${filters.join(' AND ')}
    ORDER BY m.ts DESC LIMIT ?
  `).all(...params, limit).map((r) => decorate(db, r, Math.max(1, Number(o.context) || 1)))
}

function decorate(db, row, context) {
  const out = {
    id: Number(row.id),
    chatKey: row.chat_key,
    ts: Number(row.ts),
    day: row.day,
    time: timeOf(row.ts),
    senderId: row.sender_id,
    sender: row.sender_name || row.sender_id || '未知',
    text: row.text,
    direction: row.direction,
    sourceMessageId: row.source_message_id
  }
  if (context > 0) {
    const before = db.prepare(`
      SELECT id, ts, sender_name, sender_id, text FROM messages
      WHERE chat_key=? AND id<? ORDER BY id DESC LIMIT ?
    `).all(row.chat_key, Number(row.id), context).reverse()
    const after = db.prepare(`
      SELECT id, ts, sender_name, sender_id, text FROM messages
      WHERE chat_key=? AND id>? ORDER BY id ASC LIMIT ?
    `).all(row.chat_key, Number(row.id), context)
    const map = (x) => ({ id: Number(x.id), time: timeOf(x.ts), sender: x.sender_name || x.sender_id || '未知', text: x.text })
    out.before = before.map(map)
    out.after = after.map(map)
  }
  return out
}

function dailyPage(db, opts) {
  const o = opts || {}
  const day = String(o.day || '').trim()
  const chat = String(o.chatKey || '')
  const cursor = Math.max(0, Number(o.cursor) || 0)
  const limit = Math.max(1, Math.min(300, Number(o.limit) || 200))
  const rows = db.prepare(`
    SELECT id, chat_key, ts, day, sender_id, sender_name, text, direction, source_message_id
    FROM messages
    WHERE day=? ${chat ? 'AND chat_key=?' : ''} AND id>?
    ORDER BY id ASC LIMIT ?
  `).all(...(chat ? [day, chat, cursor, limit + 1] : [day, cursor, limit + 1]))
  const more = rows.length > limit
  const page = more ? rows.slice(0, limit) : rows
  return {
    day,
    chatKey: chat,
    cursor,
    limit,
    total: Number((db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE day=? ${chat ? 'AND chat_key=?' : ''}`).get(...(chat ? [day, chat] : [day])) || {}).n || 0),
    messages: page.map((r) => ({
      id: Number(r.id), chatKey: r.chat_key, time: timeOf(r.ts), day: r.day,
      senderId: r.sender_id, sender: r.sender_name || r.sender_id || '未知',
      text: r.text, direction: r.direction, sourceMessageId: r.source_message_id
    })),
    nextCursor: more ? Number(page[page.length - 1].id) : 0,
    done: !more
  }
}

// 按发送人聚合（只算「进来」的消息）：关系档案的熟悉度就靠它，避免从正文猜身份。
// 只读查询，不改表结构；调用方负责把结果折算成熟悉度。
function senderStats(db, chatKey) {
  const key = String(chatKey || '')
  if (!key) return []
  return db.prepare(`
    SELECT COALESCE(NULLIF(sender_id,''), sender_name) AS sk,
      sender_id, sender_name, COUNT(*) AS n,
      COUNT(DISTINCT day) AS days, MIN(ts) AS first_ts, MAX(ts) AS last_ts
    FROM messages
    WHERE chat_key=? AND direction='in'
    GROUP BY sk
    ORDER BY n DESC
    LIMIT 500
  `).all(key).map((r) => ({
    senderKey: String(r.sk || ''),
    senderId: String(r.sender_id || ''),
    senderName: String(r.sender_name || ''),
    messages: Number(r.n || 0),
    days: Number(r.days || 0),
    firstAt: Number(r.first_ts || 0),
    lastAt: Number(r.last_ts || 0)
  }))
}

function dailyStats(db, day, chatKey) {
  const rows = db.prepare(`
    SELECT chat_key, COUNT(*) AS n, MIN(ts) AS first_ts, MAX(ts) AS last_ts,
      COUNT(DISTINCT COALESCE(NULLIF(sender_id,''), sender_name)) AS people
    FROM messages WHERE day=? ${chatKey ? 'AND chat_key=?' : ''}
    GROUP BY chat_key ORDER BY n DESC
  `).all(...(chatKey ? [day, chatKey] : [day]))
  return rows.map((r) => ({
    chatKey: r.chat_key,
    count: Number(r.n || 0),
    people: Number(r.people || 0),
    firstTs: Number(r.first_ts || 0),
    lastTs: Number(r.last_ts || 0),
    firstTime: timeOf(r.first_ts),
    lastTime: timeOf(r.last_ts)
  }))
}

function listMemories(db, opts) {
  const o = opts || {}
  const chat = String(o.chatKey || '')
  const q = String(o.query || '').trim()
  const limit = Math.max(1, Math.min(20, Number(o.limit) || 5))
  const filters = ["status='active'"]
  const params = []
  if (chat) { filters.push('(chat_key=? OR chat_key=\'\')'); params.push(chat) }
  if (q) { filters.push('text LIKE ? ESCAPE \'\\\''); params.push('%' + escapeLike(q) + '%') }
  return db.prepare(`
    SELECT id, scope, chat_key, kind, text, evidence_ids, confidence, created_at, updated_at
    FROM memories WHERE ${filters.join(' AND ')}
    ORDER BY updated_at DESC LIMIT ?
  `).all(...params, limit).map((r) => ({
    id: Number(r.id), scope: r.scope, chatKey: r.chat_key, kind: r.kind,
    text: r.text, evidenceIds: safeJson(r.evidence_ids, []),
    confidence: Number(r.confidence || 0), createdAt: Number(r.created_at || 0), updatedAt: Number(r.updated_at || 0)
  }))
}

function addMemory(db, opts) {
  const o = opts || {}
  const chat = String(o.chatKey || '')
  const text = String(o.text || '').trim()
  if (!text) throw new Error('记忆文本不能为空')
  const evidence = Array.isArray(o.evidenceIds) ? o.evidenceIds.map((x) => Number(x)).filter((x) => x > 0) : []
  const now = nowMs()
  const out = db.prepare(`
    INSERT INTO memories(scope, chat_key, kind, text, evidence_ids, confidence, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
  `).run(
    chat ? 'chat:' + chat : 'global', chat, String(o.kind || 'fact').slice(0, 20),
    text.slice(0, 1200), JSON.stringify(evidence), Math.max(0, Math.min(1, Number(o.confidence) || 0.6)), now, now
  )
  return { id: Number(out.lastInsertRowid || 0), chatKey: chat, text }
}

function replyStatus(db, opts) {
  const o = opts || {}
  const chat = String(o.chatKey || '')
  const channel = String(o.channel || '').toLowerCase()
  const chatType = String(o.chatType || '').toLowerCase()
  const from = Number(o.fromMs) || 0
  const to = Number(o.toMs) || 0
  const limit = Math.max(1, Math.min(200, Number(o.limit) || 30))

  // 1. 聊天级：最后一条是 in 还是 out，以及最后一条 in 之后有没有 out。
  const cf = []
  const cp = []
  if (chat) { cf.push('c.chat_key=?'); cp.push(chat) }
  if (channel) { cf.push('c.channel=?'); cp.push(channel) }
  if (chatType) { cf.push('c.chat_type=?'); cp.push(chatType) }
  if (from || to) {
    cf.push('EXISTS (SELECT 1 FROM messages mx WHERE mx.chat_key=c.chat_key AND mx.ts>=? AND mx.ts<?)')
    cp.push(from, to || Number.MAX_SAFE_INTEGER)
  }
  const cw = cf.length ? 'WHERE ' + cf.join(' AND ') : ''
  const chats = db.prepare(`
    SELECT c.chat_key, c.channel, c.chat_type, c.display_name, c.last_ts, c.message_count,
      (SELECT m.direction FROM messages m WHERE m.chat_key=c.chat_key ORDER BY m.ts DESC, m.id DESC LIMIT 1) AS last_direction,
      (SELECT m.ts FROM messages m WHERE m.chat_key=c.chat_key ORDER BY m.ts DESC, m.id DESC LIMIT 1) AS last_message_ts,
      (SELECT m.text FROM messages m WHERE m.chat_key=c.chat_key ORDER BY m.ts DESC, m.id DESC LIMIT 1) AS last_text,
      (SELECT m.sender_name FROM messages m WHERE m.chat_key=c.chat_key ORDER BY m.ts DESC, m.id DESC LIMIT 1) AS last_sender,
      (SELECT MAX(m.ts) FROM messages m WHERE m.chat_key=c.chat_key AND m.direction='in') AS last_in_ts,
      (SELECT MAX(m.ts) FROM messages m WHERE m.chat_key=c.chat_key AND m.direction='out') AS last_out_ts,
      (SELECT m.id FROM messages m WHERE m.chat_key=c.chat_key AND m.direction='in' ORDER BY m.ts DESC, m.id DESC LIMIT 1) AS last_in_id,
      (SELECT m.id FROM messages m WHERE m.chat_key=c.chat_key AND m.direction='out' ORDER BY m.ts DESC, m.id DESC LIMIT 1) AS last_out_id,
      (SELECT COUNT(*) FROM messages m WHERE m.chat_key=c.chat_key AND m.direction='in'
        AND (m.ts > COALESCE((SELECT MAX(o2.ts) FROM messages o2 WHERE o2.chat_key=c.chat_key AND o2.direction='out'), 0)
          OR (m.ts = COALESCE((SELECT MAX(o2.ts) FROM messages o2 WHERE o2.chat_key=c.chat_key AND o2.direction='out'), 0)
            AND m.id > COALESCE((SELECT o2.id FROM messages o2 WHERE o2.chat_key=c.chat_key AND o2.direction='out'
              ORDER BY o2.ts DESC, o2.id DESC LIMIT 1), 0)))) AS unanswered_count
    FROM chats c
    ${cw}
    ORDER BY c.last_ts DESC LIMIT ?
  `).all(...cp, limit)

  const mappedChats = chats.map((r) => {
    const lastInTs = Number(r.last_in_ts || 0)
    const lastOutTs = Number(r.last_out_ts || 0)
    const lastInId = Number(r.last_in_id || 0)
    const lastOutId = Number(r.last_out_id || 0)
    const hasInbound = lastInId > 0
    // 以时间为主、id 只做同一毫秒的先后；历史回填可能让 id 顺序和真实时间不一致。
    const answered = hasInbound
      ? (lastOutTs > lastInTs || (lastOutTs === lastInTs && lastOutId > lastInId))
      : null
    return {
      chatKey: r.chat_key,
      channel: r.channel,
      chatType: r.chat_type,
      displayName: r.display_name,
      lastTs: Number(r.last_ts || 0),
      messageCount: Number(r.message_count || 0),
      lastDirection: r.last_direction || '',
      lastMessageTs: Number(r.last_message_ts || 0),
      lastText: r.last_text || '',
      lastSender: r.last_sender || '',
      lastInboundTs: lastInTs,
      lastOutboundTs: lastOutTs,
      lastInboundId: lastInId,
      lastOutboundId: lastOutId,
      unansweredCount: Number(r.unanswered_count || 0),
      answered: answered
    }
  })

  // 2. 消息级：只查 in；看这条之后有没有 out，用来回答「昨天那条回没回」。
  const mf = ["m.direction='in'"]
  const mp = []
  if (chat) { mf.push('m.chat_key=?'); mp.push(chat) }
  if (channel) { mf.push('c.channel=?'); mp.push(channel) }
  if (chatType) { mf.push('c.chat_type=?'); mp.push(chatType) }
  if (from) { mf.push('m.ts>=?'); mp.push(from) }
  if (to) { mf.push('m.ts<?'); mp.push(to) }
  const messages = db.prepare(`
    SELECT m.id, m.chat_key, c.channel, c.chat_type, c.display_name, m.ts, m.day,
      m.sender_id, m.sender_name, m.text,
      (SELECT MIN(o.ts) FROM messages o WHERE o.chat_key=m.chat_key AND o.direction='out'
        AND (o.ts>m.ts OR (o.ts=m.ts AND o.id>m.id))) AS replied_ts,
      (SELECT MIN(o.id) FROM messages o WHERE o.chat_key=m.chat_key AND o.direction='out'
        AND (o.ts>m.ts OR (o.ts=m.ts AND o.id>m.id))) AS replied_id
    FROM messages m JOIN chats c ON c.chat_key=m.chat_key
    WHERE ${mf.join(' AND ')}
    ORDER BY m.ts DESC, m.id DESC LIMIT ?
  `).all(...mp, limit).map((r) => ({
    id: Number(r.id),
    chatKey: r.chat_key,
    channel: r.channel,
    chatType: r.chat_type,
    displayName: r.display_name,
    ts: Number(r.ts || 0),
    day: r.day || '',
    senderId: r.sender_id || '',
    sender: r.sender_name || r.sender_id || '',
    text: r.text || '',
    replied: Number(r.replied_id || 0) > 0,
    repliedTs: Number(r.replied_ts || 0)
  }))

  const pending = messages.filter((x) => !x.replied)
  const answered = messages.filter((x) => x.replied)
  return {
    ok: true,
    range: { from: from, to: to },
    chats: mappedChats,
    pendingChats: mappedChats.filter((x) => x.answered === false),
    answeredChats: mappedChats.filter((x) => x.answered === true),
    messages: messages,
    pending: pending,
    answered: answered
  }
}


function safeJson(text, fallback) {
  try { const v = JSON.parse(String(text || '')); return v == null ? fallback : v } catch { return fallback }
}

function getStatus(db, file) {
  const chats = Number((db.prepare('SELECT COUNT(*) AS n FROM chats').get() || {}).n || 0)
  const messages = Number((db.prepare('SELECT COUNT(*) AS n FROM messages').get() || {}).n || 0)
  const days = Number((db.prepare('SELECT COUNT(DISTINCT day) AS n FROM messages').get() || {}).n || 0)
  const first = (db.prepare('SELECT MIN(day) AS d FROM messages').get() || {}).d || ''
  const last = (db.prepare('SELECT MAX(day) AS d FROM messages').get() || {}).d || ''
  let bytes = 0
  try { bytes = fs.statSync(file).size } catch { bytes = 0 }
  return { ok: true, file, chats, messages, days, firstDay: first, lastDay: last, bytes }
}

function closeDb(db) {
  try { db.close() } catch { /* 已经关闭 */ }
}

module.exports = {
  DB_REL,
  dbFile,
  openDb,
  ensureSchema,
  dayOf,
  timeOf,
  chatKey,
  parseChatKey,
  upsertChat,
  setChatSession,
  insertMessage,
  insertMany,
  refreshChatAggregates,
  getSyncState,
  setSyncState,
  listChats,
  resolveChat,
  getChat,
  searchMessages,
  recentMessages,
  quoteLookup,
  dailyPage,
  dailyStats,
  senderStats,
  listMemories,
  addMemory,
  replyStatus,
  isDeletedAt,
  addDeletedRange,
  listDeletedRanges,
  rangeStats,
  exportRows,
  deleteMessages,
  deleteChat,
  retentionStats,
  applyRetention,
  getStatus,
  closeDb,
  dateStartMs,
  dateEndMs
}
