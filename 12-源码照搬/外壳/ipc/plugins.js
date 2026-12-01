// ipc/plugins.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 25）
//
// 两块「只读清单」，都是扫目录得结果，不落盘：
//   · plugins:list  已装插件（<工作台>\插件 每个子目录一个包，读 package.json）+ 内置包数量；
//   · tools:catalog 引擎里有哪些 dsh-tool-* 包、中文名与说明（手写清单优先，没有就实时扫）。
//
// ⚠ 插件目录不写死 HARNESS_DIR\插件：引擎升级只替换 引擎 目录，插件留在原地。
//   源码版在 <工作台>\插件，安装版由 extraResources 放到 resources\插件。

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const fs = ctx.fs;
  const path = ctx.path;
  const warnOnce = ctx.warnOnce;
  const PLUGINS_DIR = ctx.PLUGINS_DIR;
  const DSH_DATA_DIR = ctx.DSH_DATA_DIR;
  const HARNESS_DIR = ctx.HARNESS_DIR;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;
  const DSH_HOME = ctx.DSH_HOME;

  // 已安装插件清单：扫描 dsh 项目的「插件」目录（每个子目录一个插件，含 package.json 元信息）
  ipcMain.handle('plugins:list', () => {
    const out = {
      pluginsDir: PLUGINS_DIR,
      dataDir: DSH_DATA_DIR,
      plugins: [],
      builtinDir: path.join(HARNESS_DIR, 'packages'),
      builtinCount: 0
    };
    try {
      if (fs.existsSync(PLUGINS_DIR)) {
        for (const d of fs.readdirSync(PLUGINS_DIR)) {
          const dir = path.join(PLUGINS_DIR, d);
          let st = null;
          try { st = fs.statSync(dir); } catch (e) { continue; }
          if (!st.isDirectory()) continue;   // 跳过 开发约定.md 等文件
          let name = d, version = null, description = '';
          const pkgPath = path.join(dir, 'package.json');
          if (fs.existsSync(pkgPath)) {
            try {
              const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
              name = pkg.name || d;
              version = pkg.version || null;
              description = pkg.description || '';
            } catch (e) { warnOnce("main", e) }
          }
          const plugin = { name, displayName: d, version, description, path: dir };
          // 插件自身的 缓存/ 与 配置/ 目录（展示本地化数据位置）
          for (const sub of ['缓存', 'data', 'cache']) {
            const sp = path.join(dir, sub);
            try { if (fs.statSync(sp).isDirectory()) { plugin.cacheDir = sp; break; } } catch (e) { warnOnce("main", e) }
          }
          for (const sub of ['配置', 'config']) {
            const sp = path.join(dir, sub);
            try { if (fs.statSync(sp).isDirectory()) { plugin.configDir = sp; break; } } catch (e) { warnOnce("main", e) }
          }
          out.plugins.push(plugin);
        }
      }
      // 内置插件包数量（packages/client + packages/host 下的包）
      let n = 0;
      for (const base of [path.join(HARNESS_DIR, 'packages', 'client'), path.join(HARNESS_DIR, 'packages', 'host')]) {
        try {
          n += fs.readdirSync(base).filter(x => { try { return fs.statSync(path.join(base, x)).isDirectory(); } catch (e) { return false; } }).length;
        } catch (e) { warnOnce("main", e) }
      }
      out.builtinCount = n;
    } catch (e) { warnOnce("main", e) }
    return out;
  });

  // ---- 工具清单（2026-11-12 改为实时扫描：新增工具 = 引擎里多一个 dsh-tool-* 包，不再靠人维护 json）----
  // 扫描逻辑在 外壳\tool-manifest.js（可脱离 Electron 单测：node 外壳\tool-manifest.js）：
  //   ① 启用名单 = <引擎>\node_modules\@deepseek-ai\dsh-base\cordis.patch.yml 里未 disabled 的 dsh-tool-* 行；
  //   ② 中文名/说明 = 每个工具包自带 locale\zh.json 的 meta.title / meta.description；
  //   ③ 兜底 = 包 package.json 的 description；装了但没在默认 profile 启用的包也列出并标「未启用」。
  ipcMain.handle('tools:catalog', () => {
    // 1. 有手写清单就用它（需要人工「大白话补充」的场合；路径不变）
    // 2. 没有就实时扫描 —— 不再报 ENOENT，也不用人补 json（2026-11-12 用户质疑「为什么要维护」）
    const p = path.join(SHELL_DATA_DIR, '工具清单.json');
    if (fs.existsSync(p)) {
      try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
      catch (e) { return { updated: null, groups: [], error: String((e && e.message) || e) }; }
    }
    try { return require('./tool-manifest').buildCatalog({ harnessDir: HARNESS_DIR, extraPatches: [path.join(DSH_HOME, 'profiles', 'web', 'cordis.patch.yml')] }); }
    catch (e) { return { updated: null, groups: [], error: '扫描引擎工具包失败：' + String((e && e.message) || e) }; }
  });

  return {};
};