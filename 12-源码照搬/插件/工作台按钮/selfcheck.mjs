// 工作台按钮插件自检（2026-11-30）
//
// 只验证：
//   · 7 个工具注册成功；
//   · rail_map 能覆盖所有场景（数量现算 scenarios/*.json）的 rail 按钮；
//   · 场景配置 / 能力 / 生活 / 人格 / 社交的只读面能返回；
//   · 场景配置在临时目录能写回；
//   · 不建会话、不批准派发、不改真实配置。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PROJECT = path.resolve(HERE, '..', '..')
const REAL_HOME = path.join(PROJECT, '引擎数据', '.dsh')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-rail-'))
process.env.DSH_HOME = REAL_HOME
process.env.DSH_CUSTOMER_HOME = REAL_HOME
process.env.DSH_SHELL_DATA = path.join(tmp, 'shell-data')

const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail).slice(0, 500) })
}

try {
  const mod = await import(pathToFileURL(path.join(HERE, 'index.js')).href)
  const defs = []
  const fakeTools = { register(def) { defs.push(def); return () => {} } }
  const ctx = {
    get(k) { return k === 'tools' ? fakeTools : undefined },
    logger: { info() {}, warn() {} },
    effect() {},
  }
  mod.apply(ctx)
  check('注册工具数量', defs.length === 7, defs.map((d) => d.name).join(', '))
  const names = new Set(defs.map((d) => d.name))
  for (const n of ['workbench_rail_map', 'workbench_scene', 'workbench_life', 'workbench_pet', 'workbench_social', 'workbench_ops', 'workbench_conversation']) {
    check('有 ' + n, names.has(n))
  }

  const byName = Object.fromEntries(defs.map((d) => [d.name, d]))
  const map = await byName.workbench_rail_map.execute({})
  check('rail_map ok', map.ok === true, map.error)
  const scenDir = path.join(HERE, '..', '..', '外壳', 'scenarios')
  const scenCount = fs.readdirSync(scenDir).filter((f) => f.endsWith('.json')).length
  check('rail_map 覆盖 ' + scenCount + ' 个场景', (map.scenes || []).length === scenCount, (map.scenes || []).map((s) => s.scene).join(', '))
  check('rail_map 没有缺口', (map.gaps || []).length === 0, (map.gaps || []).join(' / '))
  check('rail_map 按钮总数 >= 30', (map.total || 0) >= 30, map.total)

  const sceneList = await byName.workbench_scene.execute({ action: 'list', scene: 'pet' })
  check('scene list pet ok', sceneList.ok === true, sceneList.error)
  check('scene list pet 有 timers / energy', (sceneList.items || []).some((x) => x.key === 'timers') && (sceneList.items || []).some((x) => x.key === 'energy'))

  const energy = await byName.workbench_scene.execute({ action: 'get', scene: 'pet', key: 'energy' })
  check('scene get energy ok', energy.ok === true, energy.error)
  const saved = await byName.workbench_scene.execute({ action: 'save', scene: 'pet', key: 'energy', patch: { energy: 41 } })
  check('scene save energy ok（临时目录）', saved.ok === true, saved.error)
  const energy2 = await byName.workbench_scene.execute({ action: 'get', scene: 'pet', key: 'energy' })
  check('scene save 后读回 41', (energy2.fields || []).some((f) => f.p === 'energy' && Number(f.value) === 41), JSON.stringify(energy2).slice(0, 300))

  const ability = await byName.workbench_scene.execute({ action: 'ability', scene: 'pet' })
  check('scene ability ok', ability.ok === true && !!ability.scene, ability.error)

  const life = await byName.workbench_life.execute({ action: 'get' })
  check('life get 只读 ok', life.ok === true && !!life.content && !!life.rhythm, life.error)

  const pet = await byName.workbench_pet.execute({ action: 'settings_get' })
  check('pet settings get ok', pet.ok === true && !!pet.settings, pet.error)
  const petScene = await byName.workbench_pet.execute({ action: 'appearance_get' })
  check('pet appearance get 可返回（文件缺也算明确失败）', petScene.ok === true || !!petScene.error, petScene.error)

  const order = await byName.workbench_social.execute({ action: 'order_get' })
  check('social order get ok', order.ok === true && Array.isArray(order.config.order), order.error)
  const orderSaved = await byName.workbench_social.execute({ action: 'order_set', patch: { order: ['qq', 'wechat', 'feishu', 'other'], enabled: true } })
  check('social order set ok（临时目录）', orderSaved.ok === true, orderSaved.error)
  const outbound = await byName.workbench_social.execute({ action: 'outbound_get' })
  check('social outbound get ok', outbound.ok === true && !!outbound.config, outbound.error)
  const reply = await byName.workbench_social.execute({ action: 'reply_get' })
  check('social reply get ok', reply.ok === true && !!reply.policy, reply.error)
  const routes = await byName.workbench_social.execute({ action: 'qq_routes_get' })
  check('social qq_routes_get ok', routes.ok === true && Array.isArray(routes.routes), routes.error)
  const archive = await byName.workbench_social.execute({ action: 'archive_status' })
  check('social archive_status ok', archive.ok === true && !!archive.status, archive.error)

  const conv = await byName.workbench_conversation.execute({ action: 'info' })
  check('conversation info ok', conv.ok === true && !!conv.main && conv.main.sessionId, conv.error)

  const ops = await byName.workbench_ops.execute({ action: 'maintenance_status' })
  check('ops maintenance_status 能跑或明确报错', ops.ok === true || !!ops.error, ops.error)
  const approvals = await byName.workbench_ops.execute({ action: 'dispatch_list' })
  check('ops dispatch_list 能跑或明确报错', approvals.ok === true || !!approvals.error, approvals.error)
} catch (e) {
  check('整体异常', false, e && e.stack || e)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}

let bad = 0
for (const r of results) {
  if (!r.ok) bad++
  console.log((r.ok ? '✓ ' : '✗ ') + r.name + (r.ok ? '' : ' — ' + r.detail))
}
console.log('\n' + (bad ? '✗ ' + bad + ' 项失败' : '✓ 全部通过') + '（' + results.length + ' 项）')
process.exit(bad ? 1 : 0)
