'use strict';
// ticket-policy.js —— 工单策略：谁能开单、开不开、是影子还是真派（2026-12-03）
//
// 为什么单独一层：routes + dispatchPolicy 管的是「当面派活」，事件类开单需要另一套判据——
//   源级准入（admission）、每日配额、全局 / 单源两级 observe。把它写死在 trigger.mjs 里，
//   下次接新 Source 就要改代码；收成一份 <DSH_HOME>\工单策略.json，接源只加配置。
//
// 口径：
//   · mode=observe（默认）时，任何源都只写 observed 单，不投递 —— 「先记录本来会做什么」；
//   · 单源要真派，必须同时满足：全局 mode=live + 该源 observe:false + auto != never；
//   · admission.allow 为空 = 拒绝（fail-closed），要全开必须显式写 "*"；
//   · 本文件只判，不写工单；写单是 ticket-store 的事。

const path = require('path');
const fs = require('fs');
const { createDatabase } = require('./database');

const VERSION = 1;

const DEFAULTS = {
  v: VERSION,
  mode: 'observe',
  concurrency: 3,
  bind: { preferProject: true, idleMinutes: 3, leaseMinutes: 30 },
  routing: { keywords: {}, fallback: 'ask' },
  approval: {
    default: 'confirm',
    actions: { outbound: 'confirm', memory: 'auto', code: 'confirm', read: 'auto' }
  },
  quota: { perSourcePerDay: 20, perDay: 50 },
  sources: {}
};

function nodeFsx() {
  return {
    readText: function (p) {
      try { return fs.readFileSync(p, 'utf8'); }
      catch (e) { return null; } // 没策略文件按默认 observe
    },
    writeText: function (p, t) { fs.writeFileSync(p, t, 'utf8'); },
    exists: function (p) {
      try { return fs.existsSync(p); }
      catch (e) { return false; } // 探测失败按不存在，初始化时会再报
    },
    readDir: function (p) {
      try { return fs.readdirSync(p); }
      catch (e) { return []; } // 策略用不到目录，按空列表
    },
    rename: function (a, b) { fs.renameSync(a, b); },
    unlink: function (p) { fs.unlinkSync(p); }
  };
}

function clone(v) { return JSON.parse(JSON.stringify(v)); }

function createPolicy(opts) {
  const o = opts || {};
  const dshHome = o.dshHome || process.env.DSH_HOME || path.join(__dirname, '..', '引擎数据', '.dsh');
  const file = o.file || path.join(dshHome, '工单策略.json');
  const fsx = o.fsx || nodeFsx();
  const warn = typeof o.onWarn === 'function' ? o.onWarn : function () { };
  const db = createDatabase({ fsx: fsx, onWarn: warn });

  // 1. 读策略：缺文件 / 坏 JSON 一律回默认（observe + 无源 = 全拒绝），并说一句
  function read() {
    if (!fsx.exists(file)) return clone(DEFAULTS);
    let j = null;
    try { j = db.readJson(file); } catch (e) {
      warn('工单策略解析失败（按默认 observe 处理）：' + ((e && e.message) || e));
      return clone(DEFAULTS);
    }
    if (!j || typeof j !== 'object') return clone(DEFAULTS);
    const out = Object.assign(clone(DEFAULTS), j);
    out.v = Number(j.v) || VERSION;
    out.mode = j.mode === 'live' ? 'live' : 'observe';
    out.concurrency = Math.max(1, Number(j.concurrency) || DEFAULTS.concurrency);
    out.bind = Object.assign(clone(DEFAULTS.bind), j.bind || {});
    out.routing = Object.assign(clone(DEFAULTS.routing), j.routing || {});
    out.approval = Object.assign(clone(DEFAULTS.approval), j.approval || {});
    out.quota = Object.assign(clone(DEFAULTS.quota), j.quota || {});
    out.sources = j.sources && typeof j.sources === 'object' ? j.sources : {};
    return out;
  }

  function ensureDir() {
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch (e) { /* 可静默：交给 write 报 */ }
  }

  // 2. 初始化：已存在就不覆盖（除非 force）；--demo 带一个本地演示源，方便先跑影子
  function init(opt) {
    const p = opt || {};
    if (fsx.exists(file) && !p.force) return { ok: true, existed: true, file: file };
    const j = clone(DEFAULTS);
    if (p.demo) {
      j.sources.demo = {
        kind: 'manual',
        enabled: true,
        admission: { allow: ['*'], deny: [] },
        auto: 'auto',
        observe: true,
        quota: { perDay: 20 }
      };
    }
    ensureDir();
    const text = JSON.stringify(j, null, 2).replace(/\r?\n/g, '\r\n');
    const r = db.write(file, text, { json: true });
    return r.ok ? { ok: true, file: file, demo: !!p.demo } : { ok: false, err: r.err };
  }

  // 3. 准入：deny 优先；allow 空 = 拒绝；"*" = 显式全开
  function admitted(source, requester) {
    const a = (source && source.admission) || {};
    const allow = Array.isArray(a.allow) ? a.allow.map(String) : [];
    const deny = Array.isArray(a.deny) ? a.deny.map(String) : [];
    const who = String(requester || '');
    if (deny.indexOf(who) >= 0) return { ok: false, reason: '发起人在 deny 名单：' + who };
    if (!allow.length) return { ok: false, reason: '准入表为空（默认拒绝；要全开写 "*"）' };
    if (allow.indexOf('*') >= 0) return { ok: true, reason: '准入通过（*）' };
    if (allow.indexOf(who) >= 0) return { ok: true, reason: '准入通过' };
    return { ok: false, reason: '发起人不在 allow 名单：' + who };
  }

  // 4. 判定：给 trigger 用；不读工单表，今日计数由调用方传
  function decide(input) {
    const i = input || {};
    const p = read();
    const sourceId = String(i.sourceId || '');
    const source = p.sources[sourceId];
    if (!source) {
      return { ok: false, registered: false, admitted: false, verdict: 'reject', mode: p.mode, reason: '事件源未登记：' + sourceId, source: null };
    }
    if (source.enabled === false) {
      return { ok: false, registered: true, admitted: false, verdict: 'reject', mode: p.mode, reason: '事件源已关闭：' + sourceId, source: source };
    }
    const admit = admitted(source, i.requester);
    if (!admit.ok) {
      return { ok: false, registered: true, admitted: false, verdict: 'reject', mode: p.mode, reason: admit.reason, source: source };
    }
    const cap = Math.max(0, Number((source.quota && source.quota.perDay) || p.quota.perSourcePerDay) || 0);
    if (cap > 0 && Number(i.todayCount || 0) >= cap) {
      return { ok: false, registered: true, admitted: true, verdict: 'reject', mode: p.mode, reason: '今日配额已用完（' + cap + '）', source: source };
    }
    const auto = String(source.auto || 'confirm');
    if (auto === 'never') {
      return { ok: false, registered: true, admitted: true, verdict: 'reject', mode: p.mode, reason: '该源策略为 never（只审计，不开单）', source: source };
    }
    // 两级 observe：全局 observe 或单源 observe!==false 都只写影子
    const observed = p.mode !== 'live' || source.observe !== false;
    const verdict = observed ? 'observe' : auto;
    return {
      ok: true,
      registered: true,
      admitted: true,
      verdict: verdict,
      mode: p.mode,
      reason: observed ? (p.mode !== 'live' ? '全局 observe' : '单源 observe') : ('live · ' + auto),
      source: source
    };
  }

  return {
    file: file,
    read: read,
    init: init,
    admitted: admitted,
    decide: decide
  };
}

module.exports = { createPolicy: createPolicy, DEFAULTS: DEFAULTS, VERSION: VERSION };
