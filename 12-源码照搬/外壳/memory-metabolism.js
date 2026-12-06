// memory-metabolism.js —— 记忆的寿命（2026-11-27 · 借鉴 dsh-memory-brain 的 FSRS-5）
//
// 为什么要有它：召回里只有 heat = exp(-days/45) 的排序分，一条记忆再久没人提，
// 下一轮照样可能被注入；「归档」是搬文件，不是淡出 —— 目录看着像遗忘，行为上从没忘过。
//
// 这里给每条记忆算三个数（不存原文、不删原文）：
//   S 牢固度（天）：多久之后还记得
//   D 难度（1~10）：越难的事淡得越快
//   R 可提取度（0~1）：现在还想得起来的概率
// 公式：R = (1 + (19/81) · t / S)^-0.5  ⇒  t = S 时 R = 0.9
//   good（顺利想起）拉长 S；hard（费劲查到）也拉长，但会抬 D（以后淡得更快）
//   R < freezeBelow 冻结：不再自动注入，但查询永远查得到，查到一次即解冻
//
// 数据：外壳\data\记忆代谢.json（只有 id 与数字，没有正文）
// 纪律：落盘只走 ./database.js（校验合法 JSON + 原子写；高频写不留 .bak）

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createDatabase } = require('./database');

const DAY = 86400000;
const HOUR = 3600000;
// FSRS-5 默认参数；F = 19/81 使 t = S 时 R = 0.9
const F = 19 / 81;
const W6 = 1.4604;
const W7 = 0.0046;
const W8 = 1.54575;
const W9 = 0.1192;
const W10 = 1.01925;
const W15 = 0.2315;
const D0_EASY = 7.1949 - Math.exp(0.5345 * 3) + 1; // ≈ 3.2245
const S_MIN = 0.5;
const S_MAX = 3650;

const DEFAULT_SETTINGS = {
  mode: 'on',          // on 生效 / shadow 只算不拦 / off 关闭
  freezeBelow: 0.5,    // 冻结线：R 低于它就不再自动想起
  cooldownMin: 60,     // 同一单元 1 小时内重复想起只算一次
  weight: 0.6,         // 注入排序里 R 的权重（原来 heat 的权重）
};

// 不进代谢的条目：归档已经退出召回；待办/人物/记录是派生视图，不是一条记忆
const SKIP_KINDS = new Set(['归档', '待办', '人物', '记录']);

// 项目记忆正文（2026-12-03）：场景索引只收「项目薄卡」，项目根 memory\ 的正文从来没算过 R，
// 面板里就只剩薄卡、看不到正文。这里把正文补进同一套 S/D/R：
//   unitId = mem:项目·<项目名>/memory/<路径>（注入端按同一口径拼，两边分数才一致）
//   稳定知识（架构 / 接口 / 操作手册）按「定论」豁免；决策 / 坑 / 功能实现 / 交接参与衰减
const PROJECT_SCENE_PREFIX = '项目·';
const PROJECT_S0 = 30;
const PROJECT_EXEMPT_CATEGORIES = new Set(['architecture', 'interfaces', 'runbooks']);
const PROJECT_SKIP_CATEGORIES = new Set(['archive']);

function clamp(x, a, b) { return Math.max(a, Math.min(b, Number.isFinite(x) ? x : a)); }
function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

/* ---------------------------------------------------------------- 1. 纯公式 */

/** 可提取度：距上次想起（或创建）t 天的保留概率 */
function retrievability(days, S) {
  const t = Number.isFinite(days) && days > 0 ? days : 0;
  const s = Number.isFinite(S) && S >= S_MIN ? S : S_MIN;
  return (1 + (F * t) / s) ** -0.5;
}

/** 想起一次之后的牢固度（rating: good 顺利 / hard 费劲） */
function nextStability(S, D, R, rating) {
  const s = Number.isFinite(S) && S > 0 ? S : S_MIN;
  const d = Number.isFinite(D) ? clamp(D, 1, 10) : 5.5;
  const r = Number.isFinite(R) ? clamp(R, 0, 1) : 1;
  const gain = Math.exp(W8) * (11 - d) * s ** -W9
    * (Math.exp(W10 * (1 - r)) - 1)
    * (rating === 'hard' ? W15 : 1);
  return clamp(s * (1 + gain), S_MIN, S_MAX);
}

/** 难度更新：hard 抬 D，最后向 D0_EASY 轻微回归 */
function nextDifficulty(D, rating) {
  const d = Number.isFinite(D) ? clamp(D, 1, 10) : 5.5;
  const G = rating === 'hard' ? 2 : 3;
  const d1 = d - (W6 * (G - 3) * (10 - d)) / 9;
  const d2 = W7 * D0_EASY + (1 - W7) * d1;
  return clamp(d2, 1, 10);
}

/* ---------------------------------------------------------------- 2. 工厂 */

function createCore(opts) {
  opts = opts || {};
  const shellDir = opts.shellDir || __dirname;
  const memRoot = opts.memRoot || process.env.DSH_SCENE_MEMORY
    || path.join(path.resolve(shellDir, '..'), '引擎数据', '.dsh', '场景记忆');
  const statePath = opts.statePath || path.join(shellDir, 'data', '记忆代谢.json');
  const socialPath = opts.socialPath || path.join(shellDir, 'data', '社交关系.json');
  // 项目登记表：项目根 memory\ 正文的唯一入口（没登记 / 没索引一律不猜）
  const projectRegPath = opts.projectRegPath || path.join(memRoot, '_共享记忆', '项目.json');

  const fsx = {
    readText(f) { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return null; } },
    writeText(f, t) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t, 'utf8'); },
    exists(f) { return fs.existsSync(f); },
    rename(a, b) { fs.renameSync(a, b); },
    unlink(f) { fs.unlinkSync(f); },
  };
  const db = createDatabase({ fsx: fsx, keepBackup: false, onWarn: function () { } });

  /* ---- 2.1 设置与状态 ---- */

  function num(v, def, a, b) {
    const n = Number(v);
    return Number.isFinite(n) ? clamp(n, a, b) : def;
  }
  function sanitizeSettings(raw) {
    const o = isObj(raw) ? raw : {};
    const mode = ['on', 'shadow', 'off'].indexOf(String(o.mode)) >= 0 ? String(o.mode) : DEFAULT_SETTINGS.mode;
    return {
      mode: mode,
      freezeBelow: num(o.freezeBelow, DEFAULT_SETTINGS.freezeBelow, 0.05, 0.95),
      cooldownMin: Math.round(num(o.cooldownMin, DEFAULT_SETTINGS.cooldownMin, 5, 1440)),
      weight: num(o.weight, DEFAULT_SETTINGS.weight, 0, 2),
    };
  }

  function loadState() {
    const empty = { version: 1, settings: Object.assign({}, DEFAULT_SETTINGS), units: {} };
    let raw = null;
    try { raw = JSON.parse(fsx.readText(statePath) || 'null'); } catch (e) { raw = null; }
    if (!isObj(raw)) return empty;
    const out = { version: 1, settings: sanitizeSettings(raw.settings), units: {} };
    const units = isObj(raw.units) ? raw.units : {};
    Object.keys(units).forEach(function (id) {
      const r = units[id];
      if (!isObj(r)) return;
      if (!Number.isFinite(r.S) || !Number.isFinite(r.D) || !Number.isFinite(r.last)) return;
      out.units[id] = {
        S: Number(r.S), D: Number(r.D), last: Number(r.last),
        reps: Number(r.reps) > 0 ? Math.floor(Number(r.reps)) : 0,
        hard: Number(r.hard) > 0 ? Math.floor(Number(r.hard)) : 0,
      };
    });
    return out;
  }

  function saveState(state) {
    const text = JSON.stringify({ version: 1, settings: sanitizeSettings(state.settings), units: state.units }, null, 2) + '\n';
    // 只允许 settings / units 变，version 与其它结构不许被改（database.js 的结构自证）
    const r = db.write(statePath, text, { allowFields: ['settings', 'units'] });
    return r && r.ok ? { ok: true } : { ok: false, err: (r && r.err) || '写不进去' };
  }

  function setSettings(patch) {
    const st = loadState();
    st.settings = sanitizeSettings(Object.assign({}, st.settings, isObj(patch) ? patch : {}));
    const w = saveState(st);
    return w.ok ? { ok: true, settings: st.settings } : w;
  }

  /* ---- 2.2 亲密度 → 难度起点：越亲近的事越难忘 ---- */

  let socialCache = null;
  let socialMtime = 0;
  function socialOf() {
    try {
      const m = fs.statSync(socialPath).mtimeMs;
      if (socialCache && m === socialMtime) return socialCache;
      const j = JSON.parse(fs.readFileSync(socialPath, 'utf8'));
      const people = {};
      let owner = null;
      Object.keys(j.people || {}).forEach(function (k) {
        const p = j.people[k] || {};
        const fam = Number(p.manual && p.manual.familiarity != null ? p.manual.familiarity : p.familiarityBase);
        if (p.name && Number.isFinite(fam)) people[String(p.name)] = clamp(fam, 0, 100);
        if (String(p.role || '') === '主人' && Number.isFinite(fam)) owner = clamp(fam, 0, 100);
      });
      const members = [];
      Object.keys(j.chats || {}).forEach(function (k) {
        (j.chats[k] && j.chats[k].members || []).forEach(function (m) {
          if (m && m.name && Number.isFinite(Number(m.familiarity))) members.push({ name: String(m.name), familiarity: clamp(Number(m.familiarity), 0, 100) });
        });
      });
      socialCache = { people: people, members: members, owner: owner };
      socialMtime = m;
      return socialCache;
    } catch (e) { return { people: {}, members: [], owner: null }; }
  }

  function intimacyFor(meta) {
    if (meta.person) {
      const s = socialOf();
      if (s.people[meta.person] != null) return s.people[meta.person];
      const m = s.members.filter(function (x) { return x.name === meta.person; })[0];
      if (m) return m.familiarity;
    }
    // 她自己的日子与人格：按主人档算（关系表里 role=主人 的那位）
    if (meta.profile === 'persona' || meta.profile === 'life') {
      const s = socialOf();
      return s.owner == null ? 100 : s.owner;
    }
    return null;
  }

  /* ---- 2.3 条目 → 单元（元数据只有定位与统计，不含正文） ---- */

  function initialStability(meta) {
    if (meta.exempt) return Math.max(90, meta.s0 || 90);
    const base = Number(meta.s0) > 0 ? Number(meta.s0) : 7;
    return clamp(base * (meta.profile === 'persona' || meta.profile === 'life' ? 1.5 : 1), S_MIN, S_MAX);
  }

  function initialDifficulty(meta) {
    const intimacy = intimacyFor(meta);
    if (intimacy == null) return 5.5;
    return clamp(8 - intimacy / 15, 2, 8);
  }

  function dateOf(s) {
    const t = Date.parse(String(s || '') + 'T12:00:00');
    return Number.isFinite(t) ? t : 0;
  }

  function unitId(scene, rel) {
    return 'mem:' + String(scene) + '/' + String(rel || '').replace(/\\/g, '/');
  }

  function metaOf(scene, e, profile) {
    const kind = String(e.kind || '');
    const title = String(e.displayTitle || e.title || '');
    const tags = Array.isArray(e.tags) ? e.tags.map(String) : [];
    const core = tags.indexOf('核心') >= 0;
    const s0 = kind === '定论' ? 90
      : (kind === '决策' || kind === '坑' || kind === '项目记忆') ? 14
        : (kind === '对话' || kind === '日记' || kind === '记忆' || kind === '面板交接' || kind === '通知') ? 7
          : 7;
    const created = dateOf(e.date);
    return {
      id: unitId(scene, e.path),
      scene: String(scene),
      profile: String(profile || ''),
      kind: kind,
      title: title,
      rel: String(e.path || ''),
      date: String(e.date || ''),
      person: String(e.person || ''),
      s0: s0,
      exempt: core || kind === '定论',
      createdAt: created,
    };
  }

  function decorate(meta, state, now, aheadDays) {
    const rec = state.units[meta.id];
    const S = rec ? rec.S : initialStability(meta);
    const D = rec ? rec.D : initialDifficulty(meta);
    const last = rec ? rec.last : (meta.createdAt || now);
    const days = Math.max(0, (now - last) / DAY);
    const R = retrievability(days, S);
    const ahead = aheadDays ? retrievability(days + Number(aheadDays), S) : null;
    const frozen = !meta.exempt && R < state.settings.freezeBelow;
    return {
      id: meta.id,
      scene: meta.scene,
      kind: meta.kind,
      title: meta.title,
      rel: meta.rel,
      date: meta.date,
      profile: meta.profile,
      exempt: !!meta.exempt,
      S: Number(S.toFixed(2)),
      D: Number(D.toFixed(2)),
      R: Number(R.toFixed(3)),
      R30: ahead == null ? null : Number(ahead.toFixed(3)),
      frozen: frozen,
      willFreeze: ahead != null && !meta.exempt && !frozen && ahead < state.settings.freezeBelow,
      ageDays: Math.round(days),
      lastReview: rec ? new Date(rec.last).toISOString().slice(0, 10) : '',
      reps: rec ? rec.reps : 0,
      root: String(meta.root || ''),
    };
  }

  /* ---- 2.4 扫描：所有场景的 _索引.json ---- */

  function scanScenes() {
    const units = [];
    let dirs = [];
    try { dirs = fs.readdirSync(memRoot, { withFileTypes: true }); } catch (e) { return units; }
    dirs.forEach(function (d) {
      if (!d.isDirectory() || d.name.charAt(0) === '_') return;
      const idxFile = path.join(memRoot, d.name, '_索引.json');
      let idx = null;
      try { idx = JSON.parse(fs.readFileSync(idxFile, 'utf8')); } catch (e) { return; }
      const entries = Array.isArray(idx.entries) ? idx.entries : [];
      entries.forEach(function (e) {
        if (!e || !e.path) return;
        if (SKIP_KINDS.has(String(e.kind || ''))) return;
        units.push(metaOf(d.name, e, idx.profile));
      });
    });
    return units;
  }

  /* ---- 2.4b 扫描：项目根 memory\_索引.json 的正文（docs） ----
     只认 _共享记忆\项目.json 登记过的项目；没登记 / 没索引 / 目录不在都跳过，不按目录名猜。
     项目正文的 unitId 与注入端（插件\记忆回响 projectRecall）同一口径，否则面板与注入会算出两个 R。 */
  function projectMetaOf(project, doc, rel) {
    const tags = Array.isArray(doc.tags) ? doc.tags.map(String) : [];
    const category = String(rel || '').split('/')[1] || '';
    const exempt = tags.indexOf('核心') >= 0 || PROJECT_EXEMPT_CATEGORIES.has(category);
    return {
      id: unitId(PROJECT_SCENE_PREFIX + String(project.name), rel),
      scene: PROJECT_SCENE_PREFIX + String(project.name),
      profile: 'project',
      kind: '项目记忆',
      title: String(doc.title || doc.path || ''),
      rel: String(rel || ''),
      date: String(doc.date || ''),
      person: '',
      s0: exempt ? 90 : PROJECT_S0,
      exempt: exempt,
      createdAt: dateOf(doc.date),
      root: String(project.root || ''),
    };
  }

  function scanProjects() {
    const units = [];
    let reg = null;
    try { reg = JSON.parse(fsx.readText(projectRegPath) || 'null'); } catch (e) { return units; }
    const list = isObj(reg) && Array.isArray(reg.projects) ? reg.projects : [];
    const today = new Date().toISOString().slice(0, 10);
    list.forEach(function (p) {
      if (!isObj(p)) return;
      const name = String(p.name || '').trim();
      const root = String(p.memoryRoot || '').trim();
      if (!name || !root) return;
      const idxFile = String(p.memoryIndex || path.join(root, 'memory', '_索引.json'));
      let idx = null;
      try { idx = JSON.parse(fsx.readText(idxFile) || 'null'); } catch (e) { return; }
      if (!isObj(idx)) return;
      const docs = Array.isArray(idx.docs) ? idx.docs : [];
      docs.forEach(function (doc) {
        if (!isObj(doc) || !doc.path) return;
        if (doc.expires && String(doc.expires) < today) return;
        const rel = 'memory/' + String(doc.path).replace(/\\/g, '/');
        const category = rel.split('/')[1] || '';
        if (PROJECT_SKIP_CATEGORIES.has(category)) return;
        units.push(projectMetaOf({ name: name, root: root }, doc, rel));
      });
    });
    return units;
  }

  function scan() { return scanScenes().concat(scanProjects()); }

  /* ---- 2.5 想起 / 冻结 / 解冻 ---- */

  function review(meta, rating) {
    if (!meta || !meta.id) return { ok: false, err: '缺单元' };
    if (rating !== 'good' && rating !== 'hard') return { ok: false, err: '评分只能是 good / hard' };
    const st = loadState();
    const now = Date.now();
    if (st.settings.mode === 'off') return { ok: false, err: '记忆代谢是关的' };
    const rec = st.units[meta.id];
    if (rec && now - rec.last < st.settings.cooldownMin * 60000) {
      return { ok: true, skipped: true, unit: decorate(meta, st, now, 30) };
    }
    const cur = decorate(meta, st, now, 0);
    st.units[meta.id] = {
      S: nextStability(cur.S, cur.D, cur.R, rating),
      D: nextDifficulty(cur.D, rating),
      last: now,
      reps: (rec ? rec.reps : 0) + 1,
      hard: (rec ? rec.hard : 0) + (rating === 'hard' ? 1 : 0),
    };
    const w = saveState(st);
    if (!w.ok) return w;
    return { ok: true, unit: decorate(meta, st, now, 30) };
  }

  function reviewById(id, rating) {
    const meta = scan().filter(function (m) { return m.id === id; })[0];
    if (!meta) return { ok: false, err: '找不到这条记忆：' + id };
    return review(meta, rating);
  }

  function reset(id) {
    const st = loadState();
    if (!st.units[id]) return { ok: true, removed: false };
    delete st.units[id];
    const w = saveState(st);
    return w.ok ? { ok: true, removed: true } : w;
  }

  /* ---- 2.6 报告（面板 / 命令行共用） ---- */

  function report(opt) {
    const o = opt || {};
    const st = loadState();
    const now = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
    const ahead = Number.isFinite(Number(o.aheadDays)) ? Number(o.aheadDays) : 30;
    const all = scan().map(function (m) { return decorate(m, st, now, ahead); });
    const byScene = {};
    let frozen = 0;
    let exempt = 0;
    let sumR = 0;
    let willFreeze = 0;
    all.forEach(function (u) {
      const s = u.scene;
      byScene[s] = byScene[s] || { scene: s, total: 0, frozen: 0 };
      byScene[s].total++;
      if (u.frozen) { frozen++; byScene[s].frozen++; }
      if (u.exempt) exempt++; else sumR += u.R;
      if (u.willFreeze) willFreeze++;
    });
    let rows = all.filter(function (u) {
      if (o.scene && u.scene !== String(o.scene)) return false;
      if (o.frozenOnly && !u.frozen) return false;
      if (o.q && u.title.indexOf(String(o.q)) < 0 && u.rel.indexOf(String(o.q)) < 0) return false;
      return true;
    });
    // 排序：冻结在前 → R 低在前 → 标题
    rows.sort(function (a, b) {
      return (Number(b.frozen) - Number(a.frozen)) || (a.R - b.R) || String(a.title).localeCompare(String(b.title));
    });
    const total = rows.length;
    const limit = Math.max(1, Math.min(500, Number(o.limit) || 200));
    const list = rows.slice(0, limit);
    return {
      ok: true,
      at: new Date(now).toISOString(),
      aheadDays: ahead,
      settings: st.settings,
      counts: {
        total: all.length,
        frozen: frozen,
        exempt: exempt,
        willFreeze: willFreeze,
        avgR: all.length - exempt ? Number((sumR / (all.length - exempt)).toFixed(3)) : 0,
        scenes: Object.keys(byScene).map(function (k) { return byScene[k]; }).sort(function (a, b) { return b.total - a.total; }),
      },
      filtered: total,
      units: list,
    };
  }

  /* ---- 2.7 自检：公式边界 + 临时目录往返 ---- */

  function selfTest() {
    const checks = [];
    function ok(name, cond, got) { checks.push({ name: name, ok: !!cond, got: got === undefined ? '' : String(got) }); }
    ok('R(0, 10) = 1', Math.abs(retrievability(0, 10) - 1) < 1e-9, retrievability(0, 10));
    ok('R(10, 10) ≈ 0.9', Math.abs(retrievability(10, 10) - 0.9) < 1e-3, retrievability(10, 10).toFixed(4));
    ok('R 随天数单调降', retrievability(30, 10) < retrievability(10, 10));
    ok('good 拉长 S', nextStability(10, 5.5, 0.6, 'good') > 10, nextStability(10, 5.5, 0.6, 'good').toFixed(2));
    ok('hard 也拉长但更慢', nextStability(10, 5.5, 0.6, 'hard') > 10 && nextStability(10, 5.5, 0.6, 'hard') < nextStability(10, 5.5, 0.6, 'good'));
    ok('hard 抬 D', nextDifficulty(5.5, 'hard') > 5.5, nextDifficulty(5.5, 'hard').toFixed(2));
    ok('good 微降 D', nextDifficulty(5.5, 'good') <= 5.5, nextDifficulty(5.5, 'good').toFixed(2));
    ok('S 有上界', nextStability(3650, 1, 0.1, 'good') <= S_MAX);
    ok('冻结线内', retrievability(365, 10) < 0.5, retrievability(365, 10).toFixed(3));

    // 临时目录往返：建一份索引 → 扫描 → 冻结 → 想起一次 → 解冻
    const os = require('node:os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memdecay-'));
    const oldDate = new Date(Date.now() - 400 * DAY).toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    const sceneDir = path.join(tmp, '测试');
    fs.mkdirSync(sceneDir, { recursive: true });
    fs.writeFileSync(path.join(sceneDir, '_索引.json'), JSON.stringify({
      version: 2, scene: '测试', profile: 'meta', entries: [
        { path: '决策\\很久以前.md', kind: '决策', title: '很久以前的事', date: oldDate, tags: ['决策'] },
        { path: '坑\\今天.md', kind: '坑', title: '今天的事', date: today, tags: ['坑'] },
        { path: '定论\\规律.md', kind: '定论', title: '一条规律', date: oldDate, tags: ['定论'] },
      ],
    }), 'utf8');
    // 项目记忆正文（2026-12-03）：登记表 → 项目根 memory\_索引.json → docs 也要进扫描
    const projRoot = path.join(tmp, '示例项目');
    fs.mkdirSync(path.join(projRoot, 'memory', 'decisions'), { recursive: true });
    fs.mkdirSync(path.join(projRoot, 'memory', 'architecture'), { recursive: true });
    fs.writeFileSync(path.join(projRoot, 'memory', '_索引.json'), JSON.stringify({
      version: 1, project: '示例项目', docs: [
        { path: 'decisions/今天的决定.md', category: 'decisions', title: '今天的决定', date: today },
        { path: 'architecture/接口约定.md', category: 'architecture', title: '接口约定', date: oldDate },
        { path: 'archive/旧事.md', category: 'archive', title: '已归档的旧事', date: oldDate },
      ],
    }), 'utf8');
    fs.mkdirSync(path.join(tmp, '_共享记忆'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '_共享记忆', '项目.json'), JSON.stringify({
      projects: [{ name: '示例项目', memoryRoot: projRoot }],
    }), 'utf8');
    const core = createCore({ shellDir: shellDir, memRoot: tmp, statePath: path.join(tmp, 'state.json'), socialPath: path.join(tmp, 'nope.json') });
    const rep0 = core.report({ now: Date.now(), aheadDays: 30 });
    ok('扫描到 5 条（3 场景 + 2 项目正文，archive 跳过）', rep0.counts.total === 5, rep0.counts.total);
    ok('旧条目被冻结', rep0.counts.frozen === 1, rep0.counts.frozen);
    ok('豁免 2 条（定论 + 架构）', rep0.counts.exempt === 2, rep0.counts.exempt);
    const projUnits = rep0.units.filter(function (u) { return u.kind === '项目记忆'; });
    ok('项目正文进扫描', projUnits.length === 2, projUnits.length);
    ok('项目 unitId 带项目名', projUnits.every(function (u) { return u.id.indexOf('mem:项目·示例项目/memory/') === 0; }), projUnits[0] && projUnits[0].id);
    ok('架构文档按定论豁免', projUnits.some(function (u) { return u.exempt && u.title === '接口约定'; }), rep0.counts.exempt);
    ok('报告带回 R 与年龄', rep0.units.length === 5 && typeof rep0.units[0].R === 'number', rep0.units.length);
    const oldUnit = rep0.units.filter(function (u) { return u.frozen; })[0];
    ok('冻结条目查得到', !!oldUnit, oldUnit && oldUnit.id);
    const rv = core.reviewById(oldUnit.id, 'good');
    ok('想起一次能落盘', rv.ok, rv.err || '');
    const rep1 = core.report({ now: Date.now(), aheadDays: 30 });
    ok('想起后解冻', rep1.counts.frozen === 0, rep1.counts.frozen);
    const st = core.loadState();
    ok('状态只有五个数字字段', !!st.units[oldUnit.id] && Object.keys(st.units[oldUnit.id]).length === 5, Object.keys(st.units[oldUnit.id] || {}).join(','));
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 可静默：临时目录删不掉不影响结论 */ }
    return { ok: checks.every(function (c) { return c.ok; }), checks: checks, paths: { memRoot: memRoot, state: statePath } };
  }

  return {
    paths: { memRoot: memRoot, state: statePath, social: socialPath, projectReg: projectRegPath },
    retrievability: retrievability,
    nextStability: nextStability,
    nextDifficulty: nextDifficulty,
    loadState: loadState,
    saveState: saveState,
    setSettings: setSettings,
    settings: function () { return loadState().settings; },
    scan: scan,
    metaOf: metaOf,
    projectMetaOf: projectMetaOf,
    decorate: decorate,
    review: review,
    reviewById: reviewById,
    reset: reset,
    report: report,
    selfTest: selfTest,
  };
}

const def = createCore({});

module.exports = {
  createCore: createCore,
  retrievability: retrievability,
  nextStability: nextStability,
  nextDifficulty: nextDifficulty,
  clamp: clamp,
  DEFAULT_SETTINGS: DEFAULT_SETTINGS,
  paths: def.paths,
  loadState: def.loadState,
  saveState: def.saveState,
  setSettings: def.setSettings,
  settings: def.settings,
  scan: def.scan,
  metaOf: def.metaOf,
  projectMetaOf: def.projectMetaOf,
  decorate: def.decorate,
  review: def.review,
  reviewById: def.reviewById,
  reset: def.reset,
  report: def.report,
  selfTest: def.selfTest,
};
