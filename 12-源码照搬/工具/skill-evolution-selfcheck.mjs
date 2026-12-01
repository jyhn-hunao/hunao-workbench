#!/usr/bin/env node
// @功能台 {"name":"技能进化自检","group":"记忆","freq":"低频","plain":"全链路回归：建 / 存 / 开关 / 版本 / 复盘批 / 建议 / 草稿 / 回测 / 采纳 / 删除 / 回收站恢复","why":"这套机制改一处就断一处（hash 栅栏、ledger 锁、自动采纳对比），用它一次跑完全链路","label":"技能进化自检"}
/**
 * skill-evolution-selfcheck.mjs —— 数据层全链路回归
 *
 * 隔离：DSH_HOME 与工作区都指到临时目录，跑完删；不碰真实技能、不碰真实 ledger。
 * 覆盖：建 → 看 → 存（只给正文）→ 错 hash 拒写 → 可调用性开关 → 复盘批（建议+用例+轨迹）
 *       → 草稿 → 回测（当前版 / 草稿）→ 自动采纳（not-worse 对比）→ 删除 → 回收站还原
 *
 * 用法：node 12-源码照搬\工具\skill-evolution-selfcheck.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TOOL = path.join(HERE, 'skill-evolution.mjs')
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'skevo-selfcheck-'))
const HOME = path.join(TMP, '.dsh')
const WS = path.join(TMP, 'ws')
fs.mkdirSync(HOME, { recursive: true })
fs.mkdirSync(WS, { recursive: true })
const ENV = Object.assign({}, process.env, { DSH_HOME: HOME })

const rows = []
function check(name, pass, note) { rows.push({ name, pass: !!pass, note: note || '' }) }

function run(args, silent) {
  const r = spawnSync(process.execPath, [TOOL, ...args], { env: ENV, encoding: 'utf8', windowsHide: true })
  const out = String(r.stdout || '').trim()
  if (!silent && r.status !== 0 && !out) return { ok: false, err: String(r.stderr || '').trim(), code: r.status }
  try { return JSON.parse(out) } catch { return { ok: r.status === 0, out, err: String(r.stderr || '').trim(), code: r.status } }
}
function wsArgs() { return ['--工作区', WS] }

// 1. 建
const created = run(['建', '--名', 'demo-skill', '--根', 'project-dsh', '--描述', '自检技能', '--正文', '# demo\n\n1. 先读 §〇。\n', ...wsArgs()])
check('建技能', created.ok === true, created.key)

// 2. 看 → 取 hash
const doc = run(['看', '--键', 'project-dsh:demo-skill', '--json', ...wsArgs()])
const h1 = doc.skill && doc.skill.hash
check('看技能读到正文', doc.ok && String(doc.skill.content).includes('先读 §〇'), h1)
check('建时留了版本', doc.versions && doc.versions.length === 1, JSON.stringify(doc.versions && doc.versions.map((v) => v.reason)))

// 3. 存（只给正文，自动沿用 frontmatter）
const saved = run(['存', '--键', 'project-dsh:demo-skill', '--预期hash', h1, '--正文', '# demo\n\n1. 先读 §〇。\n2. 再动手。\n', ...wsArgs()])
check('改正文成功', saved.ok === true, saved.hash)
const h2 = saved.hash
const doc2 = run(['看', '--键', 'project-dsh:demo-skill', '--json', ...wsArgs()])
check('保留 frontmatter', doc2.ok && String(doc2.skill.content).startsWith('---\nname: demo-skill'), doc2.skill && doc2.skill.content.slice(0, 24))

// 4. 错 hash 必须拒写
const bad = run(['存', '--键', 'project-dsh:demo-skill', '--预期hash', 'deadbeef', '--正文', '# x\n', ...wsArgs()])
check('错 hash 拒写', bad.ok !== true && /hash/.test(String(bad.err || bad.out || '')), String(bad.err || '').slice(0, 60))

// 5. 可调用性开关写回 frontmatter
const inv = run(['用', '--键', 'project-dsh:demo-skill', '--预期hash', h2, '--模型', 'off', ...wsArgs()])
check('关模型调用', inv.ok === true && inv.modelInvocable === false)
const h3 = inv.hash
const doc3 = run(['看', '--键', 'project-dsh:demo-skill', '--json', ...wsArgs()])
check('frontmatter 有 disable-model-invocation', /disable-model-invocation: true/.test(doc3.skill.content))

// 6. 复盘批：轨迹 + 建议 + 用例
const reviewFile = path.join(TMP, 'review.json')
const traj = {
  sessionId: 'session-selfcheck-0001', sessionTitle: '自检', workspace: WS,
  startedAt: '2026-11-26T01:00:00.000Z', endedAt: '2026-11-26T01:02:00.000Z', turn: 3,
  stats: { turns: 1, steps: 4, toolCalls: 3, toolFailures: 1, chars: 900 },
  score: { score: 6, threshold: 5 },
  steps: [
    { index: 1, kind: 'user', text: '先读 §〇 再动代码；你又跳过了', at: '2026-11-26T01:00:00.000Z' },
    { index: 2, kind: 'tool', name: 'Bash', ok: false, text: '失败：没找到文件', at: '2026-11-26T01:00:30.000Z' },
    { index: 3, kind: 'assistant', text: '我先读 §〇 再动手。', at: '2026-11-26T01:01:00.000Z' },
    { index: 4, kind: 'tool', name: 'Write', ok: true, text: '已写', at: '2026-11-26T01:01:30.000Z' }
  ],
  signals: ['correction', 'tool-failure']
}
const payload = {
  review: { sessionId: 'session-selfcheck-0001', sessionTitle: '自检', trigger: 'automatic', summary: '漏读 §〇 被纠正' },
  trajectory: traj,
  suggestions: [{ skillName: 'demo-skill', action: 'update', summary: '开头先读 §〇', rationale: '第 2 步失败后被纠正', confidence: 0.9, signals: ['correction'], steps: [1, 2] }],
  cases: [{ skillName: 'demo-skill', title: '先读 §〇', prompt: '改登录逻辑', checks: [{ text: '先读 §〇', must: true }, { text: '写回结论', must: false }], steps: [1] }],
  annotations: [{ step: 2, signal: 'tool-failure', note: '没找到文件' }]
}
fs.writeFileSync(reviewFile, JSON.stringify(payload, null, 2), 'utf8')
const rb = run(['复盘批', '--输入', reviewFile, '--工作区', WS])
check('复盘批入库', rb.ok === true && rb.result && rb.result.inserted === 1 && rb.result.casesAdded === 1, JSON.stringify(rb.result && { i: rb.result.inserted, c: rb.result.casesAdded }))
const sugId = rb.result && rb.result.suggestionIds && rb.result.suggestionIds[0]

// 6.1 低置信 / 无证据 / 非法名 都要被拦
const badPayload = JSON.parse(JSON.stringify(payload))
badPayload.review.sessionId = 'session-selfcheck-0002'
badPayload.suggestions = [
  { skillName: 'demo-skill', action: 'update', summary: 'x', confidence: 0.2, steps: [1] },
  { skillName: 'demo-skill', action: 'update', summary: 'x', confidence: 0.9, steps: [] },
  { skillName: 'BAD NAME', action: 'create', summary: 'x', confidence: 0.9, steps: [1] }
]
badPayload.cases = []
const badFile = path.join(TMP, 'review-bad.json')
fs.writeFileSync(badFile, JSON.stringify(badPayload, null, 2), 'utf8')
const rb2 = run(['复盘批', '--输入', badFile, '--工作区', WS])
const reasons = (rb2.result && rb2.result.skipped || []).map((s) => s.reason)
check('低置信被拦', reasons.includes('low_confidence'), reasons.join(','))
check('无证据被拦', reasons.includes('no_evidence'), reasons.join(','))
check('非法名被拦', reasons.includes('invalid_name'), reasons.join(','))

// 7. 草稿
const draftFile = path.join(TMP, 'draft.json')
const draftContent = '---\nname: demo-skill\ndescription: 自检技能\ndisable-model-invocation: true\n---\n\n# demo\n\n1. 先读场景 §〇。\n2. 再动手。\n'
fs.writeFileSync(draftFile, JSON.stringify({ skillName: 'demo-skill', suggestionId: sugId, expectedBaseHash: h3, content: draftContent, notes: '自检草稿', changes: ['加「先读 §〇」'] }), 'utf8')
const dr = run(['草稿存', '--输入', draftFile, '--工作区', WS])
check('草稿入库', dr.ok === true && !!dr.draft && dr.draft.id, dr.draft && dr.draft.id)
const draftId = dr.draft && dr.draft.id

// 8. 回测：当前版 + 草稿
const cases = run(['用例', '--技能', 'demo-skill', '--json'])
const case0 = cases.cases && cases.cases[0]
const mustId = case0 && case0.checks.find((c) => c.must).id
const softId = case0 && case0.checks.find((c) => !c.must).id
function runOne(target) {
  const start = run(['回测起', '--技能', 'demo-skill', '--用例', case0.id, '--目标', target, '--模型', 'test/model', ...wsArgs()])
  return start.run
}
const r1 = runOne('current')
const resFile1 = path.join(TMP, 'r1.json')
fs.writeFileSync(resFile1, JSON.stringify({ caseId: case0.id, checks: [{ checkId: mustId, pass: true }, { checkId: softId, pass: false }], answer: '当前版', steps: ['读 §〇'] }), 'utf8')
run(['回测进', '--id', r1.id, '--输入', resFile1])
const fin1 = run(['回测完', '--id', r1.id, '--状态', 'completed'])
check('当前版回测完成', fin1.ok && fin1.run.status === 'completed' && Math.abs(fin1.run.score - 2 / 3) < 1e-6, String(fin1.run && fin1.run.score))

const r2 = runOne('draft:' + draftId)
const resFile2 = path.join(TMP, 'r2.json')
fs.writeFileSync(resFile2, JSON.stringify({ caseId: case0.id, checks: [{ checkId: mustId, pass: true }, { checkId: softId, pass: true }], answer: '草稿', steps: ['读 §〇', '写回'] }), 'utf8')
run(['回测进', '--id', r2.id, '--输入', resFile2])
const fin2 = run(['回测完', '--id', r2.id, '--状态', 'completed'])
check('草稿回测完成', fin2.ok && fin2.run.status === 'completed' && fin2.run.score === 1, String(fin2.run && fin2.run.score))

// 9. 自动采纳（严格对比：模型一致 / 用例全覆盖 / 无回退）
const dInfo = run(['草稿', '--id', draftId, '--json'])
const dh = dInfo.draft && dInfo.draft.hash
const cInfo = run(['用例', '--技能', 'demo-skill', '--json'])
const adopt = run(['采纳', '--草稿', draftId, '--自动', '--基线', r1.id, '--回测', r2.id, '--用例hash', cInfo.casesHash, '--草稿hash', dh, ...wsArgs()])
check('自动采纳 not-worse', adopt.ok === true && adopt.auto && adopt.auto.outcome === 'not-worse', JSON.stringify(adopt.auto || adopt.err))
const after = run(['看', '--键', 'project-dsh:demo-skill', '--json', ...wsArgs()])
check('采纳后正文是草稿版', after.ok && String(after.skill.content).includes('先读场景 §〇'))
check('采纳留了 evolution 版本', (after.versions || []).some((v) => v.reason === 'evolution'))

// 10. 删除 → 回收站 → 还原
const h4 = after.skill && after.skill.hash
const del = run(['删', '--键', 'project-dsh:demo-skill', '--预期hash', h4, ...wsArgs()])
check('删除进回收站', del.ok === true && !!del.trashedTo, del.trashedTo)
const trash = run(['回收站', '--json'])
check('回收站有条目', trash.ok && trash.entries.length === 1, String(trash.entries && trash.entries.length))
const back = run(['回收站恢复', '--id', trash.entries[0].id, ...wsArgs()])
check('回收站还原', back.ok === true)
const doc5 = run(['看', '--键', 'project-dsh:demo-skill', '--json', ...wsArgs()])
check('还原后正文还在', doc5.ok && String(doc5.skill.content).includes('先读场景 §〇'))

// 11. 概览 / 自检 自洽
const ov = run(['概览', '--json', ...wsArgs()])
check('概览计数', ov.ok && ov.counts.skills >= 1 && ov.counts.drafts === 0 && ov.counts.trash === 0, JSON.stringify(ov.counts))
const self = run(['自检', ...wsArgs()])
check('自检 ok', self.ok === true, (self.problems || []).join(';'))

for (const r of rows) console.log((r.pass ? '✓ ' : '✗ ') + r.name + (r.note ? ' · ' + r.note : ''))
const failed = rows.filter((r) => !r.pass)
console.log(failed.length ? ('\n' + failed.length + ' 项没过') : ('\n全部通过（' + rows.length + ' 项）'))
try { fs.rmSync(TMP, { recursive: true, force: true }) } catch { /* 清不掉下次再说 */ }
process.exit(failed.length ? 1 : 0)
