#!/usr/bin/env node
// pick-hunk.mjs —— 从「混改文件」里只挑自己的改动进暂存区（2026-12-01）
//
// 用法（路径都相对仓库根；正斜杠反斜杠都行）：
//   node 12-源码照搬\工具\pick-hunk.mjs 看 --文件 12-源码照搬/外壳/main.js
//   node 12-源码照搬\工具\pick-hunk.mjs 挑 --文件 <路径> --留 2,5            # 只打印，不写索引
//   node 12-源码照搬\工具\pick-hunk.mjs 挑 --文件 <路径> --留 2,5 --暂存      # 写进暂存区
//   node 12-源码照搬\工具\pick-hunk.mjs 挑 --文件 <路径> --丢 1,3 --暂存      # 反选
//   node 12-源码照搬\工具\pick-hunk.mjs 清 --文件 <路径>                      # 撤掉该文件已暂存的改动
//
// 为什么不用 git add -p：那是交互式、一次一个文件，没法在脚本里批量；也不方便先看清每块再决定。
// 铁律：只往索引里写你点的块，绝不整文件 add —— 历史上 add -A 夹带过 27 个无关文件。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));   // 12-源码照搬\工具
const ROOT = path.resolve(HERE, '..', '..');

const argv = process.argv.slice(2);
const cmd = argv[0] || '帮';
const flag = (name, def = '') => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const has = (name) => argv.includes('--' + name);

function git(args, input) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', input: input });
  return { ok: r.status === 0, out: String(r.stdout || ''), err: String(r.stderr || '') };
}

const USAGE = [
  '摘 hunk 提交 —— 混改文件里只挑自己的改动进暂存区',
  '',
  '  node 12-源码照搬\\工具\\pick-hunk.mjs 看 --文件 <路径>',
  '  node 12-源码照搬\\工具\\pick-hunk.mjs 挑 --文件 <路径> --留 2,5 [--暂存]',
  '  node 12-源码照搬\\工具\\pick-hunk.mjs 挑 --文件 <路径> --丢 1,3 [--暂存]',
  '  node 12-源码照搬\\工具\\pick-hunk.mjs 清 --文件 <路径>',
  '',
  '说明：',
  '  · 挑 = 从工作区未暂存的改动里按块筛，默认只打印；加 --暂存 才写进索引。',
  '  · 该文件已经有暂存改动时会拒绝（先 清 再挑），避免两次补丁叠在一起。',
  '  · 只认文本补丁；二进制文件不走这条路。',
].join('\n');

const rel = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');
const file = rel(flag('文件'));

function needFile() {
  if (!file) { console.error('缺 --文件 <路径>（相对仓库根）'); process.exit(2); }
  if (!fs.existsSync(path.join(ROOT, file))) { console.error('文件不存在：' + file); process.exit(2); }
}

// 1. 解析未暂存改动：头部 + 每块 @@ 段
function parseDiff(text) {
  const lines = text.split('\n');
  const firstHunk = lines.findIndex((l) => l.startsWith('@@'));
  if (firstHunk < 0) return { header: lines, hunks: [] };
  const header = lines.slice(0, firstHunk);
  const hunks = [];
  let cur = null;
  for (let i = firstHunk; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('@@')) {
      if (cur) hunks.push(cur);
      cur = { head: l, body: [] };
    } else if (cur) {
      cur.body.push(l);
    }
  }
  if (cur) hunks.push(cur);
  // 去掉文件末尾由 split 造成的空串
  for (const h of hunks) if (h.body.length && h.body[h.body.length - 1] === '') h.body.pop();
  return { header: header, hunks: hunks };
}

function summarize(h) {
  let add = 0, del = 0;
  const preview = [];
  for (const l of h.body) {
    if (l.startsWith('+')) { add++; if (preview.length < 1) preview.push(l.slice(1).trim()); }
    else if (l.startsWith('-')) { del++; if (preview.length < 1) preview.push(l.slice(1).trim()); }
  }
  const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(h.head) || [];
  const at = m[3] ? '新第 ' + m[3] + ' 行' : '';
  const tail = (preview[0] || '').slice(0, 80);
  return '+' + add + ' / -' + del + '  ' + at + (tail ? '  ' + tail : '');
}

function loadDiff() {
  const ctx = String(flag('上下文', '3'));   // --上下文 0：不许带上下文，块切得更细（两块被上下文并在一起时用）
  const r = git(['diff', '-U' + ctx, '--no-color', '--', file]);
  if (!r.ok) { console.error('git diff 失败：' + r.err.trim()); process.exit(1); }
  if (/^GIT binary patch$/m.test(r.out)) { console.error('这是二进制改动，摘 hunk 不适用：' + file); process.exit(2); }
  if (!r.out.trim()) { console.error('该文件没有未暂存的改动：' + file); process.exit(0); }
  return { text: r.out, ctx: ctx };
}

function stagedFiles() {
  const r = git(['diff', '--cached', '--name-only', '-z']);
  return r.ok ? r.out.split('\0').filter(Boolean).map(rel) : [];
}

// 2. 看
if (cmd === '看' || cmd === 'list') {
  needFile();
  const ld = loadDiff();
  const d = parseDiff(ld.text);
  console.log('文件：' + file + '  ·  ' + d.hunks.length + ' 块未暂存改动（上下文 ' + ld.ctx + ' 行）');
  d.hunks.forEach((h, i) => console.log('  [' + (i + 1) + '] ' + h.head + '   ' + summarize(h)));
  const detail = Number(flag('详情'));
  if (detail >= 1 && detail <= d.hunks.length) {
    console.log('');
    console.log('—— 第 ' + detail + ' 块全文 ——');
    console.log([d.hunks[detail - 1].head].concat(d.hunks[detail - 1].body).join('\n'));
  }
  console.log('');
  console.log('只挑自己那几块：node 12-源码照搬\\工具\\pick-hunk.mjs 挑 --文件 ' + file + ' --留 1,3 --暂存');
  console.log('某块里混进了别人的行：加 --上下文 0 再 看 一次，块会切得更细。');
  process.exit(0);
}

// 3. 挑 / 丢
if (cmd === '挑' || cmd === 'pick') {
  needFile();
  if (stagedFiles().includes(file)) {
    console.error('该文件已经有暂存改动，先把它们撤掉再挑：');
    console.error('  node 12-源码照搬\\工具\\pick-hunk.mjs 清 --文件 ' + file);
    process.exit(2);
  }
  const ld = loadDiff();
  const d = parseDiff(ld.text);
  const n = d.hunks.length;
  const parseIdx = (s) => s.split(',').map((x) => Number(String(x).trim())).filter((x) => x >= 1 && x <= n);
  let keep;
  if (flag('留')) keep = parseIdx(flag('留'));
  else if (flag('丢')) { const drop = parseIdx(flag('丢')); keep = Array.from({ length: n }, (_, i) => i + 1).filter((i) => !drop.includes(i)); }
  else { console.error('要么 --留 1,3，要么 --丢 2'); process.exit(2); }
  if (!keep.length) { console.error('没选中任何一块（块数 ' + n + '）'); process.exit(2); }

  const patch = d.header.concat(...keep.map((i) => [d.hunks[i - 1].head].concat(d.hunks[i - 1].body)))
    .join('\n') + '\n';
  console.log('将保留 ' + keep.length + '/' + n + ' 块：' + keep.join(', '));
  const out = flag('输出');
  if (out) { fs.writeFileSync(path.resolve(ROOT, out), patch, 'utf8'); console.log('✓ 补丁已写到：' + rel(out)); }
  if (!has('暂存')) {
    console.log('（只看不写。确认无误后加 --暂存 写进索引）');
    process.exit(0);
  }
  // 4. 写索引：--recount 让 git 自己重算行号，--cached 只动索引不动工作区
  const apArgs = ['apply', '--cached', '--recount', '--whitespace=nowarn'];
  if (ld.ctx === '0') apArgs.push('--unidiff-zero');
  const ap = git(apArgs.concat(['-']), patch);
  if (!ap.ok) { console.error('✗ git apply 失败：' + (ap.err || ap.out).trim()); process.exit(1); }
  const st = git(['diff', '--cached', '--stat', '--', file]);
  console.log('✓ 已写进暂存区');
  console.log(st.out.trim());
  const left = n - keep.length;
  if (left) console.log('工作区还剩 ' + left + ' 块没暂存（别人的，别动）。');
  process.exit(0);
}

// 5. 清：撤掉该文件已暂存的改动（不动工作区）
if (cmd === '清' || cmd === 'reset') {
  needFile();
  const r = git(['restore', '--staged', '--', file]);
  if (!r.ok) { console.error('✗ 撤销失败：' + r.err.trim()); process.exit(1); }
  console.log('✓ 已撤掉暂存区里的：' + file + '（工作区改动原样保留）');
  process.exit(0);
}

console.log(USAGE);
process.exit(cmd === '帮' || cmd === 'help' ? 0 : 2);
