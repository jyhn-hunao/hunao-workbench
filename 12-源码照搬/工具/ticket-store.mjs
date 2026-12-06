#!/usr/bin/env node
// @功能台 {"name":"工单表","group":"memory","freq":"rare","plain":"开单 / 查单 / 持有 / 释放 / 交接 / 结单：Super-agent 适配 P0 的工单表，默认只观察不投递。","why":"派发单只记谁派给谁，不记这活归谁、换了几次手；工单是业务身份，派发与任务状态都是它的投影。","label":"工单"}
// ticket-store.mjs —— 工单表命令行（2026-12-03 · P0 影子层）
//
// 数据面在 外壳\ticket-store.js；本文件只做参数翻译与打印，不自己读写 JSON。
//
// 用法：
//   node 12-源码照搬\工具\ticket-store.mjs 列 [--state observed] [--all] [--json]
//   node 12-源码照搬\工具\ticket-store.mjs 查 <id> [--json]
//   node 12-源码照搬\工具\ticket-store.mjs 开 --title "修技能面板" [--prompt "..."] [--project mlw] [--state observed]
//   node 12-源码照搬\工具\ticket-store.mjs 关 <id> --summary "结论" [--state done]
//   node 12-源码照搬\工具\ticket-store.mjs 持有 <id> [--session <sid>] [--kind project] [--title "mlw"]   # 不写 --session 用 DSH_SESSION_ID
//   node 12-源码照搬\工具\ticket-store.mjs 释放 <id> --done "做到哪" --next "下一步" --traps "坑（没坑写无）"
//   node 12-源码照搬\工具\ticket-store.mjs 交接 <id> --to <sid> --done "..." --next "..." --traps "..."
//   node 12-源码照搬\工具\ticket-store.mjs 巡检 [--json]
//   node 12-源码照搬\工具\ticket-store.mjs 清理 --days 30

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const requireC = createRequire(import.meta.url);
const store = requireC(path.join(HERE, '..', '外壳', 'ticket-store.js')).createStore({});
const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('-') ? argv[0] : '列';
const rest = cmd === argv[0] ? argv.slice(1) : argv.slice();
const has = (k) => rest.includes(k);
const val = (k, d) => { const i = rest.indexOf(k); return i >= 0 ? (rest[i + 1] ?? d) : d; };
const all = (k) => { const out = []; for (let i = 0; i < rest.length; i++) if (rest[i] === k && rest[i + 1]) out.push(rest[i + 1]); return out; };
const json = has('--json');
const pos = rest.filter((x, i) => !x.startsWith('-') && !(i > 0 && rest[i - 1].startsWith('--') && ['--state', '--kind', '--title', '--session', '--project', '--cwd', '--done', '--next', '--traps', '--to', '--summary', '--file', '--artifact', '--days', '--source', '--parent', '--root', '--prompt', '--mandate', '--mode'].includes(rest[i - 1])));
// 当前会话：优先 --session；引擎起的 shell 自带 DSH_SESSION_ID，不用 AI 猜
const selfSid = () => val('--session', '') || process.env.DSH_SESSION_ID || '';

function die(msg, code) { console.error('✗ ' + msg); process.exit(code || 1); }
function textOf(flag) {
  const inline = val(flag, '');
  if (inline) return inline;
  const f = val('--file', '');
  if (f && fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  return '';
}
function stateTxt(s) {
  return ({ observed: '观察', queued: '排队', running: '在跑', waiting: '待人', done: '已结', failed: '失败', cancelled: '作废', timeout: '超时' })[s] || s;
}
function atTxt(ms) {
  const n = Number(ms) || 0;
  if (!n) return '—';
  const d = new Date(n); const p = (x) => (x < 10 ? '0' : '') + x;
  return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function holderTxt(t) {
  const h = t.holder || {};
  if (!h.sessionId) return '—';
  return (h.kind || '?') + '·' + (h.title || String(h.sessionId).slice(-8));
}
function lineOf(t) {
  const st = stateTxt(t.state) + (t.stale ? '·掉线' : '');
  return t.id + '  ' + st.padEnd(6, ' ') + '  ' + String(t.kind || '').padEnd(8, ' ') + '  '
    + String(t.project || '—').padEnd(10, ' ') + '  ' + holderTxt(t) + '  ' + atTxt(t.createdAt)
    + '  ' + String(t.title || '').slice(0, 40);
}

if (cmd === '列') {
  const rows = store.list({ state: val('--state', ''), includeClosed: has('--all'), limit: Number(val('--limit', 100)) || 100 });
  if (json) { console.log(JSON.stringify(rows, null, 2)); process.exit(0); }
  if (!rows.length) { console.log('（没有工单）'); process.exit(0); }
  console.log('共 ' + rows.length + ' 张：');
  rows.forEach((t) => console.log('  ' + lineOf(t)));
  process.exit(0);
}

if (cmd === '查') {
  const id = pos[0] || val('--id', '');
  if (!id) die('用法：查 <工单id>', 2);
  const t = store.read(id);
  if (!t) die('找不到工单：' + id);
  if (json) { console.log(JSON.stringify(t, null, 2)); process.exit(0); }
  console.log('工单 ' + t.id);
  console.log('  状态  ' + stateTxt(t.state) + (t.stale ? '（掉线）' : '') + '   类型 ' + t.kind + '   模式 ' + (t.mode || 'observe'));
  console.log('  标题  ' + (t.title || '—'));
  console.log('  项目  ' + (t.project || '—') + '   目录 ' + (t.cwd || '—'));
  console.log('  持有  ' + holderTxt(t) + (t.holder && t.holder.lastBeatAt ? '   心跳 ' + atTxt(t.holder.lastBeatAt) : ''));
  console.log('  来源  ' + ((t.source && t.source.id) || '—') + '   发起人 ' + ((t.requester && t.requester.name) || (t.requester && t.requester.id) || '—'));
  console.log('  授权  ' + (t.mandate || '—'));
  if (t.handoff && (t.handoff.done || t.handoff.next)) {
    console.log('  交接  做到：' + (t.handoff.done || '—'));
    console.log('        下一步：' + (t.handoff.next || '—') + (t.handoff.traps ? '   坑：' + t.handoff.traps : ''));
  }
  if (t.artifacts && t.artifacts.length) console.log('  交付  ' + t.artifacts.join(' , '));
  if (t.closedAt) console.log('  结单  ' + atTxt(t.closedAt) + ' · ' + (t.closedWhy || '—'));
  if (t.history && t.history.length) {
    console.log('  换手  ' + t.history.map((h) => (h.reason || '') + '→' + String(h.sessionId || '').slice(-8)).join('  '));
  }
  process.exit(0);
}

if (cmd === '开') {
  const title = val('--title', '');
  const prompt = textOf('--prompt');
  if (!title && !prompt) die('至少给 --title 或 --prompt（或 --file）', 2);
  const r = store.create({
    title: title,
    prompt: prompt,
    kind: val('--kind', 'manual'),
    project: val('--project', ''),
    cwd: val('--cwd', ''),
    mandate: val('--mandate', ''),
    state: val('--state', 'observed'),
    mode: val('--mode', 'observe'),
    parent: val('--parent', ''),
    root: val('--root', ''),
    source: { id: val('--source', ''), kind: val('--kind', 'manual'), thread: {} },
    requester: { id: 'local:user', name: '' }
  });
  if (!r.ok) die(r.err);
  if (json) console.log(JSON.stringify(r.ticket, null, 2));
  else console.log('✓ 已开单 ' + r.ticket.id + ' · ' + stateTxt(r.ticket.state) + ' · ' + r.ticket.title);
  process.exit(0);
}

if (cmd === '关') {
  const id = pos[0] || '';
  if (!id) die('用法：关 <id> --summary "结论"', 2);
  const r = store.close(id, {
    state: val('--state', 'done'),
    summary: textOf('--summary'),
    artifacts: all('--artifact')
  });
  if (!r.ok) die(r.err);
  console.log('✓ 已结单 ' + r.ticket.id + ' · ' + stateTxt(r.ticket.state));
  process.exit(0);
}

if (cmd === '持有') {
  const id = pos[0] || '';
  if (!id) die('用法：持有 <id> --session <sid>', 2);
  const sid = selfSid();
  if (!sid) die('缺 --session（当前会话 id）', 2);
  const r = store.claim(id, {
    kind: val('--kind', 'project'),
    sessionId: sid,
    title: val('--title', '')
  }, { force: has('--force') });
  if (!r.ok) die(r.err + (r.heldBy ? '（持有者 ' + (r.heldBy.title || r.heldBy.sessionId) + '）' : ''));
  console.log('✓ ' + r.ticket.id + ' 已由 ' + holderTxt(r.ticket) + ' 持有');
  process.exit(0);
}

if (cmd === '释放') {
  const id = pos[0] || '';
  if (!id) die('用法：释放 <id> --done "做到哪" --next "下一步" --traps "坑（没坑写无）"', 2);
  const sid = selfSid();
  if (!sid) die('缺 --session（当前会话 id）', 2);
  const r = store.release(id, {
    done: textOf('--done'),
    next: textOf('--next'),
    traps: textOf('--traps')
  }, { sessionId: sid });
  if (!r.ok) die(r.err);
  console.log('✓ ' + r.ticket.id + ' 已释放，回排队；交接已写');
  process.exit(0);
}

if (cmd === '交接') {
  const id = pos[0] || '';
  if (!id) die('用法：交接 <id> --to <sid> --done "..." --next "..." --traps "..."', 2);
  const sid = selfSid();
  if (!sid) die('缺 --session（当前会话 id）', 2);
  const r = store.handoffTo(id, {
    kind: val('--kind', 'project'),
    sessionId: val('--to', ''),
    title: val('--title', '')
  }, {
    done: textOf('--done'),
    next: textOf('--next'),
    traps: textOf('--traps')
  }, { sessionId: sid });
  if (!r.ok) die(r.err);
  console.log('✓ ' + r.ticket.id + ' 已交给 ' + holderTxt(r.ticket));
  process.exit(0);
}

if (cmd === '巡检') {
  const s = store.summary();
  const rows = store.list({ includeClosed: false, limit: 200 });
  if (json) { console.log(JSON.stringify({ summary: s, tickets: rows }, null, 2)); process.exit(0); }
  console.log('工单 ' + s.total + ' 张：' + Object.keys(s.counts).filter((k) => s.counts[k]).map((k) => stateTxt(k) + ' ' + s.counts[k]).join(' · '));
  rows.filter((t) => t.state === 'running' || t.stale || t.state === 'waiting').slice(0, 20).forEach((t) => console.log('  ' + lineOf(t)));
  process.exit(0);
}

if (cmd === '清理') {
  const r = store.cleanup(Number(val('--days', 30)) || 30);
  console.log('✓ 清掉已结工单 ' + r.removed + ' 张（超过 ' + (Number(val('--days', 30)) || 30) + ' 天）· 过期去重标记 ' + (r.dedupeRemoved || 0) + ' 个');
  process.exit(0);
}

die('不认识的动作：' + cmd + '（列 / 查 / 开 / 关 / 持有 / 释放 / 交接 / 巡检 / 清理）', 2);
