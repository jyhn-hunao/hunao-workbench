// requirement-store.js —— 程序开发场景「需求记录」的 SQLite 数据面（2026-11-30）
//
// 定位：个人需求台账，不是工作台记忆。
//   · 只存「这次要做什么、涉及哪些表、怎么验收」，不参与场景记忆 / 每轮注入；
//   · 界面在程序开发场景右侧工具条的「需求」按钮（左侧抽屉 cd-req），数据落 外壳\data\需求库.db。
//
// 为什么是 node:sqlite：
//   · 当前工作台 Electron 43 内置 Node 24.18，node:sqlite 可用（与 social-profile-store.js 同一套做法）；
//   · 不引 better-sqlite3 等原生依赖，换机器 / 升级引擎不用重新编译。
// 设计口径：
//   · 模板固定 7 段（TEMPLATE 唯一真源，渲染层经 req:meta 读取，不在渲染器里再抄一份）；
//   · 降偏差字段齐全：完成定义 / 不可动清单 / 迁移与回滚 / 变更记录，和 3 条核心要求一样必录；
//   · 相关表既存结构化字段（tables_json），也存粘贴的完整 SQL（tables_sql），两样都不丢；
//     完整 SQL 由 requirement-sql.js 自动识别成表 / 字段，界面不用逐字段手填；
//   · UI 参考图是可选字段（ui_json）：有界面稿 / 截图的需求才传，纯逻辑需求可以不传；
//     图片作为工作台数据复制进 外壳\data\需求附件\<需求编号>\（草稿期先落 草稿-xxx\，落库时整组挪进编号目录），
//     库里只存相对路径与说明；复制提示词只给「图片目录」+ 文件名，用户不用自己建文件夹；
//   · 编号按天递增：REQ-YYYYMMDD-NN，人一眼能看出是哪天提的。
'use strict'

const fs = require('fs')
const path = require('path')
const { parseSql } = require('./requirement-sql')

const DB_NAME = '需求库.db'
const STATUSES = ['待开发', '开发中', '待验收', '已完成', '搁置', '取消']
const PRIORITIES = ['P0', 'P1', 'P2', 'P3']
// UI 参考图：可选。文件按需求分文件夹放 外壳\data\需求附件\<编号>\，库里只存相对路径（换盘 / 搬目录不会挂）
const IMG_DIRNAME = '需求附件'
const IMG_MAX_COUNT = 12
const IMG_MAX_BYTES = 20 * 1024 * 1024
const IMG_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']

// 需求模板：7 段。面板新增时按它铺表单，模板\需求模板.md 是同一份内容的人读版。
const TEMPLATE = {
  version: 4,
  sections: [
    { key: 'basic', no: '①', name: '基本信息', hint: '标题、项目、模块、优先级、状态；编号自动生成' },
    { key: 'background', no: '②', name: '背景与目标', hint: '现状问题 / 为什么要做；做完后能干什么；范围外不做什么' },
    { key: 'features', no: '③', name: '功能点', hint: '一行一条，写成 F1 [必须] …；优先级用 必须 / 应该 / 可选' },
    { key: 'tables', no: '④', name: '相关表（必填）', hint: '直接粘贴完整 SQL（一张或多张表）自动识别；识别结果可展开改，也可手动补；另填迁移 SQL 与回滚 SQL' },
    { key: 'acceptance', no: '⑤', name: '验收标准', hint: 'A1（对应 F1）正常 / 边界 / 异常，每条能判真假；再写完成定义' },
    { key: 'impact', no: '⑥', name: '影响面与风险', hint: '涉及文件与接口；不可动清单；风险与回滚' },
    { key: 'note', no: '⑦', name: '备注', hint: '变更记录：谁改了什么、为什么改' }
  ],
  placeholders: {
    title: '一句话说清要做什么，例如「需求记录支持按项目筛选」',
    background: '现状是什么、哪里不好用、为什么现在要做',
    goal: '做完之后用户能干什么（可观测的结果）',
    out_scope: '这次明确不做的部分，防止范围膨胀；只做一半时先做哪半',
    features: '一行一条：\nF1 [必须] 列表支持按状态筛选\nF2 [应该] 点条目进入编辑\nF3 [可选] 支持导出 JSON',
    acceptance: 'A1（对应 F1）：点「需求」按钮，左侧抽屉打开，列表默认按更新时间倒序\nA2（对应 F1·边界）：没有需求时显示「还没有需求」，不报错\nA3（对应 F2·异常）：写库失败时顶栏提示原因，原数据不丢',
    dod: '什么算做完：\n- 自检命令：node 外壳\\scripts\\test.mjs 全绿\n- 手点路径：程序开发 → 右侧「需求」→ 新建 → 保存 → 列表出现\n- 交付物：SQLite 表 + 面板 + 复制提示词按钮',
    impact: '涉及的文件 / 目录、接口、依赖；是否要迁移数据',
    invariants: '这次不许动的部分：\n- 现有右侧工具条按钮与顺序\n- 其它场景的 JSON 与会话绑定\n- 已有表结构（除本需求列出的迁移）',
    risk: '可能踩的坑、回滚方式、对现有功能的影响',
    migration_sql: '-- 迁移（可执行、可回滚）\nALTER TABLE ...\n\n-- 回滚\nALTER TABLE ...',
    changes: '2026-11-30 初稿（提出人）：…'
  },
  // ① 里的可选字段：有界面稿 / 截图的需求才传，纯逻辑需求空着不影响保存
  images: {
    key: 'ui',
    label: 'UI 参考图（可选）',
    hint: '要还原界面的需求传截图 / 设计稿；纯逻辑需求可以不传。图片作为工作台数据存进 外壳\\data\\需求附件\\<需求编号>，复制提示词时只给图片目录 + 文件名。',
    max: IMG_MAX_COUNT,
    maxBytes: IMG_MAX_BYTES,
    exts: IMG_EXTS.slice()
  }
}

const TEXT_FIELDS = ['title', 'project', 'project_name', 'module', 'priority', 'status',
  'background', 'goal', 'out_scope', 'features', 'acceptance', 'dod', 'impact', 'invariants',
  'risk', 'note', 'changes', 'tables_sql', 'migration_sql', 'rollback_sql']

// 建表后补列：老库（本功能上线前的测试库）也能直接升级，不用删库
const EXTRA_COLUMNS = [
  ['dod', "TEXT NOT NULL DEFAULT ''"],
  ['invariants', "TEXT NOT NULL DEFAULT ''"],
  ['changes', "TEXT NOT NULL DEFAULT ''"],
  ['migration_sql', "TEXT NOT NULL DEFAULT ''"],
  ['rollback_sql', "TEXT NOT NULL DEFAULT ''"],
  ['ui_json', "TEXT NOT NULL DEFAULT '[]'"]
]

function str(v, max) {
  return String(v == null ? '' : v).slice(0, max || 20000)
}

function nowMs() { return Date.now() }

// 未填项目在筛选里需要一个独立取值：空字符串已经被「全部项目」占用
const NO_PROJECT = '__none__'

function dayKey(ts) {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return String(d.getFullYear()) + p(d.getMonth() + 1) + p(d.getDate())
}

// 相关表：只接受数组；每张表归一成 { name, action, indexes, fields[] }，坏数据不抛错
function normTables(raw) {
  let arr = raw
  if (typeof arr === 'string') {
    try { arr = JSON.parse(arr) } catch (e) { arr = [] }
  }
  if (!Array.isArray(arr)) return []
  return arr.slice(0, 50).map(function (t) {
    const o = t && typeof t === 'object' ? t : {}
    const fields = Array.isArray(o.fields) ? o.fields.slice(0, 80) : []
    return {
      name: str(o.name, 120),
      action: ['新建', '改字段', '仅关联'].indexOf(str(o.action)) >= 0 ? str(o.action) : '新建',
      indexes: str(o.indexes, 2000),
      source: o.source === 'sql' ? 'sql' : 'manual',
      fields: fields.map(function (f) {
        const x = f && typeof f === 'object' ? f : {}
        return {
          name: str(x.name, 120),
          type: str(x.type, 80),
          required: !!x.required,
          def: str(x.def, 120),
          desc: str(x.desc, 500)
        }
      })
    }
  })
}

// UI 参考图：只接受数组；坏数据不抛错。只保留可识别字段，path / thumbPath 是读出来时才算的绝对路径。
function normUi(raw) {
  let arr = raw
  if (typeof arr === 'string') {
    try { arr = JSON.parse(arr) } catch (e) { arr = [] }
  }
  if (!Array.isArray(arr)) return []
  return arr.slice(0, IMG_MAX_COUNT).map(function (v) {
    const o = v && typeof v === 'object' ? v : {}
    return {
      id: str(o.id, 80),
      name: str(o.name, 200),
      rel: str(o.rel, 300),
      thumb_rel: str(o.thumb_rel, 300),
      note: str(o.note, 200),
      size: Math.max(0, Number(o.size) || 0),
      w: Math.max(0, Number(o.w) || 0),
      h: Math.max(0, Number(o.h) || 0),
      added_at: Math.max(0, Number(o.added_at) || 0)
    }
  }).filter(function (o) { return !!o.rel })
}

// 时间轴桶：月 / 周（周一起）/ 日，边界都是本地时间；end 为开区间
function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

function startOfWeek(d) {
  const s = startOfDay(d)
  const offset = (s.getDay() + 6) % 7
  s.setDate(s.getDate() - offset)
  return s
}

function startOfMonth(d) {
  return new Date(d.getFullYear(), d.getMonth(), 1)
}

function pad2(n) { return String(n).padStart(2, '0') }

function buildBuckets(grain, now) {
  const list = []
  if (grain === 'day') {
    const base = startOfDay(now)
    for (let i = 29; i >= 0; i--) {
      const start = new Date(base.getFullYear(), base.getMonth(), base.getDate() - i)
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1)
      list.push({
        key: String(start.getFullYear()) + '-' + pad2(start.getMonth() + 1) + '-' + pad2(start.getDate()),
        label: pad2(start.getMonth() + 1) + '-' + pad2(start.getDate()),
        start: start.getTime(), end: end.getTime(), total: 0, byStatus: {}
      })
    }
    return list
  }
  if (grain === 'week') {
    const base = startOfWeek(now)
    for (let i = 11; i >= 0; i--) {
      const start = new Date(base.getFullYear(), base.getMonth(), base.getDate() - (i * 7))
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7)
      list.push({
        key: String(start.getFullYear()) + '-' + pad2(start.getMonth() + 1) + '-' + pad2(start.getDate()),
        label: pad2(start.getMonth() + 1) + '-' + pad2(start.getDate()),
        start: start.getTime(), end: end.getTime(), total: 0, byStatus: {}
      })
    }
    return list
  }
  const base = startOfMonth(now)
  for (let i = 11; i >= 0; i--) {
    const start = new Date(base.getFullYear(), base.getMonth() - i, 1)
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 1)
    list.push({
      key: String(start.getFullYear()) + '-' + pad2(start.getMonth() + 1),
      label: String(start.getFullYear()).slice(2) + '-' + pad2(start.getMonth() + 1),
      start: start.getTime(), end: end.getTime(), total: 0, byStatus: {}
    })
  }
  return list
}

function createService(ctx) {
  const dataDir = path.resolve(String((ctx && ctx.dataDir) || '.'))
  const log = (ctx && ctx.log) || function () {}
  let db = null

  function dbFile() { return path.join(dataDir, DB_NAME) }

  // ---------- UI 参考图：按需求分文件夹落在 外壳\data\需求附件\<编号>，库里只存相对路径 ----------
  // 文件夹名只留能当目录名的字符；点开头（. / ..）会让 path.join 越级，直接剥掉
  function safeFolder(name, fallback) {
    const s = String(name || '')
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/^\.+/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 48)
    return s || String(fallback || '')
  }

  // 已保存的需求用编号当文件夹（REQ-20261130-01），认不出来退回 需求-<id>
  function folderOfRow(row) {
    return safeFolder(row && row.code, '') || ('需求-' + String((row && row.id) || 0))
  }

  // 还没保存的新需求：先落 草稿-xxx，落库时整组挪进编号目录
  function newDraftFolder() {
    return '草稿-' + nowMs().toString(36) + '-' + Math.random().toString(36).slice(2, 6)
  }

  function imgDir(folder) {
    const f = safeFolder(folder, '')
    return f ? path.join(dataDir, IMG_DIRNAME, f) : path.join(dataDir, IMG_DIRNAME)
  }

  function relOf(name, folder) {
    const f = safeFolder(folder, '')
    return IMG_DIRNAME + (f ? '/' + f : '') + '/' + String(name || '')
  }

  // 相对路径 → 绝对路径；防止 ../ 越出 data 目录（库里的坏数据不信任）
  function pathOf(rel) {
    const base = path.resolve(dataDir)
    const full = path.resolve(base, String(rel || ''))
    if (full !== base && full.indexOf(base + path.sep) !== 0) return ''
    return full
  }

  function hasFile(p) { try { return !!p && fs.existsSync(p) } catch (e) { return false } }

  // 读出来时才补绝对路径；缩略图没生成（或已被清掉）就不给 thumbPath，界面退回原图
  function uiEntryOf(e) {
    const thumb = e && e.thumb_rel ? pathOf(e.thumb_rel) : ''
    return Object.assign({}, e, {
      path: e ? pathOf(e.rel) : '',
      thumbPath: hasFile(thumb) ? thumb : ''
    })
  }

  function newImageId() {
    return 'img-' + nowMs().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
  }

  // 单张图：查格式 / 大小 → 复制进需求文件夹 → 给出待生成的缩略图路径（thumb_rel 先写好，文件由主进程补）
  function importOne(src, skipped, folder) {
    const file = String(src || '').trim()
    const name = path.basename(file)
    if (!file) return null
    const ext = path.extname(name).toLowerCase()
    if (IMG_EXTS.indexOf(ext) < 0) {
      skipped.push(name + '：不是支持的图片格式（' + IMG_EXTS.join(' / ') + '）')
      return null
    }
    let st = null
    try { st = fs.statSync(file) } catch (e) { st = null }
    if (!st || !st.isFile()) { skipped.push(name + '：文件不存在或读不到'); return null }
    if (st.size > IMG_MAX_BYTES) {
      skipped.push(name + '：超过 ' + Math.round(IMG_MAX_BYTES / 1048576) + ' MB，先压缩再传')
      return null
    }
    try {
      fs.mkdirSync(imgDir(folder), { recursive: true })
      const id = newImageId()
      // 存盘名保留原名（去掉 Windows 非法字符），前缀 id 防重名；方便直接在图片目录里认图
      const stem = name.slice(0, name.length - ext.length).replace(/[\\/:*?"<>|]/g, '_').slice(0, 70) || 'image'
      const stored = id + '-' + stem + ext
      fs.copyFileSync(file, path.join(imgDir(folder), stored))
      return {
        id: id,
        name: name,
        rel: relOf(stored, folder),
        thumb_rel: relOf('thumb-' + id + '.png', folder),
        note: '',
        size: st.size,
        w: 0,
        h: 0,
        added_at: nowMs()
      }
    } catch (e) {
      skipped.push(name + '：复制失败 ' + String((e && e.message) || e))
      return null
    }
  }

  // paths 是用户拖 / 选的图；folder 是目标文件夹（草稿期由界面给 草稿-xxx，没给就现生成一个）
  function importImages(paths, folder) {
    const f = safeFolder(folder, '') || newDraftFolder()
    const list = (Array.isArray(paths) ? paths : []).slice(0, IMG_MAX_COUNT)
    const skipped = []
    const images = []
    list.forEach(function (p) {
      const e = importOne(p, skipped, f)
      if (e) images.push(e)
    })
    return { images: images, skipped: skipped, folder: f, dir: imgDir(f) }
  }

  // 剪贴板里的图（主进程已经转成 PNG buffer）：落盘一份，供新 / 旧需求共用
  function importBuffer(buf, ext, name, folder) {
    if (!buf || !buf.length) return { ok: false, err: '剪贴板里没有图片' }
    let e2 = String(ext || '').toLowerCase()
    if (e2.charAt(0) !== '.') e2 = '.' + e2
    if (IMG_EXTS.indexOf(e2) < 0) e2 = '.png'
    if (buf.length > IMG_MAX_BYTES) return { ok: false, err: '图片超过 ' + Math.round(IMG_MAX_BYTES / 1048576) + ' MB，先压缩再传' }
    const f = safeFolder(folder, '') || newDraftFolder()
    try {
      fs.mkdirSync(imgDir(f), { recursive: true })
      const id = newImageId()
      const label = str(name, 160) || (id + e2)
      const base = path.basename(label)
      const extOf = path.extname(base) || e2
      const stem = base.slice(0, base.length - path.extname(base).length).replace(/[\\/:*?"<>|]/g, '_').slice(0, 70) || 'image'
      const stored = id + '-' + stem + extOf
      fs.writeFileSync(path.join(imgDir(f), stored), buf)
      return {
        ok: true,
        folder: f,
        dir: imgDir(f),
        image: {
          id: id,
          name: label,
          rel: relOf(stored, f),
          thumb_rel: relOf('thumb-' + id + '.png', f),
          note: '',
          size: buf.length,
          w: 0,
          h: 0,
          added_at: nowMs()
        }
      }
    } catch (e) {
      return { ok: false, err: '图片保存失败：' + String((e && e.message) || e) }
    }
  }

  // 把一张图挪进目标文件夹；挪不动就返回空串、保留原 rel（图不会丢）
  function moveFile(rel, folder) {
    const p = rel ? pathOf(rel) : ''
    if (!p || !fs.existsSync(p)) return ''
    const destDir = imgDir(folder)
    const dest = path.join(destDir, path.basename(p))
    if (path.resolve(p).toLowerCase() === path.resolve(dest).toLowerCase()) return rel
    try {
      fs.mkdirSync(destDir, { recursive: true })
      if (fs.existsSync(dest)) {
        // 目标已有同名文件（理论上不会，图名带唯一 id）：保留原位，不覆盖别人的图
        log('[req] 图片目标同名，保留原位：' + dest)
        return ''
      }
      fs.renameSync(p, dest)
      return relOf(path.basename(p), folder)
    } catch (e) {
      log('[req] 图片挪进需求文件夹失败（保留原位）：' + String((e && e.message) || e))
      return ''
    }
  }

  // 文件挪走后顺手收掉空文件夹（草稿-xxx）；附件根目录与还有图的目录都不动
  function dropEmptyDirOf(rel) {
    const p = rel ? pathOf(rel) : ''
    if (!p) return
    const dir = path.dirname(p)
    if (dir === path.resolve(imgDir(''))) return
    try { fs.rmdirSync(dir) } catch (e) { /* 非空 / 不存在，算了 */ }
  }

  // 一组图整体挪进 folder（草稿 → 需求编号；老平铺 → 文件夹），返回同一批条目
  function moveInto(entries, folder) {
    const f = safeFolder(folder, '')
    if (!f) return entries || []
    ;(entries || []).forEach(function (e) {
      if (!e) return
      const oldRel = e.rel
      const nr = moveFile(oldRel, f)
      if (nr) { e.rel = nr; dropEmptyDirOf(oldRel) }
      const nt = moveFile(e.thumb_rel, f)
      if (nt) e.thumb_rel = nt
    })
    return entries || []
  }

  // 删需求时顺手清文件；草稿里的引用不管（草稿会跟着需求一起清）
  function removeImageFiles(entries) {
    ;(entries || []).forEach(function (e) {
      ;[e && e.rel, e && e.thumb_rel].forEach(function (rel) {
        const p = rel ? pathOf(rel) : ''
        if (!p) return
        try { fs.unlinkSync(p) } catch (err) { /* 文件已经不在了就算了 */ }
      })
      if (e && e.rel) dropEmptyDirOf(e.rel)
    })
  }

  // 往已有需求追加图（DSH 工具用；界面走「先加图、再随整条保存」）
  function addImages(id, paths) {
    const rid = Number(id) || 0
    if (!rid) return { ok: false, err: '先保存需求，再往这条需求里加图' }
    const d = open()
    const row = d.prepare('SELECT id, code, ui_json FROM requirements WHERE id = ?').get(rid)
    if (!row) return { ok: false, err: '没有这条需求（可能已被删除）' }
    const folder = folderOfRow(row)
    const cur = moveInto(normUi(row.ui_json), folder)   // 早先平铺在附件根的图顺手归位
    const room = IMG_MAX_COUNT - cur.length
    if (room <= 0) return { ok: false, err: '一条需求最多 ' + IMG_MAX_COUNT + ' 张参考图，先删掉一些再加' }
    const r = importImages((Array.isArray(paths) ? paths : []).slice(0, room), folder)
    if (!r.images.length) return { ok: false, err: r.skipped.join('；') || '没有可加入的图片', skipped: r.skipped }
    const next = cur.concat(r.images)
    d.prepare('UPDATE requirements SET ui_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(next), nowMs(), rid)
    return { ok: true, id: rid, images: next.map(uiEntryOf), added: r.images.length, skipped: r.skipped, folder: folder, dir: imgDir(folder) }
  }

  // 懒打开：启动 / 启动冒烟都不建库文件，第一次真正读写才落盘
  function open() {
    if (db) return db
    let DatabaseSync
    try {
      ({ DatabaseSync } = require('node:sqlite'))
    } catch (e) {
      throw new Error('当前 Node 不支持 node:sqlite：' + String((e && e.message) || e))
    }
    fs.mkdirSync(dataDir, { recursive: true })
    db = new DatabaseSync(dbFile())
    db.exec('PRAGMA journal_mode=WAL')
    db.exec('PRAGMA synchronous=NORMAL')
    db.exec('PRAGMA busy_timeout=5000')
    ensure(db)
    log('[req] 需求库已打开：' + dbFile())
    return db
  }

  // 1. 建表：字段顺序与 INSERT / UPDATE 一一对应，改这里必须同步改 SQL
  // 2. 补列：老库只加列、不动数据
  function ensure(d) {
    d.exec([
      'CREATE TABLE IF NOT EXISTS requirements (',
      '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
      '  code TEXT NOT NULL UNIQUE,',
      '  title TEXT NOT NULL,',
      '  project TEXT NOT NULL DEFAULT \'\',',
      '  project_name TEXT NOT NULL DEFAULT \'\',',
      '  module TEXT NOT NULL DEFAULT \'\',',
      '  priority TEXT NOT NULL DEFAULT \'P2\',',
      '  status TEXT NOT NULL DEFAULT \'待开发\',',
      '  background TEXT NOT NULL DEFAULT \'\',',
      '  goal TEXT NOT NULL DEFAULT \'\',',
      '  out_scope TEXT NOT NULL DEFAULT \'\',',
      '  features TEXT NOT NULL DEFAULT \'\',',
      '  acceptance TEXT NOT NULL DEFAULT \'\',',
      '  dod TEXT NOT NULL DEFAULT \'\',',
      '  impact TEXT NOT NULL DEFAULT \'\',',
      '  invariants TEXT NOT NULL DEFAULT \'\',',
      '  risk TEXT NOT NULL DEFAULT \'\',',
      '  note TEXT NOT NULL DEFAULT \'\',',
      '  changes TEXT NOT NULL DEFAULT \'\',',
      '  tables_json TEXT NOT NULL DEFAULT \'[]\',',
      '  tables_sql TEXT NOT NULL DEFAULT \'\',',
      '  migration_sql TEXT NOT NULL DEFAULT \'\',',
      '  rollback_sql TEXT NOT NULL DEFAULT \'\',',
      '  ui_json TEXT NOT NULL DEFAULT \'[]\',',
      '  created_at INTEGER NOT NULL DEFAULT 0,',
      '  updated_at INTEGER NOT NULL DEFAULT 0',
      ')',
      ';',
      'CREATE INDEX IF NOT EXISTS requirements_updated ON requirements(updated_at DESC);',
      'CREATE INDEX IF NOT EXISTS requirements_status ON requirements(status);',
      'CREATE INDEX IF NOT EXISTS requirements_project ON requirements(project);',
      // 草稿：编辑中但还没点保存的内容（含新建未落库的整条），和正式需求分开存
      'CREATE TABLE IF NOT EXISTS drafts (',
      '  key TEXT PRIMARY KEY,',
      '  kind TEXT NOT NULL DEFAULT \'\',',
      '  ref_id INTEGER NOT NULL DEFAULT 0,',
      '  payload TEXT NOT NULL DEFAULT \'{}\',',
      '  updated_at INTEGER NOT NULL DEFAULT 0',
      ');',
      'CREATE TABLE IF NOT EXISTS draft_state (',
      '  k TEXT PRIMARY KEY,',
      '  v TEXT NOT NULL DEFAULT \'\'',
      ');'
    ].join('\n'))
    // 给老库补列：PRAGMA 报的列名里没有就 ALTER（只加不删，失败只记日志不拖垮打开）
    try {
      const cols = d.prepare('PRAGMA table_info(requirements)').all().map(function (r) { return String(r.name) })
      EXTRA_COLUMNS.forEach(function (c) {
        if (cols.indexOf(c[0]) < 0) d.exec('ALTER TABLE requirements ADD COLUMN ' + c[0] + ' ' + c[1])
      })
    } catch (e) {
      log('[req] 补列失败（不影响已有字段）：' + String((e && e.message) || e))
    }
  }

  function rowToObj(row) {
    if (!row) return null
    const o = {}
    Object.keys(row).forEach(function (k) { o[k] = row[k] })
    o.tables = normTables(row.tables_json)
    o.ui = normUi(row.ui_json).map(uiEntryOf)
    delete o.tables_json
    delete o.ui_json
    return o
  }

  function list(args) {
    const q = str(args && args.q, 200).trim()
    const status = str(args && args.status, 40).trim()
    const project = str(args && args.project, 500).trim()
    const from = Math.max(0, Number(args && args.from) || 0)
    const to = Math.max(0, Number(args && args.to) || 0)
    const d = open()
    const where = []
    const params = []
    if (status) { where.push('status = ?'); params.push(status) }
    if (project === NO_PROJECT) where.push("(project = '' OR project IS NULL)")
    else if (project) { where.push('project = ?'); params.push(project) }
    if (from) { where.push('created_at >= ?'); params.push(from) }
    if (to) { where.push('created_at < ?'); params.push(to) }
    if (q) {
      where.push('(title LIKE ? OR code LIKE ? OR module LIKE ? OR background LIKE ? OR features LIKE ?)')
      const like = '%' + q + '%'
      params.push(like, like, like, like, like)
    }
    const sql = 'SELECT id, code, title, project, project_name, module, priority, status, created_at, updated_at, tables_json, ui_json'
      + ' FROM requirements' + (where.length ? ' WHERE ' + where.join(' AND ') : '')
      + ' ORDER BY updated_at DESC, id DESC LIMIT 500'
    const stmt = d.prepare(sql)
    const rows = stmt.all.apply(stmt, params)   // all(...params)：参数个数随筛选变化
    return {
      ok: true,
      rows: rows.map(function (r) {
        return {
          id: Number(r.id),
          code: r.code,
          title: r.title,
          project: r.project,
          project_name: r.project_name,
          module: r.module,
          priority: r.priority,
          status: r.status,
          created_at: Number(r.created_at),
          updated_at: Number(r.updated_at),
          tableCount: normTables(r.tables_json).length,
          imageCount: normUi(r.ui_json).length
        }
      })
    }
  }

  function get(id) {
    const d = open()
    const row = d.prepare('SELECT * FROM requirements WHERE id = ?').get(Number(id) || 0)
    if (!row) return { ok: false, err: '没有这条需求（可能已被删除）' }
    return { ok: true, row: rowToObj(row) }
  }

  function nextCode(d) {
    const day = dayKey(nowMs())
    const prefix = 'REQ-' + day + '-'
    const row = d.prepare('SELECT COUNT(*) AS c FROM requirements WHERE code LIKE ?').get(prefix + '%')
    let n = Number((row && row.c) || 0) + 1
    for (let i = 0; i < 200; i++) {
      const code = prefix + String(n).padStart(2, '0')
      const hit = d.prepare('SELECT 1 AS x FROM requirements WHERE code = ?').get(code)
      if (!hit) return code
      n++
    }
    return prefix + String(nowMs()).slice(-6)
  }

  // 相关表兜底：界面已经识别过就用界面的；只贴了 SQL、表卡为空时，落库前再识别一次
  function tablesOf(p) {
    const list = normTables(p && p.tables)
    if (list.length) return list
    const sql = str(p && p.tables_sql)
    if (!sql.trim()) return []
    return normTables(parseSql(sql))
  }

  function cleanPayload(p) {
    const o = {}
    TEXT_FIELDS.forEach(function (k) { o[k] = str(p && p[k]) })
    o.title = o.title.trim()
    o.priority = PRIORITIES.indexOf(o.priority) >= 0 ? o.priority : 'P2'
    o.status = STATUSES.indexOf(o.status) >= 0 ? o.status : '待开发'
    o.tables_json = JSON.stringify(tablesOf(p))
    o.ui_json = JSON.stringify(normUi(p && p.ui))
    return o
  }

  // ---------- 草稿：编辑现场（key = "new" 或 "req:<id>"） ----------
  function setActiveDraft(d, key) {
    d.prepare('INSERT INTO draft_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run('active', String(key || ''))
  }

  // 丢掉草稿时，草稿里的图顺手清掉，不在 需求附件 里留孤儿
  // keepFiles=true 用于「刚落库 / 刚保存」的场合：图已经归需求所有，不能删
  function dropDraftFiles(payloadText) {
    try {
      const payload = JSON.parse(payloadText || '{}')
      removeImageFiles(normUi(payload && payload.ui))
    } catch (e) { /* 可静默：坏草稿不动文件，避免误删 */ }
  }

  // 某条已保存需求的草稿：只删「草稿里有、正式需求没引用」的图（编辑中加过但没保存的那些）
  function dropReqDraftFiles(d, key, payloadText) {
    try {
      const rid = Number(String(key || '').replace(/^req:/, '')) || 0
      const row = rid ? d.prepare('SELECT ui_json FROM requirements WHERE id = ?').get(rid) : null
      const keep = {}
      normUi(row && row.ui_json).forEach(function (e) {
        if (e.rel) keep[e.rel] = true
        if (e.thumb_rel) keep[e.thumb_rel] = true
      })
      const payload = JSON.parse(payloadText || '{}')
      const drop = []
      normUi(payload && payload.ui).forEach(function (e) {
        if (e.rel && !keep[e.rel]) drop.push({ rel: e.rel })
        if (e.thumb_rel && !keep[e.thumb_rel]) drop.push({ rel: e.thumb_rel })
      })
      removeImageFiles(drop)
    } catch (e) { log('[req] 清需求草稿图失败（保留文件）：' + String((e && e.message) || e)) }
  }

  function clearDraft(d, key, keepFiles) {
    const k = String(key || '')
    if (!k) return
    if (!keepFiles) {
      try {
        const row = d.prepare('SELECT payload FROM drafts WHERE key = ?').get(k)
        if (row) {
          if (k === 'new') dropDraftFiles(row.payload)
          else if (k.indexOf('req:') === 0) dropReqDraftFiles(d, k, row.payload)
        }
      } catch (e) { log('[req] 清草稿图失败（保留文件）：' + String((e && e.message) || e)) }
    }
    d.prepare('DELETE FROM drafts WHERE key = ?').run(k)
    const act = d.prepare('SELECT v FROM draft_state WHERE k = ?').get('active')
    if (act && String(act.v) === k) d.prepare('DELETE FROM draft_state WHERE k = ?').run('active')
  }

  // 1. 校验 key；2. 存整份编辑现场（还没落库的新需求也能存）；3. 记成当前活动草稿
  function draftSave(p) {
    const key = str(p && p.key, 160).trim()
    if (!key) return { ok: false, err: '草稿缺少 key' }
    const d = open()
    const payload = JSON.stringify((p && p.payload) || {})
    const refId = Number((p && p.refId) || 0)
    const kind = key === 'new' ? 'new' : 'req'
    const ts = nowMs()
    d.prepare('INSERT INTO drafts (key, kind, ref_id, payload, updated_at) VALUES (?, ?, ?, ?, ?)'
      + ' ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, ref_id = excluded.ref_id,'
      + ' payload = excluded.payload, updated_at = excluded.updated_at')
      .run(key, kind, refId, payload, ts)
    setActiveDraft(d, key)
    return { ok: true, updated_at: ts }
  }

  function draftGet(key) {
    const k = str(key, 160).trim()
    if (!k) return { ok: false, err: '草稿缺少 key' }
    const d = open()
    const row = d.prepare('SELECT * FROM drafts WHERE key = ?').get(k)
    if (!row) return { ok: false, err: '没有这条草稿' }
    let payload = {}
    try { payload = JSON.parse(row.payload) } catch (e) { payload = {} }
    // 草稿里的图也补绝对路径：重启后恢复现场，缩略图与「图片目录」行照样能用
    if (payload && Array.isArray(payload.ui)) payload.ui = normUi(payload.ui).map(uiEntryOf)
    return { ok: true, draft: { key: row.key, kind: row.kind, ref_id: Number(row.ref_id), payload: payload, updated_at: Number(row.updated_at) } }
  }

  function draftState() {
    const d = open()
    const rows = d.prepare('SELECT key, kind, ref_id, updated_at FROM drafts ORDER BY updated_at DESC').all()
    const act = d.prepare('SELECT v FROM draft_state WHERE k = ?').get('active')
    let active = null
    if (act && act.v) {
      const g = draftGet(act.v)
      if (g.ok) active = g.draft
    }
    return {
      ok: true,
      active: active,
      rows: rows.map(function (r) {
        return { key: r.key, kind: r.kind, ref_id: Number(r.ref_id), updated_at: Number(r.updated_at) }
      })
    }
  }

  function draftClear(key) {
    clearDraft(open(), key)
    return { ok: true }
  }

  // ---------- 草稿箱：列表 / 占用 / 批量清理 / 孤儿图片 ----------
  function activeDraftKey(d) {
    const act = d.prepare('SELECT v FROM draft_state WHERE k = ?').get('active')
    return act && act.v ? String(act.v) : ''
  }

  function draftPayloadOf(text) {
    try { return JSON.parse(text || '{}') } catch (e) { return {} }
  }

  // 一组 UI 图的文件占用；seen 用于跨草稿去重（同一张图可能同时被需求与草稿引用）
  function sumUiBytes(entries, seen) {
    let bytes = 0
    ;(entries || []).forEach(function (e) {
      const rel = e && e.rel
      if (!rel || (seen && seen[rel])) return
      if (seen) seen[rel] = true
      const p = pathOf(rel)
      try {
        const st = fs.statSync(p)
        if (st.isFile()) bytes += st.size
      } catch (err) { /* 可静默：文件不在了就不计入占用 */ }
    })
    return bytes
  }

  function dirStats(dir) {
    let bytes = 0
    let files = 0
    try {
      fs.readdirSync(dir, { withFileTypes: true }).forEach(function (it) {
        const p = path.join(dir, it.name)
        if (it.isDirectory()) {
          const sub = dirStats(p)
          bytes += sub.bytes
          files += sub.files
        } else if (it.isFile()) {
          files++
          try { bytes += fs.statSync(p).size } catch (err) { /* 可静默：读不到大小就不计 */ }
        }
      })
    } catch (e) { /* 可静默：目录不存在 / 没权限 */ }
    return { bytes: bytes, files: files }
  }

  // 孤儿图片：需求附件下 草稿-* 目录，既没被任何草稿引用、也没被任何需求引用。
  // 只在原始 JSON 文本里按目录名找引用（名字带随机串，撞车概率极低），坏 JSON 也不会误删。
  function draftOrphans(d) {
    const root = imgDir('')
    let ents = []
    try { ents = fs.readdirSync(root, { withFileTypes: true }) } catch (e) { ents = [] }
    const names = ents.filter(function (it) {
      return it.isDirectory() && /^草稿-/.test(it.name)
    }).map(function (it) { return it.name })
    if (!names.length) return { count: 0, bytes: 0, files: 0, dirs: [] }
    const refs = []
    try {
      d.prepare('SELECT payload FROM drafts').all().forEach(function (r) { refs.push(String(r.payload || '')) })
    } catch (e) { /* 可静默：草稿表还没建，按没有引用处理 */ }
    try {
      d.prepare('SELECT ui_json FROM requirements').all().forEach(function (r) { refs.push(String(r.ui_json || '')) })
    } catch (e) { /* 可静默：需求表还没建，按没有引用处理 */ }
    const text = refs.join('\n')
    const out = []
    names.forEach(function (name) {
      if (text.indexOf(name) >= 0) return
      const st = dirStats(path.join(root, name))
      out.push({ name: name, bytes: st.bytes, files: st.files })
    })
    return {
      count: out.length,
      bytes: out.reduce(function (n, it) { return n + it.bytes }, 0),
      files: out.reduce(function (n, it) { return n + it.files }, 0),
      dirs: out
    }
  }

  // 草稿箱一次拿全：每条草稿的标题 / 来源 / 占用 / 是否当前编辑，外加孤儿图片摘要
  function draftList() {
    const d = open()
    const act = activeDraftKey(d)
    const reqMap = {}
    d.prepare('SELECT id, code, title FROM requirements').all().forEach(function (r) {
      reqMap[Number(r.id)] = r
    })
    const rows = d.prepare('SELECT key, kind, ref_id, payload, updated_at FROM drafts ORDER BY updated_at DESC').all()
    const seenImg = {}
    const items = []
    let textBytes = 0
    rows.forEach(function (r) {
      const payload = draftPayloadOf(r.payload)
      const ui = normUi(payload && payload.ui)
      const refId = Number(r.ref_id) || 0
      const hit = r.kind === 'req' && refId ? reqMap[refId] : null
      ui.forEach(function (e) {
        const rel = e && e.rel
        if (rel && !seenImg[rel]) seenImg[rel] = true
      })
      const text = Buffer.byteLength(String(r.payload || ''), 'utf8')
      textBytes += text
      items.push({
        key: String(r.key),
        kind: r.kind === 'new' ? 'new' : 'req',
        ref_id: refId,
        updated_at: Number(r.updated_at) || 0,
        bytes: text,
        imageBytes: sumUiBytes(ui, null),
        imageCount: ui.length,
        title: str(payload && payload.title, 300).replace(/\s+/g, ' ').trim() || (hit ? String(hit.title || '') : ''),
        code: hit ? String(hit.code || '') : '',
        ref_title: hit ? String(hit.title || '') : '',
        missing: r.kind === 'req' && !hit,
        active: String(r.key) === act
      })
    })
    const imageBytes = Object.keys(seenImg).reduce(function (n, rel) {
      const p = pathOf(rel)
      try {
        const st = fs.statSync(p)
        return n + (st.isFile() ? st.size : 0)
      } catch (e) { /* 可静默：文件不在了 */ return n }
    }, 0)
    return {
      ok: true,
      rows: items,
      totals: {
        count: items.length,
        textBytes: textBytes,
        imageBytes: imageBytes,
        imageFiles: Object.keys(seenImg).length
      },
      orphans: draftOrphans(d)
    }
  }

  // 批量删草稿：keys 精确删 / before 删某时间之前 / all 全删。
  // keepActive=true 时跳过当前正在编辑的那条（「清理 7 天前」不碰用户正开着的现场）。
  function draftPurge(args) {
    const a = args || {}
    const d = open()
    const keys = Array.isArray(a.keys) ? a.keys.map(function (k) { return String(k) }) : []
    const before = Math.max(0, Number(a.before) || 0)
    const all = !!a.all
    const keepActive = !!a.keepActive
    const act = activeDraftKey(d)
    const rows = d.prepare('SELECT key, payload, updated_at FROM drafts').all()
    const pick = rows.filter(function (r) {
      const key = String(r.key)
      if (all) return true
      if (keys.length) return keys.indexOf(key) >= 0
      if (before) return (Number(r.updated_at) || 0) < before && (!keepActive || key !== act)
      return false
    })
    if (!pick.length) return { ok: true, removed: 0, bytes: 0, keys: [], dbFreed: 0 }
    const sizeFile = function () {
      try { return fs.statSync(dbFile()).size } catch (e) { return 0 }
    }
    const dbBefore = sizeFile()
    const seen = {}
    let bytes = 0
    pick.forEach(function (r) {
      const payload = draftPayloadOf(r.payload)
      bytes += Buffer.byteLength(String(r.payload || ''), 'utf8')
      normUi(payload && payload.ui).forEach(function (e) {
        const rel = e && e.rel
        if (!rel || seen[rel]) return
        seen[rel] = true
        const p = pathOf(rel)
        try {
          const st = fs.statSync(p)
          if (st.isFile()) bytes += st.size
        } catch (err) { /* 可静默：文件不在了就不计 */ }
      })
      clearDraft(d, String(r.key))
    })
    // 草稿里可能存过大段 SQL：删完压一次库，文件才会真的变小
    try { d.exec('VACUUM') } catch (e) { log('[req] 草稿清理后压库失败（不影响删除）：' + String((e && e.message) || e)) }
    return {
      ok: true,
      removed: pick.length,
      bytes: bytes,
      keys: pick.map(function (r) { return String(r.key) }),
      dbFreed: Math.max(0, dbBefore - sizeFile())
    }
  }

  // 清孤儿图片目录：只动 需求附件 下以 草稿- 开头、且此刻没人引用的目录（keepFolders 再兜一层）
  function draftPurgeOrphans(keepFolders) {
    const d = open()
    const keep = (Array.isArray(keepFolders) ? keepFolders : []).map(function (s) { return String(s || '') }).filter(Boolean)
    const o = draftOrphans(d)
    const root = path.resolve(imgDir(''))
    let removed = 0
    let bytes = 0
    o.dirs.forEach(function (it) {
      if (keep.indexOf(it.name) >= 0) return
      const full = path.resolve(path.join(root, it.name))
      if (full.indexOf(root + path.sep) !== 0) return
      try {
        fs.rmSync(full, { recursive: true, force: true })
        removed++
        bytes += it.bytes
      } catch (e) {
        log('[req] 清孤儿草稿图失败：' + full + ' · ' + String((e && e.message) || e))
      }
    })
    return { ok: true, removed: removed, bytes: bytes }
  }

  function create(payload) {
    const p = cleanPayload(payload || {})
    if (!p.title) return { ok: false, err: '标题必填：先用一句话说清要做什么' }
    const d = open()
    const code = nextCode(d)
    // 草稿期先加的图在 草稿-xxx：落库时整组挪进编号目录，之后提示词只给一个图片目录
    const uiJson = JSON.stringify(moveInto(normUi(payload && payload.ui), safeFolder(code)))
    const ts = nowMs()
    const stmt = d.prepare('INSERT INTO requirements (code, title, project, project_name, module, priority, status,'
      + ' background, goal, out_scope, features, acceptance, dod, impact, invariants, risk, note, changes,'
      + ' tables_json, tables_sql, migration_sql, rollback_sql, ui_json, created_at, updated_at)'
      + ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    const r = stmt.run(code, p.title, p.project, p.project_name, p.module, p.priority, p.status,
      p.background, p.goal, p.out_scope, p.features, p.acceptance, p.dod, p.impact, p.invariants,
      p.risk, p.note, p.changes, p.tables_json, p.tables_sql, p.migration_sql, p.rollback_sql, uiJson, ts, ts)
    clearDraft(d, 'new', true)   // 新需求已经落库，草稿使命结束；图可能刚挪走，别按草稿路径删文件
    return { ok: true, id: Number(r.lastInsertRowid), code: code }
  }

  function save(payload) {
    const id = Number((payload && payload.id) || 0)
    if (!id) return create(payload)
    const p = cleanPayload(payload || {})
    if (!p.title) return { ok: false, err: '标题必填：先用一句话说清要做什么' }
    const d = open()
    const hit = d.prepare('SELECT code FROM requirements WHERE id = ?').get(id)
    if (!hit) return { ok: false, err: '这条需求已经不在了（可能被删除），刷新列表后再试' }
    // 图片统一挪进 <编号> 文件夹（草稿转正 / 老数据 / 图直接加的都在这里归位）
    const uiJson = JSON.stringify(moveInto(normUi(payload && payload.ui), folderOfRow({ id: id, code: hit.code })))
    const ts = nowMs()
    d.prepare('UPDATE requirements SET title = ?, project = ?, project_name = ?, module = ?, priority = ?, status = ?,'
      + ' background = ?, goal = ?, out_scope = ?, features = ?, acceptance = ?, dod = ?, impact = ?, invariants = ?,'
      + ' risk = ?, note = ?, changes = ?, tables_json = ?, tables_sql = ?, migration_sql = ?, rollback_sql = ?,'
      + ' ui_json = ?, updated_at = ? WHERE id = ?')
      .run(p.title, p.project, p.project_name, p.module, p.priority, p.status,
        p.background, p.goal, p.out_scope, p.features, p.acceptance, p.dod, p.impact, p.invariants,
        p.risk, p.note, p.changes, p.tables_json, p.tables_sql, p.migration_sql, p.rollback_sql,
        uiJson, ts, id)
    clearDraft(d, 'req:' + id, true)   // 已保存：草稿里的图都归需求，别按草稿路径删
    return { ok: true, id: id }
  }

  function remove(id) {
    const d = open()
    const rid = Number(id) || 0
    const key = 'req:' + rid
    const row = d.prepare('SELECT id, code, ui_json FROM requirements WHERE id = ?').get(rid)
    const r = d.prepare('DELETE FROM requirements WHERE id = ?').run(rid)
    if (!Number(r.changes)) return { ok: false, err: '删不掉：这条需求可能已经不存在' }
    if (row) {
      removeImageFiles(normUi(row.ui_json))
      // 整条需求删掉：它的图片文件夹一起收掉（含之前「只移除引用、文件仍在」留下的图）
      const dir = imgDir(folderOfRow(row))
      if (path.resolve(dir) !== path.resolve(imgDir(''))) {
        try { fs.rmSync(dir, { recursive: true, force: true }) } catch (e) {
          log('[req] 删需求时清图片文件夹失败：' + String((e && e.message) || e))
        }
      }
    }
    clearDraft(d, key)
    return { ok: true }
  }

  function stats() {
    const d = open()
    const rows = d.prepare('SELECT status, COUNT(*) AS c FROM requirements GROUP BY status').all()
    const by = {}
    rows.forEach(function (r) { by[r.status] = Number(r.c) })
    const total = d.prepare('SELECT COUNT(*) AS c FROM requirements').get()
    return { ok: true, total: Number((total && total.c) || 0), byStatus: by }
  }

  // 需求脉搏：只按搜索词取数，状态 / 项目筛选留给界面做高亮和联动，
  // 这样点完柱子后图表不会只剩一根柱，仍能看出全局位置。
  function analytics(args) {
    const q = str(args && args.q, 200).trim()
    const grain = ['day', 'week', 'month'].indexOf(str(args && args.grain, 10)) >= 0
      ? str(args && args.grain, 10) : 'month'
    const d = open()
    const where = []
    const params = []
    if (q) {
      where.push('(title LIKE ? OR code LIKE ? OR module LIKE ? OR background LIKE ? OR features LIKE ?)')
      const like = '%' + q + '%'
      params.push(like, like, like, like, like)
    }
    const sql = 'SELECT status, project, project_name, created_at, updated_at FROM requirements'
      + (where.length ? ' WHERE ' + where.join(' AND ') : '')
    const stmt = d.prepare(sql)
    const rows = stmt.all.apply(stmt, params)
    const now = nowMs()
    const buckets = buildBuckets(grain, new Date(now))
    const byStatus = {}
    STATUSES.forEach(function (s) { byStatus[s] = 0 })
    const projectMap = {}
    let minCreated = 0
    let maxCreated = 0
    let recent30 = 0
    let bucketTotal = 0

    rows.forEach(function (r) {
      const ts = Number(r.created_at) || Number(r.updated_at) || 0
      const st = str(r.status, 40) || '待开发'
      byStatus[st] = (byStatus[st] || 0) + 1
      if (ts) {
        if (!minCreated || ts < minCreated) minCreated = ts
        if (!maxCreated || ts > maxCreated) maxCreated = ts
        if (ts >= now - 30 * 86400000) recent30++
      }
      const root = str(r.project, 500)
      const key = root || NO_PROJECT
      if (!projectMap[key]) projectMap[key] = { root: root, name: str(r.project_name, 200) || root || '未填项目', count: 0 }
      projectMap[key].count++
      if (!ts) return
      for (let i = 0; i < buckets.length; i++) {
        const b = buckets[i]
        if (ts >= b.start && ts < b.end) {
          b.total++
          b.byStatus[st] = (b.byStatus[st] || 0) + 1
          bucketTotal++
          break
        }
      }
    })

    const byProject = Object.keys(projectMap).map(function (k) {
      return projectMap[k]
    }).sort(function (a, b) {
      if (b.count !== a.count) return b.count - a.count
      return String(a.name).localeCompare(String(b.name), 'zh-CN')
    })

    return {
      ok: true,
      grain: grain,
      total: rows.length,
      byStatus: byStatus,
      byProject: byProject,
      trend: buckets,
      bucketTotal: bucketTotal,
      recent30: recent30,
      active: (byStatus['待开发'] || 0) + (byStatus['开发中'] || 0) + (byStatus['待验收'] || 0),
      done: byStatus['已完成'] || 0,
      minCreated: minCreated,
      maxCreated: maxCreated
    }
  }

  function meta() {
    return { ok: true, db: dbFile(), statuses: STATUSES.slice(), priorities: PRIORITIES.slice(), template: TEMPLATE }
  }

  return {
    dbFile, list, get, create, save, remove, stats, analytics, meta, draftSave, draftGet, draftState, draftClear,
    draftList, draftPurge, draftPurgeOrphans,
    pathOf, uiEntryOf, importImages, importBuffer, addImages, imageDir: imgDir
  }
}

module.exports = { createService, TEMPLATE, STATUSES, PRIORITIES, DB_NAME, NO_PROJECT, IMG_DIRNAME, IMG_MAX_COUNT, IMG_EXTS }
