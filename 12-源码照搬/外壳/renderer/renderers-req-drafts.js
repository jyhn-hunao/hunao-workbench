// 渲染分区 · req 草稿箱（从 renderers-req.js 拆出 · 2026-12-07）
// 只放草稿箱的列表 / 恢复 / 清理交互；草稿落盘、编辑区与数据接口仍在 renderers-req.js。
// 顶层只声明 function（⟳ 热重载会重复执行本文件，const/let 会重复声明报错）。
function createReqDrafts(ctx) {
  const A = ctx.A
  const state = ctx.state
  const el = ctx.el
  const toast = ctx.toast
  const wbWarn = ctx.wbWarn
  const form = ctx.form
  const foot = ctx.foot
  const draftsPane = ctx.draftsPane
  const isDisposed = ctx.isDisposed
  const flushDraft = ctx.flushDraft
  const draftKeyOf = ctx.draftKeyOf
  const paintEditor = ctx.paintEditor
  const paintList = ctx.paintList
  const blankDraft = ctx.blankDraft
  const rowToDraft = ctx.rowToDraft
  const applyDraftPayload = ctx.applyDraftPayload
  const resetSqlUi = ctx.resetSqlUi
  const newDraftFolder = ctx.newDraftFolder
  const folderFromUi = ctx.folderFromUi
  const fmtBytes = ctx.fmtBytes
  const fmtTime = ctx.fmtTime
  const refreshDraftMarks = ctx.refreshDraftMarks
  const openRow = ctx.openRow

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
      if (!r || !r.ok || isDisposed() || state.draftBox) return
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
    if (!state.draftBox || isDisposed()) return
    if (!A || typeof A.draftList !== 'function') {
      paintDraftsError('当前版本还没有草稿箱：重启一次工作台（主进程 / preload 未更新）')
      return
    }
    state.draftBusy = true
    paintDraftLoading()
    Promise.resolve(A.draftList()).then(function (r) {
      state.draftBusy = false
      if (isDisposed()) return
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
      if (!isDisposed()) paintDraftsError('草稿箱读取失败：' + ((e && e.message) || e))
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
      if (ok && !isDisposed()) doDraftPurge({ keys: keys })
    }).catch(function (e) {
      if (!isDisposed()) toast('确认框没弹出来：' + ((e && e.message) || e), true)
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
      if (isDisposed()) return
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
      if (!isDisposed()) {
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
      if (isDisposed()) return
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
      if (!isDisposed()) paintEditor()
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
      if (!ok || isDisposed()) return
      if (!A || typeof A.draftPurgeOrphans !== 'function') {
        toast('当前版本还没有孤儿图片清理：重启一次工作台', true)
        return
      }
      state.draftBusy = true
      paintDraftActs()
      Promise.resolve(A.draftPurgeOrphans([state.uiFolder])).then(function (r) {
        state.draftBusy = false
        if (isDisposed()) return
        if (!r || !r.ok) {
          toast('清理孤儿图片失败：' + ((r && r.err) || '未知'), true)
          paintDraftActs()
          return
        }
        toast('已清理 ' + r.removed + ' 个目录，释放 ' + fmtBytes(r.bytes))
        refreshDrafts()
      }).catch(function (e) {
        state.draftBusy = false
        if (!isDisposed()) {
          toast('清理孤儿图片失败：' + ((e && e.message) || e), true)
          paintDraftActs()
        }
      })
    }).catch(function (e) {
      if (!isDisposed()) toast('确认框没弹出来：' + ((e && e.message) || e), true)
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
      if (!fr || !fr.ok || isDisposed()) return
      if (state.draft !== askingFor) return   // 回执期间已切到别的条目，别把编辑区抢回来
      return Promise.resolve(A.draftGet('new')).then(function (g) {
        if (isDisposed()) return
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
      if (!isDisposed()) toast('恢复草稿失败：' + ((e && e.message) || e), true)
    })
  }

  // 恢复某条草稿：需求还在就正常打开；需求被删了就按新需求铺开（内容和图片都带回来）
  // 恢复动作真正开始才收起草稿箱 —— 中途取消（覆盖确认 / 读库失败）要留在草稿箱里
  function restoreDraftRow(r) {
    if (r.key === 'new') { restoreNewDraftRow(); return }
    const id = Number(r.ref_id) || 0
    if (!id) return
    Promise.resolve(A.get(id)).then(function (res) {
      if (isDisposed()) return
      if (res && res.ok) { openRow(id); return }
      // 切走前先把当前编辑现场落盘；恢复孤儿草稿不能顺手丢掉正在写的内容
      const askingFor = state.draft
      return flushDraft().then(function (fr) {
        if (!fr || !fr.ok) return
        if (state.draft !== askingFor) return   // 回执期间已切到别的条目，别把编辑区抢回来
        const restoreNow = function () {
          closeDraftBox()
          return Promise.resolve(A.draftGet(r.key)).then(function (g) {
            if (isDisposed()) return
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
          if (!ok || isDisposed()) return
          return Promise.resolve(A.draftClear('new')).then(function () {
            state.newDraftOnDisk = false
            state.draftCount = Math.max(0, state.draftCount - 1)
            paintDraftBtn()
            return restoreNow()
          })
        })
      })
    }).catch(function (e) {
      if (!isDisposed()) toast('恢复草稿失败：' + ((e && e.message) || e), true)
    })
  }

  return {
    paintDraftBtn: paintDraftBtn,
    openDraftBox: openDraftBox,
    closeDraftBox: closeDraftBox,
    refreshDrafts: refreshDrafts
  }
}
