// ipc/requirement.js —— 程序开发场景「需求记录」的 IPC（2026-11-30）
//
// 只把通道接到 requirement-store.js 上；数据目录、日志由 main.js 经 ctx 传进来。
// 所有通道统一返回 { ok, ... }，失败带 err（渲染层直接显示，不再二次加工）。
// UI 参考图（2026-11-30 补）：选图 / 拖图 / 粘贴截图 → 图片作为工作台数据复制进
//   外壳\data\需求附件\<需求编号>\（草稿期先落 草稿-xxx，落库时整组挪走），
//   这里顺便用 nativeImage 生成 480px 缩略图（引擎侧 DSH 工具没有 Electron，走原图）。
module.exports = function register(ctx) {
  const fs = require('fs')
  const ipcMain = ctx.ipcMain
  const reqSvc = ctx.reqSvc
  const log = ctx.log
  const dialog = ctx.dialog
  const clipboard = ctx.clipboard
  const nativeImage = ctx.nativeImage
  const parseSql = require('../requirement-sql').parseSql

  function wrap(fn) {
    return function () {
      try { return fn.apply(null, arguments) }
      catch (e) { return { ok: false, err: String((e && e.message) || e) } }
    }
  }
  // 2026-12-07（性能体检 P1-3）：缩略图要读盘，改成异步；异步版单独包一层，Promise 里的异常也能兜住。
  const fsp = fs.promises
  function wrapAsync(fn) {
    return async function () {
      try { return await fn.apply(null, arguments) }
      catch (e) { return { ok: false, err: String((e && e.message) || e) } }
    }
  }

  // 主进程侧补缩略图：原图 ≤480 宽就原样转 PNG，大图缩到 480；失败只记日志，界面退回原图
  async function buildThumb(entry) {
    if (!entry || !entry.rel || !entry.thumb_rel) return
    try {
      const src = reqSvc.pathOf(entry.rel)
      const dest = reqSvc.pathOf(entry.thumb_rel)
      if (!src || !dest) return
      const srcSt = await fsp.stat(src).catch(function () { return null })
      if (!srcSt || !srcSt.isFile()) return
      try { await fsp.access(dest); return } catch (e) { /* 缩略图不存在才生成 */ }
      const img = nativeImage && nativeImage.createFromPath ? nativeImage.createFromPath(src) : null
      if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) return
      const size = typeof img.getSize === 'function' ? img.getSize() : { width: 0, height: 0 }
      entry.w = Number(size.width) || entry.w || 0
      entry.h = Number(size.height) || entry.h || 0
      const thumb = entry.w && entry.w > 480 ? img.resize({ width: 480, quality: 'good' }) : img
      const png = thumb.toPNG()
      if (!png || !png.length) return
      await fsp.writeFile(dest, png)
    } catch (e) {
      log('[req] 缩略图生成失败（界面会用原图）：' + String((e && e.message) || e))
    }
  }

  async function decorate(list) {
    return Promise.all((list || []).map(async function (en) {
      await buildThumb(en)
      return reqSvc.uiEntryOf(en)
    }))
  }

  // 把若干本机图片加进「还没保存的编辑现场」：先复制 + 出缩略图，返回给界面挂在草稿上
  // folder = 目标文件夹（界面按 需求编号 / 草稿-xxx 传；没传就由服务层现生成一个草稿目录）
  async function addPaths(paths, folder) {
    const r = reqSvc.importImages(paths, folder)
    if (!r.images.length) {
      return { ok: false, err: (r.skipped || []).join('；') || '没有可加入的图片', folder: r.folder, dir: r.dir }
    }
    return { ok: true, images: await decorate(r.images), skipped: r.skipped, folder: r.folder, dir: r.dir }
  }

  ipcMain.handle('req:meta', wrap(() => reqSvc.meta()))
  ipcMain.handle('req:list', wrap((e, args) => reqSvc.list(args || {})))
  ipcMain.handle('req:get', wrap((e, id) => reqSvc.get(id)))
  ipcMain.handle('req:create', wrap((e, payload) => reqSvc.create(payload || {})))
  ipcMain.handle('req:save', wrap((e, payload) => reqSvc.save(payload || {})))
  ipcMain.handle('req:delete', wrap((e, id) => reqSvc.remove(id)))
  ipcMain.handle('req:stats', wrap(() => reqSvc.stats()))
  // 需求脉搏：按创建时间 / 状态 / 项目聚合，图表点选后只回写界面筛选，不改库
  ipcMain.handle('req:analytics', wrap((e, args) => reqSvc.analytics(args || {})))
  // 从完整 SQL 识别表结构：只做结构提取，不执行 SQL、不连数据库
  ipcMain.handle('req:parse-sql', wrap((e, sql) => {
    const text = String(sql || '')
    if (text.length > 300000) throw new Error('SQL 太长（超过 30 万字符），先拆成建表 / 迁移两部分')
    return { ok: true, tables: parseSql(text) }
  }))
  // 草稿：invoke 用于正常自动保存（要回执）；send 用于关窗 / 切页面时的最后一把兜底（不等回执，写盘是同步的）
  ipcMain.handle('req:draft-save', wrap((e, payload) => reqSvc.draftSave(payload || {})))
  ipcMain.on('req:draft-flush', (e, payload) => {
    try { reqSvc.draftSave(payload || {}) } catch (ex) { log('[req] 草稿兜底保存失败：' + String((ex && ex.message) || ex)) }
  })
  ipcMain.handle('req:draft-get', wrap((e, key) => reqSvc.draftGet(key)))
  ipcMain.handle('req:draft-state', wrap(() => reqSvc.draftState()))
  ipcMain.handle('req:draft-clear', wrap((e, key) => reqSvc.draftClear(key)))
  // 草稿箱：一次拿全列表与占用；批量清理（含压库）；清孤儿草稿图片目录
  ipcMain.handle('req:draft-list', wrap(() => reqSvc.draftList()))
  ipcMain.handle('req:draft-purge', wrap((e, args) => reqSvc.draftPurge(args || {})))
  ipcMain.handle('req:draft-purge-orphans', wrap((e, keepFolders) => reqSvc.draftPurgeOrphans(keepFolders)))

  // ---- UI 参考图（可选字段）----
  // 1. 选图：系统对话框（多选，只认图片）→ 复制进附件目录 → 返回带缩略图的条目
  ipcMain.handle('req:pick-images', async (e, folder) => {
    try {
      const ownerWin = ctx.getWindow ? ctx.getWindow() : null
      if (!ownerWin || typeof dialog.showOpenDialog !== 'function') return { ok: false, err: '当前环境打不开选图对话框' }
      const picked = await dialog.showOpenDialog(ownerWin, {
        title: '选 UI 参考图（可多选）',
        buttonLabel: '加入需求',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }]
      })
      if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths.length) {
        return { ok: true, canceled: true, images: [] }
      }
      return await addPaths(picked.filePaths, folder)
    } catch (e) {
      return { ok: false, err: String((e && e.message) || e) }
    }
  })
  // 2. 拖进来的图：渲染层先拿真实路径（webUtils.getPathForFile），这里只负责复制
  ipcMain.handle('req:attach-images', wrapAsync((e, paths, folder) => {
    const list = Array.isArray(paths) ? paths : []
    if (!list.length) return { ok: false, err: '没有收到图片路径：拖拽没被识别，试试点「选择图片」' }
    return addPaths(list, folder)
  }))
  // 3. 粘贴截图：从剪贴板读图（读不到就说清，不假装成功）
  ipcMain.handle('req:paste-image', wrapAsync(async (e, folder) => {
    if (!clipboard || typeof clipboard.readImage !== 'function') return { ok: false, err: '当前环境读不了剪贴板' }
    const img = clipboard.readImage()
    if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) {
      return { ok: false, err: '剪贴板里没有图片：先截图（Win+Shift+S）或复制一张图' }
    }
    const png = img.toPNG()
    const r = reqSvc.importBuffer(png, '.png', '剪贴板图-' + Date.now() + '.png', folder)
    if (!r || !r.ok) return { ok: false, err: (r && r.err) || '图片保存失败' }
    return { ok: true, images: await decorate([r.image]), skipped: [], folder: r.folder, dir: r.dir }
  }))
}
