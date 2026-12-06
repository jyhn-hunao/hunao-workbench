#!/usr/bin/env node
// @功能台 {"name":"B站入站","group":"社交","freq":"daily","plain":"收小号的消息中心「@我的」视频评论与私信：去重后投给她的主会话写一句，再用 bilibili-ops 回评 / 回私信；同一条只回一次，额度与出口审批照旧。","why":"B 站只有出口没有入口：以前评论里 @ 了小号、有人私信，壳都收不到，也就不会回。","label":"B站入站","timeout":660000}
// bili-inbox.mjs —— B站评论 @ 入站 + 私信入站 + 自动回（2026-12-04）
//
// 为什么有它：B 站没有开放平台的「消息推送」，网页端只有 x/msgfeed/at（@我的）+ 私信会话两张表。
//   以前壳只接了出口（评论 / 私信 / 动态 / 关注），评论区 @ 小号一律收不到 —— 用户实测「@ 了没回」。
//
// 一条链：
//   1. 轮询 x/msgfeed/at（只收 business_id=1 的视频评论），按消息 id 去重落 外壳\data\B站收件.json
//   2. 新条目投任务总线（kind=channel，session=人格主会话），让她按她的语气写一句
//   3. 清洗后调 bilibili-ops.mjs 回复（root/parent 挂在原评论下），额度 / 出口审批 / 发后回读都用同一套
//
// 克制：
//   · 同一条评论只回一次（按消息 id + 原评论 rpid 双去重）；超过 3 天的不再回（标过期）
//   · 每次最多回 3 条；失败最多重试 2 次，之后只留在待回列表里给人看
//   · 发布.json 的 replyEnabled=false ⇒ 只收不回（照常记进待回）
//
// 私信（2026-12-04 补）：
//   · 会话列表 session_svr/get_sessions → 未读会话逐条 fetch_session_msgs，按 mid + 消息序号去重
//   · 只回「自己人」：ownerMid + 发布.json 的 dmAllow 名单；别人只收不回（state=hold，卡片里能看到）
//   · 官方号（mid 8444249301xxxxx：社区中心 / 创作助手）永不回，只推进游标
//   · dmReplyEnabled=false ⇒ 私信也只收不回
//
// 用法：
//   node 工具\bili-inbox.mjs 状态                 只读：账号 / 上次轮询 / 待回 / 今天已回
//   node 工具\bili-inbox.mjs 轮询                 只收不进队（看有没有新的 @）
//   node 工具\bili-inbox.mjs 轮询 --go            收 + 回（自动模式，受 replyEnabled / dmReplyEnabled 管）
//   node 工具\bili-inbox.mjs 轮询 --go --json     同上，最后一行打 JSON 给壳解析
//   node 工具\bili-inbox.mjs 私信                 只拉私信（不回复）
//   node 工具\bili-inbox.mjs 私信回 --id <id> [--send]   强制生成一条私信草稿（默认只打印）
//   node 工具\bili-inbox.mjs 列出                 待回明细（评论 @ + 私信）
//   node 工具\bili-inbox.mjs 回 --id <消息id> [--send]   强制生成一条（默认只打印草稿）
//   node 工具\bili-inbox.mjs 基线                 把当前消息中心里 7 天以前的全部标成已读（不回复）
//
// 退出码：0 成功（含「没有新消息」）· 1 有报错 / 有没回成的 · 2 账号或参数不成立

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as biliSrc from './content-sources/bilibili.mjs';
import { submit, wait } from './task-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SHELL = path.join(ROOT, '外壳');
const DATA_DIR = process.env.DSH_SHELL_DATA || path.join(SHELL, 'data');
const DSH_HOME = process.env.DSH_HOME || path.join(ROOT, '引擎数据', '.dsh');
const MEM = path.join(DSH_HOME, '场景记忆', '生活');
const STATE_FILE = path.join(DATA_DIR, 'B站收件.json');
const ACCOUNT_FILE = path.join(DATA_DIR, 'bili-account.json');
const PUB_FILE = path.join(MEM, '发布.json');
const OPS_TOOL = path.join(HERE, 'bilibili-ops.mjs');
const PET_SCENARIO = path.join(SHELL, 'scenarios', 'pet.json');
const SCENE_STATE = path.join(DATA_DIR, '当前场景.json');

const require = createRequire(import.meta.url);
const C = require(path.join(ROOT, '共享', 'contracts', 'index.js'));

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const DAY_MS = 86400000;
const KEEP_MS = 7 * DAY_MS;      // 首次运行只回 7 天内的 @，更早的算历史
const EXPIRE_MS = 3 * DAY_MS;    // 排队超过 3 天不再回
const MAX_PER_RUN = 3;           // 一次最多回 3 条
const MAX_TRIES = 2;
const REPLY_MAX = 100;           // 回评最多 100 字（B 站评论上限 1000，够用且不刷屏）

const argv = process.argv.slice(2);
const cmd = String(argv[0] || '');
const has = (k) => argv.includes(k);
const flag = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] ?? d) : d; };
const say = (s) => console.log(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readJson(file, fb) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fb; }
}

// 1. 账号（壳同步的 bili-account.json；缺 bili_jct 就回复不了）
function loadAccount() {
  const acc = readJson(ACCOUNT_FILE, null);
  if (!acc || !acc.sessdata) return null;
  const bits = ['SESSDATA=' + acc.sessdata];
  if (acc.biliJct) bits.push('bili_jct=' + acc.biliJct);
  if (acc.buvid3) bits.push('buvid3=' + acc.buvid3);
  if (acc.buvid4) bits.push('buvid4=' + acc.buvid4);
  if (acc.dedeUserID) bits.push('DedeUserID=' + acc.dedeUserID);
  if (acc.dedeUserIDCkMd5) bits.push('DedeUserID__ckMd5=' + acc.dedeUserIDCkMd5);
  if (acc.uuid) bits.push('_uuid=' + acc.uuid);
  if (acc.bNut) bits.push('b_nut=' + acc.bNut);
  return { ...acc, cookie: bits.join('; '), csrf: String(acc.biliJct || ''), mid: String(acc.dedeUserID || '') };
}

async function getJson(url, acc) {
  const r = await fetch(url, {
    headers: { 'user-agent': UA, referer: 'https://message.bilibili.com/', cookie: acc.cookie },
  });
  if (!r.ok) throw new Error('B站 HTTP ' + r.status);
  const j = await r.json();
  if (Number(j.code) !== 0) throw new Error('B站 code=' + j.code + '：' + (j.message || ''));
  return j.data;
}

// 2. 收件状态（只存运行数据，不进记忆；写走 contracts 的原子写）
function loadState() {
  const s = readJson(STATE_FILE, null) || {};
  s.version = 1;
  s.baselineAt = Number(s.baselineAt) || 0;
  s.lastPollAt = Number(s.lastPollAt) || 0;
  s.lastResult = String(s.lastResult || '');
  s.lastError = String(s.lastError || '');
  s.account = s.account && typeof s.account === 'object' ? s.account : {};
  s.seen = s.seen && typeof s.seen === 'object' ? s.seen : {};
  s.pending = Array.isArray(s.pending) ? s.pending : [];
  s.replied = Array.isArray(s.replied) ? s.replied : [];
  s.today = s.today && typeof s.today === 'object' ? s.today : { day: '', count: 0 };
  // 私信（2026-12-04）：游标按 mid 存消息序号（字符串，避免大数精度）
  const dm = s.dm && typeof s.dm === 'object' ? s.dm : {};
  s.dm = {
    baselineAt: Number(dm.baselineAt) || 0,
    lastSeqno: dm.lastSeqno && typeof dm.lastSeqno === 'object' ? dm.lastSeqno : {},
    pending: Array.isArray(dm.pending) ? dm.pending : [],
    replied: Array.isArray(dm.replied) ? dm.replied : [],
    lastPollAt: Number(dm.lastPollAt) || 0,
    lastError: String(dm.lastError || ''),
    today: dm.today && typeof dm.today === 'object' ? dm.today : { day: '', count: 0 }
  };
  return s;
}
function saveState(s) {
  // seen 只留最近 300 条，replied 只留最近 50 条
  const seenKeys = Object.keys(s.seen).sort((a, b) => Number(s.seen[b]) - Number(s.seen[a])).slice(0, 300);
  const seen = {};
  for (const k of seenKeys) seen[k] = s.seen[k];
  s.seen = seen;
  s.replied = s.replied.slice(0, 50);
  if (s.today.day !== dayKey()) s.today = { day: dayKey(), count: 0 };
  // 私信游标只留最近 100 个会话；回过的最多留 50 条
  if (s.dm) {
    const mids = Object.keys(s.dm.lastSeqno).sort((a, b) => {
      const na = Number(s.dm.lastSeqno[a]) || 0;
      const nb = Number(s.dm.lastSeqno[b]) || 0;
      return nb - na;
    }).slice(0, 100);
    const keep = {};
    for (const m of mids) keep[m] = String(s.dm.lastSeqno[m]);
    s.dm.lastSeqno = keep;
    s.dm.replied = s.dm.replied.slice(0, 50);
    // 只收不回（hold）的留 7 天，整表最多 200 条：没人管的会话不能把文件撑大
    const dmCut = Date.now() - 7 * 24 * 3600 * 1000;
    s.dm.pending = s.dm.pending
      .filter((x) => x.state === 'new' || x.state === 'failed' || Number(x.atTime) * 1000 >= dmCut)
      .slice(-200);
    if (s.dm.today.day !== dayKey()) s.dm.today = { day: dayKey(), count: 0 };
  }
  if (!C.json.write(STATE_FILE, s, { backup: false })) throw new Error('写不进 ' + STATE_FILE);
  return s;
}
function dayKey() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

// 3. 拉「@我的」：只认视频评论（business_id=1），@ 详情里有小号自己的 mid 才算数
function normItem(it, selfMid) {
  const item = (it && it.item) || {};
  if (Number(item.business_id) !== 1) return null;
  const bv = (String(item.uri || '').match(/BV[0-9A-Za-z]+/) || [])[0] || '';
  const rpid = String(item.source_id || '').trim();
  const oid = String(item.subject_id || '').trim();
  if (!bv || !/^\d+$/.test(rpid) || !/^\d+$/.test(oid)) return null;
  if (!(item.at_details || []).some((d) => String(d.mid) === String(selfMid))) return null;
  return {
    id: String(it.id || ''),
    atTime: Number(it.at_time) || 0,
    mid: String((it.user && it.user.mid) || ''),
    uname: String((it.user && it.user.nickname) || ''),
    text: String(item.source_content || '').trim(),
    title: String(item.title || ''),
    bv,
    oid,
    rpid,
    rootId: String(item.root_id || 0),
    uri: String(item.uri || ''),
    state: 'new',
    tries: 0,
    error: '',
    draft: '',
    at: new Date().toISOString(),
  };
}

async function fetchAt(acc) {
  const d = await getJson('https://api.bilibili.com/x/msgfeed/at?platform=web', acc);
  const items = (d && d.items) || [];
  return items.map((x) => normItem(x, acc.mid)).filter(Boolean);
}

// 4. 去重入队：消息 id 见过 / 同一条评论已经排着或回过，都不再进
function enqueue(state, items) {
  const knownRpids = new Set();
  for (const p of state.pending) knownRpids.add(p.rpid);
  for (const r of state.replied) knownRpids.add(r.rpid);
  let added = 0;
  for (const it of items) {
    if (!it.id || state.seen[it.id] || knownRpids.has(it.rpid)) continue;
    state.pending.push(it);
    state.seen[it.id] = it.atTime;
    knownRpids.add(it.rpid);
    added += 1;
  }
  return added;
}

// 5. 让她写一句：投任务总线，等主会话收口；只取最后一个回合的正文
function personaSession() {
  const pet = readJson(PET_SCENARIO, null);
  const h = pet && (pet.panels || []).find((p) => p.type === 'harness' && p.sessionId);
  if (h && h.sessionId) return String(h.sessionId);
  const st = readJson(SCENE_STATE, null);
  return String((st && st.sessionId) || '');
}

function renderPrompt(it) {
  return [
    '<bili_mention>',
    'B 站小号的评论区有人 @ 了你。',
    '',
    '视频：' + (it.title || it.bv) + '（' + it.bv + '）',
    '评论者：' + (it.uname || '有人') + '（uid ' + (it.mid || '?') + '）',
    '原话：' + it.text,
    '',
    '回他一句，就像平时在评论区说话：',
    '1. 1 句，最多 60 字；口语；不要「收到 / 好的 / 我是 AI」这种应答腔。',
    '2. 不复述他的原话，不解释规则，不提系统 / 模型 / 额度。',
    '3. 不承诺具体时间或钱；拿不准就不说。',
    '4. 真不想回，就只回两个字：不回。',
    '直接给要发出去的那句话：不要标题、不要引号、不要解释。',
    '</bili_mention>',
  ].join('\n');
}

function sanitize(raw) {
  let s = String(raw || '').replace(/\r\n?/g, '\n');
  s = s.replace(/```[\s\S]*?```/g, '');
  s = s.split('\n').map((x) => x.trim()).filter(Boolean).join(' ');
  s = s.replace(/\*\*/g, '').replace(/`/g, '');
  s = s.replace(/^\s*(回复|回评|回答|评论)\s*[：:]\s*/, '');
  s = s.replace(/^@[^\s]+\s*/, '');
  s = s.replace(/^\s*[「“"'']+\s*/, '').replace(/\s*[」”"'']+\s*$/, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > REPLY_MAX) {
    const cut = s.slice(0, REPLY_MAX);
    const p = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('，'), cut.lastIndexOf('！'), cut.lastIndexOf('？'));
    s = (p > 20 ? cut.slice(0, p + 1) : cut) + '…';
  }
  return s;
}

async function draftOf(it) {
  const sessionId = personaSession();
  if (!sessionId) throw new Error('找不到人格主会话（scenarios\\pet.json 没有 sessionId）');
  const task = submit({
    kind: 'channel',
    sessionId,
    title: 'B站评论 @ · ' + (it.uname || '有人'),
    prompt: renderPrompt(it),
    timeoutMs: 180000,
    payload: { biliMsgId: it.id, bv: it.bv, rpid: it.rpid },
  });
  const res = await wait(task.id, { timeoutMs: 200000 });
  if (!res.ok) throw new Error('她没接上：' + (res.state || '?') + ' ' + (res.error || ''));
  return String(res.text || '');
}

// 6. 发出去：走 bilibili-ops 的回复（额度 / 审批 / 回读都在那边）
function sendReply(it, text, auto) {
  const args = [OPS_TOOL, '回复', '--bv', it.bv, '--oid', it.oid, '--rpid', it.rpid];
  if (it.rootId && it.rootId !== '0') args.push('--root', it.rootId);
  args.push('--parent', it.rpid);
  if (auto) args.push('--auto');
  args.push('--说', text, '--go');
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 120000,
    env: process.env,
  });
  const out = String(r.stdout || '').trim();
  const err = String(r.stderr || '').trim();
  return { code: r.status == null ? 1 : r.status, out, err };
}

// 6.5 私信：会话列表 → 未读会话逐条取消息（2026-12-04）
//    官方号（社区中心 / 创作助手）只推游标，永不回；只收文字消息。
function isSystemMid(mid) {
  return /^8444249301\d+$/.test(String(mid || ''));
}
async function fetchDmSessions(acc) {
  const d = await getJson('https://api.vc.bilibili.com/session_svr/v1/session_svr/get_sessions?session_type=1&group_id=0&count=50', acc);
  return ((d && d.session_list) || []).map((x) => ({
    mid: String(x.talker_id || ''),
    uname: String((x.account_info && x.account_info.name) || ''),
    unread: Number(x.unread_count) || 0,
    maxSeqno: String(x.max_seqno || ''),
    ts: Number(x.timestamp) || 0,
  })).filter((x) => /^\d+$/.test(x.mid));
}
async function fetchDmMsgs(acc, mid, size) {
  const d = await getJson('https://api.vc.bilibili.com/svr_sync/v1/svr_sync/fetch_session_msgs?talker_id=' + mid + '&session_type=1&size=' + (size || 20), acc);
  return (d && d.messages) || [];
}
function dmText(m) {
  const raw = String((m && m.content) || '');
  try {
    const o = JSON.parse(raw);
    if (o && typeof o.content === 'string') return o.content;
  } catch (e) { /* 可静默：不是 JSON 就按原文 */ }
  return raw;
}
function normDm(m, mid, uname) {
  return {
    id: 'dm:' + mid + ':' + String(m.msg_seqno),
    mid: String(mid),
    uname: uname || '有人',
    text: dmText(m).replace(/\s+/g, ' ').trim().slice(0, 300),
    atTime: Number(m.timestamp) || 0,
    seq: String(m.msg_seqno),
    state: 'new',
    tries: 0,
    error: '',
    draft: '',
    at: new Date().toISOString(),
  };
}
// 谁能自动回：ownerMid + 发布.json 的 dmAllow（数组）。别人只收不回。
function dmAllowList(pub) {
  const list = [];
  const add = (v) => { const s = String(v || '').trim(); if (/^\d+$/.test(s) && !list.includes(s)) list.push(s); };
  add(pub && pub.ownerMid);
  const extra = Array.isArray(pub && pub.dmAllow) ? pub.dmAllow : [];
  for (const x of extra) add(x);
  return list;
}
function enqueueDm(state, items, allow) {
  const known = new Set(state.dm.pending.map((x) => x.id));
  for (const r of state.dm.replied) known.add('dm:' + r.mid + ':' + r.seq);
  let added = 0;
  for (const it of items) {
    if (!it.id || known.has(it.id)) continue;
    if (!allow.includes(it.mid)) {
      it.state = 'hold';
      it.error = '不在自动回名单（只收不回）';
    }
    state.dm.pending.push(it);
    known.add(it.id);
    added += 1;
  }
  return added;
}
function renderDmPrompt(it) {
  return [
    '<bili_dm>',
    'B 站小号的私信里有人给你发消息。',
    '',
    '发信人：' + (it.uname || '有人') + '（uid ' + (it.mid || '?') + '）',
    '原话：' + it.text,
    '',
    '回他一句，就像平时私信聊天：',
    '1. 1 到 2 句，最多 60 字；口语；不要「收到 / 好的 / 我是 AI」这种应答腔。',
    '2. 不复述他的原话，不解释规则，不提系统 / 模型 / 额度。',
    '3. 不承诺具体时间或钱；拿不准就不说。',
    '4. 真不想回，就只回两个字：不回。',
    '直接给要发出去的那句话：不要标题、不要引号、不要解释。',
    '</bili_dm>',
  ].join('\n');
}
async function draftDmOf(it) {
  const sessionId = personaSession();
  if (!sessionId) throw new Error('找不到人格主会话（scenarios\\pet.json 没有 sessionId）');
  const task = submit({
    kind: 'channel',
    sessionId,
    title: 'B站私信 · ' + (it.uname || '有人'),
    prompt: renderDmPrompt(it),
    timeoutMs: 180000,
    payload: { biliDmId: it.id, mid: it.mid, seq: it.seq },
  });
  const res = await wait(task.id, { timeoutMs: 200000 });
  if (!res.ok) throw new Error('她没接上：' + (res.state || '?') + ' ' + (res.error || ''));
  return String(res.text || '');
}
function sendDm(it, text, auto) {
  const args = [OPS_TOOL, '私信', '--to', it.mid, '--说', text];
  if (auto) args.push('--auto');
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 120000,
    env: process.env,
  });
  return { code: r.status == null ? 1 : r.status, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
}
async function pollDm(state, acc, opts) {
  const out = { sessions: 0, added: 0, replied: [], held: 0, pending: 0, baseline: false };
  let list = [];
  try {
    list = await fetchDmSessions(acc);
  } catch (e) {
    state.dm.lastError = '私信会话列表读不到：' + String((e && e.message) || e).slice(0, 120);
    state.dm.lastPollAt = Date.now();
    saveState(state);
    return out;
  }
  out.sessions = list.length;
  const real = list.filter((x) => !isSystemMid(x.mid));
  // 1. 首次只记游标，不追旧账
  if (!state.dm.baselineAt) {
    for (const s of real.slice(0, 10)) {
      try {
        const msgs = await fetchDmMsgs(acc, s.mid, 1);
        if (msgs[0]) state.dm.lastSeqno[s.mid] = String(msgs[0].msg_seqno || '');
      } catch (e) { /* 可静默：单个会话读不到不影响基线 */ }
    }
    state.dm.baselineAt = Math.floor(Date.now() / 1000);
    out.baseline = true;
  }
  const pub = readJson(PUB_FILE, {}) || {};
  const allow = dmAllowList(pub);
  const cut = Date.now() - KEEP_MS;
  const items = [];
  // 2. 只看「有未读」或「最新序号比游标新」的会话，最多 8 个，省请求
  const cand = real.filter((s) => {
    if (!s.maxSeqno) return s.unread > 0;
    const last = state.dm.lastSeqno[s.mid];
    return s.unread > 0 || !last || BigInt(s.maxSeqno) > BigInt(last);
  }).slice(0, 8);
  for (const s of cand) {
    let msgs = [];
    try {
      msgs = await fetchDmMsgs(acc, s.mid, 20);
    } catch (e) {
      state.dm.lastError = '读 ' + s.mid + ' 私信失败：' + String((e && e.message) || e).slice(0, 100);
      continue;
    }
    const last = String(state.dm.lastSeqno[s.mid] || '0');
    let top = last;
    for (const m of msgs) {
      const seq = String(m.msg_seqno || '');
      if (!seq) continue;
      if (BigInt(seq) > BigInt(top)) top = seq;
      if (String(m.sender_uid) !== s.mid) continue;   // 只收对方发来的
      if (Number(m.msg_type) !== 1) continue;         // 只收文字，图片/卡片先不处理
      const at = Number(m.timestamp) || 0;
      if (!at || at * 1000 < cut) continue;           // 7 天以前不追
      if (BigInt(seq) <= BigInt(last)) continue;
      items.push(normDm(m, s.mid, s.uname || (String(s.mid) === String(pub.ownerMid) ? '主人' : '')));
    }
    state.dm.lastSeqno[s.mid] = top;
  }
  out.added = enqueueDm(state, items, allow);
  out.held = state.dm.pending.filter((x) => x.state === 'hold').length;
  // 3. 回：只有开自动 + dmReplyEnabled 才动
  if (opts.auto && pub.dmReplyEnabled !== false) out.replied = await processDmPending(state);
  else if (opts.auto) out.skipped = '自动回私信关着（发布.json dmReplyEnabled=false），只收不回';
  state.dm.lastPollAt = Date.now();
  if (out.added || out.replied.length) state.dm.lastError = '';
  out.pending = state.dm.pending.filter((x) => x.state === 'new' || x.state === 'failed').length;
  return out;
}
async function processDmPending(state) {
  const results = [];
  let done = 0;
  let attempts = 0;
  for (let i = 0; i < state.dm.pending.length && done < MAX_PER_RUN && attempts < MAX_PER_RUN + 2; i++) {
    const it = state.dm.pending[i];
    if (it.state !== 'new' && it.state !== 'failed') continue;
    if (Number(it.tries) >= MAX_TRIES) continue;
    if (Date.now() - Number(it.atTime) * 1000 > EXPIRE_MS) { it.state = 'stale'; it.error = '超过 3 天才排到'; saveState(state); continue; }
    attempts += 1;
    let raw = '';
    try {
      raw = await draftDmOf(it);
    } catch (e) {
      it.tries = Number(it.tries || 0) + 1;
      it.state = 'failed';
      it.error = String((e && e.message) || e).slice(0, 160);
      saveState(state);
      continue;
    }
    if (String(raw).trim() === '不回') { it.state = 'skip'; it.error = '她说不想回'; it.draft = ''; saveState(state); continue; }
    const text = sanitize(raw);
    if (!text) { it.tries = Number(it.tries || 0) + 1; it.state = 'failed'; it.error = '她给的是空话'; saveState(state); continue; }
    it.draft = text;
    const r = sendDm(it, text, true);
    if (r.code === 0) {
      state.dm.replied.unshift({ id: it.id, mid: it.mid, seq: it.seq, uname: it.uname, text, ok: true, at: new Date().toISOString() });
      if (state.dm.today.day !== dayKey()) state.dm.today = { day: dayKey(), count: 0 };
      state.dm.today.count += 1;
      it.state = 'replied';
      state.dm.pending.splice(i, 1);
      i -= 1;
      done += 1;
      results.push({ id: it.id, text, sent: true, out: r.out });
      saveState(state);
      continue;
    }
    it.tries = Number(it.tries || 0) + 1;
    it.state = 'failed';
    it.error = (r.out.split('\n').filter(Boolean).pop() || r.err.split('\n').filter(Boolean).pop() || ('退出码 ' + r.code)).slice(0, 160);
    saveState(state);
  }
  return results;
}

// 7. 处理待回：一条一条来，失败最多两次；超过 3 天标过期
async function processPending(state) {
  const results = [];
  let done = 0;
  let attempts = 0;
  for (let i = 0; i < state.pending.length && done < MAX_PER_RUN && attempts < MAX_PER_RUN + 2; i++) {
    const it = state.pending[i];
    if (it.state === 'replied' || it.state === 'skip' || it.state === 'stale') continue;
    if (Number(it.tries) >= MAX_TRIES) continue;
    if (Date.now() - Number(it.atTime) * 1000 > EXPIRE_MS) { it.state = 'stale'; it.error = '超过 3 天才排到'; saveState(state); continue; }
    attempts += 1;
    let raw = '';
    try {
      raw = await draftOf(it);
    } catch (e) {
      it.tries = Number(it.tries || 0) + 1;
      it.error = String((e && e.message) || e).slice(0, 160);
      saveState(state);
      continue;
    }
    if (String(raw).trim() === '不回') {
      it.state = 'skip'; it.error = '她说不想回'; it.draft = ''; saveState(state); continue;
    }
    const text = sanitize(raw);
    if (!text) { it.tries += 1; it.error = '她给的是空话'; saveState(state); continue; }
    it.draft = text;
    const r = sendReply(it, text, true);
    if (r.code === 0) {
      const rec = { id: it.id, rpid: it.rpid, bv: it.bv, uname: it.uname, text, ok: true, at: new Date().toISOString() };
      state.replied.unshift(rec);
      if (state.today.day !== dayKey()) state.today = { day: dayKey(), count: 0 };
      state.today.count += 1;
      it.state = 'replied';
      state.pending.splice(i, 1);
      i -= 1;
      done += 1;
      results.push({ id: it.id, text, sent: true, out: r.out });
      saveState(state);
      continue;
    }
    it.tries = Number(it.tries || 0) + 1;
    it.error = (r.out.split('\n').filter(Boolean).pop() || r.err.split('\n').filter(Boolean).pop() || ('退出码 ' + r.code)).slice(0, 160);
    saveState(state);
  }
  return results;
}

// 8. 一轮：首次跑只把 7 天以前的标已读（不追旧账），新的才进队
async function pollOnce(opts) {
  const acc = loadAccount();
  if (!acc) return { ok: false, error: '没有小号登录态（先到生活场景网页登录，再点「同步账号」）', code: 2 };
  const state = loadState();
  // 0. 先验登录：cookie 过期时所有写操作都会失败，早报比默默排队有用
  let nav;
  try { nav = await getJson('https://api.bilibili.com/x/web-interface/nav', acc); } catch (e) {
    state.lastError = String((e && e.message) || e);
    saveState(state);
    return { ok: false, error: '读不到 B 站登录态：' + state.lastError, code: 1 };
  }
  if (!nav || !nav.isLogin) {
    state.lastError = '小号登录失效（网页里重新登录，再点「同步账号」）';
    saveState(state);
    return { ok: false, error: state.lastError, code: 2 };
  }
  const items = await fetchAt(acc);
  const out = { ok: true, fetched: items.length, added: 0, baseline: false, replied: [], pending: 0 };
  if (!state.baselineAt) {
    const cut = Date.now() - KEEP_MS;
    let baseline = 0;
    for (const it of items) {
      if (Number(it.atTime) * 1000 < cut) {
        state.seen[it.id] = it.atTime;
        if (it.atTime > baseline) baseline = it.atTime;
      }
    }
    state.baselineAt = baseline || Math.floor(Date.now() / 1000);
    out.baseline = true;
  }
  out.added = enqueue(state, items);
  state.account = { mid: String(nav.mid || acc.mid), uname: String(nav.uname || ''), at: Date.now() };
  const pub = readJson(PUB_FILE, {}) || {};
  const autoAllowed = opts.auto && pub.replyEnabled !== false;
  if (opts.auto) {
    if (autoAllowed) out.replied = await processPending(state);
    else out.skipped = '自动回评关着（发布.json replyEnabled=false），只收不回';
  }
  state.lastPollAt = Date.now();
  state.lastResult = 'ok';
  state.lastError = '';
  out.pending = state.pending.filter((x) => x.state === 'new' || x.state === 'failed').length;
  out.today = state.today.count;
  // 私信：同一次轮询里顺手带上（会话列表 + 未读会话），失败不拖垮评论那半
  try {
    out.dm = await pollDm(state, acc, opts);
  } catch (e) {
    state.dm.lastError = String((e && e.message) || e).slice(0, 160);
    out.dm = { ok: false, error: state.dm.lastError };
  }
  saveState(state);
  return out;
}

function cmdStatus() {
  const acc = loadAccount();
  const state = loadState();
  const pub = readJson(PUB_FILE, {}) || {};
  const pending = state.pending.filter((x) => x.state === 'new' || x.state === 'failed');
  const dmPending = state.dm.pending.filter((x) => x.state === 'new' || x.state === 'failed');
  const dmHold = state.dm.pending.filter((x) => x.state === 'hold');
  say('账号：' + (acc ? ('小号 mid ' + acc.mid) : '还没登录'));
  say('自动回评：' + (pub.replyEnabled === false ? '关（只收不回）' : '开') + ' · 自动回私信：' + (pub.dmReplyEnabled === false ? '关（只收不回）' : '开'));
  say('上次轮询：' + (state.lastPollAt ? new Date(state.lastPollAt).toLocaleString() : '还没查过') + (state.lastError ? '（上次出错：' + state.lastError + '）' : ''));
  say('评论 @：待回 ' + pending.length + ' 条 · 今天已回 ' + (state.today.day === dayKey() ? state.today.count : 0) + ' 条');
  say('私信：待回 ' + dmPending.length + ' 条' + (dmHold.length ? ' · 只收不回 ' + dmHold.length + ' 条' : '') + ' · 今天已回 ' + (state.dm.today.day === dayKey() ? state.dm.today.count : 0) + ' 条');
  if (state.dm.lastError) say('  私信上次出错：' + state.dm.lastError);
  if (pending.length) {
    for (const p of pending.slice(0, 5)) {
      say('  · ' + new Date(Number(p.atTime) * 1000).toLocaleString() + ' ' + (p.uname || '?') + ' 在 ' + p.bv + '：' + p.text.slice(0, 40) + (p.error ? '（' + p.error + '）' : ''));
    }
  }
  return 0;
}

function cmdList() {
  const state = loadState();
  const pending = state.pending.filter((x) => x.state !== 'replied');
  const dmAll = state.dm.pending.filter((x) => x.state !== 'replied');
  say('评论 @ 待回 ' + pending.length + ' 条：');
  for (const p of pending) {
    say('  · ' + p.id + ' · ' + (p.uname || '?') + ' · ' + p.bv + ' · rpid ' + p.rpid + ' · ' + p.text.slice(0, 60));
    if (p.draft) say('    草稿：' + p.draft);
    if (p.error) say('    状态：' + p.state + ' · ' + p.error);
  }
  say('私信待回 ' + dmAll.length + ' 条：');
  for (const p of dmAll) {
    say('  · ' + p.id + ' · ' + (p.uname || '?') + '（mid ' + p.mid + '）· ' + p.text.slice(0, 60));
    if (p.draft) say('    草稿：' + p.draft);
    if (p.error) say('    状态：' + p.state + ' · ' + p.error);
  }
  return 0;
}

async function cmdPoll() {
  const out = await pollOnce({ auto: has('--go') });
  if (has('--json')) {
    say(JSON.stringify(out));
    return out.ok ? 0 : (out.code || 1);
  }
  if (!out.ok) { say('✗ ' + out.error); return out.code || 1; }
  say('消息中心 @我的：' + out.fetched + ' 条 · 新收 ' + out.added + ' 条' + (out.baseline ? '（首次运行：7 天以前的算历史）' : ''));
  for (const r of out.replied) say((r.sent ? '✓ 回了 ' : '· 草稿 ') + '：' + r.text);
  if (out.skipped) say('· ' + out.skipped);
  say('待回 ' + out.pending + ' 条 · 今天已回 ' + out.today + ' 条');
  const dm = out.dm || {};
  say('私信：' + (dm.ok === false ? ('读不到（' + dm.error + '）') : ((dm.sessions || 0) + ' 个会话 · 新收 ' + (dm.added || 0) + ' 条 · 回了 ' + ((dm.replied || []).length) + ' 条 · 待回 ' + (dm.pending || 0) + ' 条' + (dm.held ? ' · 只收不回 ' + dm.held + ' 条' : ''))));
  for (const r of (dm.replied || [])) say('✓ 私信回了：' + r.text);
  if (dm.skipped) say('· ' + dm.skipped);
  return 0;
}

// 8.5 只拉私信（不回复）：看有没有人来私信
async function cmdDmPoll() {
  const acc = loadAccount();
  if (!acc) { say('✗ 没有小号登录态'); return 2; }
  const state = loadState();
  const out = await pollDm(state, acc, { auto: has('--go') });
  saveState(state);
  if (has('--json')) { say(JSON.stringify(out)); return 0; }
  say('私信会话 ' + out.sessions + ' 个 · 新收 ' + out.added + ' 条 · 待回 ' + out.pending + ' 条' + (out.held ? ' · 只收不回 ' + out.held + ' 条' : '') + (out.baseline ? '（首次运行：只记游标，不追旧账）' : ''));
  for (const r of out.replied) say('✓ 回了：' + r.text);
  if (out.skipped) say('· ' + out.skipped);
  return 0;
}

// 8.6 单条私信：强制生成一条（默认只打印草稿）；不限名单
async function cmdDmOne() {
  const id = String(flag('--id', '')).trim();
  if (!id) { say('✗ 缺 --id（私信那条的 id，先跑 列出）'); return 2; }
  const acc = loadAccount();
  if (!acc) { say('✗ 没有小号登录态'); return 2; }
  const state = loadState();
  const it = state.dm.pending.find((x) => String(x.id) === id);
  if (!it) { say('✗ 待回里找不到这条（id ' + id + '）'); return 2; }
  const raw = await draftDmOf(it);
  if (String(raw).trim() === '不回') { say('· 她说不想回（只写了「不回」）'); it.state = 'skip'; saveState(state); return 0; }
  const text = sanitize(raw);
  it.draft = text;
  if (!has('--send')) { say('草稿：' + text); say('（加 --send 才真发；发的时候走出口审批与额度）'); saveState(state); return 0; }
  const r = sendDm(it, text, false);
  say(r.out || r.err || '退出码 ' + r.code);
  if (r.code !== 0) return 1;
  state.dm.replied.unshift({ id: it.id, mid: it.mid, seq: it.seq, uname: it.uname, text, ok: true, at: new Date().toISOString() });
  it.state = 'replied';
  state.dm.pending = state.dm.pending.filter((x) => x !== it);
  if (state.dm.today.day !== dayKey()) state.dm.today = { day: dayKey(), count: 0 };
  state.dm.today.count += 1;
  saveState(state);
  return 0;
}

async function cmdReplyOne() {
  const id = String(flag('--id', '')).trim();
  if (!id) { say('✗ 缺 --id（消息中心那条 @ 的 id，先跑 列出 或 轮询）'); return 2; }
  const acc = loadAccount();
  if (!acc) { say('✗ 没有小号登录态'); return 2; }
  const state = loadState();
  let it = state.pending.find((x) => String(x.id) === id);
  if (!it) {
    const items = await fetchAt(acc);
    it = items.find((x) => String(x.id) === id);
    if (!it) { say('✗ 消息中心里找不到这条（id ' + id + '）'); return 2; }
    state.pending.push(it);
  }
  const raw = await draftOf(it);
  if (String(raw).trim() === '不回') { say('· 她说不想回（只写了「不回」）'); it.state = 'skip'; saveState(state); return 0; }
  const text = sanitize(raw);
  it.draft = text;
  if (!has('--send')) {
    say('草稿：' + text);
    say('（加 --send 才真发；发的时候走出口审批与额度）');
    saveState(state);
    return 0;
  }
  const r = sendReply(it, text, false);
  say(r.out || r.err || '退出码 ' + r.code);
  if (r.code === 0) {
    state.replied.unshift({ id: it.id, rpid: it.rpid, bv: it.bv, uname: it.uname, text, ok: true, at: new Date().toISOString() });
    it.state = 'replied';
    state.pending = state.pending.filter((x) => x !== it);
    if (state.today.day !== dayKey()) state.today = { day: dayKey(), count: 0 };
    state.today.count += 1;
    saveState(state);
    return 0;
  }
  return 1;
}

async function cmdBaseline() {
  const acc = loadAccount();
  if (!acc) { say('✗ 没有小号登录态'); return 2; }
  const state = loadState();
  const items = await fetchAt(acc);
  const cut = Date.now() - KEEP_MS;
  let n = 0;
  for (const it of items) {
    if (Number(it.atTime) * 1000 < cut && !state.seen[it.id]) { state.seen[it.id] = it.atTime; n += 1; }
  }
  state.baselineAt = state.baselineAt || Math.floor(cut / 1000);
  saveState(state);
  say('✓ 把 ' + n + ' 条 7 天以前的 @ 标成历史（不会回）');
  return 0;
}

async function main() {
  if (!cmd) return cmdStatus();
  if (cmd === '状态') return cmdStatus();
  if (cmd === '列出') return cmdList();
  if (cmd === '轮询') return cmdPoll();
  if (cmd === '私信') return cmdDmPoll();
  if (cmd === '私信回') return cmdDmOne();
  if (cmd === '回') return cmdReplyOne();
  if (cmd === '基线') return cmdBaseline();
  say('用法：node 工具\\bili-inbox.mjs 状态 ｜ 轮询 [--go] [--json] ｜ 私信 [--go] [--json] ｜ 私信回 --id <id> [--send] ｜ 列出 ｜ 回 --id <消息id> [--send] ｜ 基线');
  return 2;
}

main().then((code) => { process.exitCode = code }).catch((e) => {
  console.error('✗ ' + String((e && e.message) || e));
  process.exitCode = 1;
});
