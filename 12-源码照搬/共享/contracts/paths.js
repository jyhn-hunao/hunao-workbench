'use strict'
// paths.js —— 壳与引擎插件共用的路径解析（唯一实现，2026-12-03）
//
// 原则：env 优先（安装版 / 测试 / 多 home 都靠它），源码布局兜底。
// ⛔ 插件里不要再自己写 dshHome() / shellData() / memRoot() 的副本；
//    需要新路径就加在这里，跑 selfcheck。
const fs = require('node:fs')
const path = require('node:path')

function clean(v) {
  return typeof v === 'string' && v.trim() ? v.trim() : ''
}

function abs(v) {
  const s = clean(v)
  return s ? path.resolve(s) : ''
}

/** 引擎 home：DSH_HOME / DSH_CUSTOMER_HOME；源码兜底 <12-源码照搬>/引擎数据/.dsh */
function dshHome() {
  const fromEnv = abs(process.env.DSH_HOME) || abs(process.env.DSH_CUSTOMER_HOME)
  if (fromEnv) return fromEnv
  return path.resolve(__dirname, '..', '..', '引擎数据', '.dsh')
}

/** 外壳目录：DSH_SHELL_DIR；源码兜底 <DSH_HOME>/../../外壳 */
function shellDir() {
  const fromEnv = abs(process.env.DSH_SHELL_DIR)
  if (fromEnv) return fromEnv
  return path.resolve(dshHome(), '..', '..', '外壳')
}

/** 外壳数据目录：DSH_SHELL_DATA；兜底 <外壳>/data */
function shellData() {
  const fromEnv = abs(process.env.DSH_SHELL_DATA)
  if (fromEnv) return fromEnv
  return path.join(shellDir(), 'data')
}

/** 记忆根：WORKBENCH_MEMORY_ROOT；兜底 <DSH_HOME>/场景记忆 */
function memoryRoot() {
  const fromEnv = abs(process.env.WORKBENCH_MEMORY_ROOT)
  if (fromEnv) return fromEnv
  return path.join(dshHome(), '场景记忆')
}

/** 本契约包所在目录：WORKBENCH_SHARED_DIR；兜底 __dirname */
function sharedDir() {
  const fromEnv = abs(process.env.WORKBENCH_SHARED_DIR)
  if (fromEnv) return fromEnv
  return __dirname
}

/** 项目根（<12-源码照搬>） */
function projectRoot() {
  return path.dirname(shellDir())
}

/** 外壳\data\pet 下的文件 */
function petData() {
  return path.join.apply(path, [shellData(), 'pet'].concat(Array.prototype.slice.call(arguments)))
}

/** 当前工位状态（壳切场景时写） */
function sceneState() {
  return path.join(shellData(), '当前场景.json')
}

/** 场景能力派生清单 */
function sceneAbility() {
  return path.join(shellData(), '场景能力.json')
}

/** 社交会话总表 */
function socialSessions() {
  return path.join(shellData(), '社交会话.json')
}

/** 社交回复策略 */
function socialReply() {
  return path.join(shellData(), '社交回复.json')
}

/** 引擎任务总线：壳写收件箱，引擎写状态，取消是独立标记文件 */
function taskRoot() {
  return path.join(shellData(), '任务')
}
function taskInbox() {
  return path.join(taskRoot(), '收件箱')
}
function taskWorking() {
  return path.join(taskRoot(), '处理中')
}
function taskStatus() {
  return path.join(taskRoot(), '状态')
}
function taskCancel() {
  return path.join(taskRoot(), '取消')
}

function exists(p) {
  try { return !!p && fs.existsSync(p) } catch { return false }
}

module.exports = {
  dshHome,
  shellDir,
  shellData,
  memoryRoot,
  sharedDir,
  projectRoot,
  petData,
  sceneState,
  sceneAbility,
  socialSessions,
  socialReply,
  taskRoot,
  taskInbox,
  taskWorking,
  taskStatus,
  taskCancel,
  exists,
}
