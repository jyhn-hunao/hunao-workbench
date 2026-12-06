// 程序开发场景「项目下拉」的后端：列出项目 → 把 AI 面板切到该项目的会话。
//
// 为什么单独一个文件（而不是继续往 main.js 里塞）：
//   ① main.js 已经 260KB，再加两百行没人能一眼看全；
//   ② 这里的判断要能脱离 Electron 单测（scripts\project-switch-selfcheck.mjs 直接 require 本文件）；
//   ③ 以后命令行脚本要复用同一套口径，不必复制粘贴。
//
// 口径（2026-11-27 改：一个 agent 多工位之后，切项目不再换会话）：
//   · 一个项目 = 一个「定位」（pinTarget 首项），**不是**一条会话。会话永远是主会话那一条，
//     人格卡 / 工位卡 / 关系情绪 / 场景记忆都跟着会话走，换项目不该把它们一起换掉；
//   · 「换项目」= 只改 AI 面板的 pinTarget（项目名 + 场景名兜底），再把 Git 面板的 repo
//     换到项目根、把定位卡的「当前项目」一行同步掉；sessionId / sessionTitle 一个字节都不动；
//   · 项目规矩不再靠「会话 cwd = 项目根 ⇒ 引擎读项目 AGENTS.md」，改由 插件\记忆回响 每轮注入
//     个人规范（铁律 + 偏好卡 + 按项目清单挑的栈纲要）—— 所以不带项目会话也能守住规矩；
//   · 没登记的项目**不硬切**：返回 needOnboard，让人先跑 attach-project.mjs（不静默兜底）；
//   · 项目根不是 git 仓库时**不动 Git 面板**，把原因放进 warnings（不假装切好了）。
//   · 伞目录项目（根不是仓库、下面几个独立仓）：按一级子仓认；项目.json 的 gitRepo 记住上次用的仓，
//     多仓又没选过就留空 + warning（Git 面板顶部给选择器，scene:project-git-repo 落盘）。
// ⛔ 别再让这里改 sessionId：那会把面板从主会话换走，人格与工位卡当场失效，而且下拉里
//    没有「主会话」这一项，用户回不去（2026-11-27 实测过这个死路）。
//
// 纯函数优先：文件读写由调用方注入 fsx（main 用 fs，测试用内存/临时目录），本文件不 require('fs')。
'use strict';

const path = require('path');
const { createDatabase } = require('./database');

// ---------- 路径与 JSON ----------
function norm(p) {
  return String(p || '').replace(/[\\/]+/g, '\\').replace(/\\+$/, '').toLowerCase();
}

function readJson(fsx, p) {
  const t = fsx.readText(p);
  if (t == null) return null;
  try { return JSON.parse(t); } catch (e) { return null; }
}

function uniq(list) {
  const out = [];
  for (const x of list) {
    const v = String(x == null ? '' : x).trim();
    if (v && out.indexOf(v) < 0) out.push(v);
  }
  return out;
}

// ---------- 会话索引：逐会话文件（真源）+ 总表（补齐） ----------
function collectSessions(fsx, dshHome) {
  const out = new Map();
  const dir = path.join(dshHome, 'storages', 'session_projcache', 'sessions');
  for (const f of (fsx.readDir(dir) || [])) {
    if (!f.endsWith('.json')) continue;
    const j = readJson(fsx, path.join(dir, f));
    const rec = j && j.record;
    if (!rec) continue;
    const rows = rec.rows || {};
    out.set(f.replace(/\.json$/, ''), {
      id: f.replace(/\.json$/, ''),
      title: String((rows.title && rows.title.val) || '').trim(),
      cwd: String((rec.identity && rec.identity.cwd) || ''),
      createdAt: Number((rec.identity && rec.identity.createdAt) || 0)
    });
  }
  const total = readJson(fsx, path.join(dshHome, 'storages', 'session_projcache.json'));
  const tbl = total && total.tables && total.tables.sessions;
  if (tbl && typeof tbl === 'object') {
    for (const id of Object.keys(tbl)) {
      if (out.has(id)) continue;
      const v = tbl[id] || {};
      const rows = v.rows || {};
      out.set(id, {
        id,
        title: String((rows.title && rows.title.val) || '').trim(),
        cwd: String((v.identity && v.identity.cwd) || ''),
        createdAt: Number((v.identity && v.identity.createdAt) || 0)
      });
    }
  }
  return out;
}

// 一个项目该用哪条会话：① 面板当前会话（若属于这个项目，切回来不动）→ ② 标题与项目名逐字相等
// → ③ 与面板记着的会话标题相等 → ④ 标题包含关系唯一命中 → ⑤ 最近建的那条。
// 空标题的会话（引擎里叫「无标题」）排在最后：它没法当 pinTarget 用。
function pickSession(pool, name, currentId, currentTitle) {
  if (!pool.length) return null;
  if (currentId) {
    const hit = pool.filter((s) => s.id === currentId)[0];
    if (hit) return hit;
  }
  const titled = pool.filter((s) => s.title);
  const cand = titled.length ? titled : pool;
  const exact = cand.filter((s) => s.title === name);
  if (exact.length) return exact[0];
  if (currentTitle) {
    const byOld = cand.filter((s) => s.title === currentTitle)[0];
    if (byOld) return byOld;
  }
  const fuzzy = cand.filter((s) => s.title && (s.title.indexOf(name) >= 0 || name.indexOf(s.title) >= 0));
  if (fuzzy.length === 1) return fuzzy[0];
  return cand[0];
}

// 一个项目能被 pinTarget 认出来的名字：正名 + 别名（插件的 projectOf 按同一套口径匹配）
function namesOf(item) {
  const name = String((item && item.name) || '').trim();
  const aliases = Array.isArray(item && item.aliases) ? item.aliases.map(String) : [];
  return uniq([name].concat(aliases));
}

// ---------- 扫描同级目录：把"还没接入的项目"也列出来 ----------
// 为什么要有：只列已登记项目的话，用户装完这个功能也只看到一条（他自己只接了一个项目），
// 等于还是没法切。这里沿用 attach-project.mjs 的同一个根（项目父目录），只认有工程标志的目录。
var PROJECT_MARKERS = ['.git', 'AGENTS.md', 'package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'pom.xml', 'build.gradle'];
function scanProjects(fsx, currentRoot, exclude) {
  if (!currentRoot) return [];
  const parent = path.dirname(currentRoot);
  if (!parent || parent === currentRoot) return [];
  const skip = new Set((exclude || []).map(norm));
  const kids = fsx.readDir(parent);
  if (!kids || !kids.length || kids.length > 200) return [];   // 盘根之类的大目录不扫
  const out = [];
  for (const name of kids) {
    if (/^[._]/.test(name) || name === 'node_modules') continue;
    const dir = path.join(parent, name);
    if (skip.has(norm(dir))) continue;                         // 壳自己 / 工作台根：不是"可干活的项目"
    let isDir = false;
    try { isDir = typeof fsx.isDir === 'function' ? fsx.isDir(dir) : true; } catch (e) { isDir = false; }
    if (!isDir) continue;
    let marker = false;
    for (const m of PROJECT_MARKERS) {
      try { if (fsx.exists(path.join(dir, m))) { marker = true; break; } } catch (e) { /* next */ }
    }
    if (!marker) continue;
    out.push({ name: name, root: dir });
  }
  return out;
}

// ---------- 项目里的 git 仓库 ----------
// 2026-12-03：grape 这种「伞目录」根不是 git 仓库，真正干活的是它下面的几个子仓（grape-ui / grape-service / grape-algo）。
// 口径：
//   · 项目根自己是仓库 ⇒ 就用根（普通项目不受影响）；
//   · 否则只看**一级子目录**里哪些带 .git（不递归：node_modules / target 里面的仓库不是这个项目的活）；
//   · 多个仓时由 项目.json 的 gitRepo 记住「这个项目上次用的仓」，没记过就留给人在 Git 面板里选（不瞎猜）。
function gitReposOf(fsx, root) {
  if (!root) return [];
  try { if (fsx.exists(path.join(root, '.git'))) return [root]; } catch (e) { return []; }
  const out = [];
  let kids = [];
  try { kids = fsx.readDir(root) || []; } catch (e) { return out; }
  for (const name of kids) {
    const n = String(name || '');
    if (!n || /^[._]/.test(n) || n === 'node_modules' || n === 'dist' || n === 'build' || n === 'target') continue;
    const dir = path.join(root, n);
    let isDir = true;
    try { isDir = typeof fsx.isDir === 'function' ? fsx.isDir(dir) : true; } catch (e) { isDir = false; }
    if (!isDir) continue;
    try { if (fsx.exists(path.join(dir, '.git'))) out.push(dir); } catch (e) { /* 可静默：目录项读不了（权限/竞态）就当它不是子仓 */ }
  }
  out.sort(function (a, b) { return String(a).localeCompare(String(b)); });
  return out;
}

// ---------- 场景 json 的定点改写 ----------
// 为什么不用 JSON.parse → stringify：那会把整个文件重排（pinTarget / homeFolders 这些行内数组会被拆成多行），
// 每次切换都产生一大片无意义 diff。这里只改目标面板对象里的那几个值，其余字节原样保留。
function findObjectRangeById(text, id) {
  const n = text.length;
  let inStr = false, esc = false, strStart = 0, key = null;
  const stack = [];
  let found = null;
  for (let i = 0; i < n; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (c === '\\') { esc = true; continue; }
      if (c !== '"') continue;
      inStr = false;
      const s = text.slice(strStart, i);
      let j = i + 1;
      while (j < n && /\s/.test(text[j])) j++;
      if (text[j] === ':') { key = s; continue; }          // 这是键
      if (key === 'id' && s === id && stack.length) {       // 这是目标对象的 id 值
        found = { start: stack[stack.length - 1], depth: stack.length };
      }
      key = null;
      continue;
    }
    if (c === '"') { inStr = true; esc = false; strStart = i + 1; continue; }
    if (c === '{') { stack.push(i); continue; }
    if (c === '}') {
      const depth = stack.length;
      stack.pop();
      if (found && depth === found.depth) return { start: found.start, end: i };
    }
  }
  return null;
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 在一个面板对象块里改若干字段；字段不存在就直接失败（宁可不写，也不留半个配置）。
function setKeys(block, values) {
  let out = block;
  for (const k of Object.keys(values)) {
    const re = new RegExp('("' + escapeRe(k) + '"\\s*:\\s*)("(?:[^"\\\\]|\\\\.)*"|\\[[^\\]]*\\]|true|false|null|-?\\d+(?:\\.\\d+)?)');
    if (!re.test(out)) return { ok: false, err: '这个面板没有 "' + k + '" 字段' };
    out = out.replace(re, function (m, head) { return head + values[k]; });
  }
  return { ok: true, text: out };
}

function patchScenario(text, opts) {
  let scene;
  try { scene = JSON.parse(text); } catch (e) { return { ok: false, err: '场景 JSON 解析失败：' + e.message }; }
  const panels = Array.isArray(scene.panels) ? scene.panels : [];
  // 一个场景可能挂两块 AI 面板（程序开发：工作区 + 项目）⇒ 没给 panelId 时不许乱改第一块，优先挑带项目下拉的
  const target = panels.filter((p) => p.type === 'harness' && (!opts.panelId || p.id === opts.panelId))[0]
    || panels.filter((p) => p.type === 'harness' && p.projectSwitch)[0]
    || panels.filter((p) => p.type === 'harness')[0];
  if (!target) return { ok: false, err: '场景里没有 harness 面板' };

  const warnings = [];
  const range = findObjectRangeById(text, target.id);
  if (!range) return { ok: false, err: '定位不到面板对象：' + target.id };

  // 只拼 pinTarget：第一项 = 项目名（插件的 projectOf 按 name / aliases 认项目），
  // 第二项沿用 attach-project.mjs 的约定 = 场景名，作为名字对不上时的兜底候选。
  const want = uniq([opts.projectName, opts.sceneName]);
  if (!want.length) return { ok: false, err: '没有项目名可写进 pinTarget' };
  const pin = '[' + want.map(function (x) { return JSON.stringify(x); }).join(', ') + ']';
  const patched = setKeys(text.slice(range.start, range.end + 1), { pinTarget: pin });
  if (!patched.ok) return { ok: false, err: patched.err + '（面板 ' + target.id + '）' };

  let out = text.slice(0, range.start) + patched.text + text.slice(range.end + 1);

  // Git 面板：项目根是仓库 / 伞目录里选好了子仓才跟着换；没选就明说原因（不假装切好了）
  const gitRoot = String(opts.gitRoot || '');
  const repos = Array.isArray(opts.gitRepos) ? opts.gitRepos : [];
  const isGit = !!gitRoot && (typeof opts.isGit === 'function' ? opts.isGit(gitRoot) : true);
  let gitWhy = '';
  if (!gitRoot) {
    gitWhy = repos.length > 1
      ? ('「' + String(opts.projectName || '') + '」有 ' + repos.length + ' 个独立仓，还没选用哪个')
      : ('「' + String(opts.projectName || '') + '」不是 git 仓库');
  } else if (!isGit) {
    gitWhy = gitRoot + ' 不是 git 仓库';
  }
  let gitChanged = 0;   // 真写进去几块：0 = Git 面板没动（不是仓库 / 没选子仓 / 定位不到），界面别硬把仓库换过去
  for (const g of panels.filter((p) => p.type === 'git')) {
    if (!Object.prototype.hasOwnProperty.call(g, 'repo')) continue;
    if (!isGit) { warnings.push('Git 面板仍指向 ' + g.repo + '（' + gitWhy + '）'); continue; }
    const gr = findObjectRangeById(out, g.id);
    if (!gr) { warnings.push('Git 面板没定位到：' + g.id); continue; }
    const gp = setKeys(out.slice(gr.start, gr.end + 1), { repo: JSON.stringify(opts.gitRoot) });
    if (!gp.ok) { warnings.push('Git 面板没改：' + gp.err); continue; }
    out = out.slice(0, gr.start) + gp.text + out.slice(gr.end + 1);
    gitChanged += 1;
  }

  // 写完先自证：JSON 仍合法、pinTarget 真的变了、**会话字段一个没动**（最后这条是硬要求，
  // 动一个字节就等于把面板从主会话换走，人格与工位卡当场失效）
  let check;
  try { check = JSON.parse(out); } catch (e) { return { ok: false, err: '改写后 JSON 不合法（未写入）：' + e.message }; }
  const p2 = (check.panels || []).filter((p) => p.id === target.id)[0];
  if (!p2 || !Array.isArray(p2.pinTarget) || p2.pinTarget[0] !== want[0]) {
    return { ok: false, err: '改写后的 pinTarget 与预期不一致（未写入）' };
  }
  if (p2.sessionId !== target.sessionId || p2.sessionTitle !== target.sessionTitle) {
    return { ok: false, err: '改写把会话字段动了（未写入）—— 切项目不该换会话' };
  }
  // git：告诉界面「这次到底有没有换 Git 仓库」——没换时连候选仓一起回去，界面能把「未选」说清楚
  return { ok: true, text: out, warnings, git: { changed: gitChanged, root: isGit ? gitRoot : '', repos: repos.slice() } };
}

// ---------- 定位卡 / 场景索引的同步点 ----------
// 定位卡 §一 一行：当前项目；场景索引表一行：会话名（pinTarget 名称）。
// 只改这两处已知的行，其余正文（含历史记录里的旧项目/旧 id）一律不动。
// ⛔ 两处都**不写会话 id**：切项目不换会话，写了就是把「面板钉在哪条会话」这条事实抹掉。
function patchContextCard(text, opts) {
  const name = String(opts.name || '').trim();
  let out = text, changed = false;
  const notes = [];
  const nameRe = /(\|\s*当前项目（pinTarget 首项）\s*\|\s*`)([^`]*)`/;
  if (nameRe.test(out)) {
    const n = out.replace(nameRe, function (m, head) { return head + name + '`'; });
    if (n !== out) { out = n; changed = true; }
  } else {
    notes.push('定位卡里没有「当前项目（pinTarget 首项）」行');
  }
  return { changed, text: out, notes };
}

function patchIdentityIndex(text, opts) {
  const eol = text.indexOf('\r\n') >= 0 ? '\r\n' : '\n';   // 按原行尾回写：这个文件是 CRLF，整篇用 \n 拼会变成全文件 diff
  const lines = text.split(/\r?\n/);
  const tag = '`' + opts.sceneId + '`';
  const panelTag = opts.panelId ? ('`' + opts.panelId + '`') : '';
  const notes = [];
  // 1. 先按「场景 + 面板」精确命中（一个场景可能挂两块 AI 面板：工作区 / 项目）；
  // 2. 只有该场景在表里就一行时才敢退回按场景命中；多行又对不上面板 ⇒ 报错不写（宁可不写，也不改错那条）。
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const cells = lines[i].split('|');
    if (cells.length < 7) continue;
    if (cells[1].trim() !== tag) continue;
    hits.push({ i: i, exact: !!panelTag && cells[2].trim() === panelTag });
  }
  const exact = hits.filter((x) => x.exact)[0];
  const only = hits.length === 1 ? hits[0] : null;
  const pick = exact || only;
  if (!pick) {
    notes.push(hits.length > 1
      ? ('场景索引表里 ' + opts.sceneId + ' 有 ' + hits.length + ' 行，但没有面板 id 为 ' + (opts.panelId || '(未给)') + ' 的行')
      : ('场景索引表里没有 ' + opts.sceneId + ' 这一行'));
    return { changed: false, text, notes };
  }
  const cells = lines[pick.i].split('|');
  cells[4] = ' ' + opts.name + ' ';
  // cells[5] 会话 id 保持原值：切项目不换会话（2026-11-27）
  lines[pick.i] = cells.join('|');
  return { changed: true, text: lines.join(eol), notes };
}

// ---------- 服务：list / switchTo ----------
function createService(ctx) {
  const fsx = ctx.fsx;
  const scenariosDir = ctx.scenariosDir;
  const dshHome = ctx.dshHome;
  // 唯一落盘入口（2026-11-27）：切项目要写三份文件（场景 json / 定位卡 / 身份索引）。
  // 三份全部自证通过才写，避免「场景切了、索引没跟上」的半个提交。
  const db = ctx.db || createDatabase({ fsx: fsx, onWarn: ctx.dbWarn || function () { } });

  function projectList(sceneId, panelId) {
    const sceneFile = path.join(scenariosDir, sceneId + '.json');
    const sceneText = fsx.readText(sceneFile);
    if (sceneText == null) return { ok: false, err: '场景文件读不到：' + sceneFile };
    let scene;
    try { scene = JSON.parse(sceneText); } catch (e) { return { ok: false, err: '场景 JSON 解析失败：' + e.message }; }
    const sceneName = String(scene.name || sceneId);
    const panels = Array.isArray(scene.panels) ? scene.panels : [];
    const panel = (panelId && panels.filter((p) => p.id === panelId && p.type === 'harness')[0])
      || panels.filter((p) => p.type === 'harness' && p.projectSwitch)[0]
      || panels.filter((p) => p.type === 'harness')[0];
    if (!panel) return { ok: false, err: '场景 ' + sceneId + ' 里没有 harness 面板' };

    const reg = readJson(fsx, path.join(dshHome, '场景记忆', '_共享记忆', '项目.json')) || {};
    const ws = readJson(fsx, path.join(dshHome, 'storages', 'workspace.json')) || {};
    const sessions = collectSessions(fsx, dshHome);
    const archived = new Set((ws.global && ws.global.archivedSessionIds) || []);
    const wsTable = (ws.tables && ws.tables.workspaces) || {};

    const byRoot = new Map();
    for (const p of (reg.projects || [])) {
      const root = (p.paths || [])[0];
      if (!root) continue;
      const owner = String(p.owner || '');
      // 登记表是全局的；别的场景的项目不进本场景的下拉（owner 空 = 不挑场景）
      if (owner && owner !== sceneName && owner !== sceneId) continue;
      byRoot.set(norm(root), {
        name: String(p.name || path.basename(root)),
        root: root,
        aliases: Array.isArray(p.aliases) ? p.aliases.map(String) : [],
        registered: true,
        owner: owner,
        gitRepo: String(p.gitRepo || '')      // 伞目录项目上次选用的仓（2026-12-03）
      });
    }
    // 工作区只用来"补会话"，不单独成为一项：DSH 的工作区不一定是一个项目
    // （本机就有个「工作区」是外壳的临时目录，里面躺着其它场景的会话——列出来会让 AI 面板钉到别人的会话上）。
    for (const id of Object.keys(wsTable)) {
      const w = wsTable[id] || {};
      const root = String(w.path || '');
      if (!root) continue;
      const hit = byRoot.get(norm(root));
      if (hit) { hit.workspaceId = id; hit.sessionIds = Array.isArray(w.sessionIds) ? w.sessionIds : []; }
    }

    const currentId = String(panel.sessionId || '');
    const currentTitle = String(panel.sessionTitle || '').trim();
    // 当前项目不再靠「面板指向哪条会话」认，而是靠 pinTarget 首项（2026-11-27 起切项目不换会话）
    const pinFirst = Array.isArray(panel.pinTarget) && panel.pinTarget.length ? String(panel.pinTarget[0] || '').trim() : '';

    // 扫同级目录：补「还没登记、但就在旁边」的项目。
    // 目录来源不再是面板会话的 cwd（2026-11-27 起切项目不换会话，主会话 cwd 是壳自己的工作区，
    // 不是项目盘）⇒ 改成「当前 pin 命中项目根的父目录」，没有就用第一个已登记项目根的父目录。
    const regRoots = Array.from(byRoot.values()).map((v) => v.root).filter(Boolean);
    const pinHit = Array.from(byRoot.values()).filter((v) => namesOf(v).indexOf(pinFirst) >= 0)[0];
    const scanRoot = (pinHit && pinHit.root) || regRoots[0] || '';
    if (scanRoot && ctx.scan !== false) {
      for (const d of scanProjects(fsx, scanRoot, ctx.exclude)) {
        const k = norm(d.root);
        if (byRoot.has(k)) continue;
        byRoot.set(k, { name: d.name, root: d.root, registered: false, discovered: true, owner: '', sessionIds: [] });
      }
    }

    const list = [];
    for (const item of byRoot.values()) {
      const pool = [];
      const seen = new Set();
      for (const [id, s] of sessions) {
        if (archived.has(id)) continue;
        const inWs = item.sessionIds && item.sessionIds.indexOf(id) >= 0;
        const sameCwd = s.cwd && norm(s.cwd) === norm(item.root);
        if (!inWs && !sameCwd) continue;
        if (seen.has(id)) continue;
        seen.add(id);
        pool.push(s);
      }
      pool.sort((a, b) => b.createdAt - a.createdAt);
      const chosen = pickSession(pool, item.name, currentId, currentTitle);
      // 没标题的会话（引擎里的「无标题」）不能当钉子用：pinTarget 只能靠标题认人
      const usable = chosen && chosen.title ? chosen : null;
      const isCur = namesOf(item).indexOf(pinFirst) >= 0;
      // git 目标：根是仓库就是根；否则看一级子仓。多个时用 项目.json 记的 gitRepo，没记过 = 空（交给界面选）
      const gitRepos = gitReposOf(fsx, item.root);
      const wanted = item.gitRepo && gitRepos.filter((r) => norm(r) === norm(item.gitRepo))[0];
      const gitPick = wanted || (gitRepos.length === 1 ? gitRepos[0] : '');
      list.push(Object.assign({}, item, {
        gitRepos: gitRepos,
        gitRepo: gitPick,
        // 「会话」这两个字段只用于显示「切过去之后面板用哪条」：
        //   · 当前项目 = 面板现在这条（主会话）本身；
        //   · 其它项目 = 它历史上的独立会话，纯展示，选中**不会**切过去（切项目不换会话）。
        hasSession: isCur ? !!currentId : !!usable,
        sessionId: isCur ? currentId : (usable ? usable.id : ''),
        sessionTitle: isCur ? currentTitle : (usable ? usable.title : ''),
        sessionCount: pool.length,
        current: isCur
      }));
    }
    list.sort(function (a, b) {
      if (a.registered !== b.registered) return a.registered ? -1 : 1;
      if (a.hasSession !== b.hasSession) return a.hasSession ? -1 : 1;
      return String(a.name).localeCompare(String(b.name), 'zh');
    });
    return {
      ok: true,
      sceneId: sceneId,
      sceneName: sceneName,
      panelId: panel.id,
      current: list.filter((p) => p.current)[0] || null,
      projects: list
    };
  }

  function switchTo(sceneId, panelId, root) {
    const res = projectList(sceneId, panelId);
    if (!res.ok) return res;
    const item = res.projects.filter((p) => norm(p.root) === norm(root))[0];
    if (!item) return { ok: false, notListed: true, err: '项目列表里没有这个目录：' + root };
    // 没登记的项目不硬切：记忆根 / owner 要先落到 项目.json，否则项目薄卡与召回都读不到
    if (!item.registered) {
      return {
        ok: false,
        needOnboard: true,
        root: item.root,
        name: item.name,
        err: '「' + item.name + '」还没接入工作台：先跑 node 外壳\\scripts\\attach-project.mjs --root "' + item.root + '"'
      };
    }

    // ---- 阶段 1：算（一份都不落盘）----
    const sceneFile = path.join(scenariosDir, sceneId + '.json');
    const text = fsx.readText(sceneFile);
    if (text == null) return { ok: false, err: '场景文件读不到：' + sceneFile };
    // 伞目录只跟「选过的 / 唯一能确定的」子仓；多仓又没选过就留空 ⇒ patchScenario 记 warning，界面给选择器
    const repos = gitReposOf(fsx, item.root);
    const wanted = item.gitRepo && repos.filter((r) => norm(r) === norm(item.gitRepo))[0];
    const gitTarget = wanted || (repos.length === 1 ? repos[0] : '');
    const patched = patchScenario(text, {
      panelId: res.panelId,
      projectName: item.name,
      sceneName: res.sceneName || sceneId,
      projectRoot: item.root,
      gitRoot: gitTarget,
      gitRepos: repos,
      isGit: function (p) { return !!p && fsx.exists(path.join(p, '.git')); }
    });
    if (!patched.ok) return patched;

    const docs = [];
    const jobs = [{
      file: sceneFile, text: patched.text, label: '场景 json',
      // 只许动这两个字段：pinTarget（钉项目）+ repo（Git 面板换仓库）；其余结构必须一模一样
      opts: { allowFields: ['pinTarget', 'repo'] }
    }];

    const cardFile = path.join(scenariosDir, sceneId + '-context.md');
    if (fsx.exists(cardFile)) {
      const r = patchContextCard(fsx.readText(cardFile) || '', { name: item.name });
      docs.push({ file: cardFile, changed: r.changed, notes: r.notes });
      if (r.changed) jobs.push({ file: cardFile, text: r.text, label: '定位卡', opts: { maxChangedLines: 2 } });
    }
    const idxFile = path.join(scenariosDir, '_场景身份索引.md');
    if (fsx.exists(idxFile)) {
      const r = patchIdentityIndex(fsx.readText(idxFile) || '', { sceneId: sceneId, panelId: res.panelId, name: item.name });
      docs.push({ file: idxFile, changed: r.changed, notes: r.notes });
      if (r.changed) jobs.push({ file: idxFile, text: r.text, label: '场景索引', opts: { maxChangedLines: 2 } });
    }

    // ---- 阶段 2：验（三份全部预检通过才动盘）----
    // 旧写法是边算边写：场景写了、索引对不上只留一条 note —— 那等于半个提交，用户看到「切了」但台账没跟上。
    for (const j of jobs) {
      const ck = db.check(j.file, j.text, j.opts);
      if (!ck.ok) return { ok: false, err: j.label + ' 未通过自证（未写入）：' + ck.err, docs: docs };
    }

    // ---- 阶段 3：落（每份自动留 .bak；fsx 有 rename 就是原子写）----
    const written = [];
    for (const j of jobs) {
      const w = db.write(j.file, j.text, j.opts);
      if (!w.ok) return { ok: false, err: j.label + ' 写入失败：' + w.err, written: written, docs: docs };
      written.push(path.basename(j.file));
    }

    // 会话没换：从刚自证过的文本里取回面板当前会话值，界面据此显示「会话保持 …」
    let kept = { sessionId: '', sessionTitle: '' };
    try {
      const j = JSON.parse(patched.text);
      const p = (j.panels || []).filter((x) => x.id === res.panelId)[0] || {};
      kept = { sessionId: String(p.sessionId || ''), sessionTitle: String(p.sessionTitle || '') };
    } catch (e) { /* 解析坏了也不影响：三份都已通过自证，这里只是给界面显示 */ }

    return {
      ok: true,
      sceneId: sceneId,
      panelId: res.panelId,
      project: { name: item.name, root: item.root, registered: !!item.registered, aliases: item.aliases || [] },
      // Git 面板这次有没有真换仓库（changed=false ⇒ 界面别调 setRepo，否则会把面板挪到非仓库目录）
      // repos = 候选仓：多仓未选时界面靠它画「未选（grape 有 3 个仓）」和选择器
      git: {
        changed: !!(patched.git && patched.git.changed),
        root: (patched.git && patched.git.root) || '',
        repos: (patched.git && patched.git.repos) || []
      },
      sessionUnchanged: true,
      panel: kept,
      docs: docs,
      written: written,
      warnings: patched.warnings
    };
  }

  // ---------- 子仓选择（2026-12-03）----------
  // 伞目录项目（如 grape）根不是 git 仓库，下面的子仓各自独立；Git 面板一次只能跟一个仓。
  // 这里落两处：① 项目.json 的 gitRepo（下次切项目自动跟）；② 场景 json 里 git 面板的 repo。
  // 不碰 pinTarget / 会话；仓库必须在当前项目 gitReposOf 里真实存在（界面传来的路径不信任）。
  function patchGitRepoOnly(text, repo) {
    let scene;
    try { scene = JSON.parse(text); } catch (e) { return { ok: false, err: '场景 JSON 解析失败：' + e.message }; }
    const panels = Array.isArray(scene.panels) ? scene.panels : [];
    let out = text, changed = 0;
    for (const g of panels.filter((p) => p.type === 'git')) {
      if (!Object.prototype.hasOwnProperty.call(g, 'repo')) continue;
      const gr = findObjectRangeById(out, g.id);
      if (!gr) continue;
      const gp = setKeys(out.slice(gr.start, gr.end + 1), { repo: JSON.stringify(repo) });
      if (!gp.ok) continue;
      out = out.slice(0, gr.start) + gp.text + out.slice(gr.end + 1);
      changed += 1;
    }
    if (!changed) return { ok: false, err: '场景里没有可改的 Git 面板' };
    try { JSON.parse(out); } catch (e) { return { ok: false, err: '改写后 JSON 不合法（未写入）：' + e.message }; }
    return { ok: true, text: out, panels: changed };
  }

  function setGitRepo(sceneId, panelId, repo) {
    const res = projectList(sceneId, panelId);
    if (!res.ok) return res;
    const cur = res.current;
    if (!cur) return { ok: false, err: '当前项目不明（pinTarget 为空）' };
    const repos = gitReposOf(fsx, cur.root);
    const want = repos.filter((r) => norm(r) === norm(repo))[0];
    if (!want) {
      return { ok: false, err: '「' + String(repo || '') + '」不是当前项目「' + cur.name + '」下的仓库', gitRepos: repos };
    }
    const sceneFile = path.join(scenariosDir, sceneId + '.json');
    const text = fsx.readText(sceneFile);
    if (text == null) return { ok: false, err: '场景文件读不到：' + sceneFile };
    const patched = patchGitRepoOnly(text, want);
    if (!patched.ok) return patched;

    const reg = readReg();
    const list = reg.projects.slice();
    const idx = list.findIndex((p) => norm((p.paths || [])[0] || '') === norm(cur.root));
    if (idx < 0) return { ok: false, err: '项目.json 里没有「' + cur.name + '」的登记' };
    list[idx] = Object.assign({}, list[idx], { gitRepo: want });
    const regText = JSON.stringify(Object.assign({}, reg, { projects: list }), null, 1) + '\n';

    // 两份都先自证，再落盘：场景 json 只许变 repo，项目.json 只许变 projects
    const ckS = db.check(sceneFile, patched.text, { allowFields: ['repo'], baseText: text });
    if (!ckS.ok) return { ok: false, err: '场景 json 未通过自证（未写入）：' + ckS.err };
    const ckR = db.check(regFile(), regText, { allowFields: ['projects'] });
    if (!ckR.ok) return { ok: false, err: '项目.json 未通过自证（未写入）：' + ckR.err };

    const wS = db.write(sceneFile, patched.text, { allowFields: ['repo'], baseText: text });
    if (!wS.ok) return { ok: false, err: '场景 json 写入失败：' + wS.err };
    const wR = db.write(regFile(), regText, { allowFields: ['projects'] });
    const warnings = [];
    if (!wR.ok) warnings.push('项目.json 没记住这个仓（下次切项目还会问）：' + wR.err);
    return {
      ok: true,
      project: cur.name,
      root: cur.root,
      repo: want,
      panels: patched.panels,
      written: ['场景 json'].concat(wR.ok ? ['项目.json'] : []),
      warnings: warnings
    };
  }

  // ---------- 项目登记 CRUD（2026-11-30）----------
  // 原来只有「attach-project.mjs」一条写入口：改名 / 改别名 / 换路径 / 取消登记都得手改 项目.json。
  // 现在面板能改，但写盘仍只走这里：先校验、再自证（allowFields 只放行 projects / pinTarget）、最后 db.write（自动 .bak + 原子写）。
  function regFile() { return path.join(dshHome, '场景记忆', '_共享记忆', '项目.json'); }

  function readReg() {
    const r = readJson(fsx, regFile());
    return (r && Array.isArray(r.projects)) ? r : { projects: [] };
  }

  function aliasesOf(p) {
    return Array.isArray(p && p.aliases) ? p.aliases.map(String) : [];
  }

  // 名字就是 pinTarget 的第一项：空 / 带路径分隔符 / 太长都会让「认项目」在半路失配
  function badName(n) {
    if (!n) return '项目名不能为空';
    if (n.length > 60) return '项目名太长（上限 60 字）';
    if (/[\\/:*?"<>|]/.test(n)) return '项目名不能带 \\ / : * ? " < > |';
    return '';
  }

  // 改名 / 取消登记后，场景 json 里的 pinTarget 还指着旧名字 ⇒ 一起改掉，否则工位卡与 Git 面板读的是个已失效的定位
  function repointPins(names, want) {
    const out = { cleared: [], renamed: [], failed: [] };
    let files = [];
    try { files = (fsx.readDir(scenariosDir) || []).filter((f) => /\.json$/.test(f) && !/^_/.test(f)); } catch (e) { return out; }
    for (const f of files) {
      const file = path.join(scenariosDir, f);
      const text = fsx.readText(file);
      if (text == null) continue;
      let scene;
      try { scene = JSON.parse(text); } catch (e) { continue; }
      const hits = (scene.panels || []).filter((p) => p.type === 'harness' && Array.isArray(p.pinTarget)
        && names.indexOf(String(p.pinTarget[0] || '')) >= 0);
      if (!hits.length) continue;
      let doc = text;
      let touched = false;
      for (const p of hits) {
        const range = findObjectRangeById(doc, p.id);
        if (!range) { out.failed.push(f + ' · 面板 ' + p.id); continue; }
        const pin = want ? '[' + [want, String(scene.name || scene.id) || ''].filter(Boolean)
          .map(function (x) { return JSON.stringify(x); }).join(', ') + ']' : '[]';
        const r = setKeys(doc.slice(range.start, range.end + 1), { pinTarget: pin });
        if (!r.ok) { out.failed.push(f + ' · 面板 ' + p.id + '：' + r.err); continue; }
        doc = doc.slice(0, range.start) + r.text + doc.slice(range.end + 1);
        touched = true;
      }
      if (!touched) continue;
      const wr = db.write(file, doc, { allowFields: ['pinTarget'] });
      if (!wr.ok) { out.failed.push(f + '：' + wr.err); continue; }
      (want ? out.renamed : out.cleared).push(f.replace(/\.json$/, ''));
    }
    return out;
  }

  function saveProject(req) {
    req = req || {};
    const root = String(req.root || '').trim();
    if (!root) return { ok: false, err: '没有指定项目根目录' };
    const reg = readReg();
    const list = reg.projects;
    const idx = list.findIndex(function (p) { return norm((p.paths || [])[0] || '') === norm(root); });
    if (idx < 0) return { ok: false, err: '项目.json 里没有这个目录：' + root + '（新目录用「＋ 接入新项目…」）' };
    const cur = list[idx];
    const oldName = String(cur.name || '').trim();

    // ---- 1. 校验（一条不过就整体不写）----
    const name = String(req.name == null ? cur.name : req.name).trim();
    const e1 = badName(name);
    if (e1) return { ok: false, err: e1 };
    const clashN = list.filter(function (p, i) {
      if (i === idx) return false;
      return String(p.name || '').trim() === name || aliasesOf(p).indexOf(name) >= 0;
    })[0];
    if (clashN) return { ok: false, err: '「' + name + '」已经是另一个项目的名字或别名：' + ((clashN.paths || [])[0] || '') };

    const aliases = (function () {
      const raw = req.aliases == null ? cur.aliases : req.aliases;
      const arr = Array.isArray(raw) ? raw : String(raw || '').split(/[,，;；\s]+/);
      const out = [];
      for (const a of arr) {
        const v = String(a || '').trim();
        if (!v || v === name || out.indexOf(v) >= 0) continue;
        out.push(v);
      }
      return out;
    })();
    const clashA = list.filter(function (p, i) {
      return i !== idx && aliasesOf(p).some(function (a) { return aliases.indexOf(a) >= 0; });
    })[0];
    if (clashA) return { ok: false, err: '别名和「' + String(clashA.name || '') + '」重复：' + aliases.join(' / ') };

    const newRoot = String(req.path == null || !String(req.path).trim() ? root : req.path).trim();
    if (!fsx.exists(newRoot) || (typeof fsx.isDir === 'function' && !fsx.isDir(newRoot))) {
      return { ok: false, err: '这个目录不存在（或不是目录）：' + newRoot };
    }
    const clashP = list.filter(function (p, i) {
      return i !== idx && norm((p.paths || [])[0] || '') === norm(newRoot);
    })[0];
    if (clashP) return { ok: false, err: '这个目录已经登记给「' + String(clashP.name || '') + '」了' };

    const owner = String(req.owner == null ? (cur.owner || '') : req.owner).trim();
    const warnings = [];

    // ---- 2. 项目记忆跟着名字 / 路径走（attach-project.mjs 的约定：记忆文件名 = 项目名）----
    const next = Object.assign({}, cur, {
      name: name,
      paths: uniq([newRoot].concat((cur.paths || []).slice(1).map(String))),
      aliases: aliases,
      owner: owner
    });
    if (cur.memory && oldName && oldName !== name) {
      const dir = path.dirname(String(cur.memory));
      const src = String(cur.memory);
      const dst = path.join(dir, name + '.md');
      if (fsx.exists(src)) {
        if (norm(src) === norm(dst)) {
          next.memory = dst;
        } else if (fsx.exists(dst)) {
          warnings.push('项目记忆没搬：' + dst + ' 已存在，仍指向旧文件');
        } else {
          try {
            if (typeof fsx.rename === 'function') {
              fsx.rename(src, dst);
              next.memory = dst;
            } else warnings.push('项目记忆没搬：缺 rename 能力');
          } catch (e) { warnings.push('项目记忆没搬：' + String((e && e.message) || e)); }
        }
      }
    }
    if (cur.memoryRoot && norm(cur.memoryRoot) === norm(root) && norm(newRoot) !== norm(root)) next.memoryRoot = newRoot;
    if (cur.memoryIndex && /memory[\\/]_索引\.json$/.test(String(cur.memoryIndex)) && norm(newRoot) !== norm(root)) {
      next.memoryIndex = path.join(newRoot, 'memory', '_索引.json');
    }
    // 子仓选择跟着项目根走（2026-12-03）：只有仓确实在旧根下面时才搬
    if (cur.gitRepo && norm(newRoot) !== norm(root)) {
      const oldRepo = String(cur.gitRepo);
      if (norm(oldRepo) === norm(root)) next.gitRepo = newRoot;
      else if (norm(oldRepo).indexOf(norm(root) + '\\') === 0) next.gitRepo = newRoot + oldRepo.slice(String(root).length);
    }

    // ---- 3. 写登记（allowFields 自证：只允许 projects 变）----
    const nextList = list.slice();
    nextList[idx] = next;
    const text = JSON.stringify(Object.assign({}, reg, { projects: nextList }), null, 1) + '\n';
    const w = db.write(regFile(), text, { allowFields: ['projects'] });
    if (!w.ok) return { ok: false, err: '项目.json 未写入：' + w.err };

    // ---- 4. 场景里的 pinTarget 同步（改名才需要）----
    let pins = null;
    if (oldName && oldName !== name) {
      pins = repointPins(uniq([oldName].concat(aliasesOf(cur))), name);
      if (pins.failed.length) warnings.push('这些场景的 pinTarget 没改过来：' + pins.failed.join('；'));
    }
    return { ok: true, project: next, renamed: oldName !== name, pins: pins, warnings: warnings };
  }

  function unregister(req) {
    const root = String((req && req.root) || '').trim();
    if (!root) return { ok: false, err: '没有指定项目' };
    const reg = readReg();
    const list = reg.projects;
    const idx = list.findIndex(function (p) { return norm((p.paths || [])[0] || '') === norm(root); });
    if (idx < 0) return { ok: false, err: '项目.json 里没有这个目录：' + root };
    const gone = list[idx];
    const text = JSON.stringify(Object.assign({}, reg, { projects: list.filter(function (p, i) { return i !== idx; }) }), null, 1) + '\n';
    const w = db.write(regFile(), text, { allowFields: ['projects'] });
    if (!w.ok) return { ok: false, err: '项目.json 未写入：' + w.err };
    const pins = repointPins(uniq([String(gone.name || '')].concat(aliasesOf(gone))), '');
    return {
      ok: true,
      removed: { name: String(gone.name || ''), root: root },
      cleared: pins.cleared,
      warnings: pins.failed.length ? ['这些场景的 pinTarget 没清掉：' + pins.failed.join('；')] : [],
      note: '只删了登记：磁盘目录、项目记忆文件都还在；要恢复用「＋ 接入新项目…」重接一次'
    };
  }

  return {
    list: projectList,
    switchTo: switchTo,
    setGitRepo: setGitRepo,
    saveProject: saveProject,
    unregister: unregister
  };
}

module.exports = {
  norm: norm,
  uniq: uniq,
  collectSessions: collectSessions,
  pickSession: pickSession,
  gitReposOf: gitReposOf,
  findObjectRangeById: findObjectRangeById,
  setKeys: setKeys,
  patchScenario: patchScenario,
  patchContextCard: patchContextCard,
  patchIdentityIndex: patchIdentityIndex,
  createService: createService
};
