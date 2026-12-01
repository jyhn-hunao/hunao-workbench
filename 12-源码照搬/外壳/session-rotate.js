// session-rotate.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 21）
//
// 「换会话」全套，一次说清：
//   ① 面板按钮（harness:rotate 通道）：写交接（默认从 transcript 摘录，秒级）→ 建新会话
//     → 场景 json 三字段 + 定位卡 + 身份索引改绑 → 旧会话真归档 → 写 reload-panels.cmd 让面板重载。
//   ② 到期自动换（每 5 分钟一 tick）：压力 ≥ 阈值 + 轮次 ≥ 下限 + 空闲 ≥ idleMin + 冷却期已过，全满足才动。
//     2026-11-30 收成只看 pet-ai：8 个场景共用一条主会话，按面板逐个判断会把一条压力滚成好几条新会话、
//     并把别的场景留成空白页。
//
// 四条硬约束（2026-11-12 五改）：
//   ① 互斥按 sceneId（同场景两块 AI 面板写同一份 json，绝不能并发）；
//   ② 超时用进程树杀（child.kill() 杀不掉孙子脚本，会留下「已判失败却还在改文件」的幽灵进程）；
//   ③ 阶段（1/3 交接 · 2/3 建会话 · 3/3 换绑）实时推给界面；
//   ④ 命令与参数写死，只接受场景 json 里真实登记的面板 id，不拼接用户输入。
//
// ⚠ toolNode / killTree 留在 main.js（mainSessionSvc 更早就按值传参了）→ 从 ctx 拿。
// ⚠ __dirname 在模块里不是 外壳 → 一律用 ctx.shellDir。

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const fs = ctx.fs;
  const path = ctx.path;
  const spawn = ctx.spawn;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const broadcast = ctx.broadcast;
  const scriptEnv = ctx.scriptEnv;
  const toolNode = ctx.toolNode;
  const killTree = ctx.killTree;
  const DSH_HOME = ctx.DSH_HOME;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;
  const shellDir = ctx.shellDir;

  function rotateLogStamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  // 2026-11-12 五改：日志改 JSONL（一行一个事件），并用 String() 兜底 ——
  //   旧 txt 里出现过 3 行只写 "undefined"，事后根本查不出卡在哪一步。
  //   现在能按 panel / stage / code 过滤；超过 1 MB 只留上一份，不再无限长。
  function rotateJournal(ev) {
    try {
      const f = path.join(SHELL_DATA_DIR, '换会话日志.jsonl');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      try {
        if (fs.statSync(f).size > 1024 * 1024) {
          try { fs.rmSync(f + '.prev', { force: true }); } catch (e) { warnOnce("main", e) }
          try { fs.renameSync(f, f + '.prev'); } catch (e) { warnOnce("main", e) }
        }
      } catch (e) { warnOnce("main", e) }
      const rec = Object.assign({ ts: rotateLogStamp() }, ev || {});
      for (const k of Object.keys(rec)) rec[k] = typeof rec[k] === 'string' ? rec[k] : String(rec[k]);
      fs.appendFileSync(f, JSON.stringify(rec) + '\r\n', 'utf8');
    } catch (e) { warnOnce("main", e) }
  }

  // 面板 → 场景。互斥锁用 sceneId 当 key：同一场景可能挂两块 AI 面板（程序开发 = 工作区 + 项目），
  //   它们写同一份 scenarios\*.json，并发点两个按钮必然互相覆盖（旧实现固定 .tmp 文件名更会直接踩踏）。
  function sceneInfoOf(panelId) {
    const dir = path.join(shellDir, 'scenarios');
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.json') || f.charAt(0) === '_') continue;
        const sc = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        for (const p of (sc.panels || [])) {
          if (p.type === 'harness' && String(p.id) === panelId) {
            return {
              sceneId: String(sc.id || f.replace(/\.json$/, '')),
              sceneName: String(sc.name || ''),
              boundId: String(p.sessionId || ''),
              file: f,
            };
          }
        }
      }
    } catch (e) { return null; }
    return null;
  }

  // 会话压力 / 轮次 / 最后落盘：自动换会话的判据（口径与 scripts/switch-session.mjs 的 pressures() 一致）。
  function sessionStatOf(sid) {
    const base = path.join(DSH_HOME, 'storages');
    try {
      for (const d of fs.readdirSync(base)) {
        const f = path.join(base, d, 'sessions', sid + '.json');
        if (!fs.existsSync(f)) continue;
        let rec = {};
        try { rec = (JSON.parse(fs.readFileSync(f, 'utf8')) || {}).record || {}; } catch (e) { return null; }
        const pv = rec.rows && rec.rows.contextPressure && rec.rows.contextPressure.val;
        const ts = rec.rows && rec.rows.sessionStats && rec.rows.sessionStats.val;
        let pct = null;
        if (pv) {
          const line = Math.floor((pv.contextWindow || 160000) * 0.8);
          const projected = pv.pressureTokens > 0
            ? Math.round(pv.pressureTokens + (pv.surfaceTokens || 0) - ((pv.sampledSurfaceTokens ?? pv.surfaceTokens) || 0))
            : Math.round(pv.surfaceTokens || 0);
          pct = Math.round(projected / line * 100);
        }
        let mtime = 0; try { mtime = fs.statSync(f).mtimeMs; } catch (e) { warnOnce("main", e) }
        return { pct: pct, turns: (ts && ts.turns) ?? null, mtime: mtime };
      }
    } catch (e) { return null; }
    return null;
  }

  // ---- 到期自动换会话（2026-11-12 用户要求「完全自动化」）----
  // 默认开：压力 ≥88% + ≥20 轮 + 空闲 ≥10 分钟 + 同面板 30 分钟冷却 + 每个 tick 最多换一个。
  // 关掉：外壳\data\自动换会话.json 里把 enabled 改成 false（文件不存在时按默认建一份，方便你改）。
  // 坏 JSON 只提示一次，5 分钟一 tick 别刷屏
  let AUTO_ROTATE_BAD = false;
  function autoRotateConfig() {
    const f = path.join(SHELL_DATA_DIR, '自动换会话.json');
    const def = { enabled: true, threshold: 88, minTurns: 20, idleMin: 10, cooldownMin: 30 };
    try {
      if (!fs.existsSync(f)) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, JSON.stringify(def, null, 2) + '\r\n', 'utf8');
        return def;
      }
      const c = Object.assign({}, def, JSON.parse(fs.readFileSync(f, 'utf8')) || {});
      // 手改也可能写错：超出范围就回默认，避免「0 轮 / 200%」把自动换会话变成随机行为
      c.threshold = (Number(c.threshold) >= 50 && Number(c.threshold) <= 100) ? Number(c.threshold) : def.threshold;
      c.minTurns = (Number(c.minTurns) >= 1 && Number(c.minTurns) <= 200) ? Number(c.minTurns) : def.minTurns;
      c.idleMin = (Number(c.idleMin) >= 1 && Number(c.idleMin) <= 1440) ? Number(c.idleMin) : def.idleMin;
      c.cooldownMin = (Number(c.cooldownMin) >= 1 && Number(c.cooldownMin) <= 1440) ? Number(c.cooldownMin) : def.cooldownMin;
      c.enabled = !/^(false|off|0|no|关)$/i.test(String(c.enabled).trim());
      return c;
    } catch (e) {
      // 坏 JSON 不静默回到 enabled:true —— 那等于用户想关掉却继续自动换会话。
      if (!AUTO_ROTATE_BAD) {
        AUTO_ROTATE_BAD = true;
        log('[auto] 自动换会话.json 解析失败 ⇒ 本轮停用自动换会话：' + ((e && e.message) || e));
        try {
          broadcast('topbar:toast', {
            text: '自动换会话.json 解析失败 ⇒ 本轮已停用自动换会话；改好或删掉该文件再重启',
            bad: true, ms: 20000,
          });
        } catch (e2) { warnOnce('auto-rotate', e2); }
      }
      return Object.assign({}, def, { enabled: false, error: String((e && e.message) || e) });
    }
  }

  // ---- 换会话执行体（按钮 IPC 和「到期自动换」共用一套）----
  // 2026-11-12 五改：把这些事实一次讲清 ——
  //   ① 互斥按 sceneId（同场景两块 AI 面板写同一份 json，绝不能并发）
  //   ② 超时用进程树杀（child.kill() 杀不掉孙子脚本，会留下"已判失败却还在改文件"的幽灵进程）
  //   ③ 阶段（1/3 交接 · 2/3 建会话 · 3/3 换绑）实时推给界面，按钮标签跟着走
  //   ④ JSONL 证据链（panel / stage / code / newId / reason 各一列，事后能查）
  //   ⑤ 命令与参数写死，只接受场景 json 里真实登记的面板 id
  const ROTATING = new Map();   // sceneId -> { panelId, stage, startedAt, auto }

  function runRotate(panelId, opts, onStage) {
    // 1. 定位面板与场景；不存在就直接拒（互斥由调用方负责）
    return new Promise((resolve) => {
      const id = String(panelId || '').trim();
      const info = sceneInfoOf(id);
      if (!info) return resolve({ ok: false, stage: '校验', err: '不是已登记的 AI 面板：' + id });

      // 2. json 绑的会话已归档 ⇒ 只提示、不拦（轮换本身能从归档态重建绑定）
      let archivedNote = '';
      try {
        const ws = JSON.parse(fs.readFileSync(path.join(DSH_HOME, 'storages', 'workspace.json'), 'utf8'));
        if (info.boundId && ((ws.global || {}).archivedSessionIds || []).indexOf(info.boundId) >= 0) {
          archivedNote = '（提示：场景 json 原先绑的会话已归档，本次会重建绑定；不是壳没重启）';
        }
      } catch (e) { warnOnce("main", e) }

      // 3. 选脚本：handover = 先写交接（transcript 摘录，秒级）；否则直接换（--force 跳过 2 小时闸）
      const handover = String((opts && opts.mode) || '') === 'handover';
      const auto = !!(opts && opts.auto);
      const script = handover
        ? path.join(shellDir, '..', '工具', 'handoff-switch-session.mjs')
        : path.join(shellDir, 'scripts', 'switch-session.mjs');
      const scriptArgs = handover
        ? [script, '--panel', id, '--mode', 'transcript']
        : [script, id, '--go', '--force'];
      if (!fs.existsSync(script)) return resolve({ ok: false, stage: '校验', err: '缺脚本：' + script });

      const t0 = Date.now();
      let stage = '1/3', out = '', errOut = '', buf = '', done = false, timedOut = false, child = null;
      const setStage = (s, text) => {
        if (s) stage = s;
        const cur = ROTATING.get(info.sceneId);
        if (cur && s) cur.stage = s;
        try { if (onStage) onStage(s || stage, text || ''); } catch (e) { warnOnce("main", e) }
      };
      rotateJournal({ ev: 'start', panel: id, scene: info.sceneId, old: info.boundId, mode: handover ? 'transcript' : 'direct', auto: auto });

      try {
        child = spawn(toolNode(), scriptArgs, {
          cwd: shellDir,
          // DSH_ROTATE_SELF_RELOAD=0：GUI 模式下脚本不写 reload-panels.cmd，由渲染层只重载本面板；
          //   命令行手动跑时没有渲染层，脚本才写 cmd 让壳帮忙（那时才用 all）。
          env: scriptEnv({ DSH_HOME: DSH_HOME, DSH_ROTATE_SELF_RELOAD: '0' }),
          windowsHide: true,
        });
      } catch (e) {
        rotateJournal({ ev: 'spawn-fail', panel: id, err: (e && e.message) || e });
        return resolve({ ok: false, stage: '校验', err: '启动脚本失败：' + ((e && e.message) || e), out: '', warn: '' });
      }

      const finish = (code, errMsg) => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        const all = out + (errOut ? '\n' + errOut : '');
        const ok = code === 0;
        // 失败时只挑「真正原因」给按钮显示（整段 stdout 会被 CSS 省略成一行，用户看不到真因）
        // 2026-11-17：原来 /^\s*[·✗]/ 会把 1/3 的良性提示（「· 记忆库未安装…交接本身已完成」）
        //   也当成失败原因，于是 toast 读起来像「失败：记忆库未安装」——把成功信息读成了失败。
        //   改成：先取 ✗ 行；没有再取「先别急」下面列出的闸门问题；最后才退到通用过滤。
        const NOISE = /记忆库未安装|跳过入库|交接本身已完成|·\s*(跳过|项目记忆体检：跳过)/;
        let reason = '';
        if (!ok) {
          const lines = all.split(/\r?\n/);
          const errs = lines.filter((l) => /^\s*✗/.test(l));
          if (errs.length) reason = errs.slice(0, 2).join(' ');
          else {
            const gi = lines.findIndex((l) => /先别急/.test(l));
            const gate = gi >= 0 ? lines.slice(gi + 1).filter((l) => /^\s*·/.test(l)) : [];
            if (gate.length) reason = gate.slice(0, 3).map((l) => l.trim()).join(' ');
          }
          reason = reason || lines.filter((l) => /^\s*[·✗]/.test(l) && !NOISE.test(l)).slice(0, 3).join(' ') || errMsg || ('脚本退出码 ' + code);
        }
        reason = String(reason || '').slice(0, 300);
        const warn = ok ? (((all.match(/^WARN:\s*(.+)$/m) || [])[1]) || '').trim() : '';
        const newId = ((all.match(/^NEWID:\s*(session-[0-9a-f-]{8,})\s*$/m) || [])[1]
          || (all.match(/新会话已建[：:]\s*(session-[0-9a-f-]{8,})/) || [])[1] || '').trim();
        const elapsed = ((all.match(/^ELAPSED:\s*([\d.]+)\s*$/m) || [])[1] || ((Date.now() - t0) / 1000).toFixed(1)).trim();
        log('[harness:rotate] ' + id + ' code=' + (code == null ? 'ERR' : code) + ' ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
        rotateJournal({ ev: ok ? 'done' : 'fail', panel: id, scene: info.sceneId, code: code == null ? 'ERR' : code, stage: ok ? '完成' : stage, newId: newId, elapsed: elapsed, warn: warn, reason: reason });
        resolve({ ok: ok, code: ok ? 0 : (code || 1), stage: ok ? '完成' : stage, reason: archivedNote + reason, out: archivedNote + all.slice(-6000), warn: warn, newId: newId, elapsed: elapsed });
      };

      // 4. 超时 240 秒（比脚本内部 180 秒长一档：让脚本自己先报原因，别被上层抢先杀掉）
      const killTimer = setTimeout(() => {
        timedOut = true;
        try { killTree(child.pid); } catch (e) { warnOnce("main", e) }
      }, 240000);

      // 5. 脚本用 `P|1/3 交接 · …` 报阶段 ⇒ 实时推给界面 + 进日志
      const onLine = (line) => {
        if (!line.trim()) return;
        const m = line.match(/^P\|(\d\/\d)\s*(.*)$/);
        if (m) setStage(m[1], (m[2] || '').trim());
        else if (line.startsWith('P|')) setStage('', line.slice(2).trim());
      };
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => {
        out += d;
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
      });
      child.stderr.on('data', (d) => { errOut += d; });
      child.on('error', (e) => { finish(null, '脚本启动失败：' + ((e && e.message) || e)); });
      child.on('close', (code) => {
        if (buf.trim()) onLine(buf.trim());
        if (timedOut) errOut += '\n✗ 超时（240 秒）已中止（进程树已结束）';
        finish(timedOut ? null : code, timedOut ? '超时（240 秒）已中止（进程树已结束）' : '');
      });
    });
  }

  ipcMain.handle('harness:rotate', async (event, panelId, opts) => {
    const id = String(panelId || '').trim();
    const info = sceneInfoOf(id);
    if (!info) return { ok: false, err: '不是已登记的 AI 面板：' + id };
    if (ROTATING.has(info.sceneId)) {
      const cur = ROTATING.get(info.sceneId);
      return { ok: false, code: 'busy', stage: cur.stage, err: '这个场景正在换会话（面板 ' + cur.panelId + ' · ' + cur.stage + '）—— 等它跑完再点；并发会写坏同一份场景 json' };
    }
    ROTATING.set(info.sceneId, { panelId: id, stage: '1/3', startedAt: Date.now(), auto: false });
    const onStage = (s, text) => {
      try { event.sender.send('harness:rotate-progress', { panelId: id, sceneId: info.sceneId, stage: s, text: String(text || '') }); } catch (e) { warnOnce("main", e) }
    };
    try {
      return await runRotate(id, opts, onStage);
    } finally {
      ROTATING.delete(info.sceneId);
    }
  });

  // ---- 到期自动换会话（「完全自动化」的那一半）----
  // 判据（全满足才动）：压力 ≥ 阈值 + 轮次 ≥ 下限 + 会话空闲 ≥ idleMin 分钟 + 同面板冷却期已过。
  // 每 5 分钟最多换一个 ⇒ 不会同时改多份场景 json；失败只记日志，下一个 tick 再评估。
  const AUTO_LAST = new Map();
  setInterval(function () {
    const cfg = autoRotateConfig();
    if (!cfg.enabled || ROTATING.size) return;
    // 2026-11-30：8 个场景共用一条主会话 ⇒ 自动换会话只看 pet-ai 这一条。
    //   原来按面板逐个判断：第一个换完，其余 6 个还绑旧会话（旧会话已归档）⇒ 下一 tick 继续换，
    //   一条压力能滚出好几条新会话，并把别的场景留成空白页。
    const info = sceneInfoOf('pet-ai');
    if (!info || !info.boundId) return;
    const st = sessionStatOf(info.boundId);
    if (!st || st.pct == null || st.pct < cfg.threshold) return;
    if ((st.turns || 0) < cfg.minTurns) return;
    if (st.mtime && (Date.now() - st.mtime) < cfg.idleMin * 60 * 1000) return;   // 正在用：别打断
    if (Date.now() - (AUTO_LAST.get('pet-ai') || 0) < cfg.cooldownMin * 60 * 1000) return;
    if (ROTATING.has(info.sceneId)) return;
    ROTATING.set(info.sceneId, { panelId: 'pet-ai', stage: '自动', startedAt: Date.now(), auto: true });
    rotateJournal({ ev: 'auto-trigger', panel: 'pet-ai', scene: info.sceneId, pct: st.pct, turns: st.turns });
    runRotate('pet-ai', { mode: 'handover', auto: true }, function (s, text) {
      broadcast('harness:rotate-progress', { panelId: 'pet-ai', sceneId: info.sceneId, stage: s, text: '自动换会话 · ' + (text || '') });
    }).then(function (r) {
      ROTATING.delete(info.sceneId);
      AUTO_LAST.set('pet-ai', Date.now());
      if (r && r.ok) {
        // 主会话换人 = 整台工作台一起换：广播 global，渲染层会作废其它场景缓存并重建当前场景。
        broadcast('harness:rotated', { global: true, panelId: 'pet-ai', sceneId: info.sceneId, auto: true, newId: r.newId || '' });
      }
      rotateJournal({ ev: r && r.ok ? 'auto-done' : 'auto-fail', panel: 'pet-ai', newId: (r && r.newId) || '', reason: (r && r.reason) || '' });
    }).catch(function (e) {
      ROTATING.delete(info.sceneId);
      rotateJournal({ ev: 'auto-crash', panel: 'pet-ai', err: (e && e.message) || e });
    });
  }, 5 * 60 * 1000);

  return {};
};