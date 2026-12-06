// ipc/memory-entries.js —— 从 main.js 搬出（2026-12-01 · M2 第四刀 · 批 4）
//
// 「记忆条目」抽屉：纠错 / 软删 / 回收站 / 恢复，全部经 工具\scene-memory.mjs（单一真源），
// 主进程只做参数清洗 + 转发。读取类走 runToolAsync（不卡主进程），写操作走 runToolSync。
// ⛔ 面板不能传任意命令 / 任意路径：rel 只允许「类\文件名」一层。
// 搬出的 8 个通道：scenes / list / read / save / remove / trash / restore / purge
//
// ⚠ 本文件在 外壳\ipc，__dirname 不是 外壳 —— 工具路径经 ctx.shellDir 拼。
// ⚠ os 要自己 require：原 main.js 的顶层 const os 搬不过来。

const os = require('os');

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const path = ctx.path;
  const fs = ctx.fs;
  const log = ctx.log;
  const runToolSync = ctx.runToolSync;
  const runToolAsync = ctx.runToolAsync;
  const SCENE_MEM_TOOL = path.join(ctx.shellDir, '..', '工具', 'scene-memory.mjs');
  const MEM_TOOL = path.join(ctx.shellDir, '..', '工具', 'memory.mjs');

  // 读取类通道走异步起进程（2026-12-04）：spawnSync 会卡住 Electron 主进程，抽屉滑入时
  // 正好要读「场景清单 / 项目清单 / 条目」，主进程一停，窗口合成也跟着停（动画顿一下）。
  // 写操作仍走同步：那是用户明确点了按钮的短动作，先把结果拿稳再回。

  function memEntriesArg(v, n) {
    return String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim().slice(0, n);
  }

  function memEntriesParse(r) {
    if (!r.ok) return r;
    let data = null;
    try { data = JSON.parse(r.out); } catch (ex) { data = null; }
    if (!data) return { ok: false, err: r.err || r.out || ('退出码 ' + r.code) };
    return data;
  }

  /** 项目正文（项目·<名字>）走 memory.mjs，场景分条仍走 scene-memory.mjs；两边命令名对齐 */
  function toolOf(scene) { return /^项目·/.test(scene) ? MEM_TOOL : SCENE_MEM_TOOL; }

  ipcMain.handle('mem-entries:scenes', async () => {
    const base = memEntriesParse(await runToolAsync(SCENE_MEM_TOOL, ['场景清单', '--json'], 20000));
    if (!base.ok) return base;
    // 项目正文也进「记忆条目」：追加 项目·<名字>（2026-12-03）
    let extra = null;
    try { extra = memEntriesParse(await runToolAsync(MEM_TOOL, ['项目清单', '--json'], 20000)); } catch (ex) { extra = null; }
    const scenes = Array.isArray(base.scenes) ? base.scenes : [];
    if (extra && extra.ok && Array.isArray(extra.projects)) scenes.push.apply(scenes, extra.projects);
    return { ok: true, scenes };
  });
  ipcMain.handle('mem-entries:list', async (e, opt) => {
    const o = (opt && typeof opt === 'object') ? opt : {};
    const scene = memEntriesArg(o.scene, 60);
    if (!scene) return { ok: false, err: '缺场景' };
    return memEntriesParse(await runToolAsync(toolOf(scene), ['条目', '--场景', scene, '--json'], 20000));
  });

  ipcMain.handle('mem-entries:read', async (e, opt) => {
    const o = (opt && typeof opt === 'object') ? opt : {};
    const scene = memEntriesArg(o.scene, 60);
    const rel = memEntriesArg(o.rel, 300);
    if (!scene || !rel) return { ok: false, err: '缺场景或路径' };
    return memEntriesParse(await runToolAsync(toolOf(scene), ['读条目', '--场景', scene, '--路径', rel, '--json'], 20000));
  });

  ipcMain.handle('mem-entries:save', (e, opt) => {
    const o = (opt && typeof opt === 'object') ? opt : {};
    const scene = memEntriesArg(o.scene, 60);
    const rel = memEntriesArg(o.rel, 300);
    const title = memEntriesArg(o.title, 120);
    const body = String(o.body == null ? '' : o.body);
    const points = String(o.points == null ? '' : o.points).replace(/\r?\n/g, '|').replace(/\s*\|\s*/g, '|').trim();
    const confidence = memEntriesArg(o.confidence, 20);
    const expires = memEntriesArg(o.expires, 10);
    const evidence = memEntriesArg(o.evidence, 300);
    if (!scene || !rel) return { ok: false, err: '缺场景或路径' };
    if (!title && !body.trim() && !points && !confidence && !expires && !evidence) return { ok: false, err: '标题、正文、要点、性质、过期、出处至少要改一样' };
    const args = ['改', '--场景', scene, '--路径', rel];
    if (title) args.push('--标题', title);
    if (confidence) args.push('--性质', confidence);
    if (expires) args.push('--过期', expires);
    if (evidence) args.push('--证据', evidence);
    let tmp = '';
    if (body.trim()) {
      tmp = path.join(os.tmpdir(), 'mement-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) + '.md');
      fs.writeFileSync(tmp, body.slice(0, 200 * 1024), 'utf8');
      args.push('--正文', tmp);
    } else if (points) {
      args.push('--要点', points);
    }
    args.push('--json');
    const r = runToolSync(toolOf(scene), args, 30000);
    if (tmp && fs.existsSync(tmp)) { try { fs.unlinkSync(tmp); } catch (ex) { log('[mem-entries] 清理临时文件失败: ' + ((ex && ex.message) || ex)); } }
    return memEntriesParse(r);
  });

  ipcMain.handle('mem-entries:remove', (e, opt) => {
    const o = (opt && typeof opt === 'object') ? opt : {};
    const scene = memEntriesArg(o.scene, 60);
    const rel = memEntriesArg(o.rel, 300);
    const reason = memEntriesArg(o.reason, 200);
    if (!scene || !rel) return { ok: false, err: '缺场景或路径' };
    const args = ['软删', '--场景', scene, '--路径', rel];
    if (reason) args.push('--原因', reason);
    args.push('--json');
    return memEntriesParse(runToolSync(toolOf(scene), args, 20000));
  });

  ipcMain.handle('mem-entries:trash', async (e, opt) => {
    const o = (opt && typeof opt === 'object') ? opt : {};
    const scene = memEntriesArg(o.scene, 60);
    if (!scene) return { ok: false, err: '缺场景' };
    return memEntriesParse(await runToolAsync(toolOf(scene), ['回收站', '--场景', scene, '--json'], 20000));
  });

  ipcMain.handle('mem-entries:restore', (e, opt) => {
    const o = (opt && typeof opt === 'object') ? opt : {};
    const scene = memEntriesArg(o.scene, 60);
    const rel = memEntriesArg(o.rel, 300);
    if (!scene || !rel) return { ok: false, err: '缺场景或路径' };
    return memEntriesParse(runToolSync(toolOf(scene), ['恢复', '--场景', scene, '--路径', rel, '--json'], 20000));
  });

  ipcMain.handle('mem-entries:purge', (e, opt) => {
    const o = (opt && typeof opt === 'object') ? opt : {};
    const scene = memEntriesArg(o.scene, 60);
    if (!scene) return { ok: false, err: '缺场景' };
    return memEntriesParse(runToolSync(toolOf(scene), ['清空回收站', '--场景', scene, '--json'], 20000));
  });
};
