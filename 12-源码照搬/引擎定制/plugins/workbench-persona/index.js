/**
 * 工作台人格卡（动态真源）。
 *
 * 人格卡的真源是工作台的设置文件 `外壳/data/pet/设置.json` 的 `persona`。
 * 本行把它渲染成 `deployment:persona-prefix` 段，注册进**场景 scope**：
 * 只有挂了这一行的场景（大脑）有这套人格，其它场景挂不上——
 * 「性格唯一真源」从文本纪律变成机制。
 *
 * 文本用**函数**形式注册：每次 prompt 组装都重读设置文件，
 * 界面上改了人格卡，下一轮即生效，不用重启引擎。
 * @module @workbench/dsh-workbench-persona
 */

import fs from 'node:fs'

export const name = 'workbench-persona'

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt']

/**
 * 默认段名。**故意不用** `deployment:persona-prefix`：
 * 那个名字被 `dsh-system-prompt` 自己在全局占着，同名注册会撞车。
 * 人格是整台工作台的同一只鱼，所以挂在全局层、用独立段名，
 * 再让 patch 把 `dsh-system-prompt` 的通用 personaPrefix 清空。
 */
const DEFAULT_SECTION = 'workbench:persona'

/** 人格卡字段的渲染顺序与标签；顺序固定，改顺序就是改人格。 */
const FIELDS = [
  ['identity', '我是谁'],
  ['personality', '性格'],
  ['speech', '说话'],
  ['reactions', '遇到消息先怎么接'],
  ['counterExamples', '不要这样回'],
  ['care', '我在意什么'],
  ['never', '我绝不会'],
]

/** 主动度英文值 → 模型能直接照做的人话。 */
const PROACTIVE_TEXT = {
  low: '少吭声 —— 只答不说，没被问就不主动开口',
  normal: '正常聊天 —— 接得住话题，聊得起来时会顺着说、带个话头，不冷场也不硬找话',
  high: '会主动找你 —— 想到就说，主动关心和延伸话题，仍受免打扰约束',
}

/**
 * 读一次设置文件；失败返回 null。
 * @param {string} file
 * @returns {Record<string, unknown> | null}
 */
function readSettings(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * 把结构化人格卡渲染成一段散文。
 * @param {Record<string, unknown>} persona 设置文件里的 `persona`。
 * @returns {string} 渲染结果；没有任何字段有字时返回空串。
 */
export function renderPersona(persona) {
  const out = []
  for (const [key, label] of FIELDS) {
    const value = String(persona?.[key] ?? '').trim()
    if (value) out.push(`【${label}】${value}`)
  }
  const proactive = String(persona?.proactive ?? '').trim()
  if (proactive) out.push(`【主动度】${PROACTIVE_TEXT[proactive] ?? proactive}`)
  return out.join('\n')
}

/**
 * 在挂载本行的层里注册人格段。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{settingsPath: string, sceneName?: string, fallbackPrefix?: string, complete?: boolean, sectionName?: string}} config
 */
export function apply(ctx, config) {
  /** 上一份读成功的人格，文件暂时读坏时用它兜着。 */
  let lastGood = ''
  // 1. 每次组装都重读设置文件：改人格下一轮就生效
  const text = () => {
    const settings = readSettings(config?.settingsPath ?? '')
    const persona = settings && typeof settings.persona === 'object' && settings.persona !== null
      ? settings.persona
      : null
    // 2. 卡上的场景名对不上，说明这份设置不属于本场景，别装别人的人格
    if (persona) {
      const namedScene = String(persona.name ?? '').trim()
      if (!config?.sceneName || !namedScene || namedScene === config.sceneName) {
        const rendered = renderPersona(persona)
        if (rendered) {
          lastGood = rendered
          return rendered
        }
      }
    }
    // 3. 读不到就退回上一份好卡，再退回静态兜底
    return lastGood || String(config?.fallbackPrefix ?? '')
  }
  // 4. 段名可配：全局用默认独立名，preset 想顶掉别人时可以指名 deployment:persona-prefix
  const sectionName = String(config?.sectionName ?? DEFAULT_SECTION)
  ctx.effect(() => ctx.systemPrompt.section({
    name: sectionName,
    // 紧跟系统人格段之后：人格先立住，再谈别的
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 1,
    text,
    ...(config?.complete ? { complete: true } : {}),
  }), 'workbench-persona.section()')
}

/**
 * 自检用：按给定设置文件预览渲染结果，不注册任何东西。
 * @param {string} settingsPath
 */
export function preview(settingsPath) {
  const settings = readSettings(settingsPath)
  const persona = settings && typeof settings.persona === 'object' && settings.persona !== null
    ? settings.persona
    : {}
  const rendered = renderPersona(persona)
  return { text: rendered, chars: rendered.length, bytes: Buffer.byteLength(rendered, 'utf8') }
}
