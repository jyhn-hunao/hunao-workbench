// ipc/dispatch.js —— 由 工具\ipc-split.mjs 从 main.js 搬出（2026-11-27 · M2 第四刀）
//
// 只负责「把 IPC 通道接到 service 上」；service 实例、常量、日志一律经 ctx 进来，
// ⛔ 不 require('../main')（会循环），⛔ 不在这里 new 任何 service（退出清理要拿同一个对象）。
// 搬出的 11 个通道：dispatch:dog dispatch:dogFix dispatch:dogOpen dispatch:send dispatch:approvals dispatch:approve dispatch:drop dispatch:timers dispatch:timerToggle dispatch:tickets dispatch:ticketOpen

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain
  const { shell } = require('electron');
  const { spawn } = require('child_process');
  const fs = ctx.fs;
  const path = ctx.path;
  const DISPATCH_DIR = ctx.DISPATCH_DIR;
  const DISPATCH_STUCK_MIN = ctx.DISPATCH_STUCK_MIN;
  const DISPATCH_TOOL = ctx.DISPATCH_TOOL;
  const DOG_TOOL = ctx.DOG_TOOL;
  const DOG_WAIT_TOOL = ctx.DOG_WAIT_TOOL;
  const runToolSync = ctx.runToolSync;
  const sceneMainSession = ctx.sceneMainSession;
  const readJsonSafe = ctx.readJsonSafe;
  const writeJsonSafe = ctx.writeJsonSafe;
  const APPROVAL_FILE = ctx.APPROVAL_FILE;
  const PET_TOOL = ctx.PET_TOOL;
  const TIMER_DEFAULT = ctx.TIMER_DEFAULT;
  const TIMER_FILE = ctx.TIMER_FILE;
  const TIMER_STATE = ctx.TIMER_STATE;
  const timerSvc = ctx.timerSvc;
  const resolveNodeExe = ctx.resolveNodeExe;
  const SHELL_ROOT = ctx.SHELL_ROOT;
  const ticketSvc = ctx.ticketSvc;
  const ticketPolicySvc = ctx.ticketPolicySvc;
  // 2026-12-07（性能体检 P1-3）：派发面板的路径检查改异步，不再同步读盘。
  const fsp = fs.promises;
  async function pathExists(p) {
    try { await fsp.access(p); return true; } catch (e) { return false; }
  }
  // ↓↓↓ 以下语句从 main.js 原样搬出，改动请回原注释核对语义
  ipcMain.handle('dispatch:dog', () => {
    const r = runToolSync(DOG_TOOL, [
      '--json', '--all',
      '--warn', String(DISPATCH_STUCK_MIN),
      '--err', String(DISPATCH_STUCK_MIN * 2)
    ], 30000);
    if (!r.ok) return r;
    let data = null;
    try { data = JSON.parse(r.out); } catch (ex) { data = null; }
    if (!data) return { ok: false, err: r.err || r.out || ('退出码 ' + r.code) };
    return { ok: true, at: Math.floor(Date.now() / 1000), data: data };
  });
  ipcMain.handle('dispatch:dogFix', async (e, id) => {
    const key = String(id || '').trim();
    if (!key || !/^[\w-]+$/.test(key)) return { ok: false, err: '单号不合法' };
    const file = path.join(DISPATCH_DIR, key + '.json');
    if (!(await pathExists(file))) return { ok: false, err: '找不到派发单：' + key };
    const r = runToolSync(DOG_WAIT_TOOL, ['--ticket', file, '--once'], 120000);
    if (!r.ok) return r;
    if (/已回执/.test(r.out)) return { ok: true, msg: '已补投回执' };
    return { ok: false, err: (r.out || r.err || '').split('\n').filter(Boolean).slice(-1)[0] || '这一单还没跑完，暂时补不了' };
  });
  ipcMain.handle('dispatch:dogOpen', async (e, id) => {
    const key = String(id || '').trim();
    if (!key || !/^[\w-]+$/.test(key)) return { ok: false, err: '单号不合法' };
    const file = path.resolve(DISPATCH_DIR, key + '.json');
    if (!file.startsWith(path.resolve(DISPATCH_DIR) + path.sep) || !(await pathExists(file))) return { ok: false, err: '找不到派发单：' + key };
    const err = await shell.openPath(file);
    return err ? { ok: false, err: err } : { ok: true };
  });
  // ---- 工单表（2026-12-03 · Super-agent 适配 P0）：只读影子层 ----
  // 面板只读这一份；开单 / 持有 / 交接在 P1 才接界面，这里不提供写入口。
  ipcMain.handle('dispatch:tickets', () => {
    try {
      return {
        ok: true,
        tickets: ticketSvc.list({ includeClosed: true, limit: 200 }),
        summary: ticketSvc.summary(),
        policy: ticketPolicySvc.read()
      };
    } catch (ex) {
      return { ok: false, err: '工单读取失败：' + String((ex && ex.message) || ex) };
    }
  });
  ipcMain.handle('dispatch:ticketOpen', async (e, id) => {
    const key = String(id || '').trim();
    if (!key || !/^[\w-]+$/.test(key)) return { ok: false, err: '工单号不合法' };
    const file = path.resolve(ticketSvc.fileOf(key));
    if (!file.startsWith(path.resolve(ticketSvc.root) + path.sep) || !(await pathExists(file))) {
      return { ok: false, err: '找不到工单：' + key };
    }
    const err = await shell.openPath(file);
    return err ? { ok: false, err: err } : { ok: true };
  });
  // 2026-12-01：派发收窄成「程序开发内的跨项目并行」。
  //   · 对象只有一种：本场景另一条目录会话（UI 从 scene:sessions 取，按目录分组，排除自己）
  //   · from 必须是「用户此刻在看的那条会话」：UI 传 p.from（来自 __pinDiag.stored）。
  //     只在没传时才回退场景主会话 —— 其余 7 个场景共用一条，回退安全；code-dev 切过会话后
  //     场景 json 里的 sessionId 就不代表现状了，回退会把回执送到主会话。
  //   · 「按原话自动认场景」下线：8 个场景共用一条主会话，认出来也是派给自己。
  ipcMain.handle('dispatch:send', async function (e, payload) {
    const p = payload || {};
    const text = String(p.text || '').trim();
    const to = String(p.to || '').trim();
    if (!text) return { ok: false, err: '先写「要派的事」' };
    if (!to) return { ok: false, err: '先选一条派给谁（本场景的项目会话）' };
    if (!(await pathExists(DISPATCH_TOOL))) return { ok: false, err: '缺工具：' + DISPATCH_TOOL };
    const from = String(p.from || '').trim() || sceneMainSession(String(p.scene || 'pet'));
    if (!from) return { ok: false, err: '找不到派发方会话：这个场景没绑 AI 面板？' };
    if (from === to) return { ok: false, err: '目标就是派发方自己，不派发' };
    const args = [DISPATCH_TOOL];
    args.push('--to', to, text, '--from', from, '--no-watch');
    const r = runToolSync(DISPATCH_TOOL, args.slice(1), 60000);
    const m = String(r.out || '').match(/(\d{8}-\d{6}-[a-z0-9]+)/);
    return { ok: r.code === 0, ticket: m ? m[1] : '', from: from, to: to, out: r.out || '', err: r.err || '' };
  });
  ipcMain.handle('dispatch:approvals', () => {
    const list = readJsonSafe(APPROVAL_FILE, []);
    return { ok: true, list: (Array.isArray(list) ? list : []).filter((x) => x && x.state === 'pending') };
  });
  ipcMain.handle('dispatch:approve', (e, id) => {
    const key = String(id || '').trim();
    if (!key || !/^ap[\w-]+$/.test(key)) return { ok: false, err: '待批准号不合法' };
    const r = runToolSync(PET_TOOL, ['批准', key], 90000);
    if (!r.ok) return r;
    if (r.code === 0) return { ok: true, msg: r.out.split('\n').filter(Boolean).pop() || '已批准' };
    return { ok: false, err: r.err || r.out || ('退出码 ' + r.code) };
  });
  ipcMain.handle('dispatch:drop', (e, id) => {
    const key = String(id || '').trim();
    if (!key || !/^ap[\w-]+$/.test(key)) return { ok: false, err: '待批准号不合法' };
    const r = runToolSync(PET_TOOL, ['忽略', key], 20000);
    if (!r.ok) return r;
    return r.code === 0 ? { ok: true } : { ok: false, err: r.err || r.out || ('退出码 ' + r.code) };
  });
  // ---- 定时任务（2026-11-30 补齐增改删 / 立即执行 / 历史）----
  // 数据面在 cron-jobs.js：写前校验 + allowFields 自证 + .bak；这里只转 IPC，不自己拼文件。
  ipcMain.handle('dispatch:timers', () => {
    try { return timerSvc.list(); } catch (ex) { return { ok: false, err: '定时任务读取失败：' + String((ex && ex.message) || ex) }; }
  });
  ipcMain.handle('dispatch:timerSave', (e, req) => {
    try { return timerSvc.save(req || {}); } catch (ex) { return { ok: false, err: '保存失败：' + String((ex && ex.message) || ex) }; }
  });
  ipcMain.handle('dispatch:timerRemove', (e, id) => {
    try { return timerSvc.remove(id); } catch (ex) { return { ok: false, err: '删除失败：' + String((ex && ex.message) || ex) }; }
  });
  ipcMain.handle('dispatch:timerToggle', (e, id, on) => {
    try { return timerSvc.toggle(id, on); } catch (ex) { return { ok: false, err: '切换失败：' + String((ex && ex.message) || ex) }; }
  });
  ipcMain.handle('dispatch:timerHistory', (e, limit) => {
    try { return timerSvc.history(limit); } catch (ex) { return { ok: false, err: '历史读取失败：' + String((ex && ex.message) || ex) }; }
  });
  // 立即执行：照 timerTick 的方式起一次 pet.mjs 派，但**不写 定时-已跑.json**
  //   —— 手点一次不等于今天这格跑过，否则到点那一格会被补偿逻辑当成已完成而跳过。
  ipcMain.handle('dispatch:timerRun', async (e, id) => {
    const key = String(id || '').trim();
    if (!key) return { ok: false, err: '没有指定任务' };
    let t = null;
    try { t = (timerSvc.list().tasks || []).filter((x) => String(x.id) === key)[0]; } catch (ex) {
      return { ok: false, err: '读不到这条任务：' + String((ex && ex.message) || ex) };
    }
    if (!t) return { ok: false, err: '没有这个定时任务：' + key };
    if (!String(t.text || '').trim()) return { ok: false, err: '这条任务没有内容' };
    if (!(await pathExists(PET_TOOL))) return { ok: false, err: '桌宠工具不在：' + PET_TOOL };
    let child = null;
    try {
      const nodeExe = typeof resolveNodeExe === 'function' ? resolveNodeExe() : null;
      child = spawn(nodeExe || process.execPath, [PET_TOOL, '派', '--文本', String(t.text), '--超时', '600'], {
        cwd: SHELL_ROOT, detached: true, stdio: 'ignore', windowsHide: true,
        env: nodeExe ? process.env : Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' })
      });
    } catch (ex) {
      return { ok: false, err: '起进程失败：' + String((ex && ex.message) || ex) };
    }
    if (!child || !child.pid) return { ok: false, err: '起进程失败（没有 pid）' };
    try { if (typeof child.unref === 'function') child.unref(); } catch (ex) { /* 不影响这次派发 */ }
    return { ok: true, pid: child.pid, note: '已派出去；手点不算今天的定时，到点仍会照常跑。confirm 级的活会先进待批准。' };
  });
};
