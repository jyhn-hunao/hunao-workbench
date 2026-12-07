// 技能进化：纯函数（帮助文本 / 轨迹摘要 / 回测打分 / 状态推导）。无 IO、无全局状态。

const RUN_STALE_MS = 45 * 60 * 1000

function trajSummary(t) {
  return {
    id: t.id, sessionId: t.sessionId, sessionTitle: t.sessionTitle, workspace: t.workspace,
    startedAt: t.startedAt, endedAt: t.endedAt, stats: t.stats, score: t.score, signals: t.signals,
    annotationCount: t.annotationCount, suggestionIds: t.suggestionIds, caseIds: t.caseIds,
    reviewId: t.reviewId, outcome: t.outcome, pinned: !!t.pinned, createdAt: t.createdAt,
    reviewSummary: t.reviewSummary,
  }
}

// 10. 回测：起 / 进 / 完；打分口径与面板一致
function caseWeight(checks) { return checks.reduce((s, c) => s + (c.must ? 2 : 1), 0) }
function caseScore(entry, checksMap) {
  const w = caseWeight(entry.checks)
  const got = entry.checks.reduce((s, c) => s + (checksMap.get(c.id) ? (c.must ? 2 : 1) : 0), 0)
  const verdict = entry.checks.every((c) => !c.must || checksMap.get(c.id)) ? 'pass' : 'fail'
  return { score: w ? got / w : 0, verdict }
}
function runScore(results) {
  const usable = results.filter((r) => Number.isFinite(r.score))
  const errors = results.filter((r) => r.verdict === 'error').length
  if (!usable.length) return errors ? { errors } : {}
  return {
    passRate: usable.filter((r) => r.verdict === 'pass').length / usable.length,
    score: usable.reduce((s, r) => s + r.score, 0) / usable.length,
    ...(errors ? { errors } : {}),
  }
}
function staleRun(run, now = Date.now()) {
  if (run.status === 'running' && Date.parse(run.startedAt) < now - RUN_STALE_MS) {
    return { ...run, status: 'interrupted', finishedAt: run.finishedAt || new Date().toISOString(), error: run.error || '回测超过 45 分钟没结束；重跑一次' }
  }
  return run
}
function caseSignature(cases) {
  return JSON.stringify([...cases].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((c) => [c.id, c.skillName, c.title, c.prompt, c.context || '', c.enabled, c.requiresVision === true, c.checks.map((k) => [k.id, k.text, k.must])]))
}

function staleTraj(t, now) {
  if (t.expiresAt && Date.parse(t.expiresAt) <= now) return 'expired'
  return t.reviewed ? 'reviewed' : 'open'
}

function parseModel(raw) {
  const s = String(raw || '')
  const i = s.indexOf('/')
  if (i < 0) return { provider: 'unknown', model: s }
  return { provider: s.slice(0, i), model: s.slice(i + 1) }
}

function inputsScore(given, computed) { return Number.isFinite(given) ? Math.min(1, Math.max(0, Number(given))) : computed }

function usage(DATA) {
  return [
    'skill-evolution.mjs —— 技能管理与自进化（记录轨迹 / 建议 / 草稿 / 回测 / 版本 / 回收站）',
    '',
    '看：',
    '  概览 [--json]                         首页计数 + 待处理（面板首屏）',
    '  列表 [--json] [--工作区 <根>]          四个技能根里的全部技能（含被遮蔽的）',
    '  看 --键 <root:name> [--json]           正文 + 版本列表',
    '  版本 --键 <root:name>                  历史版本（不含正文）',
    '  版本看 --键 <k> --版本 <id>            某个版本的正文',
    '  用例 [--技能 <名>] [--json]',
    '  回测 [--技能 <名>] [--id <runId>] [--json]',
    '  轨迹 [--json]                          待复盘 + 已收的轨迹',
    '  轨迹看 --id <id>',
    '  回收站 [--json]                        已删技能（可还原）',
    '',
    '技能写（都会留版本 + 过 hash 栅栏）：',
    '  建 --名 <n> [--根 user-dsh] [--描述 "..."] [--正文 <file|->] [--工作区 <根>]',
    '  存 --键 <k> --预期hash <h> --正文 <file|->',
    '  用 --键 <k> --预期hash <h> [--模型 on|off] [--用户 on|off]    模型可调用 / /菜单可见',
    '  删 --键 <k> --预期hash <h>            进回收站（不 rm）',
    '  版本恢复 --键 <k> --版本 <id> --预期hash <h>',
    '  回收站恢复 --id <id> [--根 <root>] [--名 <n>]',
    '  回收站清空 [--id <id>]                真删（不可恢复）',
    '',
    '进化（模型/人调；输入都是 JSON）：',
    '  复盘批 --输入 <json|->                 写轨迹 + 建议 + 用例（admitReview 等价）',
    '  建议 [--状态 pending] [--json] / 建议看 --id <id>',
    '  建议 弃 --id <id> | 建议 删 --id <id> | 建议 标 --id <id> --状态 pending|drafting|review',
    '  草稿 [--id <id>] / 草稿存 --输入 <json> / 草稿改 --id <id> --正文 <file|-> / 草稿弃 --id <id>',
    '  用例存 --输入 <json> / 用例删 --id <id>',
    '  回测起 --技能 <n> --用例 <id,id> --目标 current|draft:<id>|version:<id>|none [--模型 provider/model]',
    '  回测进 --id <runId> --输入 <json>     逐个用例写结果',
    '  回测完 --id <runId> --状态 completed|error|interrupted',
    '  采纳 --草稿 <id> [--根 <root>] [--自动 --基线 <runId> --回测 <runId> --用例hash <h> --草稿hash <h>]',
    '  待办 [--场景 记忆]                    把够格复盘的轨迹推给场景会话',
    '  自检                                  数据根 / 结构 / 版本正文 / 技能根',
    '',
    '采集器（插件在引擎启动时加载，装完必须重启整壳）：',
    '  安装                                  插件落位 node_modules + 登记 cordis.patch.yml',
    '  卸载                                  从 patch 摘除（文件保留，可回装）',
    '  状态 [--json]                         装没装 / 登记没登记 / 设置 / 待复盘条数',
    '  设置 [--开关 on|off] [--阈值 5] [--步数 40] [--保留 14]   打分阈值与开关',
    '',
    '数据根：' + DATA,
  ].join('\n')
}

export { trajSummary, caseWeight, caseScore, runScore, staleRun, caseSignature, staleTraj, parseModel, inputsScore, usage }
