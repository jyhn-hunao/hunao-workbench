#!/usr/bin/env node
// @功能台 {"name":"项目解析","group":"project","freq":"rare","plain":"多项目时判断一句话说的是哪个项目：显式名字/路径 > 当前会话目录 > 当前项目 pin > 最近工单；判不唯一就列候选。","why":"主会话 cwd 是工作台本体、pin 可能滞后；不猜项目，才能既少问又不串上下文。","label":"列项目"}
// project-resolver.mjs —— 项目解析（2026-12-03 · Super-agent P1 前置）
//
// 只回答一个问题：这句话 / 这张单归哪个项目？
// 证据强弱（高到低）：
//   1. 话里明确写了项目名 / 别名 / 路径（explicit）
//   2. 当前会话 cwd 落在项目目录下（cwd）——主会话 cwd 是工作台本体，故意不算
//   3. 当前项目 pin（pin）——主会话可能滞后，只当提示，输出里必须报依据
//   4. 最近一张工单的项目（recent）——只有「继续 / 接着 / 还是 / 刚才 / 这个 / 那张 / 这单 / 同一 / 上一个」才用
//
// 判不唯一就 ok:false + candidates，调用方列候选问人，不静默挑最近活跃。
// 数据来源：`场景记忆\_共享记忆\项目.json`；不写任何文件。

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');           // 12-源码照搬
const DSH_HOME = process.env.DSH_HOME || path.join(ROOT, '引擎数据', '.dsh');
const requireC = createRequire(import.meta.url);
const REG_FILE = path.join(DSH_HOME, '场景记忆', '_共享记忆', '项目.json');
const SHELL_DATA = process.env.DSH_SHELL_DATA || path.join(ROOT, '外壳', 'data');
const PIN_FILE = path.join(SHELL_DATA, '当前场景.json');
const WORKBENCH_ROOT = path.resolve(ROOT, '..');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return null; } // 可静默：没有登记表 / 坏 JSON 由调用方报「读不到」
}

// 1b. 会话 cwd：只读会话缓存，不加载引擎可执行文件（功能台能直接跑）
function sessionCwd(sid) {
  if (!sid) return '';
  const one = path.join(DSH_HOME, 'storages', 'session_projcache', 'sessions', sid + '.json');
  const j = readJson(one);
  if (j && j.record && j.record.identity) return String(j.record.identity.cwd || '');
  const total = readJson(path.join(DSH_HOME, 'storages', 'session_projcache.json'));
  const v = total && total.tables && total.tables.sessions && total.tables.sessions[sid];
  return String((v && v.identity && v.identity.cwd) || '');
}

// 1. 读项目登记表：只认 name / aliases / paths，不猜别的字段
function readProjects() {
  const j = readJson(REG_FILE);
  const list = j && Array.isArray(j.projects) ? j.projects : [];
  return {
    ok: list.length > 0,
    file: REG_FILE,
    list: list.filter((p) => p && p.name),
    err: list.length ? '' : ('读不到项目登记表：' + REG_FILE)
  };
}

function normPath(p) {
  return String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

function under(cwd, root) {
  const c = normPath(cwd);
  const r = normPath(root);
  if (!c || !r) return false;
  return c === r || c.startsWith(r + '\\');
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 2. 名字命中：英文按词边界，中文允许「工作台」命中「工作台本体」
function nameHit(text, name) {
  const t = String(text || '').toLowerCase();
  const n = String(name || '').trim().toLowerCase();
  if (!n) return false;
  if (/^[\x00-\x7f]+$/.test(n)) {
    return new RegExp('(^|[^a-z0-9_-])' + escapeRe(n) + '([^a-z0-9_-]|$)', 'i').test(t);
  }
  if (t.includes(n)) return true;
  if (n.startsWith(t) && t.trim().length >= 3) return true;
  // 中文别名允许用前 3 个字起头：「工作台」也能命中「工作台本体」
  if (n.length >= 3) {
    for (let len = n.length - 1; len >= 3; len--) {
      if (t.includes(n.slice(0, len))) return true;
    }
  }
  return false;
}

function namesOf(p) {
  return [p.name].concat(Array.isArray(p.aliases) ? p.aliases : []).filter(Boolean);
}

// 3a. 路径命中：必须落在分隔符边界上，避免 D:\work\mlw 命中 D:\work\mlw-old
function pathHit(text, root) {
  const nt = normPath(text);
  const nr = normPath(root);
  if (!nr) return false;
  for (let i = nt.indexOf(nr); i >= 0; i = nt.indexOf(nr, i + 1)) {
    const before = i > 0 ? nt.charAt(i - 1) : '';
    const after = nt.charAt(i + nr.length);
    const nameChar = /[a-z0-9_-]/;
    if (!nameChar.test(before) && !nameChar.test(after)) return true;
  }
  return false;
}

// 3. 显式命中：名字 / 别名 / 路径；返回去重后的项目
function explicitHits(projects, text) {
  const t = String(text || '');
  const hit = [];
  for (const p of projects) {
    const byName = namesOf(p).some((n) => nameHit(t, n));
    const byPath = (p.paths || []).some((root) => pathHit(t, root));
    if (byName || byPath) hit.push({ project: p, by: byPath ? '路径' : '名字' });
  }
  return hit;
}

// 4. cwd 命中：取最长的项目根（嵌套目录时别认错父项目）；工作台本体根不算
function cwdHit(projects, cwd) {
  const c = normPath(cwd);
  if (!c || c === normPath(WORKBENCH_ROOT)) return null;
  let best = null;
  for (const p of projects) {
    for (const root of (p.paths || [])) {
      if (!under(c, root)) continue;
      const len = normPath(root).length;
      if (!best || len > best.len) best = { project: p, root: root, len: len };
    }
  }
  return best;
}

// 5. 当前 pin：优先本会话的 seat，其次顶栏 pin；只认已登记的项目名/别名，认不出就当没有
function readPin(sessionId, projects) {
  const j = readJson(PIN_FILE);
  if (!j) return '';
  const seats = Array.isArray(j.seats) ? j.seats : [];
  const seat = seats.filter((s) => s && s.sessionId === sessionId)[0];
  const tries = [seat && seat.pin, j.pin].map((x) => String(x || '').trim()).filter(Boolean);
  for (const name of tries) {
    if (exactProject(projects, name)) return name;
  }
  return '';
}

function exactProject(projects, name) {
  const q = String(name || '').trim().toLowerCase();
  if (!q) return null;
  return projects.filter((p) => namesOf(p).some((n) => String(n).trim().toLowerCase() === q))[0] || null;
}

// 6. 最近工单：只在「继续 / 接着 / 还是 / 刚才 / 这个 / 那张 / 这单 / 同一 / 上一个」时用；没有工单表就跳过
function recentProject(projects, text) {
  if (!/继续|接着|还是|刚才|这个|那张|这单|同一|上一个/.test(String(text || ''))) return null;
  try {
    const store = requireC(path.join(ROOT, '外壳', 'ticket-store.js')).createStore({ dshHome: DSH_HOME });
    const rows = store.list({ includeClosed: true, limit: 50 });
    for (const t of rows) {
      if (!t.project) continue;
      const p = exactProject(projects, t.project);
      if (p) return { project: p, ticket: t.id };
    }
  } catch (e) {
    // 可静默：工单表还没建 / 读不到，不影响主判定
  }
  return null;
}

function candidatesOf(projects, hits) {
  const src = hits && hits.length ? hits.map((h) => h.project) : projects;
  const seen = {};
  return src.filter((p) => {
    if (seen[p.name]) return false;
    seen[p.name] = true;
    return true;
  }).map((p) => ({
    name: p.name,
    aliases: Array.isArray(p.aliases) ? p.aliases : [],
    paths: Array.isArray(p.paths) ? p.paths : []
  }));
}

function candNames(cands) {
  return cands.map((c) => c.name).join(' / ');
}

function conflictNote(chosen, other, label) {
  if (!other || !chosen || other.name === chosen.name) return '';
  return '（' + label + '：' + other.name + '，按证据强的走）';
}

/**
 * resolveProject({ text, sessionId, cwd, pin, source, allowPin })
 * - source: dispatch | event | manual | ''
 * - 事件（event）默认不拿 pin / 最近单，避免把用户当前项目带进外部消息
 */
export function resolveProject(input) {
  const i = input || {};
  const reg = readProjects();
  if (!reg.ok) {
    return { ok: false, project: '', confidence: '', evidence: '', candidates: [], say: reg.err, file: reg.file };
  }
  const projects = reg.list;
  const source = String(i.source || '');
  const allowPin = i.allowPin === undefined ? source !== 'event' : !!i.allowPin;
  const text = String(i.text || '').trim();

  // 1. 显式名字 / 路径：命中多个就是歧义，不挑
  const hits = explicitHits(projects, text);
  const uniq = candidatesOf(projects, hits);
  if (hits.length > 1) {
    return {
      ok: false, project: '', confidence: 'explicit', evidence: '你提到了多个项目',
      candidates: uniq, file: reg.file,
      say: '你提到了多个项目：' + candNames(uniq) + '。点一个，或说「按 ' + uniq[0].name + '」。'
    };
  }
  if (hits.length === 1) {
    const p = hits[0].project;
    const cy = cwdHit(projects, i.cwd);
    const pin = allowPin ? exactProject(projects, i.pin || readPin(i.sessionId, projects)) : null;
    return {
      ok: true, project: p.name, confidence: 'explicit', evidence: '你话里提到了「' + p.name + '」',
      candidates: uniq, file: reg.file,
      say: '按「' + p.name + '」做（依据：你话里提到了 ' + p.name + '）'
        + conflictNote(p, cy && cy.project, '当前会话目录')
        + conflictNote(p, pin, '当前 pin')
    };
  }

  // 2. 当前会话 cwd：项目会话最硬的证据；主会话工作台根已在 cwdHit 里排除
  const cy = cwdHit(projects, i.cwd);
  if (cy) {
    const pin = allowPin ? exactProject(projects, i.pin || readPin(i.sessionId, projects)) : null;
    return {
      ok: true, project: cy.project.name, confidence: 'cwd', evidence: '当前会话目录 ' + cy.root,
      candidates: [], file: reg.file,
      say: '按「' + cy.project.name + '」做（依据：当前会话目录 ' + cy.root + '）'
        + conflictNote(cy.project, pin, '当前 pin')
    };
  }

  // 3. 当前项目 pin：只当提示，输出必须报「先按…不对就说」
  if (allowPin) {
    const pinName = i.pin || readPin(i.sessionId, projects);
    const pin = exactProject(projects, pinName);
    if (pin) {
      return {
        ok: true, project: pin.name, confidence: 'pin', evidence: '当前项目 pin「' + pinName + '」',
        candidates: [], file: reg.file,
        say: '先按「' + pin.name + '」做（依据：当前项目 pin；不对就说）'
      };
    }
  }

  // 4. 最近一张工单：只在你说「继续 / 刚才 / 这个」时兜底
  const recent = allowPin ? recentProject(projects, text) : null;
  if (recent) {
    return {
      ok: true, project: recent.project.name, confidence: 'recent', evidence: '最近工单 ' + recent.ticket,
      candidates: [], file: reg.file,
      say: '接着「' + recent.project.name + '」做（依据：最近一张单 ' + recent.ticket + '）'
    };
  }

  // 5. 没证据：列全部候选，问人
  const all = candidatesOf(projects, null);
  return {
    ok: false, project: '', confidence: '', evidence: '', candidates: all, file: reg.file,
    say: '我不确定是哪个项目：' + candNames(all) + '。点一个，或说「按 ' + all[0].name + '」。'
  };
}

// ---- CLI（只有直接运行才进；被 dispatch / trigger import 时不跑）----
function main() {
const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('-') ? argv[0] : '列';
const rest = cmd === argv[0] ? argv.slice(1) : argv.slice();
const has = (k) => rest.includes(k);
const val = (k, d) => { const i = rest.indexOf(k); return i >= 0 ? (rest[i + 1] ?? d) : d; };
const json = has('--json');

function die(msg, code) { console.error('✗ ' + msg); process.exit(code || 1); }

if (cmd === '列') {
  const reg = readProjects();
  if (!reg.ok) die(reg.err);
  if (json) { console.log(JSON.stringify(reg, null, 2)); process.exit(0); }
  console.log('项目 ' + reg.list.length + ' 个（' + reg.file + '）');
  reg.list.forEach((p) => {
    const alias = (p.aliases || []).length ? '（' + p.aliases.join('/') + '）' : '';
    console.log('  - ' + p.name + alias + ' → ' + (p.paths || []).join(' , '));
  });
  process.exit(0);
}

if (cmd === '判') {
  const text = val('--text', '') || rest.filter((x, i) => !x.startsWith('-') && rest[i - 1] !== '--text')[0] || '';
  if (!text) die('用法：判 --text "<原话>" [--session <sid>] [--cwd <目录>] [--pin <项目名>] [--source dispatch|event|manual] [--json]', 2);
  const sid = val('--session', process.env.DSH_SESSION_ID || '');
  let cwd = val('--cwd', '');
  if (!cwd && sid) cwd = sessionCwd(sid);
  const pin = val('--pin', '');
  const r = resolveProject({ text: text, sessionId: sid, cwd: cwd, pin: pin, source: val('--source', '') });
  if (json) console.log(JSON.stringify(r, null, 2));
  else {
    console.log((r.ok ? '✓ ' : '✗ ') + r.say);
    if (!r.ok) r.candidates.forEach((c) => console.log('   - ' + c.name + ((c.aliases || []).length ? '（' + c.aliases.join('/') + '）' : '') + ' → ' + (c.paths || []).join(' , ')));
  }
  process.exit(r.ok ? 0 : 2);
}

die('不认识的子命令：' + cmd + '（只用 列 / 判）', 2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) main();
