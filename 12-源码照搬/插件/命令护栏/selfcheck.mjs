#!/usr/bin/env node
// selfcheck.mjs —— 命令护栏能不能按预期拦（不启动引擎、不看窗口）
//
// 为什么要它：拦截规则写错会把正常活拦掉，比放过更贵。
// 这个脚本把「该拦的」与「绝不该误伤的」各跑一遍，红绿当场可见。
//
// 用法：node 12-源码照搬\插件\命令护栏\selfcheck.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classify, decide } from './rules.js';
import { apply } from './index.js';

let pass = 0;
const fails = [];
const ok = (name, cond, got) => { if (cond) pass++; else fails.push(name + (got === undefined ? '' : '  ← ' + JSON.stringify(got))); };

const R = (cmd) => decide(classify('pwsh', { command: cmd }));
const blocked = (cmd) => { const h = R(cmd); return h && h.rule; };

// ---------- 1. 该拦的 ----------
{
  ok('format c: 被拦', blocked('format c: /q') === 'disk-format', blocked('format c: /q'));
  ok('diskpart 被拦', blocked('diskpart /s wipe.txt') === 'disk-format');
  ok('Clear-Disk 被拦', blocked('Clear-Disk -Number 1 -RemoveData') === 'disk-format');
  ok('cipher /w 被拦', blocked('cipher /w:c') === 'wipe-free-space');
  ok('递归删 C:\\Windows 被拦', blocked('Remove-Item -Recurse -Force C:\\Windows') === 'delete-system-path');
  ok('rm -rf 盘符根被拦', blocked('rm -rf C:\\') === 'delete-system-path');
  ok('del /s 用户主目录被拦', blocked('del /s /q C:\\Users\\23104') === 'delete-system-path');
  ok('rm -rf / 被拦', blocked('rm -rf /') === 'posix-root-wipe');
  ok('git push --force 被拦', blocked('git push --force origin main') === 'git-force-push');
  ok('git push -f 被拦', blocked('git push -f origin main') === 'git-force-push');
  ok('git clean -fdx 被拦', blocked('git clean -fdx') === 'git-clean-all');
  ok('shutdown 被拦', blocked('shutdown /s /t 0') === 'power-off');
  ok('bcdedit /set 被拦', blocked('bcdedit /set {default} safeboot minimal') === 'boot-config');
  ok('reg delete HKLM 被拦', blocked('reg delete HKLM\\SOFTWARE\\Foo /f') === 'registry-system');
  ok('net user 删除被拦', blocked('net user test /delete') === 'account-change');
  ok('加入管理员组被拦', blocked('net localgroup administrators badguy /add') === 'account-change');
  ok('拒绝原因说清为什么', /不可逆|找不回来|毁掉|整机|打断/.test((R('format c:') || {}).reason || ''));
}

// ---------- 2. 绝不能误伤的 ----------
{
  ok('git push 正常推送放行', R('git push origin main') === null);
  ok('git push --force-with-lease 也拦（就是强推）', blocked('git push --force-with-lease origin main') === 'git-force-push');
  ok('删构建目录放行', R('rm -rf ./dist') === null);
  ok('Remove-Item 项目子目录放行', R('Remove-Item -Recurse -Force D:\\codeData\\myself\\luanyujia-workbench\\12-源码照搬\\外壳\\tmp') === null);
  ok('bcdedit 只读查询放行', R('bcdedit /enum') === null);
  ok('普通 node 命令放行', R('node 12-源码照搬\\外壳\\scripts\\test.mjs') === null);
  ok('git status 放行', R('git status --short') === null);
  ok('read / grep 不参与', classify('read', { file_path: 'x' }) === null && classify('grep', { pattern: 'x' }) === null);
  ok('git clean -n 预演放行', R('git clean -nd') === null, blocked('git clean -nd'));
  ok('net user 查看放行', R('net user') === null);
}

// ---------- 3. 影子模式：只记不拦 ----------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdguard-'));
  const logFile = path.join(tmp, 'guard.jsonl');
  const handlers = {};
  const ctx = { on: (ev, fn) => { handlers[ev] = fn; } };
  apply(ctx, { mode: 'shadow', logFile });
  const next = async () => ({ kind: 'allow' });
  const agent = { sessionId: 's-1' };
  const r1 = await handlers['tools/pre-execute']({ name: 'pwsh', arguments: { command: 'format c:' }, agent }, next);
  ok('影子：危险命令照常放行', r1 && r1.kind === 'allow', r1);
  const rows = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/);
  ok('影子：命中记了日志', rows.length === 1 && JSON.parse(rows[0]).rule === 'disk-format');
  const r2 = await handlers['tools/pre-execute']({ name: 'pwsh', arguments: { command: 'node test.mjs' }, agent }, next);
  ok('影子：安全命令不记', r2.kind === 'allow' && fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).length === 1);
}

// ---------- 4. 执行模式：真拦 ----------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdguard-'));
  const handlers = {};
  const ctx = { on: (ev, fn) => { handlers[ev] = fn; } };
  apply(ctx, { mode: 'enforce', logFile: path.join(tmp, 'guard.jsonl') });
  const next = async () => ({ kind: 'allow' });
  const agent = { sessionId: 's-1' };
  const r1 = await handlers['tools/pre-execute']({ name: 'pwsh', arguments: { command: 'Remove-Item -Recurse -Force C:\\Windows' }, agent }, next);
  ok('执行：危险命令返回 deny', r1 && r1.kind === 'deny' && /命令护栏/.test(r1.reason), r1);
  const r2 = await handlers['tools/pre-execute']({ name: 'pwsh', arguments: { command: 'git status' }, agent }, next);
  ok('执行：安全命令放行', r2 && r2.kind === 'allow');
  const r3 = await handlers['tools/pre-execute']({ name: 'read', arguments: { file_path: 'x' }, agent }, next);
  ok('执行：非 shell 工具不碰', r3 && r3.kind === 'allow');
}

console.log('命令护栏自检：' + pass + ' 过 / ' + fails.length + ' 败');
if (fails.length) {
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log('  ✓ 17 条必拦 + 10 条不得误伤 + 影子/执行两种模式全部符合预期');
