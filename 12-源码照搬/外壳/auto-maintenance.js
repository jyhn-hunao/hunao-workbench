// auto-maintenance.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 13）
//
// 后台自动维护：一张总开关卡 + 15 项自动化 + 两个自愈。
//   ① 启动时清「孤儿 staging」；② 引擎就绪 60s 后后台巡检（每 12 小时最多一次）；③ 退出时自动清缓存
//   ④ 记忆整理（7 天）/ 日记（23:00）/ 周记（周日 23:30）/ 主动开口 / 刷内容 / 记忆自主链 / 通道记忆
//   ⑤ 会话标题自愈 / 会话绑定自愈
//   ⑥ 自动化台账（2026-12-03）：所有会自己跑的事集中声明，控制台「自动化」页渲染，缺开关的明写「固定」
//
// 真源：外壳\data\自动维护.json（不存在按默认建一份，全部开 = 原有行为）。
// JSON 坏了就「全部关闭 + 一条 toast」——不让坏配置静默把自动任务重新打开。
// 判据与手动命令完全一样（不复制第二套规则）：巡检 = 工具\auto-inspect.mjs；清缓存 = scripts\clear-cache.mjs。
//
// ⚠ mainWindow 是装配层 let 变量 → 经 getMainWindow() 现取。
// ⚠ 导出 13 个入口给 main.js 的启动流程与设置卡调用；段内互调仍用局部名字，不绕 ctx。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const spawn = ctx.spawn;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const broadcast = ctx.broadcast;
  const readJsonSafe = ctx.readJsonSafe;
  const petSvc = ctx.petSvc;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;
  const DSH_HOME = ctx.DSH_HOME;
  const getMainWindow = ctx.getMainWindow;
  const CACHE_HINT_MB = ctx.CACHE_HINT_MB;
  const CACHE_HINT_FILE = ctx.CACHE_HINT_FILE;
  const writeJsonSafe = ctx.writeJsonSafe;
  const resolveNodeExe = ctx.resolveNodeExe;
  const serverSpawnEnv = ctx.serverSpawnEnv;

  // 三件事：① 启动时清"孤儿 staging"；② 引擎就绪 60s 后后台巡检（每 12 小时最多一次）；③ 退出时自动清缓存。
  // 判据与手动命令完全一样（不复制第二套规则）：孤儿 = 引擎更新\ 下的 staging-* 里 state.json 没指向的那些；
  //   巡检 = 工具\auto-inspect.mjs；清缓存 = scripts\clear-cache.mjs --after-exit <pid>。
  const UPDATE_DIR_AUTO = path.join(path.dirname(__dirname), '引擎更新');   // 12-源码照搬\引擎更新
  const INSPECT_FILE = path.join(SHELL_DATA_DIR, '巡检.json');
  const STAGING_FILE = path.join(SHELL_DATA_DIR, 'staging-clean.json');

  // ---- 自动维护总开关（2026-11-20）----
  // 这张卡管八件后台活：记忆整理 / 巡检 / 退出清缓存 / 孤儿 staging / 崩溃回滚 / 日记 / 周记 / 刷内容提醒。
  // 真源：外壳\data\自动维护.json（不存在按默认建一份，全部开 = 原有行为）。
  // JSON 坏了就「全部关闭 + 一条 toast」——不让坏配置静默把自动任务重新打开。
  const AUTO_MAINT_FILE = path.join(SHELL_DATA_DIR, '自动维护.json');
  function autoMaintConfig() {
    const def = {
      tidy: { enabled: true, everyDays: 7 },
      inspect: { enabled: true, everyHours: 12 },
      cacheClean: { enabled: true, thresholdMb: CACHE_HINT_MB },
      stagingClean: { enabled: true },
      rollback: { enabled: true },
      // 2026-12-03：她自己的日常原来没有开关也不在界面上（用户原话：黑盒 = 不知道有、找不到配置、找不到界面）
      diary: { enabled: true },
      weekly: { enabled: true },
      browse: { enabled: true },
      // 2026-12-03：自动复盘（变化触发，定时）——开关只控制常驻进程起不起，不改触发条件
      review: { enabled: true },
      // 2026-12-03：B站小号登录态同步 / 引擎版本检查原来没有开关，只能看台账
      biliAccount: { enabled: true },
      engineUpdate: { enabled: true },
      // 2026-12-03：最后三条固定流水线也接出开关（默认开 = 原行为；关掉不影响已有数据）
      capture: { enabled: true },
      channelMem: { enabled: true },
      heal: { enabled: true },
      // 2026-12-03：桌宠上游形象/动作检查也在后台自己跑，补开关
      petUpstream: { enabled: true },
    };
    const off = {
      tidy: { enabled: false, everyDays: def.tidy.everyDays },
      inspect: { enabled: false, everyHours: def.inspect.everyHours },
      cacheClean: { enabled: false, thresholdMb: def.cacheClean.thresholdMb },
      stagingClean: { enabled: false },
      rollback: { enabled: false },
      diary: { enabled: false },
      weekly: { enabled: false },
      browse: { enabled: false },
      review: { enabled: false },
      biliAccount: { enabled: false },
      engineUpdate: { enabled: false },
      capture: { enabled: false },
      channelMem: { enabled: false },
      heal: { enabled: false },
      petUpstream: { enabled: false },
    };
    const num = function (v, d, min, max) {
      const n = Number(v);
      return (Number.isFinite(n) && n >= min && n <= max) ? n : d;
    };
    const isOff = function (v) {
      if (v === false || v === 0) return true;
      if (typeof v !== 'string') return false;
      const s = v.toLowerCase();
      return s === 'false' || s === 'off' || s === '0' || s === 'no' || s === '关';
    };
    const enabled = function (v, d) {
      if (isOff(v)) return false;
      if (v && typeof v === 'object' && isOff(v.enabled)) return false;
      return d;
    };
    let src;
    try {
      if (!fs.existsSync(AUTO_MAINT_FILE)) {
        fs.mkdirSync(path.dirname(AUTO_MAINT_FILE), { recursive: true });
        fs.writeFileSync(AUTO_MAINT_FILE, JSON.stringify(def, null, 2) + '\r\n', 'utf8');
        // ⛔ 这里不能 return def：def 只有 5 项配置，没有 kickAll / spawnTool，
        //   一 early return 就把 autoMaint 变成残缺对象（pet-body / 桌面身体定时器直接炸）。
        //   统一往下走，由末尾那一个 return 组装完整接口。
        src = def;
      } else {
        src = JSON.parse(fs.readFileSync(AUTO_MAINT_FILE, 'utf8')) || {};
      }
    } catch (e) {
      log('[auto] 自动维护.json 解析失败 ⇒ 本轮全部关闭：' + ((e && e.message) || e));
      try {
        broadcast('topbar:toast', {
          text: '自动维护.json 解析失败 ⇒ 记忆整理 / 巡检 / 清缓存 / staging / 回滚 / 日记 / 周记 / 刷内容 / 自动复盘 / B站同步 / 引擎检查 / 面板落盘 / 通道记忆 / 会话自愈 / 桌宠上游本轮全部关闭；改好或删掉该文件再重启',
          bad: true, ms: 20000,
        });
      } catch (e2) { warnOnce('auto-maint', e2); }
      src = off;
    }
    return {
    tidy: { enabled: enabled(src.tidy, true), everyDays: num(src.tidy && src.tidy.everyDays, def.tidy.everyDays, 1, 30) },
    inspect: { enabled: enabled(src.inspect, true), everyHours: num(src.inspect && src.inspect.everyHours, def.inspect.everyHours, 1, 168) },
    cacheClean: { enabled: enabled(src.cacheClean, true), thresholdMb: num(src.cacheClean && src.cacheClean.thresholdMb, def.cacheClean.thresholdMb, 100, 10000) },
    stagingClean: { enabled: enabled(src.stagingClean, true) },
    rollback: { enabled: enabled(src.rollback, true) },
    diary: { enabled: enabled(src.diary, true) },
    weekly: { enabled: enabled(src.weekly, true) },
    browse: { enabled: enabled(src.browse, true) },
    review: { enabled: enabled(src.review, true) },
    biliAccount: { enabled: enabled(src.biliAccount, true) },
    engineUpdate: { enabled: enabled(src.engineUpdate, true) },
    capture: { enabled: enabled(src.capture, true) },
    channelMem: { enabled: enabled(src.channelMem, true) },
    heal: { enabled: enabled(src.heal, true) },
    petUpstream: { enabled: enabled(src.petUpstream, true) },
  };
  }

  // 系统从休眠恢复时补查一轮：8 个调度器各自的 kick 都是「清掉等待中的定时器、立刻重判一次」。
  // 这里不把 kick 变量直接导出——let 导出是值快照，之后赋值更新不到外面。
  function kickAll() {
    [autoInspectKick, autoTidyKick, autoCaptureKick, autoChannelMemKick,
      autoDiaryKick, autoWeeklyKick, autoSpeakKick, autoBrowseKick].forEach(function (k) {
      if (typeof k !== 'function') return;
      try { k(); } catch (e) { log('[auto] 唤醒补查失败：' + ((e && e.message) || e)); }
    });
  }


  // 用 机器配置.json 的 nodeExe 跑（⛔ 不用 Electron 内置 Node：自检按 >=24.9 判，用错的 node 会假红）
  function spawnTool(nodeMode, script, args, opts) {
    const node = resolveNodeExe();
    const env = serverSpawnEnv();
    let cmd;
    if (node) cmd = node;
    else {
      // 干净 Windows 没有 Node：用 Electron 自带的 Node 24.18 跑 .mjs（安装版已核过版本）
      env.ELECTRON_RUN_AS_NODE = '1';
      cmd = process.execPath;
    }
    return spawn(cmd, [script].concat(args || []), Object.assign({
      cwd: __dirname, windowsHide: true, env: env,
      stdio: 'ignore',
    }, opts || {}));
  }

  // 面板会话自愈（2026-11-21）：安装版首启 / 升级后，场景 json 里的 sessionId 在本地会话库里不存在
  //   ⇒ 面板打开是空白的。这里让 工具\first-run-bind.mjs 扫一遍，缺的自动建并写回（一个进程一次搞定）。
  // 每次启动最多跑一次；失败只写日志，不影响启动（下次再试）。
  let HEAL_TRIED = false;
  function healSessionBindings() {
    try { if (!autoMaintConfig().heal.enabled) { log('[boot] 跳过会话自愈：自动维护里已关'); return; } }
    catch (e) { warnOnce('heal-gate', e); }
    if (HEAL_TRIED) return;
    HEAL_TRIED = true;
    const script = path.join(__dirname, '..', '工具', 'first-run-bind.mjs');
    if (!fs.existsSync(script)) { log('[boot] 跳过会话自愈：没有 工具\\first-run-bind.mjs'); return; }
    try {
      const proc = spawnTool(null, script, ['--go'], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      proc.stdout.on('data', function (d) { out += String(d); });
      proc.stderr.on('data', function (d) { out += String(d); });
      proc.on('exit', function (code) {
        const tail = out.trim().split(/\r?\n/).slice(-2).join(' / ');
        log('[boot] 会话自愈 exit=' + code + (tail ? '：' + tail : ''));
        // 2. 新建了会话 ⇒ 场景 json 刚被回写，渲染层在 2 秒前已经按旧 id 挂过面板。
        //    这里点一次「⟳ 刷新当前场景」让它重读场景文件；⛔ 不整页 reload（会连所有 webview 一起刷掉）。
        const m = out.match(/BOUND=(\d+)/);
        const bound = Number(m && m[1]) || 0;
        if (code === 0 && bound > 0) {
          log('[boot] 会话自愈新建 ' + bound + ' 条；刷新当前场景以重钉会话');
          setTimeout(function () {
            try {
              var mw = getMainWindow();
              if (!mw || mw.isDestroyed()) return;
              mw.webContents.executeJavaScript(
                "(function(){var b=document.getElementById('btn-refresh');if(b)b.click();})()", true
              ).catch(function (e) { warnOnce('boot-heal-refresh', e); });
            } catch (e) { warnOnce('boot-heal-refresh', e); }
          }, 500);
        }
      });
    } catch (e) { log('[boot] 会话自愈没跑起来：' + ((e && e.message) || e)); }
  }

  // ① 孤儿 staging：prepare 中途被杀、或换目标版本后残留的那份（可重新 prepare，不是备份，删了不丢东西）
  //    每次结果落 data\staging-clean.json，控制台「自动维护」卡读它显示上次清理。
  function cleanOrphanStaging() {
    if (!autoMaintConfig().stagingClean.enabled) { log('[auto] 孤儿 staging 清理已关，跳过'); return; }
    if (!fs.existsSync(UPDATE_DIR_AUTO)) {
      writeJsonSafe(STAGING_FILE, { at: new Date().toISOString(), cleaned: 0, failed: 0, kept: '', skipped: '引擎更新目录不存在' });
      return;
    }
    const state = readJsonSafe(path.join(UPDATE_DIR_AUTO, 'state.json'), null);
    // state 读不出来就不动：宁可留着，也不要把"正要应用的那一份"误删
    if (!state || typeof state !== 'object') {
      writeJsonSafe(STAGING_FILE, { at: new Date().toISOString(), cleaned: 0, failed: 0, kept: '', skipped: 'state.json 读不出，未动' });
      log('[auto] 引擎更新 state.json 读不出，跳过 staging 清理');
      return;
    }
    const keep = typeof state.staging === 'string' ? state.staging : '';
    let n = 0;
    let failed = 0;
    for (const name of fs.readdirSync(UPDATE_DIR_AUTO)) {
      if (!name.startsWith('staging-') || name === keep) continue;
      try {
        fs.rmSync(path.join(UPDATE_DIR_AUTO, name), { recursive: true, force: true });
        n++;
        log('[auto] 清掉孤儿 staging：' + name + '（state 指向 ' + (keep || '无') + '）');
      } catch (e) { failed++; warnOnce("auto-staging", e); }
    }
    writeJsonSafe(STAGING_FILE, { at: new Date().toISOString(), cleaned: n, failed: failed, kept: keep, skipped: '' });
    if (!n) log('[auto] staging 已干净（state 指向 ' + (keep || '无') + '）');
  }

  // ② 后台巡检：开机 60s 后起，每 30 分钟查一次是否到期（默认 12h 一次）；
  //    到期才跑，只在有失败时弹通知，详细结果在 data\巡检.json。
  //    2026-11-24 修：原来只在启动时判一次「距上次够不够 12h」，不够就直接 return；
  //    壳长开不重启，这个 return 就永远没人再叫它，控制台里的「下次」成了摆设。
  const AUTO_INSPECT_TICK_MS = 30 * 60 * 1000;
  let autoInspectTimer = null;
  let autoInspectRunning = false;
  let autoInspectStarted = false;
  let autoInspectKick = null;   // 系统唤醒时清掉等待中的定时器、立刻重判一次
  function scheduleAutoInspection() {
    if (autoInspectStarted) return;   // 只挂一条链；链自己续，不靠反复调用
    autoInspectStarted = true;

    const tick = function () {
      autoInspectTimer = null;
      const cfg = autoMaintConfig();
      if (!cfg.inspect.enabled) {
        // 关掉也留着低频检查：用户可能在控制台重新打开，不能等下次重启
        autoInspectTimer = setTimeout(tick, AUTO_INSPECT_TICK_MS);
        return;
      }
      const everyMs = cfg.inspect.everyHours * 3600 * 1000;
      const last = readJsonSafe(INSPECT_FILE, null);
      const at = last && typeof last.at === 'string' ? Date.parse(last.at) : 0;
      const elapsed = at ? (Date.now() - at) : Infinity;
      if (at && elapsed < everyMs) {
        // 还没到期：睡到「到期」或「下一次 tick」，取小的；at 在未来时至少 1 分钟，避免空转
        const wait = Math.max(60000, Math.min(everyMs - elapsed, AUTO_INSPECT_TICK_MS));
        autoInspectTimer = setTimeout(tick, wait);
        return;
      }
      if (autoInspectRunning) {
        autoInspectTimer = setTimeout(tick, AUTO_INSPECT_TICK_MS);
        return;
      }
      // 到期/超期就是补跑：不把「关机几天」当成没发生，也不重放多个周期，只补这一轮
      log(at
        ? '[auto] 巡检已超期 ' + Math.round(elapsed / 3600000) + 'h（上次 ' + last.at + '），立即补跑'
        : '[auto] 巡检没有上次记录，启动后先跑一轮');

      // 1. 先占住 running，再判脚本 / 起进程：任何一条失败路径都要能走 finish 续上下一轮，
      //    否则一次「脚本不在」就把整条链断掉，又退回「长开不重启永远不跑」。
      autoInspectRunning = true;
      const finish = function () {
        if (!autoInspectRunning) return;
        autoInspectRunning = false;
        if (!autoInspectTimer) autoInspectTimer = setTimeout(tick, AUTO_INSPECT_TICK_MS);
      };

      // 2. 脚本在不在这件事，每轮都查：补装后不用重启壳
      const tool = path.join(__dirname, '..', '工具', 'auto-inspect.mjs');
      if (!fs.existsSync(tool)) {
        log('[auto] 自动巡检脚本不在，跳过：' + tool);
        finish();
        return;
      }

      // 3. 起进程；成功 / 失败都落日志，完成后再挂下一轮
      let child;
      try {
        child = spawnTool(null, tool, [], { stdio: 'ignore' });
      } catch (e) {
        warnOnce("auto-inspect", e);
        finish();
        return;
      }
      child.on('exit', function (code) {
        const doc = readJsonSafe(INSPECT_FILE, null) || {};
        const items = Array.isArray(doc.items) ? doc.items : [];
        const fails = items.filter(function (x) { return !x.ok; });
        log('[auto] 巡检完成（exit ' + code + '）：' + items.length + ' 项，失败 ' + fails.length);
        // 看门狗是软失败（有待办要跟进，不是自检坏了）：弹通知时剔掉它，避免每轮把「待跟进」说成「故障」。
        const soft = (doc.softFails || []);
        const hardFails = fails.filter(function (x) { return soft.indexOf(x.name) < 0; });
        if (hardFails.length) {
          broadcast('topbar:toast', {
            text: '自动巡检有 ' + hardFails.length + ' 项没过：' + hardFails.map(function (x) { return x.name; }).join(' / ') + '（详情见 外壳\\data\\巡检.json）',
            bad: true, ms: 15000
          });
        }
        finish();
      });
      child.on('error', function (e) {
        warnOnce("auto-inspect", e);
        finish();
      });
    };

    // 休眠期间 setTimeout 可能被冻住；唤醒时主动清掉旧定时器并立刻按 at 重判一次
    autoInspectKick = function () {
      if (autoInspectTimer) { clearTimeout(autoInspectTimer); autoInspectTimer = null; }
      tick();
    };
    autoInspectTimer = setTimeout(tick, 60000);
  }

  // ③ 退出后清缓存：壳自己拉一个分离进程，它等本进程退出 + 端口空下来再删（删完写 data\自动维护.log）
  //    条件：开机巡检记下的体积 ≥ 阈值（cache-hint.json 的 mb）。没记录就不清 —— 不猜。
  function scheduleAutoCacheCleanup() {
    const cfg = autoMaintConfig();
    if (!cfg.cacheClean.enabled) { log('[auto] 退出后清缓存已关，跳过'); return; }
    const hint = readJsonSafe(CACHE_HINT_FILE, null) || {};
    const sizeMb = typeof hint.mb === 'number' ? hint.mb : 0;
    if (sizeMb < cfg.cacheClean.thresholdMb) return;
    const script = path.join(__dirname, 'scripts', 'clear-cache.mjs');
    if (!fs.existsSync(script)) return;
    try {
      const child = spawnTool(null, script, ['--after-exit', String(process.pid), '--apply'], { detached: true });
      child.unref();
      log('[auto] 已安排退出后清缓存（体积 ' + sizeMb + ' MB ≥ 阈值 ' + cfg.cacheClean.thresholdMb + ' MB，等 pid ' + process.pid + ' 退出后执行）');
    } catch (e) { warnOnce("auto-clean", e); }
  }

  // ④ 自动记忆整理：开机 90s 后起，每 1 小时查一次是否到期（默认 7 天一次）
  //    把超 180 天的条目搬 归档\、刷索引与近期记忆、复核 check --all。
  //    整理本身就是"改历史文件"，所以顺序卡死：先 dry 看计划 → 有要搬的才 记忆打包 留快照 → 再搬。
  //    快照拿不到就整轮不搬（宁可这周不整理，也不要没有回退点）。
  //    2026-11-24 修：与巡检同因——原来只在启动时判一次，壳长开不重启就不会再整理。
  const TIDY_FILE = path.join(SHELL_DATA_DIR, '记忆整理.json');
  const AUTO_TIDY_TICK_MS = 60 * 60 * 1000;
  let autoTidyTimer = null;
  let autoTidyRunning = false;
  let autoTidyStarted = false;
  let autoTidyKick = null;   // 系统唤醒时清掉等待中的定时器、立刻重判一次
  function scheduleAutoMemoryTidy() {
    if (autoTidyStarted) return;   // 只挂一条链；链自己续，不靠反复调用
    autoTidyStarted = true;

    const tick = function () {
      autoTidyTimer = null;
      const cfg = autoMaintConfig();
      if (!cfg.tidy.enabled) {
        // 关掉也留着低频检查：用户可能在控制台重新打开，不能等下次重启
        autoTidyTimer = setTimeout(tick, AUTO_TIDY_TICK_MS);
        return;
      }
      const everyMs = cfg.tidy.everyDays * 24 * 3600 * 1000;
      const last = readJsonSafe(TIDY_FILE, null);
      const at = last && typeof last.at === 'string' ? Date.parse(last.at) : 0;
      const elapsed = at ? (Date.now() - at) : Infinity;
      if (at && elapsed < everyMs) {
        // 还没到期：睡到「到期」或「下一次 tick」，取小的；at 在未来时至少 1 分钟，避免空转
        const wait = Math.max(60000, Math.min(everyMs - elapsed, AUTO_TIDY_TICK_MS));
        autoTidyTimer = setTimeout(tick, wait);
        return;
      }
      if (autoTidyRunning) {
        autoTidyTimer = setTimeout(tick, AUTO_TIDY_TICK_MS);
        return;
      }
      // 到期/超期就是补跑：只补这一轮，不重放关机期间错过的多个周期
      log(at
        ? '[auto] 记忆整理已超期 ' + Math.round(elapsed / 86400000) + 'd（上次 ' + last.at + '），立即补跑'
        : '[auto] 记忆整理没有上次记录，启动后先跑一轮');

      // 1. 先占住 running，再判脚本 / 起进程：任何一条失败路径都要能走 finish 续上下一轮
      autoTidyRunning = true;
      const finish = function () {
        if (!autoTidyRunning) return;
        autoTidyRunning = false;
        if (!autoTidyTimer) autoTidyTimer = setTimeout(tick, AUTO_TIDY_TICK_MS);
      };

      // 2. 脚本在不在这件事，每轮都查：补装后不用重启壳
      const tool = path.join(__dirname, '..', '工具', 'auto-memory-organize.mjs');
      if (!fs.existsSync(tool)) {
        log('[auto] 自动记忆整理脚本不在，跳过：' + tool);
        finish();
        return;
      }

      // 3. 起进程；成功 / 失败都落日志，完成后再挂下一轮
      let child;
      try {
        child = spawnTool(null, tool, [], { stdio: 'ignore' });
      } catch (e) {
        warnOnce("auto-tidy", e);
        finish();
        return;
      }
      child.on('exit', function (code) {
        const doc = readJsonSafe(TIDY_FILE, null) || {};
        log('[auto] 记忆整理完成（exit ' + code + '）：' + (doc.scenes || 0) + ' 个场景，搬 ' + (doc.moved || 0) + ' 篇进 归档\\');
        if (code !== 0) {
          broadcast('topbar:toast', {
            text: '自动记忆整理有失败（详情见 外壳\\data\\记忆整理.json 与 自动维护.log）',
            bad: true, ms: 15000
          });
        }
        finish();
      });
      child.on('error', function (e) {
        warnOnce("auto-tidy", e);
        finish();
      });
    };

    // 休眠期间 setTimeout 可能被冻住；唤醒时主动清掉旧定时器并立刻按 at 重判一次
    autoTidyKick = function () {
      if (autoTidyTimer) { clearTimeout(autoTidyTimer); autoTidyTimer = null; }
      tick();
    };
    autoTidyTimer = setTimeout(tick, 90000);
  }

  // ⑤ 每晚日记：每天 23:00 后让「胡闹的大肥鱼」写今天的日记（默认只给自己看，不进开场注入）。
  //    判定：到点 + 今天的日记文件还不存在 + 没在写 ⇒ 起 工具\diary.mjs 写（后台等她写完落盘）。
  //    写失败下次 tick 再试；写成后当天不再触发。错过 23:00（当天关机）时，下一次 tick 补写昨天，
  //    但只在昨天有面板对话时补，避免凭空写一篇空日记。
  const DIARY_TOOL = path.join(__dirname, '..', '工具', 'diary.mjs');
  const DIARY_DIR = path.join(DSH_HOME, '场景记忆', '胡闹的大肥鱼', '日记');
  const PANEL_TALK_DIR = path.join(DSH_HOME, '场景记忆', '胡闹的大肥鱼', '对话');
  const AUTO_DIARY_TICK_MS = 30 * 60 * 1000;
  const AUTO_DIARY_HOUR = 23;
  let autoDiaryTimer = null;
  let autoDiaryRunning = false;
  let autoDiaryStarted = false;
  let autoDiaryKick = null;
  function diaryFileOf(d) {
    const p = (n) => String(n).padStart(2, '0');
    return path.join(DIARY_DIR, d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '.md');
  }
  function dayStr(d) {
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function panelTalkOf(day) {
    return path.join(PANEL_TALK_DIR, day + '-面板.md');
  }
  // 空文件（手动 touch / 上次只建了头）不算“写过”，下一轮 tick 还要补；
  // 只看 existsSync 会让空日记永久卡住。
  function hasDiary(p) {
    try { return fs.statSync(p).size > 0; } catch (e) { return false; }
  }
  function scheduleAutoDiary() {
    if (autoDiaryStarted) return;
    autoDiaryStarted = true;

    const tick = function () {
      autoDiaryTimer = null;
      if (!autoMaintConfig().diary.enabled) { autoDiaryTimer = setTimeout(tick, AUTO_DIARY_TICK_MS); return; }
      const now = new Date();
      const todayDay = dayStr(now);
      const todayFile = diaryFileOf(now);
      const due = now.getHours() >= AUTO_DIARY_HOUR;
      let target = '';
      let catchup = false;
      // 1. 到点先写今天；今天已经写过，或还没到 23:00，再看昨天有没有漏
      if (due && !hasDiary(todayFile)) {
        target = todayDay;
      } else {
        const y = new Date(now);
        y.setDate(y.getDate() - 1);
        const yDay = dayStr(y);
        const yFile = diaryFileOf(y);
        // 昨天有面板对话、日记却没落盘 ⇒ 补写；没有对话不凭空补一篇空日记
        if (!hasDiary(yFile) && fs.existsSync(panelTalkOf(yDay))) {
          target = yDay;
          catchup = true;
        }
      }
      if (!target) {
        autoDiaryTimer = setTimeout(tick, AUTO_DIARY_TICK_MS);
        return;
      }
      if (autoDiaryRunning) {
        autoDiaryTimer = setTimeout(tick, AUTO_DIARY_TICK_MS);
        return;
      }
      log(catchup ? ('[auto] 发现 ' + target + ' 的日记没写，补写') : '[auto] 到点了，让她写今天的日记');
      autoDiaryRunning = true;
      const finish = function () {
        if (!autoDiaryRunning) return;
        autoDiaryRunning = false;
        if (!autoDiaryTimer) autoDiaryTimer = setTimeout(tick, AUTO_DIARY_TICK_MS);
      };
      if (!fs.existsSync(DIARY_TOOL)) {
        log('[auto] 日记脚本不在，跳过：' + DIARY_TOOL);
        finish();
        return;
      }
      let child;
      try {
        child = spawnTool(null, DIARY_TOOL, ['写', '--日', target], { detached: true });
      } catch (e) {
        warnOnce('auto-diary', e);
        finish();
        return;
      }
      child.on('exit', function (code) {
        log('[auto] 日记完成（exit ' + code + '）' + (code === 0 ? ' → ' + target : '，下次 tick 再试') + (catchup ? '（补写）' : ''));
        if (code !== 0) {
          broadcast('topbar:toast', {
            text: target + ' 的日记没写成（详情见 server.log，或手动跑 工具\\diary.mjs 写' + (catchup ? (' --日 ' + target) : '') + '）',
            bad: true, ms: 15000
          });
        }
        finish();
      });
      child.on('error', function (e) {
        warnOnce('auto-diary', e);
        finish();
      });
    };

    autoDiaryKick = function () {
      if (autoDiaryTimer) { clearTimeout(autoDiaryTimer); autoDiaryTimer = null; }
      tick();
    };
    autoDiaryTimer = setTimeout(tick, 5 * 60 * 1000);
  }

  // ⑥ 每周存档 + 周记：周日 23:30 后让「胡闹的大肥鱼」存本周快照并写周记（默认只给自己看）。
  //    判定：周日 23:30 后 + 本周周记文件还不存在 + 没在写 ⇒ 起 工具\weekly-note.mjs 写（先存档再写周记）。
  //    存档离线就能成，正文要等引擎在线；写失败下次 tick 再试，写成后当周不再触发。错过周日就不补上周。
  const WEEKLY_TOOL = path.join(__dirname, '..', '工具', 'weekly-note.mjs');
  const WEEK_DIR = path.join(DSH_HOME, '场景记忆', '胡闹的大肥鱼', '日记', '周记');
  const AUTO_WEEKLY_TICK_MS = 30 * 60 * 1000;
  let autoWeeklyTimer = null;
  let autoWeeklyRunning = false;
  let autoWeeklyStarted = false;
  let autoWeeklyKick = null;
  function weeklyFileOf(d) {
    const mon = new Date(d);
    mon.setHours(0, 0, 0, 0);
    mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
    const p = (n) => String(n).padStart(2, '0');
    return path.join(WEEK_DIR, mon.getFullYear() + '-' + p(mon.getMonth() + 1) + '-' + p(mon.getDate()) + '.md');
  }
  function scheduleAutoWeekly() {
    if (autoWeeklyStarted) return;
    autoWeeklyStarted = true;

    const tick = function () {
      autoWeeklyTimer = null;
      if (!autoMaintConfig().weekly.enabled) { autoWeeklyTimer = setTimeout(tick, AUTO_WEEKLY_TICK_MS); return; }
      const now = new Date();
      const due = now.getDay() === 0 && (now.getHours() * 60 + now.getMinutes()) >= 23 * 60 + 30;
      const file = weeklyFileOf(now);
      const exists = fs.existsSync(file);
      if (!due || exists) {
        autoWeeklyTimer = setTimeout(tick, AUTO_WEEKLY_TICK_MS);
        return;
      }
      if (autoWeeklyRunning) {
        autoWeeklyTimer = setTimeout(tick, AUTO_WEEKLY_TICK_MS);
        return;
      }
      log('[auto] 周日到点了，让她存本周快照并写周记');
      autoWeeklyRunning = true;
      const finish = function () {
        if (!autoWeeklyRunning) return;
        autoWeeklyRunning = false;
        if (!autoWeeklyTimer) autoWeeklyTimer = setTimeout(tick, AUTO_WEEKLY_TICK_MS);
      };
      if (!fs.existsSync(WEEKLY_TOOL)) {
        log('[auto] 周记脚本不在，跳过：' + WEEKLY_TOOL);
        finish();
        return;
      }
      let child;
      try {
        child = spawnTool(null, WEEKLY_TOOL, ['写'], { detached: true });
      } catch (e) {
        warnOnce('auto-weekly', e);
        finish();
        return;
      }
      child.on('exit', function (code) {
        log('[auto] 周记完成（exit ' + code + '）' + (code === 0 ? ' → ' + file : '，下次 tick 再试'));
        if (code !== 0) {
          broadcast('topbar:toast', {
            text: '本周的周记没写成（详情见 server.log，或手动跑 工具\\weekly-note.mjs 写）',
            bad: true, ms: 15000
          });
        }
        finish();
      });
      child.on('error', function (e) {
        warnOnce('auto-weekly', e);
        finish();
      });
    };

    autoWeeklyKick = function () {
      if (autoWeeklyTimer) { clearTimeout(autoWeeklyTimer); autoWeeklyTimer = null; }
      tick();
    };
    autoWeeklyTimer = setTimeout(tick, 6 * 60 * 1000);
  }

  // ⑦ 主动开口的投递端（2026-11-27 重做；旧「spawn speak.mjs 发 prompt 等人回复」已废）
  //    机制在引擎插件 self-talk：她自己 idle 时往主会话 inbox 排一条 source.kind=self-talk 的消息，
  //    pre-step 守卫、turn/end 收口、写完归档再写 data\pet\开口-outbox.json。
  //    壳只做外壳该做的事：把 outbox 里的那句按通道优先级发出去（微信→QQ→飞书→其它）。
  //    判定（开关 / 时段 / 劲儿 / 每小时 / 间隔）全在插件里；⛔ 这里不再叠免打扰与档位闸门——两套判定只会互相打架。
  //    这里只补一道「对外发消息」的审批硬门（2026-12-03）：approval.outbound = confirm / never 时，
  //    不直接 spawn channel-send；confirm 入待批准队列，never 记未送出。
  const SPEAK_OUTBOX = path.join(SHELL_DATA_DIR, 'pet', '开口-outbox.json');
  const SPEAK_UNSENT = path.join(SHELL_DATA_DIR, 'pet', '开口-未送出.jsonl');
  const APPROVAL_FILE = path.join(SHELL_DATA_DIR, 'pet', '待批准.json');
  const CHANNEL_TOOL = path.join(__dirname, '..', '工具', 'channel-send.mjs');
  const BROWSE_TOOL = path.join(__dirname, '..', '工具', 'refresh-content.mjs');   // 2026-11-30 只负责到点提醒；抓候选/深读/记账由她用 life_content_* 工具
  const AUTO_SPEAK_TICK_MS = 30 * 1000;
  const AUTO_BROWSE_TICK_MS = 30 * 60 * 1000;
  let autoSpeakTimer = null;
  let autoSpeakStarted = false;
  let autoSpeakRunning = false;
  let autoSpeakKick = null;
  let autoBrowseTimer = null;
  let autoBrowseStarted = false;
  let autoBrowseRunning = false;
  let autoBrowseKick = null;

  // 对外发消息的审批：和派发共用 settings.approval.outbound（read=直接发 / confirm=先问 / never=禁止）
  function outboundPolicy() {
    try {
      const s = petSvc.getSettings();
      const cls = petSvc.approvalAsk((s.approval || {}).outbound, 'auto');
      if (cls === 'never') return { ok: false, cls, reason: '设置里「对外发消息」是禁止' };
      if (cls === 'ask') return { ok: false, cls, reason: '设置里「对外发消息」要求先问' };
      return { ok: true, cls };
    } catch (e) {
      try { log('[auto] 对外发消息审批读设置失败，按可直接发处理：' + ((e && e.message) || e)); } catch { /* 日志也失败就只能放行 */ }
      return { ok: true, cls: 'auto' };   // 设置读不到就按旧行为，不因配置故障把主动开口全掐掉
    }
  }
  function queueOutbound(text, reason) {
    let list = readJsonSafe(APPROVAL_FILE, []);
    if (!Array.isArray(list)) list = [];
    const t = String(text || '');
    const dup = list.find((x) => x && x.state === 'pending' && x.to === '__outbound__' && x.text === t);
    if (dup) return dup;
    const rec = {
      id: 'ap' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      text: t, to: '__outbound__', toTitle: '对外发消息', level: 'confirm',
      reason: String(reason || ''), timeoutSec: 600, createdAt: Date.now(), state: 'pending'
    };
    list.push(rec);
    if (list.length > 50) list.splice(0, list.length - 50);
    writeJsonSafe(APPROVAL_FILE, list);
    return rec;
  }
  function markUnsent(text, why) {
    try {
      fs.appendFileSync(SPEAK_UNSENT, JSON.stringify({
        at: new Date().toISOString(), text: String(text), why: String(why || '').slice(-200)
      }) + '\n', 'utf8');
    } catch (e) {
      try { log('[auto] 未送出台账写不进：' + ((e && e.message) || e)); } catch { /* 日志也失败就只能放弃 */ }
    }
  }
  function scheduleAutoSpeak() {
    if (autoSpeakStarted) return;
    autoSpeakStarted = true;

    // 1. 只做投递：有 outbox 就发，没有就等下一拍
    const tick = function () {
      autoSpeakTimer = null;
      const again = function () { if (!autoSpeakTimer) autoSpeakTimer = setTimeout(tick, AUTO_SPEAK_TICK_MS); };

      if (autoSpeakRunning) return again();
      if (!fs.existsSync(SPEAK_OUTBOX)) return again();
      if (!fs.existsSync(CHANNEL_TOOL)) return again();

      let box = null;
      try { box = JSON.parse(fs.readFileSync(SPEAK_OUTBOX, 'utf8')); } catch (e) {
        log('[auto] 开口 outbox 读不了（留着下次再试）：' + ((e && e.message) || e));
        return again();
      }
      if (!box || !String(box.text || '').trim()) {
        try { fs.rmSync(SPEAK_OUTBOX, { force: true }); } catch { /* 空文件删不掉也不影响 */ }
        return again();
      }

      // 1b. 对外发消息的审批：confirm 入待批准，never 记未送出；只有 read/auto 才直接发
      const pol = outboundPolicy();
      if (!pol.ok) {
        try { fs.rmSync(SPEAK_OUTBOX, { force: true }); } catch { /* 删不掉下次还会再走一遍审批 */ }
        if (pol.cls === 'ask') {
          const rec = queueOutbound(box.text, pol.reason);
          log('[auto] 她开口了，按「对外发消息」设置停进待批准：' + rec.id);
        } else {
          markUnsent(box.text, pol.reason);
          log('[auto] 她开口了，按「对外发消息」设置没有发出：' + pol.reason);
        }
        return again();
      }

      autoSpeakRunning = true;
      let tail = '';
      const finish = function () { autoSpeakRunning = false; again(); };
      let child;
      try {
        child = spawnTool(null, CHANNEL_TOOL, ['发', '--说', String(box.text)], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        const take = function (d) { tail = (tail + String(d)).slice(-400); };
        if (child.stdout) child.stdout.on('data', take);
        if (child.stderr) child.stderr.on('data', take);
      } catch (e) { warnOnce('auto-speak', e); finish(); return; }

      child.on('exit', function (code) {
        // 成功与失败都删 outbox：失败的记进未送出台账，别每 30 秒重试刷屏
        try { fs.rmSync(SPEAK_OUTBOX, { force: true }); } catch { /* 删不掉下次还会发，宁可重复也不吞掉 */ }
        if (code === 0) {
          log('[auto] 她开口了，已投递（' + String(box.text).length + ' 字）');
        } else {
          try {
            fs.appendFileSync(SPEAK_UNSENT, JSON.stringify({
              at: new Date().toISOString(), text: String(box.text),
              why: tail.replace(/\s+/g, ' ').trim().slice(-200),
            }) + '\n', 'utf8');
          } catch { /* 台账写不进就只留日志 */ }
          log('[auto] 她开口了但通道全不通（已记未送出）：' + tail.replace(/\s+/g, ' ').trim().slice(-160));
        }
        finish();
      });
      child.on('error', function (e) { warnOnce('auto-speak', e); finish(); });
    };

    autoSpeakKick = function () {
      if (autoSpeakTimer) { clearTimeout(autoSpeakTimer); autoSpeakTimer = null; }
      tick();
    };
    autoSpeakTimer = setTimeout(tick, 5000);   // 起来先看有没有积压（上次退出时没发出去的）
  }

  // 2026-11-25：生活场景到点敲一下（每 30 分钟评估一轮；时段/次数/劲儿由 refresh-content.mjs 内部判，不够就 exit 1）
  // 2026-11-30：这里只负责「该刷了」提醒，不再让生活先抓候选；候选/深读/记账都由她调 life_content_* 工具完成。
  function scheduleAutoBrowse() {
    if (autoBrowseStarted) return;
    autoBrowseStarted = true;

    const tick = function () {
      autoBrowseTimer = null;
      if (!autoMaintConfig().browse.enabled) { autoBrowseTimer = setTimeout(tick, AUTO_BROWSE_TICK_MS); return; }
      let quiet = { ok: true };
      try { quiet = petSvc.proactiveGate(petSvc.getSettings(), { quietOnly: true }); }
      catch (e) { log('[auto] 刷内容免打扰判定失败，按允许处理：' + ((e && e.message) || e)); }
      if (!quiet.ok) { autoBrowseTimer = setTimeout(tick, AUTO_BROWSE_TICK_MS); return; }
      if (autoBrowseRunning) { autoBrowseTimer = setTimeout(tick, AUTO_BROWSE_TICK_MS); return; }
      if (!fs.existsSync(BROWSE_TOOL)) { autoBrowseTimer = setTimeout(tick, AUTO_BROWSE_TICK_MS); return; }
      autoBrowseRunning = true;
      const finish = function () {
        if (!autoBrowseRunning) return;
        autoBrowseRunning = false;
        if (!autoBrowseTimer) autoBrowseTimer = setTimeout(tick, AUTO_BROWSE_TICK_MS);
      };
      let child;
      try {
        child = spawnTool(null, BROWSE_TOOL, ['提醒'], { detached: true });
      } catch (e) {
        warnOnce('auto-browse', e);
        finish();
        return;
      }
      child.on('exit', function (code) {
        log('[auto] 刷内容提醒完成（exit ' + code + '）' + (code === 0 ? '——等她自己用 life_content_* 工具刷' : ''));
        finish();
      });
      child.on('error', function (e) {
        warnOnce('auto-browse', e);
        finish();
      });
    };

    autoBrowseKick = function () {
      if (autoBrowseTimer) { clearTimeout(autoBrowseTimer); autoBrowseTimer = null; }
      tick();
    };
    autoBrowseTimer = setTimeout(tick, 20 * 60 * 1000);
  }

  // 2026-11-25：会话标题自愈 —— 场景改名之后，面板写的 sessionTitle 与引擎里那条会话的标题会漂移
  //   （sessions.mjs --check 报「id 与标题不一致」，记忆回响的 pinTarget、开口 按标题都找不到人）。
  //   判据在 工具\title-self-heal.mjs：以面板写的 sessionTitle 为准，用引擎 session/rename 改回（不新建、不动历史）。
  //   只在引擎就绪后跑一次；幂等，跑完再跑只会说「全部一致」。
  let titleHealed = false;
  function healSessionTitles() {
    if (titleHealed) return;
    const tool = path.join(__dirname, '..', '工具', 'title-self-heal.mjs');
    if (!fs.existsSync(tool)) return;
    titleHealed = true;
    // 等引擎把会话索引写稳（与首启绑定同一个节奏），壳 spawn 的子进程带 DSH_TOKEN 才换得到 cookie
    setTimeout(function () {
      let child;
      try { child = spawnTool(null, tool, [], { detached: true }); }
      catch (e) { warnOnce('title-heal', e); return; }
      child.on('exit', function (code) {
        log('[title] 会话标题自愈完成（exit ' + code + '）' + (code === 0 ? '——面板与引擎一致' : '——有改动失败，见 功能台 · 标题自愈'));
      });
      child.on('error', function (e) { warnOnce('title-heal', e); });
    }, 4000);
  }

  // 2026-11-25：记忆自主链（面板对话 10 分钟一抓；通道往来 30 分钟一抓）
  // 「设置 → 记忆 → 记下聊过什么」关掉时整条链停；写入仍走 人格记忆/场景记忆 自己的闸门，不在这里二次确认。
  const CAPTURE_TOOL = path.join(__dirname, '..', '工具', 'autonomous-memory.mjs');
  const CHANNEL_MEM_TOOL = path.join(__dirname, '..', '工具', 'channel-memory.mjs');
  const CAPTURE_STATUS_FILE = path.join(SHELL_DATA_DIR, 'pet', '自主记忆.json');
  const AUTO_CAPTURE_TICK_MS = 10 * 60 * 1000;
  const AUTO_CHANNEL_MEM_TICK_MS = 30 * 60 * 1000;
  let autoCaptureTimer = null, autoCaptureRunning = false, autoCaptureStarted = false, autoCaptureKick = null;
  let autoChannelMemTimer = null, autoChannelMemRunning = false, autoChannelMemStarted = false, autoChannelMemKick = null;

  function memoryWriteOn() {
    try {
      const s = petSvc.getSettings() || {};
      return !(s.memory && s.memory.writeDialog === false);
    } catch (e) {
      // 设置读不出来就按「关」处理：宁可这轮不采，也不要在用户已经关掉记忆时继续写
      warnOnce('auto-memory-settings', e);
      return false;
    }
  }

  function scheduleAutoCapture() {
    if (autoCaptureStarted) return;
    autoCaptureStarted = true;
    const tick = function () {
      autoCaptureTimer = null;
      try { if (!autoMaintConfig().capture.enabled) { autoCaptureTimer = setTimeout(tick, AUTO_CAPTURE_TICK_MS); return; } }
      catch (e) { warnOnce('capture-gate', e); }
      if (!memoryWriteOn() || !fs.existsSync(CAPTURE_TOOL)) {
        autoCaptureTimer = setTimeout(tick, AUTO_CAPTURE_TICK_MS);
        return;
      }
      if (autoCaptureRunning) {
        autoCaptureTimer = setTimeout(tick, AUTO_CAPTURE_TICK_MS);
        return;
      }
      autoCaptureRunning = true;
      const finish = function () {
        if (!autoCaptureRunning) return;
        autoCaptureRunning = false;
        if (!autoCaptureTimer) autoCaptureTimer = setTimeout(tick, AUTO_CAPTURE_TICK_MS);
      };
      let child;
      try {
        child = spawnTool(null, CAPTURE_TOOL, ['capture'], { stdio: 'ignore' });
      } catch (e) {
        warnOnce('auto-capture', e);
        finish();
        return;
      }
      child.on('exit', function (code) {
        const st = readJsonSafe(CAPTURE_STATUS_FILE, null) || {};
        log('[auto] 面板记忆抓取完成（exit ' + code + '）：新增 ' + (st.added || 0) + ' 条' + (st.error ? '，⚠ ' + st.error : ''));
        finish();
      });
      child.on('error', function (e) {
        warnOnce('auto-capture', e);
        finish();
      });
    };
    autoCaptureKick = function () {
      if (autoCaptureTimer) { clearTimeout(autoCaptureTimer); autoCaptureTimer = null; }
      tick();
    };
    autoCaptureTimer = setTimeout(tick, 2 * 60 * 1000);
  }

  function scheduleAutoChannelMemory() {
    if (autoChannelMemStarted) return;
    autoChannelMemStarted = true;
    const tick = function () {
      autoChannelMemTimer = null;
      try { if (!autoMaintConfig().channelMem.enabled) { autoChannelMemTimer = setTimeout(tick, AUTO_CHANNEL_MEM_TICK_MS); return; } }
      catch (e) { warnOnce('channel-mem-gate', e); }
      if (!memoryWriteOn() || !fs.existsSync(CHANNEL_MEM_TOOL)) {
        autoChannelMemTimer = setTimeout(tick, AUTO_CHANNEL_MEM_TICK_MS);
        return;
      }
      if (autoChannelMemRunning) {
        autoChannelMemTimer = setTimeout(tick, AUTO_CHANNEL_MEM_TICK_MS);
        return;
      }
      autoChannelMemRunning = true;
      const finish = function () {
        if (!autoChannelMemRunning) return;
        autoChannelMemRunning = false;
        if (!autoChannelMemTimer) autoChannelMemTimer = setTimeout(tick, AUTO_CHANNEL_MEM_TICK_MS);
      };
      let child;
      try {
        child = spawnTool(null, CHANNEL_MEM_TOOL, [], { stdio: 'ignore' });
      } catch (e) {
        warnOnce('auto-channel-mem', e);
        finish();
        return;
      }
      child.on('exit', function (code) {
        log('[auto] 通道记忆抓取完成（exit ' + code + '）' + (code === 0 ? '' : '——有失败，下轮再试'));
        finish();
      });
      child.on('error', function (e) {
        warnOnce('auto-channel-mem', e);
        finish();
      });
    };
    autoChannelMemKick = function () {
      if (autoChannelMemTimer) { clearTimeout(autoChannelMemTimer); autoChannelMemTimer = null; }
      tick();
    };
    autoChannelMemTimer = setTimeout(tick, 5 * 60 * 1000);
  }

  // ---- 自动化台账（2026-12-03）----
  // 用户对黑盒的定义：不知道有 / 没有触发条件 / 没有自动化 / 找不到配置 / 找不到入口 / 找不到界面。
  // 这张表就是「这台上会自己跑的事」的唯一清单：控制台「自动化」页原样渲染，
  // 缺开关的也明写「固定」，不再只在机制文案里一句话带过。
  const AUTOMATIONS = [
    { id: 'tidy', name: '记忆整理', trigger: '每 N 天（引擎就绪后）', cfg: 'tidy', last: '记忆整理.json' },
    { id: 'inspect', name: '记忆巡检', trigger: '每 N 小时（引擎就绪 60 秒后）', cfg: 'inspect', last: '巡检.json' },
    { id: 'cacheClean', name: '退出清缓存', trigger: '退出时（data 超阈值）', cfg: 'cacheClean' },
    { id: 'stagingClean', name: '清孤儿 staging', trigger: '每次启动', cfg: 'stagingClean', last: 'staging-clean.json' },
    { id: 'rollback', name: '崩溃回滚', trigger: '上次异常退出后启动时', cfg: 'rollback' },
    { id: 'diary', name: '每天写日记', trigger: '每天 23:00 后；漏写次日补', cfg: 'diary', lastDir: function () { return DIARY_DIR; } },
    { id: 'weekly', name: '每周写周记', trigger: '周日 23:30 后', cfg: 'weekly', lastDir: function () { return WEEK_DIR; } },
    { id: 'browse', name: '到点提醒刷内容', trigger: '每 30 分钟判一次（时段 / 次数 / 劲儿在生活节奏）', cfg: 'browse' },
    { id: 'biliAccount', name: 'B站小号登录态同步', trigger: '每 10 分钟（生活场景 B站网页登录后自动抓 cookie）', cfg: 'biliAccount', last: 'bili-account.json' },
    { id: 'engineUpdate', name: '引擎版本自动检查', trigger: '启动 40 秒后 + 每 6 小时（24 小时节流，只查不装）', cfg: 'engineUpdate', lastAbs: path.join(__dirname, '..', '引擎更新', 'check.json'), lastKey: 'at' },
    { id: 'review', name: '自动复盘', trigger: '会话够料 / 工具失败 / 用户纠正 / git 新提交 / 日志崩溃', cfg: 'review', last: '自动复盘.json' },
    { id: 'capture', name: '面板对话落盘', trigger: '每 10 分钟', cfg: 'capture', last: path.join('pet', '自主记忆.json') },
    { id: 'channelMem', name: '通道记忆', trigger: '每 10 分钟', cfg: 'channelMem' },
    { id: 'heal', name: '会话绑定自愈', trigger: '每次启动（缺会话才建）', cfg: 'heal' },
    { id: 'petUpstream', name: '桌宠上游检查', trigger: '启动 60 秒后 + 每 6 小时（只报形象 / 动作，不覆盖本地）', cfg: 'petUpstream', lastAbs: path.join(DSH_HOME, 'dsh-pet', '上游监控.json'), lastKey: 'lastCheckedAt' },
  ];
  function automationLast(a) {
    try {
      if (a.lastDir) {
        const dir = a.lastDir();
        if (!fs.existsSync(dir)) return '';
        let latest = 0;
        for (const name of fs.readdirSync(dir)) {
          if (!name.endsWith('.md')) continue;
          const st = fs.statSync(path.join(dir, name));
          if (st.mtimeMs > latest) latest = st.mtimeMs;
        }
        return latest ? new Date(latest).toISOString() : '';
      }
      if (a.lastAbs) {
        const st = readJsonSafe(a.lastAbs, null);
        const at = st && (a.lastKey ? st[a.lastKey] : st.at);
        return typeof at === 'number' ? new Date(at).toISOString() : (at || '');
      }
      if (!a.last) return '';
      const st = readJsonSafe(path.join(SHELL_DATA_DIR, a.last), null);
      const at = st && st.at;
      // B站同步等模块写的是 Date.now() 毫秒数；统一成 ISO，界面 whenStr 才认
      return typeof at === 'number' ? new Date(at).toISOString() : (at || '');
    } catch (e) { return ''; }
  }
  function automations() {
    const cfg = autoMaintConfig();
    return AUTOMATIONS.map(function (a) {
      const has = !!a.cfg;
      return {
        id: a.id, name: a.name, trigger: a.trigger,
        enabled: has ? !!(cfg[a.cfg] && cfg[a.cfg].enabled) : true,
        configurable: has,
        go: has ? 'scene-cfg:console:auto' : '',
        source: has ? '外壳\\data\\自动维护.json' : '',
        last: automationLast(a),
        note: has ? '' : '固定开启（内部流水线，没有开关）',
      };
    });
  }

  return {
    kickAll: kickAll,
    spawnTool: spawnTool,
    cleanOrphanStaging: cleanOrphanStaging,
    healSessionBindings: healSessionBindings,
    healSessionTitles: healSessionTitles,
    autoMaintConfig: autoMaintConfig,
    scheduleAutoInspection: scheduleAutoInspection,
    scheduleAutoCacheCleanup: scheduleAutoCacheCleanup,
    scheduleAutoMemoryTidy: scheduleAutoMemoryTidy,
    scheduleAutoDiary: scheduleAutoDiary,
    scheduleAutoWeekly: scheduleAutoWeekly,
    scheduleAutoSpeak: scheduleAutoSpeak,
    scheduleAutoBrowse: scheduleAutoBrowse,
    scheduleAutoCapture: scheduleAutoCapture,
    scheduleAutoChannelMemory: scheduleAutoChannelMemory,
    automations: automations
  };
};