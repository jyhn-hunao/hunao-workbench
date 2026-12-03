/**
 * 个性化包 · 共享零件（2026-12-03）
 * 只放「遍历 / 校验 / 解包 / 路径映射」这些无状态函数；主流程在 profile-bundle.mjs。
 * 拆开的原因：主脚本要压在一笔提交 400 行硬上限内，这些函数与业务无关、可单独审。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'

export const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
export const exists = (p) => { try { return fs.existsSync(p) } catch { return false } }
export const stamp = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/** 递归收文件；skip(rel) 命中就整支跳过。rel 一律用 / 分隔 */
export function walk(dir, skip) {
  const out = []
  if (!exists(dir)) return out
  const rec = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name
      if (skip && skip(r)) continue
      const p = path.join(d, e.name)
      if (e.isDirectory()) rec(p, r)
      else if (e.isFile()) out.push({ p, rel: r })
    }
  }
  rec(dir, '')
  return out
}

/** 备份 / 临时 / 系统垃圾：任何组都不带 */
export const junk = (rel) => /(^|\/)(\.DS_Store|desktop\.ini|Thumbs\.db)$/.test(rel) || /\.(bak|bak-[\w-]+|tmp)$/i.test(rel)

/** 包内 rel → 本机绝对路径；认不出的前缀返回 null */
export function targetOf(dsh, data, rel) {
  const parts = rel.split('/')
  const kind = parts[0]
  const rest = parts.slice(1)
  if (kind === '场景记忆') return path.join(dsh, '场景记忆', ...rest)
  if (kind === '技能') return path.join(dsh, 'skills', ...rest)
  if (kind === '规范') return path.join(dsh, 'standards', ...rest)
  if (kind === '设置') {
    if (rest[0] === 'pet') return path.join(data, 'pet', ...rest.slice(1))
    return path.join(data, ...rest)
  }
  if (kind === '素材' && rest[0] === '表情包') return path.join(data, 'stickers', ...rest.slice(1))
  if (rel === 'AGENTS.md') return path.join(dsh, 'AGENTS.md')
  return null
}

/**
 * 打开包：目录直接用；.tar.gz 解到 ASCII 临时目录再找 profile\。
 * 不用 tar 的中文路径参数：Windows 下会按 GBK 传参导致客户机解包 Invalid argument。
 */
export function openPack(root, input) {
  if (!input) throw new Error('缺 --包')
  if (!exists(input)) throw new Error('包不存在：' + input)
  if (fs.statSync(input).isDirectory()) {
    if (!exists(path.join(input, '清单.json'))) throw new Error('这个目录里没有 清单.json，不是个性化包：' + input)
    return { dir: input, cleanup: () => {} }
  }
  const tmp = path.join(root, '.profile-open-' + Date.now())
  fs.mkdirSync(tmp, { recursive: true })
  fs.copyFileSync(input, path.join(tmp, 'in.tgz'))
  const r = spawnSync('tar', ['-xzf', 'in.tgz', '-C', '.'], { cwd: tmp, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  if (r.status !== 0) {
    fs.rmSync(tmp, { recursive: true, force: true })
    throw new Error('解包失败（tar 退出码 ' + r.status + '）：' + String(r.stderr || '').slice(0, 300))
  }
  const dir = path.join(tmp, 'profile')
  if (!exists(path.join(dir, '清单.json'))) {
    fs.rmSync(tmp, { recursive: true, force: true })
    throw new Error('解出来的包里没有 清单.json')
  }
  return { dir, cleanup: () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* 临时目录清不掉不挡主流程 */ } } }
}

/** 清单必须是对的文件类型，且不能比本工具新（老工具不猜新格式） */
export function readManifest(dir, schemaVersion) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, '清单.json'), 'utf8'))
  if (m.kind !== 'profile-bundle') throw new Error('清单 kind 不是 profile-bundle：' + m.kind)
  if (Number(m.schemaVersion) > schemaVersion) throw new Error('包 schema v' + m.schemaVersion + ' 比本工具新（v' + schemaVersion + '）：换新工具再恢复')
  return m
}

/** 逐文件 sha256 + 路径合法性（防路径穿越） */
export function verifyPack(dir, m) {
  const bad = []
  for (const e of m.entries || []) {
    const rel = String(e.p || '').replaceAll('\\', '/')
    if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.split('/').includes('..')) { bad.push('非法路径：' + e.p); continue }
    const p = path.join(dir, ...rel.split('/'))
    if (!exists(p)) { bad.push('缺文件：' + rel); continue }
    if (sha256(p) !== e.sha256) bad.push('校验不符：' + rel)
  }
  return bad
}
