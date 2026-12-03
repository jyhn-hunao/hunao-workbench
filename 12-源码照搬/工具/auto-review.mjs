#!/usr/bin/env node
// @功能台 {"name":"自动复盘","group":"memory","freq":"daily","plain":"不用定时：会话够料、工具失败、你纠正她、git 新提交、日志崩溃，任一变化就自动复盘；开机先补关机期间的账。人只看。","why":"定时跑关机就漏；复盘必须由内容变化触发，且水位可补。","label":"跑一次","statusArgs":["--status","--json"],"timeout":900000}
// auto-review.mjs —— 变化触发的自动复盘（2026-12-03）
//
// 为什么不用定时：机器会关机，关机那段就漏了。所以这里只认「内容变了」：
//   · 会话：一轮干完、工具失败、用户纠正了她 —— 从 transcript 事件里读，不靠她自报；
//   · 代码：已登记项目的 .git/HEAD 变了，且有新提交 —— 这是"既成事实"，比解析工具调用可靠；
//   · 事故：server.log / crash-log.jsonl 新增崩溃级日志 —— 比"她说出错了"可靠。
// 每次变化先入队（队列落盘），再推进水位；复盘成功才把队列项删掉。
// 关机期间的变化不丢：启动时 reconcile() 拿当前状态和水位比，差多少补多少。
//
// 五条触发（2026-12-03 评判后定稿）：
//   1. session-material   普通  一轮 ≥6 步 / ≥3 工具 / ≥1500 字
//   2. session-failure    高    任一工具 result.isError === true
//   3. session-correction 高    用户消息命中纠正词（不对/错了/我是说/别…）
//   4. git-commit         普通  HEAD 变了且 git log 有新提交；reset/revert 升级为高
//   5. log-crash          高    server.log / crash-log.jsonl 新增崩溃级行
// 砍掉的：聊天未回（归社交）、记忆待确认（是待办不是事件）、复盘目录 mtime（文档只是证据）、
//         git commit/push 单独触发（commit 由 HEAD 覆盖，push 只是外发动作）。
//
// 用法：
//   node 工具\auto-review.mjs            等价 run --now（功能台「跑一次」）
//   node 工具\auto-review.mjs watch      常驻：fs.watch 监听变化，壳负责拉起/重启
//   node 工具\auto-review.mjs run --now  立刻结算队列（排障 / 功能台）
//   node 工具\auto-review.mjs scan       只对账、只打印队列，不投递
//   node 工具\auto-review.mjs --status   状态（--json 给机器读）
//   node 工具\auto-review.mjs dry        对账 + 打印将要投递的提示词，不投递
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  ROOT, DSH_HOME, SHELL, transcriptOf, readEvents
} from './dispatch-common.mjs';
import { submitAndWait } from './task-client.mjs';

const SHELL_DATA = path.join(SHELL, 'data');
const LOG_DIR = path.join(SHELL_DATA, 'logs');
const RUN_LOG = path.join(LOG_DIR, 'auto-review.jsonl');
const QUEUE_FILE = path.join(SHELL_DATA, '复盘队列.json');
const WATER_FILE = path.join(SHELL_DATA, '复盘水位.json');
const STATUS_FILE = path.join(SHELL_DATA, '自动复盘.json');
const WATCH_LOCK = path.join(SHELL_DATA, '自动复盘.pid');
const RUN_LOCK = path.join(SHELL_DATA, '复盘运行.lock');
const SCENE_STATE = path.join(SHELL_DATA, '当前场景.json');
const MACHINE = path.join(DSH_HOME, '机器配置.json');
const MAINT_CFG = path.join(SHELL_DATA, '自动维护.json');
const SERVER_LOG = path.join(SHELL, 'server.log');
const CRASH_LOG = path.join(SHELL_DATA, 'crash-log.jsonl');
const MAX_QUEUE = 200;
const MAX_BATCH = 8;
const BATCH_CHARS = 9000;

const CORRECTION_RE = /(不对|错了|搞错|不是这|我是说|我的意思|你理解错|重新|别这样|别用|不要用|停一下|等等|又错|怎么又|说反了|漏了|少了|多了|你(?:没|没有).{0,4}(?:整理|写|做|算|改|看|跑|提交|同步))/;
const SYSTEM_RE = /【系统复盘任务|【系统日记任务|【系统周记任务/;
const GIT_OP_RE = /\bgit\s+(push|reset|revert)\b/;
const CRASH_RE = /uncaughtException|FATAL ERROR|"verdict"\s*:\s*"crash"|(?:render|child)-process-gone.*"reason"\s*:\s*"(?!killed|clean-exit)[^"]+"/;

const nowIso = () => new Date().toISOString();
// 给界面看的时间用本地时间（toISOString 是 UTC，面板直接截会差 8 小时）
const localStamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
};
const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n) + '…' : t; };
const pad2 = (n) => String(n).padStart(2, '0');

function readJson(file, def) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw);
  } catch { return def; }
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function runLog(obj) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(RUN_LOG, JSON.stringify({ at: nowIso(), ...obj }) + '\n', 'utf8');
  } catch { /* 日志失败不阻断复盘 */ }
}

function reviewRoot() {
  const env = process.env.DSH_REVIEW_DIR || '';
  if (env) return env;
  const m = readJson(MACHINE, null);
  if (m && m.reviewDir) return String(m.reviewDir);
  return path.join(ROOT, '自我复盘');
}

function reviewEnabled() {
  const c = readJson(MAINT_CFG, null) || {};
  return !(c.review && c.review.enabled === false);
}

function mainSessionId() {
  const act = readJson(SCENE_STATE, null);
  if (act && act.sessionId) return String(act.sessionId);
  const pet = readJson(path.join(SHELL, 'scenarios', 'pet.json'), null);
  const p = pet && Array.isArray(pet.panels) ? pet.panels.find((x) => x && x.id === 'pet-ai') : null;
  return String((p && p.sessionId) || '');
}

function projects() {
  const m = readJson(MACHINE, null) || {};
  const out = [];
  for (const [name, p] of Object.entries(m.projects || {})) {
    const repo = String(p || '');
    if (repo && fs.existsSync(repo)) out.push({ name, repo });
  }
  return out;
}

function loadWater() { return readJson(WATER_FILE, null) || { version: 1, session: {}, git: {}, log: {} }; }
function saveWater(w) { writeJson(WATER_FILE, w); }
function loadQueue() { const q = readJson(QUEUE_FILE, null); return q && Array.isArray(q.items) ? q : { version: 1, items: [] }; }
function saveQueue(q) { writeJson(QUEUE_FILE, q); }
function loadStatus() {
  return readJson(STATUS_FILE, null) || {
    version: 1, enabled: true, running: false, lastAt: '', lastOk: null,
    lastErr: '', lastFile: '', lastTrigger: '', pending: 0
  };
}
function saveStatus(s) { writeJson(STATUS_FILE, s); }

// 队列项去重键：同一轮 / 同一个 HEAD / 同一段日志只入队一次
function enqueue(item) {
  const q = loadQueue();
  if (q.items.some((x) => x && x.key === item.key)) return false;
  q.items.push(item);
  if (q.items.length > MAX_QUEUE) q.items = q.items.slice(-MAX_QUEUE);
  saveQueue(q);
  runLog({ kind: 'enqueue', key: item.key, source: item.source, trigger: item.trigger, severity: item.severity, title: item.title });
  return true;
}

function pendingCount() { return loadQueue().items.length; }

// 单实例 / 单轮锁：壳崩了或手动跑一次时，别让两个进程同时投复盘
function readPid(file) {
  try { return Number(fs.readFileSync(file, 'utf8').trim()) || 0; } catch { return 0; }
}
function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function acquireWatchLock() {
  const pid = readPid(WATCH_LOCK);
  if (pid && pid !== process.pid && pidAlive(pid)) return { ok: false, pid };
  fs.mkdirSync(path.dirname(WATCH_LOCK), { recursive: true });
  fs.writeFileSync(WATCH_LOCK, String(process.pid), 'utf8');
  return { ok: true };
}
function releaseWatchLock() {
  if (readPid(WATCH_LOCK) === process.pid) { try { fs.unlinkSync(WATCH_LOCK); } catch { /* 已经没了 */ } }
}
function acquireRunLock() {
  try {
    const st = fs.statSync(RUN_LOCK);
    if (Date.now() - st.mtimeMs < 20 * 60 * 1000) return { ok: false, pid: readPid(RUN_LOCK) };
  } catch { /* 没有锁 = 可以跑 */ }
  try {
    fs.mkdirSync(path.dirname(RUN_LOCK), { recursive: true });
    fs.writeFileSync(RUN_LOCK, String(process.pid), 'utf8');
  } catch { return { ok: false, pid: 0 }; }
  return { ok: true };
}
function releaseRunLock() {
  if (readPid(RUN_LOCK) === process.pid) { try { fs.unlinkSync(RUN_LOCK); } catch { /* 已经没了 */ } }
}

// ---------- 会话事件 ----------
function textOf(message) {
  if (!message) return '';
  if (typeof message === 'string') return message;
  const c = message.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
}

// 只有 source.kind === 'user' 才是人说的话；reply-router / social-policy / context-bus / runtime-context
// 都是每轮注入的系统上下文，算进“字数 / 纠正”会把每一轮都误判成复盘素材。
function isRealUser(d) {
  const k = (d && d.source && d.source.kind) || '';
  return k === 'user' || k === '';
}

function scanSession(sid, water) {
  if (!sid) return;
  const file = transcriptOf(sid);
  if (!file) return;
  const events = readEvents(file);
  if (!events || !events.length) return;
  const prev = Number((water.session[sid] && water.session[sid].lastEvent) || 0);
  // 第一次见这个会话：只记基线，不翻旧账。否则第一次跑会把整段历史全塞进复盘队列。
  if (!water.session[sid]) {
    let lastTurn = 0;
    for (const e of events) if (e && e.type === 'turn/end') lastTurn = Number((e.data || {}).turn) || lastTurn;
    water.session[sid] = { lastEvent: events.length, lastTurn, at: nowIso() };
    return;
  }
  const start = events.length < prev ? 0 : prev;
  if (start >= events.length) return;

  let buf = null, bufStart = -1;
  const turns = [];
  for (let i = start; i < events.length; i++) {
    const e = events[i] || {};
    const t = String(e.type || '');
    const d = e.data || {};
    if (t === 'turn/start') {
      bufStart = i;
      buf = { turn: Number(d.turn) || 0, events: 0, user: [], assistant: [], calls: [], failures: [], chars: 0, correction: false, system: false, task: false, gitOp: false };
      continue;
    }
    if (!buf) continue;
    buf.events += 1;
    if (t === 'user/message') {
      const kind = String((d.source && d.source.kind) || '');
      if (/^task:/.test(kind)) { buf.task = true; continue; }   // 引擎任务回合：不算用户发言，也不复盘自己
      if (!isRealUser(d)) continue;                  // 注入的系统上下文不算用户发言
      const text = textOf(d.message || d);           // user/message 的正文在 data.content；assistant 在 data.message
      if (text) {
        buf.user.push(text);
        buf.chars += text.length;
        if (SYSTEM_RE.test(text)) buf.system = true;
        if (CORRECTION_RE.test(text)) buf.correction = true;
      }
    } else if (t === 'assistant/message') {
      const text = textOf(d.message || d);
      if (text) { buf.assistant.push(text); buf.chars += text.length; }
    } else if (t === 'tool/call') {
      const name = String(d.name || '');
      const args = String(d.arguments || '');
      buf.calls.push({ name, args });
      if (GIT_OP_RE.test(args)) buf.gitOp = true;
    } else if (t === 'tool/result') {
      const msg = d.message || d;
      if (msg.isError === true) buf.failures.push({ text: clip(textOf(msg), 240), code: clip((d.error && d.error.code) || '', 80) });
    } else if (t === 'turn/end') {
      buf.turn = Number(d.turn) || buf.turn;
      turns.push(buf);
      buf = null;
    }
  }

  const short = sid.replace(/^session-/, '').slice(0, 8);
  for (const t of turns) {
    if (t.system || t.task) continue;             // 复盘/日记/周记自己的回合不触发（task source 也不触发）
    const base = {
      source: 'session',
      refs: { sessionId: sid, turn: t.turn },
      at: nowIso()
    };
    if (t.failures.length) {
      enqueue({
        ...base, key: 'session:' + sid + ':' + t.turn,
        trigger: 'session-failure', severity: 'high',
        title: short + ' 第 ' + t.turn + ' 轮工具失败 ' + t.failures.length + ' 次',
        note: t.failures.slice(0, 4).map((f) => f.text || f.code).join('\n')
      });
    } else if (t.correction) {
      const said = t.user.filter((x) => CORRECTION_RE.test(x)).slice(-1)[0] || '';
      enqueue({
        ...base, key: 'session:' + sid + ':' + t.turn,
        trigger: 'session-correction', severity: 'high',
        title: short + ' 第 ' + t.turn + ' 轮你纠正了她',
        note: clip(said, 300)
      });
    } else if (t.gitOp) {
      enqueue({
        ...base, key: 'session:' + sid + ':' + t.turn,
        trigger: 'session-git-op', severity: 'high',
        title: short + ' 第 ' + t.turn + ' 轮动了 git 历史',
        note: t.calls.filter((c) => GIT_OP_RE.test(c.args)).map((c) => c.name + ' ' + clip(c.args, 160)).slice(0, 3).join('\n')
      });
    } else if (t.events >= 20 || t.calls.length >= 3 || t.chars >= 800) {
      // 够料：要么真调了工具（≥3 次），要么这一轮有实质文字（≥800 字），要么步骤很多且至少调了 2 次工具。
      // 光"步数多"不算：系统事件也会涨步数，聊天式短回合不该被复盘。
      if (!(t.calls.length >= 3 || t.chars >= 800 || (t.events >= 20 && t.calls.length >= 2))) continue;
      enqueue({
        ...base, key: 'session:' + sid + ':' + t.turn,
        trigger: 'session-material', severity: 'normal',
        title: short + ' 第 ' + t.turn + ' 轮干了 ' + t.events + ' 步',
        note: '工具 ' + t.calls.length + ' 次 / 文字 ' + t.chars + ' 字'
      });
    }
  }

  // 未收尾的回合（只有 turn/start，没有 turn/end）不能吃掉：水位停在这一轮开头，下一轮变化再读
  water.session[sid] = {
    lastEvent: buf ? bufStart : events.length,
    lastTurn: turns.length ? turns[turns.length - 1].turn : Number((water.session[sid] && water.session[sid].lastTurn) || 0),
    at: nowIso()
  };
}

// ---------- git ----------
function git(repo, args, timeout = 15000) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, timeout });
  return { ok: r.status === 0, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
}

function scanGit(project, water) {
  const head = git(project.repo, ['rev-parse', 'HEAD'], 10000);
  if (!head.ok || !head.out) return;
  const prev = String((water.git[project.name] && water.git[project.name].head) || '');
  if (!prev) { water.git[project.name] = { head: head.out, at: nowIso() }; return; }   // 首次只记基线，不翻旧账
  if (prev === head.out) return;

  const range = prev + '..' + head.out;
  const log = git(project.repo, ['log', '--oneline', '--stat', '--no-color', '--max-count=80', range]);
  const text = log.out;
  if (!text) { water.git[project.name] = { head: head.out, at: nowIso() }; return; }

  // head 是 prev 的祖先 ⇒ 回退/reset；不是 ⇒ 正常新提交（含 rebase / force push 后的新头）
  const isReset = git(project.repo, ['merge-base', '--is-ancestor', head.out, prev], 8000).ok;
  const short = head.out.slice(0, 7);
  enqueue({
    key: 'git:' + project.name + ':' + head.out,
    source: 'git',
    trigger: isReset ? 'git-reset' : 'git-commit',
    severity: isReset ? 'high' : 'normal',
    title: project.name + (isReset ? ' 回退到 ' : ' 新提交 ') + short,
    refs: { project: project.name, repo: project.repo, fromHead: prev, toHead: head.out, range },
    note: clip(text, 2400),
    at: nowIso()
  });
  water.git[project.name] = { head: head.out, at: nowIso() };
}

// ---------- 日志 ----------
function scanLogFile(file, water) {
  if (!file || !fs.existsSync(file)) return;
  const st = fs.statSync(file);
  const prev = Number((water.log[file] && water.log[file].offset) || 0);
  // 第一次见这个日志：只记基线。crash-log 里可能躺着几个月前的旧账，不能一开机就全翻出来。
  if (!water.log[file]) { water.log[file] = { offset: st.size, at: nowIso() }; return; }
  let start = st.size < prev ? 0 : prev;                    // 轮转过就从头读
  if (start === st.size) return;
  start = Math.max(start, st.size - 4 * 1024 * 1024);       // 最多回看 4 MB，别把整份日志吞进内存
  let text = '';
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(st.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    text = buf.toString('utf8');
  } catch { return; }
  const lines = text.split(/\r?\n/).filter(Boolean);
  const hits = lines.filter((l) => CRASH_RE.test(l));
  if (hits.length) {
    enqueue({
      key: 'log:' + file + ':' + start + ':' + hits.length,
      source: 'log',
      trigger: 'log-crash',
      severity: 'high',
      title: path.basename(file) + ' 新增崩溃级日志 ' + hits.length + ' 条',
      refs: { file, offset: start },
      note: clip(hits.slice(0, 12).join('\n'), 2400),
      at: nowIso()
    });
  }
  water.log[file] = { offset: st.size, at: nowIso() };
}

// ---------- 对账（开机补账 + 每次变化都走同一套） ----------
function reconcile() {
  const water = loadWater();
  scanSession(mainSessionId(), water);
  for (const p of projects()) scanGit(p, water);
  scanLogFile(SERVER_LOG, water);
  scanLogFile(CRASH_LOG, water);
  saveWater(water);
  const st = loadStatus();
  st.pending = pendingCount();
  st.enabled = reviewEnabled();
  saveStatus(st);
}

// ---------- 会话是否空闲 ----------
function sessionIdle(sid) {
  const file = transcriptOf(sid);
  if (!file) return false;
  const events = readEvents(file);
  if (!events || !events.length) return true;
  let lastStart = -1, lastEnd = -1;
  for (let i = 0; i < events.length; i++) {
    if (events[i] && events[i].type === 'turn/start') lastStart = i;
    else if (events[i] && events[i].type === 'turn/end') lastEnd = i;
  }
  return lastEnd >= lastStart;
}

// ---------- 证据 ----------
function turnEvents(events, turn) {
  const out = [];
  let on = false;
  for (const e of events) {
    const t = e && e.type;
    if (t === 'turn/start' && Number((e.data || {}).turn) === turn) { on = true; continue; }
    if (on) { out.push(e); if (t === 'turn/end') break; }
  }
  return out;
}

function evidenceOf(items) {
  const chunks = [];
  const seen = new Set();
  for (const it of items) {
    if (it.source === 'session') {
      const sid = it.refs && it.refs.sessionId;
      const turn = Number(it.refs && it.refs.turn);
      const k = sid + ':' + turn;
      if (!sid || seen.has(k)) continue;
      seen.add(k);
      const events = readEvents(transcriptOf(sid));
      if (!events) continue;
      const evs = turnEvents(events, turn);
      const users = [], assistants = [], calls = [], fails = [];
      let finalAssistant = '';
      for (const e of evs) {
        const d = (e && e.data) || {};
        if (e.type === 'user/message') {
          if (!isRealUser(d)) continue;
          const tx = textOf(d.message || d);
          if (tx && !SYSTEM_RE.test(tx)) users.push(tx);
        } else if (e.type === 'assistant/message') {
          const tx = textOf(d.message || d);
          if (tx) { assistants.push(tx); finalAssistant = tx; }
        } else if (e.type === 'tool/call') {
          calls.push(String(d.name || '') + ' ' + clip(String(d.arguments || ''), 160));
        } else if (e.type === 'tool/result') {
          const msg = d.message || d;
          if (msg.isError === true) fails.push(clip(textOf(msg), 300));
        }
      }
      chunks.push([
        '## 会话 ' + sid.slice(0, 10) + ' · 第 ' + turn + ' 轮',
        users.length ? '用户说：\n' + users.map((x) => '- ' + clip(x, 400)).join('\n') : '',
        finalAssistant ? '她最后回：\n' + clip(finalAssistant, 1200) : '',
        calls.length ? '她调了：\n' + calls.slice(0, 10).map((x) => '- ' + x).join('\n') : '',
        fails.length ? '失败：\n' + fails.slice(0, 5).map((x) => '- ' + x).join('\n') : ''
      ].filter(Boolean).join('\n\n'));
    } else if (it.source === 'git') {
      chunks.push('## git · ' + it.refs.project + '\n' + it.note);
    } else if (it.source === 'log') {
      chunks.push('## 日志 · ' + path.basename(it.refs.file) + '\n' + it.note);
    }
  }
  return clip(chunks.join('\n\n---\n\n'), BATCH_CHARS);
}

function buildPrompt(items, evidence, marker) {
  const titles = items.map((x) => '· ' + x.title).join('\n');
  return [
    '【系统复盘任务 ' + marker + '】',
    '这是一次自动复盘，不是聊天。只依据下面的证据写，不要调用任何工具，不要编造没发生的事。',
    '对象：',
    titles,
    '',
    '证据：',
    evidence,
    '',
    '按四段写，标题原样保留：',
    '## 一、当初要什么',
    '## 二、实际得到什么',
    '## 三、差在哪、为什么',
    '## 四、下次改哪一条',
    '',
    '最后写：',
    '【记忆候选】',
    '- 标题 | 要点 | 证据',
    '没有就写：无',
    '',
    '不要写感受、不要写流水账、不要复述这段要求；直接开始。'
  ].join('\n');
}

// ---------- 落盘 ----------
function safeName(s) {
  return String(s || '复盘').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 36) || '复盘';
}

function writeReview(items, body) {
  const now = new Date();
  const day = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
  const hm = pad2(now.getHours()) + pad2(now.getMinutes());
  const primary = items.find((x) => x.severity === 'high') || items[0];
  const dir = path.join(reviewRoot(), '复盘', day);
  fs.mkdirSync(dir, { recursive: true });
  let file = path.join(dir, hm + '-' + primary.source + '-' + safeName(primary.title) + '.md');
  let n = 2;
  while (fs.existsSync(file)) { file = path.join(dir, hm + '-' + primary.source + '-' + safeName(primary.title) + '-' + n + '.md'); n += 1; }
  const meta = [
    '---',
    'at: ' + nowIso(),
    'source: ' + primary.source,
    'trigger: ' + primary.trigger,
    'severity: ' + primary.severity,
    'items: ' + items.length,
    '---',
    ''
  ].join('\n');
  const text = meta + String(body || '').trim() + '\n';
  fs.writeFileSync(file, text, 'utf8');

  // 索引：一行一条，人翻库时先看它
  const idx = path.join(reviewRoot(), '复盘', '_索引.md');
  fs.mkdirSync(path.dirname(idx), { recursive: true });
  let head = '# 复盘索引\n\n> 一行一条：时间 · 触发 · 文件\n';
  if (fs.existsSync(idx)) {
    const old = fs.readFileSync(idx, 'utf8');
    if (old.trim()) head = old.replace(/\s*$/, '\n');
  }
  const rel = path.relative(path.join(reviewRoot(), '复盘'), file).split(path.sep).join('/');
  const line = '- ' + day + ' ' + hm + ' · ' + primary.source + ' · [' + primary.title + '](' + rel + ')\n';
  fs.writeFileSync(idx, head + line, 'utf8');
  return '复盘/' + rel;
}

// ---------- 结算 ----------
async function runBatch(sid, opt = {}) {
  const st = loadStatus();
  if (st.running) return { ok: false, err: '已经有一轮复盘在跑' };
  const q = loadQueue();
  if (!q.items.length) return { ok: true, skipped: '没有待复盘的变化' };
  const lock = acquireRunLock();
  if (!lock.ok) return { ok: false, err: '另一轮复盘在跑' + (lock.pid ? '（pid ' + lock.pid + '）' : '') };
  const items = q.items.slice()
    .sort((a, b) => (b.severity === 'high') - (a.severity === 'high') || String(a.at).localeCompare(String(b.at)))
    .slice(0, MAX_BATCH);
  const marker = 'review-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');

  st.running = true;
  st.enabled = reviewEnabled();
  saveStatus(st);
  runLog({ kind: 'run-start', ids: items.map((x) => x.key), marker });

  try {
    const evidence = evidenceOf(items);
    if (!evidence) throw new Error('证据提取为空（transcript 读不到）');
    const prompt = buildPrompt(items, evidence, marker);
    if (opt.dry) {
      console.log(prompt);
      st.running = false; saveStatus(st);
      return { ok: true, dry: true };
    }
    const got = await submitAndWait({
      kind: 'review',
      sessionId: sid,
      prompt,
      title: items.map((x) => x.title).join(' / ').slice(0, 80),
      timeoutMs: 15 * 60 * 1000,
    });
    if (!got.ok || !got.text) throw new Error('等不到复盘正文（' + (got.state || 'unknown') + '）：' + (got.error || '空正文'));
    const rel = writeReview(items, got.text);
    const q2 = loadQueue();
    q2.items = q2.items.filter((x) => !items.some((y) => y.key === x.key));
    saveQueue(q2);
    st.running = false;
    st.lastAt = localStamp();
    st.lastOk = true;
    st.lastErr = '';
    st.lastFile = rel;
    st.lastTrigger = items[0].trigger;
    st.pending = q2.items.length;
    saveStatus(st);
    runLog({ kind: 'run-ok', ids: items.map((x) => x.key), file: rel });
    return { ok: true, file: rel };
  } catch (e) {
    st.running = false;
    st.lastAt = localStamp();
    st.lastOk = false;
    st.lastErr = String((e && e.message) || e);
    st.pending = pendingCount();
    saveStatus(st);
    runLog({ kind: 'run-fail', ids: items.map((x) => x.key), err: st.lastErr });
    return { ok: false, err: st.lastErr };
  } finally {
    releaseRunLock();
  }
}

async function maybeRun() {
  if (!reviewEnabled()) return;
  const q = loadQueue();
  if (!q.items.length) return;
  const sid = mainSessionId();
  if (!sid) return;
  if (!sessionIdle(sid)) return;                       // 她正在跑，等这一轮结束（turn/end 会再触发）
  const high = q.items.some((x) => x.severity === 'high');
  if (!high && q.items.length < 3) return;             // 普通变化攒够 3 条再合成一篇，别一惊一乍
  const st = loadStatus();
  if (st.running) return;
  await runBatch(sid);
}

// ---------- 常驻 ----------
function debounce(fn, ms = 1500) {
  let t = null;
  return (...a) => { if (t) clearTimeout(t); t = setTimeout(() => { t = null; fn(...a); }, ms); };
}

function watch() {
  if (!reviewEnabled()) {
    console.log('自动复盘已关（自动维护.json 的 review.enabled=false）；常驻退出');
    return;
  }
  const wl = acquireWatchLock();
  if (!wl.ok) {
    console.log('已有自动复盘常驻在跑（pid ' + wl.pid + '），本进程退出');
    return;
  }
  process.on('exit', releaseWatchLock);
  const kick = debounce(async () => {
    try { reconcile(); await maybeRun(); } catch (e) { runLog({ kind: 'watch-fail', err: String((e && e.message) || e) }); }
  }, 1200);

  reconcile();                                          // 先补一次关机期间的账
  maybeRun().catch(() => {});

  const watchers = [];
  const add = (target, opts) => {
    try { watchers.push(fs.watch(target, opts || {}, kick)); }
    catch (e) { runLog({ kind: 'watch-add-fail', target, err: String((e && e.message) || e) }); }
  };

  add(path.join(DSH_HOME, 'sessions'), { recursive: true });
  add(SCENE_STATE);
  add(MACHINE);
  add(SERVER_LOG);
  add(CRASH_LOG);
  for (const p of projects()) add(path.join(p.repo, '.git'), { recursive: true });

  // 会话文件本身也挂一个（recursive 在个别平台/版本上不保证；挂了更稳）
  const sid = mainSessionId();
  const tr = sid ? transcriptOf(sid) : '';
  if (tr) add(tr);

  const stop = () => { for (const w of watchers) { try { w.close(); } catch { /* ignore */ } } releaseWatchLock(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  console.log('自动复盘常驻：监听 ' + watchers.length + ' 个位置；主会话 ' + (sid || '（未找到）'));
}

// ---------- 命令 ----------
function printStatus(asJson) {
  const s = loadStatus();
  const q = loadQueue();
  s.pending = q.items.length;
  s.enabled = reviewEnabled();
  s.queue = q.items.slice(-10).map((x) => ({ key: x.key, title: x.title, severity: x.severity, at: x.at }));
  if (asJson) { console.log(JSON.stringify(s, null, 2)); return; }
  console.log('自动复盘：' + (s.enabled ? '开' : '关') + (s.running ? ' · 正在跑' : ''));
  console.log('上次：' + (s.lastAt || '还没跑过') + (s.lastOk === false ? '（失败：' + s.lastErr + '）' : ''));
  if (s.lastFile) console.log('上次产出：' + s.lastFile);
  console.log('待处理：' + s.pending + ' 条');
  for (const x of s.queue) console.log('  - [' + x.severity + '] ' + x.title);
}

async function main() {
  const cmd = process.argv[2] || 'run';
  const flags = new Set(process.argv.slice(3));
  if (cmd === '--status' || cmd === 'status') { printStatus(flags.has('--json')); return; }
  if (cmd === 'scan') {
    reconcile();
    const q = loadQueue();
    console.log(JSON.stringify(q.items, null, 2));
    return;
  }
  if (cmd === 'dry') {
    reconcile();
    const items = loadQueue().items.slice(0, MAX_BATCH);
    if (!items.length) { console.log('没有待复盘的变化'); return; }
    const sid = mainSessionId();
    const marker = 'dry-' + Date.now().toString(36);
    console.log(buildPrompt(items, evidenceOf(items), marker));
    return;
  }
  if (cmd === 'watch') { watch(); return; }
  if (cmd === 'run') {
    reconcile();
    const q = loadQueue();
    if (!q.items.length) { console.log('没有待复盘的变化'); return; }
    const sid = mainSessionId();
    if (!sid) { console.error('找不到主会话（当前场景.json / pet.json 都没有 sessionId）'); process.exitCode = 2; return; }
    if (!sessionIdle(sid)) { console.log('主会话正在跑回合；已入队，等这一轮结束自动复盘'); return; }
    const r = await runBatch(sid, { force: flags.has('--now') });
    if (!r.ok) { console.error('没写成：' + r.err); process.exitCode = 1; }
    else if (r.file) console.log('已写：' + r.file);
    return;
  }
  console.log('用法：watch | run [--now] | scan | dry | --status [--json]');
}

main().catch((e) => { console.error(String((e && e.message) || e)); process.exitCode = 1; });
