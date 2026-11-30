/**
 * 工作台场景记忆（结构化注入）。
 *
 * 以前这件事是外壳上的一个 878 行插件，在 `agent/pre-step` 里往用户消息前面
 * 拼一大段文本：场景归属、人格卡、能力边界、面板交接、§〇、近期、召回条目、
 * 项目记忆、收工规则——全糊在一起。它的问题不是写得不好，是**位置不对**：
 * 记忆属于引擎的上下文组装，不该由外壳在回合入口处打补丁。
 *
 * 本行把「这个场景记得什么」注册成 `systemPrompt.context`：
 *   - 静态段（§〇，场景的定论与口径）走 section，进稳定前缀；
 *   - 动态段（_近期.md，最近 30 天窗口）走 context，每轮重读文件，
 *     改了记忆下一轮就生效，不需要重启。
 *
 * 内容变了才换字符串，没变就返回同一份——不白白打断 prompt 缓存。
 * @module @workbench/dsh-workbench-memory
 */

import fs from 'node:fs'
import path from 'node:path'

export const name = 'workbench-memory'

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt']

/** §〇 的段名；写死，避免依赖 `@deepseek-ai/dsh-system-prompt` 的导出细节。 */
const WORKBENCH_MEMORY_SECTION = 'workbench:scene-memory'

/** 当前工位卡的段名（和 §〇 分开：两张卡片，换工位只换卡不换人格）。 */
const WORKBENCH_SCENE_CARD = 'workbench:scene-card'

/**
 * 「现在在哪个工位」由壳在切场景时写进 `data\当前场景.json`，路径经 env 传进来。
 * 为什么不在 preset 里写死 sceneDir：8 个面板共用一条会话（同一个人），
 * preset 一开聊就锁死，换工位只能靠这条外部状态，不能靠换 preset。
 */
const ACTIVE_STATE_ENV = 'WORKBENCH_SCENE_STATE'

/**
 * 读一个文件，失败给空串。
 * @param {string} file
 * @returns {string}
 */
function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

/** §〇 那一段的标题行。 */
const SECTION_HEAD_LINE = /^#{1,6}\s*§〇/

/**
 * 从场景私有记忆里抠出 §〇 那一节。
 *
 * 按行扫，不用正则一次吞——`\Z` 是 PCRE 的写法，JS 正则不认，
 * 早先那版会把它当字面量 `Z`，于是整段取不到。
 *
 * 收尾只看**同级或更高级**的标题：§〇 里本来就有 `###` 子标题，
 * 拿「任何 #」当段尾会在第一行就截断，取出来是空的。
 * @param {string} raw 场景私有记忆全文。
 * @returns {string}
 */
export function extractSectionZero(raw) {
  if (!raw) return ''
  const lines = raw.split(/\r?\n/)
  const start = lines.findIndex((line) => SECTION_HEAD_LINE.test(line))
  if (start < 0) return ''
  const level = lines[start].match(/^#+/)[0].length
  const stop = new RegExp(`^#{1,${level}}\\s`)
  const body = []
  for (let i = start + 1; i < lines.length; i += 1) {
    if (stop.test(lines[i])) break
    body.push(lines[i])
  }
  return body.join('\n').trim()
}

/**
 * 按预算裁一段文本：优先整行保留，超了就截断并标出来。
 * @param {string} text
 * @param {number} budget 字符预算。
 * @returns {string}
 */
export function fitText(text, budget) {
  if (!text) return ''
  if (text.length <= budget) return text
  const head = text.slice(0, budget)
  const cut = head.lastIndexOf('\n')
  return `${cut > budget * 0.6 ? head.slice(0, cut) : head}\n（超预算，已截断）`
}

/**
 * 读壳写下的「当前工位」。
 *
 * 读不到 / JSON 写坏了 / 明显是几天前的陈货 ⇒ 一律当没有，回落 `config.sceneDir`。
 * 不能让一个坏文件把整段场景记忆读空（那比读错更糟：模型会以为这个工位没有定论）。
 * @param {number} [now] 便于自检注入假时间。
 * @returns {{sceneId: string, sceneDir: string, card: string, at: number}|null}
 */
export function readActiveScene(now = Date.now()) {
  const file = process.env[ACTIVE_STATE_ENV]
  if (!file) return null
  try {
    const j = JSON.parse(readText(file))
    if (!j || typeof j.sceneDir !== 'string' || !j.sceneDir) return null
    // 壳每次切场景都会重写；只挡「三天前的陈货」，不按分钟算（人可能一个工位待一整天）
    if (Number.isFinite(j.at) && now - j.at > 3 * 24 * 3600 * 1000) return null
    return { sceneId: String(j.sceneId || ''), sceneDir: j.sceneDir, card: String(j.card || ''), at: Number(j.at) || 0 }
  } catch {
    return null
  }
}

/**
 * 组装本场景的记忆块。
 * @param {{memoryRoot: string, sceneDir: string, budget?: number, followActiveScene?: boolean}} config
 * @param {{sceneDir: string}|null} [active] 壳记的当前工位；给了就压过 config 的静态 sceneDir。
 * @returns {{staticText: string, dynamicText: string}}
 */
export function composeMemories(config, active = config.followActiveScene ? readActiveScene() : null) {
  // 1. 工位定序：壳记的当前工位 > preset 里的静态 sceneDir（老行为，没有状态文件时照旧）
  //    ⛔ 只有承担全工位的那份 preset（pet）开 followActiveScene；别的 preset 仍读自己写死的
  //    sceneDir，否则会被主会话的工位串味（多项目管理挂在 code-dev 上，读到「生活」§〇 就错）。
  const sceneDir = (active && active.sceneDir) || config.sceneDir
  const dir = path.join(config.memoryRoot, sceneDir)
  const budget = Number.isFinite(config.budget) ? config.budget : 4000
  // 2. 静态：§〇（场景的定论、口径、不许再犯的错）
  const privateRaw = readText(path.join(dir, '场景私有记忆.md'))
  const sectionZero = extractSectionZero(privateRaw)
  // 3. 动态：_近期.md（工具已按窗口与预算生成，直接吃）
  const recent = readText(path.join(dir, '_近期.md'))
  // 4. 两份各占一半预算，静态优先
  const staticText = fitText(sectionZero, Math.floor(budget * 0.55))
  const dynamicText = fitText(recent, Math.floor(budget * 0.45))
  return {
    staticText: staticText ? `【本场景记得的事】\n${staticText}` : '',
    dynamicText: dynamicText ? `【这个场景最近在做什么】\n${dynamicText}` : '',
  }
}

/**
 * 当前工位卡：这工位负责什么 + 常用命令 + 手上的事。
 * 字数由壳控好（6 行内），这里只兜个上限，防止手改状态文件把正文挤没。
 * @param {{card: string}|null} [active]
 * @returns {string}
 */
export function composeSceneCard(active, config) {
  // 卡片只给「承担全工位」的 preset 用：别的 preset 没有工位概念，塞一张卡只会误导
  const act = active !== undefined ? active : (config && config.followActiveScene ? readActiveScene() : null)
  if (!act || !act.card) return ''
  return fitText(act.card.trim(), 400)
}

/**
 * 在挂载本行的场景 scope 里注册记忆段。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{memoryRoot: string, sceneDir: string, budget?: number}} config
 */
export function apply(ctx, config) {
  // 1. 每次组装都重读文件（改了记忆下一轮生效）；
  //    内容没变就沿用同一个字符串引用，不白白打断 prompt 缓存
  let lastStatic = ''
  let lastDynamic = ''
  const compute = () => {
    const composed = composeMemories(config)
    if (composed.staticText !== lastStatic) lastStatic = composed.staticText
    if (composed.dynamicText !== lastDynamic) lastDynamic = composed.dynamicText
    return { staticText: lastStatic, dynamicText: lastDynamic }
  }
  // 2. §〇 进 section（稳定前缀）
  ctx.effect(() => ctx.systemPrompt.section({
    name: WORKBENCH_MEMORY_SECTION,
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 1,
    text: () => compute().staticText,
  }), 'workbench-memory.section()')
  // 3. _近期.md 进 context（动态快照）
  //    ⚠ order 必填（2026-11-26）：0.2.2 的 systemPrompt.context 要 order 是有限数字，
  //    漏了会让整行 mount 失败 —— 表现就是 preset 列表里所有场景都标「加载失败」。
  //    排在人马座前缀之后（+2）而不是随便给 0：动态段要压在静态段后面，不抢人格的位置。
  ctx.effect(() => ctx.systemPrompt.context({
    name: WORKBENCH_MEMORY_SECTION,
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 2,
    text: () => compute().dynamicText,
  }), 'workbench-memory.context()')
  // 4. 当前工位卡进 context（+3）：会话从头到尾是同一条，靠这一条告诉模型「现在在哪张桌子」。
  //    和 §〇 分开注册：换工位时两张卡都换，但一张失败不影响另一张。
  ctx.effect(() => ctx.systemPrompt.context({
    name: WORKBENCH_SCENE_CARD,
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 3,
    text: () => composeSceneCard(undefined, config),
  }), 'workbench-memory.card()')
}

/**
 * 自检用：打印本场景会注入什么，不注册。
 * @param {{memoryRoot: string, sceneDir: string, budget?: number}} config
 */
export function preview(config) {
  const { staticText, dynamicText } = composeMemories(config)
  const card = composeSceneCard(undefined, config)
  return {
    staticText,
    dynamicText,
    工位卡: card,
    静态字数: staticText.length,
    动态字数: dynamicText.length,
    卡片字数: card.length,
    合计字节: Buffer.byteLength(staticText + dynamicText + card, 'utf8'),
  }
}
