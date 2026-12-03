'use strict'
// json.js —— 壳与插件共用的 JSON 读写（唯一实现，2026-12-03）
// 口径：读去掉 BOM；写先 .bak 再 tmp rename；失败返回 false 或按 throwOnError 抛。
const fs = require('node:fs')
const path = require('node:path')

function readText(file) {
  try {
    let s = fs.readFileSync(file, 'utf8')
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1)
    return s
  } catch {
    return ''
  }
}

function read(file, fallback) {
  const s = readText(file)
  if (!s) return fallback
  try { return JSON.parse(s) } catch { return fallback }
}

function readStrict(file) {
  const s = readText(file)
  if (!s) throw new Error('文件为空或读不到：' + file)
  try {
    return JSON.parse(s)
  } catch (e) {
    throw new Error('JSON 解析失败：' + file + '：' + String((e && e.message) || e))
  }
}

function write(file, value, opts) {
  const o = opts || {}
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if (o.backup !== false && fs.existsSync(file)) {
      try { fs.copyFileSync(file, file + '.bak') } catch { /* 备份失败不阻塞主写 */ }
    }
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n'
    const tmp = file + '.tmp-' + process.pid + '-' + Date.now()
    fs.writeFileSync(tmp, text, 'utf8')
    fs.renameSync(tmp, file)
    return true
  } catch (e) {
    if (o.throwOnError) throw e
    return false
  }
}

function exists(file) {
  try { return fs.existsSync(file) } catch { return false }
}

module.exports = { read, readText, readStrict, write, exists }
