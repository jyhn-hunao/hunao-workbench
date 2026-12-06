#!/usr/bin/env node
// @功能台 {"name":"工单策略","group":"memory","freq":"rare","plain":"看 / 初始化 / 试判工单策略：总闸 observe|live、源级准入、每日配额。","why":"事件类开单必须能一条配置回滚到只观察；策略写在代码里，接一个源就要改一次代码。","label":"策略"}
// ticket-policy.mjs —— 工单策略命令行（2026-12-03）
//
// 数据面在 外壳\ticket-policy.js；本文件只做参数翻译与打印。
//
// 用法：
//   node 12-源码照搬\工具\ticket-policy.mjs 看 [--json]
//   node 12-源码照搬\工具\ticket-policy.mjs 初始化 [--demo] [--force]
//   node 12-源码照搬\工具\ticket-policy.mjs 判 --source demo --requester local:user [--text "修一下"]

import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const requireC = createRequire(import.meta.url);
const P = requireC(path.join(HERE, '..', '外壳', 'ticket-policy.js'));
const policy = P.createPolicy({});
const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('-') ? argv[0] : '看';
const rest = cmd === argv[0] ? argv.slice(1) : argv.slice();
const has = (k) => rest.includes(k);
const val = (k, d) => { const i = rest.indexOf(k); return i >= 0 ? (rest[i + 1] ?? d) : d; };
const json = has('--json');

function die(msg, code) { console.error('✗ ' + msg); process.exit(code || 1); }

if (cmd === '看') {
  const p = policy.read();
  if (json) { console.log(JSON.stringify(p, null, 2)); process.exit(0); }
  console.log('工单策略  ' + policy.file);
  console.log('  总闸  ' + p.mode + (p.mode === 'observe' ? '（只记录，不投递）' : '（live：按源放行）'));
  console.log('  并发  ' + p.concurrency + '   绑定：项目优先 ' + (p.bind.preferProject ? '是' : '否') + ' / 空闲 ' + p.bind.idleMinutes + ' 分 / 租约 ' + p.bind.leaseMinutes + ' 分');
  console.log('  配额  单源 ' + p.quota.perSourcePerDay + ' / 天，全局 ' + p.quota.perDay + ' / 天');
  const ids = Object.keys(p.sources || {});
  if (!ids.length) { console.log('  事件源  （未登记；先跑 初始化 --demo）'); process.exit(0); }
  ids.forEach((id) => {
    const s = p.sources[id];
    const allow = (((s.admission || {}).allow) || []).join(',') || '—';
    console.log('  源 ' + id + '  ' + (s.enabled === false ? '关' : '开') + ' · auto=' + (s.auto || 'confirm')
      + ' · observe=' + (s.observe !== false) + ' · allow=' + allow);
  });
  process.exit(0);
}

if (cmd === '初始化') {
  const r = policy.init({ demo: has('--demo'), force: has('--force') });
  if (!r.ok) die(r.err);
  console.log(r.existed ? '已存在，没覆盖：' + r.file : '✓ 已写入 ' + r.file + (r.demo ? '（带 demo 源）' : ''));
  process.exit(0);
}

if (cmd === '判') {
  const sourceId = val('--source', '');
  if (!sourceId) die('用法：判 --source <id> [--requester who]', 2);
  const d = policy.decide({
    sourceId: sourceId,
    requester: val('--requester', 'local:user'),
    text: val('--text', ''),
    todayCount: Number(val('--today', 0)) || 0
  });
  if (json) { console.log(JSON.stringify(d, null, 2)); process.exit(0); }
  console.log((d.ok ? '✓' : '✗') + ' ' + sourceId + ' → ' + d.verdict + '（' + d.reason + '）');
  if (d.source) console.log('  源策略：auto=' + (d.source.auto || 'confirm') + ' · observe=' + (d.source.observe !== false) + ' · enabled=' + (d.source.enabled !== false));
  process.exit(d.ok ? 0 : 1);
}

die('不认识的动作：' + cmd + '（看 / 初始化 / 判）', 2);
