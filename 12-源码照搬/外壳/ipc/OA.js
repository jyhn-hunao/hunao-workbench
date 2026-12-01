// ipc/OA.js —— 由 工具\ipc-split.mjs 从 main.js 搬出（2026-11-27 · M2 第四刀）
//
// 只负责「把 IPC 通道接到 service 上」；service 实例、常量、日志一律经 ctx 进来，
// ⛔ 不 require('../main')（会循环），⛔ 不在这里 new 任何 service（退出清理要拿同一个对象）。
// 搬出的 37 个通道：oa:status oa:logs oa:logs:real oa:files oa:files:local oa:paths oa:set-scenario oa:dragstart oa:image oa:openFolder oa:openPath oa:upload oa:download oa:sync:status oa:sync:push oa:sync:pull oa:web:list oa:urls oa:web:check oa:open oa:appWindow oa:appWindow:pin oa:appWindow:pinState oa:ai:perms oa:ai:perms:set oa:code:read oa:code:write oa:backups oa:action:list oa:action:run oa:shell:exec oa:shell:history oa:agent:dequeue oa:agent:ack oa:config:get oa:config:set oa:ssh:status

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain
  const fs = ctx.fs;
  const path = ctx.path;
  const warnOnce = ctx.warnOnce;
  const oaStore = ctx.oaStore;
  const oaSsh = ctx.oaSsh;
  const oaState = ctx.oaState;   // 跨段共享：logs / sync（main.js 的 collectOaContext 也读它）
  const { nativeImage, shell } = require('electron');
  const { spawn } = require('child_process');
  const scenarioMeta = ctx.scenarioMeta;
  const applyOaScenario = ctx.applyOaScenario;
  const gitIgnoredNames = ctx.gitIgnoredNames;
  const oaUrls = ctx.oaUrls;
  const webCheck = ctx.webCheck;
  const getAiPermissions = ctx.getAiPermissions;
  const saveAiPermissions = ctx.saveAiPermissions;
  const OA_CODE_BACKUP_DIR = ctx.OA_CODE_BACKUP_DIR;
  const resolveOaCodePath = ctx.resolveOaCodePath;
  const AGENT_INBOX = ctx.AGENT_INBOX;
  const AGENT_OUTBOX = ctx.AGENT_OUTBOX;
  const agentReadLines = ctx.agentReadLines;
  const agentWriteLines = ctx.agentWriteLines;
  const PREVIEW_ROOT = ctx.PREVIEW_ROOT;
  const PREVIEW_PORT = ctx.PREVIEW_PORT;
  const PREVIEW_APPS = ctx.PREVIEW_APPS;
  const PREVIEW_PIDS = ctx.PREVIEW_PIDS;
  const PREVIEW_PINNED = ctx.PREVIEW_PINNED;
  const findBrowser = ctx.findBrowser;
  const startPreviewServer = ctx.startPreviewServer;
  const doPinPreview = ctx.doPinPreview;

  // 服务器状态 / 操作日志 / 文件 / 网页站点 / 一键操作 / 终端 / 配置 / SSH
  let oaStatusError = null;

  // ---- OA 采集缓存（TTL + 单飞）----
  // 目的：面板高频轮询不再直接打 SSH（每次 SSH 采集要新起 Python + 新握手，实测约 0.74s，其中 82% 花在建通道）。
  // 策略：TTL 略小于面板轮询间隔 → 每次轮询都能拿到"新鲜"数据，但同一时刻的重复触发（手动刷新+定时）只采一次。
  // 规则：TTL 内直接命中缓存；同一 key 并发请求共享同一次采集（单飞）；手动刷新传 force 绕过。
  const oaCache = new Map();      // key -> { ts, val }
  const oaInflight = new Map();   // key -> Promise（单飞）
  const OA_TTL = { status: 15000, logs: 8000, files: 25000, sync: 55000, web: 20000 };
  function cachedOa(key, ttlMs, fn, force) {
  const now = Date.now();
  const hit = oaCache.get(key);
  if (!force && hit && (now - hit.ts) < ttlMs) return Promise.resolve(hit.val);
  const flying = oaInflight.get(key);
  if (flying) return flying;
  const p = Promise.resolve().then(fn).then((val) => {
    oaCache.set(key, { ts: Date.now(), val: val });
    oaInflight.delete(key);
    return val;
  }).catch((err) => {
    oaInflight.delete(key);
    throw err;
  });
  oaInflight.set(key, p);
  return p;
  }
  function invalidateOaCache(prefix) {
  for (const k of Array.from(oaCache.keys())) if (!prefix || k.indexOf(prefix) === 0) oaCache.delete(k);
  }

  // 读取状态：已配置 SSH 且缓存超 60s 时通过真实 SSH 采集并写库；未配置/失败回退存储快照（演示数据）
  async function getOaStatus(force) {
  if (!oaSsh.isReady()) return oaStore.getStatus();
  try {
    const r = await cachedOa('status', OA_TTL.status, () => oaSsh.collectStatus(), force);
    if (r && r.ok && r.status) {
      oaStore.setStatus(r.status);
      oaStatusError = null;
      return r.status;
    }
    oaStatusError = (r && r.err) || '未知错误';
  } catch (ex) {
    oaStatusError = String((ex && ex.message) || ex);
  }
  const hit = oaCache.get('status');
  if (hit && hit.val && hit.val.status) return hit.val.status;
  return oaStore.getStatus();
  }

  // 执行一键操作：已配置 SSH → 真实远程执行；否则演示模式（记录到操作日志）
  async function runOaAction(id) {
  const a = oaStore.getAction(id);
  if (!a) return { ok: false, err: '未知操作: ' + id };
  if (oaSsh.isReady()) {
    const r = await oaSsh.exec(a.cmd);
    oaStore.addLog('info', 'action', '执行操作「' + a.name + '」：' + a.cmd + (r && r.ok ? '' : '（失败：' + ((r && r.err) || '未知') + '）'));
    return {
      ok: !!(r && r.ok), id: a.id, name: a.name, cmd: a.cmd, danger: !!a.danger, demo: false,
      out: (r && r.out) || '', err: (r && r.err) || '',
      result: (r && r.ok) ? '已通过 SSH 执行：' + a.cmd : '执行失败：' + ((r && r.err) || '未知错误')
    };
  }
  oaStore.addLog('info', 'action', '执行操作「' + a.name + '」：' + a.cmd + '（演示模式）');
  return {
    ok: true, id: a.id, name: a.name, cmd: a.cmd, danger: !!a.danger, demo: true,
    result: '演示模式：已记录到操作日志。接入真实服务器后该操作将经 SSH 执行。'
  };
  }

  // 终端执行：已配置 SSH → 真实远程执行；否则演示模式（常见命令给模拟输出并记录）
  async function runOaShell(cmd) {
  const c = String(cmd || '').trim();
  if (!c) return { ok: false, err: '空命令' };
  if (oaSsh.isReady()) {
    const r = await oaSsh.exec(c);
    oaStore.addShell(c, (r && (r.out || r.err)) || '');
    oaStore.addLog('info', 'shell', '执行命令：' + c + (r && r.ok ? '' : '（失败：' + ((r && r.err) || '未知') + '）'));
    return { ok: !!(r && r.ok), cmd: c, out: (r && r.out) || '', err: (r && r.err) || '', demo: false };
  }
  const lc = c.toLowerCase();
  let out = '';
  if (/^(uptime|w)$/.test(lc)) {
    out = ' 10:24:01 up 36 days,  4:12,  2 users,  load average: 0.23, 0.31, 0.27';
  } else if (lc.indexOf('df') === 0) {
    out = 'Filesystem      Size  Used Avail Use% Mounted on\n/dev/vda1        80G   46G   34G  58% /data';
  } else if (lc.indexOf('free') === 0) {
    out = '              total        used        free      shared  buff/cache   available\nMem:           7.8G        3.2G        1.1G        210M        3.5G        4.2G';
  } else if (lc.indexOf('systemctl status') === 0) {
    out = '● oa-app.service - OA Application (gunicorn)\n   Loaded: loaded (/etc/systemd/system/oa-app.service; enabled)\n   Active: active (running) since Tue 2026-08-03 06:00:12 UTC; 36 days ago';
  } else if (lc.indexOf('ls') === 0) {
    out = 'config/  logs/  app.py  settings.py  requirements.txt  .env  deploy.sh';
  } else if (lc.indexOf('cat ') === 0) {
    out = '（演示模式）未接入真实服务器，无法读取远程文件内容。';
  } else {
    out = '（演示模式）命令已记录：' + c + '\n接入真实服务器后将通过 SSH 执行并返回真实输出。';
  }
  oaStore.addShell(c, out);
  oaStore.addLog('info', 'shell', '执行命令：' + c);
  return { ok: true, cmd: c, out: out, demo: true };
  }

  // 一键推送 / 拉取（与云控台同步规则一致；执行后刷新同步状态与操作日志）
  async function runSyncTransfer(mode, key) {
  if (!oaSsh.isReady()) return { ok: false, err: '未连接服务器（配置 SSH 后可用）' };
  const r = await oaSsh.syncTransfer(mode, key);
  const m = oaSsh.getMappings().find(x => x.key === key);
  const label = (m && m.label) || key;
  const arrow = mode === 'push' ? '推送' : '拉取';
  if (r && r.ok) {
    // 同步完成 → 让文件/同步状态缓存立即失效，面板下次刷新拿到真实结果
    invalidateOaCache('files:');
    invalidateOaCache('syncstatus');
    oaStore.addLog('info', 'sync', arrow + '「' + label + '」完成：更新 ' + r.total + ' 个文件' + (r.changed && r.changed.length ? '（' + r.changed.slice(0, 5).join(', ') + (r.total > 5 ? ' …' : '') + '）' : ''));
    const st = await oaSsh.syncStatus();
    if (st && st.ok) { oaState.sync = st; oaCache.set('syncstatus', { ts: Date.now(), val: st }); }
    return { ok: true, mode: mode, key: key, label: label, total: r.total, changed: r.changed || [] };
  }
  oaStore.addLog('err', 'sync', arrow + '「' + label + '」失败：' + ((r && r.err) || '未知'));
  return { ok: false, mode: mode, key: key, label: label, err: (r && r.err) || '未知错误' };
  }

  // ↓↓↓ 以下语句从 main.js 原样搬出，改动请回原注释核对语义
  ipcMain.handle('oa:status', (e, force) => getOaStatus(!!force));
  ipcMain.handle('oa:logs', (e, limit) => oaStore.getLogs(limit));
  ipcMain.handle('oa:logs:real', async (e, kinds, lines, force) => {
    if (!oaSsh.isReady()) return { ok: false, err: '未连接服务器', demo: true, rows: oaStore.getLogs(Number(lines) || 12) };
    const key = 'logs:' + String(kinds) + ':' + String(lines || 12);
    try {
      const r = await cachedOa(key, OA_TTL.logs, () => oaSsh.fetchLogs(kinds, lines), !!force);
      if (r && r.ok) {
        oaState.logs = { ts: Date.now(), sources: r.sources || {} };
        return { ok: true, sources: r.sources || {}, ts: Date.now() };
      }
      return { ok: false, err: (r && r.err) || '日志抓取失败', demo: true, rows: oaStore.getLogs(Number(lines) || 12) };
    } catch (ex) {
      return { ok: false, err: String((ex && ex.message) || ex), demo: true, rows: oaStore.getLogs(Number(lines) || 12) };
    }
  });
  ipcMain.handle('oa:files', async (e, remotePath, force) => {
    const base = remotePath || oaStore.getConfig('oa.path.code') || '/opt/langchen_oa';
    if (oaSsh.isReady()) {
      try {
        const r = await cachedOa('files:' + base, OA_TTL.files, () => oaSsh.listDir(base), !!force);
        if (r && r.ok) return { ok: true, base: base, rows: r.entries || [], real: true };
      } catch (ex) { warnOnce("main", ex) }
      return { ok: false, err: '列表获取失败', base: base, rows: oaStore.getFiles(base).rows, real: false };
    }
    const f = oaStore.getFiles(base);
    return { ok: true, base: f.base, rows: f.rows, real: false };
  });
  ipcMain.handle('oa:files:local', async (e, localPath, opts) => {
    const base = localPath || oaStore.getConfig('oa.path.local') || '<资料库>';
    const showIgnored = !!(opts && opts.showIgnored);
    try {
      // 1) 读目录（异步）
      const ents = await fs.promises.readdir(base, { withFileTypes: true });
      // 2) 问一次 git：哪些条目被忽略（目录带尾斜杠问，否则 `xxx/` 这类规则匹配不上）
      const ignored = await gitIgnoredNames(base, ents.map((en) => en.name + (en.isDirectory() ? '/' : '')));
      // 3) 并行 stat：不再阻塞主进程（原来用 readdirSync/statSync，大目录会卡住整个界面）
      const rows = await Promise.all(ents.map(async (en) => {
        let isDir = en.isDirectory(), size = 0, mtime = 0;
        try {
          const st = await fs.promises.stat(path.join(base, en.name));
          isDir = st.isDirectory(); size = isDir ? 0 : st.size; mtime = Math.floor(st.mtimeMs / 1000);
        } catch (err) { warnOnce("main", err) }
        return { name: en.name, isDir: isDir, size: size, mtime: mtime };
      }));
      rows.sort((a, b) => (b.isDir - a.isDir) || a.name.localeCompare(b.name, 'zh'));
      // 4) 分「藏起来」与「显示」：`.git` 目录本身也不用给人看（始终归到"可隐藏"这一类）
      const isNoise = (r) => ignored.has(r.name) || r.name === '.git';
      const hidden = rows.filter(isNoise).length;
      let shown = rows;
      if (showIgnored) {
        // 点开开关时照样显示，但打标记 ⇒ 面板把这一行画淡，一眼分出"这是被忽略的"
        rows.forEach((r) => { if (ignored.has(r.name)) r.ign = true; });
      } else {
        shown = rows.filter((r) => !isNoise(r));
      }
      return { ok: true, base: base, rows: shown, ignored: hidden, showIgnored: showIgnored };
    } catch (ex) {
      return { ok: false, err: '无法读取目录: ' + base, base: base, rows: [] };
    }
  });
  ipcMain.handle('oa:paths', () => {
    const mp = scenarioMeta().paths || {};
    return {
      localRoot: mp.local || oaStore.getConfig('oa.path.local') || '<资料库>',
      code: mp.code || oaStore.getConfig('oa.path.code') || '/opt/langchen_oa',
      www: mp.www || oaStore.getConfig('oa.path.www') || '/var/www',
      backups: mp.backups || oaStore.getConfig('oa.path.backups') || '/opt/langchen_oa_backups',
      mappings: oaSsh.getMappings()
    };
  });
  ipcMain.handle('oa:set-scenario', (e, sid) => applyOaScenario(sid));
  ipcMain.on('oa:dragstart', (event, filePath) => {
    // ★ 任何一步异常都不能外抛，否则主进程崩溃 = 整个工作台退出
    try {
      const fp = String(filePath || '');
      if (!fp || !fs.existsSync(fp)) return;
      // 图标必须是非空 NativeImage；空图会让 startDrag 直接抛异常
      let icon = null;
      try {
        const img = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
        if (img && !img.isEmpty()) icon = img.resize({ width: 64 });
      } catch (e) { icon = null; }
      const payload = { file: fp };
      if (icon && !icon.isEmpty()) payload.icon = icon;
      event.sender.startDrag(payload);
    } catch (ex) {
      try { console.error('[oa:dragstart] 已忽略错误：', ex && ex.message); } catch (e2) { warnOnce("main", e2) }
    }
  });
  ipcMain.handle('oa:image', async (e, p) => {
    try {
      const fp = String(p || '');
      if (!fp || !fs.existsSync(fp)) return { ok: false, err: '文件不存在' };
      const st = fs.statSync(fp);
      if (st.size > 12 * 1024 * 1024) return { ok: false, err: '图片过大（>12MB）' };
      const ext = path.extname(fp).slice(1).toLowerCase();
      const mime = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif'
        : ext === 'webp' ? 'image/webp' : ext === 'bmp' ? 'image/bmp' : 'image/jpeg';
      const b64 = fs.readFileSync(fp).toString('base64');
      return { ok: true, dataUrl: 'data:' + mime + ';base64,' + b64, name: path.basename(fp) };
    } catch (ex) { return { ok: false, err: String((ex && ex.message) || ex) }; }
  });
  ipcMain.handle('oa:openFolder', async (e, dir) => {
    try {
      const d = String(dir || '');
      if (!d || !fs.existsSync(d)) return { ok: false, err: '目录不存在: ' + d };
      const r = await shell.openPath(d);
      return r ? { ok: false, err: r } : { ok: true };
    } catch (ex) { return { ok: false, err: String((ex && ex.message) || ex) }; }
  });
  ipcMain.handle('oa:openPath', async (e, p) => {
    try {
      const t = String(p || '');
      if (!t) return { ok: false, err: 'empty' };
      if (/^https?:\/\//i.test(t)) { shell.openExternal(t); return { ok: true }; }
      if (!fs.existsSync(t)) return { ok: false, err: '文件不存在: ' + t };
      const r = await shell.openPath(t);
      return r ? { ok: false, err: r } : { ok: true };
    } catch (ex) { return { ok: false, err: String((ex && ex.message) || ex) }; }
  });
  ipcMain.handle('oa:upload', async (e, localPath, remoteDir) => oaSsh.putFile(localPath, remoteDir));
  ipcMain.handle('oa:download', async (e, remotePath, localDir) => oaSsh.getFile(remotePath, localDir));
  ipcMain.handle('oa:sync:status', async (e, force) => {
    try {
      const r = await cachedOa('syncstatus', OA_TTL.sync, () => oaSsh.syncStatus(), !!force);
      if (r && r.ok) oaState.sync = r;
      return r;
    } catch (ex) {
      return { ok: false, err: String((ex && ex.message) || ex) };
    }
  });
  ipcMain.handle('oa:sync:push', (e, key, via) => {
    // via='ai' 表示由 AI 助手触发：受 AI 同步权限约束；用户手动点击按钮不受限
    if (via === 'ai' && !getAiPermissions().sync) return { ok: false, err: 'AI 同步权限已关闭（请在 AI 助手面板的权限开关里开启）' };
    return runSyncTransfer('push', key);
  });
  ipcMain.handle('oa:sync:pull', (e, key, via) => {
    if (via === 'ai' && !getAiPermissions().sync) return { ok: false, err: 'AI 同步权限已关闭（请在 AI 助手面板的权限开关里开启）' };
    return runSyncTransfer('pull', key);
  });
  ipcMain.handle('oa:web:list', () => oaStore.listWebSites());
  ipcMain.handle('oa:urls', () => oaUrls());
  ipcMain.handle('oa:web:check', (e, urls, force) => cachedOa('webcheck', OA_TTL.web, () => webCheck(urls), !!force));
  ipcMain.handle('oa:open', (e, url) => {
    try { shell.openExternal(String(url)); return { ok: true }; }
    catch (ex) { return { ok: false, err: String((ex && ex.message) || ex) }; }
  });
  ipcMain.handle('oa:appWindow', (e, which) => {
    try {
      const app = PREVIEW_APPS[String(which)];
      if (!app) return { ok: false, err: '未知的预览端：' + which };
      const exe = findBrowser();
      if (!exe) return { ok: false, err: '没找到 Edge / Chrome，请先装一个浏览器' };
      startPreviewServer();   // 包装页服务：窗口内容走本地页（含 📌 置顶按钮）
      const prof = path.join(PREVIEW_ROOT, 'data', String(which));
      try { if (!fs.existsSync(prof)) fs.mkdirSync(prof, { recursive: true }); } catch (ex) { warnOnce("main", ex) }
      const args = [
        '--app=http://127.0.0.1:' + PREVIEW_PORT + '/' + String(which),
        '--window-size=400,830',
        '--window-position=' + app.x + ',' + app.y,
        '--user-data-dir=' + prof,
        '--no-first-run', '--no-default-browser-check',
        '--disable-features=Translate,msEdgeSidebarV2,msEdgeBingSidebar',
        '--hide-crash-restore-bubble', '--disable-sync'
      ];
      const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      // ★ 2026-09-23 记住 pid：置顶开关要用它找窗口
      PREVIEW_PIDS[which] = child.pid;
      // 重新打开 = 新窗口：置顶状态还原成"没置顶"，由包装页按钮重新决定
      PREVIEW_PINNED[which] = false;
      return { ok: true, name: app.name, url: app.url, exe: path.basename(exe), pid: child.pid };
    } catch (ex) {
      return { ok: false, err: String((ex && ex.message) || ex) };
    }
  });
  ipcMain.handle('oa:appWindow:pin', (e, which, on) => doPinPreview(which, !!on));
  ipcMain.handle('oa:appWindow:pinState', (e, which) => ({ ok: true, pinned: !!PREVIEW_PINNED[String(which)], pid: PREVIEW_PIDS[String(which)] || 0 }));
  ipcMain.handle('oa:ai:perms', () => getAiPermissions());
  ipcMain.handle('oa:ai:perms:set', (e, p) => saveAiPermissions(p || {}));
  ipcMain.handle('oa:code:read', (e, rel) => {
    if (!getAiPermissions().read) return { ok: false, err: 'AI 读取代码权限已关闭（请在 AI 助手面板的权限开关里开启）' };
    const full = resolveOaCodePath(rel);
    if (!full) return { ok: false, err: '路径不允许：仅可读写 backend/ 与 web/ 源码，禁止 .env' };
    try {
      const content = fs.readFileSync(full, 'utf8');
      return { ok: true, rel: String(rel), path: full, lines: content.split('\n').length, content };
    } catch (ex) {
      return { ok: false, err: '读取失败：' + String((ex && ex.message) || ex) };
    }
  });
  ipcMain.handle('oa:code:write', (e, rel, content) => {
    if (!getAiPermissions().write) return { ok: false, err: 'AI 修改代码权限已关闭（请在 AI 助手面板的权限开关里开启）' };
    const full = resolveOaCodePath(rel);
    if (!full) return { ok: false, err: '路径不允许：仅可读写 backend/ 与 web/ 源码，禁止 .env' };
    const body = String(content == null ? '' : content);
    const newLines = body.split('\n').length;
    try {
      let backupRel = null;
      if (fs.existsSync(full)) {
        const orig = fs.readFileSync(full, 'utf8');
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const safeName = String(rel).replace(/[\\/]+/g, '__');
        backupRel = ts + '__' + safeName;
        fs.mkdirSync(OA_CODE_BACKUP_DIR, { recursive: true });
        fs.writeFileSync(path.join(OA_CODE_BACKUP_DIR, backupRel), orig, 'utf8');
      }
      fs.writeFileSync(full, body, 'utf8');
      oaStore.addLog('info', 'code', 'AI 修改文件 ' + rel + '（新 ' + newLines + ' 行）' + (backupRel ? '，已备份' : '（新建）'));
      return { ok: true, rel: String(rel), path: full, lines: newLines, backup: backupRel };
    } catch (ex) {
      return { ok: false, err: '写入失败：' + String((ex && ex.message) || ex) };
    }
  });
  ipcMain.handle('oa:backups', (e, limit) => oaStore.listBackups(limit));
  ipcMain.handle('oa:action:list', () => oaStore.listActions());
  ipcMain.handle('oa:action:run', (e, id) => runOaAction(id));
  ipcMain.handle('oa:shell:exec', (e, cmd) => runOaShell(cmd));
  ipcMain.handle('oa:shell:history', (e, limit) => oaStore.getShellHistory(limit));
  ipcMain.handle('oa:agent:dequeue', () => {
    const lines = agentReadLines(AGENT_INBOX);
    if (!lines.length) return null;
    const first = lines[0];
    agentWriteLines(AGENT_INBOX, lines.slice(1)); // 取出即移除，防重复执行
    return { seq: String(first.seq || ''), cmd: String(first.cmd || '') };
  });
  ipcMain.handle('oa:agent:ack', (e, r) => {
    if (!r || !r.seq) return false;
    const arr = agentReadLines(AGENT_OUTBOX);
    arr.push({ seq: String(r.seq), ok: !!r.ok, out: String(r.out || ''), err: String(r.err || ''), ts: Date.now() });
    agentWriteLines(AGENT_OUTBOX, arr);
    return true;
  });
  ipcMain.handle('oa:config:get', (e, key) => oaStore.getConfig(key));
  ipcMain.handle('oa:config:set', (e, key, value) => oaStore.setConfig(key, value));
  ipcMain.handle('oa:ssh:status', () => {
    const cfg = oaSsh.getConfig();
    return {
      ready: oaSsh.isReady(),
      connected: oaSsh.isReady(),
      host: cfg.host,
      user: cfg.user,
      port: cfg.port,
      auth: cfg.auth,
      passwordSet: cfg.passwordSet,
      passwordEnv: cfg.envSource,
      lastError: oaStatusError
    };
  });

  // 切场景时 main.js 要作废 OA 采集缓存（不同公司数据不能混）
  return { invalidate: invalidateOaCache };
};
