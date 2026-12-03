'use strict'
// 契约版本 —— 壳与插件对不上时明确报错，不静默退回。
// 规则：主版本必须一致；次版本可以只差一边（新字段必须是可缺省）。
const VERSION = '0.1.0'

function major(v) {
  const m = /^(\d+)\./.exec(String(v || ''))
  return m ? Number(m[1]) : NaN
}

function assertCompatible(actual, expected) {
  const a = major(actual)
  const e = major(expected || VERSION)
  if (!Number.isFinite(a) || !Number.isFinite(e)) {
    throw new Error('契约版本无法识别：actual=' + String(actual) + ' expected=' + String(expected))
  }
  if (a !== e) {
    throw new Error('契约版本不兼容：壳=' + String(actual) + '，插件要求=' + String(expected) + '（主版本必须一致）')
  }
  return true
}

module.exports = { VERSION, major, assertCompatible }
