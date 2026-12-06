// cache-hint.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 38）
//
// 数据目录太大了就提示一句（**只提示，不自动删**）。
//   · 阈值与 selfcheck.mjs 同源（现在读自动维护的 cacheClean.thresholdMb，默认 800 MB）；
//   · 7 天内只提示一次（data\cache-hint.json 记时间戳）——刚清过别反复弹，也别每次开机刷一条；
//   · 走 fs.promises 异步遍历：一万个文件也别把主进程事件循环卡住（卡住 = 界面假死）。
//
// ⛔ 壳运行中绝不硬删：会让面板白屏 / 分区损坏。要清就退壳后跑 clear-cache.mjs --apply。
// ⚠ autoMaint 是后置 const（本段在它之前），必须走 getter —— 按值传会 TDZ。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const broadcast = ctx.broadcast;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;
  const readJsonSafe = ctx.readJsonSafe;
  const writeJsonSafe = ctx.writeJsonSafe;
  const getAutoMaint = ctx.getAutoMaint;

  // ---- 2026-11-14 · 缓存体积巡检（只提示，不自动删）----
  // 与 selfcheck.mjs 的阈值同源：外壳\data 超过 800 MB 就该清；清理必须退壳后跑 `clear-cache.mjs --apply`
  //   （在壳运行中硬删会让面板白屏 / 分区损坏）。
  // 7 天内只提示一次（data\cache-hint.json 记时间戳）——刚清过就别反复弹，也避免每次开机都刷一条。
  const CACHE_HINT_MB = 800;
  const CACHE_HINT_DAYS = 7;
  const CACHE_HINT_FILE = path.join(SHELL_DATA_DIR, 'cache-hint.json');
  // 「每进程只排一次」的闸只有 startServer 用 ⇒ 状态跟着搬进 engine-lifecycle.js（2026-12-02）

  // 异步走目录（10k 文件也别用同步 API 把主进程事件循环卡住）
  async function dirSizeAsync(root) {
    let total = 0;
    const stack = [root];
    while (stack.length) {
      const cur = stack.pop();
      let entries = [];
      try { entries = await fs.promises.readdir(cur, { withFileTypes: true }); } catch (e) { warnOnce("cache-hint", e); continue; }
      const files = [];
      for (const ent of entries) {
        const p = path.join(cur, ent.name);
        if (ent.isDirectory()) stack.push(p);
        else if (ent.isFile()) files.push(p);
      }
      for (const f of files) {
        try { const st = await fs.promises.stat(f); total += st.size; } catch (e) { warnOnce("cache-hint", e); /* 单文件读不到不影响总体（同位置只记一次） */ }
      }
    }
    return total;
  }

  async function maybeHintCacheSize() {
    try {
      const threshold = getAutoMaint().autoMaintConfig().cacheClean.thresholdMb;
      const mb = Math.round((await dirSizeAsync(SHELL_DATA_DIR)) / (1024 * 1024));
      if (mb < threshold) {
        // 2026-12-03 修：体积已经降下来了（清过缓存），就把旧的大体积记录归零。
        //   原来这里直接 return，cache-hint.json 永远停在清理前的大数字（本机实测 1649 MB / 实际 76 MB），
        //   auto-maintenance 的「退出后清缓存」每退一次都按旧值再安排一次，日志也一直报假体积。
        const stale = readJsonSafe(CACHE_HINT_FILE, null);
        if (stale && typeof stale.mb === 'number' && stale.mb >= threshold) {
          writeJsonSafe(CACHE_HINT_FILE, { at: Date.now(), mb: mb });
          log('[cache] 体积已降到 ' + mb + ' MB（旧记录 ' + stale.mb + ' MB）⇒ 清掉待清标记，退出时不再重复清');
        }
        return;
      }
      const last = readJsonSafe(CACHE_HINT_FILE, {}) || {};
      if (typeof last.at === 'number' && Date.now() - last.at < CACHE_HINT_DAYS * 24 * 3600 * 1000) return;
      writeJsonSafe(CACHE_HINT_FILE, { at: Date.now(), mb: mb });
      log('[cache] 数据目录 ' + mb + ' MB（阈值 ' + threshold + ' MB）⇒ 建议退壳后跑 clear-cache.mjs --apply');
      broadcast('topbar:toast', {
        text: '数据目录已 ' + mb + ' MB（阈值 ' + threshold + ' MB）：退出工作台后跑 node 12-源码照搬\\外壳\\scripts\\clear-cache.mjs --apply 能回收大部分缓存',
        bad: false,
        ms: 12000,
      });
    } catch (e) { warnOnce("cache-hint", e); }
  }

  return { maybeHintCacheSize: maybeHintCacheSize, CACHE_HINT_MB: CACHE_HINT_MB, CACHE_HINT_FILE: CACHE_HINT_FILE };
};