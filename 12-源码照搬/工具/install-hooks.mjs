#!/usr/bin/env node
// @功能台 {"name":"安装门禁","group":"发布与检查","freq":"一次","plain":"把 pre-commit / pre-push 门禁挂进本仓（写 node 路径 + 设 core.hooksPath）","why":"8 个自检靠人记得手动跑就等于没检查；挂上后提交查暂存区、push 前自动跑四道最容易被静默改坏的","label":"安装门禁"}
// install-hooks.mjs —— 把 .githooks 下的钩子挂进本仓（V1 迭代 M1）
//
// 为什么：本仓自检脚本的质量不低，但全靠记忆排着手动跑；没跑就等于没检查。
//   提交前：查暂存区（文件数 / 行数上限 + 同文件混入告警）；
//   push 前：四道最便宜、且「改坏不会报错」的检查（静态测试 / 切项目自检 / 未定义检查 / 启动冒烟打包判定），
//   全量自检留给 发布前检查 与 CI，不塞进每次 push。
//
// 为什么 node 路径要单独存：本机 node 由 nvm 管、不在系统 PATH，git hook 的 sh 里 `node` 找不到。
//   把当前 process.execPath 写进 .git\workbench-node.txt（不进仓库、不跟机器走），hook 读它。
//
// 用法：
//   node 12-源码照搬\工具\install-hooks.mjs --check   只读：钩子在不在 / 挂没挂 / node 记没记
//   node 12-源码照搬\工具\install-hooks.mjs --apply   挂上：写 node 路径 + git config core.hooksPath .githooks

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));   // 12-源码照搬\工具
const ROOT = path.resolve(HERE, '..', '..');                 // 仓根
const HOOK_SRC = path.join(ROOT, '.githooks', 'pre-push');
const HOOK_PRE_COMMIT = path.join(ROOT, '.githooks', 'pre-commit');

const argv = process.argv.slice(2);
const apply = argv.includes('--apply');
const check = argv.includes('--check') || !apply;

const ok = (s) => console.log('  ✓ ' + s);
const bad = (s) => console.log('  ✗ ' + s);
const info = (s) => console.log('  • ' + s);

// 1) git 目录（仓根下的 .git 可能是文件，所以问 git 最准）
function gitDir() {
  const r = spawnSync('git', ['rev-parse', '--git-dir'], { cwd: ROOT, encoding: 'utf8' });
  const out = String(r.stdout || '').trim();
  return out ? path.resolve(ROOT, out) : '';
}

function gitRun(args) {
  return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

// 2) 现状体检：返回 { hookFiles, hooksPath, nodeFile, nodePath }
function inspect() {
  const gd = gitDir();
  const cfg = gitRun(['config', '--get', 'core.hooksPath']);
  return {
    gitDir: gd,
    hookSrc: HOOK_SRC,
    hasHookSrc: fs.existsSync(HOOK_SRC),
    hasPreCommit: fs.existsSync(HOOK_PRE_COMMIT),
    hooksPath: String(cfg.stdout || '').trim(),
    nodeFile: gd ? path.join(gd, 'workbench-node.txt') : '',
    nodePath: gd && fs.existsSync(path.join(gd, 'workbench-node.txt'))
      ? fs.readFileSync(path.join(gd, 'workbench-node.txt'), 'utf8').trim()
      : ''
  };
}

const s = inspect();
let badCount = 0;
const need = (cond, good, err) => { if (cond) ok(good); else { bad(err); badCount++; } };

console.log('门禁现状（' + ROOT + '）');
need(!!s.gitDir, 'git 目录：' + s.gitDir, '不在 git 仓里（找不到 .git）');
need(s.hasHookSrc, '钩子脚本在：.githooks\\pre-push', '缺 .githooks\\pre-push（仓库文件丢了）');
need(s.hasPreCommit, '钩子脚本在：.githooks\\pre-commit（提交前查暂存区）', '缺 .githooks\\pre-commit（仓库文件丢了）');
need(!!s.nodePath, 'node 路径已记录：' + (s.nodePath || '（空）'), '没记录 node 路径（hook 里找不到 node）');
need(s.nodePath && fs.existsSync(s.nodePath), '记录的 node 真的存在', '记录的 node 路径已失效：' + s.nodePath);
need(s.hooksPath === '.githooks', 'core.hooksPath = .githooks', 'core.hooksPath 现在是「' + (s.hooksPath || '（未设置，走默认 .git/hooks）') + '」');

if (check && !apply) {
  console.log('');
  if (badCount) {
    console.log('结论：还没挂好（' + badCount + ' 项）。跑 --apply 一次装好。');
    process.exit(1);
  }
  console.log('结论：门禁已挂好：提交前查暂存区（文件数 / 行数 / 同文件混入），push 前跑四道。');
  process.exit(0);
}

// 3) 装：写 node 路径 → 设 hooksPath → 读回自证
if (apply) {
  if (!s.gitDir) { console.error('✗ 不在 git 仓里，先 cd 到仓根'); process.exit(1); }
  if (!s.hasHookSrc) { console.error('✗ 缺 .githooks\\pre-push，没法装'); process.exit(1); }
  if (!s.hasPreCommit) { console.error('✗ 缺 .githooks\\pre-commit，没法装'); process.exit(1); }

  fs.writeFileSync(path.join(s.gitDir, 'workbench-node.txt'), process.execPath + '\n', 'utf8');
  console.log('✓ 写入 node 路径：' + path.join(s.gitDir, 'workbench-node.txt'));

  const sc = gitRun(['config', 'core.hooksPath', '.githooks']);
  if (sc.status !== 0) { console.error('✗ git config 失败：' + String(sc.stderr || '').trim()); process.exit(1); }
  console.log('✓ core.hooksPath = .githooks');

  // 读回自证：改完必须真的生效，不能只信写入成功
  const back = inspect();
  const good = back.hooksPath === '.githooks' && fs.existsSync(back.nodePath);
  if (!good) { console.error('✗ 装完读回对不上：hooksPath=' + back.hooksPath + ' node=' + back.nodePath); process.exit(1); }
  console.log('✓ 读回自证通过');
  console.log('');
  console.log('下一步：随便改坏一处再 git push，应当被拦下；确认后跑一次 node 12-源码照搬\\外壳\\scripts\\test.mjs 收尾。');
}
