/* global el, renderers, wbWarn */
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

  function statusTone(s) {
    return ({ '待开发': 'todo', '开发中': 'doing', '待验收': 'check', '已完成': 'done', '搁置': 'hold', '取消': 'off' })[s] || 'todo'
  }

  // 本机图片 → 可显示的 file:// 地址（盘符冒号保留，中文 / 空格 / # ? 都转义；与文件面板同一套写法）
  function reqFileUrl(p) {
    const s = String(p || '').replace(/\\/g, '/')
    return 'file:///' + encodeURI(s).replace(/#/g, '%23').replace(/\?/g, '%3F')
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

  // ---------- 2.1 需求脉搏：创建时间 × 状态 × 项目 ----------
  function buildInsight() {
    insight.className = 'req-insight'
    state.insight = insight
    const top = el('div', 'req-insight-top')
    const titleWrap = el('div', 'req-insight-title')
    const title = el('div', 'req-insight-name', '需求脉搏')
    const sub = el('div', 'req-insight-sub', '全局分布 · 点图即筛选，当前筛选高亮')
    titleWrap.appendChild(title)
    titleWrap.appendChild(sub)
    top.appendChild(titleWrap)

    const kpis = el('div', 'req-insight-kpis')
    state.insightKpis = kpis
    top.appendChild(kpis)

    const tools = el('div', 'req-insight-tools')
    const grainBox = el('div', 'req-grain')
    state.grainBox = grainBox
    tools.appendChild(grainBox)
    const resetBtn = el('button', 'req-insight-reset', '重置筛选')
    resetBtn.type = 'button'
    resetBtn.title = '清空状态 / 项目 / 时间筛选，不动搜索词'
    resetBtn.addEventListener('click', clearInsightFilters)
    state.resetBtn = resetBtn
    tools.appendChild(resetBtn)
    const toggle = el('button', 'req-insight-toggle', '收起')
    toggle.type = 'button'
    toggle.addEventListener('click', function () {
      state.insightOpen = !state.insightOpen
      saveInsightPref(state.insightOpen)
      applyInsightOpen()
    })
    state.insightToggle = toggle
    tools.appendChild(toggle)
    top.appendChild(tools)

    insight.appendChild(top)
    const bodyBox = el('div', 'req-insight-body')
    state.insightBody = bodyBox
    insight.appendChild(bodyBox)
    applyInsightOpen()
  }

  function applyInsightOpen() {
    insight.classList.toggle('is-collapsed', !state.insightOpen)
    if (state.insightToggle) {
      state.insightToggle.textContent = state.insightOpen ? '收起' : '展开'
      state.insightToggle.setAttribute('aria-expanded', state.insightOpen ? 'true' : 'false')
    }
  }

  function chartCard(title, sub) {
    const card = el('section', 'req-chart-card')
    const head = el('div', 'req-chart-head')
    head.appendChild(el('span', 'req-chart-title', title))
    if (sub) head.appendChild(el('span', 'req-chart-sub', sub))
    card.appendChild(head)
    const box = el('div', 'req-chart-box')
    card.appendChild(box)
    return { card: card, box: box }
  }

  function chartEmpty(box, text) {
    box.appendChild(el('div', 'req-chart-empty', text || '还没有需求'))
  }

  function bucketOn(b) {
    return !!((state.from || state.to) && state.from === b.start && state.to === b.end)
  }

  // 点柱：同一个月 + 同一个状态再点一次 = 取消；只点轴标签 = 只筛时间
  function pickBucket(b, status) {
    const sameTime = bucketOn(b)
    const sameStatus = status ? state.status === status : true
    if (sameTime && (!status || sameStatus)) {
      state.from = 0
      state.to = 0
      state.timeLabel = ''
      if (status) state.status = ''
    } else {
      state.from = b.start
      state.to = b.end
      state.timeLabel = b.label
      if (status) state.status = status
    }
    afterFilterChange()
  }

  function pickStatus(st) {
    state.status = state.status === st ? '' : st
    afterFilterChange()
  }

  function pickProject(root) {
    const val = root || NO_PROJECT
    state.project = state.project === val ? '' : val
    afterFilterChange()
  }

  function clearInsightFilters() {
    state.status = ''
    state.project = ''
    state.from = 0
    state.to = 0
    state.timeLabel = ''
    afterFilterChange()
  }

  function afterFilterChange() {
    paintTimeChip()
    paintStatusChips()
    paintProjectChips()
    paintInsight()
    load()
  }

  function paintInsight() {
    if (!state.insight) return
    applyInsightOpen()

    // 顶部 KPI：全部 / 近 30 天新增 / 在办
    const kpis = state.insightKpis
    if (kpis) {
      kpis.innerHTML = ''
      const a = state.analytics
      if (!a) {
        kpis.appendChild(el('span', 'req-insight-kpi is-loading', '读取中…'))
      } else {
        const items = [
          ['总需求', a.total],
          ['近30天', '+' + a.recent30],
          ['在办', a.active]
        ]
        items.forEach(function (it) {
          const one = el('span', 'req-insight-kpi')
          one.appendChild(el('span', 'req-insight-kpi-k', it[0]))
          one.appendChild(el('b', 'req-insight-kpi-n', String(it[1])))
          kpis.appendChild(one)
        })
      }
    }
    if (state.resetBtn) state.resetBtn.classList.toggle('is-visible', !!(state.status || state.project || state.from || state.to))

    // 粒度切换：切换后清掉时间筛选，避免旧区间和新柱子对不上
    if (state.grainBox) {
      state.grainBox.innerHTML = ''
      ;[['month', '月'], ['week', '周'], ['day', '日']].forEach(function (pair) {
        const b = el('button', 'req-grain-btn' + (state.grain === pair[0] ? ' is-on' : ''), pair[1])
        b.type = 'button'
        b.title = pair[0] === 'month' ? '最近 12 个月' : (pair[0] === 'week' ? '最近 12 周（周一起）' : '最近 30 天')
        b.addEventListener('click', function () {
          if (state.grain === pair[0]) return
          state.grain = pair[0]
          state.from = 0
          state.to = 0
          state.timeLabel = ''
          paintTimeChip()
          paintInsight()
          load()
        })
        state.grainBox.appendChild(b)
      })
    }

    const box = state.insightBody
    if (!box) return
    box.innerHTML = ''
    const a = state.analytics
    if (!a) {
      box.appendChild(el('div', 'req-chart-empty', '图表读取中；若一直不出现，重启一次工作台以加载统计接口'))
      return
    }
    if (!a.total) {
      box.appendChild(el('div', 'req-chart-empty', '还没有需求：新建第一条后，这里会按创建时间长出柱子'))
      return
    }

    const grainText = state.grain === 'day' ? '最近 30 天' : (state.grain === 'week' ? '最近 12 周' : '最近 12 个月')
    const trend = chartCard('建立时间', grainText + ' · 堆叠 = 状态')
    box.appendChild(trend.card)
    const max = Math.max.apply(null, (a.trend || []).map(function (b) { return b.total }).concat([1]))
    const plot = el('div', 'req-stack-plot')
    const grid = el('div', 'req-stack-grid')
    plot.appendChild(grid)
    const cols = el('div', 'req-stack-cols')
    const labels = el('div', 'req-stack-labels')
    ;(a.trend || []).forEach(function (b, bi) {
      const on = bucketOn(b)
      const dim = !!(state.from || state.to) && !on
      const col = el('div', 'req-stack-col' + (on ? ' is-on' : '') + (dim ? ' is-dim' : ''))
      const area = el('div', 'req-stack-area')
      area.title = b.label + ' · 新建 ' + b.total + ' 条（点击按时间筛选）'
      area.addEventListener('click', function (ev) {
        if (ev.target && ev.target.closest && ev.target.closest('.req-stack-seg')) return
        pickBucket(b, '')
      })
      const bar = el('div', 'req-stack-bar')
      bar.style.height = (b.total ? Math.max(2, (b.total / max) * 100) : 0) + '%'
      ;(statusList()).forEach(function (st) {
        const n = Number(b.byStatus && b.byStatus[st]) || 0
        if (!n) return
        const seg = el('button', 'req-stack-seg ' + statusTone(st))
        seg.type = 'button'
        seg.style.flex = String(n)
        seg.title = b.label + ' · ' + st + ' ' + n + ' 条（点击按时间 + 状态筛选）'
        seg.setAttribute('aria-label', b.label + ' ' + st + ' ' + n + ' 条')
        if (state.status && state.status !== st) seg.classList.add('is-dim')
        seg.addEventListener('click', function (ev) {
          ev.stopPropagation()
          pickBucket(b, st)
        })
        bar.appendChild(seg)
      })
      if (!b.total) area.appendChild(el('span', 'req-stack-zero'))
      area.appendChild(bar)
      col.appendChild(area)
      const show = state.grain !== 'day' || bi % 5 === 0 || bi === (a.trend || []).length - 1
      const lab = el('button', 'req-axis-label' + (show ? '' : ' is-blank') + (dim ? ' is-dim' : ''), show ? b.label : '')
      lab.type = 'button'
      lab.tabIndex = show ? 0 : -1
      lab.title = b.label + ' · 新建 ' + b.total + ' 条（点击按时间筛选）'
      lab.setAttribute('aria-label', b.label + ' 新建 ' + b.total + ' 条')
      lab.addEventListener('click', function () { pickBucket(b, '') })
      labels.appendChild(lab)
      cols.appendChild(col)
    })
    plot.appendChild(cols)
    plot.appendChild(labels)
    trend.box.appendChild(plot)
    if (a.bucketTotal < a.total) {
      trend.box.appendChild(el('div', 'req-chart-note', '区间内 ' + a.bucketTotal + ' 条；另有 ' + (a.total - a.bucketTotal) + ' 条更早，不计入当前时间窗'))
    }

    // 项目分布：条数最多的优先，列表可滚动；点一条 = 项目筛选
    const proj = chartCard('所属项目', '点项目条 = 只看这个项目')
    box.appendChild(proj.card)
    const projectRows = a.byProject || []
    if (!projectRows.length) {
      chartEmpty(proj.box, '还没有项目数据')
    } else {
      const pMax = Math.max.apply(null, projectRows.map(function (p) { return p.count }).concat([1]))
      const list = el('div', 'req-proj-list')
      projectRows.forEach(function (p) {
        const active = p.root ? state.project === p.root : state.project === NO_PROJECT
        const btn = el('button', 'req-proj-row' + (active ? ' is-on' : '') + (state.project && !active ? ' is-dim' : ''))
        btn.type = 'button'
        btn.title = (p.root || '未填项目') + ' · ' + p.count + ' 条'
        btn.setAttribute('aria-label', '筛选项目 ' + (p.name || p.root || '未填项目') + '，' + p.count + ' 条')
        const line = el('span', 'req-proj-line')
        line.appendChild(el('span', 'req-proj-name', p.name || p.root || '未填项目'))
        line.appendChild(el('span', 'req-proj-count', String(p.count)))
        btn.appendChild(line)
        const track = el('span', 'req-proj-track')
        const fill = el('span', 'req-proj-fill')
        fill.style.width = Math.max(4, (p.count / pMax) * 100) + '%'
        track.appendChild(fill)
        btn.appendChild(track)
        btn.addEventListener('click', function () { pickProject(p.root) })
        list.appendChild(btn)
      })
      proj.box.appendChild(list)
      if (projectRows.length > 4) proj.box.appendChild(el('div', 'req-chart-note', '共 ' + projectRows.length + ' 个项目，列表可滚动'))
    }

    // 状态分布：点一行 = 状态筛选；和时间轴用同一套颜色
    const stCard = chartCard('状态分布', '点一行 = 只看这个状态')
    box.appendChild(stCard.card)
    const statuses = statusList().concat(Object.keys(a.byStatus || {}).filter(function (s) {
      return statusList().indexOf(s) < 0
    }))
    const stMax = Math.max.apply(null, statuses.map(function (s) { return Number(a.byStatus[s]) || 0 }).concat([1]))
    const stBox = el('div', 'req-status-list')
    statuses.forEach(function (st) {
      const n = Number(a.byStatus[st]) || 0
      const active = state.status === st
      const btn = el('button', 'req-status-row' + (active ? ' is-on' : '') + (state.status && !active ? ' is-dim' : ''))
      btn.type = 'button'
      btn.title = st + ' · ' + n + ' 条'
      btn.setAttribute('aria-label', '筛选状态 ' + st + '，' + n + ' 条')
      const dot = el('span', 'req-dot ' + statusTone(st), st)
      btn.appendChild(dot)
      const track = el('span', 'req-status-track')
      const fill = el('span', 'req-status-fill ' + statusTone(st))
      fill.style.width = (n ? Math.max(3, (n / stMax) * 100) : 0) + '%'
      track.appendChild(fill)
      btn.appendChild(track)
      btn.appendChild(el('span', 'req-status-count', String(n)))
      btn.addEventListener('click', function () { pickStatus(st) })
      stBox.appendChild(btn)
    })
    stCard.box.appendChild(stBox)
  }

  // 选中区是否落在某个元素里（拖选编号复制时用来吞掉那次 click：复制不该顺带打开记录）
  function pickedIn(box) {
    try {
      const s = window.getSelection()
      if (!s || s.isCollapsed) return false
      const n = s.anchorNode
      return !!(n && (n === box || (box.contains && box.contains(n))))
    } catch (e) { return false }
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

  // ---------- 3.1 UI 参考图（可选）：有界面稿才传，纯逻辑需求空着 ----------
  function uiCfg() {
    return (state.meta && state.meta.template && state.meta.template.images) || {}
  }

  function uiMax() {
    return Math.max(1, Number(uiCfg().max) || 12)
  }

  function openUiImage(im) {
    const p = im && im.path
    if (!p) { toast('图片文件不在了：可能被从 外壳\\data\\需求附件 下对应需求的文件夹删掉了', true); return }
    const S = window.app && window.app.app
    if (!S || typeof S.openPath !== 'function') { toast('当前版本打不开图片：重启一次工作台', true); return }
    Promise.resolve(S.openPath(p)).catch(function (e) {
      toast('打开图片失败：' + ((e && e.message) || e), true)
    })
  }

  // 打开这条需求在 外壳\data\需求附件 下的图片目录（用户不用自己去建文件夹找图）
  function openUiDir(dir) {
    const S = window.app && window.app.app
    if (!S || typeof S.openPath !== 'function') { toast('当前版本打不开文件夹：重启一次工作台', true); return }
    Promise.resolve(S.openPath(dir)).catch(function (e) {
      toast('打开目录失败：' + ((e && e.message) || e), true)
    })
  }

  function removeUiImage(ii) {
    const d = state.draft
    if (!d || !Array.isArray(d.ui)) return
    d.ui.splice(ii, 1)
    markDirty()
    renderUi(state.uiBox)
  }

  function appendUiImages(list) {
    const d = state.draft
    if (!d) return
    if (!Array.isArray(d.ui)) d.ui = []
    const imgs = (list || []).filter(function (x) { return x && x.rel })
    if (!imgs.length) return
    const max = uiMax()
    const room = max - d.ui.length
    if (room <= 0) { toast('一条需求最多 ' + max + ' 张参考图，先删掉一些再加', true); return }
    d.ui = d.ui.concat(imgs.slice(0, room))
    markDirty()
    renderUi(state.uiBox)
    if (imgs.length > room) toast('只加了 ' + room + ' 张：一条需求最多 ' + max + ' 张', true)
  }

  function handleAddResult(r, verb) {
    if (!r) { toast(verb + '没回话：重启一次工作台（主进程 / preload 未更新）', true); return }
    if (r.canceled) return
    if (r.folder) state.uiFolder = String(r.folder)
    if (!r.ok) { toast(verb + '失败：' + (r.err || '未知'), true); return }
    appendUiImages(r.images)
    if (r.skipped && r.skipped.length) toast('部分图片没加进来：' + r.skipped.join('；'), true)
    else if (r.images && r.images.length) toast('已加入 ' + r.images.length + ' 张参考图')
  }

  function pickUi() {
    if (!state.draft || state.uiBusy) return
    if (!A || typeof A.pickImages !== 'function') { toast('当前版本还没有选图功能：重启一次工作台', true); return }
    state.uiBusy = true
    Promise.resolve(A.pickImages(uiFolderHint(state.draft))).then(function (r) {
      state.uiBusy = false
      if (disposed) return
      handleAddResult(r, '选图')
    }).catch(function (e) {
      state.uiBusy = false
      if (!disposed) toast('选图失败：' + ((e && e.message) || e), true)
    })
  }

  function pasteUi() {
    if (!state.draft || state.uiBusy) return
    if (!A || typeof A.pasteImage !== 'function') { toast('当前版本还不支持粘贴截图：重启一次工作台', true); return }
    state.uiBusy = true
    Promise.resolve(A.pasteImage(uiFolderHint(state.draft))).then(function (r) {
      state.uiBusy = false
      if (disposed) return
      handleAddResult(r, '粘贴截图')
    }).catch(function (e) {
      state.uiBusy = false
      if (!disposed) toast('粘贴截图失败：' + ((e && e.message) || e), true)
    })
  }

  // 拖进来的图：先经 webUtils 拿真实路径（老壳退回 File.path），再交给主进程复制
  function dropUi(ev) {
    ev.preventDefault()
    ev.stopPropagation()
    if (!state.draft) return
    const files = []
    try {
      const dt = ev.dataTransfer
      if (dt && dt.files) for (let i = 0; i < dt.files.length; i++) files.push(dt.files[i])
    } catch (e) { wbWarn(e) }
    if (!files.length) return
    const paths = files.map(function (f) {
      try {
        return (window.app && typeof window.app.filePath === 'function')
          ? window.app.filePath(f) : (f.path || '')
      } catch (e) { return '' }
    }).filter(Boolean)
    if (!paths.length) { toast('没认出拖进来的文件路径：改用「选择图片」', true); return }
    if (!A || typeof A.attachImages !== 'function') { toast('当前版本还不支持拖图：重启一次工作台', true); return }
    if (state.uiBusy) return
    state.uiBusy = true
    Promise.resolve(A.attachImages(paths, uiFolderHint(state.draft))).then(function (r) {
      state.uiBusy = false
      if (disposed) return
      handleAddResult(r, '拖入图片')
    }).catch(function (e) {
      state.uiBusy = false
      if (!disposed) toast('拖入图片失败：' + ((e && e.message) || e), true)
    })
  }

  function renderUi(box) {
    state.uiBox = box
    if (!box) return
    box.innerHTML = ''
    const d = state.draft
    if (!d) return
    if (!Array.isArray(d.ui)) d.ui = []
    const ui = d.ui
    const max = uiMax()
    const mb = Math.round((Number(uiCfg().maxBytes) || 20971520) / 1048576)

    if (ui.length) {
      const grid = el('div', 'req-ui-grid')
      ui.forEach(function (im, ii) {
        const card = el('div', 'req-ui-card')
        const frame = el('div', 'req-ui-frame')
        const src = im.thumbPath || im.path
        if (src) {
          const img = el('img', 'req-ui-thumb')
          img.src = reqFileUrl(src)
          img.alt = im.name || 'UI 参考图'
          img.loading = 'lazy'
          img.title = (im.name || '') + (im.path ? '\n' + im.path : '')
          img.addEventListener('click', function () { openUiImage(im) })
          img.addEventListener('error', function () { frame.classList.add('is-broken') })
          frame.appendChild(img)
        } else {
          frame.classList.add('is-broken')
        }
        frame.appendChild(el('span', 'req-ui-miss', '缩略图没加载出来，点「打开原图」'))
        card.appendChild(frame)
        const name = el('div', 'req-ui-name', im.name || '（未命名）')
        name.title = im.path || im.rel || ''
        card.appendChild(name)
        const note = el('input', 'req-in req-ui-note')
        note.type = 'text'
        note.value = im.note || ''
        note.placeholder = '这图指什么（可选），例如「登录页改版前」'
        note.addEventListener('input', function () { im.note = note.value; markDirty() })
        card.appendChild(note)
        const acts = el('div', 'req-ui-acts')
        const open = el('button', 'req-soft-btn', '打开原图')
        open.type = 'button'
        open.addEventListener('click', function () { openUiImage(im) })
        acts.appendChild(open)
        const del = el('button', 'req-icon-btn', '✕')
        del.type = 'button'
        del.title = '从这条需求里移除这张图（文件先留在需求的图片文件夹里，删需求时才整组清）'
        del.addEventListener('click', function () { removeUiImage(ii) })
        acts.appendChild(del)
        card.appendChild(acts)
        grid.appendChild(card)
      })
      box.appendChild(grid)

      // 图片都在工作台数据目录的同一个文件夹里：直接把目录亮出来（可打开 / 可复制），
      // 提示词里也只给这个目录，用户不用自己建文件夹
      const dir = uiDirOf(ui)
      if (dir) {
        const bar = el('div', 'req-ui-dir')
        const txt = el('span', 'req-ui-dir-p', '图片目录：' + dir)
        txt.title = dir
        bar.appendChild(txt)
        const openDir = el('button', 'req-soft-btn', '打开目录')
        openDir.type = 'button'
        openDir.title = '在资源管理器里打开这条需求的图片目录'
        openDir.addEventListener('click', function () { openUiDir(dir) })
        bar.appendChild(openDir)
        const copyDir = el('button', 'req-soft-btn', '复制路径')
        copyDir.type = 'button'
        copyDir.title = '把图片目录路径复制出来（自己写提示词时也能直接用）'
        copyDir.addEventListener('click', function () {
          Promise.resolve(A.copy(dir)).then(function () { toast('已复制图片目录') })
            .catch(function (e) { toast('复制失败：' + ((e && e.message) || e), true) })
        })
        bar.appendChild(copyDir)
        box.appendChild(bar)
      }
    }

    const drop = el('div', 'req-ui-drop')
    drop.appendChild(el('span', 'req-ui-drop-t',
      ui.length ? ('继续加图（' + ui.length + ' / ' + max + '）')
        : ('把 UI 参考图拖到这里；没有界面稿就跳过（可选，最多 ' + max + ' 张）')))
    drop.appendChild(el('span', 'req-ui-drop-s', 'png / jpg / jpeg / webp / gif / bmp，单张 ≤ ' + mb + ' MB；也可以粘贴截图'))
    const btns = el('div', 'req-btn-row req-ui-btns')
    const pick = el('button', 'req-soft-btn', '＋ 选择图片')
    pick.type = 'button'
    pick.addEventListener('click', pickUi)
    btns.appendChild(pick)
    const paste = el('button', 'req-soft-btn', '粘贴截图')
    paste.type = 'button'
    paste.title = '把剪贴板里的图（Win+Shift+S 截图）直接加进来'
    paste.addEventListener('click', pasteUi)
    btns.appendChild(paste)
    drop.appendChild(btns)
    drop.addEventListener('dragover', function (ev) { ev.preventDefault(); drop.classList.add('is-over') })
    drop.addEventListener('dragleave', function () { drop.classList.remove('is-over') })
    drop.addEventListener('drop', function (ev) { drop.classList.remove('is-over'); dropUi(ev) })
    box.appendChild(drop)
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

  // ---------- 4.1 草稿箱：看占用 / 恢复现场 / 清理（2026-12-02） ----------
  function paintDraftBtn() {
    const b = state.draftBtn
    if (!b) return
    const n = Number(state.draftCount) || 0
    b.textContent = state.draftBox ? '返回编辑' : ('草稿箱' + (n ? ' ' + n : ''))
    b.classList.toggle('on', !!state.draftBox)
    b.title = state.draftBox
      ? '收起草稿箱，回到编辑区'
      : ('草稿箱：管理自动保存的草稿' + (n ? '（' + n + ' 条）' : '（暂无）'))
  }

  // 确认框：优先用工作台统一样式，老壳退回系统 confirm（文案不丢）
  function confirmDraft(opts) {
    if (typeof window.__wbConfirm === 'function') return window.__wbConfirm(opts)
    const lines = [opts.title || '请确认', opts.message || ''].concat(opts.points || [])
    return Promise.resolve(window.confirm(lines.filter(Boolean).join('\n')))
  }

  function openDraftBox() {
    if (state.draftBox) return
    // 先把编辑现场落盘：草稿箱一打开，当前输入就不能再只挂在内存里
    const askingFor = state.draft
    flushDraft().then(function (r) {
      if (!r || !r.ok || disposed || state.draftBox) return
      // 等回执期间用户可能已经切到别的条目 / 新建：草稿箱不抢编辑区的焦点
      if (state.draft !== askingFor) return
      state.draftBox = true
      state.draftSel = {}
      form.style.display = 'none'
      foot.style.display = 'none'
      draftsPane.style.display = ''
      paintDraftBtn()
      refreshDrafts()
    })
  }

  function closeDraftBox() {
    if (!state.draftBox) return
    state.draftBox = false
    draftsPane.style.display = 'none'
    form.style.display = ''
    foot.style.display = ''
    paintDraftBtn()
  }

  function paintDraftLoading() {
    const box = state.draftPane
    if (!box) return
    box.innerHTML = ''
    box.appendChild(el('div', 'req-drafts-title', '草稿箱'))
    box.appendChild(el('div', 'req-drafts-empty', '读取草稿…'))
  }

  function paintDraftsError(text) {
    const box = state.draftPane
    if (!box) return
    box.innerHTML = ''
    box.appendChild(el('div', 'req-drafts-title', '草稿箱'))
    box.appendChild(el('div', 'req-drafts-empty', text))
    const retry = el('button', 'req-btn req-btn-ghost', '重新读取')
    retry.type = 'button'
    retry.addEventListener('click', refreshDrafts)
    box.appendChild(retry)
  }

  function refreshDrafts() {
    if (!state.draftBox || disposed) return
    if (!A || typeof A.draftList !== 'function') {
      paintDraftsError('当前版本还没有草稿箱：重启一次工作台（主进程 / preload 未更新）')
      return
    }
    state.draftBusy = true
    paintDraftLoading()
    Promise.resolve(A.draftList()).then(function (r) {
      state.draftBusy = false
      if (disposed) return
      if (!r || !r.ok) {
        paintDraftsError('草稿箱读取失败：' + ((r && r.err) || '主进程没回话'))
        return
      }
      state.drafts = r.rows || []
      state.draftTotals = r.totals || null
      state.draftOrphans = r.orphans || null
      // 「当前编辑」以编辑区实际打开的为准；没有编辑现场时才信库里记的活动草稿（重启会恢复它）
      const curKey = state.draft ? draftKeyOf(state.draft) : ''
      if (curKey) {
        state.drafts.forEach(function (row) { row.active = row.key === curKey })
      }
      state.draftCount = state.drafts.length
      const keep = {}
      state.drafts.forEach(function (row) {
        // 当前正在编辑的草稿不参与批量勾选；刷新后已消失的 key 顺手丢掉
        if (state.draftSel[row.key] && !row.active) keep[row.key] = true
      })
      state.draftSel = keep
      paintDraftBtn()
      renderDrafts()
    }).catch(function (e) {
      state.draftBusy = false
      if (!disposed) paintDraftsError('草稿箱读取失败：' + ((e && e.message) || e))
    })
  }

  function draftSelectable(r) { return !r.active }

  function draftSelectedKeys() {
    return state.drafts.filter(function (r) {
      return state.draftSel[r.key] && draftSelectable(r)
    }).map(function (r) { return r.key })
  }

  function draftSummary() {
    const t = state.draftTotals || { count: 0, textBytes: 0, imageBytes: 0, imageFiles: 0 }
    return '共 ' + state.drafts.length + ' 条 · 文本 ' + fmtBytes(t.textBytes)
      + ' · 图片 ' + fmtBytes(t.imageBytes) + (t.imageFiles ? '（' + t.imageFiles + ' 张）' : '')
  }

  function paintDraftActs() {
    const box = state.draftActsBox
    if (!box) return
    box.innerHTML = ''
    const cutoff = Date.now() - 7 * 86400000
    const oldCount = state.drafts.filter(function (r) {
      return !r.active && r.updated_at && r.updated_at < cutoff
    }).length
    const selected = draftSelectedKeys()

    const oldBtn = el('button', 'req-btn req-btn-ghost', '清理 7 天前的草稿' + (oldCount ? '（' + oldCount + '）' : ''))
    oldBtn.type = 'button'
    oldBtn.disabled = !oldCount || state.draftBusy
    oldBtn.title = oldCount ? '删掉 7 天没动过的草稿；当前正在编辑的不会清' : '没有 7 天前的草稿'
    oldBtn.addEventListener('click', function () {
      const keys = state.drafts.filter(function (r) {
        return !r.active && r.updated_at && r.updated_at < cutoff
      }).map(function (r) { return r.key })
      requestPurgeDrafts(keys, '清理 ' + keys.length + ' 条旧草稿？')
    })
    box.appendChild(oldBtn)

    const selBtn = el('button', 'req-btn', '删除选中' + (selected.length ? '（' + selected.length + '）' : ''))
    selBtn.type = 'button'
    selBtn.disabled = !selected.length || state.draftBusy
    selBtn.title = '删掉列表里勾选的草稿'
    selBtn.addEventListener('click', function () { requestPurgeDrafts(draftSelectedKeys()) })
    box.appendChild(selBtn)

    const allBtn = el('button', 'req-btn req-btn-danger', '清空全部')
    allBtn.type = 'button'
    allBtn.disabled = !state.drafts.length || state.draftBusy
    allBtn.title = '删掉所有自动保存的草稿（包括当前正在编辑的那条）'
    allBtn.addEventListener('click', function () {
      requestPurgeDrafts(state.drafts.map(function (r) { return r.key }), '清空全部 ' + state.drafts.length + ' 条草稿？')
    })
    box.appendChild(allBtn)

    const refresh = el('button', 'req-btn req-btn-ghost', state.draftBusy ? '读取中…' : '刷新')
    refresh.type = 'button'
    refresh.disabled = state.draftBusy
    refresh.addEventListener('click', refreshDrafts)
    box.appendChild(refresh)
  }

  function draftRowNode(r) {
    const row = el('div', 'req-drafts-row' + (r.active ? ' is-active' : ''))
    const pick = el('input', 'req-f-req req-drafts-pick')
    pick.type = 'checkbox'
    pick.checked = !!state.draftSel[r.key]
    pick.disabled = !draftSelectable(r)
    pick.title = r.active ? '当前正在编辑的草稿，不参与批量勾选；可用右侧「删除」单条清理' : '勾选后可批量删除'
    pick.addEventListener('change', function () {
      if (pick.checked) state.draftSel[r.key] = true
      else delete state.draftSel[r.key]
      paintDraftList()
      paintDraftActs()
    })
    row.appendChild(pick)

    const main = el('div', 'req-drafts-row-main')
    const title = el('div', 'req-drafts-row-title', r.title || '（未填标题）')
    title.title = r.title || ''
    main.appendChild(title)
    const meta = el('div', 'req-drafts-row-meta')
    meta.appendChild(el('span', 'req-meta-t', r.kind === 'new'
      ? '新建未保存'
      : (r.missing ? '原需求已删除' : (r.code || ('需求 #' + r.ref_id)))))
    if (r.kind === 'req' && !r.missing && r.ref_title && r.ref_title !== r.title) {
      const ref = el('span', 'req-meta-t', '已存标题：' + r.ref_title)
      ref.title = r.ref_title
      meta.appendChild(ref)
    }
    meta.appendChild(el('span', 'req-meta-t', '改于 ' + (fmtTime(r.updated_at) || '-')))
    const size = el('span', 'req-meta-t', '约 ' + fmtBytes((Number(r.bytes) || 0) + (Number(r.imageBytes) || 0)))
    size.title = '草稿文本 ' + fmtBytes(r.bytes) + ' · 图片 ' + fmtBytes(r.imageBytes)
      + '（图片若已被正式需求引用，不会随草稿删除）'
    meta.appendChild(size)
    if (r.imageCount) meta.appendChild(el('span', 'req-meta-t', r.imageCount + ' 张图'))
    if (r.active) meta.appendChild(el('span', 'req-drafts-tag', '当前编辑'))
    main.appendChild(meta)
    row.appendChild(main)

    const acts = el('div', 'req-drafts-row-acts')
    const back = el('button', 'req-soft-btn', '恢复')
    back.type = 'button'
    back.title = '回到这条草稿的编辑现场'
    back.addEventListener('click', function () { restoreDraftRow(r) })
    acts.appendChild(back)
    const del = el('button', 'req-soft-btn req-drafts-del', '删除')
    del.type = 'button'
    del.title = '删除这条草稿（不动已保存的需求）'
    del.addEventListener('click', function () { requestPurgeDrafts([r.key]) })
    acts.appendChild(del)
    row.appendChild(acts)
    return row
  }

  function paintDraftList() {
    const box = state.draftListBox
    if (!box) return
    const top = box.scrollTop
    box.innerHTML = ''
    if (!state.drafts.length) {
      box.appendChild(el('div', 'req-drafts-empty', '没有草稿。编辑需求时离开、关窗或还没点保存的内容，会自动存到这里。'))
      return
    }
    const head = el('div', 'req-drafts-list-head')
    const all = el('input', 'req-f-req req-drafts-pick')
    all.type = 'checkbox'
    const selectable = state.drafts.filter(draftSelectable)
    const chosen = draftSelectedKeys().length
    all.checked = !!selectable.length && chosen === selectable.length
    all.indeterminate = chosen > 0 && chosen < selectable.length
    all.disabled = !selectable.length
    all.title = '全选可清理的草稿（当前编辑中的草稿不参与批量勾选）'
    all.addEventListener('change', function () {
      state.draftSel = {}
      if (all.checked) selectable.forEach(function (r) { state.draftSel[r.key] = true })
      paintDraftList()
      paintDraftActs()
    })
    head.appendChild(all)
    head.appendChild(el('span', '', '全选'))
    const count = el('span', 'req-drafts-head-count', '共 ' + state.drafts.length + ' 条')
    head.appendChild(count)
    box.appendChild(head)
    state.drafts.forEach(function (r) { box.appendChild(draftRowNode(r)) })
    box.scrollTop = top
  }

  function renderDrafts() {
    const box = state.draftPane
    if (!box) return
    box.innerHTML = ''
    const head = el('div', 'req-drafts-head')
    const line = el('div', 'req-drafts-title-line')
    line.appendChild(el('div', 'req-drafts-title', '草稿箱'))
    line.appendChild(el('div', 'req-drafts-sum', draftSummary()))
    head.appendChild(line)
    head.appendChild(el('div', 'req-drafts-sub',
      '自动保存的编辑现场：切换条目 / 关窗都会留一份。恢复会回到当时的内容；删除只清草稿，不动已保存的需求。'))
    box.appendChild(head)

    state.draftActsBox = el('div', 'req-drafts-acts')
    box.appendChild(state.draftActsBox)
    paintDraftActs()

    const o = state.draftOrphans
    if (o && o.count) {
      const bar = el('div', 'req-drafts-orphan')
      bar.appendChild(el('span', 'req-drafts-orphan-t',
        '孤儿图片：' + o.count + ' 个目录 · ' + o.files + ' 个文件 · ' + fmtBytes(o.bytes)))
      const clean = el('button', 'req-soft-btn', '清理孤儿图片')
      clean.type = 'button'
      clean.title = '这些 草稿-* 目录已经没有任何草稿或需求引用'
      clean.addEventListener('click', requestOrphanPurge)
      bar.appendChild(clean)
      box.appendChild(bar)
    }

    state.draftListBox = el('div', 'req-drafts-list')
    box.appendChild(state.draftListBox)
    paintDraftList()
  }

  function requestPurgeDrafts(keys, titleText) {
    if (!keys || !keys.length || state.draftBusy) return
    const picked = state.drafts.filter(function (r) { return keys.indexOf(r.key) >= 0 })
    if (!picked.length) return
    const bytes = picked.reduce(function (n, r) {
      return n + (Number(r.bytes) || 0) + (Number(r.imageBytes) || 0)
    }, 0)
    const hasActive = picked.some(function (r) { return r.active })
    const points = ['共 ' + picked.length + ' 条，约 ' + fmtBytes(bytes) + '（草稿文本 + 图片引用）']
    if (hasActive) points.push('包含当前正在编辑的草稿：删完编辑区会回到已保存内容（新需求会清空）')
    confirmDraft({
      kind: 'danger',
      icon: 'trash',
      danger: true,
      title: titleText || ('删除 ' + picked.length + ' 条草稿？'),
      message: '删掉后不能再恢复。',
      points: points,
      hint: '只清自动保存的编辑现场，不动已保存的需求；草稿里没被需求引用的图片会一起清掉。',
      okText: '删除草稿',
      cancelText: '取消'
    }).then(function (ok) {
      if (ok && !disposed) doDraftPurge({ keys: keys })
    }).catch(function (e) {
      if (!disposed) toast('确认框没弹出来：' + ((e && e.message) || e), true)
    })
  }

  function doDraftPurge(args) {
    if (!A || typeof A.draftPurge !== 'function') {
      toast('当前版本还没有草稿清理：重启一次工作台', true)
      return
    }
    state.draftBusy = true
    paintDraftActs()
    Promise.resolve(A.draftPurge(args)).then(function (r) {
      state.draftBusy = false
      if (disposed) return
      if (!r || !r.ok) {
        toast('清理草稿失败：' + ((r && r.err) || '主进程没回话'), true)
        paintDraftActs()
        return
      }
      if (!r.removed) {
        toast('没有可清理的草稿')
        refreshDrafts()
        return
      }
      toast('已清理 ' + r.removed + ' 条草稿（约 ' + fmtBytes(r.bytes) + '）')
      afterDraftPurge(r.keys || [])
      refreshDrafts()
    }).catch(function (e) {
      state.draftBusy = false
      if (!disposed) {
        toast('清理草稿失败：' + ((e && e.message) || e), true)
        paintDraftActs()
      }
    })
  }

  // 删到当前编辑的草稿：编辑区回到已保存内容；没有 id 的新需求就清空（删草稿 = 放弃这次输入）
  function resetEditorAfterDraftPurge() {
    if (!state.draft) return
    const id = Number(state.draft.id || 0)
    if (state.draftTimer) { clearTimeout(state.draftTimer); state.draftTimer = 0 }
    state.draftSavedAt = 0
    state.dirty = false
    if (!id) {
      state.sel = null
      state.draft = blankDraft()
      state.uiFolder = newDraftFolder()
      resetSqlUi(state.draft)
      paintEditor()
      return
    }
    Promise.resolve(A.get(id)).then(function (r) {
      if (disposed) return
      if (r && r.ok) {
        state.sel = r.row
        state.draft = rowToDraft(r.row)
        state.uiFolder = folderFromUi(state.draft.ui) || String(r.row.code || '')
      } else {
        state.sel = null
        state.draft = blankDraft()
        state.uiFolder = newDraftFolder()
      }
      resetSqlUi(state.draft)
      state.dirty = false
      paintEditor()
    }).catch(function (e) {
      wbWarn(e)
      if (!disposed) paintEditor()
    })
  }

  function afterDraftPurge(keys) {
    let touched = false
    ;(keys || []).forEach(function (key) {
      const m = String(key).match(/^req:(\d+)$/)
      if (m) delete state.draftMarks[Number(m[1])]
      if (state.draft && draftKeyOf(state.draft) === String(key)) touched = true
    })
    if (touched) resetEditorAfterDraftPurge()
    refreshDraftMarks()
  }

  function requestOrphanPurge() {
    const o = state.draftOrphans
    if (!o || !o.count || state.draftBusy) return
    confirmDraft({
      kind: 'warn',
      icon: 'trash',
      title: '清理 ' + o.count + ' 个孤儿图片目录？',
      message: '这些 草稿-* 目录没有被任何草稿或需求引用，删掉不影响正在用的图。',
      points: ['约 ' + fmtBytes(o.bytes) + ' · ' + o.files + ' 个文件'],
      hint: '删除后不能恢复；目录里如果还有手动放进去的文件，也会一起清掉。',
      okText: '清理图片',
      cancelText: '取消'
    }).then(function (ok) {
      if (!ok || disposed) return
      if (!A || typeof A.draftPurgeOrphans !== 'function') {
        toast('当前版本还没有孤儿图片清理：重启一次工作台', true)
        return
      }
      state.draftBusy = true
      paintDraftActs()
      Promise.resolve(A.draftPurgeOrphans([state.uiFolder])).then(function (r) {
        state.draftBusy = false
        if (disposed) return
        if (!r || !r.ok) {
          toast('清理孤儿图片失败：' + ((r && r.err) || '未知'), true)
          paintDraftActs()
          return
        }
        toast('已清理 ' + r.removed + ' 个目录，释放 ' + fmtBytes(r.bytes))
        refreshDrafts()
      }).catch(function (e) {
        state.draftBusy = false
        if (!disposed) {
          toast('清理孤儿图片失败：' + ((e && e.message) || e), true)
          paintDraftActs()
        }
      })
    }).catch(function (e) {
      if (!disposed) toast('确认框没弹出来：' + ((e && e.message) || e), true)
    })
  }

  // 恢复「新建未保存」草稿：直接读库铺回编辑区，**不能走 openNew()** ——
  //   openNew 对「当前就有新需求在改」会弹「重新开始会覆盖草稿」并把 new 草稿删掉，
  //   用户点「恢复」反而清空。这里和 openRow 同一条路：先落当前现场，再读草稿，不删任何东西。
  function restoreNewDraftRow() {
    // 编辑区已经就是这条草稿且动过（dirty）⇒ 以编辑区为准，直接回编辑区；
    // 空白新需求（dirty=false）仍要从库里把内容读回来
    if (state.draft && !state.draft.id && draftKeyOf(state.draft) === 'new' && state.dirty) {
      closeDraftBox()
      return
    }
    const askingFor = state.draft
    flushDraft().then(function (fr) {
      if (!fr || !fr.ok || disposed) return
      if (state.draft !== askingFor) return   // 回执期间已切到别的条目，别把编辑区抢回来
      return Promise.resolve(A.draftGet('new')).then(function (g) {
        if (disposed) return
        if (!g || !g.ok) { toast('这条草稿已经不在了', true); refreshDraftMarks(); return }
        closeDraftBox()
        state.sel = null
        state.draft = blankDraft()
        applyDraftPayload(state.draft, g.draft.payload)
        state.draft.id = 0
        state.uiFolder = folderFromUi(state.draft.ui) || newDraftFolder()
        resetSqlUi(state.draft)
        state.dirty = true
        state.draftSavedAt = Number(g.draft.updated_at) || 0
        paintEditor()
        paintList()
        toast('已恢复未保存的新需求草稿')
      })
    }).catch(function (e) {
      if (!disposed) toast('恢复草稿失败：' + ((e && e.message) || e), true)
    })
  }

  // 恢复某条草稿：需求还在就正常打开；需求被删了就按新需求铺开（内容和图片都带回来）
  // 恢复动作真正开始才收起草稿箱 —— 中途取消（覆盖确认 / 读库失败）要留在草稿箱里
  function restoreDraftRow(r) {
    if (r.key === 'new') { restoreNewDraftRow(); return }
    const id = Number(r.ref_id) || 0
    if (!id) return
    Promise.resolve(A.get(id)).then(function (res) {
      if (disposed) return
      if (res && res.ok) { openRow(id); return }
      // 切走前先把当前编辑现场落盘；恢复孤儿草稿不能顺手丢掉正在写的内容
      const askingFor = state.draft
      return flushDraft().then(function (fr) {
        if (!fr || !fr.ok) return
        if (state.draft !== askingFor) return   // 回执期间已切到别的条目，别把编辑区抢回来
        const restoreNow = function () {
          closeDraftBox()
          return Promise.resolve(A.draftGet(r.key)).then(function (g) {
            if (disposed) return
            if (!g || !g.ok) { toast('这条草稿已经不在了', true); refreshDraftMarks(); return }
            state.sel = null
            state.draft = blankDraft()
            applyDraftPayload(state.draft, g.draft.payload)
            state.draft.id = 0
            state.uiFolder = folderFromUi(state.draft.ui) || newDraftFolder()
            resetSqlUi(state.draft)
            state.dirty = true
            state.draftSavedAt = Number(g.draft.updated_at) || 0
            paintEditor()
            paintList()
            toast('原需求已不存在，草稿已按新需求恢复')
          })
        }
        // 恢复会把内容装进「新建」；库里已有新需求草稿时先问，别无声覆盖用户正在写的东西
        if (!state.newDraftOnDisk) return restoreNow()
        return confirmDraft({
          kind: 'danger',
          title: '恢复这条草稿？',
          message: '恢复后内容会装进「新建需求」，草稿箱里那条「新建未保存」的草稿会被覆盖。',
          hint: '原需求已删除；这条草稿本身会留在草稿箱，直到你手动删除。',
          okText: '恢复并覆盖',
          cancelText: '取消'
        }).then(function (ok) {
          if (!ok || disposed) return
          return Promise.resolve(A.draftClear('new')).then(function () {
            state.newDraftOnDisk = false
            state.draftCount = Math.max(0, state.draftCount - 1)
            paintDraftBtn()
            return restoreNow()
          })
        })
      })
    }).catch(function (e) {
      if (!disposed) toast('恢复草稿失败：' + ((e && e.message) || e), true)
    })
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
