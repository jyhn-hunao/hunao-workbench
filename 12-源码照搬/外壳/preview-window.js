// preview-window.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 16）
//
// 「手机预览」：按 界面预览\打开*.bat 的配方，把线上站点（教师端 / 家长端 / 管理后台…）
// 开成手机尺寸的独立预览窗口。2026-09-23 改版：窗口打开的是**本地包装页**
// （127.0.0.1:PREVIEW_PORT），包装页里 iframe 嵌线上站点——这样才有统一的顶栏与「钉住」按钮。
//
// 自持状态：PREVIEW_PIDS（which → pid）/ PREVIEW_PINNED（which → 是否钉住）/ previewServer。
// 端口被占（同时开了两份工作台）时只记一条日志、本实例不提供包装页，不抛错。
//
// ⚠ ipc/OA.js 通过 ctx 拿 PREVIEW_ROOT / PREVIEW_PORT / PREVIEW_APPS / PREVIEW_PIDS / PREVIEW_PINNED
//   与 startPreviewServer / findBrowser / doPinPreview —— 改这里要同步改 main.js 的 require 参数。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const http = ctx.http;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const machinePort = ctx.machinePort;

  // ---- 「手机预览」：按 界面预览\打开*.bat 的配方把线上站点开成手机尺寸独立窗口（2026-09-18）----
  // 为什么要单开一条 IPC：面板点击走 shell.openExternal，只能呼出系统默认浏览器 ——
  // 既做不到 400×830 的手机窗口，也做不到「独立配置目录记住登录」（每次都要重新登录）。
  // ★ 2026-09-23 改版：窗口打开的是**本地包装页**（127.0.0.1:PREVIEW_PORT），包装页里 iframe 嵌线上站点，
  //   顶部左侧有一个 📌 置顶按钮 —— 按钮在窗口**内部**（不占场景面板），点它调本地 /api/pin → SetWindowPos 置顶。
  //   为什么包装页：外部浏览器 --app= 窗口没有"往窗口里加按钮"的通道，只能往页面内容里注入；
  //   包装页同时保留独立配置目录（--user-data-dir 不变，登录照样记住）。
  const PREVIEW_ROOT = '<资料库>';
  const PREVIEW_PORT = Number(process.env.PREVIEW_PORT || machinePort('preview', 31240));
  const PREVIEW_APPS = {
    parent: { name: '家长端', url: 'http://example.com:8082/', x: 70, y: 60 },
    teacher: { name: '教师端', url: 'http://example.com:8081/', x: 510, y: 60 },
    // ★ 2026-09-28 新增「教务端」＝教务后台**手机版 H5**（挂在 8083 的 /m/ 子路径，不是独立端口）
    jiaowu: { name: '教务端', url: 'http://example.com:8083/m/', x: 950, y: 60 }
  };
  // ★ 2026-09-23 「置顶」：记住每个端最近一次打开的预览窗口 pid，切换置顶时按 pid 找窗口
  const PREVIEW_PIDS = {};   // which -> pid（每次打开都覆盖；窗口关了 pid 就失效，pin 会返回"找不到"）
  let PREVIEW_PINNED = {};   // which -> true/false（包装页按钮状态回显用）
  let previewServer = null;

  // 包装页 HTML：顶部一条**顶栏**（右侧 📌 置顶按钮，紧挨系统缩小/放大/关闭那排按钮的下方）+ 下方 iframe 嵌线上站点。
  // 2026-09-23 按反馈改：按钮不悬浮（悬浮会挡 iframe 内容），而是做进顶栏 —— 顶栏右侧就是"缩小按键旁边"。
  // 系统窗口按钮画在系统标题栏（页面内容上方），本页顶栏贴在标题栏正下方，按钮放顶栏右端，视觉上紧挨那排按钮。
  function previewShellHtml(which) {
    const app = PREVIEW_APPS[String(which)] || PREVIEW_APPS.parent;
    return `<!DOCTYPE html>
  <html lang="zh-CN">
  <head>
  <meta charset="utf-8">
  <title>${app.name} · 预览</title>
  <style>
    html, body { margin:0; padding:0; height:100%; background:#fff; overflow:hidden; }
    #bar {
      position:fixed; left:0; right:0; top:0; height:34px; z-index:9999;
      display:flex; align-items:center; justify-content:flex-end; gap:8px;
      padding:0 8px; box-sizing:border-box;
      background:linear-gradient(180deg,#f5f5f5,#e9e9e9);
      border-bottom:1px solid rgba(0,0,0,.12);
      -webkit-app-region:no-drag;
    }
    #barTitle {
      margin-right:auto; font-size:12px; color:#666;
      font-family:"Microsoft YaHei",sans-serif; user-select:none;
    }
    #pinBtn {
      display:flex; align-items:center; gap:4px;
      padding:4px 10px; font-size:12px; line-height:1;
      font-family:"Microsoft YaHei",sans-serif; cursor:pointer;
      background:#fff; color:#555;
      border:1px solid rgba(0,0,0,.22); border-radius:999px;
      box-shadow:0 1px 2px rgba(0,0,0,.12);
      user-select:none; -webkit-user-select:none;
    }
    #pinBtn:hover { background:#fafafa; color:#333; }
    #pinBtn.on { background:#f59e0b; border-color:#d97706; color:#fff; box-shadow:0 1px 6px rgba(217,119,6,.45); }
    iframe { position:fixed; left:0; right:0; top:34px; bottom:0; width:100%; height:calc(100% - 34px); border:0; }
  </style>
  </head>
  <body>
  <div id="bar">
    <span id="barTitle">${app.name} · 预览</span>
    <button id="pinBtn" title="置顶预览窗口（浮在最上层，边聊天边看）">📌 置顶</button>
  </div>
  <iframe src="${app.url}" allow="geolocation; camera; microphone"></iframe>
  <script>
  (function () {
    var btn = document.getElementById('pinBtn');
    var on = false;
    function paint() { btn.classList.toggle('on', on); btn.textContent = on ? '📌 已置顶' : '📌 置顶'; }
    function setState(s) { on = !!s; paint(); }
    function callPin(next) {
      fetch('http://127.0.0.1:${PREVIEW_PORT}/api/pin?which=${which}&on=' + (next ? 1 : 0))
        .then(function (r) { return r.json(); })
        .then(function (d) { if (d && d.ok) setState(!!d.pinned); })
        .catch(function () { /* 服务不在（GUI 已关）就不动状态 */ });
    }
    btn.addEventListener('click', function () { callPin(!on); });
    // 打开时回显主进程记住的置顶状态（同一窗口重开 / 从面板重开都准）
    fetch('http://127.0.0.1:${PREVIEW_PORT}/api/pin-state?which=${which}')
      .then(function (r) { return r.json(); })
      .then(function (d) { if (d && d.ok) setState(!!d.pinned); })
      .catch(function () { /* 同上：服务不在就保持默认未置顶 */ });
  })();
  </script>
  </body>
  </html>`;
  }

  // 本地预览服务：出包装页 + /api/pin + /api/pin-state（跨域放开，因为包装页 fetch 自带的 origin）
  function startPreviewServer() {
    if (previewServer) return;
    previewServer = http.createServer(function (req, res) {
      const u = decodeURIComponent((req.url || '/').split('?')[0]);
      const q = (req.url || '').split('?')[1] || '';
      const get = (k) => { const m = new RegExp('[?&]' + k + '=([^&]*)').exec('?' + q); return m ? decodeURIComponent(m[1]) : ''; };
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (u === '/api/pin') {
        const which = get('which');
        const on = get('on') === '1';
        const app = PREVIEW_APPS[which];
        if (!app) { res.writeHead(400); res.end('bad which'); return; }
        doPinPreview(which, on).then(function (r) {
          res.writeHead(r.ok ? 200 : 409, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(r));
        }).catch(function (ex) {
          res.writeHead(500); res.end(JSON.stringify({ ok: false, err: String((ex && ex.message) || ex) }));
        });
        return;
      }
      if (u === '/api/pin-state') {
        const which = get('which');
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, pinned: !!PREVIEW_PINNED[which], pid: PREVIEW_PIDS[which] || 0 }));
        return;
      }
      const which = u.replace(/^\//, '').replace(/\.html$/, '');
      if (PREVIEW_APPS[which]) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(previewShellHtml(which));
        return;
      }
      res.writeHead(404); res.end('not found');
    });
    // ★ 2026-09-26：同机多壳（dev 工作台 + 安装版）时端口只能被一个占住 —— 占不到就**安静退让**，
    //   别抛未捕获的 EADDRINUSE（那会弹「DSH 引擎 出错」框，实测被多开实例触发过）。
    previewServer.on('error', function (e) {
      log('[preview] 端口 ' + PREVIEW_PORT + ' 没占上（' + ((e && e.code) || e) + '）⇒ 本实例不提供预览包装页，'
        + '由已在跑的那个壳提供');
      previewServer = null;
    });
    previewServer.listen(PREVIEW_PORT, '127.0.0.1', function () {
      log('[preview] 预览包装页服务已就绪: http://127.0.0.1:' + PREVIEW_PORT + '/parent（教师端 /teacher）');
    });
  }
  // .bat 的浏览器查找顺序：Edge(x86) → Edge → Chrome → Chrome(x86) → Chrome(用户级)
  function findBrowser() {
    const cands = [
      process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft\\Edge\\Application\\msedge.exe'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft\\Edge\\Application\\msedge.exe'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Google\\Chrome\\Application\\chrome.exe'),
      process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Google\\Chrome\\Application\\chrome.exe'),
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe')
    ].filter(Boolean);
    for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (e) { warnOnce("main", e) } }
    return '';
  }
  // → ipc/OA.js（37 个通道已搬走）

  // ★ 2026-09-23 「置顶预览窗口」核心：按 pid 找窗口句柄，调 user32.SetWindowPos 切 HWND_TOPMOST/NOTOPMOST。
  // 为什么用 powershell：Node 里没有现成的 Win32 绑定；不引第三方依赖，调系统 PowerShell 一行脚本最稳。
  // 失败场景（返回 ok:false 但不算崩溃）：窗口已关（pid 无效）、或窗口还没有可见句柄（正在启动）。
  // 两个入口共用：① 包装页按钮 → 本地 /api/pin；② IPC oa:appWindow:pin（保留，面板侧万一要用）。
  function doPinPreview(which, wantPin) {
    return new Promise(function (resolve) {
      try {
        const app = PREVIEW_APPS[String(which)];
        if (!app) return resolve({ ok: false, err: '未知的预览端：' + which });
        const pid = PREVIEW_PIDS[String(which)];
        if (!pid) return resolve({ ok: false, err: '还没打开过' + app.name + '预览' });
        const ps = [
          '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
          `Add-Type @'
  using System;
  using System.Runtime.InteropServices;
  public class W {
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lp);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint f);
    public delegate bool EnumWindowsProc(IntPtr h, IntPtr lp);
  }
  '@
  $found = [IntPtr]::Zero
  $cb = [W+EnumWindowsProc]{ param($h, $lp)
    $p = 0
    [W]::GetWindowThreadProcessId($h, [ref]$p) | Out-Null
    if ($p -eq $env:pid) { $script:found = $h; return $false }
    return $true
  }
  [W]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
  if ($script:found -eq [IntPtr]::Zero) { Write-Output 'NO_WINDOW'; exit 0 }
  $top = if ($env:want -eq '1') { [IntPtr]-1 } else { [IntPtr]-2 }
  $r = [W]::SetWindowPos($script:found, $top, 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040)
  Write-Output ($(if ($r) { 'OK' } else { 'FAIL' }))`
        ];
        const { execFile } = require('child_process');
        execFile('powershell.exe', ps, { windowsHide: true, timeout: 12000, env: Object.assign({}, process.env, { pid: String(pid), want: wantPin ? '1' : '0' }) },
          (err, stdout) => {
            const out = String(stdout || '').trim();
            if (err && !out) return resolve({ ok: false, err: '置顶失败（powershell 未响应）' });
            if (out.indexOf('NO_WINDOW') >= 0) return resolve({ ok: false, err: '预览窗口已关闭（重新打开再置顶）' });
            if (out.indexOf('OK') < 0) return resolve({ ok: false, err: '置顶失败（窗口句柄未就绪？）' });
            PREVIEW_PINNED[String(which)] = wantPin;
            return resolve({ ok: true, pinned: wantPin, pid: pid });
          });
      } catch (ex) {
        return resolve({ ok: false, err: String((ex && ex.message) || ex) });
      }
    });
  }

  return {
    PREVIEW_ROOT: PREVIEW_ROOT,
    PREVIEW_PORT: PREVIEW_PORT,
    PREVIEW_APPS: PREVIEW_APPS,
    PREVIEW_PIDS: PREVIEW_PIDS,
    PREVIEW_PINNED: PREVIEW_PINNED,
    startPreviewServer: startPreviewServer,
    findBrowser: findBrowser,
    doPinPreview: doPinPreview,
  };
};