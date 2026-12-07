// ipc/social.js —— 由 工具\ipc-split.mjs 从 main.js 搬出（2026-11-27 · M2 第四刀）
//
// 只负责「把 IPC 通道接到 service 上」；service 实例、常量、日志一律经 ctx 进来，
// ⛔ 不 require('../main')（会循环），⛔ 不在这里 new 任何 service（退出清理要拿同一个对象）。
// 搬出的 49 个通道：social:flow social:reply-policy-get social:reply-policy-save qq-chat:status qq-chat:ensure qq-chat:add qq-chat:remove qq-chat:contacts qq-media:status qq-media:settings-save qq-media:tts-test qq-group:status qq-group:settings-get qq-group:settings-save qq-group:refresh archive:status archive:settings-get archive:settings-save archive:sync archive:chats archive:recent archive:search archive:quote archive:daily archive:memories archive:memory-add social:relation-get social:relation-save-person social:relation-reset-person social:relation-seed social:relation-patrol social:relation-preview social:view-get social:view-set bridge:snowluma-status bridge:snowluma-start bridge:snowluma-stop bridge:qq-autoload-status bridge:qq-autoload-set outbound:get outbound:set outbound:status outbound:audit outbound:assets-refresh outbound:qq-apply outbound:qq-restore outbound:selfcheck outbound:test outbound:open-dir

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain
  const path = ctx.path
  const fs = ctx.fs
  const shell = ctx.shell
  const DSH_HOME = ctx.DSH_HOME
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR
  const warnOnce = ctx.warnOnce
  const socialService = ctx.socialService
  const socialReplySvc = ctx.socialReplySvc
  const qqChatService = ctx.qqChatService
  const qqMediaService = ctx.qqMediaService
  const qqGroupService = ctx.qqGroupService
  const chatArchiveService = ctx.chatArchiveService
  const bridgeService = ctx.bridgeService
  const outGateService = ctx.outGateService
  const app = ctx.app
  const socialStateSvc = require('../social-state')   // 关系 + 情绪数据面（原先在 main.js 顶层 require）
  const stickerSvc = require('../sticker-service')    // 表情公共层（试发按 QQ → 微信挑通的，出口在 main.js 注入）

  // 关系与情绪：面板是唯一人工入口；所有写操作都落 外壳\data\，并同步镜像给 DSH 插件。
  // 出错返回 { ok:false, error }，不 throw；面板用顶栏 toast 报，不静默。
  function socialSafe(fn, args) {
    try {
      const out = fn(args || {});
      return out && typeof out.then === 'function' ? out : Promise.resolve(out);
    } catch (e) {
      return Promise.resolve({ ok: false, error: String((e && e.message) || e) });
    }
  }

  // ---- 社交消息流的视图偏好（2026-11-17）----
  // 只存两个值：时间范围（today/7/30/all）+ 归档游标（毫秒）。为什么放主进程 userData：
  //   localStorage 可能被清理软件连带清掉；这里丢了也只是回默认，不影响消息源（transcript 只读）。
  // 不引入 SQLite：消息缓存是进程内派生数据，重启重算一次即可，这点量级用不着数据库。
  const SOCIAL_RANGES = ['today', '7', '30', 'all'];
  // 2026-12-07（性能体检 P1-3）：视图偏好读盘改异步 + mtime 缓存；写用串行链，
  //   避免两次 set 同时读旧值、后写覆盖先写。
  const fsp = fs.promises;
  let socialViewCache = { mtimeMs: -1, val: null };
  let socialViewChain = Promise.resolve();
  function socialViewFile() { return path.join(app.getPath('userData'), 'social-view.json'); }
  async function readSocialView() {
    const def = { range: '7', archivedBefore: 0, exists: false };
    try {
      const st = await fsp.stat(socialViewFile());
      if (socialViewCache.val && socialViewCache.mtimeMs === st.mtimeMs) return Object.assign({}, socialViewCache.val);
      const o = JSON.parse(await fsp.readFile(socialViewFile(), 'utf8'));
      const val = {
        range: SOCIAL_RANGES.indexOf(o.range) >= 0 ? o.range : '7',
        archivedBefore: Number.isFinite(Number(o.archivedBefore)) ? Math.max(0, Number(o.archivedBefore)) : 0,
        exists: true
      };
      socialViewCache = { mtimeMs: st.mtimeMs, val: val };
      return Object.assign({}, val);
    } catch (e) {
      if (e && e.code !== 'ENOENT') warnOnce('main', e);   // 文件不存在是正常态（第一次跑）
      return def;
    }
  }
  function writeSocialView(patch) {
    const run = socialViewChain.then(async function () {
      const cur = await readSocialView();
      const p = patch || {};
      const next = {
        range: SOCIAL_RANGES.indexOf(p.range) >= 0 ? p.range : cur.range,
        archivedBefore: p.archivedBefore !== undefined && Number.isFinite(Number(p.archivedBefore))
          ? Math.max(0, Number(p.archivedBefore)) : cur.archivedBefore
      };
      try {
        const file = socialViewFile();
        await fsp.mkdir(path.dirname(file), { recursive: true });
        const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
        await fsp.writeFile(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
        try { await fsp.rename(tmp, file); }
        catch (e) {
          if (e && (e.code === 'EEXIST' || e.code === 'EPERM')) { await fsp.unlink(file).catch(function () {}); await fsp.rename(tmp, file); }
          else { await fsp.unlink(tmp).catch(function () {}); throw e; }
        }
        const st = await fsp.stat(file);
        socialViewCache = { mtimeMs: st.mtimeMs, val: Object.assign({}, next, { exists: true }) };
      } catch (e) { warnOnce('main', e); }
      return Object.assign({}, next, { exists: true });
    });
    socialViewChain = run.catch(function () {});
    return run;
  }

  // ↓↓↓ 以下语句从 main.js 原样搬出，改动请回原注释核对语义
  ipcMain.handle('social:flow', (e, args) => socialService.flow(args || {}));
  ipcMain.handle('social:reply-policy-get', () => socialReplySvc.settingsGet(DSH_HOME));
  ipcMain.handle('social:reply-policy-save', (e, patch) => socialReplySvc.settingsSave(patch || {}, DSH_HOME));
  ipcMain.handle('qq-chat:status', () => qqChatService.status());
  ipcMain.handle('qq-chat:ensure', () => qqChatService.ensureAll());
  ipcMain.handle('qq-chat:add', (e, args) => qqChatService.add(args || {}));
  ipcMain.handle('qq-chat:remove', (e, args) => qqChatService.remove(args || {}));
  ipcMain.handle('qq-chat:contacts', () => qqChatService.contacts());
  ipcMain.handle('qq-media:status', () => qqMediaService.status());
  ipcMain.handle('qq-media:settings-save', (e, patch) => qqMediaService.settingsSave(patch || {}));
  ipcMain.handle('qq-media:tts-test', (e, args) => qqMediaService.synthesizeVoice(String((args && args.text) || '').slice(0, 200)));
  ipcMain.handle('qq-group:status', () => qqGroupService.statusGet());
  ipcMain.handle('qq-group:settings-get', () => qqGroupService.settingsGet());
  ipcMain.handle('qq-group:settings-save', (e, patch) => qqGroupService.settingsSave(patch || {}));
  ipcMain.handle('qq-group:refresh', () => qqGroupService.refreshGroups());
  ipcMain.handle('archive:status', () => chatArchiveService.statusGet());
  ipcMain.handle('archive:settings-get', () => chatArchiveService.settingsGet());
  ipcMain.handle('archive:settings-save', (e, patch) => chatArchiveService.settingsSave(patch || {}));
  ipcMain.handle('archive:sync', () => chatArchiveService.syncOnce('manual'));
  ipcMain.handle('archive:chats', () => chatArchiveService.listChats());
  ipcMain.handle('archive:recent', (e, args) => chatArchiveService.recent(args || {}));
  ipcMain.handle('archive:search', (e, args) => chatArchiveService.search(args || {}));
  ipcMain.handle('archive:quote', (e, args) => chatArchiveService.quote(args || {}));
  ipcMain.handle('archive:daily', (e, args) => chatArchiveService.daily(args || {}));
  ipcMain.handle('archive:reply-status', (e, args) => chatArchiveService.replyStatus(args || {}));
  ipcMain.handle('archive:memories', (e, args) => chatArchiveService.memories(args || {}));
  ipcMain.handle('archive:memory-add', (e, args) => chatArchiveService.memoryAdd(args || {}));
  // 档案管理（2026-11-30）：导出 / 删除（先备份 + 记墓碑）/ 保留策略
  ipcMain.handle('archive:export', (e, args) => chatArchiveService.exportArchive(args || {}));
  ipcMain.handle('archive:range-preview', (e, args) => chatArchiveService.rangePreview(args || {}));
  ipcMain.handle('archive:delete', (e, args) => chatArchiveService.deleteArchive(args || {}));
  ipcMain.handle('archive:retention-preview', (e, args) => chatArchiveService.retentionPreview(args || {}));
  ipcMain.handle('archive:retention-apply', (e, args) => chatArchiveService.retentionApply(args || {}));
  ipcMain.handle('archive:deleted-ranges', (e, args) => chatArchiveService.deletedRanges(args || {}));
  ipcMain.handle('social:relation-get', () => socialSafe(() => socialStateSvc.inspect()));
  ipcMain.handle('social:relation-save-person', (e, args) => socialSafe(() => socialStateSvc.savePerson(args || {}), args));
  ipcMain.handle('social:relation-reset-person', (e, args) => socialSafe(() => socialStateSvc.resetPerson(args || {}), args));
  ipcMain.handle('social:relation-seed', (e, args) => socialSafe(() => socialStateSvc.seedFromArchive(args || {}), args));
  ipcMain.handle('social:relation-patrol', () => socialSafe(() => socialStateSvc.patrol()));
  ipcMain.handle('social:relation-preview', (e, args) => socialSafe(() => socialStateSvc.preview(args || {}), args));
  ipcMain.handle('social:view-get', () => readSocialView());
  ipcMain.handle('social:view-set', (e, patch) => writeSocialView(patch));
  ipcMain.handle('bridge:snowluma-status', () => bridgeService.status());
  ipcMain.handle('bridge:snowluma-start', () => bridgeService.start());
  ipcMain.handle('bridge:snowluma-stop', () => bridgeService.stop());
  ipcMain.handle('bridge:qq-autoload-status', () => bridgeService.qqAutoLoadStatus());
  ipcMain.handle('bridge:qq-autoload-set', (e, patch) => bridgeService.qqAutoLoadSet(patch));
  ipcMain.handle('bridge:qq-self-uin-sync', (e, uin) => bridgeService.qqSelfUinSync(uin));
  ipcMain.handle('bridge:set-webui-password', (e, pwd) => bridgeService.setWebuiPassword(pwd));
  ipcMain.handle('outbound:get', () => outGateService.getSettings());
  ipcMain.handle('outbound:set', (e, patch) => outGateService.saveSettings(patch || {}));
  ipcMain.handle('outbound:status', () => outGateService.status());
  ipcMain.handle('outbound:audit', (e, n) => ({ ok: true, rows: outGateService.auditTail(n) }));
  ipcMain.handle('outbound:assets-refresh', () => outGateService.refreshAssets());
  ipcMain.handle('outbound:qq-apply', () => outGateService.applyQqProxy());
  ipcMain.handle('outbound:qq-restore', () => outGateService.restoreQqProxy());
  ipcMain.handle('outbound:selfcheck', () => outGateService.selfCheck());
  ipcMain.handle('outbound:test', (e, args) => {
    const a = args || {};
    const r = outGateService.testText(String(a.text || ''), String(a.channel || 'qq'));
    return { ok: true, result: r };
  });
  ipcMain.handle('outbound:open-dir', async function () {
    const dir = path.join(SHELL_DATA_DIR, '安全闸门');
    try { await fsp.mkdir(dir, { recursive: true }); } catch (e) { warnOnce('outbound', e); }
    try { shell.openPath(dir); } catch (e) { warnOnce('outbound', e); }
    return { ok: true, dir: dir };
  });
  // 表情试发（2026-12-02）：不指定通道，按 QQ → 微信挑第一条通的；
  // 全不通时把每条的原因一起返回，界面能说清是哪条卡住。
  ipcMain.handle('sticker:send-any', function (e, args) {
    return stickerSvc.sendStickerAny(args || {});
  });
};
