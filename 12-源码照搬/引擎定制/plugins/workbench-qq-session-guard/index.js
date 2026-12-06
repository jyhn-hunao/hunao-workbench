/**
 * QQ 路由会话守卫（引擎侧，2026-12-04）
 *
 * 问题现场：
 *   `dsh-onebot-channel` 的 routes.private / routes.group 指向一条独立 DSH 会话；
 *   这条会话被归档后，桥接仍然把 QQ 消息 `agent.followup` 进去。引擎的
 *   `archived-session-gate` 在 `agent/pre-step` 直接 reject，整轮以
 *   `turn/end {kind:'blocked'}` 结束 —— 桥接日志只看到“合并放行”，QQ 端永远不会收到回复。
 *
 * 这层只做一件事：在每一步开始前，如果当前会话是 QQ 路由会话且已被归档，
 * 先恢复归档，再让引擎继续走后面的 pre-step。必须 `prepend`，否则会排在
 * archived-session-gate 后面，等它 reject 了再恢复已经来不及。
 *
 * 不碰 dsh-onebot-channel 源码，不改 workspace.json；恢复走引擎公开的
 * `workspaceRegistry.unarchiveSession()`，和设置页“取消归档”同一条路径。
 *
 * @module @workbench/dsh-workbench-qq-session-guard
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'workbench-qq-session-guard'

/** 需要 workspaceRegistry 的归档台账与恢复方法。 */
export const inject = ['workspaceRegistry']

const QQ_CONF = path.join(os.homedir(), '.dsh', 'qq-bridge.config.json')
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const LOG_DIR = path.join(DSH_HOME, 'logs')
const LOG_FILE = path.join(LOG_DIR, 'qq-session-guard.jsonl')

/** 路由会话缓存：配置改动后按 mtime 重读，避免每个 tool step 都读盘。 */
const routeCache = { mtimeMs: -1, ids: new Set() }

function log(entry) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fs.appendFileSync(LOG_FILE, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', 'utf8')
  } catch { /* 日志失败不影响主流程 */ }
}

/** 读 QQ 桥接配置里的全部路由会话 id；文件不存在或坏掉时返回上一份缓存。 */
function routeSessionIds() {
  try {
    const st = fs.statSync(QQ_CONF)
    if (st.mtimeMs !== routeCache.mtimeMs) {
      const cfg = JSON.parse(fs.readFileSync(QQ_CONF, 'utf8'))
      const ids = new Set()
      for (const kind of ['private', 'group']) {
        const table = (cfg && cfg.routes && cfg.routes[kind]) || {}
        for (const key of Object.keys(table)) {
          const sid = String((table[key] && table[key].sessionId) || '').trim()
          if (sid) ids.add(sid)
        }
      }
      routeCache.ids = ids
      routeCache.mtimeMs = st.mtimeMs
    }
  } catch { /* 配置暂时读不到：保持缓存 */ }
  return routeCache.ids
}

/** 如果这条路由会话已归档，就恢复它；返回是否真的动过。 */
async function unarchiveIfNeeded(ctx, sessionId, why) {
  if (!sessionId) return false
  if (!routeSessionIds().has(sessionId)) return false
  if (!ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) return false
  await ctx.workspaceRegistry.unarchiveSession(sessionId)
  log({ kind: 'unarchived', sessionId, why })
  return true
}

export function apply(ctx) {
  // 1. 运行时守卫：每一步开始前先于 archived-session-gate 执行。
  ctx.on('agent/pre-step', async (payload, next) => {
    const sid = String((payload && payload.agent && payload.agent.session && payload.agent.session.id) || '')
    try {
      await unarchiveIfNeeded(ctx, sid, 'pre-step')
    } catch (e) {
      log({ kind: 'unarchive-failed', sessionId: sid, why: 'pre-step', error: String((e && e.message) || e) })
    }
    return next()
  }, { global: true, prepend: true })

  // 2. 启动时把现有路由会话全部恢复一遍：让第一条消息就不必经过一次 blocked。
  //    只在本插件挂载后延迟一拍执行，等 workspaceRegistry 把归档台账读完。
  ctx.effect(() => {
    const timer = setTimeout(() => {
      for (const sid of routeSessionIds()) {
        unarchiveIfNeeded(ctx, sid, 'mount').catch((e) => {
          log({ kind: 'unarchive-failed', sessionId: sid, why: 'mount', error: String((e && e.message) || e) })
        })
      }
    }, 800)
    return () => clearTimeout(timer)
  }, 'qq-session-guard: mount reconcile')
}
