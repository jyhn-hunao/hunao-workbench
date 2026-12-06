// cron-jobs.js —— 定时.json 的唯一写入口（2026-11-30）
//
// 以前只有「开 / 关」两个动作：新增任务要手改 外壳\data\pet\定时.json，删任务也是。
// 现在面板能增 / 改 / 删，但写盘仍只走这里：先校验、再自证（allowFields 只放行 tasks）、最后 db.write（自动 .bak + 原子写）。
// ⛔ 定时任务的执行逻辑不在这里：到点判定归 pet\cron-eval.js，起进程归 main.js 的 timerTick。
const path = require('path');
const { createDatabase } = require('./database');

function parseTime(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (!(h >= 0 && h <= 23 && mi >= 0 && mi <= 59)) return null;
  return { h: h, mi: mi, text: (h < 10 ? '0' : '') + h + ':' + (mi < 10 ? '0' : '') + mi };
}

// id 只用于状态键（id@日期）与删除：给个稳定、看得懂、不重复的短 id
function slugOf(text) {
  const base = String(text || '')
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 18);
  return base || 'task';
}

function createService(ctx) {
  const fsx = ctx.fsx;
  const db = ctx.db || createDatabase({ fsx: fsx, onWarn: ctx.onWarn || function () { } });
  const file = ctx.file;
  const defFile = ctx.defFile;
  const stateFile = ctx.stateFile;
  const log = typeof ctx.log === 'function' ? ctx.log : function () { };

  function readJson(p, fallback) {
    const t = fsx.readText(p);
    if (t == null) return fallback;
    try { return JSON.parse(t); } catch (e) { return fallback; }
  }

  function readCfg() {
    const def = readJson(defFile, { tasks: [] });
    const cfg = readJson(file, def);
    return { def: def, cfg: cfg && typeof cfg === 'object' ? cfg : { tasks: [] } };
  }

  function writeCfg(tasks) {
    const text = JSON.stringify({ tasks: tasks }, null, 1) + '\n';
    const w = db.write(file, text, { allowFields: ['tasks'] });
    if (!w.ok) return w;
    return { ok: true };
  }

  function stateOf(id) {
    const seen = readJson(stateFile, {});
    const prefix = String(id) + '@';
    let last = null;
    for (const k of Object.keys(seen || {})) {
      if (k.indexOf(prefix) !== 0) continue;
      const v = seen[k];
      if (!v || typeof v !== 'object') continue;
      const at = Number(v.at) || 0;
      if (!last || at > (Number(last.at) || 0)) last = Object.assign({ key: k, at: at }, v);
    }
    return last;
  }

  // 1. 列：文件在就用文件，没有就按 timer.default.json 的示例显示（默认全关）
  function list() {
    const rd = readCfg();
    const tasks = (rd.cfg.tasks || []).filter((t) => t && typeof t === 'object');
    return {
      ok: true,
      file: file,
      fromDefault: !fsx.exists(file),
      tasks: tasks.map(function (t) {
        return Object.assign({}, t, { last: stateOf(t.id) });
      })
    };
  }

  // 2. 存：req 带 id 就是改，不带就是新增
  function save(req) {
    req = req || {};
    const rd = readCfg();
    let tasks = (rd.cfg.tasks || []).filter((t) => t && typeof t === 'object').slice();
    const id = String(req.id || '').trim();

    // ---- 校验（一条不过整体不写）----
    const time = parseTime(req.time);
    if (!time) return { ok: false, err: '时间要写成 HH:MM（00:00 – 23:59）' };
    const text = String(req.text == null ? '' : req.text).trim();
    if (!text) return { ok: false, err: '任务内容不能为空（到点要派出去的那句话）' };
    if (text.length > 2000) return { ok: false, err: '任务内容太长（上限 2000 字）' };
    const title = String(req.title == null ? '' : req.title).trim().slice(0, 40) || text.slice(0, 24);

    const idx = id ? tasks.findIndex(function (t) { return String(t.id) === id; }) : -1;
    if (id && idx < 0) return { ok: false, err: '没有这个定时任务：' + id };

    // 同一时间同一句话 = 重复；改自己不算
    const dup = tasks.filter(function (t, i) {
      return i !== idx && String(t.time || '').trim() === time.text && String(t.text || '').trim() === text;
    })[0];
    if (dup) return { ok: false, err: '已经有一条一样的（' + time.text + ' · ' + (dup.title || dup.id) + '）' };

    if (idx < 0 && tasks.length >= 50) return { ok: false, err: '定时任务最多 50 条，先删几条不用的' };

    // ---- 写 ----
    let nextId = id;
    if (idx < 0) {
      const used = new Set(tasks.map(function (t) { return String(t.id); }));
      let base = slugOf(title);
      nextId = base;
      let n = 2;
      while (used.has(nextId)) { nextId = base + '-' + n; n++; }
    }
    const rec = Object.assign({}, idx >= 0 ? tasks[idx] : {}, {
      id: nextId,
      title: title,
      time: time.text,
      text: text,
      enabled: req.enabled == null ? (idx >= 0 ? tasks[idx].enabled !== false : true) : !!req.enabled
    });
    if (idx >= 0) tasks[idx] = rec; else tasks.push(rec);
    // 按时间排一下，面板与文件都好读
    tasks.sort(function (a, b) { return String(a.time || '').localeCompare(String(b.time || '')); });

    const w = writeCfg(tasks);
    if (!w.ok) return { ok: false, err: '定时.json 未写入：' + (w.err || '未知') };
    log('[timer-crud] ' + (idx >= 0 ? '修改' : '新增') + ' ' + nextId + ' ' + time.text + ' ' + title);
    return { ok: true, created: idx < 0, task: rec, tasks: tasks };
  }

  // 3. 删：只删这条；状态文件里的历史记录不清（留个账，反正按 45 天裁）
  function remove(id) {
    const key = String(id || '').trim();
    if (!key) return { ok: false, err: '没有指定要删的任务' };
    const rd = readCfg();
    const tasks = (rd.cfg.tasks || []).filter((t) => t && String(t.id) !== key);
    if (tasks.length === (rd.cfg.tasks || []).length) return { ok: false, err: '没有这个定时任务：' + key };
    const w = writeCfg(tasks);
    if (!w.ok) return { ok: false, err: '定时.json 未写入：' + (w.err || '未知') };
    log('[timer-crud] 删除 ' + key);
    return { ok: true, tasks: tasks };
  }

  function toggle(id, on) {
    const rd = readCfg();
    const tasks = (rd.cfg.tasks || []).slice();
    const hit = tasks.filter(function (t) { return t && String(t.id) === String(id); })[0];
    if (!hit) return { ok: false, err: '没有这个定时任务：' + id };
    hit.enabled = !!on;
    const w = writeCfg(tasks);
    if (!w.ok) return { ok: false, err: '定时.json 未写入：' + (w.err || '未知') };
    return { ok: true, tasks: tasks };
  }

  // 4. 历史：定时-已跑.json 里 id@日期 的记录，按时间倒序
  function history(limit) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 40));
    const seen = readJson(stateFile, {});
    const rows = [];
    for (const k of Object.keys(seen || {})) {
      const v = seen[k];
      if (!v || typeof v !== 'object') continue;
      if (v.pending === true) {
        rows.push({ key: k, id: k.split('@')[0], date: k.split('@')[1] || '', pending: true, at: Number(v.at) || 0 });
        continue;
      }
      const ok = v.ok === true;
      rows.push({
        key: k, id: k.split('@')[0], date: k.split('@')[1] || '',
        ok: ok, code: v.code, at: Number(v.at) || 0,
        error: ok ? '' : String(v.error || (v.code === 'ERR' ? '起进程失败' : '退出码 ' + v.code))
      });
    }
    rows.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
    return { ok: true, file: stateFile, rows: rows.slice(0, cap), total: rows.length };
  }

  return { list: list, save: save, remove: remove, toggle: toggle, history: history, file: file, stateFile: stateFile };
}

module.exports = { parseTime, slugOf, createService };
