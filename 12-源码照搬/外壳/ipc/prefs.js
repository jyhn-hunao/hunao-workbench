// ipc/prefs.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 7）
//
// 设置 / 外观 / 模型提供方这三组「偏好类」面板。搬出的 4 个通道：
//   settings:list / settings:open / theme:set-window-bg / models:list
// 一起搬出的私有件：CREDENTIALS_PATH / MODEL_PATCH_FILES() / parseModelConfig()
//
// ⚠ SETTINGS_PATH 与 DSH_DATA_DIR 是装配层常量（别处也用），经 ctx 传入。
// ⚠ windowOfEvent 留在 main.js（9 处引用），这里是函数引用、不是快照。

const { PLATFORMS } = require('../model-platforms');
const qwenImage = require('../qwen-image');

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const path = ctx.path;
  const fs = ctx.fs;
  const shell = ctx.shell;
  const warnOnce = ctx.warnOnce;
  const windowOfEvent = ctx.windowOfEvent;
  const DSH_HOME = ctx.DSH_HOME;
  const DSH_DATA_DIR = ctx.DSH_DATA_DIR;
  const SETTINGS_PATH = ctx.SETTINGS_PATH;

  const CREDENTIALS_PATH = path.join(DSH_DATA_DIR, '.credentials.yaml');
  // 引擎真正的 home 优先（与 ipc/balance.js 同口径）：启动.vbs 用 DSH_CUSTOMER_HOME 把 home
  // 指到「引擎数据\.dsh」时，DSH_DATA_DIR 那份在本机可能根本不存在。
  const CREDENTIAL_PATHS = [];
  if (DSH_HOME) CREDENTIAL_PATHS.push(path.join(DSH_HOME, '.credentials.yaml'));
  if (CREDENTIAL_PATHS.indexOf(CREDENTIALS_PATH) < 0) CREDENTIAL_PATHS.push(CREDENTIALS_PATH);

  // ---- 设置：读取 / 打开 Harness 配置文件（.dsh/settings.yaml + .credentials.yaml，凭据脱敏）----
  ipcMain.handle('settings:list', () => {
    const out = { settingsPath: SETTINGS_PATH, credentialsPath: CREDENTIALS_PATH, files: {} };
    try { if (fs.existsSync(SETTINGS_PATH)) out.files.settings = fs.readFileSync(SETTINGS_PATH, 'utf8'); } catch (e) { warnOnce("main", e) }
    try {
      if (fs.existsSync(CREDENTIALS_PATH)) {
        let t = fs.readFileSync(CREDENTIALS_PATH, 'utf8');
        // 脱敏：把行尾 12+ 位长的值（密钥/token）打码，保留短配置项
        t = t.replace(/(:\s*)(["']?)([A-Za-z0-9_\-.]{12,})(["']?)(\s*(#.*)?)$/gm, '$1$2••••••（已隐藏）$4$5');
        out.files.credentials = t;
      }
    } catch (e) { warnOnce("main", e) }
    return out;
  });

  ipcMain.handle('settings:open', (e, which) => {
    const f = which === 'credentials' ? CREDENTIALS_PATH : SETTINGS_PATH;
    if (fs.existsSync(f)) {
      try { shell.openPath(f); return { ok: true }; } catch (ex) { return { ok: false, err: ex.message }; }
    }
    return { ok: false, err: '文件不存在' };
  });

  // ---- 外观：窗口底色随主题（浅色 #fafafa / 深色 #0a0a0a），避免缩放重绘闪黑 ----
  ipcMain.handle('theme:set-window-bg', (e, color) => {
    const v = String(color || '');
    if (/^#[0-9a-fA-F]{6}$/.test(v)) {
      try { const w = windowOfEvent(e); if (w) w.setBackgroundColor(v); } catch (ex) { warnOnce("main", ex) }
    }
    return true;
  });

  // ---- 模型与提供方：解析**引擎真正在用的配置** ----
  //   ★ 2026-10-15 修：旧版死读 .dsh\settings.yaml，而 0.2.1 起该文件根本不存在
  //     ⇒ 弹窗必然显示「当前默认模型 —」「未发现自定义提供方」。
  //   现在改为按**结构**解析（不认行号、不认固定缩进）：
  //     · profiles\<名字>\cordis.patch.yml 里任意 `providers:` 块 ⇒ 每个子键一个提供方（含 models 列表）
  //     · `- id: agent-default-model` / `agent-default-model:` 块 ⇒ 默认模型
  //     · 密钥是否已配 = 环境变量 或 .credentials.yaml 的 refs:（引擎把密钥存这，环境变量里通常没有）
  const MODEL_PATCH_FILES = () => {
    const out = [];
    try {
      const base = path.join(DSH_DATA_DIR, 'profiles');
      if (fs.existsSync(base)) {
        for (const d of fs.readdirSync(base)) {
          const p = path.join(base, d, 'cordis.patch.yml');
          if (fs.existsSync(p)) out.push(p);
        }
      }
      const top = path.join(DSH_DATA_DIR, 'cordis.patch.yml');
      if (fs.existsSync(top)) out.push(top);
      if (fs.existsSync(SETTINGS_PATH)) out.push(SETTINGS_PATH);   // 旧引擎口径，留着兼容
    } catch (e) { warnOnce("main", e) }
    return out;
  };

  function parseModelConfig(text) {
    const providers = [];
    const def = {};
    const lines = String(text).split(/\r?\n/);
    let provIndent = -1;                       // providers: 的缩进，-1 = 不在块里
    let cur = null;
    let inModels = false;
    let inDef = false, defIndent = -1;
    for (const raw of lines) {
      if (/^\s*#/.test(raw)) continue;
      const line = raw.replace(/\s+#.*$/, '').replace(/\s+$/, '');
      if (!line.trim()) continue;
      const indent = (line.match(/^ */) || [''])[0].length;
      const t = line.trim();
      // 默认模型（三种写法都认：`- id: agent-default-model` ← 当前引擎实际写法 / `agent-default-model:` / `id: ...`）
      if (/^(?:-\s*)?(?:id:\s*)?agent-default-model:?\s*$/.test(t)) {
        inDef = true; defIndent = indent; provIndent = -1; cur = null; inModels = false; continue;
      }
      if (inDef) {
        if (indent <= defIndent) { inDef = false; }
        else {
          const m = t.match(/^(provider|model|reasoningEffort):\s*(.+)$/);
          if (m) def[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
          continue;
        }
      }
      if (/^providers:\s*$/.test(t)) { provIndent = indent; cur = null; inModels = false; continue; }
      if (provIndent < 0) continue;
      if (indent <= provIndent) { provIndent = -1; cur = null; inModels = false; continue; }
      if (indent === provIndent + 2 && /^[A-Za-z0-9_.\-]+:\s*$/.test(t)) {
        cur = { id: t.slice(0, -1), models: [] };
        providers.push(cur); inModels = false; continue;
      }
      if (!cur) continue;
      if (inModels) {
        const m = t.match(/^-?\s*id:\s*(.+)$/);
        if (m) cur.models.push(m[1].trim().replace(/^['"]|['"]$/g, ''));
        continue;
      }
      if (/^models:\s*$/.test(t)) { inModels = true; continue; }
      const m2 = t.match(/^(displayName|apiKeyEnv|api|baseURL):\s*(.+)$/);
      if (m2) cur[m2[1]] = m2[2].trim().replace(/^['"]|['"]$/g, '');
    }
    return { def, providers };
  }

  // 一次读全引擎模型配置：默认模型 + 提供方（多 profile 合并，后者覆盖前者的同名字段）
  function readEngineModels() {
    const files = MODEL_PATCH_FILES();
    const def = {};
    const merged = new Map();
    for (const f of files) {
      let r;
      try { r = parseModelConfig(fs.readFileSync(f, 'utf8')); } catch (e) { continue; }
      Object.assign(def, r.def);
      for (const p of r.providers) {
        const old = merged.get(p.id);
        if (!old) { merged.set(p.id, p); continue; }
        for (const k of Object.keys(p)) {
          if (k === 'models') continue;
          if (p[k]) old[k] = p[k];
        }
        for (const m of p.models) if (old.models.indexOf(m) < 0) old.models.push(m);
      }
    }
    return { files: files, def: def, providers: Array.from(merged.values()) };
  }

  // .credentials.yaml 里已登记的密钥名（refs: 段），引擎两处 home 都认
  function readCredentialNames() {
    const refs = new Set();
    for (const file of CREDENTIAL_PATHS) {
      try {
        if (!fs.existsSync(file)) continue;
        const ct = fs.readFileSync(file, 'utf8');
        for (const l of ct.split(/\r?\n/)) {
          const m = l.match(/^\s+([A-Z][A-Z0-9_]{2,})\s*:/);
          if (m) refs.add(m[1]);
        }
      } catch (e) { warnOnce("main", e) }
    }
    return refs;
  }

  ipcMain.handle('models:list', () => {
    const engine = readEngineModels();
    const refs = readCredentialNames();
    const out = { settingsPath: engine.files[0] || SETTINGS_PATH, default: null, providers: [], sourceFiles: engine.files };
    try {
      out.default = Object.keys(engine.def).length ? engine.def : null;
      out.providers = engine.providers.map(p => ({
        id: p.id,
        displayName: p.displayName || p.id,
        apiKeyEnv: p.apiKeyEnv || null,
        apiKeySet: p.apiKeyEnv ? (!!process.env[p.apiKeyEnv] || refs.has(p.apiKeyEnv)) : false,
        baseURL: p.baseURL || null,
        models: p.models || []
      }));
    } catch (e) { warnOnce("main", e) }
    return out;
  });

  // ---- 模型平台控制台：充值 / 余额 / API 接入（2026-12-03）----
  // 只返回「平台事实 + 当前密钥状态 + 引擎是否已接入」；网页本身由渲染层用 <webview> 内嵌打开
  // （登录态落在 persist:webai-<平台> 分区），这里另留一个 open-console 走系统浏览器兜底。
  ipcMain.handle('models:consoles', () => {
    const engine = readEngineModels();
    const refs = readCredentialNames();
    let qwenCfg = null;
    try { qwenCfg = qwenImage.readConfig(); } catch (e) { warnOnce("main", e) }
    const platforms = PLATFORMS.map((p) => {
      let keySet = !!process.env[p.keyEnv] || refs.has(p.keyEnv);
      let keyFrom = keySet ? (process.env[p.keyEnv] ? '环境变量 ' + p.keyEnv : '.credentials.yaml') : '';
      // 千问：表情包生图用的是同一把 DashScope Key（外壳\data\qwen-image.json），也算已配置
      if (!keySet && p.id === 'qwen' && qwenCfg && qwenCfg.apiKey) {
        keySet = true;
        keyFrom = '表情包生图配置';
      }
      let hit = null;
      for (const x of engine.providers) {
        const hay = String(x.id || '') + ' ' + String(x.displayName || '') + ' ' + String(x.baseURL || '');
        if (p.chatProvider.test(hay)) { hit = x; break; }
      }
      const engineIntegrated = !!hit || !!p.builtin;
      const stickerKey = !!(p.id === 'qwen' && qwenCfg && qwenCfg.apiKey);
      let note = '';
      if (p.id === 'deepseek') note = '内置对话引擎';
      else if (p.id === 'qwen') note = engineIntegrated ? '对话引擎已接入' : (stickerKey ? '未接入对话引擎 · 表情包生图已用这把 Key' : (keySet ? '未接入对话引擎 · Key 已配置' : '未接入对话引擎'));
      else note = engineIntegrated ? '对话引擎已接入' : '未接入 · 预留：Key 与 API 地址先摆好';
      return {
        id: p.id,
        name: p.name,
        short: p.short || p.name,
        consoleUrl: p.consoleUrl,
        rechargeUrl: p.rechargeUrl,
        keyUrl: p.keyUrl,
        apiBase: p.apiBase,
        keyEnv: p.keyEnv,
        keySet: keySet,
        keyFrom: keyFrom,
        engineIntegrated: engineIntegrated,
        providerName: hit ? (hit.displayName || hit.id) : '',
        note: note
      };
    });
    return { platforms: platforms, at: Date.now() };
  });

  ipcMain.handle('models:open-console', (e, id, which) => {
    const p = PLATFORMS.find(x => x.id === id);
    if (!p) return { ok: false, err: '未知平台：' + id };
    const url = which === 'recharge' ? p.rechargeUrl : (which === 'key' ? p.keyUrl : p.consoleUrl);
    try {
      shell.openExternal(url);
      return { ok: true, url: url };
    } catch (ex) {
      return { ok: false, err: (ex && ex.message) || String(ex) };
    }
  });
};
