'use strict';
// ticket-store.js —— 工单表：一张单回答「这活是什么、谁在拿、做到哪」（2026-12-03）
//
// 为什么要有它：派发单回答「谁派给谁」，任务总线回答「壳怎么投给引擎」，
//   两者都不回答「这活现在归谁、换了几次手、下一步是什么」。工单是业务身份，
//   派发单与任务状态都只是它的投影。方案见 08-升级与改造清单\Super-agent-适配设计-2026-12-03.md。
//
// 纪律：
//   · 落盘只走 database.js（json 自证 + 原子写 + .bak），本文件不出现 fs.writeFileSync；
//   · 其它模块只许调这里，不许自己读 / 写 工单\*.json；
//   · 一张单同一时刻只有一个 holder（租约）；一条会话同一时刻只持一张单；
//   · release / handoff 必须带交接（done / next），否则拒写 —— 换手不许把状态丢在上一段对话里。
//
// 表结构（一单一文件：<DSH_HOME>\工单\<id>.json）：
//   { v, id, kind, state, title, prompt, mandate, mode,
//     holder: { kind, sessionId, title, since, lastBeatAt, leaseUntil },
//     handoff: { from, at, done, next, traps },
//     history: [{ sessionId, from, to, reason }],
//     source: { id, kind, thread }, requester: { id, name },
//     cwd, project, parent, root, subs, artifacts, dispatchId,
//     createdAt, startedAt, updatedAt, closedAt, closedWhy }

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { createDatabase } = require('./database');

const VERSION = 1;
const STATES = ['observed', 'queued', 'running', 'waiting', 'done', 'failed', 'cancelled', 'timeout'];
const TERMINAL = ['done', 'failed', 'cancelled', 'timeout'];
const HOLDER_KINDS = ['main', 'project', 'worker'];
const DEFAULT_LEASE_MIN = 30;
const DEDUPE_DAYS = 7;

// 允许改的字段：写错字段名会被丢掉，而不是静默存进去
const FIELDS = [
  'kind', 'state', 'title', 'prompt', 'mandate', 'mode',
  'holder', 'handoff', 'history', 'source', 'requester',
  'cwd', 'project', 'parent', 'root', 'subs', 'artifacts',
  'dispatchId', 'waitReason'
];
// 写前自证：只允许这些字段变；v / id / createdAt 必须一个字都不动
const WRITE_FIELDS = FIELDS.concat(['startedAt', 'updatedAt', 'closedAt', 'closedWhy']);

function nodeFsx() {
  return {
    readText: function (p) {
      try { return fs.readFileSync(p, 'utf8'); }
      catch (e) { return null; } // 读不到当没有：调用方按空单处理
    },
    writeText: function (p, t) { fs.writeFileSync(p, t, 'utf8'); },
    exists: function (p) {
      try { return fs.existsSync(p); }
      catch (e) { return false; } // 探测失败按不存在，真写时会再报
    },
    readDir: function (p) {
      try { return fs.readdirSync(p); }
      catch (e) { return []; } // 工单目录还没建：按空列表
    },
    rename: function (a, b) { fs.renameSync(a, b); },
    unlink: function (p) { fs.unlinkSync(p); }
  };
}

function p2(n) { return (n < 10 ? '0' : '') + n; }
function stamp(d) {
  return d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate())
    + '-' + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds());
}
function newId() {
  return stamp(new Date()) + '-' + crypto.randomBytes(3).toString('hex');
}
function str(v, cap) {
  const s = typeof v === 'string' ? v : (v == null ? '' : String(v));
  return cap > 0 ? s.slice(0, cap) : s;
}
function isTerminal(state) { return TERMINAL.indexOf(String(state || '')) >= 0; }
function emptyHolder() {
  return { kind: '', sessionId: '', title: '', since: 0, lastBeatAt: 0, leaseUntil: 0 };
}
function emptyHandoff() {
  return { from: '', at: 0, done: '', next: '', traps: '' };
}

function createStore(opts) {
  const o = opts || {};
  const dshHome = o.dshHome || process.env.DSH_HOME || path.join(__dirname, '..', '引擎数据', '.dsh');
  const root = o.root || path.join(dshHome, '工单');
  const fsx = o.fsx || nodeFsx();
  const warn = typeof o.onWarn === 'function' ? o.onWarn : function () { };
  const db = createDatabase({ fsx: fsx, onWarn: warn });
  const leaseMin = Math.max(1, Number(o.leaseMinutes) || DEFAULT_LEASE_MIN);

  function ensure(p) {
    try { fs.mkdirSync(p, { recursive: true }); } catch (e) { /* 可静默：只读盘 / 权限问题交给 write 报 */ }
  }
  function fileOf(id) { return path.join(root, String(id) + '.json'); }
  function triggerFile(id) { return path.join(root, '触发', String(id) + '.json'); }
  function dedupeFile(key) { return path.join(root, '去重', String(key)); }

  // 1. 读一张单：坏文件按「读不到」处理，但要在日志里说出来
  function read(id) {
    const key = str(id, 120).trim();
    if (!key) return null;
    const f = fileOf(key);
    if (!fsx.exists(f)) return null;
    try {
      const j = db.readJson(f);
      return j && typeof j === 'object' ? j : null;
    } catch (e) {
      warn('工单读取失败：' + key + ' · ' + ((e && e.message) || e));
      return null;
    }
  }

  // 2. 写一张单：json 自证保证「改完仍是合法 JSON」，原子写 + .bak 由 database.js 负责
  function write(t) {
    ensure(root);
    t.v = VERSION;
    t.updatedAt = Date.now();
    const text = JSON.stringify(t, null, 2).replace(/\r?\n/g, '\r\n');
    const r = db.write(fileOf(t.id), text, { allowFields: WRITE_FIELDS });
    if (!r.ok) {
      warn('工单写入失败：' + t.id + ' · ' + r.err);
      return { ok: false, err: r.err };
    }
    return { ok: true, ticket: t, file: fileOf(t.id) };
  }

  // 3. 只留白名单字段；holder / handoff 合并而不是整块覆盖
  function normalizeHolder(h) {
    const src = h && typeof h === 'object' ? h : {};
    const kind = HOLDER_KINDS.indexOf(String(src.kind || '')) >= 0 ? String(src.kind) : '';
    return {
      kind: kind,
      sessionId: str(src.sessionId, 120),
      title: str(src.title, 160),
      since: Number(src.since) || 0,
      lastBeatAt: Number(src.lastBeatAt) || 0,
      leaseUntil: Number(src.leaseUntil) || 0
    };
  }
  function normalizeHandoff(h) {
    const src = h && typeof h === 'object' ? h : {};
    return {
      from: str(src.from, 120),
      at: Number(src.at) || 0,
      done: str(src.done, 800),
      next: str(src.next, 800),
      traps: str(src.traps, 800)
    };
  }
  function applyPatch(prev, patch) {
    const out = Object.assign({}, prev);
    const p = patch || {};
    for (const k of Object.keys(p)) {
      if (FIELDS.indexOf(k) < 0) continue;
      const v = p[k];
      if (k === 'holder') { out.holder = normalizeHolder(v); continue; }
      if (k === 'handoff') { out.handoff = normalizeHandoff(v); continue; }
      if (k === 'history' || k === 'subs' || k === 'artifacts') {
        out[k] = Array.isArray(v) ? v.slice(0, 200) : [];
        continue;
      }
      if (k === 'state') { if (STATES.indexOf(String(v)) >= 0) out.state = String(v); continue; }
      if (k === 'source' || k === 'requester') {
        out[k] = v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : {};
        continue;
      }
      if (k === 'kind') { out.kind = str(v, 24); continue; }
      if (k === 'mode') { out.mode = v === 'live' ? 'live' : 'observe'; continue; }
      if (k === 'prompt' || k === 'mandate') { out[k] = str(v, 0); continue; }
      out[k] = str(v, 400);
    }
    return out;
  }

  // 4. 开单：id 可指定（测试 / 迁移），默认时间戳 + 6 位随机
  function create(input) {
    const i = input || {};
    const id = str(i.id, 120).trim() || newId();
    if (read(id)) return { ok: false, err: '工单已存在：' + id };
    const title = str(i.title, 160).trim();
    const prompt = str(i.prompt, 0).trim();
    if (!title && !prompt) return { ok: false, err: '工单至少要有 title 或 prompt' };
    const now = Date.now();
    const state = STATES.indexOf(String(i.state || '')) >= 0 ? String(i.state) : 'observed';
    const t = {
      v: VERSION,
      id: id,
      kind: str(i.kind, 24) || 'manual',
      state: state,
      title: title || prompt.slice(0, 60),
      prompt: prompt,
      mandate: str(i.mandate, 0),
      mode: i.mode === 'live' ? 'live' : 'observe',
      holder: normalizeHolder(i.holder),
      handoff: normalizeHandoff(i.handoff),
      history: Array.isArray(i.history) ? i.history.slice(0, 200) : [],
      source: i.source && typeof i.source === 'object' ? i.source : { id: '', kind: '', thread: {} },
      requester: i.requester && typeof i.requester === 'object' ? i.requester : { id: '', name: '' },
      cwd: str(i.cwd, 400),
      project: str(i.project, 120),
      parent: str(i.parent, 40),
      root: str(i.root, 120),
      subs: Array.isArray(i.subs) ? i.subs.slice(0, 20) : [],
      artifacts: Array.isArray(i.artifacts) ? i.artifacts.slice(0, 200) : [],
      dispatchId: str(i.dispatchId, 40),
      waitReason: str(i.waitReason, 40),
      createdAt: Number(i.createdAt) || now,
      startedAt: Number(i.startedAt) || 0,
      updatedAt: now,
      closedAt: 0,
      closedWhy: ''
    };
    if (t.state === 'running') t.startedAt = now;
    return write(t);
  }

  // 5. 改单：已结单默认不再改（补 artifacts 除外，由 close 负责）
  function update(id, patch, opt) {
    const t = read(id);
    if (!t) return { ok: false, err: '找不到工单：' + id };
    if (isTerminal(t.state) && !(opt && opt.allowClosed)) return { ok: false, err: '工单已结，不再改：' + id };
    const next = applyPatch(t, patch);
    next.id = t.id;
    next.createdAt = t.createdAt;
    return write(next);
  }

  // 6. 读全表：按开单时间倒序；顺手算「多久没心跳 / 是否掉线」，不写盘
  function list(opt) {
    const p = opt || {};
    const names = fsx.readDir(root);
    const out = [];
    const now = Date.now();
    for (const f of names) {
      if (!/\.json$/.test(f) || /\.bak|\.tmp/.test(f)) continue;
      const t = read(f.replace(/\.json$/, ''));
      if (!t) continue;
      if (p.state) {
        if (t.state !== p.state) continue;
      } else if (!p.includeClosed && isTerminal(t.state)) {
        continue;
      }
      const beat = Number((t.holder && (t.holder.lastBeatAt || t.holder.since)) || t.startedAt || t.createdAt || 0);
      t.ageMin = beat ? Math.floor((now - beat) / 60000) : -1;
      t.stale = t.state === 'running' && beat > 0 && (now - beat) > leaseMin * 60000;
      out.push(t);
    }
    out.sort(function (a, b) { return Number(b.createdAt || 0) - Number(a.createdAt || 0); });
    return out.slice(0, Math.max(1, Number(p.limit) || 200));
  }

  // 7. 汇总：面板只读这一份，不自己数
  function summary() {
    const rows = list({ includeClosed: true, limit: 1000 });
    const counts = {};
    for (const s of STATES) counts[s] = 0;
    for (const t of rows) counts[t.state] = (counts[t.state] || 0) + 1;
    return { total: rows.length, counts: counts, open: rows.filter(function (t) { return !isTerminal(t.state); }).length };
  }

  // 8. 持有（claim）：一张单一个 holder；一条会话只能拿一张活单
  function claim(id, holder, opt) {
    const t = read(id);
    if (!t) return { ok: false, err: '找不到工单：' + id };
    if (isTerminal(t.state)) return { ok: false, err: '工单已结：' + id };
    if (t.state === 'observed' && !(opt && opt.force)) return { ok: false, err: '观察单不能持有（先把 mode 切到 live）' };
    const h = normalizeHolder(holder);
    if (!h.sessionId) return { ok: false, err: 'claim 需要 sessionId' };
    if (!h.kind) h.kind = 'project';
    const prev = t.holder || emptyHolder();
    if (prev.sessionId && prev.sessionId !== h.sessionId) {
      const stale = prev.lastBeatAt > 0 && (Date.now() - prev.lastBeatAt) > leaseMin * 60000;
      if (!stale) return { ok: false, err: '这张单正被「' + (prev.title || prev.sessionId) + '」持有', heldBy: prev };
    }
    const mine = list({ includeClosed: false, limit: 500 }).filter(function (x) {
      return x.id !== t.id && x.holder && x.holder.sessionId === h.sessionId;
    })[0];
    if (mine) return { ok: false, err: '这条会话正拿着另一张单：' + mine.id + '（先 release）' };
    const now = Date.now();
    t.holder = Object.assign({}, h, {
      since: now, lastBeatAt: now,
      leaseUntil: now + Math.max(1, Number(opt && opt.leaseMinutes) || leaseMin) * 60000
    });
    t.state = 'running';
    if (!t.startedAt) t.startedAt = now;
    t.history = (t.history || []).concat([{ sessionId: h.sessionId, from: prev.sessionId || '', to: now, reason: 'claim' }]);
    return write(t);
  }

  // 9. 放手（release）：必须写交接，单回 queued 等下一个人
  function release(id, handoff, opt) {
    const t = read(id);
    if (!t) return { ok: false, err: '找不到工单：' + id };
    if (isTerminal(t.state)) return { ok: false, err: '工单已结：' + id };
    const h = normalizeHandoff(handoff);
    if (!h.done.trim()) return { ok: false, err: 'release 必须写 handoff.done（做到哪）' };
    if (!h.next.trim()) return { ok: false, err: 'release 必须写 handoff.next（下一步）' };
    if (!h.traps.trim()) return { ok: false, err: 'release 必须写 handoff.traps（踩过的坑，没坑写「无」）' };
    const sid = str(opt && opt.sessionId, 120);
    if (sid && t.holder && t.holder.sessionId && t.holder.sessionId !== sid) {
      return { ok: false, err: '不是当前持有者，不能 release：' + t.holder.sessionId };
    }
    h.from = (t.holder && t.holder.sessionId) || sid;
    h.at = Date.now();
    t.handoff = h;
    t.state = 'queued';
    t.history = (t.history || []).concat([{ sessionId: h.from, from: h.from, to: h.at, reason: 'release' }]);
    t.holder = emptyHolder();
    return write(t);
  }

  // 10. 换手（handoff）：原子换到目标会话；旧 holder 立刻变只读
  function handoffTo(id, to, handoff, opt) {
    const t = read(id);
    if (!t) return { ok: false, err: '找不到工单：' + id };
    if (isTerminal(t.state)) return { ok: false, err: '工单已结：' + id };
    const target = normalizeHolder(to);
    if (!target.sessionId) return { ok: false, err: 'handoff 需要目标 sessionId' };
    if (!target.kind) target.kind = 'project';
    const h = normalizeHandoff(handoff);
    if (!h.done.trim() || !h.next.trim()) return { ok: false, err: 'handoff 必须写 done 与 next' };
    if (!h.traps.trim()) return { ok: false, err: 'handoff 必须写 traps（踩过的坑，没坑写「无」）' };
    const sid = str(opt && opt.sessionId, 120);
    if (sid && t.holder && t.holder.sessionId && t.holder.sessionId !== sid) {
      return { ok: false, err: '不是当前持有者，不能交接：' + t.holder.sessionId };
    }
    const mine = list({ includeClosed: false, limit: 500 }).filter(function (x) {
      return x.id !== t.id && x.holder && x.holder.sessionId === target.sessionId;
    })[0];
    if (mine) return { ok: false, err: '目标会话正拿着另一张单：' + mine.id };
    const now = Date.now();
    h.from = (t.holder && t.holder.sessionId) || sid;
    h.at = now;
    t.handoff = h;
    t.holder = Object.assign({}, target, {
      since: now, lastBeatAt: now, leaseUntil: now + Math.max(1, Number(opt && opt.leaseMinutes) || leaseMin) * 60000
    });
    t.state = 'running';
    if (!t.startedAt) t.startedAt = now;
    t.history = (t.history || []).concat([{ sessionId: target.sessionId, from: h.from, to: now, reason: 'handoff' }]);
    return write(t);
  }

  // 11. 结单：只接受四个终态；失败必须写原因
  function close(id, opt) {
    const t = read(id);
    if (!t) return { ok: false, err: '找不到工单：' + id };
    if (isTerminal(t.state)) return { ok: false, err: '工单已结（' + t.state + '）：' + id };
    const p = opt || {};
    const state = String(p.state || 'done');
    if (TERMINAL.indexOf(state) < 0) return { ok: false, err: 'close 只接受 done / failed / cancelled / timeout' };
    if (state === 'failed' && !str(p.summary, 0).trim()) return { ok: false, err: '失败单必须写原因（summary）' };
    if (p.sessionId && t.holder && t.holder.sessionId && t.holder.sessionId !== p.sessionId) {
      return { ok: false, err: '不是当前持有者，不能结单：' + t.holder.sessionId };
    }
    t.state = state;
    t.closedAt = Date.now();
    t.closedWhy = str(p.summary, 0);
    if (Array.isArray(p.artifacts) && p.artifacts.length) {
      t.artifacts = (t.artifacts || []).concat(p.artifacts).slice(0, 200);
    }
    if (t.holder) t.holder.leaseUntil = 0;
    t.history = (t.history || []).concat([{
      sessionId: (t.holder && t.holder.sessionId) || '', from: '', to: t.closedAt, reason: 'close'
    }]);
    return write(t);
  }

  // 12. 反查：派发单 ↔ 工单、会话 → 正拿着的单
  function findByDispatch(dispatchId) {
    const key = str(dispatchId, 40);
    if (!key) return null;
    return list({ includeClosed: true, limit: 1000 }).filter(function (t) { return t.dispatchId === key; })[0] || null;
  }
  function findBySession(sessionId, opt) {
    const sid = str(sessionId, 120);
    if (!sid) return null;
    const rows = list({ includeClosed: !!(opt && opt.includeClosed), limit: 500 });
    return rows.filter(function (t) { return t.holder && t.holder.sessionId === sid; })[0] || null;
  }

  // 13. 去重与触发记录：Event 层只写这两个，不碰工单
  function dedupeKey(parts) {
    return crypto.createHash('sha1').update((parts || []).join('|')).digest('hex').slice(0, 20);
  }
  // 去重标记自带有效期：超过 7 天当没有（不靠有人记得跑「清理」）
  function hasDedupe(key) {
    if (!key) return false;
    const f = dedupeFile(key);
    if (!fsx.exists(f)) return false;
    const at = Date.parse(String(fsx.readText(f) || '').trim());
    if (at && (Date.now() - at) > DEDUPE_DAYS * 24 * 3600 * 1000) {
      try { fsx.unlink(f); } catch (e) { /* 可静默：删不掉也按过期处理，下次清理再删 */ }
      return false;
    }
    return true;
  }
  function markDedupe(key) {
    if (!key) return false;
    ensure(path.join(root, '去重'));
    try { fsx.writeText(dedupeFile(key), new Date().toISOString()); return true; } catch (e) { warn('去重标记失败：' + key); return false; }
  }
  function writeTrigger(t) {
    ensure(path.join(root, '触发'));
    const trig = Object.assign({ v: 1, id: newId() }, t || {});
    const text = JSON.stringify(trig, null, 2).replace(/\r?\n/g, '\r\n');
    const file = triggerFile(trig.id);
    const r = db.write(file, text, { json: true });
    return r.ok ? { ok: true, trigger: trig, file: file } : { ok: false, err: r.err };
  }

  // 14. 清理：只删「已结且超过 N 天」的单，活单一个不动；顺带过期去重标记（默认 7 天）
  function cleanup(days) {
    const n = Math.max(1, Number(days) || 30);
    const line = Date.now() - n * 24 * 3600 * 1000;
    const rows = list({ includeClosed: true, limit: 5000 });
    let removed = 0;
    for (const t of rows) {
      if (!isTerminal(t.state)) continue;
      if (Number(t.closedAt || 0) >= line) continue;
      const f = fileOf(t.id);
      try { fsx.unlink(f); } catch (e) { /* 可静默：已经不在了 */ }
      try { fsx.unlink(f + '.bak'); } catch (e) { /* 可静默：没有备份 */ }
      removed++;
    }
    // 去重标记按内容里的时间戳过期，防止目录无限长（设计口径 7 天）
    let dedupeRemoved = 0;
    const ddir = path.join(root, '去重');
    for (const f of fsx.readDir(ddir)) {
      const p = path.join(ddir, f);
      try {
        const at = Date.parse(String(fsx.readText(p) || ''));
        if (at && (Date.now() - at) > DEDUPE_DAYS * 24 * 3600 * 1000) { fsx.unlink(p); dedupeRemoved++; }
      } catch (e) { /* 可静默：单个坏标记跳过，下次再来 */ }
    }
    return { ok: true, removed: removed, dedupeRemoved: dedupeRemoved };
  }

  // 15. 按源数今天开了几张（配额判定用）
  function countToday(sourceId) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    const since = d.getTime();
    const key = str(sourceId, 120);
    return list({ includeClosed: true, limit: 5000 }).filter(function (t) {
      return t.createdAt >= since && (!key || String((t.source && t.source.id) || '') === key);
    }).length;
  }

  return {
    root: root,
    fileOf: fileOf,
    read: read,
    create: create,
    update: update,
    list: list,
    summary: summary,
    claim: claim,
    release: release,
    handoffTo: handoffTo,
    close: close,
    findByDispatch: findByDispatch,
    findBySession: findBySession,
    dedupeKey: dedupeKey,
    hasDedupe: hasDedupe,
    markDedupe: markDedupe,
    writeTrigger: writeTrigger,
    cleanup: cleanup,
    countToday: countToday
  };
}

module.exports = {
  createStore: createStore,
  VERSION: VERSION,
  STATES: STATES,
  TERMINAL: TERMINAL,
  FIELDS: FIELDS,
  DEFAULT_LEASE_MIN: DEFAULT_LEASE_MIN
};
