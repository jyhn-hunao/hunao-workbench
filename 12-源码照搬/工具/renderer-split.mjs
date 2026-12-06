#!/usr/bin/env node
// @功能台 {"name":"渲染分区","group":"发布与检查","freq":"按需","plain":"按领域把 renderers.js 里的一组面板类型整块切到 renderers-<组>.js，并自动接好 index.html 加载、⟳ 热更新、测试合并扫描","why":"renderers.js 已 2.9 万行，按领域切出去（社交一组 / 行情一组 / 程序开发一组），一改只看一个文件，回滚也只回一个","label":"渲染分区"}
//
// 用法：
//   node 12-源码照搬\工具\renderer-split.mjs 列
//   node 12-源码照搬\工具\renderer-split.mjs 生清单
//   node 12-源码照搬\工具\renderer-split.mjs 拆 --types msgflow,chan,channels --as social --dry
//   node 12-源码照搬\工具\renderer-split.mjs 拆 --types msgflow,chan,channels --as social
//   node 12-源码照搬\工具\renderer-split.mjs 删 --types <type>            # 只删不搬（清死代码用）
//
// 为什么边界要落成清单（renderer\renderer-partitions.json）而不是每次现算：
//   这个文件里「注册行」不等于「块起点」——flow 的注册在 L3300，但它的数据与 helper 从 L2147 就开始了。
//   正则猜不出来「哪一行才是某块真正的开头」，只有人看得出来。所以工具只负责**执行**边界，
//   边界本身记在清单里；`生清单` 给出自动初算，人改例外项，拆的时候一行都不偏。
//
// 三条硬约束（不满足就拒绝切）：
//   ① 块内声明的顶层函数若被块外引用 = 共享 helper，先手工挪到 renderers.js 的共享区；
//   ② 切出来的文件不声明 `var renderers = {}`，只往上面挂（主文件才是对象所有者）；
//   ③ 顶层声明一律 function，不用 const/let —— ⟳ 带时间戳重复加载会重复声明报错。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.join(path.dirname(HERE), '外壳');
const RENDERER = path.join(SHELL, 'renderer');
const SRC = path.join(RENDERER, 'renderers.js');
const MANIFEST = path.join(RENDERER, 'renderer-partitions.json');
const INDEX = path.join(RENDERER, 'index.html');
const HOST = path.join(RENDERER, 'renderer.js');
const TEST = path.join(SHELL, 'scripts', 'test.mjs');

// 与 test.mjs 的 checkRenderers 用同一个形态，保证「工具认得的注册」和「测试认得的注册」不会分叉
const REG_LINE = /^renderers(?:\[['"]([^'"]+)['"]\]|\.([A-Za-z_$][\w$]*))\s*=\s*(?:function|\()/;

// 读写统一成「内部 LF、落盘 CRLF」：多行锚点若带 \r 就永远匹配不上（本仓文本是 CRLF）
const readText = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const writeText = (p, t) => fs.writeFileSync(p, t.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n'), 'utf8');

const srcLines = () => readText(SRC).split('\n');

// 1. 扫注册：返回 [{ type, line }]，按行号升序（同一 type 可能出现两次 = 后一份覆盖前一份）
function scanRegs(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(REG_LINE);
    if (m) out.push({ type: m[1] || m[2], line: i + 1 });
  }
  return out;
}

// 2. 自动初算块起点：优先「// ===== <type>：…」这种文件级 banner；没有才退回注册行。
//    结果写进清单后由人复核 —— 自动算只是草稿，不是真源。
function autoStarts(lines, regs) {
  const starts = {};
  for (const r of regs) {
    if (starts[r.type] != null) continue; // 同 type 两次时只记第一次（后一份是覆盖者）
    let banner = r.line;
    const esc = r.type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const banRe = new RegExp('^//\\s*=+\\s*' + esc + '(?=\\s|：|:|\\.|$)');
    for (let k = r.line - 2; k >= 0; k--) {
      if (banRe.test(lines[k])) { banner = k + 1; break; }
      if (!lines[k].trim().startsWith('//')) break; // 只穿过注释，遇到代码就停
    }
    starts[r.type] = banner;
  }
  return starts;
}

function loadManifest() {
  try {
    const o = JSON.parse(readText(MANIFEST));
    if (o && o.starts && typeof o.starts === 'object') return o;
  } catch (e) { /* 没有清单就走 生清单 */ }
  return null;
}

// 3. 按清单把起点排成块：end = 下一个起点前，再剥掉尾部注释与空行
function blocksOf(starts, lines, ends) {
  const list = Object.entries(starts)
    .map(([type, start]) => ({ type, start: Number(start) }))
    .sort((a, b) => a.start - b.start);
  return list.map((b, i) => {
    let end = (i + 1 < list.length ? list[i + 1].start : lines.length + 1) - 1;
    // 人工订正的块结束（清单 ends）：渲染器函数体结束得比下一个注册行早，
    //   中间那段是共享装配代码（标签栏 / 图标 / 装饰），不能跟着块一起切走。
    if (ends && ends[b.type]) end = Math.min(end, Number(ends[b.type]));
    while (end > b.start && (lines[end - 1].trim() === '' || lines[end - 1].trim().startsWith('//'))) end--;
    return { type: b.type, start: b.start, end, len: end - b.start + 1 };
  });
}

function declaredIn(lines, start, end) {
  const names = [];
  for (let i = start - 1; i < end; i++) {
    const mm = lines[i].match(/^(?:function|var|const|let)\s+([A-Za-z_$][\w$]*)/);
    if (mm) names.push(mm[1]);
  }
  return [...new Set(names)];
}

// 4. 预检：块内声明被**组外**引用 = 共享 helper，切走会让调用方报 is not defined。
//    组内互相引用不算 —— 那些块会一起搬进同一个文件，顺序按起点排，引用照样成立。
function precheck(lines, block, groupBlocks) {
  const names = declaredIn(lines, block.start, block.end);
  const group = groupBlocks && groupBlocks.length ? groupBlocks : [block];
  const outside = lines
    .filter((_, i) => !group.some((b) => i >= b.start - 1 && i < b.end))
    .filter((l) => !/^\s*\/\* global /.test(l))
    .join('\n');
  const shared = names.filter((n) => new RegExp('\\b' + n.replace(/\$/g, '\\$') + '\\b').test(outside));
  return { names, shared };
}

// 4b. 跨文件全局：分区文件引用（但不声明）的名字，若主文件顶层声明过，就是合法的跨文件全局。
//     生成的 /* global */ 只列这些 —— 拼错的新名字不在主文件声明集合里，no-undef 照样抓。
function collectTopDecls(lines) {
  const s = new Set();
  for (const l of lines) {
    const m = l.match(/^(?:function|var|const|let)\s+([A-Za-z_$][\w$]*)/);
    if (m) s.add(m[1]);
  }
  return s;
}

function globalsLine(bodyText, mainDecls, ownDecls) {
  const used = [...mainDecls].filter((n) => !ownDecls.has(n) && new RegExp('\\b' + n.replace(/\$/g, '\\$') + '\\b').test(bodyText));
  if (!used.length) return '';
  used.sort();
  return '/* global ' + used.join(', ') + ' */\n';
}

function ownDeclsOf(text) {
  const s = new Set();
  for (const l of text.split('\n')) {
    const m = l.match(/^(?:function|var|const|let)\s+([A-Za-z_$][\w$]*)/);
    if (m) s.add(m[1]);
  }
  return s;
}

function buildPartFile(group, types, blocks, lines, mainDecls) {
  const bodies = blocks.map((b) => lines.slice(b.start - 1, b.end).join('\n'));
  const bodyText = bodies.join('\n\n');
  const g = globalsLine(bodyText, mainDecls, ownDeclsOf(bodyText));
  const head = [
    '// 渲染分区 · ' + group + '（从 renderers.js 拆出 · 2026-11-27 · M2）',
    '//',
    '// 本组面板：' + types.join(' · '),
    '// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；',
    '//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。',
    '//',
    '// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；',
    '// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；',
    '// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。',
    '//'
  ];
  return head.join('\n') + '\n' + g + bodyText + '\n';
}

function patchIndex(group) {
  const text = readText(INDEX);
  const id = 'renderers-part-' + group;
  if (text.includes('id="' + id + '"')) return { changed: false, why: 'index.html 已登记该分区' };
  const anchor = '  <script id="renderers-script" src="renderers.js"></script>';
  if (!text.includes(anchor)) return { changed: false, why: 'index.html 里找不到 renderers.js 的锚点', bad: true };
  const insert = anchor + '\n'
    + '  <!-- 渲染分区 ' + group + '（2026-11-27 从 renderers.js 拆出）：必须在 renderers.js **之后** —— 它往 renderers 对象上挂 type -->\n'
    + '  <script id="' + id + '" src="renderers-' + group + '.js"></script>';
  writeText(INDEX, text.replace(anchor, insert));
  return { changed: true };
}

function patchHost() {
  let text = readText(HOST);
  const marker = 'async function reloadRendererParts()';
  if (text.includes(marker)) return { changed: false, why: 'renderer.js 已有分区重载' };

  const callAnchor = "  const okR = await reloadScriptOnce('renderers.js', 'renderers-script');";
  if (!text.includes(callAnchor)) return { changed: false, why: 'renderer.js 找不到 hotReloadRenderers 的重载行', bad: true };

  const fn = [
    '// 渲染分区重载（2026-11-27）：分区清单的唯一真源是 index.html 的 <script id="renderers-part-*">，',
    '//   这里照着 DOM 重载，不再抄一份数组 —— 加分区只改 index.html 一处。',
    'async function reloadRendererParts() {',
    '  let nodes = [];',
    '  try { nodes = Array.from(document.querySelectorAll(\'script[id^="renderers-part-"]\')); } catch (e) { wbWarn(e); return false; }',
    '  let ok = true;',
    '  for (const n of nodes) {',
    '    const src = String(n.getAttribute(\'src\') || \'\').replace(/^\\.\\//, \'\').split(\'?\')[0];',
    '    if (!src) continue;',
    '    const one = await reloadScriptOnce(src, n.id);',
    '    if (!one) ok = false;',
    '  }',
    '  return ok;',
    '}',
    ''
  ].join('\n');

  let next = text.replace(callAnchor, callAnchor
    + '\n  // 2026-11-27：renderers.js 拆成「主文件 + renderers-<组>.js 分区」。主文件重建了 renderers 对象，'
    + '\n  //   分区必须跟着重挂一遍，否则 ⟳ 之后那些面板会整块变成「没有渲染器」。'
    + '\n  const okParts = await reloadRendererParts();'
    + '\n  if (!okParts) setStatus(\'渲染分区热更新失败，请重启 GUI\', true);');

  next = next.replace('  if (!okR) setStatus(\'渲染器热更新失败，请重启 GUI\', true);\n  return okR;',
    '  if (!okR) setStatus(\'渲染器热更新失败，请重启 GUI\', true);\n  return okR && okParts;');

  next = next.replace('async function hotReloadRenderers() {', fn + 'async function hotReloadRenderers() {');

  if (next === text) return { changed: false, why: 'renderer.js 结构变了，三处锚点都对不上，未改', bad: true };
  if (!next.includes(marker) || !next.includes('return okR && okParts;')) {
    return { changed: false, why: '改完自检不通过（缺 reloadRendererParts 或返回值没合），未落盘', bad: true };
  }
  writeText(HOST, next);
  return { changed: true };
}

function patchTest() {
  let text = readText(TEST);
  if (text.includes('renderers-<组>.js') || text.includes('renderers-<type>.js')) return { changed: false, why: '测试脚本已合并扫描分区' };
  const old = "  const src = read(path.join(SHELL, 'renderer', 'renderers.js'));";
  if (!text.includes(old)) return { changed: false, why: '测试脚本找不到 checkRenderers 的读取行', bad: true };
  const next = [
    '  // 2026-11-27：渲染器按领域拆到 renderer/renderers-<组>.js，注册表必须合并着读，',
    '  //   否则拆出去的 type 会被误判成「场景用到但没注册」。',
    '  const rd = path.join(SHELL, \'renderer\');',
    '  const src = [path.join(rd, \'renderers.js\')]',
    '    .concat(listDir(rd, (n) => /^renderers-.+\\.js$/.test(n)))',
    '    .map(read)',
    '    .join(\'\\n\');'
  ].join('\n');
  const out = text.replace(old, next);
  if (out === text) return { changed: false, why: '替换没生效，未落盘', bad: true };
  if (!out.includes('renderers-<组>.js') && !out.includes('renderers-<type>.js')) return { changed: false, why: '改完自检不通过，未落盘', bad: true };
  writeText(TEST, out);
  return { changed: true };
}

// 5. 拆：一次算完所有改动文本，全部能写才动盘（先落新文件、再改主文件、最后接线）
function split(group, types, dry) {
  const manifest = loadManifest();
  if (!manifest) return { ok: false, why: '还没有清单，先跑一次 `生清单`' };
  const lines = srcLines();
  const blocks = blocksOf(manifest.starts, lines, manifest.ends);
  const picked = [];
  for (const t of types) {
    const b = blocks.find((x) => x.type === t);
    if (!b) return { ok: false, why: '清单里没有这个 type（或已被切走）：' + t };
    picked.push({ block: b });
  }
  // 先找齐再统一预检：同组内的互相引用不算共享（会一起搬走）
  const groupBlocks = picked.map((p) => p.block);
  for (const p of picked) {
    const pre = precheck(lines, p.block, groupBlocks);
    if (pre.shared.length) {
      return { ok: false, why: p.block.type + ' 块内声明被**组外**引用（共享 helper），先手工挪到 renderers.js 共享区：' + pre.shared.join(', ') };
    }
    p.names = pre.names;
  }
  picked.sort((a, b) => a.block.start - b.block.start);

  if (dry) {
    return {
      ok: true, dry: true, plan: {
        group,
        types,
        file: path.join(RENDERER, 'renderers-' + group + '.js'),
        parts: picked.map((p) => ({ type: p.block.type, start: p.block.start, end: p.block.end, len: p.block.len, declared: p.names })),
        srcBefore: lines.length,
        srcAfter: lines.length - picked.reduce((s, p) => s + p.block.len - 1, 0)
      }
    };
  }

  const body = buildPartFile(group, picked.map((p) => p.block.type), picked.map((p) => p.block), lines, collectTopDecls(lines));
  // 从后往前删，行号才不会漂；每个被删的位置留一行指路注释
  const rest = lines.slice();
  for (const p of picked.slice().reverse()) {
    rest.splice(p.block.start - 1, p.block.len, '// ' + p.block.type + ' 已拆到 renderers-' + group + '.js（2026-11-27 · M2，找它去那个文件）');
  }

  const partFile = path.join(RENDERER, 'renderers-' + group + '.js');
  writeText(partFile, body);
  writeText(SRC, rest.join('\n'));
  writeJson(MANIFEST, shiftManifest(manifest, picked));
  const idx = patchIndex(group);
  const host = patchHost();
  const test = patchTest();
  const bad = [idx, host, test].filter((r) => r.bad);
  return {
    ok: bad.length === 0,
    plan: { group, types, file: partFile, parts: picked.map((p) => ({ type: p.block.type, start: p.block.start, end: p.block.end, len: p.block.len })), srcBefore: lines.length, srcAfter: rest.length },
    steps: { index: idx, host, test }
  };
}

// 6. 删：只删不搬（清「同 type 注册两次、后一份覆盖前一份」这种死代码）
function remove(type, dry) {
  const manifest = loadManifest();
  if (!manifest) return { ok: false, why: '还没有清单，先跑一次 `生清单`' };
  const lines = srcLines();
  const blocks = blocksOf(manifest.starts, lines, manifest.ends);
  const b = blocks.find((x) => x.type === type);
  if (!b) return { ok: false, why: '清单里没有这个 type：' + type };
  const pre = precheck(lines, b);
  if (pre.shared.length) return { ok: false, why: type + ' 块内声明被块外引用，删不得：' + pre.shared.join(', ') };
  if (dry) return { ok: true, dry: true, plan: { type, start: b.start, end: b.end, len: b.len, declared: pre.names } };
  const rest = lines.slice();
  rest.splice(b.start - 1, b.len, '// ' + type + '（旧版）已删：2026-11-27 清死代码 —— 同 type 另一处注册在文件后部，后者一直覆盖这一份');
  writeText(SRC, rest.join('\n'));
  writeJson(MANIFEST, shiftManifest(manifest, [{ block: b }]));
  return { ok: true, plan: { type, start: b.start, end: b.end, len: b.len }, srcBefore: lines.length, srcAfter: rest.length };
}

function cmdManifest() {
  const lines = srcLines();
  const regs = scanRegs(lines);
  const counts = {};
  for (const r of regs) counts[r.type] = (counts[r.type] || 0) + 1;
  const starts = autoStarts(lines, regs);
  writeText(MANIFEST, JSON.stringify({
    version: 1,
    note: '每个 type 的块起点行（1-based）。这是人工核对过的边界：改了 renderers.js 结构（增删行）后必须重跑 `生清单` 再复核。自动算只是草稿 —— flow 就是注册行(L3300)比真起点(L2147)晚了 1100 行。',
    starts
  }, null, 2) + '\n');
  console.log('✓ 清单已生成：' + MANIFEST + '（' + Object.keys(starts).length + ' 个 type）');
  const dups = Object.entries(counts).filter(([, n]) => n > 1);
  if (dups.length) console.log('  ⚠ 注册两次（后一份覆盖前一份，前一份是死代码）：' + dups.map(([t, n]) => t + '×' + n).join(' / '));
}

// 7. 补全局：给已拆的分区文件重算 /* global */（组外声明变了、或旧文件没带这行时用）
function patchGlobals() {
  const mainDecls = collectTopDecls(srcLines());
  const files = fs.readdirSync(RENDERER).filter((n) => /^renderers-.+\.js$/.test(n));
  const rows = [];
  for (const f of files) {
    const p = path.join(RENDERER, f);
    const arr = readText(p).split('\n').filter((l) => !/^\/\* global [^*]*\*\/$/.test(l));
    // 头部 = 开头连续的 // 注释行（**不按 banner 找**：正文里也有 ==== 分割线，
    // 按 banner 找会把 global 行插进正文中间 —— quote 就曾被插到 L323，第 11 行照样未定义）
    const bi = arr.findIndex((l) => !l.startsWith('//'));
    const headEnd = bi > 0 ? bi : Math.min(10, arr.length);
    const body = arr.slice(headEnd).join('\n');
    const g = globalsLine(body, mainDecls, ownDeclsOf(body));
    if (!g) { rows.push({ f, changed: false, n: 0 }); continue; }
    writeText(p, arr.slice(0, headEnd).join('\n') + '\n' + g + body);
    rows.push({ f, changed: true, n: g.replace('/* global ', '').replace(' */', '').split(',').length });
  }
  return rows;
}

// 3b. 拆/删之后平移清单：被删掉的块从清单移除，之后的行号减去「块行数 - 1（留的那行指路注释）」。
//     不平移的话，第二组就会按旧行号去切，切到别人身上。
function shiftManifest(manifest, picked) {
  const gone = new Set(picked.map((p) => p.block.type));
  const starts = {};
  for (const [t, s] of Object.entries(manifest.starts)) {
    if (gone.has(t)) continue;
    let shift = 0;
    for (const p of picked) if (s >= p.block.start) shift += p.block.len - 1;
    starts[t] = s - shift;
  }
  // 人工订正的块结束（ends）同样要跟着平移，否则下一组会按旧行号切
  const ends = {};
  for (const [t, e] of Object.entries(manifest.ends || {})) {
    if (gone.has(t)) continue;
    let shift = 0;
    for (const p of picked) if (Number(e) >= p.block.start) shift += p.block.len - 1;
    ends[t] = Number(e) - shift;
  }
  return { ...manifest, starts, ends };
}

function writeJson(p, o) {
  fs.writeFileSync(p, JSON.stringify(o, null, 2).replace(/\r\n/g, '\n').replace(/\n/g, '\r\n') + '\r\n', 'utf8');
}

const argv = process.argv.slice(2);
const cmd = argv[0] || '列';
const getArg = (k) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : '';
};

if (cmd === '列') {
  const manifest = loadManifest();
  if (!manifest) {
    console.log('还没有清单。先跑：node 工具\\renderer-split.mjs 生清单');
    process.exit(2);
  }
  const lines = srcLines();
  const blocks = blocksOf(manifest.starts, lines, manifest.ends);
  const regs = scanRegs(lines);
  const counts = {};
  for (const r of regs) counts[r.type] = (counts[r.type] || 0) + 1;
  const parts = fs.readdirSync(RENDERER).filter((n) => /^renderers-.+\.js$/.test(n));
  console.log('清单 ' + Object.keys(manifest.starts).length + ' 个 type · 已拆分区 ' + parts.length + ' 个');
  const rows = blocks.slice().sort((a, b) => b.len - a.len);
  for (const b of rows) {
    const done = parts.some((f) => readText(path.join(RENDERER, f)).includes('renderers.' + b.type + ' '));
    console.log(String(b.len).padStart(6) + ' 行  ' + b.type.padEnd(16) + ' L' + b.start + '-' + b.end + (done ? '  [已拆]' : '') + (counts[b.type] > 1 ? '  ⚠注册×' + counts[b.type] : ''));
  }
} else if (cmd === '生清单') {
  cmdManifest();
} else if (cmd === '拆') {
  const types = String(getArg('--types') || getArg('--type') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const group = String(getArg('--as') || types[0] || '').trim();
  if (!types.length || !group) {
    console.error('用法：node 工具\\renderer-split.mjs 拆 --types a,b,c --as <组名> [--dry]');
    process.exit(2);
  }
  const r = split(group, types, argv.includes('--dry'));
  if (!r.ok) { console.error('✗ ' + r.why); process.exit(r.dry ? 2 : 1); }
  if (r.dry) {
    console.log('（dry）' + r.plan.group + '：' + r.plan.parts.map((p) => p.type + ' L' + p.start + '-' + p.end).join(' · '));
    console.log('  → ' + r.plan.file);
    console.log('  renderers.js：' + r.plan.srcBefore + ' → ' + r.plan.srcAfter + ' 行');
    process.exit(0);
  }
  console.log('✓ ' + r.plan.group + ' 已拆出：' + r.plan.parts.map((p) => p.type + '(' + p.len + ')').join(' + ') + ' → renderers-' + r.plan.group + '.js');
  console.log('  renderers.js：' + r.plan.srcBefore + ' → ' + r.plan.srcAfter + ' 行');
  for (const [k, v] of Object.entries(r.steps)) console.log('  ' + k + '：' + (v.changed ? '已接' : '未改（' + v.why + '）'));
} else if (cmd === '删') {
  const types = String(getArg('--types') || getArg('--type') || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!types.length) { console.error('用法：node 工具\\renderer-split.mjs 删 --type <type> [--dry]'); process.exit(2); }
  for (const t of types) {
    const r = remove(t, argv.includes('--dry'));
    if (!r.ok) { console.error('✗ ' + r.why); process.exit(1); }
    console.log((r.dry ? '（dry）会删 ' : '✓ 已删 ') + r.plan.type + ' L' + r.plan.start + '-' + r.plan.end + '（' + r.plan.len + ' 行）');
    if (!r.dry) console.log('  renderers.js：' + r.srcBefore + ' → ' + r.srcAfter + ' 行');
  }
} else if (cmd === '补全局') {
  const rows = patchGlobals();
  for (const r of rows) console.log('  ' + r.f + '：' + (r.changed ? '已补 ' + r.n + ' 个跨文件全局' : '无需补'));
} else {
  console.error('用法：node 工具\\renderer-split.mjs 列 | 生清单 | 拆 --types a,b,c --as <组> [--dry] | 删 --type x [--dry] | 补全局');
  process.exit(2);
}
