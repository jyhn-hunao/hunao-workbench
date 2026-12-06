// ipc/life.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 5）
//
// 「生活配置」面板：读 / 写 内容源.json、发布.json、节奏.json，读发布额度与 B 站账号状态（脱敏），
// 手动同步小号 cookie。搬出的 3 个通道：life:config:get / life:config:save / life:account:sync
//
// ⚠ readJsonSafe 是 main.js 的通用 helper（23 处引用），经 ctx 传入，⛔ 不要在本文件另写一份。
// ⚠ BILI_ACCOUNT_FILE / syncBiliAccount 2026-12-03 起归 外壳\bili-account.js（main.js 只 require），
//   这里与 B 站面板都经 ctx 拿到同一份实例。

// 读不到文件时的兜底，与 工具\life-rhythm.mjs 的 DEFAULT_RHYTHM 同一口径
const LIFE_DEFAULTS = {
  content: {
    enabled: true, dailyMax: 2, deepRead: 1,
    taste: { like: [], block: [] },
    sources: [{ id: 'bili-hot', name: 'B站热门', platform: 'bilibili', kind: 'popular', weight: 3, limit: 12, enabled: true }]
  },
  publish: { ownerMid: '', commentEnabled: true, dmEnabled: true, dynamicEnabled: true, replyEnabled: true, dmReplyEnabled: true },
  rhythm: {
    browse: { from: '09:00', to: '23:30', minEnergy: 25, growPerHour: 6, cost: 25 },
    comment: { enabled: true, hourMax: 12, dayMax: 30, cooldownSec: 120, videoCooldownDays: 7 },
    hail: { enabled: true, perDay: 2, channel: 'auto' }
  }
};

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const path = ctx.path;
  const fs = ctx.fs;
  const readJsonSafe = ctx.readJsonSafe;
  const syncBiliAccount = ctx.syncBiliAccount;
  const BILI_ACCOUNT_FILE = ctx.BILI_ACCOUNT_FILE;

  const LIFE_MEM_DIR = path.join(ctx.DSH_HOME, '场景记忆', '生活');
  const LIFE_CONTENT_FILE = path.join(LIFE_MEM_DIR, '内容源.json');
  const LIFE_PUB_FILE = path.join(LIFE_MEM_DIR, '发布.json');
  const LIFE_QUOTA_FILE = path.join(LIFE_MEM_DIR, '发布额度.json');
  const LIFE_RHYTHM_FILE = path.join(LIFE_MEM_DIR, '节奏.json');

  ipcMain.handle('life:config:get', () => {
    const content = readJsonSafe(LIFE_CONTENT_FILE, null) || LIFE_DEFAULTS.content;
    const publish = Object.assign({}, LIFE_DEFAULTS.publish, readJsonSafe(LIFE_PUB_FILE, null) || {});
    const rhythm = Object.assign({}, LIFE_DEFAULTS.rhythm, readJsonSafe(LIFE_RHYTHM_FILE, null) || {});
    const quota = readJsonSafe(LIFE_QUOTA_FILE, null) || null;
    let account = null;
    try {
      const a = JSON.parse(fs.readFileSync(BILI_ACCOUNT_FILE, 'utf8'));
      account = { mid: a.dedeUserID || '', at: a.at || 0, hasSessdata: !!a.sessdata };
    } catch (e) { account = null; }
    return { ok: true, content, publish, rhythm, quota, account, memDir: LIFE_MEM_DIR };
  });

  ipcMain.handle('life:config:save', (e, payload) => {
    const p = payload && typeof payload === 'object' ? payload : {};
    try {
      if (p.content && typeof p.content === 'object') {
        fs.mkdirSync(LIFE_MEM_DIR, { recursive: true });
        fs.writeFileSync(LIFE_CONTENT_FILE, JSON.stringify(p.content, null, 2) + '\n', 'utf8');
      }
      if (p.publish && typeof p.publish === 'object') {
        fs.mkdirSync(LIFE_MEM_DIR, { recursive: true });
        fs.writeFileSync(LIFE_PUB_FILE, JSON.stringify(p.publish, null, 2) + '\n', 'utf8');
      }
      if (p.rhythm && typeof p.rhythm === 'object') {
        fs.mkdirSync(LIFE_MEM_DIR, { recursive: true });
        fs.writeFileSync(LIFE_RHYTHM_FILE, JSON.stringify(p.rhythm, null, 2) + '\n', 'utf8');
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  ipcMain.handle('life:account:sync', () => { syncBiliAccount('面板'); return { ok: true }; });

  // 当前视频（2026-12-03 补回）：生活场景 B 站面板每 1.5s 报一次地址，只在变化时调这里。
  // 落 场景记忆\生活\当前视频.json —— AI 读它才知道主人正在看哪条，「总结这个视频」才有对象。
  // 渲染层不拼路径（安装版数据目录不同），一律由主进程算。
  ipcMain.handle('life:current-video:set', (e, payload) => {
    const p = payload && typeof payload === 'object' ? payload : {};
    const url = String(p.url || '');
    if (!url) return { ok: false };
    const obj = {
      bv: p.bv ? String(p.bv) : null,
      url: url,
      title: String(p.title || ''),
      at: new Date().toISOString()
    };
    try {
      fs.mkdirSync(LIFE_MEM_DIR, { recursive: true });
      fs.writeFileSync(path.join(LIFE_MEM_DIR, '当前视频.json'), JSON.stringify(obj, null, 2) + '\n', 'utf8');
      return { ok: true };
    } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  });
};
