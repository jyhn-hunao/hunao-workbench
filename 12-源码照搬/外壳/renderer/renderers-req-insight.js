// 渲染分区 · req 需求脉搏（从 renderers-req.js 拆出 · 2026-12-07）
// 只放需求脉搏的渲染与筛选交互；数据加载 / 列表 / 编辑仍在 renderers-req.js。
// 顶层只声明 function（⟳ 热重载会重复执行本文件，const/let 会重复声明报错）。
function createReqInsight(ctx) {
  const insight = ctx.insight
  const state = ctx.state
  const el = ctx.el
  const NO_PROJECT = ctx.NO_PROJECT
  const saveInsightPref = ctx.saveInsightPref
  const paintTimeChip = ctx.paintTimeChip
  const paintStatusChips = ctx.paintStatusChips
  const paintProjectChips = ctx.paintProjectChips
  const load = ctx.load
  const statusList = ctx.statusList
  const statusTone = ctx.statusTone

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

  return {
    buildInsight: buildInsight,
    applyInsightOpen: applyInsightOpen,
    paintInsight: paintInsight
  }
}
