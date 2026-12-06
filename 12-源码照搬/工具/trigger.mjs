#!/usr/bin/env node
// @功能台 {"name":"事件触发（影子）","group":"memory","freq":"rare","plain":"把一条外部事件按策略判一次：写触发记录，命中就开观察单；默认不投递。","why":"通道消息现在直接进各自会话，系统不知道今天进来了多少件事、哪些该开单；先跑一阵影子，看清楚再开 live。","label":"试一条（只判）","args":["--source","demo","--text","功能台体检：只判不写","--dry"]}
// trigger.mjs —— 事件 → 触发记录 → 工单（Super-agent 适配 P0 影子层，2026-12-03）
//
// 只做四件事：去重（有 msg/thread 才做）→ 策略判定（准入 / 配额 / observe）→ 认项目（可选）
// → 写触发记录 → 按判定开一张单（observed / waiting / queued）。**不建会话、不投消息、不改任何现有通道行为。**
//
// 用法：
//   node 12-源码照搬\工具\trigger.mjs --source demo --text "把技能面板空列表修了"
//   node 12-源码照搬\工具\trigger.mjs --source qq-group-123 --chat group:123 --msg 456 --requester qq:10001 --text "..." --project mlw
//   node 12-源码照搬\工具\trigger.mjs --source demo --text "..." --dry      # 只判，不写任何文件
//   node 12-源码照搬\工具\trigger.mjs --source demo --text "..." --force    # 跳过去重
//   --project 不写时自动认：话里项目名 > 事件 cwd > 该源 defaultProject；认不出 live 单停在待人（waitReason=project），不硬塞给任何项目。

import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolveProject } from './project-resolver.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const requireC = createRequire(import.meta.url);
const store = requireC(path.join(HERE, '..', '外壳', 'ticket-store.js')).createStore({});
const policy = requireC(path.join(HERE, '..', '外壳', 'ticket-policy.js')).createPolicy({});

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] ?? d) : d; };
const json = has('--json');
const dry = has('--dry');

function die(msg, code) { console.error('✗ ' + msg); process.exit(code || 1); }

const sourceId = val('--source', 'demo');
const requester = val('--requester', 'local:user');
const text = val('--text', '').trim();
if (!text) die('缺 --text（这条事件说了什么）', 2);

const chat = val('--chat', val('--thread', ''));
const msg = val('--msg', '');
const kind = val('--kind', '');
let project = val('--project', '');
const cwd = val('--cwd', '');
const mandate = val('--mandate', '只做本条任务：可在项目目录内改动、可跑只读检查；⛔ 不动 12-源码照搬\\引擎、不改别人的场景记忆、不提交不推送；越界即停并回问。');

// 0. 认项目要等策略判定（源上可能有 defaultProject），见第 2b 步
let projectSource = project ? 'flag' : '';
let projectNote = '';
let projectCandidates = [];

// 1. 去重：只有带 chat / msg 的事件才做，避免一句同样的话被反复开单
const dkey = (chat || msg) ? store.dedupeKey([sourceId, chat, msg || text]) : '';
if (dkey && !has('--force') && store.hasDedupe(dkey)) {
  if (json) console.log(JSON.stringify({ ok: true, duplicate: true, dedupeKey: dkey }, null, 2));
  else console.log('· 重复事件，跳过（去重键 ' + dkey + '）');
  process.exit(0);
}

// 2. 策略判定：源是否登记 / 准入 / 配额 / observe
const dec = policy.decide({
  sourceId: sourceId,
  requester: requester,
  text: text,
  todayCount: store.countToday(sourceId)
});

// 2b. 认项目：显式 --project > 话里的项目名 > 事件 cwd > 该源 defaultProject；事件不拿当前 pin / 最近单
if (!project) {
  const auto = resolveProject({ text: text, cwd: cwd, source: 'event' });
  const sourceDefault = String((dec.source && dec.source.defaultProject) || '').trim();
  if (auto.ok) {
    project = auto.project;
    projectSource = 'auto';
    console.error('· ' + auto.say);
  } else if (sourceDefault) {
    // 源上配的默认项目（群 / 仓库级）：必须真在项目登记表里，配错了不硬用
    const pick = resolveProject({ text: sourceDefault, source: 'event' });
    if (pick.ok && pick.confidence === 'explicit') {
      project = pick.project;
      projectSource = 'source-default';
      console.error('· 按源默认项目「' + pick.project + '」做（话里没点名项目）');
    } else {
      projectNote = auto.say + '；源默认项目「' + sourceDefault + '」不在项目登记表里';
      projectCandidates = (auto.candidates || []).map((c) => c.name);
      console.error('· ' + projectNote);
    }
  } else {
    projectNote = auto.say;
    projectCandidates = (auto.candidates || []).map((c) => c.name);
    console.error('· ' + auto.say);
  }
  if (!project && projectCandidates.length) console.error('  候选：' + projectCandidates.join(' / '));
}

// 3. 触发记录（可审计）：reject 也留一条，别让「被拒了」变成看不见
const trig = {
  sourceId: sourceId,
  kind: kind || (dec.source && dec.source.kind) || 'manual',
  thread: { chat: chat, msg: msg },
  requester: { id: requester, name: val('--name', '') },
  text: text,
  at: Date.now(),
  verdict: dec.verdict,
  reason: dec.reason,
  dedupeKey: dkey,
  projectSource: projectSource,
  project: project,
  projectNote: projectNote,
  projectCandidates: projectCandidates
};

if (dry) {
  // 预览要跟真跑一致：没认出项目时，live 的 auto / confirm 单都会停在待人
  const wouldState = dec.verdict === 'observe' ? 'observed' : (dec.verdict === 'confirm' ? 'waiting' : 'queued');
  const preview = {
    ok: dec.ok,
    source: sourceId,
    verdict: dec.verdict,
    mode: dec.mode,
    reason: dec.reason,
    dedupeKey: dkey,
    project: project,
    projectSource: projectSource,
    projectNote: projectNote,
    projectCandidates: projectCandidates,
    wouldCreate: dec.ok ? (!project && wouldState !== 'observed' ? 'waiting' : wouldState) : 'none'
  };
  if (json) console.log(JSON.stringify(preview, null, 2));
  else {
    console.log((dec.ok ? '✓' : '✗') + ' ' + sourceId + ' → ' + dec.verdict + '（' + dec.reason + '）');
    console.log('  --dry：不写触发记录、不开单、不标记去重');
  }
  process.exit(0);
}

const tr = store.writeTrigger(trig);
if (!tr.ok) die('触发记录写不进去：' + tr.err);

if (!dec.ok) {
  if (json) console.log(JSON.stringify({ ok: false, verdict: dec.verdict, reason: dec.reason, trigger: tr.trigger.id }, null, 2));
  else console.log('✗ 未开单：' + dec.reason + '（触发记录 ' + tr.trigger.id + '）');
  process.exit(0);
}

// 4. 开单：observe → observed；live+confirm → waiting（P0 还没接批准队列）；live+auto → queued（P1 才有派工器）
// 没认出项目时不自动排给任何项目：live 一律停在待人（waitReason=project）
let state = dec.verdict === 'observe' ? 'observed' : (dec.verdict === 'confirm' ? 'waiting' : 'queued');
if (!project && state !== 'observed') state = 'waiting';
const waitReason = state === 'waiting' ? (!project ? 'project' : 'approval') : '';
const ticket = store.create({
  kind: trig.kind,
  state: state,
  title: val('--title', '') || text.slice(0, 60),
  prompt: text,
  mandate: mandate,
  mode: dec.mode,
  project: project,
  cwd: cwd,
  waitReason: waitReason,
  source: { id: sourceId, kind: trig.kind, thread: trig.thread, projectSource: projectSource, projectNote: projectNote, projectCandidates: projectCandidates },
  requester: trig.requester,
  subs: chat ? [{ kind: trig.kind, chat: chat, thread: msg }] : []
});
if (!ticket.ok) die('开单失败：' + ticket.err);

if (dkey) store.markDedupe(dkey);

if (json) {
  console.log(JSON.stringify({ ok: true, verdict: dec.verdict, state: state, ticket: ticket.ticket, trigger: tr.trigger.id, project: project, projectSource: projectSource, projectCandidates: projectCandidates }, null, 2));
} else {
  console.log('✓ ' + sourceId + ' → ' + dec.verdict + '（' + dec.reason + '）');
  console.log('  触发 ' + tr.trigger.id + '  工单 ' + ticket.ticket.id + '  状态 ' + state);
  if (state === 'queued') console.log('  P0 还没有派工器：单子停在排队，P1 接 worker 会话。');
  if (state === 'waiting') console.log(waitReason === 'project' ? '  没认出项目：单子停在待人（补 --project 后再开）。' : '  P0 还没接批准队列：单子停在待人。');
}
