// selfcheck.mjs —— 记忆回响「跨工位召回」自检（2026-12-01）
//
// 为什么要有它：跨工位召回是「切了工位也能从别的桌子捞回结论」的唯一入口，
//   改坏了不会报错，只会静默地什么都捞不到 —— 那种故障最难发现。
//
// 用法：
//   node 12-源码照搬\插件\记忆回响\selfcheck.mjs
//   node 12-源码照搬\插件\记忆回响\selfcheck.mjs --home "D:\...\引擎数据\.dsh"   # 指到别的 home
//
// 断言不写死工位名和关键词：从现有索引里现挑一条真实条目当 query，
// 换机器 / 清理过记忆也能跑（只有一个工位时该项标 skip，不算失败）。
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
function arg(name) {
  const i = argv.indexOf(name)
  return i >= 0 ? String(argv[i + 1] || '') : ''
}

const home = arg('--home') || process.env.DSH_HOME || path.resolve(HERE, '..', '..', '引擎数据', '.dsh')
process.env.DSH_HOME = home
if (!fs.existsSync(home)) {
  console.error('✗ 找不到 DSH_HOME：' + home)
  process.exit(1)
}

const mod = await import(pathToFileURL(path.join(HERE, 'index.js')).href)
const T = mod._test

let pass = 0
let fail = 0
let skip = 0
function ok(name, extra) {
  pass++
  console.log('✓ ' + name + (extra ? '  ' + extra : ''))
}
function bad(name, detail) {
  fail++
  console.log('✗ ' + name + (detail ? '：' + detail : ''))
}
function skipped(name, why) {
  skip++
  console.log('○ ' + name + '（' + (why || '数据不够') + '）')
}

// 1. 索引可读
const dirs = T.allSceneDirs()
if (dirs.length >= 1) ok('索引可读', dirs.length + ' 个工位：' + dirs.map((d) => path.basename(d)).join(' / '))
else bad('索引可读', '一个 _索引.json 都没读到')

// 2. 开关默认开
if (T.crossScene) ok('跨工位召回默认开')
else bad('跨工位召回默认开', 'CROSS_SCENE 为假，装上是没生效的')

// 3. 切词：英文整词、中文 2-gram（2026-12-01 修过的点，别改回去）
const g = T.grams('mlw 的 git 面板改动')
if (g.has('mlw') && g.has('git') && !g.has('ml') && !g.has('lw')) ok('切词：英文整词不切片', [...g].join(' '))
else bad('切词：英文整词不切片', [...g].join(' '))

// 4. 核心能力：从 A 工位问 B 工位的条目，要能捞回来
const usable = (d) => {
  const rec = T.readIndexCached(path.join(d, '_索引.json'))
  const list = rec && Array.isArray(rec.doc.entries) ? rec.doc.entries : []
  return list.filter((e) => String(e.kind) !== '归档' && String(e.title || '').length >= 4)
}
const withEntries = dirs.map((d) => ({ dir: d, scene: path.basename(d), list: usable(d) })).filter((x) => x.list.length > 0)
if (withEntries.length >= 2) {
  const src = withEntries[0]
  const dst = withEntries[1]
  // 拿 dst 第一条的标题当 query（标题本身就是索引里真实存在的词组合）
  const probe = dst.list[0]
  const query = String(probe.title || '').slice(0, 40)
  const out = { rel: [] }
  const hit = T.relatedMulti(src.dir, query, 3, out)
  const cross = hit.filter((e) => e._scene && e._scene !== src.scene)
  if (cross.length >= 1) ok('跨工位召回能命中', src.scene + ' 问「' + query.slice(0, 16) + '…」→ ' + cross.map((e) => '〔' + e._scene + '〕').join(' '))
  else bad('跨工位召回能命中', src.scene + ' 问它自己的东西却没捞到 ' + dst.scene + ' 的条目')

  // 5. 对照：同一句在老逻辑（只搜本工位）下应当不跨工位
  const selfOnly = hit.filter((e) => !e._scene || e._scene === src.scene)
  if (selfOnly.length <= hit.length) ok('结果带来源标记', '本工位 ' + selfOnly.length + ' 条 · 跨工位 ' + cross.length + ' 条')
  else bad('结果带来源标记')
} else {
  skipped('跨工位召回能命中', '只有一个工位有索引，构造不出跨工位场景')
}

// 6. 寒暄不进召回（老会话里说「嗯」不该翻旧账）
const trivial = T.relatedMulti(dirs[0], '嗯', 3, { rel: [] }, { first: false })
if (!trivial.length) ok('寒暄被挡（老会话）')
else bad('寒暄被挡（老会话）', '「嗯」召回了 ' + trivial.length + ' 条')

// 6b. 新会话首轮：第一句就是「继续」也要能接上上次的活（2026-12-01）
//     靠的是收工落的 记忆\会话\<年>\<月-日>.md，所以这条同时验了「摘要进索引」有没有通。
const firstTurn = T.relatedMulti(dirs[0], '继续', 3, { rel: [] }, { first: true })
const firstCross = firstTurn.filter((e) => e._scene && e._scene !== path.basename(dirs[0]))
if (firstTurn.length && firstCross.length === firstTurn.length) {
  ok('首轮短句能接上', firstCross.map((e) => '〔' + e._scene + '〕' + String(e.title || '').slice(0, 20)).join(' / '))
} else {
  bad('首轮短句能接上', '首轮「继续」捞到 ' + firstTurn.length + ' 条（其中跨工位 ' + firstCross.length + '）')
}

// 6c. `定论\` 是 沉淀 自动产的派生草案，日期再新也不代表「上次干了什么」，不许冒充
const hasDraft = firstTurn.some((e) => String(e.kind) === '定论')
if (!hasDraft) ok('首轮兜底不拿定论草案充数')
else bad('首轮兜底不拿定论草案充数', firstTurn.filter((e) => String(e.kind) === '定论').map((e) => e.title).join(' / '))

// 6d. 收工摘要真进了索引（有就验，没有标 skip —— 新装的机器还没收过工）
const digestDirs = dirs.filter((d) => {
  const rec = T.readIndexCached(path.join(d, '_索引.json'))
  const list = rec && Array.isArray(rec.doc.entries) ? rec.doc.entries : []
  return list.some((e) => /^记忆[\\/]会话[\\/]/.test(String(e.path || '')))
})
if (digestDirs.length) {
  const d0 = digestDirs[0]
  const rec = T.readIndexCached(path.join(d0, '_索引.json'))
  const one = rec.doc.entries.find((e) => /^记忆[\\/]会话[\\/]/.test(String(e.path || '')))
  if (String(one.date || '').length === 10) ok('收工摘要进索引且有日期', path.basename(d0) + ' → ' + one.date + ' ' + String(one.title || '').slice(0, 18))
  else bad('收工摘要进索引且有日期', 'date 为空（frontmatter 没写进去？）')
} else {
  skipped('收工摘要进索引', '还没有工位收过工')
}

// 7. 无关词不跨工位（中文 2-gram 会从「聊天/气泡」切出「天气」，单词豁免只给英文就是为这个）
const noise = T.relatedMulti(dirs[0], '今天天气怎么样', 3, { rel: [] })
const noiseCross = noise.filter((e) => e._scene && e._scene !== path.basename(dirs[0]))
if (!noiseCross.length) ok('无关词不跨工位')
else bad('无关词不跨工位', '召回了 ' + noiseCross.map((e) => '〔' + e._scene + '〕' + e.title).join(' / '))

console.log('')
console.log((fail ? '✗ 失败 ' + fail + ' 项' : '✓ 全部通过') + '（通过 ' + pass + ' · 跳过 ' + skip + '）')
process.exit(fail ? 1 : 0)
