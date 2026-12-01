// 内容工具 —— DSH 引擎插件（2026-11-30 改回脑+手）
//
// 定位：生活场景只当「手」——内容源、网络、去重、内容账、劲儿、通道。
//   · life_content_status：只读状态（能不能刷、劲儿、今天次数、源、退避、当前轮）；
//   · life_content_browse：她调用时才抓候选，原样返回，不替她挑、不替她深读；
//   · life_content_read：她选定某条后才深读，一轮受 deepRead 额度；
//   · life_content_note：她看完/跳过后记账，一轮只记一次。
//
// 执行端是 工具\refresh-content.mjs（同一套内容源适配器与账本），插件只做工具注册与 JSON 转接；
// 不复制抓取/去重逻辑，避免两套口径漂移。
//
// 失败口径：脚本找不到 / 执行失败 / 返回不是 JSON → ok:false + error，不伪造成功。
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const name = 'life-content'
export const inject = ['tools']

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const MAX_BUFFER = 24 * 1024 * 1024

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

function scriptFile() {
  const override = String(process.env.DSH_LIFE_CONTENT_SCRIPT || '').trim()
  if (override) return override
  return path.resolve(dshHome(), '..', '..', '工具', 'refresh-content.mjs')
}

function serviceOf(ctx, key) {
  if (typeof ctx.get === 'function') {
    const registered = ctx.get(key)
    if (registered !== undefined && registered !== null) return registered
  }
  return ctx[key]
}

function runCli(args) {
  return new Promise(function (resolve) {
    const script = scriptFile()
    if (!fs.existsSync(script)) {
      resolve({ ok: false, error: '刷内容脚本没找到：' + script + '（先确认工作台目录完整）' })
      return
    }
    const env = Object.assign({}, process.env, { DSH_HOME: dshHome() })
    execFile(process.execPath, [script].concat(args), {
      encoding: 'utf8',
      timeout: 120000,
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
      env: env
    }, function (err, stdout, stderr) {
      const raw = String(stdout || '').trim()
      let value = null
      if (raw) {
        try { value = JSON.parse(raw) } catch { /* 非 JSON 按执行失败处理 */ }
      }
      if (value) { resolve(value); return }
      const detail = String(stderr || '').trim() || String((err && err.message) || '').trim() || '没有输出'
      resolve({ ok: false, error: '刷内容脚本执行失败（exit ' + (err ? (err.code || 1) : 0) + '）：' + detail.slice(-800) })
    })
  })
}

function brief(text, max) {
  const s = String(text == null ? '' : text).replace(/\r/g, '').trim()
  return s.length > max ? s.slice(0, max) + '…' : s
}

function fmtStatus(v) {
  if (!v || v.ok === false) {
    return '现在刷不了：' + ((v && (v.reason || v.error)) || '未知原因')
      + (v && v.gate && v.gate.n != null ? '\n今天已刷 ' + v.gate.n + ' 次' : '')
  }
  const lines = [
    '劲儿：' + v.energy + ' / 100（低于 ' + v.browseMin + ' 不刷；刷一次扣 ' + v.browseCost + '，每小时 +' + v.growPerHour + '）',
    '时段：' + v.wake + ' · 今天 ' + v.today + '/' + v.dailyMax + ' 次',
    '状态：可以刷',
    '每轮深读额度：' + v.deepRead + ' 条 · 已看 ' + v.seen + ' 条 · 平台退避：' + (v.pacerBlocked ? ('还剩 ' + v.cooldownMinutes + ' 分钟') : '无')
  ]
  if (v.activeBrowse) lines.push('本轮还没记账：' + v.activeBrowse.browseId + '（深读 ' + v.activeBrowse.reads + '/' + v.activeBrowse.maxRead + '）')
  if ((v.sources || []).length) {
    lines.push('', '内容源：')
    v.sources.forEach(function (s) {
      lines.push('· ' + (s.name || s.id) + '（' + s.platform + (s.kind ? '/' + s.kind : '') + '）'
        + (s.must ? ' [必刷]' : '') + (s.enabled ? '' : ' [关]') + (s.available ? '' : ' [无适配器]'))
    })
  }
  return lines.join('\n')
}

function fmtBrowse(v) {
  if (!v || v.ok === false) return '这一轮没刷成：' + ((v && (v.reason || v.error)) || '未知原因')
  const lines = ['候选 ' + (v.candidates || []).length + ' 条 · 本轮 ' + v.browseId
    + '（深读额度 ' + v.maxRead + '；要读哪条就 life_content_read）']
  ;(v.candidates || []).forEach(function (c, i) {
    lines.push((i + 1) + '. ' + (c.must ? '〔必刷·' + (c.series || '系列') + '〕' : '[' + (c.sourceName || '') + ']')
      + (c.blockedByTaste ? '〔含不想看词〕' : '') + (c.likedByTaste ? '〔爱看词〕' : '')
      + '《' + c.title + '》' + (c.author ? ' — ' + c.author : '')
      + (c.desc ? '：' + brief(c.desc, 160) : ''))
  })
  if ((v.errors || []).length) lines.push('', '抓取提示：' + v.errors.join('；'))
  return lines.join('\n')
}

function fmtRead(v) {
  if (!v || v.ok === false) return '没读到：' + ((v && (v.reason || v.error)) || '未知原因')
  const lines = [
    '《' + (v.title || v.key) + '》',
    v.url || '',
    '',
    brief(v.text, 20000)
  ]
  if ((v.comments || []).length) {
    lines.push('', '热评：')
    v.comments.slice(0, 12).forEach(function (c, i) {
      const t = typeof c === 'string' ? c : ((c && (c.content || c.text || c.message)) || '')
      if (t) lines.push((i + 1) + '. ' + brief(t, 200))
    })
  }
  lines.push('', '深读 ' + v.readCount + '/' + v.maxRead + '。看完或跳过，用 life_content_note 记账。')
  return lines.join('\n')
}

function fmtNote(v) {
  if (!v || v.ok === false) return '记账失败：' + ((v && (v.reason || v.error)) || '未知原因')
  return '已记（' + (v.skipped ? '跳过' : '刷') + '）：' + brief(v.text, 300)
    + '\n内容账：' + v.file + (v.energy == null ? '' : ' · 劲儿剩 ' + v.energy)
}

function toolDefs() {
  const out = []
  out.push({
    name: 'life_content_status',
    description:
      '看生活这边现在能不能刷内容：劲儿、今天已刷次数、时段、内容源与平台退避、当前轮有没有未记账的候选。'
      + '\n只读，不抓内容、不扣劲儿。开始刷之前先看这一眼。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtStatus(value) }]
    },
    execute: async () => runCli(['状态', '--json'])
  })

  out.push({
    name: 'life_content_browse',
    description:
      '真的去内容源抓一轮候选（B站 / RSS / 网页），返回原始清单：标题、作者、简介、URL、平台、key、是否必刷。'
      + '\n清单只做去重，并标出 blockedByTaste / likedByTaste（命中主人填的「不想看 / 爱看」词）；不会替你把候选删掉或打分。'
      + '\n只有你调用才会抓；脚本不会自动替你抓，也不会替你深读或挑。'
      + '\n拿到清单后你自己看标题和简介，决定读哪条、跳过还是继续；看完/跳过必须用 life_content_note 记账。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        source: { type: 'string', description: '可选：只抓某个内容源 id（先 life_content_status 看源列表）' }
      }
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtBrowse(value) }]
    },
    execute: async (args) => {
      try {
        const a = args || {}
        const list = ['候选', '--json']
        if (a.source) list.push('--源', String(a.source))
        return await runCli(list)
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) }
      }
    }
  })

  out.push({
    name: 'life_content_read',
    description:
      '深读本轮候选里的某一条（正文、热评、弹幕、字幕等，视平台而定）。'
      + '\n只在你看完候选清单、决定要读某条之后调用；传 browseId 和候选的 key 即可。'
      + '\n一轮深读额度有限（life_content_status 的 deepRead）；额度用完就基于已读信息决定。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        browseId: { type: 'string', description: 'life_content_browse 返回的本轮 id' },
        key: { type: 'string', description: '候选的 key（如 bili:BV... / rss:... / web:...）' }
      },
      required: ['browseId', 'key']
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtRead(value) }]
    },
    execute: async (args) => {
      try {
        const a = args || {}
        if (!a.browseId || !a.key) return { ok: false, error: '需要 browseId 和 key（先 life_content_browse）' }
        return await runCli(['读', '--browse', String(a.browseId), '--key', String(a.key), '--json'])
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) }
      }
    }
  })

  out.push({
    name: 'life_content_note',
    description:
      '给这一轮内容记账：看完就写「看到什么」，跳过就 skip=true。'
      + '\n一轮只记一次；记账才会扣劲儿、把这批候选记已看、必要时喊主人。'
      + '\n传 browseId；keys 可选（只记你看过的那几条），text 一句话即可。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        browseId: { type: 'string', description: 'life_content_browse 返回的本轮 id' },
        keys: { type: 'array', items: { type: 'string' }, description: '可选：这轮看过/选中的候选 key；不传时看完默认第一条，跳过则整轮候选都不再出现' },
        skip: { type: 'boolean', description: 'true = 今天不想看，跳过（不扣劲儿）' },
        text: { type: 'string', description: '一句话：看到什么 / 为什么感兴趣，不超过 30 字' }
      },
      required: ['browseId']
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtNote(value) }]
    },
    execute: async (args) => {
      try {
        const a = args || {}
        if (!a.browseId) return { ok: false, error: '需要 browseId（先 life_content_browse）' }
        const payload = { browseId: String(a.browseId) }
        if (Array.isArray(a.keys)) payload.keys = a.keys.map(String)
        if (a.skip === true) payload.skip = true
        if (a.text) payload.text = String(a.text)
        const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
        return await runCli(['记', '--json', '--payload', b64])
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) }
      }
    }
  })
  return out
}

export function apply(ctx) {
  try {
    const tools = serviceOf(ctx, 'tools')
    if (!tools || typeof tools.register !== 'function') throw new Error('tools service 不可用')
    const defs = toolDefs()
    for (const def of defs) {
      try {
        const dispose = tools.register(def)
        if (typeof dispose === 'function' && typeof ctx.effect === 'function') {
          ctx.effect(() => dispose, 'life-content: ' + def.name)
        }
      } catch (e) {
        try { ctx.logger.warn('[life-content] 注册 ' + def.name + ' 失败：' + String((e && e.message) || e)) } catch { /* logger 不可用 */ }
      }
    }
    try { ctx.logger.info('[life-content] 已注册 ' + defs.length + ' 个内容工具（脑自己刷）') } catch { /* logger 不可用 */ }
  } catch (e) {
    try { ctx.logger.warn('[life-content] 工具注册失败：' + String((e && e.message) || e)) } catch { /* logger 不可用 */ }
  }
}

export const _test = { toolDefs, fmtStatus, fmtBrowse, fmtRead, fmtNote, scriptFile }
