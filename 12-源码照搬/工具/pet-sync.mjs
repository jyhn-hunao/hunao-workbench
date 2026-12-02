// @功能台 {"name":"pet-sync","group":"桌宠","freq":"低","plain":"把 dsh-pet fork 仓的某个 ref 同步到工作台的运行目录：导出源码、带上构建产物与依赖；升级或改完身体代码后跑一次","why":"dsh-pet 是外部源码，手工拷贝容易漏文件、把定制改动冲掉；fork 仓 + 一条同步命令才可回滚、可复现","label":"同步桌宠源码"}
// dsh-pet fork 同步（2026-12-02）
//
// 干什么：从仓外 fork 仓（默认 D:\codeData\myself\dsh-pet-fork）导出一个 ref 的源码，
//   覆盖到工作台的运行目录（12-源码照搬\桌宠\dsh-pet），并可选同步 lib 构建产物与 node_modules。
// 为什么：dsh-pet 是外部源码，升级不能靠手工拷；fork 仓保留上游历史 + 工作台定制提交，随时可回滚。
// 边界：只写运行目录，不碰引擎数据（standalone-runtime.json 在引擎侧）；--clean 会删目标里除 node_modules 外的条目。
// 用法：
//   node 12-源码照搬\工具\pet-sync.mjs                 # 同步源码 + lib
//   node 12-源码照搬\工具\pet-sync.mjs --clean --deps  # 连 node_modules 一起，先清空目标
//   node 12-源码照搬\工具\pet-sync.mjs --dry           # 只看会动哪些目录

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const DEFAULT_TARGET = path.join(REPO, '12-源码照搬', '桌宠', 'dsh-pet');
const KEEP = new Set(['node_modules', '.git']);

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const flag = (name) => args.includes('--' + name);

const FORK = path.resolve(opt('fork', 'D:\\codeData\\myself\\dsh-pet-fork'));
const REF = opt('ref', 'workbench');
const TARGET = path.resolve(opt('target', DEFAULT_TARGET));
const DRY = flag('dry');

function git(...a) {
  return execFileSync('git', ['-C', FORK, ...a], { encoding: 'utf8' }).trim();
}

// 1. 校验
if (!fs.existsSync(path.join(FORK, '.git'))) {
  console.error('✗ fork 仓不存在：' + FORK);
  process.exit(1);
}
const head = git('rev-parse', '--short', REF);
console.log('fork  ' + FORK);
console.log('ref   ' + REF + ' → ' + head);
console.log('target' + ' ' + TARGET);
if (DRY) console.log('（--dry：只列步骤，不写盘）');

// 2. 导出 ref 到临时 worktree（git 自己写文件，中文名不会乱码）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pet-sync-'));
git('worktree', 'add', '--detach', tmp, REF);

// 3. 清空目标（保留 node_modules），避免上游删掉的文件残留
if (!DRY) {
  fs.mkdirSync(TARGET, { recursive: true });
  if (flag('clean')) {
    for (const name of fs.readdirSync(TARGET)) {
      if (KEEP.has(name)) continue;
      fs.rmSync(path.join(TARGET, name), { recursive: true, force: true });
    }
    console.log('已清空目标（保留 node_modules）');
  }
}

// 4. 逐文件复制（不用 fs.cpSync：Node 24 + Windows 递归复制会崩）
let copied = 0;
function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    if (KEEP.has(name)) continue;
    const s = path.join(src, name);
    const d = path.join(dst, name);
    const st = fs.statSync(s);
    if (st.isDirectory()) copyTree(s, d);
    else {
      if (!DRY) {
        fs.mkdirSync(path.dirname(d), { recursive: true });
        fs.copyFileSync(s, d);
      }
      copied++;
    }
  }
}
copyTree(tmp, TARGET);

// 5. lib 是构建产物，不在 ref 里；从 fork 工作区带过去
const libSrc = path.join(FORK, 'lib');
if (fs.existsSync(libSrc)) {
  copyTree(libSrc, path.join(TARGET, 'lib'));
  console.log('已带上 lib 构建产物');
} else {
  console.log('⚠ fork 里没有 lib，先在 fork 里跑 pnpm run build');
}

// 6. 依赖：pnpm 的 node_modules 直接镜像（同盘硬链接，快）
if (flag('deps')) {
  const nm = path.join(FORK, 'node_modules');
  if (fs.existsSync(nm)) {
    copyTree(nm, path.join(TARGET, 'node_modules'));
    console.log('已同步 node_modules');
  } else {
    console.log('⚠ fork 里没有 node_modules，先跑 pnpm install');
  }
}

// 7. 收尾
git('worktree', 'remove', '--force', tmp);
console.log((DRY ? '（dry）将复制 ' : '完成，复制 ') + copied + ' 个文件');
console.log('下一步：重启整壳加载新身体（壳会按 standalone-runtime.json 重新拉起 dsh-pet），然后跑 node 12-源码照搬\\工具\\pet-capability-audit.mjs');
