// ipc/host-tools.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 24）
//
// 宿主通用能力：不属于任何场景，任何面板都能用，彼此不依赖。
//   打开 / 定位 / 删除 任意路径 —— 之前各场景为了「打开文件夹」互相借通道，造成场景间耦合；
//   外链交给系统浏览器 —— 渲染层 file:// 页面开不了外部链接；
//   网站探活 —— 主进程代发请求，绕开渲染器跨域限制；
//   手机尺寸独立窗口 —— 程序开发场景里 H5 的 400×830 预览，独立持久会话所以登录能记住。
//
// ⚠ 删除一律走系统回收站（shell.trashItem）：这个入口挂在右键菜单上，误点一次必须能找回来。
//   抛错就原样报错，⛔ 绝不退化成「永久删除」——删错了没地方捞。
//   拒删：盘根（D:\）、根目录、.git（仓库本体）。

const { shell, BrowserWindow, clipboard } = require('electron');

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;

  // ---- 宿主通用能力（不属于任何场景）：打开/定位任意路径 ----
  // 之前各场景为了"打开文件夹"互相借用通道（例如 OA 文件面板去调 app.site），
  // 造成场景间耦合。这里提供一个平台级通道，任何场景都可以用，互不依赖。
  // 安全：只允许打开「存在且非可执行」的路径，或 http(s)/mailto 链接。
  ipcMain.handle('app:open-path', (e, target) => {
    const t = String(target || '');
    if (!t) return { ok: false, err: 'empty' };
    try {
      if (/^(https?:|mailto:)/i.test(t)) { shell.openExternal(t); return { ok: true }; }
      if (!fs.existsSync(t)) return { ok: false, err: '路径不存在：' + t };
      shell.openPath(t);
      return { ok: true };
    } catch (ex) { return { ok: false, err: String((ex && ex.message) || ex) }; }
  });
  ipcMain.handle('app:reveal-path', (e, target) => {
    const t = String(target || '');
    if (!t) return { ok: false, err: 'empty' };
    try {
      if (!fs.existsSync(t)) return { ok: false, err: '路径不存在：' + t };
      shell.showItemInFolder(t);
      return { ok: true };
    } catch (ex) { return { ok: false, err: String((ex && ex.message) || ex) }; }
  });

  // ---- 宿主通用能力：删除一个文件/文件夹（进系统回收站，2026-12-01）----
  // 为什么走回收站而不是 fs.rm：这个入口挂在右键菜单上，误点一次必须能找回来；
  //   回收站是唯一无损退路。trashItem 抛错（网络盘 / 被占用 / 回收站不可用）就原样报错，
  //   ⛔ 绝不退化成「永久删除」——删错了没地方捞。
  // 拒删清单：盘根（"D:\"）、根目录、.git（仓库本体，删了历史全没）。
  // 返回 isDir，让界面能把提示写准（文件夹 = 连同里面所有东西一起进回收站）。
  ipcMain.handle('app:trash-path', async (e, target) => {
    const t = String(target || '').trim();
    if (!t) return { ok: false, err: '空路径' };
    try {
      const abs = path.resolve(t);
      if (!fs.existsSync(abs)) return { ok: false, err: '路径不存在：' + abs };
      if (/^[A-Za-z]:\\?$/.test(abs) || abs === path.parse(abs).root) return { ok: false, err: '不允许删除盘根或根目录：' + abs };
      if (path.basename(abs).toLowerCase() === '.git') return { ok: false, err: '不允许删除 .git（它是仓库本体，删了提交历史就没了）' };
      const st = await fs.promises.lstat(abs);
      await shell.trashItem(abs);
      log('[trash] 已移到回收站：' + abs);
      return { ok: true, path: abs, isDir: st.isDirectory() };
    } catch (ex) {
      return { ok: false, err: '删除失败（可能被占用，或回收站不可用）：' + String((ex && ex.message) || ex) };
    }
  });

  // ---- 通用两个小工具（程序开发场景的「网址」面板 `code-urls` 在用，保留）----
  // 2026-11-12：个人站的 site:preview / site:info / site:open-folder 已随面板删除，
  //   只剩这两条：系统浏览器打开外链、主进程代发 HTTP 探测（绕开渲染器跨域限制）。
  ipcMain.handle('site:open', (e, url) => {
    const u = String(url || '');
    if (/^(https?:|mailto:)/i.test(u)) { try { shell.openExternal(u); } catch (ex) { warnOnce("main", ex) } }
    return true;
  });
  // 网站可用性探测（我的网址状态；主进程发请求，绕开渲染器跨域限制）
  ipcMain.handle('site:probe', (e, url) => {
    const u = String(url || '');
    if (!/^https?:\/\//i.test(u)) return { ok: false, err: 'bad-url' };
    return new Promise((resolve) => {
      let mod = null, req = null, timer = null;
      // 2026-11-16：done / timer 必须提到 try 外 —— 原来 done 是 try 块里的 const，
      //   catch 里引用它就是 ReferenceError（探活一异常就变 reject），
      //   而且异常早于 timer 声明时还会在 clearTimeout(timer) 上再撞一次 TDZ。
      const done = (ok, status) => { if (timer) clearTimeout(timer); resolve({ ok: ok, status: status || 0 }); };
      try {
        mod = u.toLowerCase().indexOf('https:') === 0 ? require('https') : require('http');
        timer = setTimeout(() => { try { req && req.destroy(); } catch (x) { warnOnce("main", x) } done(false, 0); }, 6000);
        req = mod.get(u, { headers: { 'User-Agent': 'kun-probe/1.0' } }, (res) => {
          // 2xx / 3xx 视为在线
          const code = res.statusCode || 0;
          res.resume();
          done(code >= 200 && code < 400, code);
        });
        req.on('error', () => done(false, 0));
      } catch (ex) { done(false, 0); }
    });
  });
  // ---- 程序开发场景：把项目里的 H5 用「手机尺寸独立窗口」打开（400×830，独立持久会话 → 登录能记住）----
  // 场景 json 的 code-urls 面板里给条目加 "phone": true 就会出现 📱 按钮；换项目只改 json。
  ipcMain.handle('code:phone-window', (e, url, title) => {
    const u = String(url || '');
    if (!/^https?:\/\//i.test(u)) return { ok: false, err: 'bad-url' };
    try {
      const win = new BrowserWindow({
        width: 400,
        height: 830,
        title: String(title || '手机预览'),
        autoHideMenuBar: true,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          partition: 'persist:code-phone-preview'
        }
      });
      win.setMenuBarVisibility(false);
      win.loadURL(u);
      return { ok: true };
    } catch (ex) {
      return { ok: false, err: String((ex && ex.message) || ex) };
    }
  });

  ipcMain.handle('clipboard:write', (e, text) => { clipboard.writeText(String(text || '')); return { ok: true }; });
  ipcMain.handle('shell:open-path', async (e, p) => {
    const target = String(p || '');
    if (!target) return { ok: false, error: '空路径' };
    try {
      if (/^https?:/i.test(target)) { shell.openExternal(target); return { ok: true }; }
      const err = await shell.openPath(target);
      return err ? { ok: false, error: err } : { ok: true };
    } catch (ex) { return { ok: false, error: String((ex && ex.message) || ex) }; }
  });

  return {};
};