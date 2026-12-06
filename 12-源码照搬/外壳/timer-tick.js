// timer-tick.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 31）
//
// 定时任务的「跑」这一半（CRUD 那一半在 ipc/dispatch.js + cron-jobs.js）。
//
// 一轮 tick 干四件事：
//   1. 收尸：上次写进去的 pending 若 pid 已死，清掉（不然它永远卡在「运行中」）；
//   2. 判定：timerPolicy 算这条该不该跑（到点 / 昨漏补跑 / 今天已跑过就不再）；
//   3. 起进程：先写 pending（带 pid）再 spawn，exit 0/3 才写 ok，失败写 failed 等 10 分钟重试；
//   4. 收结果：pid 对不上就丢弃（防旧子进程回写覆盖新一轮）。
//
// ⚠ 写 pending 的 pid 与 finish 里比对的 pid 必须是同一个：少了这一步，
//   用户手动重跑 + 定时同时触发时会互相覆盖完成态，表现为「明明成功了显示失败」。
// ⚠ code 3 = 需要人点头，已进待批准队列，不算失败。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const spawn = ctx.spawn;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const timerSvc = ctx.timerSvc;
  const timerPolicy = ctx.timerPolicy;
  const TIMER_STATE = ctx.TIMER_STATE;
  const PET_TOOL = ctx.PET_TOOL;
  const petSvc = ctx.petSvc;
  const readJsonSafe = ctx.readJsonSafe;
  const writeJsonSafe = ctx.writeJsonSafe;
  const resolveNodeExe = ctx.resolveNodeExe;
  const FSX = ctx.FSX;
  const APPROVAL_FILE = ctx.APPROVAL_FILE;
  const TIMER_FILE = ctx.TIMER_FILE;
  // 2026-12-02（审查包 P1-1）：这是函数，不是布尔。原来 `!engineIsForeign` 判的是函数对象本身
  //   （永远 truthy）⇒ 外部引擎 + 没 token 时照样往下跑。改成每次现取。
  const isEngineForeign = ctx.engineIsForeign;
  const getHarnessToken = ctx.getHarnessToken;

  // 定时任务的完成态（2026-11-24）：
  //   起进程时先写 pending（带 pid），exit 0/3 才写 ok；失败写 failed，10 分钟后再试。
  //   旧状态是数字时间戳，照旧按"已完成"认；换壳不需要迁移。
  function timerPidAlive(pid) {
    const n = Number(pid);
    if (!n || n < 1) return false;
    try { process.kill(n, 0); return true; } catch (e) { return false; }
  }
  function timerCleanDeadPending(seen) {
    let changed = false;
    for (const k of Object.keys(seen || {})) {
      const v = seen[k];
      if (v && typeof v === 'object' && v.pending === true && !timerPidAlive(v.pid)) {
        delete seen[k];
        changed = true;
      }
    }
    return changed;
  }
  function timerWriteState(key, record, expectPid) {
    const seen = readJsonSafe(TIMER_STATE, {});
    const cur = seen[key];
    // 上一轮的子进程还没收尾时，别让更晚的 exit 覆盖新一轮的结果
    if (expectPid && cur && cur.pid && String(cur.pid) !== String(expectPid)) return false;
    seen[key] = record;
    writeJsonSafe(TIMER_STATE, timerPolicy.pruneTimerState(seen, new Date()));
    return true;
  }

  // 1. 待批准队列：与 pet.mjs 读写同一个文件（判据只有一份，壳不复制一套规则）
  // → ipc/dispatch.js（9 个通道已搬走）

  // 2. 批准 / 忽略：起一次 pet.mjs（真正的派发逻辑在那边，壳只转发结果）
  // → ipc/dispatch.js（9 个通道已搬走）

  // → ipc/dispatch.js（9 个通道已搬走）

  // 3. 定时任务（Trigger）：读写 定时.json；没有这个文件时按 pet\timer.default.json 的示例显示（默认全关）
  // → ipc/dispatch.js（9 个通道已搬走）

  // → ipc/dispatch.js（9 个通道已搬走）

  // 4. 定时触发：每 30 秒扫一次；判定交给 pet\cron-eval.js，不再用「当前 HH:MM 精确等于计划时间」。
  //    为什么改（2026-11-24）：原来是精确分钟匹配，机器在 09:30 那一分钟关着/睡着，重启后就永远不再触发；
  //    现在按「今天这格跑没跑 + 昨天那格漏没漏」补一次，关机错过的那次在开机后能补上。
  //    定时任务是用户显式配的，不走「少吭声 / 每小时上限」的主动闸门（否则默认 proactive=low 会把每天的任务
  //    全部挡掉、却又被写成「已跑」）；但免打扰时段仍然尊重：静默时先不派、不写已跑，时段结束再补。
  function timerTick() {
    // 引擎没就绪时先不补：桌宠派发要连 DSH 会话，早跑只会失败并被当成「已跑」。等下一轮 30 秒。
    if (!isEngineForeign() && !getHarnessToken()) return;
    const cfg = readJsonSafe(TIMER_FILE, { tasks: [] });
    const tasks = (cfg && cfg.tasks || []).filter((x) => x && x.enabled && timerPolicy.parseTime(x.time));
    if (!tasks.length) return;
    if (!fs.existsSync(PET_TOOL)) { log('[timer] 桌宠工具不在，跳过：' + PET_TOOL); return; }

    // 1. 免打扰闸门：只查静默时段，不查 proactive=low、不占用主动次数；静默时提前返回，下一轮再判
    let quiet = { ok: true };
    try { quiet = petSvc.proactiveGate(petSvc.getSettings(), { quietOnly: true }); }
    catch (e) { log('[timer] 免打扰判定失败，按允许处理：' + ((e && e.message) || e)); }
    if (!quiet.ok) return;

    const now = new Date();
    const seen = readJsonSafe(TIMER_STATE, {});
    // 上次壳被关机/崩溃带走时，pending 的 pid 已经不在了：先把这些"没收尾"的记录清掉，
    // 否则新壳会把上一轮没干完的活当成"今天已跑"而跳过。
    try {
      if (timerCleanDeadPending(seen)) {
        writeJsonSafe(TIMER_STATE, timerPolicy.pruneTimerState(seen, now));
        log('[timer] 清理上次未收尾的 pending 记录');
      }
    } catch (e) { log('[timer] 清理 pending 失败：' + ((e && e.message) || e)); }

    for (const t of tasks) {
      // 2. 先算「这一格该不该跑」：今天已到点/已过点、或昨天漏了，返回 run
      const d = timerPolicy.timerDecision(t, now, seen);
      if (!d.run) continue;
      if (!String(t.text || '').trim()) { log('[timer] 任务没有文本，跳过：' + t.id); continue; }

      // 3. 起进程；起不来就不写「已跑」，下一轮还会重试（不能把失败算成已完成）
      let child;
      try {
        const nodeExe = resolveNodeExe();
        child = spawn(nodeExe || process.execPath, [PET_TOOL, '派', '--文本', String(t.text || ''), '--超时', '600'], {
          cwd: path.join(__dirname, '..'), detached: true, stdio: 'ignore', windowsHide: true,
          env: nodeExe ? process.env : Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' })
        });
      } catch (e) {
        log('[timer] 起进程失败，不记为已跑：' + t.id + ' ' + ((e && e.message) || e));
        continue;
      }
      if (!child || !child.pid) {
        log('[timer] 起进程失败（没有 pid），不记为已跑：' + t.id);
        continue;
      }

      // 4. 先写 pending（不是"已跑"）——子进程 exit 0/3 才落 ok。
      //    写不进去就把这次子进程收掉，宁可下一轮重试，也不要留一个没人记账的进程。
      try {
        timerWriteState(d.stateKey, { pending: true, at: Date.now(), pid: child.pid });
      } catch (e) {
        log('[timer] 写 pending 失败，收掉本次子进程等下一轮：' + t.id + ' ' + ((e && e.message) || e));
        try { child.kill(); } catch (e2) { log('[timer] 收掉子进程失败：' + t.id + ' ' + ((e2 && e2.message) || e2)); }
        continue;
      }
      const finish = function (code, err) {
        const ok = code === 0 || code === 3;
        const rec = ok
          ? { ok: true, at: Date.now(), code: code, pid: child.pid }
          : { ok: false, at: Date.now(), code: code == null ? 'ERR' : code, pid: child.pid, error: err ? String(err) : '' };
        try {
          if (!timerWriteState(d.stateKey, rec, child.pid)) {
            log('[timer] 忽略过期子进程结果：' + t.id + ' pid=' + child.pid);
          }
        } catch (e) { log('[timer] 写完成态失败（下次可能重复触发）：' + t.id + ' ' + ((e && e.message) || e)); }
        if (code === 3) log('[timer] ' + t.id + ' 需要人点头，已进待批准队列');
        else if (!ok) log('[timer] ' + t.id + ' 派发失败（' + (code == null ? 'ERR' : code) + '），' + Math.round(timerPolicy.RETRY_FAIL_MS / 60000) + ' 分钟后重试');
      };
      child.on('exit', function (code) { finish(code, ''); });
      child.on('error', function (e) { finish(null, (e && e.message) || e); });
      child.unref();
      console.log('[timer] ' + t.id + ' ' + d.reason + (d.mode === 'catch-up-yesterday' ? '（补跑）' : ''));
    }
  }
  setInterval(timerTick, 30000);

  // 段外只一处：开机自检想立刻跑一轮，不必等第一个 30 秒
  return { timerTick: timerTick };
};