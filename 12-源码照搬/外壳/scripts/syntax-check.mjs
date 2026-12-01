#!/usr/bin/env node
// syntax-check.mjs —— 批量语法解析（一个进程解析全部文件，替代「一个文件一次 node --check」）
//
// 为什么要换：`node --check` 只能一个文件一次，跑一遍外壳要起 180 多个 node 子进程；
//   2026-12-01 这台机器在内存压力下这些短命进程成批崩（VirtualAlloc failed / 0xC0000409），
//   崩一次就留下收不回的提交额度，最后把系统提交打满、git 都推不出去。
//   解析语法本来就不需要新进程：CJS 用 vm.Script，ESM 用 vm.SourceTextModule，都只解析不执行。
//
// 用法（由 test.mjs 调用，也可单独跑）：
//   echo '["D:/a/x.js","D:/a/y.mjs"]' | node --experimental-vm-modules syntax-check.mjs
// 输出：{"total":N,"bad":[{"file":"相对路径","msg":"...","line":"..."}]}
// 退出码：0 全部能解析 / 1 有文件解析不了 / 2 用法不对

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));   // 12-源码照搬\外壳\scripts
const REPO = path.resolve(HERE, '..', '..', '..');

let files = [];
try {
  files = JSON.parse(fs.readFileSync(0, 'utf8'));   // 从 stdin 读文件清单
} catch (e) {
  console.error('语法检查：stdin 不是合法 JSON 文件清单 —— ' + e.message);
  process.exit(2);
}
if (!Array.isArray(files)) {
  console.error('语法检查：清单必须是数组');
  process.exit(2);
}

const isModule = (f, src) => /\.mjs$/i.test(f) || /^\s*(?:import|export)\s/m.test(src);
const bad = [];

for (const f of files) {
  let src = '';
  try {
    src = fs.readFileSync(f, 'utf8');
  } catch (e) {
    bad.push({ file: rel(f), msg: '读不了：' + e.message, line: '' });
    continue;
  }
  // shebang 只有真跑时由 node 剥掉，解析器不认，这里先剥（保留换行，行号不变）
  const body = src.replace(/^#![^\r\n]*/, (m) => ' '.repeat(m.length));
  try {
    if (isModule(f, body)) {
      if (typeof vm.SourceTextModule !== 'function') {
        throw new Error('vm.SourceTextModule 不可用（要用 node --experimental-vm-modules 跑）');
      }
      // 只构造即解析：不 link、不 evaluate，所以 import 的目标不存在也没关系
      new vm.SourceTextModule(body, { identifier: f });
    } else {
      new vm.Script(body, { filename: f });
    }
  } catch (e) {
    const stack = String(e.stack || '');
    const base = path.basename(f);
    // 只采信指向这个文件的行号；ESM 的 SyntaxError 栈里没有模块位置，宁可不报也别报错位置
    const at = stack.split('\n').find((l) => /:\d+/.test(l) && l.includes(base)) || '';
    bad.push({ file: rel(f), msg: String(e.message || e), line: at.trim() });
  }
}

function rel(p) {
  return path.relative(REPO, p).replace(/\\/g, '/');
}

console.log(JSON.stringify({ total: files.length, bad: bad }));
process.exit(bad.length ? 1 : 0);
