// @功能台 {"name":"自动复盘日志","group":"auto","freq":"按需","plain":"看自动复盘最近跑了什么、为什么没跑；只读日志，不改任何状态","why":"复盘流水线的执行日志原来只在 data\\logs 里，界面上看不到（2026-12-03 补）","label":"跑一遍"}
// auto-review-log.mjs —— 自动复盘执行日志的只读入口（2026-12-03）
//
// 日志真源：
//   外壳\data\logs\auto-review.jsonl        工具 auto-review.mjs 每次入队 / 跳过 / 失败写一行
//   外壳\data\logs\auto-review-daemon.log   壳侧常驻进程的启停 / 重拉记录
// 只读，不触发复盘；要手动跑一次去 自我复盘面板的 ↻ 或 功能台「自动复盘」。
//
// 用法：
//   node 12-源码照搬\外壳\scripts\auto-review-log.mjs [--lines 80] [--daemon]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.DSH_SHELL_DATA || path.join(HERE, '..', 'data');
const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log('用法：auto-review-log.mjs [--lines 80] [--daemon]\n  --lines N   看最近 N 行（5~500，默认 80）\n  --daemon    只看常驻进程日志');
  process.exit(0);
}
const li = argv.indexOf('--lines');
const LIMIT = li >= 0 ? Math.max(5, Math.min(500, Number(argv[li + 1]) || 80)) : 80;
const daemonOnly = argv.includes('--daemon');

function tail(file, n) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    return { ok: true, lines: lines.slice(-n), total: lines.length, at: fs.statSync(file).mtime.toISOString() };
  } catch (e) {
    return { ok: false, err: String((e && e.message) || e), lines: [], total: 0 };
  }
}

const run = tail(path.join(DATA, 'logs', 'auto-review.jsonl'), LIMIT);
const daemon = tail(path.join(DATA, 'logs', 'auto-review-daemon.log'), Math.min(LIMIT, 40));

if (!daemonOnly) {
  console.log('== 自动复盘执行日志（最近 ' + run.lines.length + ' / ' + run.total + ' 行）==');
  if (!run.ok) console.log('（还没生成：' + run.err + '）');
  else console.log(run.lines.join('\n'));
}
if (!run.ok && !daemon.ok) process.exit(3);
console.log('\n== 常驻进程日志（最近 ' + daemon.lines.length + ' / ' + daemon.total + ' 行）==');
if (!daemon.ok) console.log('（还没生成：' + daemon.err + '）');
else console.log(daemon.lines.join('\n'));
