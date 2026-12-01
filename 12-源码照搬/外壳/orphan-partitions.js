// orphan-partitions.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 18）
//
// 孤儿 harness 分区回收：AI 面板的分区名是 `harness-panel-<面板id>-<会话id后8位>`，
// 换一次会话就多一个分区、旧的不回收 ⇒ Chromium 每次启动都要把几十个 LevelDB 打开一遍，启动越来越慢。
//
// 只回收「名字能算出来、且当前没有任何场景在用」的 harness-panel-*：
//   ① 有效集合从 scenarios\*.json 现算（面板 id + 会话后 8 位，与 renderer 的 panelPartition 同一套规则）；
//   ② 额外保留最近 3 天动过的（用户可能在引擎里临时切过会话，json 还没落盘）；
//   ③ webai-* / embed-* / harness / harness-solo-* 一律不碰（登录态与分离窗口）。
//
// ⛔ 不要改成「整个 sessions 目录轮转」：sessions 是 Electron 的 sessionData，
//   里面有 Cookies / Local Storage / 各网页面板登录态，整目录清掉 = 所有网页面板重新登录。
// ⛔ 删除不进回收站（这些是缓存不是用户文件），失败不阻塞、只记日志（另一个实例开着会 EBUSY）。
//
// ⚠ SESSION_DATA_DIR 被 main.js 的 app.setPath('sessionData', ...) 使用，所以必须导出。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const PROFILE_DIR = ctx.PROFILE_DIR;
  const SCENARIOS_DIR = ctx.SCENARIOS_DIR;

  // ---- 孤儿 harness 分区回收（2026-12-01 · 性能体检 P0-2 的正确修法）----
  // 现场：`<PROFILE_DIR>\sessions\Partitions` 下 86 个分区、每个约 1.2 MB；总量 3216 文件 / 120 MB，
  //   其中登录态（webai-doubao / kimi / chatglm / tongyi / embed-sr-site-bl / webai-snowluma / harness）
  //   只占约 22 MB，**其余全是历史残留**。
  // 为什么会留：AI 面板的分区名是 `harness-panel-<面板id>-<会话id后8位>`
  //   （规则见 renderer\renderers.js 的 panelPartition）——**换一次会话就多一个分区，旧的不回收**。
  //   换绑/新建会话几次之后，Partitions 里就躺着一堆再也不会被打开的分区，
  //   而 Chromium 每次启动都要把这些分区的 LevelDB 打开一遍 ⇒ 启动越来越慢，界面上完全看不见原因。
  // ⛔ 不要「整个 sessions 目录轮转」（2026-12-01 试过一次，已回退）：sessions 是 Electron 的 sessionData，
  //   里面还有 Cookies / Local Storage / 各网页面板的登录态（webai-* / embed-*）。整目录清掉 =
  //   所有网页面板都要重新登录 —— 那是功能事故，不是优化。
  // 这里的做法：只回收「名字能算出来、且当前没有任何场景在用」的 `harness-panel-*`：
  //   1) 有效集合从 scenarios\*.json 现算（面板 id + 会话后 8 位，与前端同一套规则）；
  //   2) 额外保留最近 3 天动过的（用户可能在引擎里临时切过会话，json 还没落盘）；
  //   3) `webai-*` / `embed-*` / `harness` / `harness-solo-*` 一律不碰（登录态与分离窗口）。
  // 执行时机：窗口出来之后延时跑（PRUNE_DELAY_MS），不与启动抢磁盘 IO；全程异步，不卡主进程。
  // 删除不进回收站 —— 这些是缓存目录，不是用户文件。失败不阻塞、只记日志（另一个实例开着会 EBUSY）。
  const SESSION_DATA_DIR = path.join(PROFILE_DIR, 'sessions');
  const PARTITIONS_DIR = path.join(SESSION_DATA_DIR, 'Partitions');
  const PRUNE_KEEP_DAYS = 3;        // 最近这么多天动过的分区不删
  const PRUNE_DELAY_MS = 8000;      // 窗口可见后再等这么久才动手

  // 与 renderer\renderers.js 的 panelPartition 同源：面板 id（非法字符换 _）+ 会话 id 去非字母数字后 8 位
  function panelKeyOf(panel) {
    const key = String((panel && panel.id) || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const sid = String((panel && panel.sessionId) || '').replace(/[^a-zA-Z0-9]/g, '');
    if (!key || !sid) return '';
    return key + '-' + sid.slice(-8);
  }

  function validPanelKeys() {
    const set = new Set();
    let names = [];
    try { names = fs.readdirSync(SCENARIOS_DIR); } catch (e) { warnOnce('prune-scen', e); return set; }
    for (const n of names) {
      if (!/\.json$/i.test(n)) continue;
      let j = null;
      try { j = JSON.parse(fs.readFileSync(path.join(SCENARIOS_DIR, n), 'utf8')); } catch (e) { warnOnce('prune-json', e); continue; }
      const panels = Array.isArray(j && j.panels) ? j.panels : [];
      for (const p of panels) {
        const k = panelKeyOf(p);
        if (k) set.add(k);
      }
    }
    return set;
  }

  // 单个分区的体积（异步：不动主进程事件循环；与上面的 dirSizeAsync 分开命名，别撞）
  async function partitionSizeAsync(dir) {
    let bytes = 0;
    const stack = [dir];
    while (stack.length) {
      const cur = stack.pop();
      let ents = [];
      try { ents = await fs.promises.readdir(cur, { withFileTypes: true }); } catch (e) { warnOnce('prune-scan', e); continue; }
      for (const ent of ents) {
        const p = path.join(cur, ent.name);
        if (ent.isDirectory()) { stack.push(p); continue; }
        try { const st = await fs.promises.stat(p); bytes += st.size; } catch (e) { warnOnce('prune-scan-file', e); }
      }
    }
    return bytes;
  }

  async function pruneOrphanPartitions() {
    const out = { ran: false, removed: 0, freedMB: 0, reason: '' };
    try {
      if (!fs.existsSync(PARTITIONS_DIR)) return out;      // 首次启动 / 还没有任何分区
      out.ran = true;
      const valid = validPanelKeys();
      const cutoff = Date.now() - PRUNE_KEEP_DAYS * 86400000;
      let ents = [];
      try { ents = await fs.promises.readdir(PARTITIONS_DIR, { withFileTypes: true }); } catch (e) { out.reason = String((e && e.message) || e); return out; }
      for (const ent of ents) {
        if (!ent.isDirectory()) continue;
        const name = ent.name;
        if (name.indexOf('harness-panel-') !== 0) continue;  // 登录态分区 / 分离窗口分区一律不动
        const rest = name.slice('harness-panel-'.length);
        const cut = rest.lastIndexOf('-');
        if (cut <= 0) continue;                              // 名字不像 panelPartition 产出的，别猜
        const key = rest.slice(0, cut) + '-' + rest.slice(cut + 1);
        if (valid.has(key)) continue;                        // 当前场景正在用的面板
        const dir = path.join(PARTITIONS_DIR, name);
        try {
          const st = await fs.promises.stat(dir);
          if (st.mtimeMs > cutoff) continue;                  // 最近动过：先留着
        } catch (e) { warnOnce('prune-stat', e); continue; }
        const bytes = await partitionSizeAsync(dir);
        try {
          await fs.promises.rm(dir, { recursive: true, force: true });
          out.removed++;
          out.freedMB += bytes / 1048576;
        } catch (e) { warnOnce('prune-rm', e); }
      }
      out.freedMB = Math.round(out.freedMB);
      return out;
    } catch (e) {
      out.reason = String((e && e.message) || e);
      return out;
    }
  }

  return {
    SESSION_DATA_DIR: SESSION_DATA_DIR,
    PARTITIONS_DIR: PARTITIONS_DIR,
    PRUNE_KEEP_DAYS: PRUNE_KEEP_DAYS,
    PRUNE_DELAY_MS: PRUNE_DELAY_MS,
    panelKeyOf: panelKeyOf,
    validPanelKeys: validPanelKeys,
    partitionSizeAsync: partitionSizeAsync,
    pruneOrphanPartitions: pruneOrphanPartitions,
  };
};