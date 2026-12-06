// ipc/sysinfo.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 25）
//
// 顶栏「负载胶囊」的取数：CPU% 用 os.cpus() 差值（零子进程），GPU 走一次 nvidia-smi（没卡就没有）。
// ★ 资源纪律：渲染层只在**窗口有焦点**时每 5 秒调一次 ⇒ 不在前台时这个 IPC 一次都不跑，
//   壳这边不起定时器、不养常驻进程。

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const os = ctx.os;
  const warnOnce = ctx.warnOnce;
  const spawn = ctx.spawn;

  // 2026-10-19（宿主）：「负载胶囊」取数 —— CPU% 用 os.cpus() 差值（零子进程），GPU 用 nvidia-smi 一次读数（约 40ms）。
  //   ★ 资源纪律：渲染层只在**窗口有焦点**时每 5 秒调一次 ⇒ 不在前台时这个 IPC 一次都不跑（不额外养进程/定时器）。
  let __loadCpuPrev = null;
  function loadCpuPercent() {
    const cpus = os.cpus() || [];
    let idle = 0, total = 0;
    for (const c of cpus) {
      const t = c.times || {};
      idle += t.idle || 0;
      total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
    }
    const prev = __loadCpuPrev;
    __loadCpuPrev = { idle, total };
    if (!prev) return null;                       // 第一次没有差值可算 ⇒ 返回 null，下次就有了
    const di = idle - prev.idle, dt = total - prev.total;
    return dt > 0 ? Math.max(0, Math.min(100, Math.round((1 - di / dt) * 100))) : null;
  }
  function nvidiaSmiOnce() {
    return new Promise((resolve) => {
      const exe = 'C:\\Windows\\System32\\nvidia-smi.exe';
      let out = '', done = false, cp = null;
      try { cp = spawn(exe, ['--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], { windowsHide: true }); }
      catch (e) { return resolve(null); }
      const t = setTimeout(() => { try { cp.kill(); } catch (e) { warnOnce("main", e) } if (!done) { done = true; resolve(null); } }, 3000);
      cp.stdout.on('data', (d) => { out += d; });
      cp.stderr.on('data', () => { /* 没 N 卡会往 stderr 写，忽略 */ });
      cp.on('error', () => { if (!done) { done = true; clearTimeout(t); resolve(null); } });
      cp.on('close', () => { if (done) return; done = true; clearTimeout(t); resolve(out); });
    });
  }
  // nvidia-smi 一次 spawn 约 130ms（Windows 的 CreateProcess 是同步的，直接堵主线程）。
  //   顶栏 5s 轮询、每次都真跑 ⇒ 每 5 秒固定卡一下（2026-12-04 实测 kun:sys:load 同步阻塞 138ms）。
  //   GPU 利用率不需要秒级精度，缓存 20s：省掉 3/4 的 spawn，显示不动但观感是「数字偶尔跳一格」。
  let gpuCache = { at: 0, raw: null };
  function nvidiaSmiCached() {
    if (gpuCache.at && Date.now() - gpuCache.at < 20000) return Promise.resolve(gpuCache.raw);
    return nvidiaSmiOnce().then(function (r) {
      gpuCache = { at: Date.now(), raw: r };
      return r;
    });
  }
  ipcMain.handle('kun:sys:load', async () => {
    const out = { ok: true, at: Date.now(), cpu: null, gpu: null };
    try { out.cpu = loadCpuPercent(); } catch (e) { warnOnce("main", e) }
    // 2026-10-20（宿主：顶栏加内存）—— os.totalmem/freemem ⇒ 已用百分比 + GB（零子进程）
    try {
      const tot = os.totalmem(), free = os.freemem();
      out.mem = { usedPct: Math.round((1 - free / tot) * 100), usedGB: Math.round((tot - free) / 1073741824 * 10) / 10, totalGB: Math.round(tot / 1073741824 * 10) / 10 };
    } catch (e) { warnOnce("main", e) }
    try {
      const raw = await nvidiaSmiCached();
      if (raw) {
        const p = String(raw).trim().split(/\r?\n/)[0].split(',').map((s) => s.trim());
        if (p.length >= 5 && p[1] !== '' && !isNaN(Number(p[1]))) {
          out.gpu = { name: p[0], util: Number(p[1]), temp: Number(p[2]), memUsed: Number(p[3]), memTotal: Number(p[4]) };
        }
      }
    } catch (e) { warnOnce("main", e) }
    return out;
  });

  return {};
};