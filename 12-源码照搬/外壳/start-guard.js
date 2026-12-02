// start-guard.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 40）
//
// 「升级中途不小心关掉 ⇒ 自动回滚到上次正常」。
//   每次启动先落一枚「这次开过、还没正常退出」的哨（clean:false），正常退出改写成 clean:true；
//   下次启动若发现上次 clean:false（崩溃 / 被强关 / 升级中途关），60 秒后探一次引擎：
//     · 起来了 → 什么都不做；
//     · 没起来且有「正常点」→ 自动 engine-snapshot.mjs --restore --yes。
//
// ⛔ 只回「启动配置」，不碰源码 / 构建产物：源码坏了要走 git，这个工具做不到，也不该自动做。
// ⚠ 60 秒是有意的：引擎冷启动本来就可能慢，太早判死会误回滚，用户会看到「配置莫名其妙退回去了」。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const spawnSync = ctx.spawnSync;
  const __dirname = ctx.__dirname;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;
  const resolveNodeExe = ctx.resolveNodeExe;
  const app = ctx.app;
  const sleep = ctx.sleep;
  const probe = ctx.probe;
  const broadcast = ctx.broadcast;
  const TOPBAR_ROOT = ctx.TOPBAR_ROOT;
  const getAutoMaint = ctx.getAutoMaint;
  const getTopbarSvc = ctx.getTopbarSvc;

  // ===== 2026-10-24（宿主）：「升级中途不小心关闭 ⇒ 自动回滚到上次正常」 =====
  // 每次启动先落一枚"这次开过、还没正常退出"的哨（clean:false）；正常退出时改写成 clean:true。
  // 下次启动若发现上次 clean:false（崩溃 / 被强关 / 升级中途关掉），60 秒后探一次引擎：
  //   · 引擎起来了  → 什么都不做；
  //   · 引擎没起来 且 有"正常点" → 自动 engine-snapshot.mjs --restore --yes，并给界面推一条 toast。
  // ⛔ 只回「启动配置」，不碰源码/构建产物（源码坏了要走 git，这个工具做不到，也不该自动做）。
  const GUARD_FILE = path.join(SHELL_DATA_DIR, 'start-guard.json');
  function readGuard() { try { return JSON.parse(fs.readFileSync(GUARD_FILE, 'utf8')); } catch (e) { return null; } }
  function writeGuard(obj) { try { fs.writeFileSync(GUARD_FILE, JSON.stringify(obj, null, 2) + '\n', 'utf8'); } catch (e) { warnOnce("main", e) } }
  function engineLastGood() {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(SHELL_DATA_DIR, 'engine-good', 'meta.json'), 'utf8'));
      return (m && m.savedAt) ? m : null;
    } catch (e) { return null; }
  }
  async function guardCheckAfterBoot() {
    const prev = readGuard();
    writeGuard({ clean: false, at: Date.now(), pid: process.pid, appVersion: app.getVersion(), note: '开机登记' });
    if (!prev || prev.clean !== false) return;                 // 上次是正常退出
    if (!getAutoMaint().autoMaintConfig().rollback.enabled) { log('[guard] 自动回滚已关，跳过'); return; }
    const good = engineLastGood();
    log('[guard] 上次没正常退出（' + (prev.at ? new Date(prev.at).toLocaleString() : '?') + '）⇒ 60 秒后查引擎');
    await sleep(60000);
    let up = false;
    try { up = await probe(); } catch (e) { up = false; }
    if (up) { log('[guard] 引擎正常，不做回退'); writeGuard({ clean: false, at: Date.now(), pid: process.pid, note: '引擎正常' }); return; }
    if (!good) { log('[guard] 引擎没起来，但还没有"正常点"，无法自动回退'); return; }
    const tool = path.join(TOPBAR_ROOT, '工具', 'engine-snapshot.mjs');
    let ok = false;
    try {
      const r = getTopbarSvc().topbarRun(tool, ['--restore', '--yes'], 120000);
      ok = !!(r && r.ok);
      log('[guard] 自动回退引擎配置 ' + (ok ? '成功' : '失败') + '：' + String((r && r.out) || '').slice(0, 200));
    } catch (e) { log('[guard] 自动回退异常：' + ((e && e.message) || e)); }
    writeGuard({ clean: false, at: Date.now(), pid: process.pid, autoRolledBack: { at: Date.now(), ok, to: good.savedAt } });
    try {
      broadcast('topbar:toast', {
        text: ok ? ('上次没正常退出、引擎也没起来 ⇒ 已自动回到 ' + good.savedAt + ' 的配置，请重启一次工作台')
                 : '上次没正常退出、引擎也没起来，自动回退没成功 —— 看 server.log 或手动「引擎回退」',
        bad: !ok, ms: 20000
      });
    } catch (e2) { warnOnce("main", e2) }
  }

  return { readGuard: readGuard, writeGuard: writeGuard, guardCheckAfterBoot: guardCheckAfterBoot,
    GUARD_FILE: GUARD_FILE };
};