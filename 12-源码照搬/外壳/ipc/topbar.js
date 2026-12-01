// ipc/topbar.js —— 由 工具\ipc-split.mjs 从 main.js 搬出（2026-11-27 · M2 第四刀）
//
// 只负责「把 IPC 通道接到 service 上」；service 实例、常量、日志一律经 ctx 进来，
// ⛔ 不 require('../main')（会循环），⛔ 不在这里 new 任何 service（退出清理要拿同一个对象）。
// 搬出的 28 个通道：topbar:recent-folders topbar:pressure topbar:pending topbar:pet-todo topbar:snapshots topbar:snapshot topbar:restore topbar:engine-status topbar:engine-snapshot topbar:engine-restore topbar:engine-gens topbar:engine-restore-gen topbar:env-check topbar:env-apply topbar:mem-packages topbar:mem-pack topbar:mem-check topbar:mem-restore topbar:mem-schema topbar:update-status topbar:update-check topbar:update-prepare topbar:update-apply topbar:update-rollback topbar:update-clean topbar:update-last topbar:update-auto topbar:open

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain
  const { BrowserWindow, dialog } = require('electron');
  const shell = require('electron').shell;
  const topbarRun = ctx.topbarRun;
  const readPersonaTodo = ctx.readPersonaTodo;
  const personaTodoWrite = ctx.personaTodoWrite;
  const TOPBAR_BK = ctx.TOPBAR_BK;
  const TOPBAR_ROOT = ctx.TOPBAR_ROOT;
  const envRun = ctx.envRun;
  const memPkgTool = ctx.memPkgTool;
  const memPkgList = ctx.memPkgList;
  const memPkgResolve = ctx.memPkgResolve;
  const updateScript = ctx.updateScript;
  const updateRun = ctx.updateRun;
  const updateSpawnDetached = ctx.updateSpawnDetached;
  const updateConfirm = ctx.updateConfirm;
  const updateReadCheck = ctx.updateReadCheck;
  const updateAutoCheck = ctx.updateAutoCheck;
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;
  const TOPBAR_CTX = ctx.TOPBAR_CTX;
  const TOPBAR_MEM = ctx.TOPBAR_MEM;
  const TOPBAR_CARD = ctx.TOPBAR_CARD;
  const topbarWorkbenchSessions = ctx.topbarWorkbenchSessions;
  const topbarRunAsync = ctx.topbarRunAsync;
  const topbarRecentFolders = ctx.topbarRecentFolders;
  // ↓↓↓ 以下语句从 main.js 原样搬出，改动请回原注释核对语义
  ipcMain.handle('topbar:recent-folders', () => {
    try { return { ok: true, at: Date.now(), rows: topbarRecentFolders(6) }; }
    catch (e) { return { ok: false, rows: [], error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('topbar:pressure', async () => {
    // 2026-10-16 23:3x 按 dg-dsh 派单：取数由 --all 改成 **--panels** ——
    //   --all 有门控（只列 ≥60%），低压力会话被藏起来 ⇒ 面板/帮手匹配不上，只能显示 —；
    //   --panels 固定列 10 个面板 + 5 个帮手（不管压力高低），且带 role/panel/scene/noData/belowGate。
    const r = await topbarRunAsync(TOPBAR_CTX, ['--panels', '--json'], 120000);
    if (!r.ok) return { ok: false, error: String(r.out).slice(0, 300), rows: [], total: 0, at: Date.now() };
    let arr = null;
    try { arr = JSON.parse(r.out); } catch (e) { return { ok: false, error: 'JSON 解析失败: ' + e.message, rows: [], total: 0, at: Date.now() }; }
    if (!Array.isArray(arr)) return { ok: false, error: 'ctx.mjs 返回的不是数组', rows: [], total: 0, at: Date.now() };
    const map = new Map();
    for (const m of topbarWorkbenchSessions()) map.set(m.sessionId, m);
    // 2026-10-16 晚（按 dg-dsh 的嵌套合同）：{version,note,updated,scenes:[{scene,sceneName,panel,bossSessionId,helpers:[{title,sessionId,since,handover,note}]}]}
    //   ⛔ 不是数组、也不是顶层 {helpers:[…]}。容错：缺 scenes 但有顶层 helpers ⇒ 退化成扁平 + 留一行警告。
    const helperIds = new Set();
    const helperMeta = new Map();
    try {
      const hf = path.join(SHELL_DATA_DIR, '助手会话.json');
      if (fs.existsSync(hf)) {
        const hj = JSON.parse(fs.readFileSync(hf, 'utf8'));
        const scenes = Array.isArray(hj && hj.scenes) ? hj.scenes : null;
        const addOne = (h, sceneId, sceneName, panel) => {
          if (!h) return;
          const sid = String(h.sessionId || h.id || '');
          if (!sid) return;
          helperIds.add(sid);
          helperMeta.set(sid, { sceneId: sceneId || '', sceneName: sceneName || '', panel: panel || '',
            title: h.title || h.name || '', since: h.since || '', note: h.note || '' });
        };
        if (scenes) {
          for (const s of scenes) {
            if (!s) continue;
            const sName = s.sceneName || s.scene || '';
            for (const h of (Array.isArray(s.helpers) ? s.helpers : [])) addOne(h, s.scene || '', sName, s.panel || '');
          }
        } else if (Array.isArray(hj && hj.helpers)) {
          log('[助手会话] ⚠ 登记表缺 scenes ⇒ 退化成顶层 helpers 扁平读法（建议用 助手会话.mjs 重写一遍）');
          for (const h of hj.helpers) addOne(h, h.scene || '', h.sceneName || h.scene || '', h.panel || '');
        }
      }
    } catch (e) { log('[助手会话] 登记表读不动：' + ((e && e.message) || e)); }
    const rows = [];
    const seen = new Set();
    for (const x of arr) {
      if (!x || !x.fullId) continue;
      const m = map.get(x.fullId);
      if (!m) continue;                       // 只列工作台自己的会话（全机还有几十条别的）
      seen.add(x.fullId);
      rows.push({
        id: x.id, fullId: x.fullId, title: x.title || '',
        pct: (x.pct === null || x.pct === undefined) ? null : (x.pct || 0),   // noData ⇒ null ⇒ 渲染成 —（别假 0%）
        noData: !!x.noData, belowGate: !!x.belowGate, line: x.line || 0, win: x.win || 0,
        projected: x.projected || 0, turns: x.turns || 0, model: x.model || '', scene: m.scene, panel: m.panel
      });
    }
    rows.sort((a, b) => ((b.pct == null ? -1 : b.pct) - (a.pct == null ? -1 : a.pct)));   // 有数据的在前，—的沉底
    // ctx.mjs 只列"有 projcache 数据"的会话 ⇒ 从没用过/刚建的新会话可能不在里面；明确报出来，别让它静默消失
    const missing = [];
    for (const m of map.values()) if (!seen.has(m.sessionId)) missing.push({ scene: m.scene, panel: m.panel });
    // ① 登记表里的**每一行都要出**（哪怕引擎还没给它建用量数据）⇒ pct 取不到就给 null，渲染成 "—"
    const helpers = [];
    const byId = new Map();
    for (const x of arr) if (x && x.fullId) byId.set(String(x.fullId), x);
    for (const [sid, m] of helperMeta) {
      const x = byId.get(sid) || null;
      helpers.push({
        id: x ? x.id : '', fullId: sid, title: m.title || (x && x.title) || '',
        sceneId: m.sceneId || '', sceneName: m.sceneName || '', panel: m.panel || '',
        since: m.since || '', note: m.note || '',
        pct: x ? (x.pct || 0) : null, line: x ? (x.line || 0) : 0,
        projected: x ? (x.projected || 0) : 0, turns: x ? (x.turns || 0) : 0, model: x ? (x.model || '') : ''
      });
    }  return { ok: true, at: Date.now(), rows, total: arr.length, mine: map.size, missing, helpers, helperReg: helperIds.size };
  });
  ipcMain.handle('topbar:pending', async () => {
    const items = [];
    try {
      const t = fs.readFileSync(TOPBAR_CARD, 'utf8');
      const after = t.split(/\n##\s*六、/)[1];
      const seg = after ? after.split(/\n##\s*七、/)[0] : '';
      for (const line of seg.split(/\r?\n/)) {
        const s = line.trim();
        if (s.charAt(0) !== '|') continue;
        const cells = s.split('|').map((x) => x.trim()).filter((x) => x.length);
        if (cells.length < 4) continue;
        if (/^-+$/.test(cells[0]) || cells[0] === '日期') continue;   // 分隔行与表头行都不算待办
        const status = cells[cells.length - 1];
        if (/^✅/.test(status) || /已办结|已关闭|不用做/.test(status)) continue;   // 只留"真的还没办"的
        items.push({
          kind: 'card', date: cells[0], from: cells[1], status,
          text: cells[2].replace(/\*\*/g, '').replace(/\s+/g, ' ').slice(0, 220), file: TOPBAR_CARD
        });
      }
    } catch (e) { warnOnce("main", e) }
    try {
      for (const d of fs.readdirSync(TOPBAR_MEM)) {
        const f = path.join(TOPBAR_MEM, d, '项目信息.md');
        if (!fs.existsSync(f)) continue;
        let head = '';
        try {
          const fd = fs.openSync(f, 'r');
          const b = Buffer.alloc(12000);
          const n = fs.readSync(fd, b, 0, b.length, 0);
          fs.closeSync(fd);
          head = b.slice(0, n).toString('utf8');
        } catch (e) { continue; }
        const m = head.match(/卡点[：:]\s*([^\n\r]{2,200})/);
        if (m) items.push({ kind: 'scene', date: '', from: d, status: '卡点', text: m[1].replace(/\*\*/g, '').trim(), file: f });
      }
    } catch (e) { warnOnce("main", e) }
    // ③ 人格待办：_待办.md 是唯一真源（2026-11-27 从 dsh-pet /todos 切过来）
    const persona = readPersonaTodo();
    if (persona.ok) {
      for (const t of persona.items) {
        if (t.done) continue;
        items.push({
          kind: 'pet-todo', id: t.id, date: '', from: '人格', status: '未办',
          text: t.text, file: t.file, dueAt: null,
        });
      }
    } else if (persona.error && !/ENOENT/.test(persona.error)) {
      warnOnce('persona-todos', new Error(persona.error));
    }
    return { ok: true, at: Date.now(), items };
  });
  ipcMain.handle('topbar:pet-todo', async (e, args) => {
    const a = args || {};
    const op = String(a.op || '');
    if (op === 'list') {
      const r = readPersonaTodo();
      if (!r.ok) return { ok: false, error: r.error };
      return { ok: true, todos: r.items };
    }
    return personaTodoWrite(op, a);
  });
  ipcMain.handle('topbar:snapshots', () => {
    try {
      const names = fs.readdirSync(TOPBAR_BK)
        .filter((n) => n.indexOf('gui-') === 0 && fs.statSync(path.join(TOPBAR_BK, n)).isDirectory());
      const rows = names.map((n) => ({ name: n, at: fs.statSync(path.join(TOPBAR_BK, n)).mtimeMs, pre: n.indexOf('gui-prerestore-') === 0 }))
        .sort((a, b) => b.at - a.at);
      return { ok: true, dir: TOPBAR_BK, rows: rows.slice(0, 5), total: rows.length };
    } catch (e) { return { ok: false, error: String((e && e.message) || e), rows: [], total: 0, dir: TOPBAR_BK }; }
  });
  ipcMain.handle('topbar:snapshot', () => {
    const r = topbarRun(path.join(__dirname, 'scripts', 'backup-gui.mjs'), [], 180000);
    const out = String(r.out || '');
    const m = out.match(/快照完成[:：]\s*(.+)/);
    return { ok: r.ok, name: m ? m[1].trim() : null, error: r.ok ? null : out.slice(0, 300) };
  });
  ipcMain.handle('topbar:restore', (e, name) => {
    const n = String(name || '');
    if (!/^gui-[A-Za-z0-9._-]+$/.test(n)) return { ok: false, error: '快照名不合法' };
    if (!fs.existsSync(path.join(TOPBAR_BK, n))) return { ok: false, error: '找不到这个快照：' + n };
    let go = false;
    try {
      const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null;
      const opt = {
        type: 'warning', buttons: ['回到这个界面', '取消'], defaultId: 1, cancelId: 1,
        title: '界面回退',
        message: '回到界面版本 ' + n + ' ？',
        detail: '只覆盖工作台的界面与脚本源码（main.js / preload.js / renderer\\ / scenarios\\ / scripts\\）。'
          + '回退前会先用当前界面记一份 gui-prerestore-*，还能再回来；不动数据和对话。'
      };
      go = (win ? dialog.showMessageBoxSync(win, opt) : dialog.showMessageBoxSync(opt)) === 0;
    } catch (err) { go = false; }
    if (!go) return { ok: false, error: '已取消' };
    const r = topbarRun(path.join(__dirname, 'scripts', 'restore-gui.mjs'), [n], 240000);
    const tail = String(r.out || '').trim().split(/\r?\n/).slice(-5).join(' | ');
    return { ok: r.ok, error: r.ok ? null : tail.slice(0, 400), out: tail.slice(0, 600) };
  });
  ipcMain.handle('topbar:engine-status', () => {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(SHELL_DATA_DIR, 'engine-good', 'meta.json'), 'utf8'));
      return { ok: true, meta };
    } catch (e) { return { ok: false, error: '还没有“正常点”（先打一份）', meta: null }; }
  });
  ipcMain.handle('topbar:engine-snapshot', () => {
    const tool = path.join(TOPBAR_ROOT, '工具', 'engine-snapshot.mjs');
    if (!fs.existsSync(tool)) return { ok: false, error: '找不到 工具\\engine-snapshot.mjs' };
    const r = topbarRun(tool, ['--save'], 120000);
    return { ok: r.ok, out: String(r.out || '').slice(0, 500), error: r.ok ? null : String(r.out || '').slice(0, 300) };
  });
  ipcMain.handle('topbar:engine-restore', () => {
    const tool = path.join(TOPBAR_ROOT, '工具', 'engine-snapshot.mjs');
    if (!fs.existsSync(tool)) return { ok: false, error: '找不到 工具\\engine-snapshot.mjs' };
    let go = false;
    try {
      const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null;
      const opt = {
        type: 'warning', buttons: ['回到上次正常配置', '取消'], defaultId: 1, cancelId: 1,
        title: '引擎回退', message: '回到上次能正常启动的引擎配置？',
        detail: '只回退 17 个启动配置（cordis.patch.yml / settings / 插件接线），不碰源码与构建产物。\n'
          + '回退前会把当前配置另存到 data\\engine-good\\pre-restore-*。回退后请重启工作台。'
      };
      go = (win ? dialog.showMessageBoxSync(win, opt) : dialog.showMessageBoxSync(opt)) === 0;
    } catch (err) { go = false; }
    if (!go) return { ok: false, error: '已取消' };
    const r = topbarRun(tool, ['--restore', '--yes'], 120000);
    return { ok: r.ok, out: String(r.out || '').slice(0, 600), error: r.ok ? null : String(r.out || '').slice(0, 400) };
  });
  ipcMain.handle('topbar:engine-gens', () => {
    const tool = path.join(TOPBAR_ROOT, '工具', 'engine-snapshot.mjs');
    if (!fs.existsSync(tool)) return { ok: false, error: '找不到 工具\\engine-snapshot.mjs', rows: [] };
    const r = topbarRun(tool, ['--list'], 20000);
    const rows = [];
    String(r.out || '').split(/\r?\n/).forEach((ln) => {
      // 形如：- gen-20261023175458 · 2026-10-23 17:54:58 · 引擎 0.2.1-rc.2 · HEAD 687f282e
      const m = ln.match(/^-\s*(gen-\d+)\s*·\s*([^·]*?)\s*·\s*引擎\s*([^·]*?)\s*·\s*HEAD\s*(\S*)/);
      if (m) rows.push({ gen: m[1].trim(), at: m[2].trim(), ver: m[3].trim(), head: m[4].trim() });
    });
    return { ok: r.ok, rows: rows.slice(0, 5), error: r.ok ? null : String(r.out || '').slice(0, 300) };
  });
  ipcMain.handle('topbar:engine-restore-gen', (e, gen) => {
    const g = String(gen || '');
    if (!/^gen-\d{8,}$/.test(g)) return { ok: false, error: '这一代的编号不合法：' + g };
    const tool = path.join(TOPBAR_ROOT, '工具', 'engine-snapshot.mjs');
    if (!fs.existsSync(tool)) return { ok: false, error: '找不到 工具\\engine-snapshot.mjs' };
    let go = false;
    try {
      const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null;
      const opt = {
        type: 'warning', buttons: ['回到这一代配置', '取消'], defaultId: 1, cancelId: 1,
        title: '引擎回退（指定代）',
        message: '回到引擎配置 ' + g + ' ？',
        detail: '只回退启动配置（不碰源码与构建产物）。\n回退前会把当前配置另存到 data\\engine-good\\pre-restore-*。\n回退后请重启工作台。'
      };
      go = (win ? dialog.showMessageBoxSync(win, opt) : dialog.showMessageBoxSync(opt)) === 0;
    } catch (err) { go = false; }
    if (!go) return { ok: false, error: '已取消' };
    const r = topbarRun(tool, ['--restore-gen', g, '--yes'], 120000);
    return { ok: r.ok, out: String(r.out || '').slice(0, 600), error: r.ok ? null : String(r.out || '').slice(0, 400) };
  });
  ipcMain.handle('topbar:env-check', () => envRun('check'));
  ipcMain.handle('topbar:env-apply', () => envRun('apply'));
  ipcMain.handle('topbar:mem-packages', () => memPkgList());
  ipcMain.handle('topbar:mem-pack', () => {
    const tool = memPkgTool();
    if (!tool) return { ok: false, error: '找不到 工具\\memory-bundle.mjs' };
    return topbarRunAsync(tool, ['打包'], 300000).then((r) => ({ ok: r.ok, out: String(r.out || '').slice(0, 800) }));
  });
  ipcMain.handle('topbar:mem-check', (e, name) => {
    const tool = memPkgTool();
    if (!tool) return { ok: false, error: '找不到 工具\\memory-bundle.mjs' };
    const target = memPkgResolve(name);
    if (!target) return { ok: false, error: '还没有记忆包（先点「打包」），或找不到选中的包' };
    return topbarRunAsync(tool, ['核对', '--包', target], 300000).then((r) => ({ ok: r.ok, out: String(r.out || '').slice(0, 1200) }));
  });
  ipcMain.handle('topbar:mem-restore', (e, name) => {
    const tool = memPkgTool();
    if (!tool) return { ok: false, error: '找不到 工具\\memory-bundle.mjs' };
    const target = memPkgResolve(name);
    if (!target) return { ok: false, error: '还没有记忆包（先点「打包」），或找不到选中的包' };
    return topbarRunAsync(tool, ['恢复', '--包', target], 300000).then((r) => ({ ok: r.ok, out: String(r.out || '').slice(0, 1200) }));
  });
  ipcMain.handle('topbar:mem-schema', () => {
    const tool = memPkgTool();
    if (!tool) return { ok: false, error: '找不到 工具\\memory-bundle.mjs' };
    return topbarRunAsync(tool, ['升版'], 60000).then((r) => ({ ok: r.ok, out: String(r.out || '').slice(0, 400) }));
  });
  ipcMain.handle('topbar:update-status', () => updateRun(['status', '--json'], 30000));
  ipcMain.handle('topbar:update-check', () => {
    const tool = path.join(TOPBAR_ROOT, '工具', 'engine-update-check.mjs');
    if (!fs.existsSync(tool)) return { ok: false, error: '找不到 工具\\engine-update-check.mjs' };
    return topbarRunAsync(tool, ['--json'], 120000).then((r) => {
      const txt = String((r && r.out) || '');
      const i = txt.indexOf('{');
      let j = null;
      if (i >= 0) { try { j = JSON.parse(txt.slice(i)); } catch (e) { j = null; } }
      if (!j) return { ok: false, error: txt.slice(0, 600) || '脚本没有输出' };
      return { ok: true, check: j };
    });
  });
  ipcMain.handle('topbar:update-prepare', (e, ver) => {
    const args = ['prepare', '--json'];
    if (ver) args.push('--version', String(ver));
    return updateRun(args, 900000);
  });
  ipcMain.handle('topbar:update-apply', (e, ver) => {
    const tool = updateScript();
    if (!tool) return { ok: false, error: '找不到 工具\\engine-update.mjs' };
    const go = updateConfirm('引擎更新', '换上新引擎并重启工作台？',
      '会先整目录备份当前引擎（约 500 MB），换入后跑环境适配与探活。\n任一步不合格会自动退回旧引擎，不会留下半坏状态。\n换的过程中工作台会关掉；验收通过会自动重新打开。', '现在就换（会关掉工作台）');
    if (!go) return { ok: false, error: '已取消' };
    const args = [tool, 'apply', '--json', '--wait', '150', '--then-start'];
    if (ver) args.push('--version', String(ver));
    return updateSpawnDetached(args);
  });
  ipcMain.handle('topbar:update-rollback', (e, name) => {
    const tool = updateScript();
    if (!tool) return { ok: false, error: '找不到 工具\\engine-update.mjs' };
    const go = updateConfirm('引擎回退（换版本）', '回到 ' + (name ? String(name) : '最近一份备份') + ' ？',
      '会先把现在这份另存为 failed-*（不删），再把备份换回来，然后跑环境适配与探活。\n回退同样要停机，工作台会重开。', '现在回退（会关掉工作台）');
    if (!go) return { ok: false, error: '已取消' };
    const args = [tool, 'rollback', '--json', '--wait', '150', '--then-start'];
    if (name) args.push('--to', String(name));
    return updateSpawnDetached(args);
  });
  ipcMain.handle('topbar:update-clean', (e, keep) => updateRun(['clean', '--json', '--keep', String(keep || 2)], 60000));
  ipcMain.handle('topbar:update-last', () => updateReadCheck());
  ipcMain.handle('topbar:update-auto', (e, force) => updateAutoCheck(!!force));
  ipcMain.handle('topbar:open', (e, p) => {
    const f = path.resolve(String(p || ''));
    if (f.indexOf(TOPBAR_ROOT) !== 0) return { ok: false, error: '只允许打开项目根目录里的文件' };   // 白名单：别让它变成任意路径打开器
    try { shell.openPath(f); return { ok: true }; } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  });
};
