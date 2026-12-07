'use strict'
// social-state.js —— 关系与情绪的数据面（2026-11-20）
//
// 定位：把「对每个人的好感」和「她自己此刻的情绪」做成可观测的一层，
//       只影响表达（句子长短 / 主动度 / 玩笑尺度 / 称呼 / emoji 概率 / 群接话概率），
//       不改事实、边界、安全规则和人格底线。
//
// 两条硬口径：
//   1. 关系是慢变量（按人，熟悉度 + 好感），情绪是快变量（按她自己，带半衰期）；
//      三条曲线的参数全在 config.curves，但 2026-11-24 起由 DEFAULT_CONFIG 固定成标准，
//      面板只读，不再让人手动加减分 / 调曲线。
//   2. 所有变化都要能追溯：事件带 source / reason / evidence，面板能看到，CLI 能查。
//
// 数据（唯一真源在 外壳\data\，镜像给 DSH 插件读）：
//   外壳\data\社交关系.json                 people + chats + config
//   外壳\data\社交情绪.json                 mood + events
//   <DSH_HOME>\场景记忆\_共享记忆\社交关系.json
//   <DSH_HOME>\场景记忆\_共享记忆\社交情绪.json
//   <DSH_HOME>\logs\social-state.jsonl      每次改分 / 每轮注入的机器可读记录
//
// 失败口径：文件坏 / 镜像写不进 / 档案库读不到 → 返回可读的 error，注入层按「没数据」跳过，
//          绝不阻断消息；不伪造关系，也不把默认生人写成熟人。

const fs = require('fs')
const path = require('path')
const model = require('./social-state-model')
const {
  DATA_DIR,
  REL_FILE,
  MOOD_FILE,
  SESSIONS_FILE,
  defaultDshHome,
  DEFAULT_MOOD_EFFECTS,
  DEFAULT_CONFIG,
  STANDARD_LOCKED_KEYS,
  applyStandard,
  STAGES,
  FAM_BANDS,
  STAGE_GUIDE,
  STAGE_PLAN,
  NEUTRAL_RELATION_PLAN,
  ADDRESS_TEXT,
  STAGE_TONE,
  MOOD_TONE,
  famToneText,
  toneOf,
  toneLines,
  initiativeText,
  teaseText,
  careText,
  relationPlan,
  MOOD_STANDARD_DELTA,
  MOOD_SIGNALS,
  MOOD_LABELS,
  normalizeMoodEffects,
  clone,
  isObj,
  clamp,
  clampInt,
  numOrNull,
  deepMerge,
  readJson,
  atomicWrite,
  normalizeChannel,
  channelLabel,
  chatKeyOf,
  parseChatKey,
  cleanName,
  cleanText,
  normName,
  personSenderKey,
  personKeyOf,
  chatPartOfPersonKey,
  localDay,
  nowIso,
  normalizeCurves,
  normalizeConfig,
  normalizeEvents,
  normalizeNotes,
  isOwnerProfile,
  displayNameOf,
  ownerProfileOf,
  normalizeStats,
  normalizePerson,
  normalizeRelations,
  buildChatsMap,
  normalizeMood,
  curveOf,
  effectiveFamiliarity,
  effectiveAffinity,
  familiarityGain,
  affinityStep,
  famThreshold,
  famBandIndex,
  stageOf,
  moodUntil,
  effectiveMood,
  forecastCurves,
  forecastMood,
  moodPlan,
  composeReplyPlan,
  stageGuide
} = model


// ---------- store ----------

function createStore(opts) {
  const o = opts || {}
  const dataDir = path.resolve(o.dataDir || DATA_DIR)
  const dshHome = path.resolve(o.dshHome || defaultDshHome())
  const relFile = path.join(dataDir, '社交关系.json')
  const moodFile = path.join(dataDir, '社交情绪.json')
  const sessionsFile = path.join(dataDir, '社交会话.json')
  const mirrorDir = path.join(dshHome, '场景记忆', '_共享记忆')
  const logFile = path.join(dshHome, 'logs', 'social-state.jsonl')
  const archiveLib = o.archiveLib || null
  const nowFn = typeof o.now === 'function' ? o.now : function () { return Date.now() }
  let relCache = { at: 0, mtime: -1, data: null }
  let moodCache = { at: 0, mtime: -1, data: null }
  let sessionCache = { at: 0, mtime: -1, map: null }

  function mtimeOf(file) {
    try { return fs.statSync(file).mtimeMs } catch { return -1 }
  }

  function readRelations() {
    const mt = mtimeOf(relFile)
    if (relCache.data && relCache.mtime === mt && nowFn() - relCache.at < 3000) return relCache.data
    const raw = readJson(relFile, null)
    const data = normalizeRelations(raw || {})
    relCache = { at: nowFn(), mtime: mt, data }
    return data
  }

  function writeRelations(data) {
    const out = normalizeRelations(data)
    out.updatedAt = nowFn()
    rebuildChats(out)
    atomicWrite(relFile, out)
    if (mirrorDir) {
      try { atomicWrite(path.join(mirrorDir, '社交关系.json'), out) } catch { /* 镜像失败不阻断真源 */ }
    }
    relCache = { at: nowFn(), mtime: mtimeOf(relFile), data: out }
    return out
  }

  function readMood() {
    const mt = mtimeOf(moodFile)
    if (moodCache.data && moodCache.mtime === mt && nowFn() - moodCache.at < 3000) return moodCache.data
    const raw = readJson(moodFile, null)
    const data = normalizeMood(raw || {})
    moodCache = { at: nowFn(), mtime: mt, data }
    return data
  }

  function writeMood(data) {
    const out = normalizeMood(data)
    out.updatedAt = nowFn()
    atomicWrite(moodFile, out)
    if (mirrorDir) {
      try { atomicWrite(path.join(mirrorDir, '社交情绪.json'), out) } catch { /* 镜像失败不阻断真源 */ }
    }
    moodCache = { at: nowFn(), mtime: mtimeOf(moodFile), data: out }
    return out
  }

  function log(kind, obj) {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true })
      const rec = Object.assign({ at: nowIso(), kind: String(kind || '') }, obj || {})
      fs.appendFileSync(logFile, JSON.stringify(rec) + '\n', 'utf8')
    } catch { /* 记录写不进不影响主流程 */ }
  }

  function readLog(limit) {
    const max = Math.max(1, Math.min(500, Number(limit) || 50))
    try {
      const txt = fs.readFileSync(logFile, 'utf8').trim()
      if (!txt) return []
      return txt.split(/\r?\n/).slice(-max).map((line) => {
        try { return JSON.parse(line) } catch { return null }
      }).filter(Boolean)
    } catch { return [] }
  }

  function readSessionsMap() {
    const mt = mtimeOf(sessionsFile)
    if (sessionCache.map && sessionCache.mtime === mt && nowFn() - sessionCache.at < 5000) return sessionCache.map
    const raw = readJson(sessionsFile, null)
    const map = {}
    const src = isObj(raw) && isObj(raw.sessions) ? raw.sessions : (isObj(raw) ? raw : {})
    for (const item of Object.values(src)) {
      if (!isObj(item)) continue
      const key = chatKeyOf({ channel: item.channel, chatType: item.chatType, chatId: item.chatId })
      if (!key) continue
      const title = cleanName(item.chatTitle || item.title || item.chatId || '')
      if (!title) continue
      map[key] = { title, channel: normalizeChannel(item.channel), chatType: item.chatType, chatId: item.chatId }
    }
    sessionCache = { at: nowFn(), mtime: mt, map }
    return map
  }

  function chatLabelOf(chatKey, rel) {
    const parsed = parseChatKey(chatKey)
    if (!parsed) return String(chatKey || '')
    const hit = readSessionsMap()[String(chatKey)]
    let title = hit && hit.title ? hit.title : parsed.chatId
    // 1. 私聊标题若是主人档案的原显示名，显示层统一改成「胡闹」；群名不动，避免把群名当昵称。
    if (parsed.chatType !== 'group' && rel) {
      const owner = Object.values(rel.people || {}).find((p) =>
        p.chatKey === String(chatKey) && isOwnerProfile(p.name, p.senderId, rel.config))
      if (owner) title = displayNameOf(owner)
    }
    if (parsed.chatType === 'group') return channelLabel(parsed.channel) + '群「' + title + '」'
    return channelLabel(parsed.channel) + ' · ' + title
  }

  function rebuildChats(data) {
    data.chats = buildChatsMap(data.people || {})
    return data
  }

  function ensurePerson(data, info) {
    const chatKey = chatKeyOf(info)
    if (!chatKey) return null
    const parsed = parseChatKey(chatKey) || { channel: '', chatType: 'private', chatId: '' }
    const senderId = String((info && info.senderId) || '')
    const name = cleanName((info && info.name) || (info && info.senderName) || senderId || parsed.chatId)
    const key = personKeyOf(chatKey, senderId, name)
    if (!key) return null
    let p = data.people[key]
    const group = parsed.chatType === 'group'
    const owner = isOwnerProfile(name, senderId, data.config)
    if (!p) {
      p = {
        chatKey,
        channel: normalizeChannel(parsed.channel),
        chatType: group ? 'group' : 'private',
        chatId: String(parsed.chatId || ''),
        senderId,
        name,
        preferredName: owner ? data.config.ownerPreferredName : '',
        role: owner ? data.config.ownerRole : '',
        aliases: [],
        familiarityBase: owner ? data.config.ownerFamiliarity : (group ? data.config.groupFamiliarity : data.config.privateFamiliarity),
        affinityBase: owner ? data.config.ownerAffinity : (group ? data.config.groupAffinity : data.config.privateAffinity),
        manual: owner
          ? { familiarity: data.config.ownerFamiliarity, affinity: data.config.ownerAffinity }
          : { familiarity: null, affinity: null },
        tags: [],
        notes: [],
        stats: normalizeStats(null),
        events: [],
        lastStage: '',
        lockUntil: 0,
        repairUntil: 0,
        familiarityAt: nowFn(),
        affinityAt: nowFn(),
        familiarityGainDay: localDay(nowFn()),
        familiarityGainToday: 0,
        familiaritySeeded: false,
        createdAt: nowFn(),
        updatedAt: nowFn()
      }
      data.people[key] = p
    } else {
      if (owner) {
        if (!p.preferredName) p.preferredName = data.config.ownerPreferredName
        if (!p.role) p.role = data.config.ownerRole
      }
      if (name && p.name !== name) {
        if (p.name && p.name !== name && p.aliases.indexOf(p.name) < 0) p.aliases.push(p.name)
        p.name = name
      }
      if (senderId && p.senderId !== senderId) p.senderId = senderId
      for (const a of (Array.isArray(info && info.aliases) ? info.aliases : [])) {
        const an = cleanName(a)
        if (an && an !== p.name && p.aliases.indexOf(an) < 0) p.aliases.push(an)
      }
      p.aliases = p.aliases.slice(0, 8)
    }
    return p
  }

  function findPerson(data, chatKey, nameOrId) {
    const want = cleanName(nameOrId)
    if (!want) return { ok: false, error: '没说找谁' }
    const idKey = personKeyOf(chatKey, want, '')
    if (idKey && data.people[idKey]) return { ok: true, key: idKey, person: data.people[idKey] }
    const lower = want.toLowerCase()
    const matches = []
    for (const [key, p] of Object.entries(data.people || {})) {
      if ((p.chatKey || chatPartOfPersonKey(key)) !== chatKey) continue
      if (p.name.toLowerCase() === lower || p.senderId === want || p.aliases.some((a) => a.toLowerCase() === lower)) matches.push({ key, person: p })
    }
    if (matches.length === 1) return { ok: true, key: matches[0].key, person: matches[0].person }
    if (matches.length > 1) return { ok: false, error: '同名，请用 senderId 或完整名字', candidates: matches.map((x) => ({ key: x.key, name: x.person.name, senderId: x.person.senderId })) }
    return { ok: false, error: '这个聊天里没有这个人：' + want, candidates: [] }
  }

  // 给通道提示词用：按 chatKey + senderId / senderName 找档案，返回「胡闹」而不是「静音胡闹」。
  function displayNameFor(args) {
    const a = args || {}
    const chatKey = chatKeyOf(a)
    if (!chatKey) return ''
    const rel = readRelations()
    let r = findPerson(rel, chatKey, a.senderId || a.senderName || '')
    if (!r.ok && a.senderId && a.senderName) r = findPerson(rel, chatKey, a.senderName)
    return r.ok ? displayNameOf(r.person) : ''
  }

  // 1. 从聊天档案聚合：熟悉度只由「消息数 × 权重 + 互动天数 × 权重」算，公式全在 config 里
  function seedFromArchive(args) {
    const a = args || {}
    const lib = archiveLib || require('./social-profile-store')
    const file = path.join(dshHome, '社交档案', 'chat-archive.db')
    if (!fs.existsSync(file)) return { ok: false, error: '聊天档案库还没建：' + file }
    let db
    try { db = lib.openDb(file, { readOnly: true }) } catch (e) {
      return { ok: false, error: '打开聊天档案库失败：' + String((e && e.message) || e) }
    }
    const data = readRelations()
    const config = data.config
    const only = String(a.chatKey || '')
    let chats = 0
    let people = 0
    let created = 0
    try {
      const list = lib.listChats(db).filter((c) => !only || c.chatKey === only)
      for (const chat of list) {
        const rows = lib.senderStats(db, chat.chatKey)
        if (!rows.length) continue
        chats += 1
        for (const row of rows) {
          if (Number(row.messages) < config.seedMinMessages) continue
          const before = Object.keys(data.people).length
          const p = ensurePerson(data, {
            chatKey: chat.chatKey,
            channel: chat.channel,
            chatType: chat.chatType,
            chatId: chat.chatId,
            senderId: row.senderId,
            senderName: row.senderName || row.senderKey
          })
          if (!p) continue
          if (Object.keys(data.people).length > before) created += 1
          people += 1
          const now = nowFn()
          const prevMessages = Number(p.stats.messages) || 0
          const prevDays = Number(p.stats.days) || 0
          const newMessages = Math.max(0, Number(row.messages) - prevMessages)
          const newDays = Math.max(0, Number(row.days) - prevDays)
          p.stats.messages = Math.max(prevMessages, Number(row.messages) || 0)
          p.stats.days = Math.max(prevDays, Number(row.days) || 0)
          p.stats.firstAt = row.firstAt || p.stats.firstAt
          p.stats.lastAt = Math.max(Number(p.stats.lastAt) || 0, row.lastAt)
          if (p.manual.familiarity === null) {
            // 首次接入档案：用总量快速定一个起点；之后只按「新增消息 / 新增互动日」的增量爬曲线。
            if (!p.familiaritySeeded) {
              const formula = Math.min(100, Number(row.messages) * config.familiarityMsgWeight + Number(row.days) * config.familiarityDayWeight)
              p.familiarityBase = a.hard === true ? formula : Math.max(Number(p.familiarityBase) || 0, formula)
              p.familiaritySeeded = true
              p.familiarityAt = now
            } else if (newMessages > 0 || newDays > 0) {
              const day = localDay(now)
              if (p.familiarityGainDay !== day) {
                p.familiarityGainDay = day
                p.familiarityGainToday = 0
              }
              const current = effectiveFamiliarity(p, config, now)
              const dose = config.familiarityMsgWeight * newMessages + config.familiarityDayWeight * newDays
              const room = Math.max(0, config.curves.familiarity.dailyGainCap - p.familiarityGainToday)
              const gain = familiarityGain(current, dose, config, room)
              if (gain > 0) {
                p.familiarityBase = clamp(current + gain, 0, 100)
                p.familiarityAt = now
                p.familiarityGainToday = clamp(p.familiarityGainToday + gain, 0, 100)
                p.events.push({ at: now, kind: '熟悉+', delta: Math.round(gain * 10) / 10, reason: '新增 ' + newMessages + ' 条消息 / ' + newDays + ' 个互动日', evidence: '', source: 'archive', applied: true })
                p.events = p.events.slice(-30)
              }
            }
          }
          p.lastStage = stageOf(p, config, now).key
          p.updatedAt = now
        }
      }
    } finally {
      try { lib.closeDb(db) } catch { /* 已关闭 */ }
    }
    writeRelations(data)
    log('seed', { chatKey: only, chats, people, created })
    return { ok: true, chats, people, created, file }
  }

  // 2. 模型事件：只收「事件」，分数由这里限量折算；模型永远不能直接写 80 分
  function applyNote(args) {
    const a = args || {}
    const chatKey = chatKeyOf(a)
    if (!chatKey) return { ok: false, error: '缺 chatKey（channel/chatType/chatId）' }
    const data = readRelations()
    if (!data.config.modelNotesEnabled) return { ok: false, error: '模型事件开关关着（config.modelNotesEnabled）' }
    const kind = cleanText(a.kind || '好感+', 12)
    const config = data.config
    let r = findPerson(data, chatKey, a.person || a.senderName || a.senderId)
    if (!r.ok && String(a.chatType || parseChatKey(chatKey).chatType) === 'private') {
      const p = ensurePerson(data, {
        chatKey,
        channel: a.channel,
        chatType: 'private',
        chatId: a.chatId || parseChatKey(chatKey).chatId,
        senderId: a.senderId,
        senderName: a.person || a.senderName || (parseChatKey(chatKey) || {}).chatId
      })
      if (p) r = { ok: true, key: personKeyOf(chatKey, p.senderId, p.name), person: p }
    }
    if (!r.ok) return { ok: false, error: r.error || '找不到这个人', candidates: r.candidates || [] }
    const p = r.person
    const now = nowFn()
    let applied = true
    let delta = Number(a.delta)
    let eventKind = kind

    if (kind === '情绪' || kind === 'mood') {
      const m = applyMood({ label: a.mood || a.label, standardDelta: true, cause: a.reason || a.cause, source: 'model', chatKey, person: p.name })
      if (!m.ok) return m
      log('note', { person: p.name, chatKey, kind: '情绪', label: m.mood.label, intensity: m.mood.intensity, reason: a.reason || '' })
      return { ok: true, kind: '情绪', mood: m.mood, person: p.name }
    }

    if (kind === '标签' || kind === 'tag') {
      const tag = cleanText(a.tag || a.reason || a.text, 16)
      if (!tag) return { ok: false, error: '标签不能为空' }
      if (p.tags.indexOf(tag) < 0) p.tags.push(tag)
      p.tags = p.tags.slice(-8)
      p.events.push({ at: now, kind: '标签', delta: 0, reason: tag, evidence: '', source: 'model', applied: true })
      p.events = p.events.slice(-30)
      p.updatedAt = now
      writeRelations(data)
      log('note', { person: p.name, chatKey, kind: '标签', tag, reason: a.reason || '' })
      return { ok: true, kind: '标签', person: p.name, tags: p.tags }
    }

    if (kind === '备注' || kind === 'note') {
      const text = cleanText(a.text || a.reason, 200)
      if (!text) return { ok: false, error: '备注不能为空' }
      p.notes.push({ at: now, kind: cleanText(a.noteKind || '备注', 12), text, source: 'model' })
      p.notes = p.notes.slice(-20)
      p.events.push({ at: now, kind: '备注', delta: 0, reason: text, evidence: '', source: 'model', applied: true })
      p.events = p.events.slice(-30)
      p.updatedAt = now
      writeRelations(data)
      log('note', { person: p.name, chatKey, kind: '备注', text, reason: a.reason || '' })
      return { ok: true, kind: '备注', person: p.name, notes: p.notes }
    }

    const severe = kind === '严重-' || kind === 'severe-'
    const mine = kind === '踩雷' || kind === 'taboo'
    if (severe) eventKind = '严重-'
    if (mine) eventKind = '踩雷'

    if (!Number.isFinite(delta)) {
      delta = eventKind === '好感+' ? 1 : (eventKind === '好感-' ? -1 : (eventKind === '踩雷' ? -2 : -10))
    }
    if (eventKind === '好感+' && delta < 0) delta = Math.abs(delta)
    if ((eventKind === '好感-' || eventKind === '踩雷' || eventKind === '严重-') && delta > 0) delta = -Math.abs(delta)
    const max = severe ? config.affinitySevereMax : config.affinityEventMax
    delta = clamp(delta, -max, max)

    if (p.lockUntil && now < p.lockUntil && delta > 0) {
      applied = false
      log('note', { person: p.name, chatKey, kind: eventKind, delta, applied: false, reason: '严重负向锁定期内不接受正向抵消' })
    }

    if (applied && p.manual.affinity !== null) {
      applied = false
      log('note', { person: p.name, chatKey, kind: eventKind, delta, applied: false, reason: '好感被手动锁定' })
    }

    if (applied) {
      const day = localDay(now)
      let usedPos = 0
      let usedNeg = 0
      const affinityKinds = ['好感+', '好感-', '踩雷', '严重-']
      for (const e of p.events) {
        if (e.source !== 'model' || e.applied === false || localDay(e.at) !== day) continue
        if (affinityKinds.indexOf(e.kind) < 0) continue
        const d = Number(e.delta) || 0
        if (d > 0) usedPos += d
        else if (d < 0) usedNeg += -d
      }
      let step = delta
      if (!severe) {
        const roomPos = Math.max(0, config.affinityDailyCap - usedPos)
        const roomNeg = Math.max(0, config.affinityDailyCap - usedNeg)
        step = step > 0 ? Math.min(step, roomPos) : Math.max(step, -roomNeg)
      }
      const current = effectiveAffinity(p, config, now)
      if (step !== 0) {
        let curveStep = affinityStep(current, step, config, severe ? 'severe' : '')
        if (curveStep > 0 && p.repairUntil && now < p.repairUntil) curveStep *= config.curves.affinity.repairEfficiency
        p.affinityBase = clamp(current + curveStep, -100, 100)
        p.affinityAt = now
        delta = Math.round(curveStep * 10) / 10
      } else {
        delta = 0
      }
      if (severe && delta !== 0) {
        p.lockUntil = now + 24 * 3600 * 1000
        p.repairUntil = now + config.curves.affinity.repairPenaltyHours * 3600 * 1000
      }
      if (mine && p.tags.indexOf('雷点') < 0) p.tags.push('雷点')
    }

    p.events.push({
      at: now,
      kind: eventKind,
      delta,
      reason: cleanText(a.reason, 160),
      evidence: cleanText(a.evidence, 200),
      source: 'model',
      applied: applied && delta !== 0
    })
    p.events = p.events.slice(-30)
    p.updatedAt = now
    p.lastStage = stageOf(p, config, now).key
    writeRelations(data)
    log('note', {
      person: p.name, chatKey, kind: eventKind, delta, applied: applied && delta !== 0,
      reason: cleanText(a.reason, 160), evidence: cleanText(a.evidence, 200),
      affinity: p.affinityBase, stage: p.lastStage
    })
    return {
      ok: true,
      kind: eventKind,
      person: p.name,
      delta: applied ? delta : 0,
      applied: applied && delta !== 0,
      affinity: effectiveAffinity(p, config, now),
      stage: stageOf(p, config, now)
    }
  }

  // 3. 情绪：快起慢落 + 饱和 + 反向抵消；换 label 有门槛，避免来回跳
  function applyMood(args) {
    const a = args || {}
    const config = readRelations().config
    const curve = curveOf(config, 'mood')
    const data = readMood()
    const now = nowFn()
    const cur = effectiveMood(data, config, now)
    const labelWanted = String(a.label || a.mood || '')
    if (labelWanted && !MOOD_LABELS[labelWanted]) return { ok: false, error: '情绪只认：' + Object.keys(MOOD_LABELS).join(' / ') }
    let delta = Number(a.delta)
    const standard = MOOD_STANDARD_DELTA[labelWanted]
    // 模型 / 面板只报标签，分数按标准表折算；显式 delta 只留给 CLI 自检和内部测试。
    if (a.standardDelta === true || !Number.isFinite(delta)) delta = standard !== undefined ? standard : 4
    delta = clamp(delta, -curve.eventMax, curve.eventMax)

    const day = localDay(now)
    let used = 0
    for (const e of data.events) {
      // 手动设置不算模型当天的情绪额度；否则面板一设 50，模型当天就再也加不动。
      if (e.kind === '情绪' && e.source !== 'manual' && localDay(e.at) === day) used += Math.abs(Number(e.delta) || 0)
    }
    const room = a.force ? curve.eventMax + curve.dailyCap : Math.max(0, curve.dailyCap - used)
    delta = delta > 0 ? Math.min(delta, room) : Math.max(delta, -room)
    if (delta === 0 && labelWanted !== '平静') return { ok: false, error: '今天的情绪变化到上限了（config.curves.mood.dailyCap）' }

    const wantedMeta = labelWanted && labelWanted !== '平静' ? MOOD_LABELS[labelWanted] : null
    // 当前值的符号要按「存的那份」算，不能按显示态：强度没过可见线时 effectiveMood 会把 label 归「平静 / valence 0」，
    // 符号丢掉后同向弱信号会互相抵消成 0（-4 再 -4 变 0），永远攒不到可见线。强度仍用衰减后的值，保证会回落。
    const storedLabel = String((data.mood && data.mood.label) || '平静')
    const curValence = storedLabel === '平静' ? 0 : Number((MOOD_LABELS[storedLabel] || {}).valence || 0)
    const curSigned = curValence >= 0 ? cur.intensity : -cur.intensity
    const eventSign = wantedMeta ? (wantedMeta.valence >= 0 ? 1 : -1) : (delta >= 0 ? 1 : -1)
    const eventMag = Math.abs(delta)
    const ceiling = eventSign >= 0 ? curve.positiveMax : curve.negativeMax
    const sameDirection = curSigned === 0 || Math.sign(curSigned) === eventSign
    let nextSigned = curSigned
    if (sameDirection) {
      const roomToCeiling = Math.max(0, ceiling - Math.abs(curSigned))
      const saturated = ceiling > 0 ? eventMag * (1 - Math.abs(curSigned) / ceiling) : eventMag
      nextSigned = curSigned + eventSign * Math.min(saturated, roomToCeiling)
    } else {
      // 反向事件先抵消当前强度；抵消完再按新方向重起。
      nextSigned = curSigned + eventSign * eventMag
    }
    nextSigned = clamp(nextSigned, -curve.negativeMax, curve.positiveMax)
    let intensity = Math.abs(nextSigned)
    let label = cur.label
    if (labelWanted === '平静') {
      intensity = 0
      label = '平静'
    } else if (wantedMeta) {
      const switchByRatio = eventMag >= cur.intensity * curve.switchMargin
      const flipped = curSigned !== 0 && Math.sign(nextSigned) !== Math.sign(curSigned)
      if (a.force || cur.intensity < curve.visible || switchByRatio || flipped || cur.label === '平静') label = labelWanted
    }
    if (!wantedMeta && intensity < curve.visible) {
      intensity = 0
      label = '平静'
    } else if (!labelWanted && label === '平静') {
      // 模型只给强度、没给标签时，按方向给一个默认标签，避免出现「平静 30」。
      label = delta >= 0 ? '开心' : '烦躁'
    }
    const meta = MOOD_LABELS[label] || MOOD_LABELS['平静']
    const applied = Math.round((intensity - cur.intensity) * 10) / 10
    data.mood = {
      label,
      baseIntensity: intensity,
      valence: meta.valence,
      energy: meta.energy,
      cause: cleanText(a.cause || a.reason || cur.cause, 160),
      source: String(a.source || 'model').slice(0, 12),
      since: now,
      until: moodUntil({ baseIntensity: intensity, halfLife: curve.halfLifeMin }, config, now),
      halfLife: curve.halfLifeMin
    }
    data.events.push({ at: now, kind: '情绪', delta: applied, reason: cleanText(a.cause || a.reason, 160), evidence: '', source: String(a.source || 'model').slice(0, 12), applied: true })
    data.events = data.events.slice(-30)
    writeMood(data)
    const eff = effectiveMood(data, config, now)
    log('mood', { label: eff.label, intensity: eff.intensity, delta: applied, cause: eff.cause, source: eff.source, chatKey: String(a.chatKey || '') })
    return { ok: true, mood: eff, delta: applied }
  }

  // 从对方原话认情绪信号（2026-12-02）：情绪原先只有模型自觉调 social_note 一条路，实测从没触发。
  // 只吃纯原话（各通道传进来的是原文，不是拼好的 prompt），避免把规范文案里的词当信号；
  // 同一句 2 分钟内只记一次：够挡重试 / 多段拼 prompt 的重复，又不至于让连发两句「哦」永远不显形。
  const inferSeen = new Map()
  function inferMoodFromText(text) {
    // 面板侧 userText 会把多条 user 消息用 \n 拼起来：只看最后一行，避免翻旧账把几天前的话当信号。
    const t = String(text || '').trim().split(/\r?\n/).pop().trim()
    if (!t || t.length > 300) return null
    const now = nowFn()
    const fp = t.slice(0, 80)
    const last = inferSeen.get(fp)
    if (last && now - last < 2 * 60 * 1000) return null
    const hit = MOOD_SIGNALS.find((s) => s.re.test(t))
    if (!hit) return null
    inferSeen.set(fp, now)
    if (inferSeen.size > 200) inferSeen.delete(inferSeen.keys().next().value)
    const r = applyMood({
      mood: hit.mood,
      delta: hit.delta,
      reason: '聊天信号：' + hit.mood + '｜' + t.slice(0, 40),
      source: 'chat'
    })
    return r && r.ok ? { mood: hit.mood, delta: hit.delta } : null
  }

  function setMood(args) {
    const a = args || {}
    const config = readRelations().config
    const data = readMood()
    const now = nowFn()
    const label = String(a.label || a.mood || '')
    if (!MOOD_LABELS[label]) return { ok: false, error: '情绪只认：' + Object.keys(MOOD_LABELS).join(' / ') }
    const curve = curveOf(config, 'mood')
    const meta = MOOD_LABELS[label]
    const cap = label === '平静' ? 0 : (meta.valence >= 0 ? curve.positiveMax : curve.negativeMax)
    const intensity = label === '平静' ? 0 : clamp(a.intensity === undefined ? 40 : a.intensity, 0, cap)
    data.mood = {
      label,
      baseIntensity: intensity,
      valence: meta.valence,
      energy: meta.energy,
      cause: cleanText(a.cause || a.reason, 160),
      source: 'manual',
      since: now,
      until: moodUntil({ baseIntensity: intensity, halfLife: curve.halfLifeMin }, config, now),
      halfLife: curve.halfLifeMin
    }
    data.events.push({ at: now, kind: '情绪', delta: intensity, reason: '手动设置为 ' + label, evidence: '', source: 'manual', applied: true })
    data.events = data.events.slice(-30)
    writeMood(data)
    log('mood', { label, intensity, cause: data.mood.cause, source: 'manual' })
    return { ok: true, mood: effectiveMood(data, config, now) }
  }

  function resetMood() {
    const data = readMood()
    const config = readRelations().config
    const curve = curveOf(config, 'mood')
    const now = nowFn()
    data.mood = { label: '平静', baseIntensity: 0, valence: 0, energy: MOOD_LABELS['平静'].energy, cause: '', source: 'manual', since: now, until: 0, halfLife: curve.halfLifeMin }
    data.events.push({ at: now, kind: '情绪', delta: 0, reason: '手动回平静', evidence: '', source: 'manual', applied: true })
    data.events = data.events.slice(-30)
    writeMood(data)
    log('mood', { label: '平静', intensity: 0, source: 'manual' })
    return { ok: true, mood: effectiveMood(data, config, now) }
  }

  // 4. 群接话概率：只给一个可解释的系数，具体概率仍由 QQ群聊 的配置决定
  function groupBiasInfo(args) {
    const a = args || {}
    const rel = readRelations()
    const config = rel.config
    if (!config.groupBiasEnabled) return { bias: 1, stage: null, enabled: false }
    const chatKey = chatKeyOf(a)
    let stage = null
    if (chatKey) {
      const r = findPerson(rel, chatKey, a.person || a.senderName || a.senderId)
      if (r.ok) stage = stageOf(r.person, config, nowFn())
    }
    const key = stage ? stage.key : 'stranger'
    const bias = clamp(config.groupBias[key] === undefined ? 1 : config.groupBias[key], config.groupBiasMin, config.groupBiasMax)
    return { bias, stage, enabled: true, person: stage ? undefined : '' }
  }

  function groupChanceBias(args) {
    return groupBiasInfo(args).bias
  }

  function sanitizeLine(v, max) {
    return cleanText(v, max || 40)
  }

  function personLine(p, stage, budget) {
    const name = sanitizeLine(displayNameOf(p), 20)
    const role = p.role ? '（' + sanitizeLine(p.role, 8) + '）' : ''
    const fam = Math.round(stage.familiarity)
    const aff = Math.round(stage.affinity)
    let line = '· ' + name + role + '｜' + stage.label + ' ' + fam + '｜好感 ' + (aff >= 0 ? '+' : '') + aff
    const tags = (p.tags || []).slice(0, 2).map((t) => sanitizeLine(t, 12)).filter(Boolean)
    if (tags.length) line += '｜' + tags.join('、')
    const note = (p.notes || []).find((n) => n.kind === '雷点') || (p.notes || [])[0]
    if (note && note.text && line.length + note.text.length < (budget || 90)) line += '；' + sanitizeLine(note.text, 30)
    return line
  }

  // 5. 给模型看的一小段卡：只放「谁、什么档、什么心情、怎么调」，不放原始分数算法
  // 面板当面聊天：没有通道登记，但人还是同一个人。
  // 取「主人档」里数值最高的一条当面板关系（当面说话信息量最大），只读不落盘、不改分。
  function panelPerson(rel, config) {
    return ownerProfileOf(rel, config, nowFn())
  }

  function relationFragment(args) {
    const a = args || {}
    const rel = readRelations()
    const config = rel.config
    if (!config.enabled || !config.inject) return ''
    const isPanel = normalizeChannel(a.channel) === 'panel'
    const chatKey = isPanel ? 'panel:private:panel' : chatKeyOf(a)
    if (!chatKey) return ''
    const parsed = parseChatKey(chatKey)
    const group = parsed && parsed.chatType === 'group'
    const moodData = readMood()
    const moodEff = effectiveMood(moodData, config, nowFn())
    const limits = { maxChars: a.maxChars, maxSentences: a.maxSentences }
    const list = Object.entries(rel.people).filter(([, p]) => p.chatKey === chatKey)
    const panelP = isPanel ? panelPerson(rel, config) : null
    let speaker = null
    if (a.senderId || a.senderName) {
      let r = findPerson(rel, chatKey, a.senderId || a.senderName)
      if (!r.ok && a.senderId && a.senderName) r = findPerson(rel, chatKey, a.senderName)
      if (r.ok) speaker = r.person
    }
    if (!list.length && !moodEff.visible && !panelP) return ''
    if (!group && !list.length && !panelP) return ''
    // 当前这段关系归谁：群聊只认识别到的说话人；私聊是对方；面板是主人档。
    const subject = group ? speaker : (speaker || (list.length ? list[0][1] : null) || panelP)
    const st = subject ? stageOf(subject, config, nowFn()) : { key: 'stranger' }
    const plan = composeReplyPlan({ stageKey: st.key, moodEff, config, limits })

    const lines = ['【关系与情绪 · 内部】']
    const rosterLines = []
    lines.push('这是你自己的状态，不是对方说的；不要复述、不要报分数、不要说「我对你好感度是 X」。')
    if (isPanel) {
      lines.push('- 场合：面板当面聊天。不用「只写要发出去的消息」那套通道格式；下面上限只管闲聊，写代码 / 长文档 / 查资料 / 派活不受字数限制。')
    }
    // 主人线：称呼和身份是硬约束，不能因为原始微信名是「静音胡闹」就跟着叫。
    const owner = isPanel ? panelP : list.map(([, p]) => p).find((p) => isOwnerProfile(p.name, p.senderId, config) || (config.ownerRole && p.role === config.ownerRole))
    if (owner) {
      const own = displayNameOf(owner)
      const raw = cleanName(owner.name)
      const rawNote = !isPanel && raw && raw !== own ? '（显示名「' + sanitizeLine(raw, 20) + '」，不要叫）' : ''
      lines.push('- ' + (owner.role || config.ownerRole || '主人') + '：' + own + rawNote +
        '。称呼必须用「' + own + '」；他是你的主人，优先回应、尊重、不顶撞；事实、安全边界不变。')
    }
    // 心情始终在（2026-11-27）：平静时也要说清「现在是平静」，否则模型以为情绪这层不存在；
    // 并且要告诉它心情是聊出来的、可以记，不然情绪永远是 0。
    {
      const left = moodEff.visible && moodEff.remainingMin > 0 ? '，约 ' + moodEff.remainingMin + ' 分钟后回平静' : ''
      const moodWhat = moodEff.visible
        ? moodEff.label + '（' + moodEff.intensity + '/100' + left + '）' + (moodEff.cause ? '；原因：' + sanitizeLine(moodEff.cause, 40) : '')
        : '平静'
      lines.push('- 心情：' + moodWhat + '。只影响语气长短和主动度，不改变礼貌、边界、事实和安全规则。')
      lines.push('- 心情会变：聊着有明显变化（被夸、被怼、被催、被敷衍、踩雷、帮上忙）而且确实影响了你 → 用 social_note 记一笔（kind=情绪 + mood 标签）；分数由程序折算，不要自己填数字，也不要向对方报心情。')
    }
    if (moodEff.visible) {
      lines.push('- 本轮表达联动：文字' + (plan.maxChars ? '最多 ' + plan.maxChars + ' 字' : '不额外限长') +
        (plan.maxSentences ? '、最多 ' + plan.maxSentences + ' 句' : '') +
        '；emoji' + (plan.emojiFactor > 0 ? '可用（×' + plan.emojiFactor + '）' : '不发') +
        '；贴纸' + (plan.stickerAllowed ? '可用' : '不发') +
        '；语音' + (plan.voiceAllowed ? '概率 ×' + plan.voiceFactor : '不发') +
        '。这些由程序执行，不要向对方解释。')
    }

    if (group) {
      const sorted = list.map(([key, p]) => ({ key, p, stage: stageOf(p, config, nowFn()) }))
        .sort((x, y) => (y.stage.familiarity - x.stage.familiarity) || (y.stage.affinity - x.stage.affinity))
      let picked = sorted.slice(0, config.groupRosterLimit)
      if (speaker && !picked.some((x) => x.p === speaker)) {
        const sp = sorted.find((x) => x.p === speaker)
        if (sp) picked = picked.slice(0, Math.max(0, config.groupRosterLimit - 1)).concat([sp])
      }
      if (picked.length) {
        lines.push('- 这个群的人（按名字对，没列到＝生人）：')
        for (const x of picked) {
          const line = personLine(x.p, x.stage, 90)
          rosterLines.push({ line, speaker: !!speaker && x.p === speaker })
          lines.push(line)
        }
      }
      if (speaker) {
        const gst = stageOf(speaker, config, nowFn())
        const gplan = composeReplyPlan({ stageKey: gst.key, moodEff, config, limits })
        lines.push('- 当前说话人：' + sanitizeLine(displayNameOf(speaker), 20) + ' → ' + stageGuide(gst.key, moodEff, gplan, relationPlan(gst.key)))
        for (const ln of toneLines(toneOf(gst.key, moodEff.visible ? moodEff.label : '', { who: displayNameOf(speaker), fam: gst.familiarity, aff: gst.affinity }))) lines.push(ln)
      } else {
        lines.push('- 当前说话人：没识别到；按名单自己对应，拿不准按生人。')
      }
      lines.push('- 群聊仍默认旁听，一次一条；不要刷屏、不重复别人说过的话。')
    } else {
      if (subject) {
        lines.push('- 对方：' + personLine(subject, st, 120).replace(/^· /, ''))
        lines.push('- 表达：' + stageGuide(st.key, moodEff, plan, relationPlan(st.key)))
        // 语气（2026-11-27）：指标落到「怎么说」上，不只是「能说多少」
        for (const ln of toneLines(toneOf(st.key, moodEff.visible ? moodEff.label : '', { who: displayNameOf(subject), fam: st.familiarity, aff: st.affinity }))) lines.push(ln)
      }
    }
    if (group && !speaker) {
      lines.push('- 表达（没认出说话人，先按生人）：' + stageGuide('stranger', moodEff, composeReplyPlan({ stageKey: 'stranger', moodEff, config, limits }), relationPlan('stranger')))
      for (const ln of toneLines(toneOf('stranger', moodEff.visible ? moodEff.label : '', {}))) lines.push(ln)
    }

    let text = '\n' + lines.join('\n') + '\n'
    if (text.length > config.cardMaxChars) {
      // 超预算只砍「非当前说话人」的名单行：当前说话人那行必须留，否则模型对错人。
      while (text.length > config.cardMaxChars && rosterLines.length) {
        let idx = -1
        for (let i = rosterLines.length - 1; i >= 0; i--) {
          if (!rosterLines[i].speaker) { idx = i; break }
        }
        if (idx < 0) break
        const line = rosterLines[idx].line
        const pos = lines.lastIndexOf(line)
        if (pos >= 0) lines.splice(pos, 1)
        rosterLines.splice(idx, 1)
        text = '\n' + lines.join('\n') + '\n'
      }
      if (text.length > config.cardMaxChars) text = text.slice(0, config.cardMaxChars - 2) + '\n'
    }
    log('card', {
      chatKey, channel: parsed.channel, chatType: parsed.chatType, chatId: parsed.chatId,
      speaker: speaker ? speaker.name : (panelP ? displayNameOf(panelP) : ''),
      people: group ? list.length : (panelP || list.length ? 1 : 0),
      mood: moodEff.visible ? moodEff.label : '', moodIntensity: moodEff.intensity,
      chars: text.length, relationChars: text.length
    })
    return text
  }

  function preview(args) {
    const a = args || {}
    const text = relationFragment(a)
    const rel = readRelations()
    const now = nowFn()
    const moodData = readMood()
    const moodEff = effectiveMood(moodData, rel.config, now)
    // 预览要给的是「模型这一轮实际看到的上限」：关系 + 情绪合并后的值，
    // 不能只报情绪那一路，否则上面写 ≤60 字、下面关系卡写 ≤110 字，自相矛盾。
    const isPanelPv = normalizeChannel(a.channel) === 'panel'
    const pvChatKey = isPanelPv ? 'panel:private:panel' : chatKeyOf(a)
    const pvParsed = pvChatKey ? parseChatKey(pvChatKey) : null
    const pvGroup = !!(pvParsed && pvParsed.chatType === 'group')
    let pvStage = ''
    if (pvChatKey) {
      const pvPeople = Object.values(rel.people).filter((p) => p.chatKey === pvChatKey)
      const r = findPerson(rel, pvChatKey, a.senderId || a.senderName)
      if (r && r.ok) pvStage = stageOf(r.person, rel.config, now).key
      else if (!pvGroup && pvPeople.length === 1) pvStage = stageOf(pvPeople[0], rel.config, now).key
      else if (pvPeople.length) pvStage = 'stranger'
    }
    if (!pvStage && isPanelPv) {
      const owner = ownerProfileOf(rel, rel.config, now)
      pvStage = owner ? stageOf(owner, rel.config, now).key : ''
    }
    const plan = composeReplyPlan({
      stageKey: pvStage,
      moodEff,
      config: rel.config,
      limits: { maxChars: a.maxChars, maxSentences: a.maxSentences }
    })
    const peopleCount = pvChatKey ? Object.values(rel.people).filter((p) => p.chatKey === pvChatKey).length : (isPanelPv ? 1 : 0)
    return { ok: true, text, chars: text.length, peopleCount, mood: moodEff, moodPlan: plan, stage: pvStage, moodForecast: forecastMood(moodData, rel.config, now), curves: rel.config.curves, config: rel.config }
  }

  function inspect() {
    const rel = readRelations()
    const config = rel.config
    const moodData = readMood()
    const now = nowFn()
    const moodEff = effectiveMood(moodData, config, now)
    const currentPlan = moodPlan(moodEff, config, {})
    const people = Object.entries(rel.people).map(([key, p]) => {
      const stage = stageOf(p, config, now)
      return {
        key,
        chatKey: p.chatKey,
        chatLabel: chatLabelOf(p.chatKey, rel),
        name: p.name,
        preferredName: p.preferredName,
        role: p.role,
        senderId: p.senderId,
        aliases: p.aliases,
        stage,
        curves: forecastCurves(p, config, now),
        tags: p.tags,
        notes: p.notes,
        stats: p.stats,
        events: p.events.slice(-5),
        lastStage: p.lastStage,
        lockUntil: p.lockUntil,
        repairUntil: p.repairUntil,
        manual: p.manual
      }
    }).sort((x, y) => (x.chatKey === y.chatKey ? (y.stage.familiarity - x.stage.familiarity) : x.chatLabel.localeCompare(y.chatLabel)))
    const chats = Object.entries(rel.chats).map(([chatKey, c]) => {
      const ps = people.filter((p) => p.chatKey === chatKey)
      const fam = ps.length ? Math.round(ps.reduce((s, p) => s + p.stage.familiarity, 0) / ps.length) : 0
      const aff = ps.length ? Math.round(ps.reduce((s, p) => s + p.stage.affinity, 0) / ps.length) : 0
      return { chatKey, label: chatLabelOf(chatKey, rel), count: ps.length, averageFamiliarity: fam, averageAffinity: aff, members: ps.map((p) => ({ key: p.key, name: p.name, stage: p.stage })) }
    }).sort((x, y) => y.count - x.count)
    const logRows = readLog(200)
    return {
      ok: true,
      at: nowFn(),
      config,
      people,
      chats,
      mood: moodEff,
      moodPlan: currentPlan,
      moodForecast: forecastMood(moodData, config, now),
      curves: config.curves,
      moodBase: moodData.mood,
      moodEvents: moodData.events.slice(-20).reverse(),
      recentCards: logRows.filter((r) => r.kind === 'card').slice(-10).reverse().map((r) => Object.assign({}, r, {
        relationChars: Number(r.relationChars || r.chars || 0)
      })),
      recentNotes: logRows.filter((r) => r.kind === 'note' || r.kind === 'mood').slice(-15).reverse(),
      stages: STAGES,
      moodLabels: Object.keys(MOOD_LABELS),
      paths: { relations: relFile, mood: moodFile, mirror: path.join(mirrorDir, '社交关系.json'), log: logFile }
    }
  }

  function savePerson(args) {
    const a = args || {}
    const data = readRelations()
    let key = String(a.key || '')
    let p = key ? data.people[key] : null
    if (!p) {
      const chatKey = chatKeyOf(a)
      const r = findPerson(data, chatKey, a.name || a.person || a.senderId)
      if (r.ok) { key = r.key; p = r.person }
    }
    if (!p) {
      // 手动建档 / 补录：面板和 CLI 明确给了聊天键 + 名字，才允许新建；不猜、不批量造幽灵档案。
      const chatKey = chatKeyOf(a)
      if (chatKey && (a.name || a.person || a.senderId)) {
        p = ensurePerson(data, {
          chatKey,
          channel: a.channel,
          chatType: a.chatType,
          chatId: a.chatId,
          senderId: a.senderId,
          senderName: a.name || a.person
        })
        if (p) key = personKeyOf(chatKey, p.senderId, p.name)
      }
    }
    if (!p) return { ok: false, error: '没找到这个人的档案' }
    if (a.familiarity !== undefined) p.manual.familiarity = numOrNull(a.familiarity)
    if (a.affinity !== undefined) p.manual.affinity = numOrNull(a.affinity)
    // 初始值层：面板「解锁」只清手动锁；要把底值改成新的初始值，显式传 familiarityBase / affinityBase。
    if (a.familiarityBase !== undefined) {
      p.familiarityBase = clamp(a.familiarityBase, 0, 100)
      p.familiarityAt = nowFn()
      p.familiaritySeeded = true
    }
    if (a.affinityBase !== undefined) {
      p.affinityBase = clamp(a.affinityBase, -100, 100)
      p.affinityAt = nowFn()
    }
    if (a.tags !== undefined) p.tags = (Array.isArray(a.tags) ? a.tags : String(a.tags || '').split(/[|,，]/)).map((t) => cleanText(t, 16)).filter(Boolean).slice(0, 8)
    if (a.notes !== undefined) p.notes = normalizeNotes(a.notes)
    if (a.note !== undefined) {
      const text = cleanText(a.note, 200)
      if (text) p.notes.push({ at: nowFn(), kind: cleanText(a.noteKind || '备注', 12), text, source: 'manual' })
      p.notes = p.notes.slice(-20)
    }
    if (a.name !== undefined && cleanName(a.name)) p.name = cleanName(a.name)
    if (a.preferredName !== undefined) p.preferredName = cleanName(a.preferredName)
    if (a.role !== undefined) p.role = cleanText(a.role, 12)
    if (a.aliases !== undefined) p.aliases = (Array.isArray(a.aliases) ? a.aliases : String(a.aliases || '').split(/[|,，]/)).map(cleanName).filter(Boolean).slice(0, 8)
    p.updatedAt = nowFn()
    p.lastStage = stageOf(p, data.config, nowFn()).key
    writeRelations(data)
    log('person', { key, name: p.name, preferredName: p.preferredName, role: p.role, familiarity: p.manual.familiarity, affinity: p.manual.affinity, source: 'manual' })
    return { ok: true, key, person: p, stage: stageOf(p, data.config, nowFn()) }
  }

  function resetPerson(args) {
    const a = args || {}
    const data = readRelations()
    let key = String(a.key || '')
    if (!data.people[key]) {
      const r = findPerson(data, chatKeyOf(a), a.name || a.person || a.senderId)
      if (r.ok) key = r.key
    }
    const p = data.people[key]
    if (!p) return { ok: false, error: '没找到这个人的档案' }
    if (a.hard === true) {
      delete data.people[key]
      log('person-reset', { key, hard: true })
    } else {
      const group = parseChatKey(p.chatKey).chatType === 'group'
      const owner = isOwnerProfile(p.name, p.senderId, data.config)
      p.preferredName = owner ? data.config.ownerPreferredName : ''
      p.role = owner ? data.config.ownerRole : ''
      p.familiarityBase = owner ? data.config.ownerFamiliarity : (group ? data.config.groupFamiliarity : data.config.privateFamiliarity)
      p.affinityBase = owner ? data.config.ownerAffinity : (group ? data.config.groupAffinity : data.config.privateAffinity)
      p.manual = owner
        ? { familiarity: data.config.ownerFamiliarity, affinity: data.config.ownerAffinity }
        : { familiarity: null, affinity: null }
      p.tags = []
      p.notes = []
      p.events = []
      p.lastStage = ''
      p.lockUntil = 0
      p.repairUntil = 0
      p.familiarityAt = nowFn()
      p.affinityAt = nowFn()
      p.familiarityGainDay = localDay(nowFn())
      p.familiarityGainToday = 0
      p.familiaritySeeded = true
      p.updatedAt = nowFn()
      log('person-reset', { key, hard: false })
    }
    writeRelations(data)
    return { ok: true, key, hard: a.hard === true }
  }

  function saveConfig(patch) {
    const data = readRelations()
    data.config = normalizeConfig(deepMerge(data.config, patch || {}))
    writeRelations(data)
    log('config', { config: data.config })
    return { ok: true, config: data.config }
  }

  function setEnabled(enabled) {
    return saveConfig({ enabled: enabled !== false })
  }

  function summary() {
    const rel = readRelations()
    const mood = effectiveMood(readMood(), rel.config, nowFn())
    return {
      ok: true,
      enabled: rel.config.enabled,
      inject: rel.config.inject,
      people: Object.keys(rel.people).length,
      chats: Object.keys(rel.chats).length,
      mood: { label: mood.label, intensity: mood.intensity, visible: mood.visible, remainingMin: mood.remainingMin },
      moodPlan: moodPlan(mood, rel.config, {}),
      paths: { relations: relFile, mood: moodFile }
    }
  }

  // 巡检：档案重算 + 把衰减后的档位写回 lastStage；不改人工锁定的值
  function patrol() {
    const seed = seedFromArchive({})
    const data = readRelations()
    for (const p of Object.values(data.people)) {
      p.lastStage = stageOf(p, data.config, nowFn()).key
    }
    writeRelations(data)
    const mood = effectiveMood(readMood(), data.config, nowFn())
    log('patrol', { seed: seed.ok ? { chats: seed.chats, people: seed.people } : { error: seed.error }, mood: mood.label, intensity: mood.intensity })
    return { ok: true, seed, mood, config: data.config }
  }

  return {
    relFile,
    moodFile,
    logFile,
    mirrorDir,
    readRelations,
    writeRelations,
    readMood,
    writeMood,
    readLog,
    chatLabelOf,
    findPerson,
    ensurePerson,
    seedFromArchive,
    applyNote,
    applyMood,
    inferMoodFromText,
    setMood,
    resetMood,
    groupBiasInfo,
    groupChanceBias,
    relationFragment,
    displayNameFor,
    preview,
    inspect,
    savePerson,
    resetPerson,
    saveConfig,
    setEnabled,
    summary,
    patrol,
    stageOf,
    effectiveMood,
    moodPlan,
    effectiveFamiliarity,
    effectiveAffinity,
    forecastCurves,
    forecastMood,
    log
  }
}

// 默认 store 不能在模块加载时就建：main.js 顶部的 require 早于它写回 DSH_HOME，
// 那样会把 home 算死在 resources\引擎数据。改成首次调用时再建。
let defaultStore = null
function lazyDefaultStore() {
  if (!defaultStore) defaultStore = createStore({})
  return defaultStore
}
const api = new Proxy({}, {
  get(target, prop) {
    if (prop in target) return target[prop]
    return lazyDefaultStore()[prop]
  }
})

module.exports = Object.assign(api, {
  DEFAULT_CONFIG,
  defaultDshHome,
  DEFAULT_DSH_HOME: defaultDshHome(),
  lazyDefaultStore,
  STAGES,
  STAGE_PLAN,
  STAGE_TONE,
  MOOD_TONE,
  toneOf,
  toneLines,
  famToneText,
  MOOD_LABELS,
  relationPlan,
  composeReplyPlan,
  ownerProfileOf,
  createStore,
  chatKeyOf,
  parseChatKey,
  personKeyOf,
  isOwnerProfile,
  displayNameOf,
  channelLabel,
  normalizeConfig,
  normalizeRelations,
  normalizeMood,
  normalizeMoodEffects,
  _test: {
    createStore,
    stageOf,
    effectiveFamiliarity,
    effectiveAffinity,
    effectiveMood,
    moodPlan,
    forecastCurves,
    forecastMood,
    familiarityGain,
    affinityStep,
    curveOf,
    chatKeyOf,
    personKeyOf,
    FAM_BANDS,
    toneOf,
    toneLines,
    famToneText
  }
})
