// 渲染分区 · req UI 参考图（从 renderers-req.js 拆出 · 2026-12-07）
// 只放参考图的选择 / 粘贴 / 拖拽 / 缩略图渲染；草稿数据与保存仍在 renderers-req.js。
// 顶层只声明 function（⟳ 热重载会重复执行本文件，const/let 会重复声明报错）。
function createReqUi(ctx) {
  const state = ctx.state
  const A = ctx.A
  const el = ctx.el
  const toast = ctx.toast
  const wbWarn = ctx.wbWarn
  const markDirty = ctx.markDirty
  const reqFileUrl = ctx.reqFileUrl
  const uiFolderHint = ctx.uiFolderHint
  const uiDirOf = ctx.uiDirOf
  const isDisposed = ctx.isDisposed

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
      if (isDisposed()) return
      handleAddResult(r, '选图')
    }).catch(function (e) {
      state.uiBusy = false
      if (!isDisposed()) toast('选图失败：' + ((e && e.message) || e), true)
    })
  }

  function pasteUi() {
    if (!state.draft || state.uiBusy) return
    if (!A || typeof A.pasteImage !== 'function') { toast('当前版本还不支持粘贴截图：重启一次工作台', true); return }
    state.uiBusy = true
    Promise.resolve(A.pasteImage(uiFolderHint(state.draft))).then(function (r) {
      state.uiBusy = false
      if (isDisposed()) return
      handleAddResult(r, '粘贴截图')
    }).catch(function (e) {
      state.uiBusy = false
      if (!isDisposed()) toast('粘贴截图失败：' + ((e && e.message) || e), true)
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
      if (isDisposed()) return
      handleAddResult(r, '拖入图片')
    }).catch(function (e) {
      state.uiBusy = false
      if (!isDisposed()) toast('拖入图片失败：' + ((e && e.message) || e), true)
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

  return {
    renderUi: renderUi
  }
}
