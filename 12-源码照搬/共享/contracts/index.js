'use strict'
// @workbench/contracts —— 壳与引擎插件唯一的路径 / JSON / 版本契约入口。
// 用法（CJS）：const c = require('<WORKBENCH_SHARED_DIR>/index.js')
// 用法（ESM 插件）：const c = createRequire(import.meta.url)('<WORKBENCH_SHARED_DIR>/index.js')
const version = require('./version')
const paths = require('./paths')
const json = require('./json')
const tasks = require('./tasks')

module.exports = {
  VERSION: version.VERSION,
  version,
  paths,
  json,
  tasks,
}
