// ipc/channel-priority.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 5）
//
// 「主动出消息」的通道顺序 / 开关 / 探测。搬出的 3 个通道：
// channel:priority:get / channel:priority:save / channel:probe
//
// 探测口径在 工具\channel-send.mjs（照抄 外壳\social.js 的 channelStates），壳这里只做读写与转发。
// ⚠ readJsonSafe 是 main.js 的通用 helper，经 ctx 传入。

const CH_KEYS = ['wechat', 'qq', 'feishu', 'other'];
const CH_DEFAULTS = {
  order: ['wechat', 'qq', 'feishu', 'other'],
  enabled: true,
  wechat: { chatId: 'filehelper', name: '文件传输助手' },
  qq: {},
  feishu: { enabled: false, note: 'dsh-im 未装；装了把凭据绑在 设置 → IM机器人' },
  other: { kind: 'bili-dm' }
};

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const path = ctx.path;
  const fs = ctx.fs;
  const readJsonSafe = ctx.readJsonSafe;
  const execFile = ctx.execFile;
  const scriptEnv = ctx.scriptEnv;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;

  const CH_PRIO_FILE = path.join(SHELL_DATA_DIR, '通道优先级.json');
  const CH_LAST_FILE = path.join(SHELL_DATA_DIR, '通道外发-最近.json');
  // ⚠ 本文件在 外壳\ipc，__dirname 不是 外壳 —— 用 ctx.shellDir
  const CH_TOOL_PATH = path.join(ctx.shellDir, '..', '工具', 'channel-send.mjs');

  function chPrioReadFile() {
    const c = readJsonSafe(CH_PRIO_FILE, null) || {};
    const order = Array.isArray(c.order) && c.order.length ? c.order.filter((k) => CH_KEYS.includes(k)) : CH_DEFAULTS.order.slice();
    for (const k of CH_DEFAULTS.order) if (!order.includes(k)) order.push(k);   // 漏写的补齐，不许丢通道
    return Object.assign({}, CH_DEFAULTS, c, { order, enabled: c.enabled !== false });
  }

  ipcMain.handle('channel:priority:get', () => ({ ok: true, config: chPrioReadFile(), last: readJsonSafe(CH_LAST_FILE, null) || null, file: CH_PRIO_FILE }));

  ipcMain.handle('channel:priority:save', (e, payload) => {
    const p = payload && typeof payload === 'object' ? payload : {};
    try {
      const cur = chPrioReadFile();
      const order = Array.isArray(p.order) ? p.order.filter((k) => CH_KEYS.includes(k)) : cur.order;
      for (const k of CH_KEYS) if (!order.includes(k)) order.push(k);
      const next = Object.assign({}, cur, { order, enabled: p.enabled !== false });
      fs.mkdirSync(path.dirname(CH_PRIO_FILE), { recursive: true });
      fs.writeFileSync(CH_PRIO_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
      return { ok: true, config: next };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  ipcMain.handle('channel:probe', () => new Promise((resolve) => {
    if (!fs.existsSync(CH_TOOL_PATH)) { resolve({ ok: false, error: '没有 工具\\channel-send.mjs' }); return; }
    execFile(process.execPath, [CH_TOOL_PATH, '探测', '--json'], { cwd: ctx.shellDir, env: scriptEnv(), timeout: 30000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { resolve({ ok: false, error: String((stderr || (err && err.message) || '').trim().slice(0, 200) || '探测失败') }); return; }
      try { resolve(Object.assign({ ok: true }, JSON.parse(stdout))); }
      catch (e) { resolve({ ok: false, error: '探测输出不是 JSON' }); }
    });
  }));
};
