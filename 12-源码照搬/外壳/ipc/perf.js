// 性能域（2026-12-04）
// 症状：AI 面板流式生成时 GPU 进程（CrGpuMain）单线程 100%+，窗口里所有按钮的画面反馈都排在合成队列后面。
//
// ⚠ 2026-12-04 实测否掉一个候选（留档，别再来一遍）：
//   曾默认 appendSwitch('disable-gpu-rasterization') 把光栅化交回渲染进程 CPU，期望给 CrGpuMain 腾队列。
//   同机 A/B：空闲 100s 后 GPU 进程 0.6% → 97.7%、主窗口渲染进程 0~3% → 56.9%，两条都恶化 ⇒ 回滚成硬件光栅。
//   结论：本机是「GPU 硬件在用（已加载 nvwgf2umx.dll），但 GPU 进程 CPU 侧排队」，把光栅推给 CPU 只会更堵。
//   现在只在机器配置显式写 perf.gpuRaster=false 时才关（默认不关）。
//
// ⚠ 2026-12-04 第二次实测：主窗口渲染进程 8s CPU profile 里 8001ms 是 (idle)、722ms 是 (program)。
//   宿主渲染层几乎不在 JS 上干活 ⇒ 卡顿不来自宿主脚本，只能来自「合成排队」或「引擎页面自己重排」。
//   所以本模块加了 probeFrame：分别量宿主窗口和每个 webview 的真实帧间隔，避免再靠猜。
//
// 保留的可回滚措施（不改布局、不改数据）：
//   1) 2s 采样 app.getAppMetrics()，任一渲染进程真实 CPU 占比 ≥ 阈值 ⇒ 广播 perf:state 给渲染层减负
//   2) 繁忙时宿主挂 html[data-perf="busy"]（renderer\perf-guard.js），styles-perf.css 暂停装饰动效 / 关毛玻璃
// 阈值可用 机器配置.json 的 perf 节覆盖：{ "perf": { "busyCpu": 35, "idleCpu": 15, "enabled": true } }
'use strict';

module.exports = function (ctx) {
  const app = ctx.app;
  const ipcMain = ctx.ipcMain;
  const webContents = ctx.webContents;
  const log = ctx.log || function () {};
  const os = require('os');
  // ⚠ getAppMetrics().cpu.percentCPUUsage 是「全部线程之和 ÷ 逻辑核数」，不是单核百分比。
  //   16 核机器上 65% 单核占用只报 4 ⇒ 直接拿它跟 35 比永远不触发（2026-12-04 踩过）。这里统一乘回核数。
  const CORES = Math.max(1, (os.cpus() || []).length);
  const cfg = Object.assign({
    enabled: true,
    intervalMs: 2000,   // 采样间隔：2s 足够判「生成中」，又不会自己变成负载
    busyCpu: 35,        // 单核口径 ≥ 35% ⇒ 记一次「忙」
    idleCpu: 15,        // 单核口径 ≤ 15% ⇒ 记一次「闲」
    busyHits: 2,        // 连续 2 次忙才切档，躲开单次抖动
    idleHits: 3,        // 连续 3 次闲才回档
    probe: false        // 帧率体检开关：true 时按 probeAt 时刻自动量一轮
  }, (ctx.machine && ctx.machine.perf) || {});

  // 0. 启动参数（必须在 app ready 之前 append；本模块在 main.js 顶层 require，天然早于 ready）
  //    默认不关 GPU 光栅化 —— 见文件头那段 A/B 留档。
  try {
    if (cfg.gpuRaster === false) {
      app.commandLine.appendSwitch('disable-gpu-rasterization');
      console.log('[perf] 按机器配置关闭 GPU 光栅化（perf.gpuRaster=false）');
    }
  } catch (e) { /* 可静默：启动参数加不上就按 Chromium 默认走，不影响功能 */ }

  if (!cfg.enabled) return { state: function () { return { busy: false, at: Date.now(), metrics: [] }; } };

  let busy = false;
  let hits = 0;
  let cools = 0;
  let timer = null;

  // 1. 采一帧进程表：只留判断要用的字段（pid / 类型 / 单核口径 CPU% / 内存 MB）
  function metrics() {
    let rows = [];
    try { rows = app.getAppMetrics() || []; } catch (e) { return []; }   // 可静默：拿不到指标就按「不忙」处理
    return rows.map(function (m) {
      const raw = (m.cpu && typeof m.cpu.percentCPUUsage === 'number') ? m.cpu.percentCPUUsage : 0;
      return {
        pid: m.pid,
        type: String(m.type || ''),
        cpu: Math.round(raw * CORES * 10) / 10,      // 还原成单核口径
        memMB: Math.round(((m.memory && m.memory.workingSetSize) || 0) / 1024)
      };
    });
  }

  function state() {
    return { busy: busy, at: Date.now(), metrics: metrics() };
  }

  // 2. 广播给所有「窗口级」webContents（webview 是独立合成层，不参与宿主减负）
  function broadcast() {
    let all = [];
    try { all = webContents.getAllWebContents() || []; } catch (e) { return; }   // 可静默：枚举失败说明进程正在退，下一拍再发
    for (let i = 0; i < all.length; i += 1) {
      const wc = all[i];
      if (!wc || wc.isDestroyed()) continue;
      let type = '';
      try { type = wc.getType(); } catch (e) { continue; }   // 可静默：webContents 已失效，跳过这一个
      if (type !== 'window') continue;
      try { wc.send('perf:state', { busy: busy, at: Date.now() }); } catch (e) { /* 可静默：单个窗口坏掉不影响别的窗口 */ }
    }
  }

  // 3. 采样窗口是否在前台：后台窗口不必参与 busy 判定，也不重复广播
  function tick() {
    const rows = metrics();
    const tabs = rows.filter(function (r) { return r.type === 'Tab'; });
    let maxCpu = 0;
    for (let i = 0; i < tabs.length; i += 1) if (tabs[i].cpu > maxCpu) maxCpu = tabs[i].cpu;

    if (maxCpu >= cfg.busyCpu) { hits += 1; cools = 0; }
    else if (maxCpu <= cfg.idleCpu) { cools += 1; hits = 0; }
    else { hits = 0; cools = 0; }

    if (!busy && hits >= cfg.busyHits) {
      busy = true;
      log('[perf] 进入繁忙档（渲染进程峰值 ' + maxCpu + '% 单核口径）→ 宿主装饰动效暂停 / 毛玻璃降级');
      broadcast();
    } else if (busy && cools >= cfg.idleHits) {
      busy = false;
      log('[perf] 回到常态档（渲染进程峰值 ' + maxCpu + '%）');
      broadcast();
    }
  }

  try {
    ipcMain.handle('perf:get', function () { return state(); });
  } catch (e) { /* 可静默：通道已存在说明热重载重复注册，保留先注册的那份即可 */ }

  // ---------- 帧率体检（诊断用，perf.probe=true 才跑） ----------
  // 目的：分清「宿主窗口掉帧」和「某个 webview 内部掉帧」。两者修法完全不同。
  // 做法：对每个 webContents 用 CDP 注入一段 rAF 采样，量 3 秒真实帧间隔 + 布局/样式重算增量。
  const PROBE_EXPR = function (ms) {
    return '(function(){return new Promise(function(res){' +
      'var ts=[],last=performance.now(),end=last+' + ms + ';' +
      'function step(){var now=performance.now();ts.push(now-last);last=now;' +
      'if(now<end){requestAnimationFrame(step);}else{' +
      'ts.sort(function(a,b){return a-b;});var n=ts.length,sum=0,i;' +
      'for(i=0;i<n;i++)sum+=ts[i];' +
      'var over=0;for(i=0;i<n;i++)if(ts[i]>50)over++;' +
      'res({frames:n,avg:+(sum/n).toFixed(1),p50:+ts[Math.floor(n*0.5)].toFixed(1),' +
      'p95:+ts[Math.floor(n*0.95)].toFixed(1),max:+ts[n-1].toFixed(1),over50:over});' +
      '}}requestAnimationFrame(step);});})()';
  };

  function probeOne(wc, label, ms) {
    return new Promise(function (resolve) {
      if (!wc || wc.isDestroyed()) return resolve(null);
      const dbg = wc.debugger;
      let attachedHere = false;
      try {
        if (!dbg.isAttached()) { dbg.attach('1.3'); attachedHere = true; }
      } catch (e) { return resolve({ label: label, error: 'dbg-attach: ' + ((e && e.message) || e) }); }
      const before = {};
      const done = function (payload) {
        if (attachedHere) { try { dbg.detach(); } catch (e) { /* 可静默：已断开 */ } }
        resolve(payload);
      };
      dbg.sendCommand('Performance.enable', {})
        .then(function () { return dbg.sendCommand('Performance.getMetrics'); })
        .then(function (m) {
          (m.metrics || []).forEach(function (x) { before[x.name] = x.value; });
          return dbg.sendCommand('Runtime.evaluate', {
            expression: PROBE_EXPR(ms), awaitPromise: true, returnByValue: true, timeout: ms + 5000
          });
        })
        .then(function (r) {
          const v = (r && r.result && r.result.value) || null;
          return dbg.sendCommand('Performance.getMetrics').then(function (m2) {
            const after = {};
            (m2.metrics || []).forEach(function (x) { after[x.name] = x.value; });
            const d = function (k) { return Math.round(((after[k] || 0) - (before[k] || 0)) * 100) / 100; };
            done({
              label: label,
              frames: v && v.frames, avg: v && v.avg, p50: v && v.p50, p95: v && v.p95, max: v && v.max, over50: v && v.over50,
              layout: d('LayoutCount'), style: d('RecalcStyleCount'), taskMs: Math.round(d('TaskDuration') * 1000)
            });
          });
        })
        .catch(function (e) { done({ label: label, error: 'probe: ' + ((e && e.message) || e) }); });
    });
  }

  // ---------- IPC 通道计时（诊断用，perf.probe=true 才装） ----------
  // 目的：主进程事件循环实测最大堵塞 4474ms、15 秒里堵 5971ms，但宿主渲染层 163fps 不掉帧。
  //   ⇒ 用户「点了没反应」= 主进程被同步调用占住，IPC 排队。这里给每个 handler 计时，直接点名。
  // ⚠ 必须在本模块被 require 时立刻装（本模块在 main.js 里前移到第一个 ipc 域之前），否则前面的通道量不到。
  //   阈值 120ms：低于这个的累计延迟用户感知不到；超了就是肉眼可见的「点一下愣一下」。
  const IPC_SLOW = (typeof cfg.ipcSlowMs === 'number') ? cfg.ipcSlowMs : 120;
  const ipcStat = {};

  function wrapIpcTiming() {
    if (!ipcMain || typeof ipcMain.handle !== 'function') return;
    if (ipcMain.__perfWrapped) return;
    const rawHandle = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = function (channel, fn) {
      return rawHandle(channel, function () {
        const t0 = Date.now();
        let ret;
        try {
          ret = fn.apply(this, arguments);
        } catch (e) {
          log('[perf][ipc] ' + channel + ' 抛错（' + (Date.now() - t0) + 'ms）：' + ((e && e.message) || e));
          throw e;
        }
        const cost = Date.now() - t0;
        if (cost >= IPC_SLOW) {
          ipcStat[channel] = (ipcStat[channel] || 0) + 1;
          log('[perf][ipc] ' + channel + ' 同步阻塞 ' + cost + 'ms');
        }
        if (ret && typeof ret.then === 'function') {
          return ret.then(function (v) {
            const c2 = Date.now() - t0;
            if (c2 >= 300) log('[perf][ipc] ' + channel + ' 异步总耗时 ' + c2 + 'ms');
            return v;
          }, function (e) {
            log('[perf][ipc] ' + channel + ' 失败（' + (Date.now() - t0) + 'ms）：' + ((e && e.message) || e));
            throw e;
          });
        }
        return ret;
      });
    };
    ipcMain.__perfWrapped = true;
  }


  // ---------- 主进程事件循环延迟（诊断用，perf.probe=true 才跑） ----------
  // 目的：宿主窗口帧率实测 163fps 完全流畅，那「点了没反应」只能出在主进程。
  //   主进程一旦被同步 IO / 大 JSON / execSync 堵住，所有 IPC 都要排队，渲染层拿不到结果就不更新画面。
  //   这里用 20ms 心跳量真实抖动：lag > 80ms 记一次长堵，每轮报最大值与总和。
  let lagTimer = null;
  let lagPeak = 0;
  let lagTotal = 0;
  let lagHits = 0;
  let lagCount = 0;

  function startLagProbe() {
    let last = Date.now();
    lagTimer = setInterval(function () {
      const now = Date.now();
      const lag = now - last - 20;
      last = now;
      if (lag < 0) return;
      lagCount += 1;
      if (lag > lagPeak) lagPeak = lag;
      if (lag >= 80) { lagHits += 1; lagTotal += lag; }
    }, 20);
    setInterval(function () {
      if (!lagCount) return;
      log('[perf] 主进程事件循环：' + lagCount + ' 拍 / 最大堵塞 ' + lagPeak + 'ms / ≥80ms 的长堵 ' + lagHits + ' 次（合计 ' + lagTotal + 'ms）');
      lagPeak = 0; lagTotal = 0; lagHits = 0; lagCount = 0;
    }, 15000);
  }

  // 依次量：宿主窗口 + 所有 webview（一次只 attach 一个，避免互相抢 debugger）
  function probeAll(ms) {
    let all = [];
    try { all = webContents.getAllWebContents() || []; } catch (e) { log('[perf] probe 枚举失败'); return Promise.resolve(); }
    const targets = [];
    const seen = [];
    for (let i = 0; i < all.length; i += 1) {
      const wc = all[i];
      if (!wc || wc.isDestroyed()) { seen.push('(destroyed)'); continue; }
      let type = '';
      try { type = wc.getType(); } catch (e) { continue; }   // 可静默：已失效的 webContents
      let url = '';
      try { url = wc.getURL() || ''; } catch (e) { url = ''; }   // 可静默：取不到 URL 就只报类型
      let pid = -1;
      try { pid = wc.getOSProcessId(); } catch (e) { pid = -1; }   // 可静默：部分 target 无独立进程
      seen.push(type + '#' + pid + ' ' + (url ? url.replace(/^https?:\/\//, '').slice(0, 40) : '(blank)'));
      // 宿主窗口与所有子 webview 都量：卡在哪一层只能靠这个分清
      if (type === 'window' || type === 'webview' || type === 'browserView') {
        targets.push({ wc: wc, label: type + '#' + pid + '|' + (url ? url.replace(/^https?:\/\//, '').slice(0, 44) : '(blank)') });
      }
    }
    log('[perf] webContents 清单（' + all.length + ' 个）：');
    seen.forEach(function (s) { log('[perf]   - ' + s); });
    return targets.reduce(function (chain, t) {
      return chain.then(function () {
        return probeOne(t.wc, t.label, ms).then(function (r) {
          if (!r) return;
          if (r.error) { log('[perf]   ' + r.label + ' → 量不到（' + r.error + '）'); return; }
          log('[perf]   ' + r.label + ' → ' + r.frames + ' 帧 / avg ' + r.avg + 'ms / p95 ' + r.p95 + 'ms / max ' + r.max + 'ms / >50ms ' + r.over50 + ' 帧' +
            ' | 布局 ' + r.layout + ' 次 · 样式重算 ' + r.style + ' 次 · 主线程 ' + r.taskMs + 'ms');
        });
      });
    }, Promise.resolve());
  }

  // 抓 CPU profile：走 CDP 的 Profiler 域，不依赖 --remote-debugging-port
  function captureProfile(tag, ms) {
    const fs = require('fs');
    const path = require('path');
    const BrowserWindow = ctx.BrowserWindow;
    const win = BrowserWindow && BrowserWindow.getAllWindows ? BrowserWindow.getAllWindows()[0] : null;
    if (!win || !win.webContents) { log('[perf] 抓 profile 失败：拿不到主窗口'); return; }
    const wc = win.webContents;
    const dbg = wc.debugger;
    try {
      if (!dbg.isAttached()) dbg.attach('1.3');
    } catch (e) { log('[perf] debugger 附着失败: ' + ((e && e.message) || e)); return; }
    const send = function (method, params) {
      return dbg.sendCommand(method, params || {});
    };
    send('Profiler.enable')
      .then(function () { return send('Profiler.setSamplingInterval', { interval: 500 }); })
      .then(function () { return send('Profiler.start'); })
      .then(function () {
        return new Promise(function (res) { setTimeout(res, ms); });
      })
      .then(function () { return send('Profiler.stop'); })
      .then(function (r) {
        const out = path.join(ctx.DATA_HOME || __dirname, 'perf-profile-' + tag + '-' + Date.now() + '.cpuprofile');
        fs.writeFileSync(out, JSON.stringify(r.profile), 'utf8');
        log('[perf] CPU profile 已保存：' + out);
        // 顺手算 top self-time，日志里直接能看
        try {
          const byId = {};
          (r.profile.nodes || []).forEach(function (n) { byId[n.id] = n; });
          const self = {};
          const dt = r.profile.timeDeltas || [];
          const samples = r.profile.samples || [];
          for (let i = 0; i < samples.length; i += 1) {
            const n = byId[samples[i]];
            if (!n) continue;
            const key = (n.callFrame.functionName || '(anonymous)') + ' @ ' + (n.callFrame.url || '').split('/').slice(-1)[0] + ':' + n.callFrame.lineNumber;
            self[key] = (self[key] || 0) + (dt[i] || 0);
          }
          const top = Object.keys(self).sort(function (a, b) { return self[b] - self[a]; }).slice(0, 12);
          log('[perf] profile top self-time：');
          top.forEach(function (k) { log('[perf]   ' + (self[k] / 1000).toFixed(0) + 'ms  ' + k); });
        } catch (e) { log('[perf] profile 汇总失败: ' + ((e && e.message) || e)); }
        try { dbg.detach(); } catch (e) { /* 可静默：已断开 */ }
      })
      .catch(function (e) {
        log('[perf] 抓 profile 出错: ' + ((e && e.message) || e));
        try { dbg.detach(); } catch (x) { /* 可静默：已断开 */ }
      });
  }

  function start() {
    timer = setInterval(tick, cfg.intervalMs);
    setTimeout(function () { tick(); }, 3000);   // 启动 3s 后才判，别把「启动期装载」误当成生成繁忙
    log('[perf] 守卫已启动（阈值 ' + cfg.busyCpu + '% 单核口径 / 间隔 ' + cfg.intervalMs + 'ms / 核数 ' + CORES + '）');
    // 诊断开关（机器配置 perf.profile=true）：抓主窗口 8s CPU profile，确认「卡顿花在哪个函数」。
    if (cfg.profile === true) {
      setTimeout(function () { captureProfile('main', 8000); }, 40000);
    }
    // 帧率体检（perf.probe=true）：分别在 20s / 75s 各量一轮 3 秒，覆盖「启动稳态」和「用户在用时」
    if (cfg.probe === true) {
      startLagProbe();
      const atMs = Array.isArray(cfg.probeAt) && cfg.probeAt.length ? cfg.probeAt : [20000, 75000];
      atMs.forEach(function (t, idx) {
        setTimeout(function () {
          log('[perf] ===== 帧率体检 #' + (idx + 1) + '（' + t / 1000 + 's） =====');
          probeAll(3000).then(function () { log('[perf] ===== 体检结束 ====='); });
        }, t);
      });
    }
  }

  // ⚠ 必须在 require 时立刻装（不能等 app ready）：本模块在 main.js 里排第一个 ipc 域之前，
  //   这样后面 28 个 ipc 域的 handler 全都能被计时；等到 ready 再装就只能量到一半。
  if (cfg.probe === true) wrapIpcTiming();

  app.whenReady().then(start).catch(function (e) { log('[perf] 守卫启动失败: ' + ((e && e.message) || e)); });

  return {
    stop: function () { if (timer) clearInterval(timer); timer = null; },
    state: state
  };
};
