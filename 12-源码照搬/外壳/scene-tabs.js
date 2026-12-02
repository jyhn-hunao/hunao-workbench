// scene-tabs.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 41）
//
// 场景标签的拖拽顺序：主进程是**唯一权威**。
// 为什么不让渲染层自己 localStorage：① 顺序要跨窗口一致（主窗口 / 独立场景窗口 / 将来任何消费方）；
//   ② file:// 下的 localStorage 可能被清掉或与分区绑定。
// 渲染层只负责「拖完把新顺序报上来」，读一律读这里。
//
// ⚠ 写入要三件事：去空、去重、上限 200 —— 坏数据也写不爆文件。
// ⚠ 应用顺序时：已删的场景自动丢、新场景按 json 自然序追加在后面、标了 first 的固定在最前。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const SCENE_ORDER_FILE = ctx.SCENE_ORDER_FILE;

  // ---- 场景标签顺序：读 / 写 / 应用（见 SCENE_ORDER_FILE 处的说明）----
  function readSceneTabOrder() {
    try {
      const j = JSON.parse(fs.readFileSync(SCENE_ORDER_FILE, 'utf8'));
      if (j && Array.isArray(j.ids)) return j.ids.filter((x) => typeof x === 'string' && x);
    } catch (e) { warnOnce("main", e) }
    return [];
  }
  function saveSceneTabOrder(ids) {
    const clean = [];
    for (const raw of (Array.isArray(ids) ? ids : [])) {
      if (typeof raw !== 'string') continue;
      const id = raw.trim();
      if (!id || clean.indexOf(id) >= 0) continue;   // 去空、去重
      clean.push(id);
      if (clean.length >= 200) break;                // 上限：坏数据也写不爆文件
    }
    try {
      fs.mkdirSync(path.dirname(SCENE_ORDER_FILE), { recursive: true });
      fs.writeFileSync(SCENE_ORDER_FILE, JSON.stringify({
        version: 1, savedAt: new Date().toISOString(), ids: clean
      }, null, 2));
    } catch (e) { log('[tabs] 保存场景标签顺序失败: ' + ((e && e.message) || e)); }
    return clean;
  }
  /** 按存下来的顺序排：已删掉的场景自动丢、新场景按 json 自然序追加在后面；标了 first 的场景固定在最前。 */
  function applySceneTabOrder(list) {
    const saved = readSceneTabOrder();
    if (!saved.length) return list;
    const byId = {};
    list.forEach((s) => { byId[s.id] = s; });
    const ordered = saved.map((id) => byId[id]).filter(Boolean)
      .concat(list.filter((s) => saved.indexOf(s.id) < 0));
    return ordered.filter((s) => s.first).concat(ordered.filter((s) => !s.first));
  }

  return {
    readSceneTabOrder: readSceneTabOrder,
    saveSceneTabOrder: saveSceneTabOrder,
    applySceneTabOrder: applySceneTabOrder
  };
};