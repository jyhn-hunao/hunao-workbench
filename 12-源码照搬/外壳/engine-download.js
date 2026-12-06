// engine-download.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 28）
//
// 安装包不随引擎分发：缺引擎时由启动页按「下载源」补齐。三个通道 + 两条路径：
//   · engine:status      装了没 / 版本 / 布局 / 下载源配好没；
//   · engine:download    按 engine-source.json（或机器配置）下载 → sha256 → 解包 → 整目录替换 → 起服务；
//   · engine:pick-local  没网 / 内网：直接选本机 .tar.gz，走同一套校验与安装。
//
// ⚠ 下载与本地包必须共用 installEngineThenStart：两条路若各写一遍，早晚一条忘了校验。
// ⚠ engineDownloading 是互斥闸：同一时刻只允许一个安装任务（否则两个解包同时改 引擎 目录）。
// ⚠ 进度必须映射到启动页的 stage/pct（下载 0–80%，校验 84 / 解包 88 / 安装 92）。

module.exports = function register(ctx) {
  const path = ctx.path;
  const log = ctx.log;
  const ipcMain = ctx.ipcMain;
  const dialog = ctx.dialog;
  const engineBoot = ctx.engineBoot;
  const HARNESS_DIR = ctx.HARNESS_DIR;
  const MACHINE_FILE_EARLY = ctx.MACHINE_FILE_EARLY;
  const sendBoot = ctx.sendBoot;
  const startServer = ctx.startServer;
  const broadcast = ctx.broadcast;
  const getMainWindow = ctx.getMainWindow;

  // ---- 首启下载引擎（2026-11-20）：安装包不随引擎分发，缺引擎时由启动页按下载源补齐 ----
  function engineSourceNow() {
    return engineBoot.readSource({
      configPath: MACHINE_FILE_EARLY,
      shippedPath: path.join(__dirname, 'engine-source.json')
    });
  }
  ipcMain.handle('engine:status', () => {
    const d = engineBoot.detect(HARNESS_DIR);
    const s = engineSourceNow();
    return {
      installed: d.ok, version: d.version || '', layout: d.layout || '', reason: d.reason || '', text: d.text,
      source: { ok: s.ok, url: s.url, version: s.version, problems: s.problems }
    };
  });
  let engineDownloading = false;

  // 进度映射：下载 0–80%，校验 84 / 解包 88 / 安装 92
  function engineBootProgress(p) {
    if (p.phase !== 'download') {
      log('[engine] 首启引擎：' + p.phase + ' ' + (p.pct || 0) + '% ' + (p.text || ''));
    }
    if (p.phase === 'download') {
      sendBoot({
        stage: 'engine-download', pct: Math.round((p.pct || 0) * 0.8),
        text: '正在下载 DSH 引擎…',
        detail: (p.bytes ? (p.bytes / 1048576).toFixed(1) : '0') + ' / ' +
          (p.total ? (p.total / 1048576).toFixed(1) : '?') + ' MB' +
          (p.speed ? ' · ' + (p.speed / 1048576).toFixed(1) + ' MB/s' : '')
      });
    } else if (p.phase === 'verify') {
      sendBoot({ stage: 'engine-install', pct: 84, text: '校验引擎包…', detail: 'sha256' });
    } else if (p.phase === 'extract') {
      sendBoot({ stage: 'engine-install', pct: 88, text: '解包引擎…', detail: p.text || '' });
    } else if (p.phase === 'install') {
      sendBoot({ stage: 'engine-install', pct: 92, text: '安装引擎…', detail: p.text || '' });
    }
  }

  // 装好直接起：下载与「选本地包」共用这一段（保证两条路走同一套校验与启动）
  async function installEngineThenStart(src, force) {
    const r = await engineBoot.ensure({
      root: HARNESS_DIR, source: src, force: !!force, onProgress: engineBootProgress
    });
    if (!r.ok) {
      sendBoot({ stage: 'engine-missing', pct: 0, text: '引擎安装失败', detail: r.err || '' });
      return { ok: false, err: r.err || '安装失败' };
    }
    sendBoot({ stage: 'spawn', pct: 14, text: '引擎已装好，正在启动…', detail: r.version ? 'v' + r.version : '' });
    const ok = await startServer();       // 重新探测端口 / 选启动方式
    if (ok) broadcast('harness:ready');
    return { ok: ok, version: r.version || '' };
  }

  ipcMain.handle('engine:download', async () => {
    if (engineDownloading) return { ok: false, err: '正在下载中，请稍候' };
    engineDownloading = true;
    try {
      // 1. 源必须齐：url + sha256（没配就把原因原样给启动页，别静默）
      const src = engineSourceNow();
      if (!src.ok) {
        sendBoot({ stage: 'engine-missing', pct: 0, text: '下载源未配置', detail: src.problems.join('；') });
        return { ok: false, err: src.problems.join('；') };
      }
      return await installEngineThenStart(src, false);
    } catch (e) {
      const msg = (e && e.message) || String(e);
      log('[engine] 首启下载失败: ' + msg);
      sendBoot({ stage: 'engine-missing', pct: 0, text: '引擎下载失败', detail: msg });
      return { ok: false, err: msg };
    } finally {
      engineDownloading = false;
    }
  });

  // 没有下载源 / 内网离线：直接选本机引擎包（同一套 sha256 + 解包 + 替换）
  ipcMain.handle('engine:pick-local', async () => {
    if (engineDownloading) return { ok: false, err: '正在安装中，请稍候' };
    const picked = await dialog.showOpenDialog(getMainWindow(), {
      title: '选择 DSH 引擎包（.tar.gz）',
      filters: [{ name: '引擎包', extensions: ['gz', 'tgz', 'tar'] }]
    });
    if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { ok: false, canceled: true };
    const file = picked.filePaths[0];
    engineDownloading = true;
    try {
      // 1. 本地包没有发布方给的 sha256，就算一份当完整性基线（防拷坏，不证明来源）
      sendBoot({ stage: 'engine-install', pct: 0, text: '校验本地引擎包…', detail: path.basename(file) });
      const sha = await engineBoot.sha256File(file, function (p) {
        sendBoot({
          stage: 'engine-install', pct: Math.round((p.pct || 0) * 0.8),
          text: '校验本地引擎包…', detail: path.basename(file) + ' · ' + (p.bytes / 1048576).toFixed(1) + ' MB'
        });
      });
      return await installEngineThenStart({ ok: true, url: file, sha256: sha, version: '', origin: ['local'] }, true);
    } catch (e) {
      const msg = (e && e.message) || String(e);
      log('[engine] 本地引擎包安装失败: ' + msg);
      sendBoot({ stage: 'engine-missing', pct: 0, text: '本地引擎包安装失败', detail: msg });
      return { ok: false, err: msg };
    } finally {
      engineDownloading = false;
    }
  });

  function setEngineDownloading(v) { engineDownloading = !!v; }

  // startServer 里也有一段「发现本地包自动装」，共用同一套闸与安装函数
  return { installEngineThenStart: installEngineThenStart, setEngineDownloading: setEngineDownloading };
};