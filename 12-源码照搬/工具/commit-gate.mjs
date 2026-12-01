#!/usr/bin/env node
// @功能台 {"name":"提交闸门","group":"guard","freq":"每次提交","plain":"查暂存区：文件数 / 行数有没有超上限，同一个文件是不是还有没暂存的改动（多半是另一个会话在写）","why":"踩过两次：git add -A 一次夹带 27 个文件；两个会话同时改 main.js，只能手工摘 hunk","label":"查暂存区"}
// commit-gate.mjs —— pre-commit 用（2026-12-01）
//
// 只查暂存区，几毫秒，不跑测试（测试在 pre-push）：
//   ① 文件数 > 12 或改动行数 > 400 → 拦下（doc/提交准则.md 的硬上限）；
//   ② 某个文件既有暂存改动、又有未暂存改动 → 打警告并列出未暂存行数。
//      为什么只警告不拦：手工摘 hunk 提交是合法操作；但要人先看一眼，别把别人的改动带进去。
//
// 用法：node 12-源码照搬\工具\commit-gate.mjs [--json] [--strict]
//   --strict：混入文件也算失败（CI / 想强制干净时用）
// 退出码：0 放行（可能有警告）/ 1 拦下。

import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));   // 12-源码照搬\工具
const ROOT = path.resolve(HERE, '..', '..');
const CAP_FILES = 12;
const CAP_LINES = 400;

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const strict = argv.includes('--strict');

function git(args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return { ok: r.status === 0, out: String(r.stdout || ''), err: String(r.stderr || '') };
}
const norm = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();

// 1. 暂存 / 未暂存的文件与行数（-z 防中文路径被转义）
function statOf(scope) {
  const base = scope === 'staged' ? ['diff', '--cached'] : ['diff'];
  const n = git(base.concat(['--name-only', '-z']));
  if (!n.ok) return null;
  const files = n.out.split('\0').filter(Boolean);
  const ns = git(base.concat(['--numstat', '-z']));
  const per = new Map();
  let add = 0, del = 0;
  for (const ent of (ns.ok ? ns.out.split('\0').filter(Boolean) : [])) {
    const p = ent.split('\t');
    if (p.length < 3) continue;
    const a = p[0] === '-' ? 0 : Number(p[0]) || 0;
    const d = p[1] === '-' ? 0 : Number(p[1]) || 0;
    add += a; del += d;
    per.set(norm(p.slice(2).join('\t')), a + d);
  }
  return { files: files, add: add, del: del, lines: add + del, per: per };
}

const staged = statOf('staged');
if (!staged) {
  console.error('提交闸门：不在 git 仓里，或 git 不可用 —— 本次不拦');
  process.exit(0);
}
if (!staged.files.length) {
  if (asJson) console.log(JSON.stringify({ ok: true, files: 0, lines: 0, mixed: [], reasons: [], warnings: [] }, null, 2));
  else console.log('提交闸门：暂存区是空的，没什么可提交。');
  process.exit(0);
}

const unstaged = statOf('unstaged') || { files: [], per: new Map() };
const mixed = [];
for (const f of staged.files) {
  const k = norm(f);
  if (unstaged.per.has(k)) mixed.push({ file: f, lines: unstaged.per.get(k) });
}
// 只看行数：未暂存文件里没有 numstat 的（二进制 / 纯新增）也给一条
for (const f of unstaged.files) {
  const k = norm(f);
  if (staged.per.has(k) && !mixed.some((m) => norm(m.file) === k)) mixed.push({ file: f, lines: 0 });
}

const reasons = [];
if (staged.files.length > CAP_FILES) reasons.push('文件数 ' + staged.files.length + ' 个，超过硬上限 ' + CAP_FILES);
if (staged.lines > CAP_LINES) reasons.push('改动 ' + staged.lines + ' 行，超过硬上限 ' + CAP_LINES);
if (strict && mixed.length) reasons.push('有 ' + mixed.length + ' 个文件同时存在未暂存改动（--strict）');
const ok = reasons.length === 0;

if (asJson) {
  console.log(JSON.stringify({
    ok: ok,
    files: staged.files.length,
    lines: staged.lines,
    capFiles: CAP_FILES,
    capLines: CAP_LINES,
    mixed: mixed,
    reasons: reasons,
    warnings: mixed.length && !strict ? ['这些文件还有未暂存改动，确认暂存的是你自己的 hunk'] : []
  }, null, 2));
  process.exit(ok ? 0 : 1);
}

console.log('提交闸门 · 暂存区');
console.log('  文件 ' + staged.files.length + ' 个（上限 ' + CAP_FILES + '）· 改动 ' + staged.lines + ' 行（上限 ' + CAP_LINES + '）');
if (mixed.length) {
  console.log('  ⚠ 这些文件同时还有未暂存的改动（多半是另一个会话在写）：');
  for (const m of mixed) console.log('    - ' + m.file + '（未暂存 ' + (m.lines || '若干') + ' 行）');
  console.log('    → 只提交你自己的 hunk；整文件提交前先确认那些改动不是别人的。');
}
if (ok) {
  console.log('结论：✓ 放行');
  process.exit(0);
}
console.log('结论：✗ 拦下 —— ' + reasons.join('；'));
console.log('  拆分提交，或确认无误后 git commit --no-verify（要写清为什么）。');
process.exit(1);
