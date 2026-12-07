/* global el, renderers, wbWarn, createReqDrafts, createReqInsight, createReqUi, pickedIn, reqFileUrl, statusTone */
/* ══════════════════════════════════════════════════════════════════
   程序开发 · 需求记录（type = "requirements"）
   入口：右侧工具条「需求」按钮（scene json 的 rail item kind=drawer → cd-req，左侧抽屉，不遮场景）
   数据：外壳\requirement-store.js（SQLite，外壳\data\需求库.db），不接工作台记忆
   模板：7 段固定（① 基本信息 … ⑦ 备注），新增按模板铺表单
   ══════════════════════════════════════════════════════════════════ */
renderers.requirements = (body, meta, head) => {
  body.classList.add('req-body')
  const A = window.app && window.app.req
  if (!A || typeof A.list !== 'function') {
    body.appendChild(el('div', 'req-empty', '需求记录需重启一次工作台（主进程 / preload 未更新）'))
    return
  }

  let disposed = false
  let searchTimer = 0
  let delTimer = 0
  const NO_PROJECT = '__none__'
  const state = {
    rows: [],
    sel: null,          // 当前选中（服务端完整行）
    draft: null,        // 编辑中的副本（含未保存修改）
    dirty: false,
    q: '',
    status: '',
    project: '',
    projects: [],
    cur: null,
    meta: null,
    saving: false,
    delArmAt: 0,
    draftMarks: {},     // req id → 草稿更新时间（列表上的「草稿」标）
    draftSavedAt: 0,    // 当前草稿最后一次落盘时间
    draftTimer: 0,
    draftErr: false,    // 自动保存失败只提示一次，成功后复位
    sqlParseTimer: 0,   // SQL 自动识别防抖
    sqlParsedText: '',  // 上一次识别用的 SQL 原文（没变就不用重复解析）
    sqlParseNote: '',   // ④ 相关表下方那行识别状态
    sqlNoteEl: null,
    tblBox: null,
    uiBox: null,        // UI 参考图（可选）容器
    uiBusy: false,      // 选图 / 粘贴 / 拖拽进行中，防重复
    uiFolder: '',       // 图片目标文件夹（草稿期 草稿-xxx；已保存用需求编号）
    parseSeq: 0,        // 防并发：旧的解析结果不能盖掉新结果
    openTables: {},     // 表卡展开 / 收起（只影响界面，不入库）
    grain: 'month',     // 需求脉搏时间粒度：month / week / day
    analytics: null,    // 创建时间 × 状态、项目、状态的聚合
    from: 0,            // 创建时间筛选（含）
    to: 0,              // 创建时间筛选（不含）
    timeLabel: '',
    insightOpen: true,
    insight: null,
    insightBody: null,
    insightKpis: null,
    grainBox: null,
    resetBtn: null,
    insightToggle: null,
    // 草稿箱（2026-12-02）：管理自动保存的编辑现场，别让旧草稿白占空间又找不到地方清
    draftBox: false,     // true = 右侧显示草稿箱，编辑表单收起
    drafts: [],          // 草稿列表（标题 / 来源 / 占用 / 是否当前编辑）
    draftTotals: null,   // 文本 + 图片总占用
    draftOrphans: null,  // 没人引用的 草稿-* 图片目录
    draftSel: {},        // key → true（批量勾选）
    draftCount: 0,       // 标题栏「草稿箱 N」的角标
    newDraftOnDisk: false, // 「new」草稿是否已经在库里（自动保存 / 新建时维护角标）
    draftBtn: null,
    draftPane: null,
    draftActsBox: null,
    draftListBox: null,
    draftBusy: false
  }

  function statusList() {
    return ((state.meta && state.meta.statuses) || ['待开发', '开发中', '待验收', '已完成', '搁置', '取消'])
  }

  // 防止 localStorage 被关掉 / 抛异常：图表折叠状态只是偏好，不是功能前提
  function readInsightPref() {
    try {
      const v = window.localStorage.getItem('wb.req.insightOpen')
      return v == null ? true : v === '1'
    } catch (e) { return true }
  }
  function saveInsightPref(open) {
    try { window.localStorage.setItem('wb.req.insightOpen', open ? '1' : '0') } catch (e) { wbWarn(e) }
  }
  state.insightOpen = readInsightPref()

  function toast(msg, bad) {
    try {
      if (typeof window.__tbsToast === 'function') window.__tbsToast(String(msg || ''), !!bad)
      else if (window.console) window.console.warn(msg)
    } catch (e) { wbWarn(e) }
  }

  function clone(o) { return JSON.parse(JSON.stringify(o || {})) }

  function fmtTime(ts) {
    const t = Number(ts) || 0
    if (!t) return ''
    const d = new Date(t)
    const p = (n) => String(n).padStart(2, '0')
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
  }

  // 草稿时间：今天只留时分，跨天才带日期（底部状态条少占宽度，不挤按钮）
  function fmtDraftAt(ts) {
    const t = Number(ts) || 0
    if (!t) return ''
    const d = new Date(t)
    const p = (n) => String(n).padStart(2, '0')
    if (d.toDateString() !== new Date().toDateString()) return fmtTime(t)
    return p(d.getHours()) + ':' + p(d.getMinutes())
  }

  function fmtDay(ts) {
    const t = Number(ts) || 0
    if (!t) return ''
    const d = new Date(t)
    return String(d.getFullYear()).slice(2) + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-'
      + String(d.getDate()).padStart(2, '0')
  }

  // 草稿箱里的占用：只给人看数量级，不追求精确到字节
  function fmtBytes(n) {
    const v = Math.max(0, Number(n) || 0)
    if (v < 1024) return Math.round(v) + ' B'
    if (v < 1048576) return (v / 1024).toFixed(v < 10240 ? 1 : 0) + ' KB'
    if (v < 1073741824) return (v / 1048576).toFixed(1) + ' MB'
    return (v / 1073741824).toFixed(2) + ' GB'
  }


  // ---------- UI 参考图目录：工作台数据目录里按需求分文件夹，提示词只给目录 + 文件名 ----------
  function newDraftFolder() {
    return '草稿-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)
  }

  // 从图条目反推文件夹名：rel 形如 需求附件/<folder>/<文件>；老平铺只有两段 → ''
  function folderFromUi(ui) {
    const first = (ui || [])[0]
    const rel = first && first.rel ? String(first.rel).replace(/\\/g, '/') : ''
    const parts = rel.split('/')
    return parts.length >= 3 ? parts[1] : ''
  }

  // 加图时告诉服务层放哪个文件夹：已保存用编号，新需求用本次编辑现场生成的 草稿-xxx
  function uiFolderHint(d) {
    if (!d) return ''
    if (String(d.code || '').trim()) return String(d.code).trim()
    if (!state.uiFolder) state.uiFolder = newDraftFolder()
    return state.uiFolder
  }

  // 图都在同一个目录时返回该目录（Windows 反斜杠）；分散在多处（老数据）返回 ''，提示词退回逐张给路径
  function uiDirOf(ui) {
    const dirs = []
    ;(ui || []).forEach(function (im) {
      const p = String(im && im.path ? im.path : '').replace(/\\/g, '/')
      const cut = p.lastIndexOf('/')
      const d = cut > 0 ? p.slice(0, cut) : ''
      if (d && dirs.indexOf(d) < 0) dirs.push(d)
    })
    return dirs.length === 1 ? dirs[0].replace(/\//g, '\\') : ''
  }

  function fileBase(p) {
    const s = String(p || '').replace(/\\/g, '/')
    const cut = s.lastIndexOf('/')
    return cut >= 0 ? s.slice(cut + 1) : s
  }

  // ---------- 1. 骨架：需求脉搏 + 左列表 + 右编辑 ----------
  const insight = el('div', 'req-insight')
  const insightF = createReqInsight({ insight: insight, state: state, el: el, NO_PROJECT: NO_PROJECT,
    saveInsightPref: saveInsightPref, paintTimeChip: paintTimeChip, paintStatusChips: paintStatusChips,
    paintProjectChips: paintProjectChips, load: load, statusList: statusList, statusTone: statusTone })
  function buildInsight() { insightF.buildInsight() }
  function paintInsight() { insightF.paintInsight() }
  buildInsight()

  const wrap = el('div', 'req-wrap')
  const side = el('div', 'req-side')
  const filter = el('div', 'req-filter')
  const search = el('input', 'req-in req-search')
  search.type = 'search'
  search.placeholder = '搜索标题 / 编号 / 功能点…'
  search.setAttribute('aria-label', '搜索需求')
  const timeChips = el('div', 'req-chips req-time-chips')
  const statusChips = el('div', 'req-chips')
  const projectChips = el('div', 'req-chips req-chips-proj')
  const listBox = el('div', 'req-list')
  filter.appendChild(search)
  filter.appendChild(timeChips)
  filter.appendChild(statusChips)
  filter.appendChild(projectChips)
  side.appendChild(filter)
  side.appendChild(listBox)

  const main = el('div', 'req-main')
  const form = el('div', 'req-form')
  const foot = el('div', 'req-foot')
  const draftsPane = el('div', 'req-drafts')
  draftsPane.style.display = 'none'
  state.draftPane = draftsPane
  const reqUi = createReqUi({ state: state, A: A, el: el, toast: toast, wbWarn: wbWarn,
    markDirty: markDirty, reqFileUrl: reqFileUrl, uiFolderHint: uiFolderHint, uiDirOf: uiDirOf, isDisposed: function () { return disposed } })
  function renderUi(box) { reqUi.renderUi(box) }
  const reqDrafts = createReqDrafts({
    A: A, state: state, el: el, toast: toast, wbWarn: wbWarn, form: form, foot: foot, draftsPane: draftsPane,
    isDisposed: function () { return disposed }, flushDraft: flushDraft, draftKeyOf: draftKeyOf, paintEditor: paintEditor,
    paintList: paintList, blankDraft: blankDraft, rowToDraft: rowToDraft, applyDraftPayload: applyDraftPayload,
    resetSqlUi: resetSqlUi, newDraftFolder: newDraftFolder, folderFromUi: folderFromUi, fmtBytes: fmtBytes, fmtTime: fmtTime, refreshDraftMarks: refreshDraftMarks, openRow: openRow })
  function paintDraftBtn() { reqDrafts.paintDraftBtn() }
  function openDraftBox() { reqDrafts.openDraftBox() }
  function closeDraftBox() { reqDrafts.closeDraftBox() }
  function refreshDrafts() { reqDrafts.refreshDrafts() }
  main.appendChild(form)
  main.appendChild(foot)
  main.appendChild(draftsPane)
  wrap.appendChild(side)
  wrap.appendChild(main)
  body.appendChild(insight)
  body.appendChild(wrap)

  // 左侧抽屉给图表留出宽度：宽度只在需求面板覆写，不动其它抽屉
  const drawerPanel = body.closest ? body.closest('.panel-drawer') : null
  if (drawerPanel) drawerPanel.classList.add('panel-req')

  // ---------- 2. 数据读写 ----------
  function load() {
    if (disposed) return
    Promise.resolve(A.list({
      q: state.q, status: state.status, project: state.project, from: state.from, to: state.to
    })).then(function (r) {
      if (disposed) return
      if (!r || !r.ok) { toast('需求列表读取失败：' + ((r && r.err) || '主进程没回话'), true); return }
      state.rows = r.rows || []
      paintList()
      refreshDraftMarks()
    }).catch(function (e) { if (!disposed) toast('需求列表读取失败：' + ((e && e.message) || e), true) })
    loadAnalytics()
  }

  // 图表只跟搜索词走：状态 / 项目 / 时间筛选在图上做高亮，避免点完只剩一根柱
  function loadAnalytics() {
    if (disposed) return
    if (typeof A.analytics !== 'function') {
      state.analytics = null
      paintInsight()
      return
    }
    Promise.resolve(A.analytics({ q: state.q, grain: state.grain })).then(function (r) {
      if (disposed) return
      if (!r || !r.ok) { state.analytics = null; paintInsight(); return }
      state.analytics = r
      paintInsight()
      paintProjectChips()
    }).catch(function (e) {
      wbWarn(e)
      if (disposed) return
      state.analytics = null
      paintInsight()
    })
  }

  // 列表上的「草稿」标记与已存草稿一一对；查询失败只记日志，不影响列表
  function refreshDraftMarks() {
    Promise.resolve(A.draftState()).then(function (ds) {
      if (disposed || !ds || !ds.ok) return
      const marks = {}
      ;(ds.rows || []).forEach(function (row) {
        if (row.kind === 'req' && row.ref_id) marks[row.ref_id] = row.updated_at
      })
      state.draftMarks = marks
      state.newDraftOnDisk = (ds.rows || []).some(function (row) { return row.key === 'new' })
      state.draftCount = (ds.rows || []).length
      paintDraftBtn()
      paintList()
    }).catch(function (e) { wbWarn(e) })
  }

  function loadProjects() {
    const C = window.app && window.app.sceneProjects
    if (typeof C !== 'function') return
    try {
      Promise.resolve(C('code-dev', meta.projectPanel || 'cd-ai')).then(function (r) {
        if (disposed || !r || !r.ok) return
        state.cur = r.current || null
        state.projects = (r.projects || [])
        paintProjectChips()
      }).catch(function (e) { wbWarn(e) })
    } catch (e) { wbWarn(e) }
  }

  function paintTimeChip() {
    timeChips.innerHTML = ''
    if (!state.from && !state.to) return
    const label = state.timeLabel || ((fmtDay(state.from) || '…') + ' → ' + (fmtDay(state.to) || '…'))
    const b = el('button', 'req-chip req-chip-time is-on', '时间 ' + label + ' ×')
    b.type = 'button'
    b.title = '清除创建时间筛选'
    b.addEventListener('click', function () {
      state.from = 0
      state.to = 0
      state.timeLabel = ''
      paintTimeChip()
      paintInsight()
      load()
    })
    timeChips.appendChild(b)
  }

  function paintStatusChips() {
    statusChips.innerHTML = ''
    const list = [['全部', '']].concat(statusList().map(function (s) { return [s, s] }))
    list.forEach(function (pair) {
      const b = el('button', 'req-chip' + (state.status === pair[1] ? ' is-on' : ''), pair[0])
      b.type = 'button'
      b.addEventListener('click', function () {
        state.status = pair[1]
        paintStatusChips()
        paintInsight()
        load()
      })
      statusChips.appendChild(b)
    })
  }

  function paintProjectChips() {
    projectChips.innerHTML = ''
    const hasProj = state.projects.length || (state.analytics && (state.analytics.byProject || []).length)
    if (!hasProj) return
    const all = el('button', 'req-chip' + (!state.project ? ' is-on' : ''), '全部项目')
    all.type = 'button'
    all.addEventListener('click', function () {
      state.project = ''
      paintProjectChips()
      paintInsight()
      load()
    })
    projectChips.appendChild(all)
    state.projects.forEach(function (p) {
      const on = state.project && p.root === state.project
      const b = el('button', 'req-chip' + (on ? ' is-on' : ''), p.name || p.root)
      b.type = 'button'
      b.title = p.root || ''
      b.addEventListener('click', function () {
        state.project = p.root || ''
        paintProjectChips()
        paintInsight()
        load()
      })
      projectChips.appendChild(b)
    })
    // 图里可能出现没登记项目 / 没填项目的条目：给一个能点回来的 chip
    const noProj = state.analytics && (state.analytics.byProject || []).filter(function (p) { return !p.root })[0]
    if (noProj && noProj.count) {
      const b = el('button', 'req-chip' + (state.project === NO_PROJECT ? ' is-on' : ''), '未填项目')
      b.type = 'button'
      b.title = '只筛没有填项目的需求'
      b.addEventListener('click', function () {
        state.project = state.project === NO_PROJECT ? '' : NO_PROJECT
        paintProjectChips()
        paintInsight()
        load()
      })
      projectChips.appendChild(b)
    }
  }



  function paintList() {
    listBox.innerHTML = ''
    if (!state.rows.length) {
      listBox.appendChild(el('div', 'req-side-empty', state.draftCount
        ? '还没有需求：点右上「＋ 新建」；未保存的草稿在「草稿箱」'
        : '还没有需求：点右上「＋ 新建」'))
      return
    }
    state.rows.forEach(function (r) {
      const on = state.draft && Number(state.draft.id) === Number(r.id)
      const it = el('div', 'req-item' + (on ? ' is-on' : ''))
      it.setAttribute('role', 'button')
      it.tabIndex = 0
      const top = el('div', 'req-item-top')
      // 编号可选中复制（2026-12-06 宿主）：窄了会被省略号截断，完整值挂 title
      const codeEl = el('span', 'req-code', r.code || '')
      codeEl.title = (r.code || '') + ' · 可选中复制'
      top.appendChild(codeEl)
      if (state.draftMarks[r.id]) top.appendChild(el('span', 'req-draft-tag', '草稿'))
      top.appendChild(el('span', 'req-dot ' + statusTone(r.status), r.status || ''))
      it.appendChild(top)
      it.appendChild(el('div', 'req-item-title', r.title || '（未填标题）'))
      const metaRow = el('div', 'req-item-meta')
      metaRow.appendChild(el('span', 'req-meta-t', r.project_name || '未填项目'))
      if (r.priority) metaRow.appendChild(el('span', 'req-meta-t', r.priority))
      if (r.tableCount) metaRow.appendChild(el('span', 'req-meta-t', r.tableCount + ' 张表'))
      if (r.imageCount) metaRow.appendChild(el('span', 'req-meta-t', r.imageCount + ' 图'))
      metaRow.appendChild(el('span', 'req-meta-t', '建于 ' + (fmtDay(r.created_at) || fmtTime(r.created_at))))
      it.appendChild(metaRow)
      it.title = '创建 ' + (fmtTime(r.created_at) || '-') + ' · 更新 ' + (fmtTime(r.updated_at) || '-')
      const open = function () { openRow(r.id) }
      // 拖选编号复制时那次 click 不打开记录：按下先清零，松手时选中区落在本行内才算「在复制」
      // （按在标题上会先清掉旧选中，所以不会把正常点击误吞）
      let pickedNow = false
      it.addEventListener('mousedown', function () { pickedNow = false })
      it.addEventListener('mouseup', function () { pickedNow = pickedIn(it) })
      it.addEventListener('click', function () {
        if (pickedNow) { pickedNow = false; return }
        open()
      })
      it.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open() }
      })
      listBox.appendChild(it)
    })
  }

  // ---------- 3. 编辑区 ----------
  function blankDraft() {
    let root = ''
    let name = ''
    if (state.project && state.project !== NO_PROJECT) {
      root = state.project
      const hit = state.projects.filter(function (p) { return p.root === root })[0]
      name = hit ? (hit.name || '') : ''
    }
    if (!root && state.cur) { root = state.cur.root || ''; name = state.cur.name || '' }
    return {
      id: 0, code: '', title: '', project: root, project_name: name, module: '',
      priority: 'P2', status: '待开发',
      background: '', goal: '', out_scope: '', features: '',
      acceptance: '', dod: '', impact: '', invariants: '', risk: '', note: '', changes: '',
      tables: [], tables_sql: '', migration_sql: '', rollback_sql: '',
      ui: []
    }
  }

  function rowToDraft(row) {
    const d = clone(row)
    d.tables = Array.isArray(row && row.tables) ? clone(row.tables) : []
    d.ui = Array.isArray(row && row.ui) ? clone(row.ui) : []
    return d
  }

  function resetSqlUi(d) {
    if (state.sqlParseTimer) { clearTimeout(state.sqlParseTimer); state.sqlParseTimer = 0 }
    state.parseSeq++
    const hasTables = !!(d && Array.isArray(d.tables) && d.tables.length)
    state.sqlParsedText = hasTables ? String((d && d.tables_sql) || '') : ''
    state.sqlParseNote = ''
    state.sqlNoteEl = null
    state.tblBox = null
    state.openTables = {}
  }

  function draftKeyOf(d) { return d && d.id ? ('req:' + d.id) : 'new' }

  function applyDraftPayload(d, payload) {
    const p = payload || {}
    const keys = ['title', 'project', 'project_name', 'module', 'priority', 'status', 'background', 'goal',
      'out_scope', 'features', 'acceptance', 'dod', 'impact', 'invariants', 'risk', 'note', 'changes',
      'tables_sql', 'migration_sql', 'rollback_sql']
    keys.forEach(function (k) { if (typeof p[k] === 'string') d[k] = p[k] })
    d.tables = Array.isArray(p.tables) ? clone(p.tables) : []
    // 旧草稿（UI 参考图上线前存的）没有 ui 字段：保留需求行里已有的图，不能凭空清空
    if (Array.isArray(p.ui)) d.ui = clone(p.ui)
    else if (!Array.isArray(d.ui)) d.ui = []
  }

  // 自动保存草稿：输入后 700ms 落一次盘；切条目 / 关窗再兜一次
  // dirty 的语义是「正式需求还有没点保存的改动」，自动保存草稿**不清它**——
  //   清了底栏会把没保存的修改显示成「已保存」；「＋ 新建」也就不会再拦一次覆盖确认。
  //   草稿落盘时间走 draftSavedAt，底栏显示「未保存 · 草稿已存 HH:MM」。
  function saveDraftNow() {
    if (!state.draft || !state.dirty) return Promise.resolve({ ok: true })
    const d = state.draft
    const key = draftKeyOf(d)
    if (state.draftTimer) { clearTimeout(state.draftTimer); state.draftTimer = 0 }
    return Promise.resolve(A.draftSave({ key: key, refId: Number(d.id || 0), payload: payloadOf(d) })).then(function (r) {
      if (r && r.ok) {
        state.draftErr = false
        state.draftSavedAt = Number(r.updated_at) || Date.now()
        if (d.id) {
          if (!state.draftMarks[d.id]) state.draftCount++
          state.draftMarks[d.id] = state.draftSavedAt
        } else if (!state.newDraftOnDisk) {
          state.newDraftOnDisk = true
          state.draftCount++
        }
        paintDraftBtn()
        paintFoot()
      } else if (!state.draftErr) {
        state.draftErr = true
        toast('草稿自动保存失败：' + ((r && r.err) || '主进程没回话'), true)
      }
      return r || { ok: false }
    }).catch(function (e) {
      return { ok: false, err: String((e && e.message) || e) }
    })
  }

  function scheduleDraft() {
    if (!state.draft) return
    if (state.draftTimer) clearTimeout(state.draftTimer)
    state.draftTimer = setTimeout(function () { state.draftTimer = 0; saveDraftNow() }, 700)
  }

  // 切换条目前先把当前编辑现场落盘；失败就不切，避免用户以为存住了其实丢了
  function flushDraft() {
    if (!state.draft || !state.dirty) return Promise.resolve({ ok: true })
    return saveDraftNow().then(function (r) {
      if (!r.ok) toast('草稿保存失败：' + (r.err || '未知'), true)
      return r
    })
  }

  function markDirty() {
    if (!state.draft) return
    state.dirty = true
    paintFoot()
    scheduleDraft()
  }

  function focusTitle() {
    const t = form.querySelector('.req-title-input')
    if (t && t.focus) setTimeout(function () { try { t.focus() } catch (e) { wbWarn(e) } }, 30)
  }

  function openRow(id) {
    flushDraft().then(function (r) {
      if (!r || !r.ok) return
      closeDraftBox()
      Promise.resolve(A.get(id)).then(function (row) {
        if (disposed) return
        if (!row || !row.ok) { toast('打不开这条需求：' + ((row && row.err) || '未知'), true); load(); return }
        state.sel = row.row
        state.draft = rowToDraft(row.row)
        state.uiFolder = folderFromUi(state.draft.ui) || String(row.row.code || '')
        resetSqlUi(state.draft)
        state.dirty = false
        state.delArmAt = 0
        state.draftSavedAt = 0
        const key = 'req:' + Number(id)
        Promise.resolve(A.draftGet(key)).then(function (g) {
          if (disposed) return
          if (g && g.ok && g.draft) {
            applyDraftPayload(state.draft, g.draft.payload)
            state.uiFolder = folderFromUi(state.draft.ui) || state.uiFolder
            resetSqlUi(state.draft)
            state.dirty = true
            state.draftSavedAt = Number(g.draft.updated_at) || 0
            if (!state.draftMarks[Number(id)]) {
              state.draftMarks[Number(id)] = state.draftSavedAt || Date.now()
              state.draftCount++
              paintDraftBtn()
            }
            toast('已恢复未保存的草稿（' + fmtTime(g.draft.updated_at) + '）')
          }
          paintEditor()
          paintList()
        }).catch(function (e) {
          wbWarn(e)
          if (!disposed) { paintEditor(); paintList() }
        })
      }).catch(function (e) { if (!disposed) toast('打不开这条需求：' + ((e && e.message) || e), true) })
    })
  }

  function openNew(keepDraft) {
    const cur = state.draft
    if (cur && !cur.id && state.dirty) {
      const discard = function () {
        if (state.draftTimer) { clearTimeout(state.draftTimer); state.draftTimer = 0 }
        // 先删成功再改状态：删失败就保持「未保存」，别让底栏骗人、也别丢最后的输入
        return Promise.resolve(A.draftClear('new')).then(function () {
          state.dirty = false
          if (state.newDraftOnDisk) {
            state.newDraftOnDisk = false
            state.draftCount = Math.max(0, state.draftCount - 1)
            paintDraftBtn()
          }
          openNew(true)
        }).catch(function (e) {
          wbWarn(e)
          if (!disposed) toast('清空旧草稿失败：' + ((e && e.message) || e), true)
        })
      }
      const oldText = '当前这条新需求还没保存，重新开始会覆盖它的草稿，确定？'
      if (typeof window.__wbConfirm !== 'function') {
        if (window.confirm(oldText)) discard()
        return
      }
      window.__wbConfirm({
        kind: 'danger',
        title: '重新开始这条新需求？',
        message: '当前这条新需求还没保存，界面上的内容会被清空。',
        hint: '草稿会一起删掉，不能恢复。',
        okText: '重新开始',
        cancelText: '继续编辑'
      }).then(function (ok) { if (ok && !disposed) discard() }).catch(function (e) {
        wbWarn(e)
        if (!disposed) toast('确认框没弹出来：' + ((e && e.message) || e), true)
      })
      return
    }
    const go = function () {
      closeDraftBox()
      state.sel = null
      state.draft = blankDraft()
      state.uiFolder = newDraftFolder()
      resetSqlUi(state.draft)
      state.dirty = false
      state.delArmAt = 0
      state.draftSavedAt = 0
      if (keepDraft) {
        paintEditor()
        paintList()
        focusTitle()
        return
      }
      Promise.resolve(A.draftGet('new')).then(function (g) {
        if (disposed) return
        if (g && g.ok && g.draft) {
          applyDraftPayload(state.draft, g.draft.payload)
          state.draft.id = 0
          state.uiFolder = folderFromUi(state.draft.ui) || state.uiFolder
          resetSqlUi(state.draft)
          state.dirty = true
          state.draftSavedAt = Number(g.draft.updated_at) || 0
          if (!state.newDraftOnDisk) {
            state.newDraftOnDisk = true
            state.draftCount++
            paintDraftBtn()
          }
          toast('已恢复未保存的新需求草稿（' + fmtTime(g.draft.updated_at) + '）')
        }
        paintEditor()
        paintList()
        focusTitle()
      }).catch(function (e) {
        wbWarn(e)
        if (!disposed) { paintEditor(); paintList(); focusTitle() }
      })
    }
    if (cur && cur.id && state.dirty) {
      flushDraft().then(function (r) { if (r && r.ok) go() })
    } else {
      go()
    }
  }


  function sec(no, name, hint) {
    const s = el('section', 'req-sec')
    const h = el('h4', 'req-sec-h')
    h.appendChild(el('span', 'req-sec-no', no))
    h.appendChild(el('span', 'req-sec-name', name))
    s.appendChild(h)
    if (hint) s.appendChild(el('div', 'req-sec-hint', hint))
    return s
  }

  function label(text, node, extra) {
    const f = el('div', 'req-field')
    f.appendChild(el('span', 'req-label', text))
    f.appendChild(node)
    if (extra) f.appendChild(extra)
    return f
  }

  function inputBox(key, placeholder) {
    const i = el('input', 'req-in')
    i.type = 'text'
    i.value = state.draft[key] || ''
    if (placeholder) i.placeholder = placeholder
    i.addEventListener('input', function () { state.draft[key] = i.value; markDirty() })
    return i
  }

  function areaBox(key, placeholder, rows, after) {
    const t = el('textarea', 'req-ta')
    t.rows = rows || 4
    t.value = state.draft[key] || ''
    if (placeholder) t.placeholder = placeholder
    t.addEventListener('input', function () {
      state.draft[key] = t.value
      markDirty()
      if (after) after(t.value)
    })
    return t
  }

  function chipsFor(key, values, onPick) {
    const box = el('div', 'req-chips')
    values.forEach(function (v) {
      const b = el('button', 'req-chip' + (state.draft[key] === v ? ' is-on' : ''), v)
      b.type = 'button'
      b.addEventListener('click', function () {
        state.draft[key] = v
        if (onPick) onPick(v)
        markDirty()
        paintEditor()
      })
      box.appendChild(b)
    })
    return box
  }

  // 相关表：默认从完整 SQL 自动识别，表卡只做「可展开校对 / 手改」，不强迫逐字段手填
  function tableOpenKey(ti) { return '#' + ti }
  function tableFieldSummary(t) {
    const fields = Array.isArray(t.fields) ? t.fields : []
    if (!fields.length) return t.action === '仅关联' ? '仅关联，不改结构' : '空表，可展开补字段'
    const shown = fields.slice(0, 8).map(function (f) { return f.name + (f.type ? ' ' + f.type : '') })
    return shown.join('、') + (fields.length > 8 ? ' … 共 ' + fields.length + ' 个字段' : '')
  }

  function renderTables(box) {
    state.tblBox = box
    box.innerHTML = ''
    const d = state.draft
    if (!Array.isArray(d.tables)) d.tables = []
    if (!d.tables.length) {
      box.appendChild(el('div', 'req-tbl-empty', '还没有表：把完整 SQL 贴到上面会自动识别；也可以点「＋ 手动加一张表」'))
      return
    }
    d.tables.forEach(function (t, ti) {
      const open = !!state.openTables[tableOpenKey(ti)]
      const card = el('div', 'req-tbl')
      const top = el('div', 'req-tbl-top')
      const name = el('input', 'req-in req-tbl-name')
      name.type = 'text'
      name.value = t.name || ''
      name.placeholder = '表名，例如 requirements'
      name.addEventListener('input', function () { t.name = name.value; markDirty() })
      top.appendChild(name)
      top.appendChild(el('span', 'req-tbl-count', (Array.isArray(t.fields) ? t.fields.length : 0) + ' 字段'))
      const toggle = el('button', 'req-soft-btn', open ? '收起' : '展开')
      toggle.type = 'button'
      toggle.addEventListener('click', function () {
        state.openTables[tableOpenKey(ti)] = !open
        renderTables(box)
      })
      top.appendChild(toggle)
      const del = el('button', 'req-icon-btn', '✕')
      del.type = 'button'
      del.title = '删掉这张表（只影响本需求记录，不动数据库）'
      del.addEventListener('click', function () {
        d.tables.splice(ti, 1)
        state.sqlParseNote = ''
        markDirty()
        renderTables(box)
        paintSqlNote()
      })
      top.appendChild(del)
      card.appendChild(top)

      const sub = el('div', 'req-tbl-sub')
      const acts = el('div', 'req-chips req-tbl-acts')
      ;['新建', '改字段', '仅关联'].forEach(function (a) {
        const b = el('button', 'req-chip' + (t.action === a ? ' is-on' : ''), a)
        b.type = 'button'
        b.addEventListener('click', function () { t.action = a; markDirty(); renderTables(box) })
        acts.appendChild(b)
      })
      sub.appendChild(acts)
      if (t.source === 'sql') sub.appendChild(el('span', 'req-tbl-src', 'SQL 识别'))
      card.appendChild(sub)

      if (!open) {
        card.appendChild(el('div', 'req-tbl-sum', tableFieldSummary(t)))
        box.appendChild(card)
        return
      }

      const headRow = el('div', 'req-tbl-head')
      ;['字段名', '类型', '必填', '默认', '说明', ''].forEach(function (h) {
        headRow.appendChild(el('span', 'req-tbl-h', h))
      })
      card.appendChild(headRow)

      const fields = Array.isArray(t.fields) ? t.fields : (t.fields = [])
      fields.forEach(function (f, fi) {
        const row = el('div', 'req-tbl-row')
        const fn = el('input', 'req-in req-f-name')
        fn.type = 'text'; fn.value = f.name || ''; fn.placeholder = 'id'
        fn.addEventListener('input', function () { f.name = fn.value; markDirty() })
        row.appendChild(fn)
        const ft = el('input', 'req-in req-f-type')
        ft.type = 'text'; ft.value = f.type || ''; ft.placeholder = 'TEXT'
        ft.addEventListener('input', function () { f.type = ft.value; markDirty() })
        row.appendChild(ft)
        const cb = el('input', 'req-f-req')
        cb.type = 'checkbox'
        cb.checked = !!f.required
        cb.title = '勾上 = NOT NULL'
        cb.addEventListener('change', function () { f.required = cb.checked; markDirty() })
        row.appendChild(cb)
        const fd = el('input', 'req-in req-f-def')
        fd.type = 'text'; fd.value = f.def || ''; fd.placeholder = "''"
        fd.addEventListener('input', function () { f.def = fd.value; markDirty() })
        row.appendChild(fd)
        const fs = el('input', 'req-in req-f-desc')
        fs.type = 'text'; fs.value = f.desc || ''; fs.placeholder = '说明'
        fs.addEventListener('input', function () { f.desc = fs.value; markDirty() })
        row.appendChild(fs)
        const rm = el('button', 'req-icon-btn', '✕')
        rm.type = 'button'
        rm.title = '删掉这一行字段'
        rm.addEventListener('click', function () { fields.splice(fi, 1); markDirty(); renderTables(box) })
        row.appendChild(rm)
        card.appendChild(row)
      })

      const addF = el('button', 'req-add-btn', '＋ 字段')
      addF.type = 'button'
      addF.addEventListener('click', function () {
        fields.push({ name: '', type: '', required: false, def: '', desc: '' })
        markDirty()
        renderTables(box)
      })
      card.appendChild(addF)

      const idx = el('input', 'req-in')
      idx.type = 'text'
      idx.value = t.indexes || ''
      idx.placeholder = '索引 / 关联，例如 UNIQUE(code) / 关联 projects(id)'
      idx.addEventListener('input', function () { t.indexes = idx.value; markDirty() })
      const idxWrap = el('div', 'req-field')
      idxWrap.appendChild(el('span', 'req-label', '索引与关联'))
      idxWrap.appendChild(idx)
      card.appendChild(idxWrap)
      box.appendChild(card)
    })
  }

  function paintSqlNote() {
    const note = state.sqlNoteEl
    if (!note || !state.draft) return
    const hasSql = !!String(state.draft.tables_sql || '').trim()
    const count = Array.isArray(state.draft.tables) ? state.draft.tables.length : 0
    let text = state.sqlParseNote
    if (!text) {
      if (hasSql) text = count ? '已有 ' + count + ' 张表；改动 SQL 后会自动重新识别' : '已粘贴 SQL；停顿一下自动识别，或点「从 SQL 识别表」'
      else text = '可以直接粘贴完整 SQL（一张或多张表）；也可以手动加表'
    }
    note.textContent = text
    note.classList.toggle('is-bad', /没识别|失败|太长/.test(text))
  }

  // 从 SQL 识别表结构：只替换「SQL 来源」的表，手动补的表按表名保留
  function syncTablesFromSql(opts) {
    const o = opts || {}
    if (!state.draft) return Promise.resolve({ ok: true, count: 0 })
    if (state.sqlParseTimer) { clearTimeout(state.sqlParseTimer); state.sqlParseTimer = 0 }
    const sql = String(state.draft.tables_sql || '')
    if (!sql.trim()) {
      state.sqlParseNote = '还没有 SQL：可以直接粘贴；也可以手动加表'
      paintSqlNote()
      if (o.toast) toast('先把完整 SQL 贴到上面的框里', true)
      return Promise.resolve({ ok: true, count: 0 })
    }
    if (!o.force && state.sqlParsedText === sql) return Promise.resolve({ ok: true, count: 0 })
    if (!A || typeof A.parseSql !== 'function') {
      state.sqlParseNote = '当前版本不支持自动识别：重启一次工作台（主进程 / preload 未更新）'
      paintSqlNote()
      return Promise.resolve({ ok: false, err: '未更新' })
    }
    const seq = ++state.parseSeq
    state.sqlParseNote = '正在识别 SQL…'
    paintSqlNote()
    return Promise.resolve(A.parseSql(sql)).then(function (r) {
      if (disposed || seq !== state.parseSeq || !state.draft) return { ok: false, stale: true }
      if (!r || !r.ok) {
        state.sqlParseNote = '识别失败：' + ((r && r.err) || '主进程没回话')
        paintSqlNote()
        if (o.toast) toast(state.sqlParseNote, true)
        return { ok: false, err: (r && r.err) || '未知' }
      }
      const parsed = Array.isArray(r.tables) ? r.tables : []
      state.sqlParsedText = sql
      if (!parsed.length) {
        state.sqlParseNote = '没识别到 CREATE TABLE / ALTER TABLE；现有表保留，可手动补'
        paintSqlNote()
        if (o.toast) toast('SQL 里没认出建表 / 改表语句：确认贴的是完整 CREATE / ALTER SQL', true)
        return { ok: true, count: 0 }
      }
      const parsedNames = {}
      parsed.forEach(function (t) { if (t && t.name) parsedNames[String(t.name).toLowerCase()] = true })
      const oldByName = {}
      ;(state.draft.tables || []).forEach(function (t) {
        const key = String(t && t.name || '').trim().toLowerCase()
        if (key) oldByName[key] = t
      })
      // 旧表卡有手写的索引 / 关联、而 SQL 里只写在注释里时，别在识别后丢掉
      parsed.forEach(function (t) {
        const key = String(t && t.name || '').trim().toLowerCase()
        const old = key ? oldByName[key] : null
        if (!old) return
        if (!String(t.indexes || '').trim() && String(old.indexes || '').trim()) t.indexes = old.indexes
        // 仅被 REFERENCES 提到的表，SQL 里没有字段：保留手填的字段，别把手动补的抹掉
        if (t.action === '仅关联' && !(Array.isArray(t.fields) && t.fields.length)
          && Array.isArray(old.fields) && old.fields.length) t.fields = old.fields
      })
      const keep = (state.draft.tables || []).filter(function (t) {
        const key = String(t && t.name || '').trim().toLowerCase()
        if (!key) return t.source !== 'sql'
        if (parsedNames[key]) return false
        return t.source !== 'sql'
      })
      state.draft.tables = parsed.concat(keep)
      const fields = parsed.reduce(function (n, t) { return n + (Array.isArray(t.fields) ? t.fields.length : 0) }, 0)
      state.sqlParseNote = '已识别 ' + parsed.length + ' 张表 · ' + fields + ' 个字段；展开表卡可校对 / 手改'
      state.openTables = {}
      markDirty()
      if (state.tblBox) renderTables(state.tblBox)
      paintSqlNote()
      if (o.toast) toast(state.sqlParseNote)
      return { ok: true, count: parsed.length }
    }).catch(function (e) {
      if (disposed) return { ok: false }
      state.sqlParseNote = '识别失败：' + ((e && e.message) || e)
      paintSqlNote()
      if (o.toast) toast(state.sqlParseNote, true)
      return { ok: false, err: (e && e.message) || String(e) }
    })
  }

  function scheduleSqlParse(text) {
    if (!state.draft) return
    if (state.sqlParseTimer) { clearTimeout(state.sqlParseTimer); state.sqlParseTimer = 0 }
    state.sqlParseNote = String(text || '').trim() ? '已改动 SQL，准备识别…' : '还没有 SQL：可以直接粘贴；也可以手动加表'
    paintSqlNote()
    state.sqlParseTimer = setTimeout(function () {
      state.sqlParseTimer = 0
      if (!disposed) syncTablesFromSql({ force: true })
    }, 700)
  }

  function genSql() {
    const d = state.draft
    const parts = []
    ;(d.tables || []).forEach(function (t) {
      if (!t.name) return
      const lines = (t.fields || []).filter(function (f) { return f.name }).map(function (f) {
        return '  ' + f.name + ' ' + (f.type || 'TEXT') + (f.required ? ' NOT NULL' : '') + (f.def ? ' DEFAULT ' + f.def : '') + (f.desc ? '   -- ' + f.desc : '')
      })
      if (!lines.length) return
      const tail = (t.indexes || '').trim()
      parts.push('CREATE TABLE IF NOT EXISTS ' + t.name + ' (\n' + lines.join(',\n') + '\n);'
        + (tail ? '\n-- 索引 / 关联：' + tail : ''))
    })
    if (!parts.length) { toast('还没有可生成的表：先填表名和字段', true); return }
    const text = parts.join('\n\n')
    d.tables_sql = (d.tables_sql ? d.tables_sql.replace(/\s+$/, '') + '\n\n' : '') + text
    state.sqlParseNote = ''
    markDirty()
    paintEditor()
    toast('已按字段生成 SQL，追加到建表 SQL 框')
  }

  function paintEditor() {
    form.innerHTML = ''
    foot.innerHTML = ''
    state.uiBox = null
    state.sqlNoteEl = null
    state.tblBox = null
    if (!state.draft) {
      form.appendChild(el('div', 'req-empty', '左侧选一条需求，或点右上「＋ 新建」'))
      return
    }
    const d = state.draft
    const ph = (state.meta && state.meta.template && state.meta.template.placeholders) || {}

    // ① 基本信息
    const s1 = sec('①', '基本信息', '编号自动生成；标题必填')
    const codeLine = el('div', 'req-code-line')
    // 编辑区的编号同样可选中复制（窄了省略号，完整值在 title 上）
    const codeEl = el('span', 'req-code', d.code || 'REQ-（保存后生成）')
    codeEl.title = d.code ? (d.code + ' · 可选中复制') : '保存后自动生成编号'
    codeLine.appendChild(codeEl)
    const statusWrap = el('div', 'req-chips')
    ;(((state.meta && state.meta.statuses) || ['待开发'])).forEach(function (sv) {
      const b = el('button', 'req-chip req-chip-st' + (d.status === sv ? ' is-on' : ''), sv)
      b.type = 'button'
      b.addEventListener('click', function () { d.status = sv; markDirty(); paintEditor() })
      statusWrap.appendChild(b)
    })
    codeLine.appendChild(statusWrap)
    s1.appendChild(codeLine)
    const titleInput = inputBox('title', ph.title || '一句话说清要做什么')
    titleInput.classList.add('req-title-input')
    s1.appendChild(label('标题', titleInput))

    // UI 参考图（可选）：有界面稿 / 截图的需求才传，纯逻辑需求跳过；复制提示词只给图片目录 + 文件名
    const uiBox = el('div', 'req-ui')
    s1.appendChild(label('UI 参考图（可选）', uiBox))
    renderUi(uiBox)

    const projRow = el('div', 'req-row')
    const projInput = inputBox('project', '项目根目录，例如 D:\\codeData\\myself\\mlw')
    projInput.classList.add('req-proj-input')
    projInput.addEventListener('input', function () {
      const hit = state.projects.filter(function (p) { return p.root === projInput.value })[0]
      if (hit) { state.draft.project_name = hit.name || ''; markDirty() }
    })
    projRow.appendChild(projInput)
    const curBtn = el('button', 'req-soft-btn', '用当前项目')
    curBtn.type = 'button'
    curBtn.addEventListener('click', function () {
      const c = state.cur
      if (!c || !c.root) { toast('没认出当前项目：先在「AI·项目」里切一个项目', true); return }
      state.draft.project = c.root
      state.draft.project_name = c.name || ''
      markDirty()
      paintEditor()
    })
    projRow.appendChild(curBtn)
    s1.appendChild(label('项目', projRow))

    const modInput = inputBox('module', '模块 / 功能名，例如 需求记录')
    s1.appendChild(label('模块', modInput))
    s1.appendChild(label('优先级', chipsFor('priority', ((state.meta && state.meta.priorities) || ['P0', 'P1', 'P2', 'P3']))))
    form.appendChild(s1)

    // ② 背景与目标
    const s2 = sec('②', '背景与目标', '现状问题 / 为什么做；做完能干什么；明确不做什么')
    s2.appendChild(label('背景（现状问题）', areaBox('background', ph.background || '', 3)))
    s2.appendChild(label('目标（做完能干什么）', areaBox('goal', ph.goal || '', 3)))
    s2.appendChild(label('范围外（不做什么）', areaBox('out_scope', ph.out_scope || '', 2)))
    form.appendChild(s2)

    // ③ 功能点
    const s3 = sec('③', '功能点', '一行一条，写成 F1 [必须] …；优先级用 必须 / 应该 / 可选')
    s3.appendChild(areaBox('features', ph.features || '', 6))
    form.appendChild(s3)

    // ④ 相关表
    const s4 = sec('④', '相关表（必填）', '直接粘贴完整 SQL（一张或多张表）自动识别；识别结果可展开校对 / 手改，也可手动补表')
    const sqlInput = areaBox('tables_sql', 'CREATE TABLE ... (\n  ...\n);\n\n-- 可以继续贴第二张、第三张表；ALTER TABLE 也会识别\n', 10, scheduleSqlParse)
    sqlInput.classList.add('req-sql-ta')
    sqlInput.spellcheck = false
    s4.appendChild(label('建表 / 改表 SQL（粘贴完整 SQL）', sqlInput))
    const sqlNote = el('div', 'req-sql-note')
    state.sqlNoteEl = sqlNote
    s4.appendChild(sqlNote)
    const tblActs = el('div', 'req-btn-row')
    const parseBtn = el('button', 'req-soft-btn', '从 SQL 识别表')
    parseBtn.type = 'button'
    parseBtn.addEventListener('click', function () { syncTablesFromSql({ force: true, toast: true }) })
    const addT = el('button', 'req-soft-btn', '＋ 手动加一张表')
    addT.type = 'button'
    addT.addEventListener('click', function () {
      if (!Array.isArray(state.draft.tables)) state.draft.tables = []
      const key = '#' + state.draft.tables.length
      state.openTables[key] = true
      state.draft.tables.push({ name: '', action: '新建', indexes: '', source: 'manual', fields: [{ name: '', type: '', required: false, def: '', desc: '' }] })
      state.sqlParseNote = ''
      markDirty()
      renderTables(tblBox)
      paintSqlNote()
    })
    const genBtn = el('button', 'req-soft-btn', '按字段生成 SQL')
    genBtn.type = 'button'
    genBtn.addEventListener('click', genSql)
    tblActs.appendChild(parseBtn)
    tblActs.appendChild(addT)
    tblActs.appendChild(genBtn)
    s4.appendChild(tblActs)
    const tblBox = el('div', 'req-tbls')
    s4.appendChild(tblBox)
    renderTables(tblBox)
    paintSqlNote()
    s4.appendChild(label('迁移 SQL', areaBox('migration_sql', ph.migration_sql || '', 3)))
    s4.appendChild(label('回滚 SQL', areaBox('rollback_sql', '', 3)))
    form.appendChild(s4)

    // ⑤ 验收标准
    const s5 = sec('⑤', '验收标准', 'A1（对应 F1）正常 / 边界 / 异常；再写完成定义')
    s5.appendChild(areaBox('acceptance', ph.acceptance || '', 6))
    s5.appendChild(label('完成定义（什么算做完）', areaBox('dod', ph.dod || '', 4)))
    form.appendChild(s5)

    // ⑥ 影响面与风险
    const s6 = sec('⑥', '影响面与风险', '涉及文件与接口；不可动清单；风险与回滚')
    s6.appendChild(label('涉及文件 / 接口', areaBox('impact', ph.impact || '', 3)))
    s6.appendChild(label('不可动清单', areaBox('invariants', ph.invariants || '', 3)))
    s6.appendChild(label('风险与回滚', areaBox('risk', ph.risk || '', 3)))
    form.appendChild(s6)

    // ⑦ 备注
    const s7 = sec('⑦', '备注', '变更记录：谁改了什么、为什么改')
    s7.appendChild(areaBox('note', '补充信息', 2))
    s7.appendChild(label('变更记录', areaBox('changes', ph.changes || '', 3)))
    form.appendChild(s7)

    const savedAt = state.sel && state.sel.updated_at ? ('上次保存 ' + fmtTime(state.sel.updated_at)) : ''
    if (savedAt) form.appendChild(el('div', 'req-saved-at', savedAt))

    // 打开旧记录 / 恢复草稿时只带回了 SQL、表卡是空的：补一次自动识别
    const sqlText = String(d.tables_sql || '')
    if (sqlText.trim() && !(Array.isArray(d.tables) && d.tables.length) && state.sqlParsedText !== sqlText) {
      scheduleSqlParse(sqlText)
    }
    paintFoot()
  }

  function paintFoot() {
    foot.innerHTML = ''
    if (!state.draft) return
    // 1. 状态文字只留最短的说法，别把右侧按钮挤到第二行；完整说法挂 title（窄了会被省略号截断）
    const noteText = state.dirty
      ? ('未保存' + (state.draftSavedAt ? (' · 草稿已存 ' + fmtDraftAt(state.draftSavedAt)) : ''))
      : (state.draft.id ? '已保存' : '新需求')
    const note = el('span', 'req-foot-note', noteText)
    note.classList.toggle('is-dirty', !!state.dirty)
    note.title = state.dirty
      ? ('有未保存的修改' + (state.draftSavedAt ? (' · 草稿已自动保存 ' + fmtTime(state.draftSavedAt)) : ''))
      : (state.draft.id ? '这条需求已保存' : '新需求还没保存')
    foot.appendChild(note)

    const copyFull = el('button', 'req-btn req-btn-ghost', '复制完整提示词')
    copyFull.type = 'button'
    copyFull.title = '项目 / 背景 / 功能点 / 表结构与 SQL / 验收与完成定义 / 不可动清单 / 执行约束，一次带走'
    copyFull.addEventListener('click', function () { copyPrompt('full') })
    foot.appendChild(copyFull)

    const copyBrief = el('button', 'req-btn req-btn-ghost', '复制精简版')
    copyBrief.type = 'button'
    copyBrief.title = '只带需求正文、功能点、表名与建表 SQL、验收标准'
    copyBrief.addEventListener('click', function () { copyPrompt('brief') })
    foot.appendChild(copyBrief)

    if (state.draft.id) {
      const del = el('button', 'req-btn req-btn-danger', (Date.now() - state.delArmAt < 4000) ? '确认删除？再点一次' : '删除')
      del.type = 'button'
      del.addEventListener('click', armDelete)
      foot.appendChild(del)
    }

    const save = el('button', 'req-btn req-btn-primary', state.saving ? '保存中…' : '保存')
    save.type = 'button'
    save.disabled = !!state.saving
    save.addEventListener('click', saveDraft)
    foot.appendChild(save)
  }

  // ---------- 4. 保存 / 删除 / 复制 ----------
  function payloadOf(d) {
    const p = {}
    ;['title', 'project', 'project_name', 'module', 'priority', 'status', 'background', 'goal', 'out_scope',
      'features', 'acceptance', 'dod', 'impact', 'invariants', 'risk', 'note', 'changes',
      'tables_sql', 'migration_sql', 'rollback_sql'].forEach(function (k) { p[k] = d[k] })
    p.tables = d.tables || []
    p.ui = Array.isArray(d.ui) ? d.ui : []
    if (d.id) p.id = d.id
    return p
  }

  function saveDraft() {
    if (!state.draft || state.saving) return
    const d = state.draft
    const mustParse = !!String(d.tables_sql || '').trim() && state.sqlParsedText !== String(d.tables_sql || '')
    if (!mustParse) { saveDraftCore(); return }
    state.saving = true
    paintFoot()
    syncTablesFromSql({ force: true }).then(function () {
      state.saving = false
      if (!disposed) saveDraftCore()
    }).catch(function (e) {
      wbWarn(e)
      state.saving = false
      if (!disposed) saveDraftCore()
    })
  }

  function saveDraftCore() {
    if (!state.draft || state.saving) return
    const d = state.draft
    if (!String(d.title || '').trim()) {
      toast('标题必填：先用一句话说清要做什么', true)
      const t = form.querySelector('.req-title-input')
      if (t && t.focus) try { t.focus() } catch (e) { wbWarn(e) }
      return
    }
    state.saving = true
    paintFoot()
    const call = d.id ? A.save(payloadOf(d)) : A.create(payloadOf(d))
    Promise.resolve(call).then(function (r) {
      state.saving = false
      if (disposed) return
      if (!r || !r.ok) {
        toast('保存失败：' + ((r && r.err) || '主进程没回话'), true)
        paintFoot()
        return
      }
      const id = Number(r.id || d.id)
      const key = draftKeyOf(d)
      const hadDraft = d.id ? !!state.draftMarks[d.id] : !!state.newDraftOnDisk
      if (state.draftTimer) { clearTimeout(state.draftTimer); state.draftTimer = 0 }
      if (r.code) d.code = r.code
      state.dirty = false
      state.draftSavedAt = 0
      if (d.id) delete state.draftMarks[d.id]
      else state.newDraftOnDisk = false
      if (hadDraft) state.draftCount = Math.max(0, state.draftCount - 1)
      paintDraftBtn()
      Promise.resolve(A.draftClear(key)).catch(function (e) { wbWarn(e) })
      toast('已保存 ' + (d.code || ''))
      Promise.resolve(A.get(id)).then(function (g) {
        if (disposed || !g || !g.ok) { load(); return }
        state.sel = g.row
        state.draft = rowToDraft(g.row)
        state.uiFolder = folderFromUi(state.draft.ui) || String(g.row.code || '')
        resetSqlUi(state.draft)
        state.dirty = false
        paintEditor()
        paintList()
        load()
      })
    }).catch(function (e) {
      state.saving = false
      if (!disposed) { toast('保存失败：' + ((e && e.message) || e), true); paintFoot() }
    })
  }

  function armDelete() {
    if (!state.draft || !state.draft.id) return
    const now = Date.now()
    if (now - state.delArmAt > 4000) {
      state.delArmAt = now
      paintFoot()
      if (delTimer) clearTimeout(delTimer)
      delTimer = setTimeout(function () { if (!disposed && state.draft) { state.delArmAt = 0; paintFoot() } }, 4000)
      return
    }
    const id = state.draft.id
    Promise.resolve(A.remove(id)).then(function (r) {
      if (disposed) return
      if (!r || !r.ok) { toast('删除失败：' + ((r && r.err) || '未知'), true); return }
      state.delArmAt = 0
      state.draft = null
      state.sel = null
      state.dirty = false
      state.draftSavedAt = 0
      if (state.draftMarks[id]) {
        delete state.draftMarks[id]
        state.draftCount = Math.max(0, state.draftCount - 1)
        paintDraftBtn()
      }
      toast('已删除')
      paintEditor()
      load()
    }).catch(function (e) { if (!disposed) toast('删除失败：' + ((e && e.message) || e), true) })
  }


  // ---------- 5. 复制成提示词 ----------
  function push(L, head, text) {
    const v = String(text || '').trim()
    if (v) L.push(head + v)
  }

  function pushTables(L, d) {
    if (!(d.tables && d.tables.length) && !String(d.tables_sql || '').trim()) return
    L.push('【相关表】')
    ;(d.tables || []).forEach(function (t) {
      if (!t.name && !(t.fields || []).some(function (f) { return f.name })) return
      L.push('- ' + (t.name || '（未命名表）') + '（' + (t.action || '新建') + '）'
        + (String(t.indexes || '').trim() ? '；索引 / 关联：' + t.indexes.trim() : ''))
      ;(t.fields || []).forEach(function (f) {
        if (!f.name) return
        L.push('    · ' + f.name + ' ' + (f.type || '') + (f.required ? ' NOT NULL' : '')
          + (f.def ? ' DEFAULT ' + f.def : '') + (f.desc ? '   // ' + f.desc : ''))
      })
    })
    push(L, '建表 SQL：\n', d.tables_sql)
    push(L, '迁移 SQL：\n', d.migration_sql)
    push(L, '回滚 SQL：\n', d.rollback_sql)
  }

  // UI 参考图（可选）：图都在工作台数据目录的同一条需求文件夹里，提示词就只给
  // 「图片目录」+ 存盘文件名（带 id 前缀，唯一），AI 直接进目录看，不用逐张抄绝对路径
  function pushImages(L, d) {
    const ui = Array.isArray(d && d.ui) ? d.ui : []
    if (!ui.length) return
    const dir = uiDirOf(ui)
    if (dir) {
      L.push('【UI 参考图】图片目录：' + dir + '（共 ' + ui.length + ' 张，本机绝对路径；动手前逐张看，界面按图做）')
      ui.forEach(function (im) {
        const stored = fileBase(im.path) || im.name || '图'
        const nm = String(im.name || '').trim()
        L.push('- ' + stored + (nm && nm !== stored ? '（原名 ' + nm + '）' : '')
          + (String(im.note || '').trim() ? '  ← ' + im.note.trim() : ''))
      })
      return
    }
    // 图分散在不同目录（老数据 / 手动挪过）：退回逐张给绝对路径，宁可啰嗦也不让 AI 猜
    L.push('【UI 参考图】动手前先逐张看（本机绝对路径），界面按图做：')
    ui.forEach(function (im) {
      const p = im.path || im.rel || im.name || ''
      const nm = String(im.name || '').trim()
      L.push('- ' + p + (nm ? '（' + nm + '）' : '') + (String(im.note || '').trim() ? '  ← ' + im.note.trim() : ''))
    })
  }

  function promptFull(d) {
    const L = []
    L.push('请按下面这份需求记录完成实现。动手前先读项目规则与相关代码，先给方案（改哪些文件、加哪些接口 / 表），我确认后再落地。')
    L.push('')
    push(L, '【项目】', (d.project_name || '（未填项目）') + (String(d.project || '').trim() ? '（根目录：' + d.project + '）' : ''))
    push(L, '【需求】', (d.code ? d.code + ' · ' : '') + (d.title || '（未填标题）'))
    push(L, '【优先级 / 状态】', (d.priority || '-') + ' / ' + (d.status || '-'))
    push(L, '【背景】', d.background)
    push(L, '【目标】', d.goal)
    push(L, '【范围外（不做）】', d.out_scope)
    push(L, '【功能点】\n', d.features)
    pushImages(L, d)
    pushTables(L, d)
    push(L, '【验收标准】\n', d.acceptance)
    push(L, '【完成定义】\n', d.dod)
    push(L, '【涉及文件 / 接口】', d.impact)
    push(L, '【不可动清单】', d.invariants)
    push(L, '【风险与回滚】', d.risk)
    push(L, '【备注】', d.note)
    L.push('')
    L.push('【执行约束】')
    L.push('1. 只改与本需求相关的文件；不顺手重排、格式化或改无关命名。')
    L.push('2. 不改坏、不删除现有功能与入口；有歧义先问，不自行扩大范围。')
    L.push('3. 涉及表结构必须给出可回滚的迁移 SQL，并说明对已有数据的影响。')
    L.push('4. 完成后按「缺陷 / 边界 / 3 个用例（正常·边界·异常）/ 最易误用点」交付，标注 已验证 / 静态推断 / 未验证。')
    return L.join('\n')
  }

  function promptBrief(d) {
    const L = []
    push(L, '【需求】', (d.code ? d.code + ' · ' : '') + (d.title || '（未填标题）'))
    push(L, '【项目】', (d.project_name || '') + (String(d.project || '').trim() ? '（' + d.project + '）' : ''))
    push(L, '【背景】', d.background)
    push(L, '【功能点】\n', d.features)
    pushImages(L, d)
    pushTables(L, d)
    push(L, '【验收标准】\n', d.acceptance)
    return L.join('\n')
  }

  function copyPrompt(kind) {
    if (!state.draft) return
    const d = state.draft
    const finish = function () {
      const text = kind === 'brief' ? promptBrief(d) : promptFull(d)
      Promise.resolve(A.copy(text)).then(function () {
        toast('已复制' + (kind === 'brief' ? '精简版' : '完整版') + '提示词（' + text.length + ' 字）')
      }).catch(function (e) { toast('复制失败：' + ((e && e.message) || e), true) })
    }
    const mustParse = !!String(d.tables_sql || '').trim() && state.sqlParsedText !== String(d.tables_sql || '')
    if (!mustParse) { finish(); return }
    syncTablesFromSql({ force: true }).then(finish).catch(function (e) { wbWarn(e); finish() })
  }

  function templateText() {
    const t = (state.meta && state.meta.template) || null
    if (!t) return '需求记录模板（7 段）：基本信息 / 背景与目标 / 功能点 / 相关表 / 验收标准 / 影响面与风险 / 备注'
    const L = ['# 需求记录模板（7 段）', '']
    ;(t.sections || []).forEach(function (s) {
      L.push('## ' + s.no + ' ' + s.name)
      if (s.hint) L.push('> ' + s.hint)
      L.push('')
    })
    L.push('> 提示：功能点用 F1/F2 编号并标 必须 / 应该 / 可选；验收用 A1/A2 编号并注明对应 F 编号。')
    L.push('> UI 参考图（可选）：要还原界面的需求，在 ① 里传截图 / 设计稿；图会存进工作台数据目录（按需求编号分文件夹），纯逻辑需求跳过即可。')
    return L.join('\n')
  }

  // 重启后自动回到上次的编辑现场：活动草稿是「新需求」就直接铺开，是某条需求就打开它再叠草稿
  function restoreActiveDraft() {
    Promise.resolve(A.draftState()).then(function (ds) {
      if (disposed || !ds || !ds.ok || !ds.active) return
      const act = ds.active
      const key = String(act.key || '')
      if (key === 'new') { openNew(); return }
      const m = key.match(/^req:(\d+)$/)
      if (!m) return
      const id = Number(m[1])
      Promise.resolve(A.get(id)).then(function (r) {
        if (disposed) return
        if (r && r.ok) { openRow(id); return }
        // 需求本体已被删：草稿不能跟着空气消失，按新需求恢复
        state.sel = null
        state.draft = blankDraft()
        applyDraftPayload(state.draft, act.payload)
        state.draft.id = 0
        resetSqlUi(state.draft)
        state.dirty = true
        state.draftSavedAt = Number(act.updated_at) || 0
        paintEditor()
        paintList()
        toast('原需求已不存在，草稿已按新需求恢复')
      }).catch(function (e) { wbWarn(e) })
    }).catch(function (e) { wbWarn(e) })
  }

  // ---------- 6. 标题栏入口 + 初始化 ----------
  if (head) {
    head.classList.add('file-head')
    const acts = el('div', 'file-head-acts')
    const draftBtn = el('button', 'file-refresh req-drafts-btn', '草稿箱')
    draftBtn.type = 'button'
    draftBtn.title = '草稿箱：管理自动保存的草稿（看占用、恢复现场、清理）'
    draftBtn.addEventListener('click', function () {
      if (state.draftBox) closeDraftBox()
      else openDraftBox()
    })
    state.draftBtn = draftBtn
    acts.appendChild(draftBtn)
    const tplBtn = el('button', 'file-refresh', '模板')
    tplBtn.type = 'button'
    tplBtn.title = '复制一份空白需求模板（7 段）'
    tplBtn.addEventListener('click', function () {
      Promise.resolve(A.copy(templateText())).then(function () { toast('已复制空白需求模板') })
        .catch(function (e) { toast('复制失败：' + ((e && e.message) || e), true) })
    })
    const newBtn = el('button', 'file-refresh', '＋ 新建')
    newBtn.type = 'button'
    newBtn.title = '按 7 段模板新建一条需求'
    newBtn.addEventListener('click', function () { openNew() })
    acts.appendChild(tplBtn)
    acts.appendChild(newBtn)
    head.appendChild(acts)
  }

  search.addEventListener('input', function () {
    state.q = search.value
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(function () { load() }, 250)
  })

  // 每次打开抽屉都重读一次（别拿旧列表糊弄人）；项目 chips 也重读，刚接入的项目不用重启才出现
  const drawerWrap = body.closest ? body.closest('.panel-drawer') : null
  const onOpen = function () {
    load()
    loadProjects()
    if (state.draftBox) refreshDrafts()
  }
  if (drawerWrap) drawerWrap.addEventListener('drawer-open', onOpen)

  // 关窗 / 切后台的最后一把兜底：用 send 不等回执（主进程侧同步写 SQLite）
  const onUnload = function () {
    if (!state.draft || !state.dirty) return
    try {
      A.draftFlush({ key: draftKeyOf(state.draft), refId: Number(state.draft.id || 0), payload: payloadOf(state.draft) })
    } catch (e) { wbWarn(e) }
  }
  const onHide = function () {
    try { if (document.visibilityState === 'hidden') onUnload() } catch (e) { wbWarn(e) }
  }
  window.addEventListener('beforeunload', onUnload)
  document.addEventListener('visibilitychange', onHide)

  paintEditor()
  paintTimeChip()
  paintInsight()
  Promise.resolve(A.meta()).then(function (r) {
    if (disposed) return
    if (!r || !r.ok) { toast('需求库初始化失败：' + ((r && r.err) || '未知'), true); return }
    state.meta = r
    paintStatusChips()
    paintProjectChips()
    loadProjects()
    load()
    restoreActiveDraft()
  }).catch(function (e) { if (!disposed) toast('需求库初始化失败：' + ((e && e.message) || e), true) })

  return function () {
    disposed = true
    if (searchTimer) clearTimeout(searchTimer)
    if (delTimer) clearTimeout(delTimer)
    if (state.draftTimer) clearTimeout(state.draftTimer)
    if (state.sqlParseTimer) clearTimeout(state.sqlParseTimer)
    if (drawerWrap) drawerWrap.removeEventListener('drawer-open', onOpen)
    window.removeEventListener('beforeunload', onUnload)
    document.removeEventListener('visibilitychange', onHide)
  }
}
