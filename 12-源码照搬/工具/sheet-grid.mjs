#!/usr/bin/env node
// @功能台 {"name":"表格网格取证","group":"console","freq":"on-demand","plain":"把 Excel / 票面原件抽成列宽、合并、每格文本与对齐的 JSON，照搬界面时先取证再用。","why":"手工从原件逐格数位置既慢又容易猜错，返工成本极高。","label":"抽取当前文件","statusArgs":["--help"],"timeout":120000}
/**
 * sheet-grid —— 把 Excel / 电子表格原件抽成「网格事实」：列宽、合并跨度、每格文本与对齐。
 * 用途：照搬票面 / 报表 / 原型时先取证，别靠目测猜列宽与合并（铁律 14：取证优先）。
 *
 * 支持两种格式：
 *   1) SpreadsheetML 2003 XML（无扩展名或 .xml，根节点带 urn:schemas-microsoft-com:office:spreadsheet）
 *   2) xlsx（zip 包，读 workbook / sheet / sharedStrings / styles）
 *
 * 用法：
 *   node sheet-grid.mjs <文件>                      控制台打印网格概览
 *   node sheet-grid.mjs <文件> --json out.json      落成 JSON（给布局表用）
 *   node sheet-grid.mjs <文件> --pairs              额外列出「标签 → 值列」候选
 *   node sheet-grid.mjs <文件> --rows 5-91          只看某个行区间
 *
 * 输出 JSON 结构：
 *   { source, format, sheetName, columns:[{index,width}], columnRatio:[...],
 *     rowCount, colCount, merges:[{r,c,rs,cs}],
 *     rows:[{ r, cells:[{ c, cs, rs, text, h, v, wrap, styleId }] }],
 *     pairs:[{ r, labelCol, label, valueCol, value }] }
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const args = process.argv.slice(2)
const input = args.find((a) => !a.startsWith('--'))
const outJson = valueOf('--json')
const onlyRows = valueOf('--rows')
const wantPairs = args.includes('--pairs')

function valueOf(flag) {
  const i = args.indexOf(flag)
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null
}

if (args.includes('--help') || args.includes('-h')) {
  printHelp()
  process.exit(0)
}
// 无参数只打印帮助（功能台自检会以无参方式跑一次，不算错误）；真解析失败仍按错误码返回
if (!input) {
  printHelp()
  process.exit(0)
}

function printHelp() {
  console.log('sheet-grid —— 把 Excel / 票面原件抽成网格事实（列宽、合并跨度、每格文本与对齐）')
  console.log('')
  console.log('示例：')
  console.log('  node sheet-grid.mjs 单据文件              控制台看网格概览')
  console.log('  node sheet-grid.mjs 单据文件 --json g.json 落 JSON，供布局表使用')
  console.log('  node sheet-grid.mjs 单据文件 --pairs       额外给「标签 → 值列」候选')
  console.log('  node sheet-grid.mjs 单据文件 --rows 5-91   只看某段行')
  console.log('  node sheet-grid.mjs 单据文件 --sheet 2     只取第 2 个 sheet（也可写 sheet 名或名称片段）')
  console.log('  node sheet-grid.mjs 单据文件 --sheet ALL   全部 sheet 都出（默认就是全部）')
  console.log('')
  console.log('支持：SpreadsheetML 2003 XML（可含多个 Worksheet）、xlsx（多 sheet 全读，rels 映射定位）')
}

const fullPath = path.resolve(input)
const buffer = fs.readFileSync(fullPath)
const format = detectFormat(buffer)

let sheets = []
if (format === 'spreadsheetml') {
  sheets = readSpreadsheetXls(buffer.toString('utf8'))
} else if (format === 'xlsx') {
  sheets = readXlsx(buffer)
} else {
  console.error('✗ 认不出格式：既不是 SpreadsheetML 2003 XML，也不是 xlsx（zip）。')
  process.exit(2)
}
if (!sheets.length) {
  console.error('✗ 文件里没有找到任何工作表（worksheet 为空）。')
  process.exit(2)
}

const sheetIndex = sheets.map((sheet, i) => ({
  index: i + 1,
  name: sheet.sheetName,
  rowCount: sheet.rowCount,
  colCount: sheet.colCount,
  merges: sheet.merges.length
}))

// 1. 选 sheet：--sheet 支持序号（1 起）或名称（精确 / 包含），不给就取全部
const picked = selectSheets(sheets, valueOf('--sheet'))
if (!picked.length) {
  console.error('✗ 没匹配到 sheet：' + valueOf('--sheet') + '。可选：' + sheetIndex.map((s) => s.index + '=' + s.name).join('、'))
  process.exit(2)
}

// 2. 行过滤（--rows a-b）与标签取值候选，逐个 sheet 处理
const range = parseRange(onlyRows)
for (const sheet of picked) {
  if (range) sheet.rows = sheet.rows.filter((row) => row.r >= range[0] && row.r <= range[1])
  if (wantPairs) sheet.pairs = collectPairs(sheet.rows)
}

const payload = { source: fullPath, format, sheetIndex, sheets: picked }

if (outJson) {
  const target = path.resolve(outJson)
  fs.writeFileSync(target, JSON.stringify(payload, null, 1), 'utf8')
  const summary = picked.map((s) => s.sheetName + ' ' + s.rowCount + '×' + s.colCount).join('；')
  console.log('✓ 已写出 ' + target + '（' + picked.length + ' 个 sheet：' + summary + '）')
} else {
  printOverview(payload)
}

/** --sheet 选择：序号 1 起 / 精确名 / 名称包含；不给则全部 */
function selectSheets(list, wanted) {
  if (!wanted) return list
  const byIndex = Number(wanted)
  if (Number.isInteger(byIndex) && byIndex >= 1 && byIndex <= list.length) return [list[byIndex - 1]]
  const exact = list.filter((sheet) => sheet.sheetName === wanted)
  if (exact.length) return exact
  return list.filter((sheet) => sheet.sheetName.includes(wanted))
}

function parseRange(text) {
  if (!text) return null
  const m = String(text).match(/^(\d+)\s*-\s*(\d+)$/)
  return m ? [Number(m[1]), Number(m[2])] : null
}

/** 格式判定：zip 的 PK 头是 xlsx；否则按 XML 根节点名判断 */
function detectFormat(buf) {
  if (buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b) return 'xlsx'
  const head = buf.slice(0, 4096).toString('utf8')
  if (head.includes('urn:schemas-microsoft-com:office:spreadsheet')) return 'spreadsheetml'
  if (head.includes('<Workbook')) return 'spreadsheetml'
  return 'unknown'
}

// ---------------------------------------------------------------- SpreadsheetML

/** 读 SpreadsheetML 2003：一个文件可含多个 <Worksheet>，逐个解析 */
function readSpreadsheetXls(xml) {
  const styleAlign = parseStyleAlignments(xml)
  const blocks = xml.match(/<Worksheet\b[^>]*>[\s\S]*?<\/Worksheet>/g) || []
  if (!blocks.length) return [parseSpreadsheetSheet(xml, '', styleAlign)]
  return blocks.map((block, i) => {
    const name = attr(block.slice(0, block.indexOf('>') + 1), 'ss:Name') || 'Sheet' + (i + 1)
    return parseSpreadsheetSheet(block, name, styleAlign)
  })
}

/** 单个 worksheet：列宽、单元格文本、合并（样式对齐在 workbook 级，由调用方传入） */
function parseSpreadsheetSheet(block, sheetName, styleAlign) {
  const columns = parseXmlColumns(block)
  const rows = []
  const merges = []
  const rowBlocks = block.match(/<Row\b[^>]*>[\s\S]*?<\/Row>/g) || []
  let r = 0
  for (const rowBlock of rowBlocks) {
    r += 1
    const cells = []
    let c = 0
    const cellBlocks = rowBlock.match(/<Cell\b[^>]*?(?:\/>|>[\s\S]*?<\/Cell>)/g) || []
    for (const cellBlock of cellBlocks) {
      const attrs = cellBlock.slice(0, cellBlock.indexOf('>') + 1)
      const index = attr(attrs, 'ss:Index')
      c = index ? Number(index) : c + 1
      const across = Number(attr(attrs, 'ss:MergeAcross') || 0)
      const down = Number(attr(attrs, 'ss:MergeDown') || 0)
      const styleId = attr(attrs, 'ss:StyleID') || ''
      const text = plainText(cellBlock)
      const align = styleAlign[styleId] || {}
      cells.push({ c, cs: across + 1, rs: down + 1, text, h: align.h || '', v: align.v || '', wrap: align.wrap || '', styleId })
      if (across || down) merges.push({ r, c, rs: down + 1, cs: across + 1 })
      c += across
    }
    rows.push({ r, cells })
  }
  return finish({ sheetName, columns, rows, merges })
}

/** <Style ss:ID><Alignment ss:Horizontal Horizontal="Center" .../></Style> */
function parseStyleAlignments(xml) {
  const map = {}
  const styleBlocks = xml.match(/<Style\b[^>]*>[\s\S]*?<\/Style>/g) || []
  for (const block of styleBlocks) {
    const id = attr(block.slice(0, block.indexOf('>') + 1), 'ss:ID')
    if (!id) continue
    const alignTag = (block.match(/<Alignment\b[^>]*\/?>/) || [''])[0]
    map[id] = {
      h: attr(alignTag, 'ss:Horizontal') || '',
      v: attr(alignTag, 'ss:Vertical') || '',
      wrap: attr(alignTag, 'ss:WrapText') || ''
    }
  }
  return map
}

/** <Column ss:Index ss:Width>；未写 Index 的按顺序累加 */
function parseXmlColumns(xml) {
  const columns = []
  let index = 0
  for (const tag of xml.match(/<Column\b[^>]*\/?>/g) || []) {
    const byIndex = attr(tag, 'ss:Index')
    index = byIndex ? Number(byIndex) : index + 1
    const span = Number(attr(tag, 'ss:Span') || 0)
    const width = Number(attr(tag, 'ss:Width') || 0)
    for (let i = 0; i <= span; i += 1) {
      columns.push({ index: index + i, width })
    }
    index += span
  }
  return columns
}

/** 去标签取文本（SpreadsheetML 的富文本在 <Data><Font>…</Font></Data> 里） */
function plainText(cellBlock) {
  const dataBlocks = cellBlock.match(/<Data\b[^>]*>[\s\S]*?<\/Data>/g) || []
  return dataBlocks
    .map((block) => block.replace(/<[^>]+>/g, ''))
    .join('')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .trim()
}

// ---------------------------------------------------------------- xlsx

/** 读 xlsx：zip → workbook（sheet 清单 + rels 映射）→ 逐个 worksheet 解析 */
function readXlsx(buf) {
  const zip = unzip(buf)
  const workbook = zip.text('xl/workbook.xml') || ''
  const rels = zip.text('xl/_rels/workbook.xml.rels') || ''
  const shared = parseSharedStrings(zip.text('xl/sharedStrings.xml') || '')
  const styles = parseXlsxStyles(zip.text('xl/styles.xml') || '')
  const relTargets = {}
  for (const tag of rels.match(/<Relationship\b[^>]*\/?>/g) || []) {
    const id = attr(tag, 'Id')
    const target = attr(tag, 'Target')
    if (id && target) relTargets[id] = normalizeZipPath(target)
  }
  const sheetTags = workbook.match(/<sheet\b[^>]*\/?>/g) || []
  const sheets = []
  sheetTags.forEach((tag, i) => {
    const name = attr(tag, 'name') || 'Sheet' + (i + 1)
    const relId = attr(tag, 'r:id')
    const file = relTargets[relId] || zip.names.find((n) => n.endsWith('worksheets/sheet' + (i + 1) + '.xml'))
    const sheetXml = file ? zip.text(file) : null
    if (!sheetXml) return
    sheets.push(parseXlsxSheet(sheetXml, name, shared, styles))
  })
  if (!sheets.length) {
    const fallback = zip.names.find((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    if (fallback) sheets.push(parseXlsxSheet(zip.text(fallback) || '', '', shared, styles))
  }
  return sheets
}

/** rels 里的 Target 可能是 `worksheets/sheet1.xml` 或 `/xl/worksheets/sheet1.xml` */
function normalizeZipPath(target) {
  const clean = String(target).replace(/^\//, '')
  return clean.startsWith('xl/') ? clean : 'xl/' + clean
}

/** 单个 worksheet（xlsx） */
function parseXlsxSheet(sheetXml, sheetName, shared, styles) {
  const columns = parseXlsxColumns(sheetXml)
  const merges = parseXlsxMerges(sheetXml)
  const rows = []
  let r = 0
  for (const rowBlock of sheetXml.match(/<row\b[^>]*>[\s\S]*?<\/row>/g) || []) {
    const rowNo = Number(attr(rowBlock.slice(0, rowBlock.indexOf('>') + 1), 'r') || (r + 1))
    r = rowNo
    const cells = []
    for (const cellBlock of rowBlock.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []) {
      const ref = attr(cellBlock.slice(0, cellBlock.indexOf('>') + 1), 'r') || ''
      const c = colNumber(ref.replace(/\d+/g, ''))
      if (!c) continue
      const styleIndex = Number(attr(cellBlock.slice(0, cellBlock.indexOf('>') + 1), 's') || 0)
      const type = attr(cellBlock.slice(0, cellBlock.indexOf('>') + 1), 't') || ''
      const align = styles[styleIndex] || {}
      cells.push({ c, cs: 1, rs: 1, text: cellText(cellBlock, type, shared), h: align.h || '', v: align.v || '', wrap: align.wrap || '', styleId: String(styleIndex) })
    }
    rows.push({ r, cells })
  }
  // 合并信息补回单元格（xlsx 的合并只在 mergeCells 里声明）
  for (const merge of merges) {
    const row = rows.find((x) => x.r === merge.r)
    const cell = row && row.cells.find((x) => x.c === merge.c)
    if (cell) {
      cell.rs = merge.rs
      cell.cs = merge.cs
    }
  }
  return finish({ sheetName, columns, rows, merges })
}

function parseSharedStrings(xml) {
  return (xml.match(/<si\b[^>]*>[\s\S]*?<\/si>/g) || []).map((si) =>
    (si.match(/<t\b[^>]*>[\s\S]*?<\/t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join('').trim()
  )
}

function parseXlsxStyles(xml) {
  const fontsRes = (xml.match(/<cellXfs\b[^>]*>[\s\S]*?<\/cellXfs>/) || [''])[0]
  const xfs = fontsRes.match(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g) || []
  return xfs.map((xf) => {
    const alignTag = (xf.match(/<alignment\b[^>]*\/?>/) || [''])[0]
    return {
      h: attr(alignTag, 'horizontal') || '',
      v: attr(alignTag, 'vertical') || '',
      wrap: attr(alignTag, 'wrapText') || ''
    }
  })
}

function parseXlsxColumns(xml) {
  const columns = []
  for (const tag of xml.match(/<col\b[^>]*\/?>/g) || []) {
    const min = Number(attr(tag, 'min') || 0)
    const max = Number(attr(tag, 'max') || min)
    const width = Number(attr(tag, 'width') || 0)
    for (let i = min; i <= max; i += 1) columns.push({ index: i, width })
  }
  return columns
}

function parseXlsxMerges(xml) {
  const list = []
  for (const tag of xml.match(/<mergeCell\b[^>]*\/?>/g) || []) {
    const ref = attr(tag, 'ref') || ''
    const [from, to] = ref.split(':')
    if (!from || !to) continue
    const [c1, r1] = splitRef(from)
    const [c2, r2] = splitRef(to)
    if (!c1 || !c2) continue
    list.push({ r: r1, c: c1, rs: Math.max(1, r2 - r1 + 1), cs: Math.max(1, c2 - c1 + 1) })
  }
  return list
}

function splitRef(ref) {
  const m = String(ref).match(/^([A-Z]+)(\d+)$/)
  return m ? [colNumber(m[1]), Number(m[2])] : [0, 0]
}

function cellText(cellBlock, type, shared) {
  if (type === 'inlineStr') {
    return (cellBlock.match(/<t\b[^>]*>([\s\S]*?)<\/t>/) || ['', ''])[1].replace(/<[^>]+>/g, '').trim()
  }
  const v = (cellBlock.match(/<v>([\s\S]*?)<\/v>/) || ['', ''])[1]
  if (v === '') return ''
  if (type === 's') return shared[Number(v)] || ''
  return v.trim()
}

/** A→1, B→2, AA→27 */
function colNumber(letters) {
  if (!letters) return 0
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}

/** 最小 zip 读取：解析中央目录，按需解压（只支持 store / deflate） */
function unzip(buf) {
  const entries = new Map()
  const eocd = findEocd(buf)
  const count = buf.readUInt16LE(eocd + 10)
  let offset = buf.readUInt32LE(eocd + 16)
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break
    const method = buf.readUInt16LE(offset + 10)
    const compSize = buf.readUInt32LE(offset + 20)
    const nameLen = buf.readUInt16LE(offset + 28)
    const extraLen = buf.readUInt16LE(offset + 30)
    const commentLen = buf.readUInt16LE(offset + 32)
    const localOffset = buf.readUInt32LE(offset + 42)
    const name = buf.slice(offset + 46, offset + 46 + nameLen).toString('utf8')
    entries.set(name, { method, compSize, localOffset })
    offset += 46 + nameLen + extraLen + commentLen
  }
  const read = (name) => {
    const entry = entries.get(name)
    if (!entry) return null
    const local = entry.localOffset
    const nameLen = buf.readUInt16LE(local + 26)
    const extraLen = buf.readUInt16LE(local + 28)
    const start = local + 30 + nameLen + extraLen
    const data = buf.slice(start, start + entry.compSize)
    if (entry.method === 0) return data
    if (entry.method === 8) return zlib.inflateRawSync(data)
    throw new Error('不支持的 zip 压缩方式: ' + entry.method + '（' + name + '）')
  }
  return {
    names: [...entries.keys()],
    text: (name) => {
      const data = read(name)
      return data ? data.toString('utf8') : null
    }
  }
}

function findEocd(buf) {
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 65558; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i
  }
  throw new Error('不是有效的 zip（找不到中央目录结束标记）')
}

// ---------------------------------------------------------------- 公共收尾

/** 补齐列宽比例、行列数、按行排序列 */
function finish({ sheetName, columns, rows, merges }) {
  const colCount = rows.reduce((max, row) => Math.max(max, ...row.cells.map((cell) => cell.c + cell.cs - 1), 0), 0)
  const known = columns.map((col) => col.width).filter((w) => w > 0).sort((a, b) => a - b)
  const median = known.length ? known[Math.floor(known.length / 2)] : 8.43
  const widths = []
  for (let i = 1; i <= colCount; i += 1) {
    const hit = columns.find((col) => col.index === i)
    const declared = hit ? hit.width : 0
    // 3. xlsx 常只给有内容的列声明宽度：缺的按已知宽度中位数补，并标 estimated，避免比例出现 0%
    widths.push({ index: i, width: declared > 0 ? declared : median, estimated: !(declared > 0) })
  }
  const total = widths.reduce((a, w) => a + (w.width || 0), 0) || 1
  const columnRatio = widths.map((w) => Number(((w.width / total) * 100).toFixed(2)))
  // 2. 去掉首列（段名列）后的段内比例：票面类布局里数据格都在段内，这份比例直接拿去当 grid-template-columns
  const bodyTotal = widths.slice(1).reduce((a, w) => a + (w.width || 0), 0) || 1
  const columnRatioBody = widths.slice(1).map((w) => Number(((w.width / bodyTotal) * 100).toFixed(2)))
  rows.forEach((row) => row.cells.sort((a, b) => a.c - b.c))
  return {
    sheetName,
    columns: widths,
    columnRatio,
    columnRatioBody,
    rowCount: rows.length,
    colCount,
    merges,
    rows
  }
}

/**
 * 标签 → 值列候选：只做提示，不做判断。
 * 规则：文本以 ：/: 结尾、或落在最常见的标签列（该列出现次数最多）时，认为它是标签，值在右一格。
 */
function collectPairs(rows) {
  // 4. 判断哪几列是「标签列」：该列里绝大多数格子是短文本、不含数字
  const isLabelish = (txt) => txt.length > 0 && txt.length <= 12 && !/\d/.test(txt)
  const stat = {}
  for (const row of rows) {
    for (const cell of row.cells) {
      const item = stat[cell.c] || (stat[cell.c] = { total: 0, label: 0 })
      if (!cell.text) continue
      item.total += 1
      if (isLabelish(cell.text)) item.label += 1
    }
  }
  const labelColumns = Object.entries(stat)
    .filter(([, v]) => v.total >= 3 && v.label / v.total >= 0.6)
    .map(([c]) => Number(c))
  const pairs = []
  const looksLikeValue = (text) => /^\d|^\d{4}-\d{2}-\d{2}|[*_*]|^\d{11}$/.test(text)
  for (const row of rows) {
    for (const cell of row.cells) {
      if (!cell.text || cell.cs > 1) continue
      if (looksLikeValue(cell.text) || !isLabelish(cell.text)) continue
      const endsWithColon = /[：:]$/.test(cell.text)
      const looksLabel = endsWithColon || labelColumns.includes(cell.c)
      if (!looksLabel) continue
      const valueCell = row.cells.find((x) => x.c === cell.c + 1)
      // 右一格若本身也是标签（以冒号结尾），说明这是排版用的表头，不算键值对
      if (valueCell && /[：:]$/.test(valueCell.text)) continue
      pairs.push({
        r: row.r,
        labelCol: cell.c,
        label: cell.text.slice(0, 30),
        valueCol: cell.c + 1,
        value: valueCell ? valueCell.text.slice(0, 40) : ''
      })
    }
  }
  return pairs
}

/** 控制台概览：先列 sheet 清单，再逐行打印每个取到的 sheet 的格子（合并用 +n / vN 标出） */
function printOverview(payload) {
  console.log('来源   ' + payload.source)
  console.log('格式   ' + payload.format)
  console.log('sheet  ' + payload.sheetIndex.map((s) => '#' + s.index + ' ' + s.name + '（' + s.rowCount + '×' + s.colCount + '，合并 ' + s.merges + '）').join('   '))
  for (const sheet of payload.sheets) {
    console.log('')
    console.log('=== ' + (sheet.sheetName || '(未命名)') + '  ' + sheet.rowCount + ' 行 × ' + sheet.colCount + ' 列 · 合并 ' + sheet.merges.length + ' 处')
    console.log('列宽   ' + sheet.columns.map((c) => 'C' + c.index + '=' + c.width).join('  '))
    console.log('比例   ' + sheet.columnRatio.map((r, i) => 'C' + (i + 1) + '=' + r + '%').join('  '))
    console.log('段内   ' + sheet.columnRatioBody.map((r, i) => 'C' + (i + 2) + '=' + r + '%').join('  '))
    for (const row of sheet.rows) {
      const parts = row.cells.map((cell) => {
        const span = cell.cs > 1 ? '+' + (cell.cs - 1) : ''
        const down = cell.rs > 1 ? 'v' + (cell.rs - 1) : ''
        const text = cell.text ? '=' + cell.text.replace(/\s+/g, ' ').slice(0, 24) : ''
        return 'C' + cell.c + span + down + text
      })
      console.log('R' + String(row.r).padEnd(3) + parts.join('  '))
    }
  }
}

/** 读 XML 属性 */
function attr(source, name) {
  if (!source) return ''
  const hit = source.match(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '="([^"]*)"'))
  return hit ? hit[1] : ''
}
