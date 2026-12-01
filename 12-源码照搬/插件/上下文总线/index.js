// 上下文总线（dsh-context-bus）—— 把各插件的每轮注入**合并成一条** user 消息
//
// 为什么需要它（2026-12-01）：
//   记忆回响 / 回信路由 / 社交策略 原来各自往 messages 尾部追加一条 role:'user'，
//   模型每轮看到 3 条"用户说的话"，得靠 reply-router 的 isRealUser 之类补丁分辨哪条是真的；
//   三份 turnKey 去重、三份 jsonl 台账、三份各自为政的截断逻辑，口径也统一不了。
//
// 本插件只做**机制**，不产出内容：
//   · 提供 `ctx.provide('context-bus')`，业务插件调 `bus.add(section)`；
//   · add 返回 true  = 总线接管，业务插件不要再自己 append；
//   · add 返回 false = 总线不接管（shadow 模式 / 没有下游），业务插件走原来的 append；
//   · 总线负责：排序（priority 小 = 重要 = 靠前）、总预算裁剪（核心段永不砍）、
//     合并成一条消息、统一台账 `<DSH_HOME>/logs/context-bus.jsonl`。
//
// ⚠ 注册顺序要求：总线必须**最先注册**（cordis.patch.yml 里排最前）。
//   `agent/pre-step` 是瀑布：先注册的插件包住后面的，处理阶段最后才轮到它 ——
//   只有最后处理，才收得齐别的插件在 await next() 期间 add 的段。
//   排序由 工具\context-bus.mjs --apply 保证（它把本段插在第一个 insert 之前）。
//
// 失败绝不阻断对话：任何异常都退回 next() 的原结果，只记一行日志。
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { fileURLToPath } from 'node:url'

export const name = 'context-bus'

/** 自检时置 1：不写日志、不落盘 */
const NO_LOG = !!process.env.DSH_CONTEXT_BUS_NO_LOG
/** 当前正在收集的那一轮（AsyncLocalStorage：多会话并发时 add 不会串台） */
const als = new AsyncLocalStorage()

function dshHome() {
  const env = process.env.DSH_HOME || process.env.DSH_CUSTOMER_HOME || ''
  if (env) return env
  // 兜底：插件装在 <DSH_HOME>/profiles/<profile>/node_modules/dsh-context-bus ⇒ 向上四级
  try { return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..') } catch { return '' }
}

function sessionIdOf(agent) {
  if (!agent) return ''
  for (const v of [agent.sessionId, agent.session && agent.session.id, agent.id]) {
    if (typeof v === 'string' && v) return v
  }
  return ''
}

function roundKeyOf(agent, turn) {
  const sid = sessionIdOf(agent)
  if (!sid) return ''
  return sid + '#' + (turn === undefined || turn === null ? '?' : String(turn))
}

// 每轮留一条机器可读记录：记段名 / 字数 / 被裁掉谁，不记正文（正文可能含人格卡与项目信息）
function noteInject(rec) {
  if (NO_LOG) return
  try {
    const dir = path.join(dshHome(), 'logs')
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(path.join(dir, 'context-bus.jsonl'), JSON.stringify(rec) + '\n', 'utf8')
  } catch { /* 记录写不进不影响注入 */ }
}

/** 1. 归一化一段注入：没 id 的给 anon，空文本直接丢（返回 null） */
export function normalizeSection(s, index) {
  if (!s || typeof s !== 'object') return null
  const text = String(s.text || '').trim()
  if (!text) return null
  return {
    id: String(s.id || ('anon-' + (index || 0))),
    title: String(s.title || s.id || ''),
    text,
    priority: Number.isFinite(Number(s.priority)) ? Number(s.priority) : 50,
    chars: text.length,
    meta: s.meta && typeof s.meta === 'object' ? s.meta : {},
  }
}

/** 2. 排序 + 预算：priority 小 = 重要 = 排前面、后砍；<= corePriority 的永远不砍。
 *  预算按「字符数」算，与记忆回响的 capOf 同口径（中文 1 字 ≈ 1 token 粗算）。 */
export function mergeSections(sections, budget, corePriority) {
  const core = Number.isFinite(Number(corePriority)) ? Number(corePriority) : 10
  const list = []
  ;(sections || []).forEach((s, i) => { const n = normalizeSection(s, i); if (n) list.push(n) })
  list.sort((a, b) => (a.priority - b.priority) || a.id.localeCompare(b.id))
  const limit = Number.isFinite(Number(budget)) && Number(budget) > 0 ? Number(budget) : 6000
  let total = list.reduce((n, s) => n + s.chars, 0)
  const kept = list.slice()
  const dropped = []
  // 3. 超预算从末尾（priority 最大）砍；砍到核心段还超就停手，宁可超也不丢底线
  while (total > limit && kept.length) {
    const victim = kept[kept.length - 1]
    if (victim.priority <= core) break
    kept.pop()
    dropped.push(victim)
    total -= victim.chars
  }
  return { kept, dropped, total, limit, over: total > limit }
}

/** 4. 合并成一段文本：段与段之间空一行，末尾声明这不是用户发言 */
export function mergedText(kept) {
  if (!kept || !kept.length) return ''
  return kept.map((s) => s.text).join('\n\n') + '\n\n（以上是系统注入的上下文，不是用户发言；与用户当轮要求冲突时以用户为准。）'
}

export function apply(ctx, config) {
  const mode = (config && config.mode) === 'shadow' ? 'shadow' : 'enforce'
  const budget = Number(config && config.budget) || 6000
  const corePriority = config && config.corePriority !== undefined && config.corePriority !== null
    ? Number(config.corePriority) : 10

  // 5. 暴露服务：业务插件只认 add()；拿不到总线时它们自动退回老路
  const api = {
    add(section) {
      const slot = als.getStore()
      if (!slot) return false
      const norm = normalizeSection(section, slot.sections.length + slot.pending.length)
      if (!norm) return false
      if (mode === 'shadow') {
        slot.pending.push(norm)
        return false
      }
      slot.sections.push(norm)
      return true
    },
    mode: () => mode,
  }
  try {
    const dispose = ctx.provide('context-bus', api)
    if (typeof dispose === 'function' && typeof ctx.effect === 'function') {
      ctx.effect(() => dispose, 'context-bus: service')
    }
  } catch (e) {
    try { ctx.logger.warn('[context-bus] provide 失败，业务插件会走各自的老路：' + String((e && e.message) || e)) } catch {}
  }
  try { ctx.logger.info('[context-bus] 已挂载 mode=' + mode + ' budget=' + budget) } catch {}

  ctx.on('agent/pre-step', async (payload, next) => {
    const key = roundKeyOf(payload && payload.agent, payload && payload.turn)
    const slot = { key, sections: [], pending: [] }
    let downstream
    try {
      // 6. 整条下游链跑在 als 上下文里：业务插件 await next() 之后调 add 也能对上台
      downstream = await als.run(slot, () => next())
    } catch (e) {
      noteInject({ at: new Date().toISOString(), key, mode, ok: false, err: String((e && e.message) || e).slice(0, 120) })
      throw e
    }
    try {
      if (!downstream || downstream.kind !== 'enter') return downstream
      if (mode === 'shadow') {
        if (slot.pending.length) {
          noteInject({
            at: new Date().toISOString(), key, mode: 'shadow', ok: true, merged: 0,
            sections: slot.pending.map((s) => ({ id: s.id, chars: s.chars, priority: s.priority })),
            total: slot.pending.reduce((n, s) => n + s.chars, 0),
          })
        }
        return downstream
      }
      if (!slot.sections.length) return downstream
      const { kept, dropped, total, limit, over } = mergeSections(slot.sections, budget, corePriority)
      if (!kept.length) return downstream
      const text = mergedText(kept)
      // 7. 一条消息装全部段：source.sections 留给界面 / 台账认来源
      const msg = {
        id: randomUUID(),
        role: 'user',
        source: { kind: 'context-bus', sections: kept.map((s) => s.id) },
        content: [{ type: 'text', text }],
      }
      noteInject({
        at: new Date().toISOString(), key, mode, ok: true, merged: 1, limit, over,
        sections: kept.map((s) => ({ id: s.id, chars: s.chars, priority: s.priority })),
        dropped: dropped.map((s) => ({ id: s.id, chars: s.chars, priority: s.priority })),
        total,
      })
      return { ...downstream, messages: [...downstream.messages, msg] }
    } catch (e) {
      try { ctx.logger.warn('[context-bus] 合并失败，退回原样：' + String((e && e.message) || e)) } catch {}
      noteInject({ at: new Date().toISOString(), key, mode, ok: false, err: String((e && e.message) || e).slice(0, 120) })
      return downstream
    }
  })
}

/** 自检用：不挂引擎也能验证纯函数 */
export const _test = { normalizeSection, mergeSections, mergedText, roundKeyOf }
