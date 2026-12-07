// 渲染分区 · req 纯工具（从 renderers-req.js 拆出 · 2026-12-07）
// 只放无闭包依赖的小函数；主文件与各 req 分区共用。
// 顶层只声明 function（⟳ 热重载会重复执行本文件，const/let 会重复声明报错）。

  function statusTone(s) {
    return ({ '待开发': 'todo', '开发中': 'doing', '待验收': 'check', '已完成': 'done', '搁置': 'hold', '取消': 'off' })[s] || 'todo'
  }

  // 本机图片 → 可显示的 file:// 地址（盘符冒号保留，中文 / 空格 / # ? 都转义；与文件面板同一套写法）
  function reqFileUrl(p) {
    const s = String(p || '').replace(/\\/g, '/')
    return 'file:///' + encodeURI(s).replace(/#/g, '%23').replace(/\?/g, '%3F')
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
