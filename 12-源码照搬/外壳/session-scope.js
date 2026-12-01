// session-scope.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 32）
//
// 「这个场景里有哪些会话」——只读 storages 目录，不建不删：
//   · sessAll()        当前场景目录下全部 session 记录（正按时间倒序）；
//   · sessArchived()   已归档的（列表里置底）；
//   · sessPanelOf()    某面板当前指着哪条会话；
//   · sessCwdOf()      这条会话的工作目录（切项目时跟着换的那一格）；
//   · sessionCreate()  建一条临时会话（标题 + cwd）。
//
// ⚠ 路径一律先 sessNorm 归一：Windows 下 \\ 与 / 混用会让「同一个目录」比成两个，
//   后果是切项目时判定「未登记目录」而不切。
// ⚠ 这里只读引擎的 storages；真正的写（新建 / 归档 / 换绑）在主会话脚本里。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const DSH_HOME = ctx.DSH_HOME;
  const warnOnce = ctx.warnOnce;
  const resolveNodeExe = ctx.resolveNodeExe;
  const scriptEnv = ctx.scriptEnv;
  const getScenario = ctx.getScenario;
  const BASE = ctx.BASE;
  const LOG_FILE = ctx.LOG_FILE;
  const execFile = ctx.execFile;

  // ---- 场景内多会话（2026-11-13）：列会话 / 建临时会话 ----
  // 口径：一个场景 = 一条主会话（面板 json 里那条，唯一写场景记忆）+ N 条临时会话（同 cwd、同一套场景身份，用完归档）。
  // 这里只做「读列表」「建一条」；切到哪条由渲染层在自己分区里记（写会话键 + 重载 webview），不改场景配置。
  const SESSION_CACHE_DIR = path.join(DSH_HOME, 'storages', 'session_projcache', 'sessions');
  function sessJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } }
  function sessNorm(p) { return String(p || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase(); }
  // 1. 会话索引快照：逐会话缓存是真源，总表补齐（与 工具\dispatch-common.mjs 同一口径，别另立一套）
  function sessAll() {
    const out = new Map();
    if (fs.existsSync(SESSION_CACHE_DIR)) {
      for (const f of fs.readdirSync(SESSION_CACHE_DIR)) {
        if (!f.endsWith('.json')) continue;
        const rec = (sessJson(path.join(SESSION_CACHE_DIR, f)) || {}).record;
        const rows = (rec && rec.rows) || null;
        if (!rows) continue;
        const id = f.replace(/\.json$/, '');
        out.set(id, {
          id,
          title: String((rows.title && rows.title.val) || '').trim(),
          cwd: String((rec.identity && rec.identity.cwd) || ''),
          at: Number((rec.identity && rec.identity.createdAt) || 0)
        });
      }
    }
    const total = ((sessJson(path.join(DSH_HOME, 'storages', 'session_projcache.json')) || {}).tables || {}).sessions || {};
    for (const id of Object.keys(total)) {
      if (out.has(id)) continue;
      const v = total[id] || {};
      const rows = v.rows || {};
      out.set(id, {
        id,
        title: String((rows.title && rows.title.val) || '').trim(),
        cwd: String((v.identity && v.identity.cwd) || ''),
        at: Number((v.identity && v.identity.createdAt) || 0)
      });
    }
    return out;
  }
  function sessArchived() {
    const ws = sessJson(path.join(DSH_HOME, 'storages', 'workspace.json')) || {};
    return new Set((((ws.global || {}).archivedSessionIds) || []).map(String));
  }
  // 2. 面板 → 主会话 + 它所在目录（临时会话必须同 cwd，才带同一套场景身份）
  function sessPanelOf(scene, panelId) {
    const sc = getScenario(String(scene || ''));
    const panel = (((sc && sc.panels) || []).filter((p) => p && String(p.id) === String(panelId || ''))[0]) || null;
    return { sc, panel };
  }

    // 2. 主会话所在目录：临时会话必须同 cwd，才带同一套场景身份
    function sessCwdOf(panel, all) {
      const bound = all.get(String((panel && panel.sessionId) || '')) || null;
    if (bound && bound.cwd) return bound.cwd;
    if (panel && panel.cwd) return String(panel.cwd);
    return path.join(path.dirname(__dirname), '工作区');
  }
  // → ipc/scene.js（16 个通道已搬走）
  // 3. 建一条临时会话：走 create-session.mjs（与 换会话 同一套 token→cookie→RPC），不自造通道；
  //    --no-seed 跳过「塞开场消息再取消」那 10 秒 —— 建完立刻由面板打开，侧边栏自然会显示。
  function sessStamp() { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return p(d.getMonth() + 1) + p(d.getDate()) + p(d.getHours()) + p(d.getMinutes()); }
  function sessionCreate(title, cwd) {
    return new Promise((resolve) => {
      const script = path.join(__dirname, 'scripts', 'create-session.mjs');
      if (!fs.existsSync(script)) { resolve({ ok: false, err: '找不到建会话脚本：' + script }); return; }
      try { fs.mkdirSync(cwd, { recursive: true }); } catch (e) { warnOnce("main", e) }
      const nodeExe = resolveNodeExe();
      const env = scriptEnv({ DSH_GUI_BASE: BASE, DSH_HOME: DSH_HOME, DSH_LOG: LOG_FILE });
      let cmd = nodeExe, args = [script, '--title', title, '--cwd', cwd, '--no-seed'];
      if (!nodeExe) { env.ELECTRON_RUN_AS_NODE = '1'; cmd = process.execPath; }
      execFile(cmd, args, { cwd: __dirname, env, timeout: 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const out = String(stdout || '') + (stderr ? '\n' + String(stderr) : '');
          if (err) { resolve({ ok: false, err: '建会话失败：' + ((err && err.message) || err), log: out.slice(-2000) }); return; }
          const m = out.match(/sessionId\s*=\s*(session-[0-9a-fA-F-]+)/);
          if (!m) { resolve({ ok: false, err: '建会话成功但没解析到 sessionId', log: out.slice(-2000) }); return; }
          resolve({ ok: true, id: m[1], log: out.slice(-2000) });
        });
    });
  }

  // 段外 9 处引用：对话导出、列目录问 git、场景会话面板都要读这份清单
  return {
    sessAll: sessAll,
    sessArchived: sessArchived,
    sessPanelOf: sessPanelOf,
    sessCwdOf: sessCwdOf,
    sessNorm: sessNorm,
    sessStamp: sessStamp,
    sessionCreate: sessionCreate
  };
};