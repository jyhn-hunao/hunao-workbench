// ipc/office-pdf.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 20）
//
// 把 Office / WPS 文档转成 PDF，供预览面板内嵌显示（2026-10-13 加）。
// 真正干活的是 外壳\scripts\office2pdf.ps1（PowerShell + COM 调 Word/WPS）；这里只做三件事：
//   ① 同文件并发去重（officeJobs：同一个文件连点两次只转一次）；
//   ② 产物落在临时目录 kun-office-pdf，进程退出时清一次（officeSweep）；
//   ③ 通道 kun:file:toPdf —— 只接受**绝对路径**，不夹目录（预览面板本来就能浏览任意盘）。
//
// ⚠ __dirname 在 ipc/ 下是 外壳\ipc → 用 ctx.shellDir 拼 scripts\office2pdf.ps1。
// ⚠ crypto 必须本模块 require：裸 crypto 会拿到全局 WebCrypto，没有 createHash（缓存键算不出来）。

const crypto = require('crypto');

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const fs = ctx.fs;
  const path = ctx.path;
  const os = ctx.os;
  const spawn = ctx.spawn;
  const spawnSync = ctx.spawnSync;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const shellDir = ctx.shellDir;

  // ============ 通用：Office / WPS 文档 → PDF（预览面板内嵌显示用，2026-10-13 加）============
  // 为什么这么做：Chromium 内核渲染不了 doc/docx/xls/xlsx/ppt/pptx，但**能渲染 PDF**（内核自带阅读器）。
  //   本机装了 Microsoft Office ⇒ 借它的 COM 转一次 PDF，交给内核阅读器显示 ⇒ 版式是 Office 自己排的，最接近原样。
  // 缓存：结果按「绝对路径 + 大小 + 修改时间」算 sha1，落在 %TEMP%\kun-office-pdf\；同一个文件第二次打开直接命中
  //   （几百毫秒），不再起 Office。改过文件（大小或时间变了）⇒ 哈希变了 ⇒ 自动重转，不会看到旧版。
  // 失败（.wps/.et/.dps 这类 WPS 私有格式 MS Office 打不开、或本机没装 Office）⇒ 明确回报错误，
  //   预览层退回「用系统默认程序打开」的卡片，绝不白屏、绝不静默失败。
  const OFFICE_PDF_DIR = path.join(os.tmpdir(), 'kun-office-pdf');
  const OFFICE_PS1 = path.join(shellDir, 'scripts', 'office2pdf.ps1');
  const OFFICE_KIND = {
    doc: 'word', docx: 'word', rtf: 'word', odt: 'word', wps: 'word',
    xls: 'excel', xlsx: 'excel', ods: 'excel', et: 'excel',
    ppt: 'ppt', pptx: 'ppt', odp: 'ppt', dps: 'ppt'
  };
  const officeJobs = {};          // key → Promise：同一个文件并发点两次只转一次
  let officeSwept = false;

  // 顺手清缓存：整个进程生命周期做一次，删掉 14 天没动过的（别让它无声长大）
  function officeSweep() {
    if (officeSwept) return;
    officeSwept = true;
    try {
      const cut = Date.now() - 14 * 24 * 3600 * 1000;
      fs.readdirSync(OFFICE_PDF_DIR).forEach(function (f) {
        try {
          const p = path.join(OFFICE_PDF_DIR, f);
          if (fs.statSync(p).mtimeMs < cut) fs.unlinkSync(p);
        } catch (e) { warnOnce("main", e) }
      });
    } catch (e) { warnOnce("main", e) }
  }

  function officeToPdf(src) {
    const ext = (path.extname(src).slice(1) || '').toLowerCase();
    const kind = OFFICE_KIND[ext];
    if (!kind) return Promise.resolve({ ok: false, err: '不是可转换的 Office 格式：.' + ext });
    let st = null;
    try { st = fs.statSync(src); } catch (e) { return Promise.resolve({ ok: false, err: '读不到文件：' + src }); }
    if (!st.isFile()) return Promise.resolve({ ok: false, err: '不是文件：' + src });
    if (st.size > 200 * 1024 * 1024) return Promise.resolve({ ok: false, err: '文件过大（>200MB），不做转换预览' });

    const key = crypto.createHash('sha1')
      .update(src.toLowerCase() + '|' + st.size + '|' + st.mtimeMs).digest('hex');
    const out = path.join(OFFICE_PDF_DIR, key + '.pdf');
    try { if (fs.statSync(out).size > 0) return Promise.resolve({ ok: true, pdf: out, cached: true }); }
    catch (e) { warnOnce("main", e) }
    if (officeJobs[key]) return officeJobs[key];

    officeSweep();
    const job = new Promise(function (resolve) {
      let settled = false;
      const finish = function (r) { if (!settled) { settled = true; resolve(r); } };
      try { fs.mkdirSync(OFFICE_PDF_DIR, { recursive: true }); }
      catch (e) { return finish({ ok: false, err: '建不了缓存目录：' + e.message }); }
      if (!fs.existsSync(OFFICE_PS1)) return finish({ ok: false, err: '缺少转换脚本 scripts\\office2pdf.ps1' });

      let ch = null;
      try {
        ch = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', OFFICE_PS1, '-In', src, '-Out', out, '-Kind', kind], { windowsHide: true });
      } catch (e) { return finish({ ok: false, err: '起不来 PowerShell：' + e.message }); }

      let so = '', se = '';
      if (ch.stdout) ch.stdout.on('data', function (d) { so += d.toString(); });
      if (ch.stderr) ch.stderr.on('data', function (d) { se += d.toString(); });
      // 90 秒兜底：Office 偶尔会卡在激活/字体对话框上，别让面板一直转圈
      const timer = setTimeout(function () { try { ch.kill(); } catch (e) { warnOnce("main", e) } }, 90000);
      ch.on('error', function (e) { clearTimeout(timer); finish({ ok: false, err: 'PowerShell 起不来：' + e.message }); });
      ch.on('close', function () {
        clearTimeout(timer);
        let size = 0;
        try { size = fs.statSync(out).size; } catch (e) { size = 0; }
        if (size > 0) return finish({ ok: true, pdf: out });
        const detail = String(se || so || '').replace(/\s+/g, ' ').trim().slice(0, 240);
        finish({ ok: false, err: '转成 PDF 失败（' + kind + '）' + (detail ? '：' + detail : '') });
      });
    }).then(function (r) { delete officeJobs[key]; return r; });

    officeJobs[key] = job;
    return job;
  }

  // p 必须是绝对路径（渲染层给的是文件树里的真实路径）；这里不夹目录 —— 预览面板本来就能浏览任意盘
  ipcMain.handle('kun:file:toPdf', function (e, p) {
    const t = String(p == null ? '' : p).trim();
    if (!t) return { ok: false, err: '空路径' };
    if (!path.isAbsolute(t)) return { ok: false, err: '需要绝对路径' };
    return officeToPdf(t);
  });

  return {};
};