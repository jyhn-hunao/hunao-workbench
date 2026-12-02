#!/usr/bin/env node
// @功能台 {"name":"数据库自检","group":"发布与检查","freq":"改数据层后","plain":"内存 fsx 跑一遍数据层：自证能拦、原子写不残留、坏 JSON 不静默","why":"数据层管着切项目/台账三份文件的写盘；它自己坏了，下面的自检全会假绿","label":"数据库自检"}
// database-selfcheck.mjs —— 数据层的行为契约（V1 迭代 M2 · 2026-11-27）
//
// 为什么不塞进 项目切换自检：那 48 项验的是「切项目业务语义」，这 9 项验的是「数据层本身」
//   （自证拦不拦得住、原子写有没有残留、坏 JSON 会不会静默返回空对象）。
//   分开跑：数据层坏了一眼能看出来是哪一层，不必从业务断言里倒推。
//
// 用内存 fsx，不碰真磁盘；带 rename/unlink 的那组验原子写。

import { createRequire } from 'node:module';

// database.js 是外壳的 CJS 模块；ESM 侧统一走 createRequire（不依赖 cjs-module-lexer 的命名导出推断）
const require = createRequire(import.meta.url);
const { createDatabase, recoverDir } = require('../database.js');

let pass = 0, fail = 0;
const ok = (s) => { pass++; console.log('  ✓ ' + s); };
const bad = (s) => { fail++; console.log('  ✗ ' + s); };
const is = (cond, good, err) => { if (cond) ok(good); else bad(err); };

// 1) 内存 fsx：文件表 + 写入日志；带原子写能力的版本
function memFsx(opts) {
  const files = new Map();
  const log = [];
  const fx = {
    files: files, log: log,
    readText: (p) => (files.has(p) ? files.get(p) : null),
    writeText: (p, t) => { files.set(p, t); log.push('write:' + p); },
    exists: (p) => files.has(p)
  };
  if (opts && opts.atomic) {
    fx.rename = (a, b) => { if (!files.has(a)) throw new Error('rename 源不存在：' + a); files.set(b, files.get(a)); files.delete(a); log.push('rename:' + a + '->' + b); };
    fx.unlink = (p) => { files.delete(p); log.push('unlink:' + p); };
  }
  // readDir：只列一层（恢复逻辑不递归）
  fx.readDir = (dir) => {
    const pre = String(dir).replace(/[\\/]+$/, '') + '/';
    return [...files.keys()]
      .filter((k) => k.indexOf(pre) === 0)
      .map((k) => k.slice(pre.length))
      .filter((n) => n && n.indexOf('/') < 0);
  };
  return fx;
}

console.log('数据库自检 · 数据层（' + new Date().toISOString().slice(0, 10) + '）\n');
console.log('[1] 读：读不到给 null，格式坏要抛');

const fx1 = memFsx();
const db1 = createDatabase({ fsx: fx1, onWarn: () => { } });
is(db1.readJson('/nope.json') === null, '文件不在 → null（不是抛、也不是 {}）', '文件不在时没返回 null');
fx1.files.set('/bad.json', '{ "a": 1, }');
let threw = '';
try { db1.readJson('/bad.json'); } catch (e) { threw = String(e && e.message); }
is(/JSON 解析失败/.test(threw) && /bad\.json/.test(threw), '坏 JSON → 抛出且带文件名（' + threw.slice(0, 40) + '…）', '坏 JSON 静默通过了');

console.log('\n[2] 自证：JSON 只许动声明过的字段');

const scene0 = JSON.stringify({
  id: 'x', panels: [
    { id: 'cd-ai', type: 'harness', sessionId: 'session-MAIN', sessionTitle: '主会话', pinTarget: ['mlw', '程序开发'] },
    { id: 'cd-git', type: 'git', repo: 'D:\\old' }
  ]
}, null, 1);
fx1.files.set('/scene.json', scene0);
const goodText = scene0.replace('"mlw"', '"beta"').replace('D:\\\\old', 'D:\\\\new');
is(db1.check('/scene.json', goodText, { allowFields: ['pinTarget', 'repo'] }).ok,
  '只动 pinTarget + repo → 放行', '只动了声明字段却被拦');

const evil = scene0.replace('session-MAIN', 'session-OTHER');
const evilCk = db1.check('/scene.json', evil, { allowFields: ['pinTarget', 'repo'] });
is(!evilCk.ok && /自证失败/.test(evilCk.err),
  '偷动 sessionId → 拦下（' + (evilCk.err || '').slice(0, 34) + '…）', '偷动 sessionId 竟然放行了');

const illegal = '{ "panels": [ ';
is(!db1.check('/scene.json', illegal, { allowFields: ['pinTarget'] }).ok, '改写后不是合法 JSON → 拦下', '非法 JSON 放行了');

console.log('\n[3] 自证：markdown 只许动几行');

const md = ['# 卡', '', '| 项 | 值 |', '|---|---|', '| 当前项目（pinTarget 首项） | `mlw`（只改这一行） |', '| 会话 id | `session-MAIN` |', '尾巴'].join('\r\n');
fx1.files.set('/card.md', md);
const md1 = md.replace('`mlw`', '`beta`');
is(db1.check('/card.md', md1, { maxChangedLines: 2 }).ok, '改 1 行（上限 2）→ 放行', '改 1 行被拦');
const md3 = md.replace('`mlw`', '`beta`').replace('`session-MAIN`', '`session-X`').replace('# 卡', '# 卡改');
const md3ck = db1.check('/card.md', md3, { maxChangedLines: 2 });
is(!md3ck.ok && /改了 3 行/.test(md3ck.err), '改 3 行（上限 2）→ 拦下', '超行没拦住');
const mdEol = md.replace(/\r\n/g, '\n');
is(db1.check('/card.md', mdEol, { maxChangedLines: 1 }).ok, '只把 CRLF 换成 LF 不算改内容（行尾差异免疫）', '换行差异被当成改动');

console.log('\n[4] 写：空内容拒、自动备份、原子写不残留');

is(!db1.write('/card.md', '   \n', {}).ok, '空内容 → 拒绝写入（防误删整文件）', '空内容被写进去了');

const fx2 = memFsx({ atomic: true });
const db2 = createDatabase({ fsx: fx2, onWarn: () => { } });
fx2.files.set('/s.json', scene0);
const w = db2.write('/s.json', goodText, { allowFields: ['pinTarget', 'repo'] });
is(w.ok && w.atomic, '写成功且走原子路径', '原子写没走成');
is(fx2.files.get('/s.json') === goodText, '落盘内容 = 新文本', '落盘内容不对');
is(!!fx2.files.get('/s.json.bak') && fx2.files.get('/s.json.bak') === scene0, '自动留 .bak 且是旧内容', '没留备份或备份内容不对');
is(!fx2.files.has('/s.json.tmp-write'), '临时文件已清掉（无 .tmp-write 残留）', '.tmp-write 残留了');

const fx3 = memFsx();   // 不给 rename
let warned = '';
const db3 = createDatabase({ fsx: fx3, onWarn: (m) => { warned = m; } });
fx3.files.set('/s.json', scene0);
const w3 = db3.write('/s.json', goodText, { allowFields: ['pinTarget', 'repo'] });
is(w3.ok && !w3.atomic && /非原子写/.test(warned), '没有 rename 时退化为直写并明确告警（不静默）', '退化时没有告警');

// 5) 崩溃恢复（2026-12-02 · P2-1）：write 在 unlink 之后、rename 之前崩掉会留下 .tmp-write
//    且目标没了。恢复要按「谁更新」判：tmp 比 bak 新；目标在就别动 bak（那是唯一历史）。
console.log('\n[5] 崩溃恢复：.tmp-write 优先、.bak 兜底、目标在就不碰');

const fr = memFsx({ atomic: true });
fr.files.set('/d/a.json.tmp-write', 'NEW');            // 目标不在：崩在 unlink 之后
fr.files.set('/d/b.json', 'CUR');
fr.files.set('/d/b.json.tmp-write', 'NEW-B');          // 目标在：写已落地，tmp 是垃圾
fr.files.set('/d/c.json.bak', 'OLD-C');                // 目标不在，只剩 bak
fr.files.set('/d/e.json', 'CUR-E');
fr.files.set('/d/e.json.bak', 'OLD-E');                // 目标在：bak 不碰

const rc = recoverDir(fr, '/d', () => { });
is(fr.files.get('/d/a.json') === 'NEW' && !fr.files.has('/d/a.json.tmp-write'), '目标不在 → 用 .tmp-write 恢复（tmp 是完整新内容）', 'tmp 没恢复成目标');
is(fr.files.get('/d/b.json') === 'CUR' && !fr.files.has('/d/b.json.tmp-write'), '目标在 → 删 .tmp-write，不覆盖已落地内容', '目标被 tmp 覆盖了或 tmp 没删');
is(fr.files.get('/d/c.json') === 'OLD-C' && fr.files.has('/d/c.json.bak'), '.bak 兜底恢复且备份本身留着', 'bak 没兜底或把 bak 删了');
is(fr.files.get('/d/e.json') === 'CUR-E' && fr.files.get('/d/e.json.bak') === 'OLD-E', '目标在 → .bak 一个字节不动', '目标在时 bak 被改了');
is(rc.restored.length === 2 && rc.dropped.length === 1 && rc.failed.length === 0, '计数对：恢复 2 · 丢弃 1 · 失败 0', '恢复计数不对：' + JSON.stringify(rc));

const fe = memFsx({ atomic: true });
fe.rename = () => { throw new Error('磁盘只读'); };
fe.files.set('/d/x.json.tmp-write', 'NEW');
const rc2 = recoverDir(fe, '/d', () => { });
is(rc2.failed.length === 1 && fe.files.has('/d/x.json.tmp-write'), '恢复失败不丢数据：tmp 留着并记 failed', '失败时把 tmp 弄丢了');

console.log('\n结果：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);
