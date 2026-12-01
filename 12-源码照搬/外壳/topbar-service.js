// topbar-service.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 17）
//
// 顶栏用到、但本身不是 IPC 的三组服务：
//   ① 人格待办 personaTodo*：唯一的真源是引擎侧的 _待办.md（人格会话、通道会话、人都能看/改），
//     ⛔ 不再写 dsh-pet 的 todos.json —— 两份数据必然对不上。
//   ② 顶栏跑脚本 topbarRun（同步）/ topbarRunAsync（异步）：都是「拿引擎 home 的环境变量跑工具脚本」。
//     ⛔ 压力灯那种每 90 秒一次的必须走异步版：spawnSync 会把主进程连整个窗口一起卡住。
//   ③ 最近文件夹 topbarRecentFolders：合并三个来源（跳转列表 / Windows Recent 的 .lnk / 注册表 TypedPaths），
//     按文件夹自己的最后修改时间排序，结果缓存 60 秒。
//
// ⚠ ipc/topbar.js 通过 ctx 拿这 9 个入口；engine-update.js 拿 topbarRunAsync —— 改这里要同步改 main.js。
// ⚠ __dirname 在模块里不是 外壳 → 一律用 ctx.shellDir。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const spawn = ctx.spawn;
  const spawnSync = ctx.spawnSync;
  const scriptEnv = ctx.scriptEnv;
  const petSvc = ctx.petSvc;
  const DSH_HOME = ctx.DSH_HOME;
  const shellDir = ctx.shellDir;
  const TOPBAR_ROOT = ctx.TOPBAR_ROOT;
  const TOPBAR_BK = ctx.TOPBAR_BK;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;

  // ---- 人格待办：_待办.md 是唯一真源（2026-11-27）----
  // dsh-pet 自带的 /todos 只在桌面面板里用；工作台顶栏与右键「待办」统一读写这张 Markdown。
  // 为什么用 Markdown：人格会话、通道会话、人自己都能看/改，dsh-pet 重启不会丢，也不产生第二份数据。
  function personaTodoFile() {
    let st = {};
    try { st = petSvc.getSettings() || {}; } catch (e) { st = {}; }
    const name = String((st.persona && st.persona.name) || '胡闹的大肥鱼');
    return path.join(DSH_HOME, '场景记忆', name, '_待办.md');
  }
  function personaTodoId(line, index) {
    return 'persona-' + crypto.createHash('sha1').update(String(line)).digest('hex').slice(0, 10) + '-' + index;
  }
  function readPersonaTodo() {
    const file = personaTodoFile();
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { ok: false, file, text: '', items: [], error: String((e && e.message) || e) }; }
    const lines = text.split(/\r?\n/);
    const items = [];
    lines.forEach(function (line, index) {
      const m = line.match(/^\s*- \[([ xX])\]\s*(.*)$/);
      if (!m) return;
      const done = m[1].toLowerCase() === 'x';
      const body = String(m[2] || '').replace(/\s+/g, ' ').trim();
      if (!body) return;
      items.push({
        kind: 'pet-todo', id: personaTodoId(line, index), date: '', from: '人格',
        status: done ? '已办' : '未办', text: body.slice(0, 220), file, done: done,
        line: line, lineNo: index,
      });
    });
    return { ok: true, file, text, items };
  }
  function writePersonaTodo(file, text) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text, 'utf8');
      return { ok: true };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }
  function personaTodoWrite(op, args) {
    const a = args || {};
    const current = readPersonaTodo();
    if (!current.ok) return { ok: false, error: '读不到 _待办.md：' + (current.error || current.file) };
    const file = current.file;
    const lines = current.text.split(/\r?\n/);
    const eol = current.text.includes('\r\n') ? '\r\n' : '\n';
    if (op === 'add') {
      const text = String(a.text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
      if (!text) return { ok: false, error: '空待办' };
      let body = current.text;
      if (!body.endsWith('\n') && !body.endsWith('\r')) body += eol;
      body += '- [ ] ' + text + eol;
      const w = writePersonaTodo(file, body);
      return w.ok ? { ok: true, id: personaTodoId('- [ ] ' + text, body.split(/\r?\n/).length - 2), text } : w;
    }
    const id = String(a.id || '');
    let hit = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (personaTodoId(lines[i], i) === id) { hit = i; break; }
    }
    if (hit < 0) return { ok: false, error: '待办已变化，刷新后再试' };
    if (op === 'toggle') {
      const done = !!a.done;
      lines[hit] = lines[hit].replace(/^(\s*- \[)[ xX](\])/,
        '$1' + (done ? 'x' : ' ') + '$2');
      const w = writePersonaTodo(file, lines.join(eol));
      return w.ok ? { ok: true, id: personaTodoId(lines[hit], hit), done } : w;
    }
    if (op === 'remove') {
      lines.splice(hit, 1);
      const w = writePersonaTodo(file, lines.join(eol));
      return w.ok ? { ok: true, removed: true } : w;
    }
    return { ok: false, error: 'unknown-op' };
  }

  // 跑 node 脚本：本体是 Electron，没有独立 node ⇒ 先试 ELECTRON_RUN_AS_NODE，失败再退回 PATH 上的 node
  function topbarRun(script, args, timeout) {
    const tries = [
      { exe: process.execPath, env: scriptEnv({ ELECTRON_RUN_AS_NODE: '1' }) },
      { exe: 'node', env: scriptEnv() }
    ];
    let last = '';
    for (const t of tries) {
      try {
        const r = spawnSync(t.exe, [script].concat(args || []), {
          encoding: 'utf8', windowsHide: true, timeout: timeout || 90000,
          env: t.env, maxBuffer: 16 * 1024 * 1024
        });
        const out = String(r.stdout || '') + String(r.stderr || '');
        if (r.status === 0 && String(r.stdout || '').length) return { ok: true, out: String(r.stdout) };
        last = out || ('exit ' + r.status);
      } catch (e) { last = String((e && e.message) || e); }
    }
    return { ok: false, out: last };
  }

  // 工作台 10 条常驻会话：sessionId → 属于哪个场景/面板（压力灯用它把裸会话名翻译成"我的哪块面板"）
  function topbarWorkbenchSessions() {
    const out = [];
    try {
      const dir = path.join(shellDir, 'scenarios');
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.json') || f.startsWith('_')) continue;
        let j = null;
        try { j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { continue; }
        for (const p of (Array.isArray(j.panels) ? j.panels : [])) {
          if (p && p.sessionId) out.push({ scene: j.title || j.id || f, panel: p.title || p.id || '', sessionId: p.sessionId });
        }
      }
    } catch (e) { warnOnce("main", e) }
    return out;
  }

  // 异步版（压力灯每 90s 刷一次，**必须**用它）：⛔ spawnSync 是同步的，会把主进程连整个窗口的
  // IPC/拖拽一起卡住 —— 实测 ctx.mjs --all 要 0.3s，那就是每 90 秒卡 0.3 秒。异步则零感知。
  function topbarRunAsync(script, args, timeout) {
    return new Promise((resolve) => {
      const tries = [
        { exe: process.execPath, env: scriptEnv({ ELECTRON_RUN_AS_NODE: '1' }) },
        { exe: 'node', env: scriptEnv() }
      ];
      let last = '';
      const attempt = (i) => {
        if (i >= tries.length) return resolve({ ok: false, out: last });
        const t = tries[i];
        let out = '', settled = false, cp = null;
        try {
          cp = spawn(t.exe, [script].concat(args || []), { windowsHide: true, env: t.env });
        } catch (e) { last = String((e && e.message) || e); return attempt(i + 1); }
        const timer = setTimeout(() => { try { cp.kill(); } catch (e) { warnOnce("main", e) } }, timeout || 120000);
        cp.stdout.on('data', (d) => { out += d; });
        cp.stderr.on('data', (d) => { out += d; });
        cp.on('error', (e) => { if (settled) return; settled = true; clearTimeout(timer); last = String((e && e.message) || e); attempt(i + 1); });
        cp.on('close', (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (code === 0 && out) resolve({ ok: true, out });
          else { last = out || ('exit ' + code); attempt(i + 1); }
        });
      };
      attempt(0);
    });
  }

  // ⑦ 最近打开的文件夹（Windows 自己的"最近使用"记录，只读）
  //   主数据源：%APPDATA%\Microsoft\Windows\Recent\*.lnk —— Explorer 每打开一个文件/文件夹就写一条，按 .lnk 的 mtime 倒序。
  //   .lnk 的目标**直接从二进制里抠**（不依赖 COM/PowerShell，快且不弹窗）：
  //     先按 UTF-16LE 找 `X 00 : 00 \ 00`，再按 ANSI/GBK 找 `<盘根>:\`；抠出来用 fs 验证「存在且是目录」⇒ 自动滤掉最近打开的**文件**。
  //   结果缓存 60 秒，且只在用户点开 📁 胶囊时才跑（不常驻扫盘）。
  let topbarRecentCache = { at: 0, rows: [] };
  function topbarLnkTarget(p) {
    let buf = null;
    try { buf = fs.readFileSync(p); } catch (e) { return null; }
    if (buf.length < 80) return null;
    const cands = [];
    try {
      for (let i = 0; i + 6 < buf.length; i++) {                       // ① UTF-16LE：X 00 : 00 \ 00
        if (buf[i + 1] === 0 && buf[i + 2] === 0x3A && buf[i + 3] === 0 && buf[i + 4] === 0x5C && buf[i + 5] === 0) {
          let end = i;
          while (end + 1 < buf.length && !(buf[end] === 0 && buf[end + 1] === 0)) end += 2;
          const s = buf.slice(i, end).toString('utf16le');
          if (s.length > 3) cands.push(s);
          i = end;
        }
      }
      for (let i = 0; i + 3 < buf.length; i++) {                       // ② ANSI / GBK：<盘根>:\
        const c = buf[i];
        if (buf[i + 1] === 0x3A && buf[i + 2] === 0x5C && ((c >= 65 && c <= 90) || (c >= 97 && c <= 122))) {
          let end = i;
          while (end < buf.length && buf[end] !== 0 && buf[end] >= 0x20) end++;
          const seg = buf.slice(i, end);
          let s = '';
          try { s = new TextDecoder('gbk').decode(seg); } catch (e) { s = seg.toString('latin1'); }
          if (s.length > 3) cands.push(s);
          i = end;
        }
      }
    } catch (e) { warnOnce("main", e) }
    for (const c of cands) {
      const t = String(c).replace(/\0+$/, '').trim();
      if (!/^[A-Za-z]:\\/.test(t)) continue;
      try { if (fs.existsSync(t) && fs.statSync(t).isDirectory()) return t; } catch (e) { warnOnce("main", e) }
    }
    return null;
  }
  function topbarRecentFolders(limit) {
    const want = limit || 6;
    const now = Date.now();
    if (now - topbarRecentCache.at < 60000 && topbarRecentCache.rows.length) return topbarRecentCache.rows.slice(0, want);
    const cands = new Map();                       // 路径(小写) → { path, src, at }
    const add = (p, src) => {
      if (!p) return;
      const t = String(p).trim().replace(/[\u0000\s]+$/, '').replace(/\\+$/, '');
      if (!/^[A-Za-z]:\\/.test(t) || t.length > 240) return;
      let st = null;
      try { st = fs.statSync(t); } catch (e) { return; }     // 只留**真的还在**的目录（旧根路径会被自动滤掉）
      if (!st.isDirectory()) return;
      const k = t.toLowerCase();
      if (!cands.has(k)) cands.set(k, { path: t, src: src, at: st.mtimeMs });
    };
    // ① 主力：资源管理器跳转列表 —— 真正"最近打开过"的地方（Recent 里的 .lnk 常被清理工具删掉，所以不能只靠它）
    try {
      const ad = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Recent', 'AutomaticDestinations');
      for (const n of fs.readdirSync(ad)) {
        if (!/\.automaticDestinations-ms$/i.test(n)) continue;
        let buf = null;
        try { buf = fs.readFileSync(path.join(ad, n)); } catch (e) { continue; }
        const m = buf.toString('utf16le').match(/[A-Za-z]:\\[^\u0000-\u001f]{2,180}/g) || [];
        for (const s of m) add(s, '资源管理器最近');
      }
    } catch (e) { warnOnce("main", e) }
    // ② 补充：%APPDATA%\…\Recent\*.lnk（系统开着"显示最近使用的文件"时才有）
    try {
      const rd = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Recent');
      for (const n of fs.readdirSync(rd)) {
        if (!/\.lnk$/i.test(n)) continue;
        add(topbarLnkTarget(path.join(rd, n)), '最近使用');
      }
    } catch (e) { warnOnce("main", e) }
    // ③ 补充：地址栏里敲过的路径（注册表 TypedPaths，reg.exe 查一次，几十毫秒）
    try {
      const r = spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\TypedPaths'],
        { encoding: 'utf8', windowsHide: true, timeout: 8000 });
      for (const line of String((r && r.stdout) || '').split(/\r?\n/)) {
        const m = line.match(/REG_SZ\s+(.+)$/);
        if (m) add(m[1], '地址栏敲过');
      }
    } catch (e) { warnOnce("main", e) }
    // 排序：按**文件夹自己的最后修改时间**从新到旧（跳转列表里没有时间戳，这是最接近"最近用过"的可靠口径）
    const rows = Array.from(cands.values()).sort((a, b) => b.at - a.at).slice(0, want);
    topbarRecentCache = { at: now, rows };
    return rows;
  }

  return {
    personaTodoFile: personaTodoFile,
    personaTodoId: personaTodoId,
    readPersonaTodo: readPersonaTodo,
    writePersonaTodo: writePersonaTodo,
    personaTodoWrite: personaTodoWrite,
    topbarRun: topbarRun,
    topbarWorkbenchSessions: topbarWorkbenchSessions,
    topbarRunAsync: topbarRunAsync,
    topbarRecentFolders: topbarRecentFolders,
  };
};