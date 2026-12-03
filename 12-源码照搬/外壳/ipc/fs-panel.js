// ipc/fs-panel.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 11）
//
// 宿主通用能力：读写文本文件 + 选目录/选文件 + 窗口置顶 + 磁盘容量 + 端口探测。
// 搬出的 9 个通道：
//   kun:file:stat / read / search / write、kun:pick-folder / pick-file / set-always-on-top
//   kun:sys:disks / kun:net:probe
//
// 规矩（原注释保留在段内）：① 读任意存在的文件但限 4 MB；② 写只允许 <盘根>:\ 或 <盘根>:\**；
// ③ 先写 .kun-tmp 再改名覆盖 —— 避免写一半留下半个文件。
//
// ⚠ mainWindow 是装配层 let 变量，按值传是快照 ⇒ 经 getMainWindow() 现取。

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const fs = ctx.fs;
  const path = ctx.path;
  const dialog = ctx.dialog;
  const warnOnce = ctx.warnOnce;
  const windowOfEvent = ctx.windowOfEvent;
  const getMainWindow = ctx.getMainWindow;
  const projectSearchSvc = ctx.projectSearchSvc;

  // ---- 宿主通用能力：读写文本文件（2026-09-20 加，给「预览面板 / 流程画布节点」用）----
  // 为什么必须放主进程：渲染层在 file:// 下拿不到任意路径的文件内容（fetch 被禁、<webview> 只能看不能存），
  // 而"画布上一个节点 = 一个真实文件（文案.md / 字幕.srt …）"这套玩法必须能读、能改、能存。
  // 规矩：① 读任意存在的文件，但限大小（4 MB 以内，再大不给编辑器看）；
  //       ② **写只允许 <盘根>:\ 或 <盘根>:\**（本机铁律：产物/素材不进 C 盘）；
  //       ③ 先写 <文件>.kun-tmp 再改名覆盖 —— 避免写一半失败留下半个文件（原文件永远还在）。
  // 面板侧封装：preload 暴露成 app.file.{read,write,stat}；没有这个接口 = 主进程还没重启过。
  const FILE_TEXT_MAX = 4 * 1024 * 1024;
  ipcMain.handle('kun:file:stat', async (e, p) => {
    const t = String(p || '');
    if (!t) return { ok: false, err: 'empty' };
    try {
      const st = await fs.promises.stat(t);
      return { ok: true, exists: true, isDir: st.isDirectory(), size: st.size, mtime: Math.floor(st.mtimeMs / 1000) };
    } catch (ex) {
      return { ok: true, exists: false, isDir: false, size: 0, mtime: 0 };
    }
  });
  ipcMain.handle('kun:file:read', async (e, p) => {
    const t = String(p || '');
    if (!t) return { ok: false, err: 'empty' };
    try {
      const st = await fs.promises.stat(t);
      if (st.isDirectory()) return { ok: false, err: '这是文件夹，不是文件' };
      if (st.size > FILE_TEXT_MAX) return { ok: false, err: '文件太大（' + (st.size / 1048576).toFixed(1) + ' MB），编辑器只开到 4 MB' };
      const text = await fs.promises.readFile(t, 'utf8');
      return { ok: true, path: t, text: text, size: st.size, mtime: Math.floor(st.mtimeMs / 1000) };
    } catch (ex) { return { ok: false, err: '读不到：' + String((ex && ex.message) || ex) }; }
  });
  // ---- 程序开发「全局搜索」（2026-11-24 加）：只读扫项目内容，对标 IDEA Ctrl+Shift+F ----
  // 范围默认 = 当前项目根（与文件面板跟项目同一个根）；也可由搜索面板手选任意目录。
  // git 仓库走 git grep（自动遵守 .gitignore），非 git 目录回退并发读文件；返回按文件分组的命中行，预览面板按 line 定位。
  // 缺这条 IPC = 主进程还是旧的 ⇒ 搜索抽屉会提示「重启一次工作台」，不会白屏。
  ipcMain.handle('kun:file:search', async (e, root, query, opts) => {
    try { return await projectSearchSvc.searchProject(root, query, opts || {}); }
    catch (ex) { return { ok: false, err: '搜索失败：' + String((ex && ex.message) || ex) }; }
  });
  ipcMain.handle('kun:file:write', async (e, p, text) => {
    const t = String(p || '');
    if (!t) return { ok: false, err: 'empty' };
    if (!/^[DE]:[\\/]/i.test(t)) return { ok: false, err: '只允许写到 D: 或 E: 盘：' + t };
    try {
      await fs.promises.mkdir(path.dirname(t), { recursive: true });
      const tmp = t + '.kun-tmp';
      await fs.promises.writeFile(tmp, String(text == null ? '' : text), 'utf8');
      await fs.promises.rename(tmp, t);
      const st = await fs.promises.stat(t);
      return { ok: true, path: t, size: st.size, mtime: Math.floor(st.mtimeMs / 1000) };
    } catch (ex) { return { ok: false, err: '写不了：' + String((ex && ex.message) || ex) }; }
  });
  // ---- 宿主通用能力：选文件夹（2026-09-23 加，画布节点的「生成路径（文件夹）」用）----
  // 走系统对话框（openDirectory + createDirectory，可现场新建文件夹）：返回选中的文件夹绝对路径，取消返回 null。
  // 按发起方窗口寻址（分离窗口也能用），拿不到就退回主窗口。
  // 2026-11-24：允许调用方传入标题 / 按钮文案（全局搜索「选目录」复用同一个系统框，别显示成"生成路径"）。
  ipcMain.handle('kun:pick-folder', async (e, opts) => {
    const win = windowOfEvent(e) || getMainWindow();
    if (!win) return null;
    const o = opts || {};
    try {
      const r = await dialog.showOpenDialog(win, {
        title: String(o.title || '选择生成路径（文件夹）'),
        buttonLabel: String(o.buttonLabel || '选这个文件夹'),
        properties: ['openDirectory', 'createDirectory']
      });
      if (r.canceled || !r.filePaths || !r.filePaths.length) return null;
      return r.filePaths[0];
    } catch (ex) { return null; }
  });
  // ---- 宿主通用能力：选具体文件（2026-09-23 第十一轮加，参考素材节点的「路径」用）----
  // 与 pick-folder 对称：openFile，返回选中的文件绝对路径，取消返回 null。
  // 2026-12-03：允许调用方传标题 / 按钮文案 / 扩展名过滤（个性化包导入复用同一个系统框，别显示成"选择素材文件"）。
  ipcMain.handle('kun:pick-file', async (e, opts) => {
    const win = windowOfEvent(e) || getMainWindow();
    if (!win) return null;
    const o = opts || {};
    try {
      const r = await dialog.showOpenDialog(win, {
        title: String(o.title || '选择素材文件'),
        buttonLabel: String(o.buttonLabel || '选这个文件'),
        properties: ['openFile'],
        filters: Array.isArray(o.filters) && o.filters.length ? o.filters : undefined
      });
      if (r.canceled || !r.filePaths || !r.filePaths.length) return null;
      return r.filePaths[0];
    } catch (ex) { return null; }
  });
  // ---- 独立窗口置顶（2026-09-23 第十一轮）：分离窗口顶部菜单栏的「📌 置顶」按钮用 ----
  // win.setAlwaysOnTop(true/false)：窗口浮在最上层，缩小独立窗口后点主窗口/其它页面也不被遮挡。
  ipcMain.handle('kun:set-always-on-top', (e, flag) => {
    const win = windowOfEvent(e);
    if (!win || win.isDestroyed()) return { ok: false };
    try {
      win.setAlwaysOnTop(!!flag);
      return { ok: true, on: !!flag };
    } catch (ex) { return { ok: false, err: String((ex && ex.message) || ex) }; }
  });

  // ---- 宿主通用能力：看本机某个端口在不在（2026-09-20 加，流程画布的「工具节点」状态点用）----
  // 为什么用 TCP connect 而不是像 site:probe 那样发 HTTP：
  //   ① 节点只需要"在不在跑"这一个事实，不需要页面内容；
  //   ② ComfyUI 控制台(8189)/工作台(8188) 都是本机 HTTP 服务，端口连得上 = 已经起来了；
  //   ③ HTTP 要等响应头，TCP 握手一成功就能返回，红点（没运作）也不会拖到几秒。
  // 两个坑写在这儿免得以后又踩：
  //   ① 本机开着 360 主动防御时，"连一个没人听的端口"要 ~2 秒才回（不是我们的锅，是它拦了一下），
  //      所以默认超时压到 1200 ms，并且**永远 resolve、从不 reject** —— 面板要的是"当前状态"而非异常；
  //   ② 只探测、不读也不写，参数校验到"是个端口号"为止（面板传的是场景里写死的本机端口）。
  // ================= 本地电脑场景（原名电脑清理，2026-10-06 立）：本机磁盘分区容量 =================
  // 用 Node 的 fs.statfsSync 只读算每个分区的总量/剩余（C/D/E/F；不存在的盘给 ok:false 而不是抛错）。
  // 只读、只返回数字、不执行任何命令 —— 面板 renderers['pc-drives'] 每 10 秒调一次。
  // ⚠ 这段在**主进程**里 ⇒ 改完要重启一次 GUI 才生效（面板本身是热更新的）。
  ipcMain.handle('kun:sys:disks', () => {
    const drives = ['C', 'D', 'E', 'F'].map((letter) => {
      const root = letter + ':\\';
      const row = { drive: letter + ':', ok: false, total: 0, free: 0, used: 0, percent: 0, err: '' };
      try {
        const st = fs.statfsSync(root);
        const bsize = Number(st.bsize) || 0;
        const total = Number(st.blocks) * bsize;
        const free = Number(st.bavail) * bsize;
        if (!total) throw new Error('no-blocks');
        row.ok = true;
        row.total = total; row.free = free; row.used = Math.max(0, total - free);
        row.percent = Math.round(row.used / total * 1000) / 10;
      } catch (e) { row.err = (e && (e.code || e.message)) || 'unavailable'; }
      return row;
    });
    return { ok: true, at: Date.now(), drives };
  });
  ipcMain.handle('kun:net:probe', (e, host, port, timeoutMs) => {
    const h = String(host || '127.0.0.1');
    const p = Number(port) || 0;
    const wait = Math.max(120, Math.min(5000, Number(timeoutMs) || 1200));
    if (!p || p < 1 || p > 65535) return { ok: false, err: '端口不对：' + String(port) };
    return new Promise((resolve) => {
      const t0 = Date.now();
      let sock = null, done = false;
      const fin = (open) => {
        if (done) return;
        done = true;
        try { if (sock) sock.destroy(); } catch (x) { warnOnce("main", x) }
        resolve({ ok: true, host: h, port: p, open: !!open, ms: Date.now() - t0 });
      };
      const timer = setTimeout(() => fin(false), wait);
      try {
        sock = require('net').connect({ host: h, port: p });
        sock.setTimeout(wait);
        sock.on('connect', () => { clearTimeout(timer); fin(true); });
        sock.on('timeout', () => { clearTimeout(timer); fin(false); });
        sock.on('error', () => { clearTimeout(timer); fin(false); });
      } catch (ex) { clearTimeout(timer); fin(false); }
    });
  });
};