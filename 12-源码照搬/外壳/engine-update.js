// engine-update.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 15）
//
// 三件事：
//   ① 环境适配 envRun(mode)：换机器 / 换盘符后跑 外壳\scripts\env-adapt.mjs --json，把结构化结果交给顶栏；
//      ⛔ 界面不给 --rotate（它会归档现有会话），只能用户在命令行显式跑。
//   ② 记忆包 memPkgTool / memPkgList / memPkgResolve：列 / 查私有 npm 包（引擎与工具共用）。
//   ③ 引擎更新检查：updateScript / updateRun / updateSpawnDetached（脱离进程重装）/ updateConfirm（原生确认框）/
//      updateReadCheck / updateFetchCheck / updateAutoCheck（24 小时节流，读缓存不联网）。
//
// ⚠ 顶层定时器（40 秒首查 + 每 6 小时）仍留在 main.js 装配层，这里只提供函数。
// ⚠ __dirname 在 ipc/ 与这里都不是 外壳 → 一律用 ctx.shellDir。
// ⚠ topbarRunAsync / TOPBAR_ROOT 属顶栏服务，按参数传进来，不在这里重建。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const spawn = ctx.spawn;
  const dialog = ctx.dialog;
  const BrowserWindow = ctx.BrowserWindow;
  const app = ctx.app;
  const resolveNodeExe = ctx.resolveNodeExe;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const shellDir = ctx.shellDir;
  const TOPBAR_ROOT = ctx.TOPBAR_ROOT;
  const topbarRunAsync = ctx.topbarRunAsync;

  function envRun(mode) {
    const script = path.join(shellDir, 'scripts', 'env-adapt.mjs');
    if (!fs.existsSync(script)) return Promise.resolve({ ok: false, rows: [], error: '找不到 外壳\\scripts\\env-adapt.mjs' });
    const args = [(mode === 'apply' ? '--apply' : '--check'), '--json'];
    return topbarRunAsync(script, args, 180000).then((r) => {
      // 有 ✗ 时进程退出码为 1，但 stdout 里仍是完整 JSON ⇒ 从第一个 { 起解析
      const txt = String((r && r.out) || '');
      const i = txt.indexOf('{');
      if (i >= 0) {
        try {
          const j = JSON.parse(txt.slice(i));
          return { ok: !!j.ok, rows: Array.isArray(j.rows) ? j.rows : [], at: Date.now(), mode };
        } catch (e) { warnOnce("main", e) }
      }
      return { ok: false, rows: [], at: Date.now(), mode, error: txt.slice(0, 400) || '脚本没有输出' };
    });
  }
  // → ipc/topbar.js（28 个通道已搬走）

  // ⑥b 记忆包（2026-11-13）：顶栏「记忆包」胶囊 —— 打包/核对/恢复/升版 全走 工具\memory-bundle.mjs。
  //   包目录 = <工作台>\记忆包（.gitignore 已挡）；恢复是覆盖写，工具侧会先自动快照当前（可回滚）。
  function memPkgTool() {
    const t = path.join(TOPBAR_ROOT, '工具', 'memory-bundle.mjs');
    return fs.existsSync(t) ? t : '';
  }
  // 列记忆包目录（记忆包-* 与 恢复前备份-*）；名字带时间戳 ⇒ 字典序即时间倒序
  function memPkgList() {
    const dir = path.join(TOPBAR_ROOT, '记忆包');
    try {
      if (!fs.existsSync(dir)) return { ok: true, rows: [], dir };
      const rows = fs.readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && (e.name.startsWith('记忆包-') || e.name.startsWith('恢复前备份-')))
        .map((e) => ({ name: e.name, kind: e.name.startsWith('恢复前备份-') ? 'backup' : 'pkg' }))
        .sort((a, b) => b.name.localeCompare(a.name));
      return { ok: true, rows, dir };
    } catch (e) { return { ok: false, rows: [], dir, error: String((e && e.message) || e) }; }
  }
  // 只允许「记忆包」目录下真实存在的目录名（空 = 最新一份包）；拒绝路径分隔与上级跳转，防路径穿越
  function memPkgResolve(name) {
    const dir = path.join(TOPBAR_ROOT, '记忆包');
    const n = String(name || '');
    if (!n) {
      const p = (memPkgList().rows || []).find((x) => x.kind === 'pkg');
      return p ? path.join(dir, p.name) : '';
    }
    if (n.includes('\\') || n.includes('/') || n.includes('..')) return '';
    const t = path.join(dir, n);
    return fs.existsSync(t) ? t : '';
  }
  // → ipc/topbar.js（28 个通道已搬走）

  // ⑥c 引擎更新（2026-11-13）：查版本 → 下载装配 → 替换 → 回退
  //   工具（工具\engine-update.mjs）只认 registry 的 dist-tags，**不写死版本号**；官方以后怎么发版都走这一套。
  //   ⛔ 替换必须停机：引擎整目录被运行中的 node 占着（Windows 文件锁）。所以「立即更新」的真实动作是：
  //      起一个脱离 Electron 的子进程 → 主进程退出 → 子进程等端口释放 → 备份 → 换入 → 探活 → 把工作台拉起来。
  //      子进程负责验收与自动回退，所以主进程退出不会把"半坏状态"留在盘上。
  function updateScript() {
    const tool = path.join(TOPBAR_ROOT, '工具', 'engine-update.mjs');
    return fs.existsSync(tool) ? tool : '';
  }
  // 把脚本 stdout 里第一个 { 起的 JSON 翻成对象（退出码非 0 也翻，里面带 error）
  function updateParse(r) {
    const txt = String((r && r.out) || '');
    const i = txt.indexOf('{');
    if (i < 0) return { ok: false, error: txt.slice(0, 600) || '脚本没有输出' };
    try {
      const j = JSON.parse(txt.slice(i));
      return { ok: !!j.ok, data: j.data || null, error: j.error || null };
    } catch (e) {
      return { ok: false, error: '脚本输出不是完整 JSON：' + txt.slice(0, 400) };
    }
  }
  function updateRun(args, timeout) {
    const tool = updateScript();
    if (!tool) return Promise.resolve({ ok: false, error: '找不到 工具\\engine-update.mjs' });
    return topbarRunAsync(tool, args, timeout || 60000).then(updateParse);
  }
  // 脱离主进程跑 apply / rollback，然后自己退出——停机替换只能这么干
  function updateSpawnDetached(args) {
    const node = resolveNodeExe();
    const env = Object.assign({}, process.env);
    let cmd = node;
    let full = args;
    if (!node) { env.ELECTRON_RUN_AS_NODE = '1'; cmd = process.execPath; }
    try {
      const cp = spawn(cmd, full, { cwd: TOPBAR_ROOT, detached: true, stdio: 'ignore', windowsHide: true, env });
      cp.unref();
    } catch (e) {
      return { ok: false, error: '起不来更新进程：' + String((e && e.message) || e) };
    }
    log('[update] 已切到停机更新，主进程准备退出');
    setTimeout(() => { try { app.quit(); } catch (e) { log('[update] quit 失败：' + e.message); } }, 700);
    return { ok: true, willRestart: true };
  }
  // → ipc/topbar.js（28 个通道已搬走）
  function updateConfirm(title, message, detail, okText) {
    try {
      const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null;
      const opt = { type: 'warning', buttons: [okText, '取消'], defaultId: 1, cancelId: 1, title, message, detail };
      return (win ? dialog.showMessageBoxSync(win, opt) : dialog.showMessageBoxSync(opt)) === 0;
    } catch (e) { return false; }
  }
  // → ipc/topbar.js（28 个通道已搬走）

  // ⑥d 自动检查（2026-11-13）：查版本这件事归壳自己干，不依赖任何外部定时任务。
  //   启动后 40 秒跑一次，之后每 6 小时看一眼；24 小时内查过的不重复联网（registry 没必要反复打）。
  //   结果落 引擎更新/check.json（不入库）：界面展开「引擎更新」时先读它，所以不点按钮也知道有没有新版。
  //   ⛔ 跟 ⑥c 一样只读：这里只跑检查脚本，不下载、不替换。
  const UPDATE_CHECK_FILE = path.join(TOPBAR_ROOT, '引擎更新', 'check.json');
  const UPDATE_CHECK_GAP = 24 * 3600 * 1000;
  function updateReadCheck() {
    try {
      const j = JSON.parse(fs.readFileSync(UPDATE_CHECK_FILE, 'utf8'));
      return { ok: true, check: j.check || null, at: j.at || 0 };
    } catch (e) {
      return { ok: false, error: '还没查过', check: null, at: 0 };
    }
  }
  function updateFetchCheck() {
    const tool = path.join(TOPBAR_ROOT, '工具', 'engine-update-check.mjs');
    if (!fs.existsSync(tool)) return Promise.resolve({ ok: false, error: '找不到 工具\\engine-update-check.mjs' });
    return topbarRunAsync(tool, ['--json'], 120000).then((r) => {
      const txt = String((r && r.out) || '');
      const i = txt.indexOf('{');
      let j = null;
      if (i >= 0) { try { j = JSON.parse(txt.slice(i)); } catch (e) { j = null; } }
      if (!j) return { ok: false, error: txt.slice(0, 600) || '检查脚本没有输出' };
      const rec = { at: Date.now(), check: j };
      try {
        fs.mkdirSync(path.dirname(UPDATE_CHECK_FILE), { recursive: true });
        fs.writeFileSync(UPDATE_CHECK_FILE, JSON.stringify(rec, null, 2), 'utf8');
      } catch (e) { log('[update] check.json 写不进去：' + e.message); }
      return { ok: true, cached: false, check: j, at: rec.at };
    });
  }
  function updateAutoCheck(force) {
    const last = updateReadCheck();
    if (!force && last.ok && (Date.now() - last.at) < UPDATE_CHECK_GAP) {
      return Promise.resolve({ ok: true, cached: true, check: last.check, at: last.at });
    }
    return updateFetchCheck();
  }

  return {
    envRun: envRun,
    memPkgTool: memPkgTool,
    memPkgList: memPkgList,
    memPkgResolve: memPkgResolve,
    updateScript: updateScript,
    updateParse: updateParse,
    updateRun: updateRun,
    updateSpawnDetached: updateSpawnDetached,
    updateConfirm: updateConfirm,
    updateReadCheck: updateReadCheck,
    updateFetchCheck: updateFetchCheck,
    updateAutoCheck: updateAutoCheck,
  };
};