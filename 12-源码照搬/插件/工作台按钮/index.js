// 工作台按钮 —— DSH 引擎插件（2026-11-30）
//
// 定位：把 8 个场景右侧工具条（rail）上的按钮，做成 DSH 能直接调用的工具。
//   · 配置类按钮（scene-cfg:*）走 外壳\scene-config.js 的白名单读写；
//   · 「能力」走 外壳\scene-capability.js；
//   · 人格 / 形象 / 表达 / 关系 / 边界 / QQ / 微信 / 控制台 / 派发 / 自动维护走各自已有数据面或 CLI；
//   · 不新增第二份配置真源，不猜密钥，不绕过用户明确点头。
//
// 工具面：
//   workbench_rail_map       按钮 → 工具覆盖审计（先看有没有漏）
//   workbench_scene          scene-cfg:* 设置项 + 能力 / 找场景
//   workbench_life           生活设置 / 生活节奏
//   workbench_pet            人格 / 形象 / 派发
//   workbench_social         表达 / 关系 / 边界 / 出站顺序 / QQ / 微信 / 控制台
//   workbench_ops            派发巡检 / 看门狗 / 自动维护
//   workbench_conversation   新对话（危险：会换掉所有场景的 AI 面板）
//
// 失败口径：模块缺失 / 文件读不动 / 参数不合法 / 需要确认 → ok:false + error，不伪造成功。

import { railMap, sceneConfig, sceneAbility, lifeAction, petAction, socialAction, opsAction, conversationAction } from './lib.js'

export const name = 'workbench-rail'
export const inject = ['tools']

function brief(text, max) {
  const s = String(text == null ? '' : text).replace(/\r/g, '').trim()
  return s.length > max ? s.slice(0, max) + '…' : s
}

function fmtMap(v) {
  if (!v || v.ok === false) return '读不到按钮清单：' + ((v && v.error) || '未知')
  const lines = ['按钮覆盖：' + v.covered + ' / ' + v.total]
  for (const s of (v.scenes || [])) {
    lines.push('', '【' + s.scene + ' · ' + (s.name || '') + '】' + s.covered + '/' + s.total + '（面板 ' + s.panel + '）')
    for (const b of s.buttons) {
      lines.push('- ' + b.label + '：' + (b.tool || '✗ 没工具（' + b.open + '）'))
    }
  }
  if ((v.gaps || []).length) lines.push('', '缺口：', ...v.gaps.map((g) => '· ' + g))
  else lines.push('', '没有缺口。')
  return lines.join('\n')
}

function fmtJson(v) {
  if (v && v.ok === false) return '没成：' + (v.error || '未知原因') + (v.needConfirm ? '（需要 confirm=true，且用户已明确点头）' : '')
  return JSON.stringify(v, null, 2).slice(0, 20000)
}

function fmtRails(v) {
  if (!v || v.ok === false) return fmtJson(v)
  if (v.action === 'list' || v.scene) return fmtJson(v)
  return fmtJson(v)
}

function toolDefs() {
  const out = []

  out.push({
    name: 'workbench_rail_map',
    description:
      '盘点所有场景右侧工具条（rail）按钮，列出每个按钮对应的 DSH 工具，并报缺口。'
      + '\n先跑这个确认「这个按钮有没有工具」；scene 可选 code-dev / console / life / memory / pc-cleanup / pet / self-review / social。'
      + '\n只读，不打开弹窗、不改任何配置。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        scene: { type: 'string', description: '可选：只查一个场景 id；不传查全部场景' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtMap(value) }],
    },
    execute: async (args) => {
      try { return railMap(args || {}) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
    },
  })

  out.push({
    name: 'workbench_scene',
    description:
      '场景设置与「能力」：覆盖所有 scene-cfg:* 按钮（端口 / 控制台工具策略与维护 / 记忆自动维护与自动换 / 电脑清理口径 / 自我复盘目录 / 人格定时与劲儿 / 社交安全闸门）。'
      + '\naction=list 列一个场景的设置卡；get 读一项（字段 / 当前值 / 类型）；save 只写白名单字段，危险项（端口 / 自动维护 / 自动换 / 安全闸门）必须 confirm=true。'
      + '\naction=ability 读场景能力地图；action=find 用一句原话找该去哪个场景。'
      + '\n弹窗专属项不在这里硬写：life 生活设置 / lifeRhythm 走 workbench_life，persona 走 workbench_pet，社交通道走 workbench_social。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'save', 'ability', 'find'], description: 'list / get / save / ability / find' },
        scene: {
          type: 'string',
          description: '场景 id：code-dev / console / life / memory / pc-cleanup / pet / self-review / social',
          enum: ['code-dev', 'console', 'life', 'memory', 'pc-cleanup', 'pet', 'self-review', 'social'],
        },
        key: { type: 'string', description: '设置项 key（先 action=list 看）：ports / tools / auto / lifeRhythm / lifeCfg / rotate / scan / timers / energy / safety / lib' },
        patch: { type: 'object', additionalProperties: true, description: '要写的字段；只认该项字段表里的点号路径，如 {"ports.dsh":3083} / {"energy":40}' },
        query: { type: 'string', description: 'action=find 时的原话，如「帮我清理下C盘」' },
        confirm: { type: 'boolean', description: '危险项必须显式 true；缺省或 false 直接拒绝' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtRails(value) }],
    },
    execute: async (args) => {
      try {
        const a = args || {}
        if (a.action === 'ability' || a.action === 'find') return sceneAbility(a.action, a)
        return sceneConfig(a.action, a)
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) }
      }
    },
  })

  out.push({
    name: 'workbench_life',
    description:
      '生活场景的两个设置按钮：'
      + '\n· action=get / save 对应「生活」按钮（生活设置：刷什么 / 发什么 / 额度 / 发布开关）；'
      + '\n· action=rhythm_get / rhythm_save 对应「节奏」按钮（刷的时段与劲儿 / 评论额度 / 喊你频次）。'
      + '\n写入是白名单 + 深合并，未知字段丢弃；不改内容账本、不触发刷内容。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['get', 'save', 'rhythm_get', 'rhythm_save', 'account'], description: 'get / save / rhythm_get / rhythm_save / account' },
        patch: {
          type: 'object',
          additionalProperties: true,
          description: 'save 认 content / publish / rhythm；rhythm_save 只认 rhythm。字段例：{"content":{"dailyMax":2}} / {"rhythm":{"browse":{"minEnergy":25}}}',
        },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtJson(value) }],
    },
    execute: async (args) => {
      try { return lifeAction((args || {}).action, args || {}) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
    },
  })

  out.push({
    name: 'workbench_pet',
    description:
      '人格场景的设置 / 形象 / 派发按钮：'
      + '\n· settings_get / settings_set 对应「人格」（persona / body / socialEcho / tools / routes / approval / channels / memory / quiet / speak / log）；'
      + '\n· appearance_get / appearance_set 对应「形象」（display / size / sizePercent / position / fixedEnabled / font / physics / 多宠等基础字段）；'
      + '\n· body_move / body_throw / body_pose 对应「身体动作」：body_move（patch {x,y,mode,duration?}，x/y 是宠物中心归一化 0~1，mode=instant|spring|line，line 另需 duration 毫秒）、body_throw（patch {angle?,power?}）、body_pose（无参，读当前位置/朝向）；'
      + '\n· body_status 读本体状态（在线 / 睡着 / 当前动作 / 工作状态 / 位置区域 + 一行 line）；要判断「身体开没开」先问它，不要拿截图代替；body_environment 读当前城市与天气（patch {fresh?}，fresh=true 跳过缓存强制重查；天气查不到时字段为空，不编数值）；body_sleep / body_wake 直接睡下 / 叫醒；'
      + '\n· body_anim / body_playback 对应「点播与回执」：body_anim（patch {name,wait?,waitMs?}，wait=true 时等播完）、body_playback（patch {playbackId,waitMs?}）；'
      + '\n· body_lock / body_unlock / body_say / body_bubble_clear 对应「安静与说话」：body_lock（patch {ttl} 毫秒，拿占用锁）、body_unlock（patch {lockId}）、body_say（patch {text,duration?,anim?,speak?}）、body_bubble_clear（无参）；'
      + '\n· dispatch_list 对应「派发」列表；dispatch_approve / dispatch_ignore 要 confirm=true 且用户已明确点头。'
      + '\n保存人格 / 形象只落盘并尽力同步 dsh-pet；「重启桌面身体」仍由界面保存或用户明确要求触发。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['settings_get', 'settings_set', 'appearance_get', 'appearance_set', 'body_status', 'body_environment', 'body_sleep', 'body_wake', 'body_move', 'body_throw', 'body_pose', 'body_anim', 'body_playback', 'body_lock', 'body_unlock', 'body_say', 'body_bubble_clear', 'persona_sync', 'dispatch_list', 'dispatch_approve', 'dispatch_ignore'],
          description: 'settings_get / settings_set / appearance_get / appearance_set / body_* / persona_sync / dispatch_*',
        },
        patch: { type: 'object', additionalProperties: true, description: 'settings_set / appearance_set 的字段对象' },
        id: { type: 'string', description: 'dispatch_approve / dispatch_ignore 的待批准 id' },
        confirm: { type: 'boolean', description: '批准 / 忽略派发必须显式 true' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtJson(value) }],
    },
    execute: async (args) => {
      try { return petAction((args || {}).action, args || {}) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
    },
  })

  out.push({
    name: 'workbench_social',
    description:
      '社交场景 / 人格场景的社交设置按钮：'
      + '\n· order_get / order_set / order_probe 对应「出站」：主动出消息走微信 → QQ → 飞书 → 其它；'
      + '\n· qq_get / qq_autoload_set / qq_routes_get / qq_routes_add / qq_routes_remove / qq_routes_ensure 对应「QQ」：接哪个号 + 会话路由；'
      + '\n· qq_reply_get / qq_reply_set 对应「群聊」：群旁听、随机接话、语音、表情包；'
      + '\n· wechat_get / wechat_set 对应「微信」：鲸鲸设置；'
      + '\n· outbound_get / outbound_set / outbound_status / outbound_audit 对应「边界」：安全闸门；关总开关或切 shadow 要 confirm=true；'
      + '\n· reply_get / reply_set 对应「表达」：跨通道回复风格；'
      + '\n· relation_get / relation_set / emotion_set / emotion_reset 对应「关系」；'
      + '\n· archive_status / archive_settings / archive_set / archive_sync 对应「档案」的设置与同步（批量查询仍用已有 chat_* 工具）；'
      + '\n· console_status 对应「控制台」：只返回地址 / 运行状态，不把控制台密码放进对话。'
      + '\n· sticker_list / sticker_status / sticker_pick / sticker_generate 对应「表情包」：公共图库，所有通道通用；'
      + '  list 列图库（图名 / 描述 / 来源）；status 看总数与分类；pick 按名称或情境选一张（只返回文件路径）；'
      + '  generate 有千问 Key 时现画一套落 data\\stickers，没 Key 或 mode=pool 时从图库挑；'
      + '\n· overview 是以上配置的只读摘要。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['overview', 'order_get', 'order_set', 'order_probe', 'outbound_get', 'outbound_set', 'outbound_status', 'outbound_audit', 'reply_get', 'reply_set', 'relation_get', 'relation_set', 'emotion_set', 'emotion_reset', 'qq_get', 'qq_autoload_set', 'qq_routes_get', 'qq_routes_add', 'qq_routes_remove', 'qq_routes_ensure', 'qq_reply_get', 'qq_reply_set', 'wechat_get', 'wechat_set', 'archive_status', 'archive_settings', 'archive_set', 'archive_sync', 'console_status', 'sticker_list', 'sticker_status', 'sticker_pick', 'sticker_generate'],
          description: '见工具描述里的按钮映射',
        },
        patch: { type: 'object', additionalProperties: true, description: '各 set 动作的字段对象；qq_autoload_set 用 {mode,uin,probe}' },
        confirm: { type: 'boolean', description: '关闭安全闸门 / 关闭 QQ 自动接入等危险动作必须 true' },
        label: { type: 'string', description: '表情包：情绪词或图名（sticker_pick / sticker_generate 用）' },
        situation: { type: 'string', description: '表情包：当前情境一句话，sticker_pick 拿它做语义匹配' },
        category: { type: 'string', description: '表情包：生成图落哪个分类（默认「工作台」）' },
        mode: { type: 'string', enum: ['generate', 'pool'], description: '表情包：generate=有 Key 时现画；pool=不从生成、只从图库挑（没 Key 时自动退成 pool）' },
        count: { type: 'number', description: '表情包：生成或挑图张数（1-8）' },
        prompt: { type: 'string', description: '表情包：自定义生图提示词（不传走固定模板）' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtJson(value) }],
    },
    execute: async (args) => {
      try { return await socialAction((args || {}).action, args || {}) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
    },
  })

  out.push({
    name: 'workbench_ops',
    description:
      '右侧「派发」与「维护」按钮：'
      + '\n· dispatch_list / dispatch_approve / dispatch_ignore 对应派发巡检的待批准队列；批准 / 忽略要 confirm=true；'
      + '\n· watch 看超时 / 干完未回执；'
      + '\n· maintenance_status 看自动维护开关与上次 / 下次；maintenance_run 跑 tidy 或 inspect，要 confirm=true。'
      + '\n设置阈值请用 workbench_scene 的 console:auto / memory:auto。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['dispatch_list', 'dispatch_approve', 'dispatch_ignore', 'watch', 'maintenance_status', 'maintenance_run'], description: '见工具描述' },
        id: { type: 'string', description: '待批准 id（dispatch_list 返回）' },
        what: { type: 'string', enum: ['tidy', 'inspect'], description: 'maintenance_run 跑哪项' },
        confirm: { type: 'boolean', description: '批准 / 忽略派发、跑维护必须显式 true' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtJson(value) }],
    },
    execute: async (args) => {
      try { return opsAction((args || {}).action, args || {}) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
    },
  })

  out.push({
    name: 'workbench_conversation',
    description:
      '所有场景右侧第一枚「新对话」按钮：'
      + '\n· info 只看当前主会话与各场景绑定；'
      + '\n· new 新建一条主会话并原子换绑所有场景（旧对话保留）。会中断当前面板的对话定位，必须由用户明确说「新建对话 / 开新会话」且 confirm=true。'
      + '\n换绑完成后界面下一次切换 / 刷新整壳才显示新会话。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['info', 'new'], description: 'info / new' },
        title: { type: 'string', description: '新会话标题；不传按「胡闹的大肥鱼-对话-MMDD-HHMM」生成' },
        confirm: { type: 'boolean', description: 'new 必须显式 true，且用户已明确要求新建' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: fmtJson(value) }],
    },
    execute: async (args) => {
      try { return await conversationAction((args || {}).action, args || {}) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
    },
  })

  return out
}

export function apply(ctx) {
  try {
    const tools = typeof ctx.get === 'function' ? ctx.get('tools') : ctx.tools
    if (!tools || typeof tools.register !== 'function') throw new Error('tools service 不可用')
    const defs = toolDefs()
    for (const def of defs) {
      try {
        const dispose = tools.register(def)
        if (typeof dispose === 'function' && typeof ctx.effect === 'function') {
          ctx.effect(() => dispose, 'workbench-rail: ' + def.name)
        }
      } catch (e) {
        try { ctx.logger.warn('[workbench-rail] 注册 ' + def.name + ' 失败：' + String((e && e.message) || e)) } catch { /* logger 不可用 */ }
      }
    }
    try { ctx.logger.info('[workbench-rail] 已注册 ' + defs.length + ' 个工作台按钮工具') } catch { /* logger 不可用 */ }
  } catch (e) {
    try { ctx.logger.warn('[workbench-rail] 初始化失败：' + String((e && e.message) || e)) } catch { /* logger 不可用 */ }
  }
}
