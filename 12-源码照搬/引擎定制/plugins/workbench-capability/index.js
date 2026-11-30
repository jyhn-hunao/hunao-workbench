/**
 * 能力清单导出（引擎侧的「一份真源」）。
 *
 * 契约见 `doc/引擎与外壳能力契约.md`：一个场景能做什么，只在引擎里说一次。
 * 本行把 `agentPresets` 的两份读数合起来导出成 JSON：
 *
 *   remoteExportList()        → 场景的 id / 名 / 说明 / 是否默认 / 是否坏了
 *   compositionInventory()    → 该场景的组合行（挂的是哪个包、是否启用）
 *
 * 包名到人话的映射**放在这里**，不放在壳里：加一个新工具包只改这张表一行，
 * 壳永远不用跟着改。反过来放壳里，等于把刚拆掉的双源又装回去一份。
 *
 * 映射不认识的模块不会被悄悄吞掉，而是进 `未识别`——面板能显示
 * 「这个场景有一样东西我们还没给它起名」，比假装没有更有用。
 * @module @workbench/dsh-workbench-capability
 */

import fs from 'node:fs'
import path from 'node:path'

export const name = 'workbench-capability'

/** The preset roster this row reads. */
export const inject = ['agentPresets']

/** 组合里的模块 → 人话。没收录的会出现在 `未识别` 里。 */
const CAPABILITIES = {
  // 文件
  '@deepseek-ai/dsh-tool-fs': { 名: '读文件 / 写文件 / 改文件', 分类: '文件' },
  '@deepseek-ai/dsh-tool-fs-search': { 名: '按名找文件 / 按内容搜', 分类: '文件' },
  '@deepseek-ai/dsh-tool-str-replace-editor': { 名: '精确替换文本', 分类: '文件' },
  '@deepseek-ai/dsh-tool-working-directory': { 名: '看当前工作目录', 分类: '文件' },
  // 命令
  '@deepseek-ai/dsh-tool-bash': { 名: '跑命令（bash）', 分类: '命令' },
  '@deepseek-ai/dsh-tool-pwsh': { 名: '跑命令（PowerShell）', 分类: '命令' },
  '@deepseek-ai/dsh-tool-bash-persistent': { 名: '常驻 bash 会话', 分类: '命令' },
  '@deepseek-ai/dsh-tool-pwsh-persistent': { 名: '常驻 PowerShell 会话', 分类: '命令' },
  '@deepseek-ai/dsh-tool-jobs': { 名: '后台任务：起 / 看 / 停 / 等', 分类: '命令' },
  // 技能
  '@deepseek-ai/dsh-skill-filesystem': { 名: '技能目录（读 SKILL.md）', 分类: '技能' },
  '@deepseek-ai/dsh-tool-skill': { 名: '按技能办事', 分类: '技能' },
  '@deepseek-ai/dsh-skill-workspace-dependencies': { 名: '装工作区依赖', 分类: '技能' },
  // 交互
  '@deepseek-ai/dsh-tool-ask-user': { 名: '反问用户', 分类: '交互' },
  '@deepseek-ai/dsh-tool-todo': { 名: '列待办清单', 分类: '任务' },
  '@deepseek-ai/dsh-tool-goal': { 名: '定目标 / 推进目标', 分类: '任务' },
  '@deepseek-ai/dsh-command-goal': { 名: '目标命令', 分类: '任务' },
  '@deepseek-ai/dsh-tool-schedule': { 名: '排定时任务', 分类: '任务' },
  '@deepseek-ai/dsh-plan-mode': { 名: '计划模式（先出方案再动手）', 分类: '任务' },
  // 编排（只有大脑该有）
  '@deepseek-ai/dsh-tool-subagent': { 名: '派活给子 agent', 分类: '编排' },
  '@deepseek-ai/dsh-tool-subagent-control': { 名: '管子 agent：发消息 / 中断 / 等', 分类: '编排' },
  '@deepseek-ai/dsh-tool-agent-team': { 名: '团队任务板', 分类: '编排' },
  '@deepseek-ai/dsh-tool-workflow': { 名: '跑工作流', 分类: '编排' },
  '@deepseek-ai/dsh-tool-cordis': { 名: '在运行时挂插件', 分类: '编排' },
  // 产出
  '@deepseek-ai/dsh-tool-present': { 名: '交付文件给用户', 分类: '产出' },
  '@deepseek-ai/dsh-tool-office': { 名: '读写 Office 文档', 分类: '产出' },
  '@deepseek-ai/dsh-tool-web': { 名: '上网查 / 抓网页', 分类: '产出' },
  // 上下文与压缩
  '@deepseek-ai/dsh-agent-instructions': { 名: '读 AGENTS.md 等指令', 分类: '上下文' },
  '@deepseek-ai/dsh-time-context': { 名: '当前时间', 分类: '上下文' },
  '@deepseek-ai/dsh-compaction-basic': { 名: '长对话自动压缩', 分类: '上下文' },
  '@deepseek-ai/dsh-command-compact': { 名: '手动压缩对话', 分类: '上下文' },
  '@deepseek-ai/dsh-compaction-tool-result-pruner': { 名: '裁掉旧工具输出', 分类: '上下文' },
  '@deepseek-ai/dsh-call-timeout-policy': { 名: '调用超时策略', 分类: '上下文' },
  // 执行器
  '@deepseek-ai/dsh-tool-executor-native': { 名: '原生工具执行器', 分类: '执行' },
  '@deepseek-ai/dsh-tool-executor-ptc': { 名: 'PTC 工具执行器', 分类: '执行' },
  // 工作台自己
  '@workbench/dsh-workbench-memory': { 名: '本场景记忆（§〇 + 近期）', 分类: '工作台' },
  '@workbench/dsh-workbench-tool-policy': { 名: '收掉全局编排工具', 分类: '工作台' },
  '@workbench/dsh-workbench-persona': { 名: '人格卡', 分类: '工作台' },
}

/** 判「这行是不是工具类」，用来决定未识别的要不要报出来。 */
function isToolModule(moduleName) {
  return /dsh-tool-|dsh-skill-|dsh-command-/.test(moduleName)
}

/**
 * 把 roster 与组合清单拼成导出文档。
 * @param {{presets: Array<{id: string, name?: string, description?: string, isDefault: boolean, broken?: string}>}} roster
 * @param {Array<{id: string, rows: Array<{entryId: string | null, moduleName: string, enabled: boolean | 'conditional', condition?: string}>}>} inventory
 * @param {string} engineVersion
 * @param {string[]} [scenes] 工作台场景白名单；给了就只导出这些，其余记进 `其他预设`
 */
export function buildDocument(roster, inventory, engineVersion, scenes) {
  // 1. 「哪些算工作台场景」由引擎说，不由壳猜：白名单为空时全导出
  const allowed = Array.isArray(scenes) && scenes.length > 0 ? new Set(scenes) : null
  const mine = roster.presets.filter((row) => (allowed === null ? true : allowed.has(row.id)))
  const others = roster.presets.filter((row) => (allowed === null ? false : !allowed.has(row.id)))
  const describeScene = (row) => {
    const composed = inventory.find((item) => item.id === row.id)
    const rows = (composed?.rows ?? []).filter((item) => item.enabled !== false)
    const caps = []
    const unknown = []
    const seen = new Set()
    for (const item of rows) {
      const cap = CAPABILITIES[item.moduleName]
      if (!cap) {
        if (isToolModule(item.moduleName)) unknown.push(item.moduleName)
        continue
      }
      // 2. 同一个包挂两次（比如 subagent / subagent_fork）按 entryId 区分，名字不重复
      const key = `${item.entryId ?? ''}|${item.moduleName}`
      if (seen.has(key)) continue
      seen.add(key)
      caps.push({
        名: cap.名,
        来源: item.moduleName,
        分类: cap.分类,
        ...(item.entryId ? { 入口: item.entryId } : {}),
        ...(item.enabled === 'conditional' ? { 条件: item.condition ?? '' } : {}),
      })
    }
    return {
      id: row.id,
      名称: row.name ?? row.id,
      说明: row.description ?? '',
      是默认: row.isDefault,
      可派活: rows.some((item) => item.moduleName === '@deepseek-ai/dsh-tool-subagent'),
      能力: caps,
      ...(unknown.length > 0 ? { 未识别: unknown } : {}),
      ...(row.broken ? { 坏了: row.broken } : {}),
    }
  }
  const exported = mine.map(describeScene)
  return {
    生成于: new Date().toISOString(),
    引擎版本: engineVersion,
    默认场景: exported.find((scene) => scene.是默认)?.id ?? '',
    场景数: exported.length,
    场景: exported,
    // 3. 被白名单排除的上游预设留个名，便于对账，不静默
    ...(others.length > 0 ? { 其他预设: others.map((row) => row.id) } : {}),
  }
}

/**
 * 挂载：延迟导出一次，再按间隔兜底刷新。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{out: string, delay?: number, every?: number}} config
 */
export function apply(ctx, config) {
  const out = String(config?.out ?? '')
  // 1. 没配路径就不干活，明确说出来，别静默
  if (!out) {
    ctx.logger?.warn?.('workbench-capability: 没配 out，能力清单不会导出')
    return
  }
  let busy = false
  const writeOnce = async () => {
    if (busy) return
    busy = true
    try {
      // 2. 两份读数：场景身份 + 组合行
      const roster = await ctx.agentPresets.remoteExportList()
      const inventory = await ctx.agentPresets.compositionInventory()
      const doc = buildDocument(roster, inventory, String(config?.engineVersion ?? ''), config?.scenes)
      fs.mkdirSync(path.dirname(out), { recursive: true })
      fs.writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
      ctx.logger?.info?.(`workbench-capability: 导出 ${doc.场景数} 个场景 → ${out}`)
    } catch (error) {
      // 3. 导出失败不拖垮启动，但要留痕
      ctx.logger?.warn?.(`workbench-capability: 导出失败 ${error?.message ?? error}`)
    } finally {
      busy = false
    }
  }
  // 4. 等 preset 注册完再写一次；unref 让定时器不挡进程退出
  const first = setTimeout(writeOnce, Number(config?.delay ?? 2000))
  first.unref?.()
  const every = setInterval(writeOnce, Number(config?.every ?? 600_000))
  every.unref?.()
  ctx.effect(() => () => {
    clearTimeout(first)
    clearInterval(every)
  }, 'workbench-capability.timers()')
}
