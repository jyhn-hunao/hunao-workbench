'use strict';
// session-ownership.js —— 一张表回答「这条会话属于哪个工位、哪个目录」（2026-12-01）
//
// 为什么要有它：同一个事实现在记在四处 ——
//   ① scenarios/*.json 的 sessionId / pinTarget；② data\当前场景.json 的 sessionId + seats；
//   ③ 引擎会话自己的 cwd；④ 渲染层 window.__panelSession。
//   任何一次切换只改其中一两处，其余靠 2.5 秒轮询、标题匹配、7 天有效期去追，追不上就出现
//   「我切了它没跟」「这条会话不属于任何场景」。本文件是收敛后的唯一账本。
//
// 方案：08-升级与改造清单\会话归属表-架构收敛方案-2026-12-01.md
//
// 纪律：
//   · 落盘只走 database.js（原子写 + .bak + 改前自证），本文件里不出现 fs.writeFileSync；
//   · 其它模块只许调这里，不许自己读 / 写这张 JSON；
//   · 查不到就是查不到 —— 不按标题猜、不按目录名猜、不拿旧 seats 兜。
//
// 表结构：
//   { version: 1, updatedAt: <ms>, sessions: { "<sessionId>": {
//       scene, sceneDir, panel, dir, project, primary, refs: [{ scene, panel }], at
//   } } }
//   refs = 这条会话被哪些场景面板引用（现状 8 个 AI 面板共用一条主会话，
//          只写单值会把另外 7 处引用丢掉，「按场景查」就查不全）。

const path = require('path');
const { createDatabase } = require('./database');

const DEFAULT_FILE = path.join(__dirname, 'data', '会话归属.json');

// 只允许这些字段出现在一行里：写错字段名会被丢掉，而不是静默存进去
const FIELDS = ['scene', 'sceneDir', 'panel', 'dir', 'project', 'primary', 'refs', 'at'];

// refs 规整：只留 {scene, panel}，按 scene/panel 去重
function normRefs(list) {
  const seen = new Set();
  const out = [];
  for (const r of (Array.isArray(list) ? list : [])) {
    const scene = String((r && r.scene) || '');
    if (!scene) continue;
    const panel = String((r && r.panel) || '');
    const key = scene + '/' + panel;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ scene: scene, panel: panel });
  }
  return out;
}

function createStore(opts) {
  const o = opts || {};
  const file = o.file || DEFAULT_FILE;
  const fsx = o.fsx;
  if (!fsx || typeof fsx.readText !== 'function' || typeof fsx.writeText !== 'function') {
    throw new Error('会话归属：需要注入 fsx（至少 readText / writeText）');
  }
  const warn = typeof o.onWarn === 'function' ? o.onWarn : function () { };
  const db = createDatabase({ fsx: fsx, onWarn: warn });
  const scenesDir = o.scenesDir || path.join(__dirname, 'scenarios');
  const activeFile = o.activeFile || path.join(__dirname, 'data', '当前场景.json');
  const projectFile = o.projectFile || '';
  const sceneDirOf = typeof o.sceneDirOf === 'function' ? o.sceneDirOf : function () { return ''; };
  const readDir = typeof fsx.readDir === 'function' ? fsx.readDir : function () { return []; };

  // 1) 读整表：坏文件当空表，但要在日志里说出来（别静默）
  function load() {
    try {
      const j = db.readJson(file);
      if (!j || typeof j !== 'object') return { version: 1, updatedAt: 0, sessions: {} };
      if (!j.sessions || typeof j.sessions !== 'object') j.sessions = {};
      if (!j.version) j.version = 1;
      return j;
    } catch (e) {
      warn('会话归属读取失败（按空表处理）：' + ((e && e.message) || e));
      return { version: 1, updatedAt: 0, sessions: {} };
    }
  }

  // 2) 写整表：allowFields 声明「这两个键允许任意变」，其余结构（version）改了就拒写
  function save(j) {
    j.updatedAt = Date.now();
    // 本仓文本统一 CRLF（AGENTS §4），JSON.stringify 出来是 LF，落盘前换掉
    const text = JSON.stringify(j, null, 2).replace(/\r?\n/g, '\r\n');
    const r = db.write(file, text, { allowFields: ['sessions', 'updatedAt'] });
    if (!r.ok) warn('会话归属写入失败：' + r.err);
    return r;
  }

  // 3) 只留白名单字段，空值不覆盖旧值
  function clean(prev, patch) {
    const out = Object.assign({}, prev || {});
    for (const k of FIELDS) {
      if (!(k in (patch || {}))) continue;
      const v = patch[k];
      if (v === '' || v === null || v === undefined) continue;
      if (k === 'refs') { out.refs = normRefs(v); continue; }
      out[k] = k === 'primary' ? !!v : (k === 'at' ? Number(v) : String(v));
    }
    return out;
  }

  // 4) 查一条：命中返回副本，没命中返回 null（不猜）
  function of(sid) {
    const id = String(sid || '');
    if (!id) return null;
    const row = load().sessions[id];
    return row ? Object.assign({ sessionId: id }, row) : null;
  }

  // 5) 按场景列：命中 scene 或任一 refs；主会话排最前，其余按最近确认倒序
  function byScene(sceneId) {
    const want = String(sceneId || '');
    const rows = [];
    const all = load().sessions;
    for (const sid of Object.keys(all)) {
      const row = all[sid];
      if (want) {
        const hitScene = String(row.scene || '') === want;
        const hitRef = (row.refs || []).some(function (r) { return String(r.scene || '') === want; });
        if (!hitScene && !hitRef) continue;
      }
      rows.push(Object.assign({ sessionId: sid }, row));
    }
    rows.sort(function (a, b) {
      return (b.primary ? 1 : 0) - (a.primary ? 1 : 0) || Number(b.at || 0) - Number(a.at || 0);
    });
    return rows;
  }

  // 6) 登记 / 更新一行：同一个 sessionId 永远只有一行
  function upsert(sid, patch) {
    const id = String(sid || '');
    if (!id) return { ok: false, err: '缺 sessionId' };
    const j = load();
    const prev = j.sessions[id] || {};
    const next = clean(prev, patch || {});
    next.at = Date.now();
    j.sessions[id] = next;
    const r = save(j);
    return r.ok ? { ok: true, session: Object.assign({ sessionId: id }, next) } : { ok: false, err: r.err };
  }

  // 7) 移除一行：只用于「会话被永久删除」，归档不删（历史还要查）
  function remove(sid) {
    const id = String(sid || '');
    if (!id) return { ok: false, err: '缺 sessionId' };
    const j = load();
    if (!j.sessions[id]) return { ok: true, removed: false };
    delete j.sessions[id];
    const r = save(j);
    return r.ok ? { ok: true, removed: true } : { ok: false, err: r.err };
  }

  // 8) 清理：只删「非主会话且超过 N 天没被确认」的行
  function cleanup(days) {
    const n = Math.max(1, Number(days) || 60);
    const line = Date.now() - n * 24 * 3600 * 1000;
    const j = load();
    let removed = 0;
    for (const sid of Object.keys(j.sessions)) {
      const row = j.sessions[sid] || {};
      if (row.primary) continue;
      if (Number(row.at || 0) < line) { delete j.sessions[sid]; removed++; }
    }
    if (!removed) return { ok: true, removed: 0 };
    const r = save(j);
    return r.ok ? { ok: true, removed: removed } : { ok: false, err: r.err };
  }

  // 9) 全表：给工具与探针看，不给业务逻辑当数据源
  function all() {
    const j = load();
    const rows = [];
    for (const sid of Object.keys(j.sessions)) rows.push(Object.assign({ sessionId: sid }, j.sessions[sid]));
    rows.sort(function (a, b) { return Number(b.at || 0) - Number(a.at || 0); });
    return { version: j.version, updatedAt: j.updatedAt || 0, sessions: rows };
  }

  // 10) 迁移：把旧账本灌进来（幂等，只补空不覆盖已有行）
  //   入参由 seeds() 现算，本模块不认识场景文件格式之外的东西，保持零外部依赖。
  function migrate(list) {
    const seeds = Array.isArray(list) ? list : [];
    const j = load();
    let added = 0, filled = 0;
    for (const s of seeds) {
      const sid = String((s && s.sessionId) || '');
      if (!sid) continue;
      const prev = j.sessions[sid];
      if (!prev) {
        j.sessions[sid] = clean({}, s);
        j.sessions[sid].at = Number(s.at || Date.now());
        added++;
        continue;
      }
      // 已有行：refs 合并（多个工位共用一条会话是现状，不能只留第一个引用点），其余字段只补空
      const next = Object.assign({}, prev);
      let touched = false;
      const merged = normRefs([].concat(prev.refs || [], s.refs || []));
      if (JSON.stringify(merged) !== JSON.stringify(normRefs(prev.refs || []))) {
        next.refs = merged;
        touched = true;
      }
      for (const k of FIELDS) {
        if (k === 'at' || k === 'refs') continue;
        if (next[k] !== undefined && next[k] !== '') continue;
        if (s[k] === undefined || s[k] === '' || s[k] === null) continue;
        next[k] = k === 'primary' ? !!s[k] : String(s[k]);
        touched = true;
      }
      if (touched) { j.sessions[sid] = next; filled++; }
    }
    if (!added && !filled) return { ok: true, added: 0, filled: 0, total: Object.keys(j.sessions).length };
    const r = save(j);
    return r.ok
      ? { ok: true, added: added, filled: filled, total: Object.keys(j.sessions).length }
      : { ok: false, err: r.err };
  }

  // 11) 项目登记：把 pinTarget 的名字换成真目录（别名、目录尾名都算命中）
  function loadProjects() {
    if (!projectFile) return [];
    let j = null;
    try { j = JSON.parse(fsx.readText(projectFile) || 'null'); } catch (e) { return []; }
    return (j && j.projects) || [];
  }

  function matchProject(pin, projects) {
    const key = String(pin || '').trim();
    if (!key) return null;
    for (const p of projects) {
      if (p.name === key) return p;
      if ((p.aliases || []).indexOf(key) >= 0) return p;
    }
    for (const p of projects) {
      for (const one of (p.paths || [])) if (path.basename(String(one)) === key) return p;
    }
    return null;
  }

  // 12) 现算旧账里的种子：scenarios\*.json 的 sessionId + 当前场景.json 的 seats
  function seeds() {
    const projects = loadProjects();
    const out = [];
    const now = Date.now();
    let files = [];
    try { files = readDir(scenesDir) || []; } catch (e) { files = []; }
    for (const f of files) {
      if (!/\.json$/.test(f) || /\.bak|\.tmp/.test(f)) continue;
      let j = null;
      try { j = JSON.parse(fsx.readText(path.join(scenesDir, f)) || 'null'); } catch (e) { j = null; }
      if (!j || !j.id) continue;
      const sceneDir = String(sceneDirOf(String(j.id)) || '');
      for (const p of (j.panels || [])) {
        if (!p || !p.sessionId) continue;
        const pin = (p.pinTarget && p.pinTarget[0]) || '';
        const proj = matchProject(pin, projects);
        out.push({
          sessionId: String(p.sessionId),
          scene: String(j.id),
          sceneDir: sceneDir,
          panel: String(p.id || ''),
          dir: proj && proj.paths && proj.paths[0] ? String(proj.paths[0]) : '',
          project: pin,
          primary: false,
          refs: [{ scene: String(j.id), panel: String(p.id || '') }],
          at: now,
        });
      }
    }
    let active = null;
    try { active = JSON.parse(fsx.readText(activeFile) || 'null'); } catch (e) { active = null; }
    if (active && active.sessionId) {
      const pin = String(active.pin || '');
      const proj = matchProject(pin, projects);
      out.push({
        sessionId: String(active.sessionId),
        scene: String(active.sceneId || ''),
        sceneDir: String(active.sceneDir || ''),
        panel: String(active.panel || ''),
        dir: proj && proj.paths && proj.paths[0] ? String(proj.paths[0]) : '',
        project: pin,
        primary: true,
        refs: [{ scene: String(active.sceneId || ''), panel: String(active.panel || '') }],
        at: Number(active.at || now),
      });
      for (const s of (active.seats || [])) {
        if (!s || !s.sessionId) continue;
        const sPin = String(s.pin || '');
        const sProj = matchProject(sPin, projects);
        out.push({
          sessionId: String(s.sessionId),
          scene: String(s.scene || ''),
          sceneDir: String(s.sceneDir || ''),
          panel: String(s.panel || ''),
          dir: sProj && sProj.paths && sProj.paths[0] ? String(sProj.paths[0]) : '',
          project: sPin,
          primary: String(s.sessionId) === String(active.sessionId),
          refs: [{ scene: String(s.scene || ''), panel: String(s.panel || '') }],
          at: Number(s.at || 0),
        });
      }
    }
    return out;
  }

  // 13) 同步：现算种子 → 迁移。启动时调一次是幂等的；没人读表时它也不改变任何行为
  function sync() { return migrate(seeds()); }

  return {
    file: file,
    of: of,
    byScene: byScene,
    upsert: upsert,
    remove: remove,
    cleanup: cleanup,
    all: all,
    migrate: migrate,
    seeds: seeds,
    sync: sync,
  };
}

module.exports = { createStore: createStore, DEFAULT_FILE: DEFAULT_FILE, FIELDS: FIELDS, normRefs: normRefs };
