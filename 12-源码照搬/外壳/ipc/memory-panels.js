// ipc/memory-panels.js —— 从 main.js 搬出（2026-12-01 · M2 第四刀 · 批 3）
//
// 记忆场景的三块抽屉（注入台账 / 代谢 / 待复核）形状一致：清洗参数 → 起工具进程 → 解析 JSON，
// 只读走 runToolAsync、写走 runToolSync（2026-12-04：读的那几个不再卡主进程），边界清楚、只依赖工具脚本。
// ⚠ 工具脚本路径不能用本文件的 __dirname：这里的 __dirname 是 外壳\ipc，原 main.js 的是 外壳。
//   所以经 ctx.shellDir 传装配层的 __dirname，再拼 ..\工具。
// 搬出的 7 个通道：
//   mem-inject:get
//   mem-decay:get / mem-decay:set / mem-decay:review
//   mem-review:list / mem-review:act / mem-review:open

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const path = ctx.path;
  const fs = ctx.fs;
  const shell = ctx.shell;
  const runToolSync = ctx.runToolSync;
  const runToolAsync = ctx.runToolAsync;
  const TOOLS = path.join(ctx.shellDir, '..', '工具');

  // 只读通道（注入台账 / 代谢报告 / 待复核列表）走异步起进程（2026-12-04）：
  // spawnSync 会卡住 Electron 主进程，抽屉滑入那几百毫秒里主进程一停，窗口合成也跟着停，
  // 动画就会"顿一下"。写操作仍同步：那是用户点了按钮的短动作，先拿稳结果再回。

  // ---- 记忆注入台账（2026-11-25）：每个会话面板注入没注入 / 此刻会注入哪些段（只读）----
  // 场景「记忆」的「注入台账」抽屉读这条；台账与 dry-run 预览都走 工具\memory-injection-ledger.mjs，
  // 界面不自己拼文本 —— 拼装真源在 插件\记忆回响\index.js 的 build，改口径只改那一处。
  // 只接受场景名 / 面板 id / 关键词三个短字符串（去掉换行、截长），其余参数写死。
  const MEM_INJECT_TOOL = path.join(TOOLS, 'memory-injection-ledger.mjs');
  ipcMain.handle('mem-inject:get', async (e, opt) => {
    const o = (opt && typeof opt === 'object') ? opt : {};
    const arg = (v, n) => String(v == null ? '' : v).replace(/[\r\n]/g, ' ').trim().slice(0, n);
    let args = ['台账', '--json'];
    if (o.preview && o.preview.scene) {
      args = ['预览', '--场景', arg(o.preview.scene, 80), '--json'];
      if (o.preview.panel) args.push('--面板', arg(o.preview.panel, 60));
      if (o.preview.query) args.push('--词', arg(o.preview.query, 200));
    }
    const r = await runToolAsync(MEM_INJECT_TOOL, args, 20000);
    if (!r.ok) return { ok: false, err: r.err };
    let data = null;
    try { data = JSON.parse(r.out); }
    catch (ex) {
      const tail = String(r.err || r.out || '').split(/\r?\n/).filter(Boolean).slice(-3).join(' / ');
      return { ok: false, err: '台账脚本输出不是 JSON' + (tail ? '：' + tail : '（退出码 ' + r.code + '）') };
    }
    return data;
  });

  // ---- 记忆代谢（2026-11-27）：会想起，也会遗忘 ----
  // 算法与状态归 外壳\memory-metabolism.js（FSRS-5 牢固度），面板只经 工具\memory-metabolism.mjs 读/写，不自己算 R。
  // 三个动作：get 报告（只读）/ set 参数（模式 · 冻结线 · 冷却 · 权重）/ review 记一次想起（可解冻）。
  const MEM_DECAY_TOOL = path.join(TOOLS, 'memory-metabolism.mjs');
  function memDecayData(r) {
    if (!r.ok) return { ok: false, err: r.err };
    let data = null;
    try { data = JSON.parse(r.out); }
    catch (ex) {
      const tail = String(r.err || r.out || '').split(/\r?\n/).filter(Boolean).slice(-3).join(' / ');
      return { ok: false, err: '记忆代谢脚本输出不是 JSON' + (tail ? '：' + tail : '（退出码 ' + r.code + '）') };
    }
    return data;
  }
  ipcMain.handle('mem-decay:get', async () => memDecayData(await runToolAsync(MEM_DECAY_TOOL, ['报告', '--json', '--条', '1000'], 20000)));
  ipcMain.handle('mem-decay:set', (e, patch) => {
    const p = (patch && typeof patch === 'object') ? patch : {};
    const args = ['设'];
    const modes = ['on', 'shadow', 'off'];
    if (p.mode != null) {
      const m = String(p.mode);
      if (!modes.includes(m)) return { ok: false, err: '模式只能是 on / shadow / off' };
      args.push('--模式', m);
    }
    const badNum = (v, name, min, max) => {
      if (v == null) return '';
      const n = Number(v);
      if (!isFinite(n) || n < min || n > max) return name + ' 要在 ' + min + ' ~ ' + max + ' 之间';
      return '';
    };
    const err = badNum(p.freezeBelow, '冻结线', 0.1, 0.95) || badNum(p.cooldownMin, '冷却', 0, 1440) || badNum(p.weight, '权重', 0, 2);
    if (err) return { ok: false, err: err };
    if (p.freezeBelow != null) args.push('--冻结线', String(Number(p.freezeBelow)));
    if (p.cooldownMin != null) args.push('--冷却', String(Number(p.cooldownMin)));
    if (p.weight != null) args.push('--权重', String(Number(p.weight)));
    if (args.length === 1) return { ok: false, err: '没有要改的参数' };
    args.push('--json');
    return memDecayData(runToolSync(MEM_DECAY_TOOL, args, 20000));
  });
  ipcMain.handle('mem-decay:review', (e, opt) => {
    const o = (opt && typeof opt === 'object') ? opt : {};
    const id = String(o.id == null ? '' : o.id).trim();
    if (!id.startsWith('mem:') || id.length > 500) return { ok: false, err: '条目 id 不对' };
    const rating = o.rating === 'hard' ? 'hard' : 'good';
    return memDecayData(runToolSync(MEM_DECAY_TOOL, ['复习', '--id', id, '--评分', rating, '--json'], 20000));
  });

  // ---- 记忆待复核（2026-11-26）：体检自动归档的条目在「记忆」场景「待复核」抽屉逐条确认 ----
  // 数据与写操作都走 工具\memory.mjs 待复核 列/确认/打开（单一真源），主进程只做 IPC 转发 + 打开文件。
  const MEM_TOOL = path.join(TOOLS, 'memory.mjs');

  // 列：聚合项目.json 里所有已接入项目的 memory/_待复核.md
  ipcMain.handle('mem-review:list', async () => {
    const r = await runToolAsync(MEM_TOOL, ['待复核', '列', '--json'], 20000);
    if (!r.ok) return r;
    let data = null;
    try { data = JSON.parse(r.out); } catch (ex) { data = null; }
    if (!data) return { ok: false, err: r.err || r.out || ('退出码 ' + r.code) };
    return { ok: true, ...data };
  });

  // 确认：--动作 keep（保持归档，从队列删行）| restore（移回原目录 + 修证据）
  ipcMain.handle('mem-review:act', (e, opt) => {
    const o = (opt && typeof opt === 'object') ? opt : {};
    const arg = (v, n) => String(v == null ? '' : v).replace(/[\r\n]/g, ' ').trim().slice(0, n);
    const root = arg(o.root, 400);
    const rel = arg(o.rel, 300);
    const act = o.act === 'restore' ? 'restore' : 'keep';
    if (!root || !rel) return { ok: false, err: '缺项目根或路径' };
    const r = runToolSync(MEM_TOOL, ['待复核', '确认', '--project', root, '--路径', rel, '--动作', act], 30000);
    if (!r.ok) return r;
    return { ok: r.code === 0, out: r.out, err: r.code === 0 ? '' : (r.err || r.out) };
  });

  // 打开：工具脚本打印归档文件路径，主进程 shell.openPath 用系统程序打开
  ipcMain.handle('mem-review:open', async (e, opt) => {
    const o = (opt && typeof opt === 'object') ? opt : {};
    const arg = (v, n) => String(v == null ? '' : v).replace(/[\r\n]/g, ' ').trim().slice(0, n);
    const root = arg(o.root, 400);
    const rel = arg(o.rel, 300);
    if (!root || !rel) return { ok: false, err: '缺项目根或路径' };
    const r = runToolSync(MEM_TOOL, ['待复核', '打开', '--project', root, '--路径', rel], 20000);
    if (!r.ok || r.code !== 0) return { ok: false, err: r.err || r.out || ('退出码 ' + r.code) };
    const file = String(r.out || '').trim();
    if (!file || !fs.existsSync(file)) return { ok: false, err: '找不到归档文件：' + rel };
    const err = await shell.openPath(file);
    return err ? { ok: false, err: err } : { ok: true };
  });
};
