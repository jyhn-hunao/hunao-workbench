/**
 * 工作台工具闸门（手不能替大脑做主）。
 *
 * 脑子派活、手干活，是工作台四层里的「大脑 / 手」。DSH 的 `dsh-base` 把
 * `subagent` / `team_task_*` 挂在全局层，任何场景都看得见——等于每只手
 * 都能自己再派一只手，大脑就管不住全局了。
 *
 * 本行在**场景 scope** 内收掉这些工具：`ctx.tools.restrict()` 只在 agent
 * preset 的 scope 里可用（全局调用会被拒，因为那会遮掉所有 agent）。
 * 于是「谁能派活」从一条写在人格提示词里的纪律，变成代码里的掩码。
 *
 * 掩码是交集而不是替换：别的行再 allow 也解不开 deny，dispose 时整体解除。
 * @module @workbench/dsh-workbench-tool-policy
 */

export const name = 'workbench-tool-policy'

/** Only the tool registry this row masks. */
export const inject = ['tools']

/**
 * @typedef {object} Config
 * @property {string[]} [allow] 保留可见的工具名；**不能是空数组**（见下）。
 * @property {string[]} [deny]  移除可见的工具名；收派活工具用这个。
 */

/**
 * Mask the tool list for the mounting preset's scope.
 * @param {import('@deepseek-ai/cordis').Context} ctx 场景 scope 上下文。
 * @param {Config} config 掩码；两个都不给时本行什么都不做。
 */
export function apply(ctx, config) {
  // 1. 区分「没给」和「给了名单」：前者是本行不限制
  const hasAllow = Array.isArray(config?.allow)
  const hasDeny = Array.isArray(config?.deny)
  if (!hasAllow && !hasDeny) return
  // 2. 空 allow 必须硬拒。2026-11-26 实测：core/tools 的 view() 里 agent 看到的
  //    inherited（global + preset 祖先层）都要过 layers.every(layer.admits(name))，
  //    而 admits() 对空 allow 恒 false ⇒ 连 preset 自己注册的 pwsh / fs / todo 一起封。
  //    结果模型是「0 工具」，DeepSeek 会把工具调用写成原文
  //    （<|DSML|invoke name="bash">…）直接漏进用户正文——这条配置真实上线过。
  //    所以这里 fail loud：要收派活工具只能写 deny 名单，别再退回空白名单。
  if (hasAllow && config.allow.length === 0) {
    throw new Error('[workbench-tool-policy] allow 不能是空数组：它会把本场景自己注册的工具一起封掉，模型会退化成把 tool call 写成原文。要收派活工具请用 deny 名单。')
  }
  // 3. 合成引擎认的 filter（空 deny 合法，等于不挡）
  const filter = {
    ...hasAllow ? { allow: config.allow } : {},
    ...hasDeny ? { deny: config.deny } : {},
  }
  // 4. 挂到 scope 上，effect 负责在场景卸载时解除
  ctx.effect(() => ctx.tools.restrict(filter), 'workbench-tool-policy.restrict()')
}
