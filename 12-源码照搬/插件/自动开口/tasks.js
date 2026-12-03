// tasks.js —— 引擎侧任务总线（P1，2026-12-03）
//
// 边界：壳只写「任务\收件箱\<id>.json」；本模块只写「任务\状态\<id>.json」。
// 任务不冒充用户：用 agent.followup + source.kind = task:<kind> 投递；
// 回合结束按 messageId 收口，壳不再解 transcript、不再靠 marker 找回合。
//
// v1 约束：串行，一次只跑一个任务；真人输入优先（排队中的任务让行）。
// 失败只记状态与日志，不抛、不阻断对话。
import fs from 'node:fs'
import path from 'node:path'

const WAIT_AGENT_MS = 30 * 1000
const TICK_MS = 1000

function nowIso() {
  return new Date().toISOString()
}

function clean(v) {
  return typeof v === 'string' && v.trim() ? v.trim() : ''
}

function listJson(dir) {
  try {
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => path.join(dir, f))
  } catch { return [] }
}

function rm(file) {
  try { fs.rmSync(file, { force: true }) } catch { /* 删不掉不影响结论 */ }
}

function move(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.renameSync(from, to)
}

/**
 * @param {object} ctx 引擎插件上下文（agents / sessions / on / effect）
 * @param {object} deps { C, note, blocksText }
 */
export function createTaskBus(ctx, deps) {
  const C = deps.C
  const note = deps.note || (() => {})
  const blocksText = deps.blocksText || (() => '')
  const T = C.tasks
  const P = C.paths

  let active = null   // { task, phase, turn, texts, startedAt }
  let resumed = false

  const statusFile = (id) => path.join(P.taskStatus(), id + '.json')
  const inboxFile = (id) => path.join(P.taskInbox(), id + '.json')
  const workingFile = (id) => path.join(P.taskWorking(), id + '.json')
  const cancelFile = (id) => path.join(P.taskCancel(), id + '.json')

  function writeStatus(task, patch) {
    const file = statusFile(task.id)
    const cur = C.json.read(file, null) || {}
    const next = Object.assign({
      v: T.TASK_VERSION,
      id: task.id,
      kind: task.kind,
      sessionId: task.sessionId,
      title: task.title || '',
      createdAt: task.createdAt,
    }, cur, patch || {}, { at: nowIso() })
    C.json.write(file, next, { backup: false })
  }

  function readStatus(id) {
    return C.json.read(statusFile(id), null)
  }

  function isTerminal(state) {
    return T.TERMINAL.includes(String(state || ''))
  }

  function removeFiles(id) {
    rm(inboxFile(id))
    rm(workingFile(id))
  }

  function finish(task, state, extra) {
    const patch = Object.assign({ state, endedAt: nowIso() }, extra || {})
    writeStatus(task, patch)
    removeFiles(task.id)
    if (active && active.task.id === task.id) active = null
    note(ctx, { level: state === 'done' ? 'info' : 'warn', kind: 'task-' + state, id: task.id, why: patch.error || '' })
  }

  function readTask(file) {
    try {
      const t = C.json.readStrict(file)
      const v = T.validateTask(t)
      return v.ok ? { ok: true, task: t } : { ok: false, task: t, error: v.error }
    } catch (e) {
      return { ok: false, task: null, error: String((e && e.message) || e) }
    }
  }

  function quarantine(file, why) {
    const badDir = path.join(P.taskRoot(), '坏件')
    try {
      fs.mkdirSync(badDir, { recursive: true })
      let to = path.join(badDir, path.basename(file))
      if (fs.existsSync(to)) to = to.replace(/\.json$/, '') + '-' + Date.now() + '.json'
      fs.renameSync(file, to)
    } catch { /* 移不动就留在原地，下次还会被判坏 */ }
    note(ctx, { level: 'warn', kind: 'task-bad', why: why + ' / ' + path.basename(file) })
  }

  function badTask(file, task, why) {
    if (task && task.id) {
      C.json.write(statusFile(task.id), {
        v: T.TASK_VERSION, id: task.id, kind: task.kind || '', sessionId: task.sessionId || '',
        state: 'failed', error: why, at: nowIso(), endedAt: nowIso(),
      }, { backup: false })
    }
    quarantine(file, why)
  }

  function agentOf(sessionId) {
    try { return ctx.agents.get(sessionId) } catch { return null }
  }

  function isExpired(task) {
    const at = Date.parse(task.createdAt)
    return Number.isFinite(at) && Date.now() - at > Number(task.timeoutMs)
  }

  function cancelRequested(id) {
    return fs.existsSync(cancelFile(id))
  }

  function clearCancel(id) {
    rm(cancelFile(id))
  }

  /** 取一个可以投的任务；agent 没就绪就留在收件箱等下一拍 */
  function pickNext() {
    for (const file of listJson(P.taskInbox())) {
      const r = readTask(file)
      if (!r.ok) { badTask(file, r.task, r.error); continue }
      const task = r.task
      const st = readStatus(task.id)
      if (st && isTerminal(st.state)) { rm(file); continue }
      if (cancelRequested(task.id)) { finish(task, 'cancelled', { error: 'shell-cancel' }); clearCancel(task.id); continue }
      if (isExpired(task)) { finish(task, 'expired', { error: 'timeout' }); clearCancel(task.id); continue }

      const agent = agentOf(task.sessionId)
      if (!agent) {
        const waited = Date.now() - (Date.parse(task.createdAt) || Date.now())
        if (waited > WAIT_AGENT_MS) finish(task, 'failed', { error: 'agent-not-found' })
        else writeStatus(task, { state: 'queued', waitingSince: nowIso(), error: 'agent-not-found' })
        return null
      }
      if (agent.status !== 'idle') {
        writeStatus(task, { state: 'queued', waitingSince: nowIso(), error: 'agent-busy' })
        return null
      }

      try {
        move(file, workingFile(task.id))
      } catch (e) {
        note(ctx, { level: 'warn', kind: 'task-move-failed', id: task.id, why: String((e && e.message) || e) })
        return null
      }
      return task
    }
    return null
  }

  function startNext() {
    if (active) return
    const task = pickNext()
    if (!task) return
    if (cancelRequested(task.id)) {
      finish(task, 'cancelled', { error: 'shell-cancel' })
      clearCancel(task.id)
      return
    }

    const message = Object.freeze({
      id: task.id,
      role: 'user',
      content: Object.freeze([Object.freeze({ type: 'text', text: task.prompt })]),
      source: Object.freeze({
        kind: T.sourceKind(task.kind),
        at: Date.now(),
        taskId: task.id,
        title: task.title || '',
      }),
    })

    try {
      agentOf(task.sessionId).followup(message)
    } catch (e) {
      finish(task, 'failed', { error: 'queue-failed: ' + String((e && e.message) || e) })
      return
    }

    active = { task, phase: 'queued', turn: 0, texts: [], startedAt: Date.now() }
    writeStatus(task, { state: 'queued', messageId: task.id, waitingSince: nowIso(), error: '' })
    note(ctx, { level: 'info', kind: 'task-queue', id: task.id, why: task.kind + ' / ' + task.sessionId })
  }

  function settle(reason) {
    if (!active) return
    const body = (active.texts || []).slice().reverse().find((t) => t) || ''
    const aborted = !!(reason && (reason.kind === 'aborted' || reason.kind === 'max-tokens'))
    if (aborted) { finish(active.task, 'failed', { error: 'aborted:' + reason.kind, turn: active.turn }); return }
    if (!body) { finish(active.task, 'failed', { error: 'empty', turn: active.turn }); return }
    finish(active.task, 'done', { text: body, turn: active.turn, reason: reason || {} })
  }

  function scanCancel() {
    for (const file of listJson(P.taskCancel())) {
      const id = path.basename(file, '.json')
      if (!id) { rm(file); continue }
      if (active && active.task.id === id) {
        if (active.phase === 'queued') {
          try { agentOf(active.task.sessionId).inbox.remove(id) } catch { /* 已被领取就撤不掉 */ }
          finish(active.task, 'cancelled', { error: 'shell-cancel' })
          clearCancel(id)
        } else {
          // 已经交给引擎在跑：v1 不强行打断回合，清掉标记免得每秒重扫；壳会看到状态仍是 running。
          writeStatus(active.task, { cancelRequested: false, error: 'cancel-too-late' })
          clearCancel(id)
        }
        continue
      }
      const working = workingFile(id)
      const inbox = inboxFile(id)
      const fileTask = fs.existsSync(working) ? working : (fs.existsSync(inbox) ? inbox : '')
      if (fileTask) {
        const r = readTask(fileTask)
        if (r.task) finish(r.task, 'cancelled', { error: 'shell-cancel' })
        else { rm(fileTask); clearCancel(id) }
      } else {
        clearCancel(id)
      }
    }
  }

  /** 重启接上：处理中还有任务，消息仍在 inbox 就继续等；否则标失败。
   *  agent 还没建好时先等下一拍（不能把「引擎刚起、agent 未就绪」当丢失）。 */
  function resumeOnce() {
    if (resumed) return
    const files = listJson(P.taskWorking())
    if (!files.length) { resumed = true; return }
    for (const file of files) {
      const r = readTask(file)
      if (!r.ok) { badTask(file, r.task, r.error); continue }
      const task = r.task
      const st = readStatus(task.id)
      if (st && isTerminal(st.state)) { rm(file); continue }
      if (active) { finish(task, 'failed', { error: 'multiple-working-on-restart' }); continue }
      const agent = agentOf(task.sessionId)
      if (!agent) {
        const waited = Date.now() - (Date.parse(task.createdAt) || Date.now())
        if (waited > WAIT_AGENT_MS) finish(task, 'failed', { error: 'agent-not-found' })
        return
      }
      const stillQueued = !!(Array.isArray(agent.inbox.nextTurn) && agent.inbox.nextTurn.some((m) => m && m.id === task.id))
      if (stillQueued) {
        active = { task, phase: 'queued', turn: 0, texts: [], startedAt: Date.parse(task.createdAt) || Date.now() }
        writeStatus(task, { state: 'queued', messageId: task.id, waitingSince: nowIso() })
        note(ctx, { level: 'info', kind: 'task-resumed', id: task.id })
        resumed = true
        return
      }
      finish(task, 'failed', { error: 'lost-on-restart' })
    }
    resumed = true
  }

  function poll() {
    try {
      resumeOnce()
      scanCancel()
      if (active) {
        if (active.phase === 'queued' && Date.now() - active.startedAt > Number(active.task.timeoutMs)) {
          try { agentOf(active.task.sessionId).inbox.remove(active.task.id) } catch { /* 已领取 */ }
          finish(active.task, 'expired', { error: 'queue-timeout' })
        }
        return
      }
      startNext()
    } catch (e) {
      note(ctx, { level: 'warn', kind: 'task-poll-failed', why: String((e && e.message) || e) })
    }
  }

  // 1. 一秒一拍：扫收件箱 / 取消 / 过期
  ctx.effect(() => {
    const timer = setInterval(poll, TICK_MS)
    setTimeout(poll, 500)
    return () => { clearInterval(timer) }
  })

  // 2. 事件：投递 / 收口 / 让行 / 过期拒绝
  ctx.effect(function* () {
    ctx.on('agent/disposed', ({ agent }) => {
      if (!active) return
      const sid = (agent && agent.session && agent.session.id) || (agent && agent.id) || ''
      if (sid === active.task.sessionId) finish(active.task, 'failed', { error: 'agent-disposed' })
    })

    ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      if (!active || active.phase !== 'queued') return
      if (!message || message.id === active.task.id) return
      if (!agent || !Array.isArray(agent.inbox.nextTurn)) return
      if (!agent.inbox.nextTurn.some((m) => m && m.id === message.id)) return
      try { agent.inbox.remove(active.task.id) } catch { /* 已被领取就撤不掉 */ }
      finish(active.task, 'cancelled', { error: 'human-input' })
    })

    ctx.on('session/event', (session, event) => {
      if (!active) return
      try {
        const agent = agentOf(active.task.sessionId)
        if (!agent || agent.session !== session) return
        const data = event.data || {}
        switch (event.type) {
          case 'user/message':
            if (data.id === active.task.id) {
              active.phase = 'admitted'
              writeStatus(active.task, { state: 'running', startedAt: nowIso(), messageId: active.task.id, error: '' })
            }
            return
          case 'step/start':
            if ((active.phase === 'admitted' || active.phase === 'claimed') && data.turn !== undefined) {
              active.turn = Number(data.turn) || active.turn
            }
            return
          case 'assistant/message': {
            if (active.phase !== 'admitted' && active.phase !== 'claimed') return
            const t = blocksText((data.message || data).content)
            if (t) active.texts.push(t)
            return
          }
          case 'turn/end':
            if (active.phase !== 'admitted' && active.phase !== 'claimed') return
            if (active.turn && data.turn !== undefined && Number(data.turn) !== active.turn) return
            settle(data.reason || {})
            return
          default: return
        }
      } catch (e) {
        note(ctx, { level: 'warn', kind: 'task-event-failed', why: String((e && e.message) || e) })
      }
    })

    ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
      if (!active) return next()
      const mine = (messages || []).find((m) => m && m.id === active.task.id)
      if (!mine) return next()
      if (Date.now() - active.startedAt > Number(active.task.timeoutMs)) {
        for (const m of (messages || []).filter((x) => x.id !== active.task.id).toReversed()) {
          if (agent.inbox.nextStep.some((c) => c.id === m.id) || agent.inbox.nextTurn.some((c) => c.id === m.id)) continue
          try { agent.inbox.prepend('next-step', m) } catch { /* 放不回去就算了 */ }
        }
        finish(active.task, 'expired', { error: 'step-timeout' })
        return { kind: 'reject' }
      }
      active.phase = 'claimed'
      return next()
    })
  })

  note(ctx, { level: 'info', kind: 'task-mounted', why: '任务总线已挂载（收件箱 → agent.followup → 状态）' })

  // 自检只需要一个手动拍；真实运行由上面的 timer 驱动。
  return { poll, getActive: () => active }
}
