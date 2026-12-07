#!/usr/bin/env node
// 外壳静态测试入口（2026-11-13 · S3-10）
//
// 为什么要有：改一版界面只有 check-gui 的"结构在不在"，没有任何东西拦住**回归**——
//   端口又被写死、catch 又开始吞错误、场景 json 少了 sessionTitle、加了场景却忘了登记图标。
// 这个脚本把这些"能被机器判定的规矩"集中成一条命令，全部只读、不联网、不启壳。
//
// 用法：node scripts\test.mjs            # 人读输出，有 ✗ 时退出码 1
//       node scripts\test.mjs --json     # 给 CI / 其它脚本消费
//       node scripts\test.mjs --only ports,ipc
//       node scripts\test.mjs --catch-baseline   # 重算静默 catch 存量水位（只降不升）
//
// 判定三档：✓ 通过 / ! 值得看一眼（不阻断）/ ✗ 违规（退出码 1）

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { evaluateHandoff, RECEIPT_FLAG } from '../../工具/handoff-gate.mjs';
import { DEFAULT_PORTS } from '../../工具/machine-config.mjs';
const req = createRequire(import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.dirname(HERE);            // 12-源码照搬\外壳
const REPO = path.dirname(path.dirname(SHELL)); // 仓库根
const TOOLS = path.join(path.dirname(SHELL), '工具');

const argv = process.argv.slice(2);
const JSON_OUT = argv.includes('--json');
const ONLY = (() => {
  const i = argv.indexOf('--only');
  return i >= 0 && argv[i + 1] ? argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean) : null;
})();

const results = [];
function add(name, level, msg, detail) { results.push({ name, level, msg, detail }); }

const read = (p) => fs.readFileSync(p, 'utf8');
const exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const rel = (p) => path.relative(REPO, p).replace(/\\/g, '/');
const listDir = (dir, filter) => {
  try { return fs.readdirSync(dir).filter(filter).map((n) => path.join(dir, n)); } catch { return []; }
};

// ── 1. 端口单一真源：机器端口只许出现在 工具/machine-config.mjs 的 DEFAULT_PORTS ──────────
// 2026-12-07 扩：原来只查 3083；现在按 DEFAULT_PORTS 全表查（dsh/site/preview/webAi/wechat/pet/qqGate），
// 外壳 CJS 也 require 同一份真源，3099 / 3100 这类「顺手写的兜底」不会再散到各模块里。
function codeLines(src) {
  // 只跳过整行注释（//、*、#）：注释里提端口是说明，代码 / 字符串里的端口才是真兜底。
  // 不猜行尾注释与块注释边界——正则字面量里的 " ' 会把状态机带偏，宁可让人把说明写成整行注释。
  return src.split(/\r?\n/).map((line) => (/^\s*(\/\/|\*|#)/.test(line) ? '' : line));
}
function checkPorts() {
  const files = [
    ...listDir(SHELL, (n) => n.endsWith('.js')),
    ...listDir(path.join(SHELL, 'ipc'), (n) => n.endsWith('.js')),
    ...listDir(path.join(SHELL, 'renderer'), (n) => n.endsWith('.js')),
    ...listDir(path.join(SHELL, 'scripts'), (n) => n.endsWith('.mjs')),
    ...listDir(TOOLS, (n) => n.endsWith('.mjs')),
  ];
  const hits = [];
  for (const f of files) {
    const base = path.basename(f);
    if (base === 'test.mjs') continue;                                // 本脚本自身要提端口，不算违规
    codeLines(read(f)).forEach((code, i) => {
      for (const [name, value] of Object.entries(DEFAULT_PORTS)) {
        const re = new RegExp('(^|[^0-9])' + value + '([^0-9]|$)');
        if (!re.test(code)) continue;
        // 白名单：唯一真源那一行（DEFAULT_PORTS 整张表）
        if (base === 'machine-config.mjs' && /DEFAULT_PORTS/.test(code)) continue;
        hits.push(rel(f) + ':' + (i + 1) + '  [' + name + ']  ' + code.trim().slice(0, 100));
      }
    });
  }
  const names = Object.keys(DEFAULT_PORTS).join(' / ');
  if (hits.length) add('端口单一真源', 'fail', '有 ' + hits.length + ' 处硬编码端口（应走 工具\\machine-config.mjs 的 port()）', hits);
  else add('端口单一真源', 'ok', '端口只在 工具\\machine-config.mjs 的 DEFAULT_PORTS（' + names + '）');
}

// ── 1b. 外发安全闸门：机制自检要真跑；源码里不许绕过闸门直连发送端 ───────────────────
function checkOutbound() {
  const cli = path.join(TOOLS, 'outbound-gate.mjs');
  const r = spawnSync(process.execPath, [cli, '--自检'], { encoding: 'utf8', timeout: 30000 });
  const out = String(r.stdout || '') + String(r.stderr || '');
  // 总数不写死：闸门以后再加规则不该逼着改这里；只要求「分子等于分母」。
  const ruleM = out.match(/规则自检[：:]\s*[✓√]?\s*(\d+)\/(\d+)\s*通过/);
  if (r.error || r.status !== 0 || !ruleM || ruleM[1] !== ruleM[2] || !/代理[\s\S]{0,40}?\d+\/\d+\s*通过/.test(out)) {
    add('外发闸门自检', 'fail', '机制自检没过（规则必须全过 + 代理用例必须全过）', out.split(/\r?\n/).filter(Boolean).slice(0, 12));
  } else {
    add('外发闸门自检', 'ok', '规则 ' + ruleM[1] + '/' + ruleM[2] + ' + 代理用例全过（IP/路径/密钥/账号/附件都能拦，打码不残留）');
  }

  // 直连发送端只许出现在闸门本体里：别的地方出现就是绕过（飞书硬编码也算：说明有通道没过闸）
  const files = [
    ...listDir(SHELL, (n) => n.endsWith('.js')),
    ...listDir(path.join(SHELL, 'renderer'), (n) => n.endsWith('.js')),
    ...listDir(TOOLS, (n) => n.endsWith('.mjs')),
  ];
  try {
    const plug = path.join(path.dirname(SHELL), '插件');
    fs.readdirSync(plug, { recursive: true })
      .map((n) => path.join(plug, n))
      .filter((p) => /\.(js|mjs)$/.test(p) && !/node_modules/.test(p))
      .forEach((p) => files.push(p));
  } catch { /* 没有插件目录不算错 */ }
  const RE = /send_private_msg|send_group_msg|https:\/\/open\.feishu\.cn|https:\/\/ilinkai\.weixin\.qq\.com/;
  const hits = [];
  for (const f of files) {
    const base = path.basename(f);
    if (base === 'outbound-gate.js' || base === 'outbound-gate.mjs') continue;   // 闸门本体：判据与代理自检都要提这些动作
    read(f).split(/\r?\n/).forEach((line, i) => {
      if (!RE.test(line)) return;
      if (/^\s*(\/\/|\*|#)/.test(line.trim())) return;                 // 注释里的说明不算
      hits.push(rel(f) + ':' + (i + 1) + '  ' + line.trim().slice(0, 110));
    });
  }
  if (hits.length) add('外发直连扫描', 'fail', '有 ' + hits.length + ' 处绕过闸门直连发送端', hits);
  else add('外发直连扫描', 'ok', '外壳 / 工具 / 插件 源码里没有绕过闸门的 OneBot / 飞书 / 微信直连');
}

// ── 1c. 形状断言：两条「看代码看不出来」的回归（2026-12-02 审查包 P0-2 / P1-1）──────────
// ① P0-2 导航白名单：isAllowedNavigation 是可直接喂用例的纯函数；userinfo 绕过、相似前缀目录、
//    本机别的端口都必须拦。老写法 `u.indexOf(BASE) === 0` 三条全放行。
// ② P1-1 事实权威：engineIsForeign 必须是 getter，main.js 不许再按值解构。
//    `const { engineIsForeign } = engineLife` 这行长得完全正常 —— node --check、no-undef、人工评审
//    都挑不出来；startup-smoke 只验「单壳自起」，验不到「第二个壳复用外部引擎」（白屏 + 定时任务不跑）。
function checkSafetyShape() {
  // ① 导航白名单
  let nav = null;
  try { nav = req(path.join(SHELL, 'window-manager.js'))._isAllowedNavigation; } catch (e) { nav = null; }
  if (typeof nav !== 'function') {
    add('导航白名单', 'fail', 'window-manager 没导出 _isAllowedNavigation：will-navigate 的判据必须是能直接喂用例的纯函数');
  } else {
    const toFileUrl = (abs) => 'file:///' + abs.replace(/\\/g, '/');
    const cases = [
      ['http://127.0.0.1:3083/', '3083', true, '引擎首页'],
      ['http://localhost:3083/scene', '3083', true, 'localhost 同端口'],
      ['http://127.0.0.1:3083@evil.example/', '3083', false, 'userinfo 绕过（host 其实是 evil.example）'],
      ['http://evil.example:3083/', '3083', false, '外部域名同端口'],
      ['http://127.0.0.1:9999/', '3083', false, '本机别的端口'],
      [toFileUrl(path.join(SHELL, 'index.html')), '3083', true, '外壳目录内的 file 页'],
      [toFileUrl(path.join(SHELL + '-evil', 'index.html')), '3083', false, '相似前缀目录（外壳-evil）'],
      ['javascript:alert(1)', '3083', false, 'javascript:'],
      ['data:text/html,<b>x</b>', '3083', false, 'data:'],
    ];
    const bad = [];
    for (const [url, port, want, label] of cases) {
      const got = nav(url, port, SHELL, path) === true;
      if (got !== want) bad.push((want ? '该放行被拦：' : '该拦却放行：') + label + ' → ' + url);
    }
    if (bad.length) add('导航白名单', 'fail', bad.length + '/' + cases.length + ' 例不对', bad);
    else add('导航白名单', 'ok', cases.length + ' 例全过（含 userinfo 绕过与相似前缀目录）');
  }

  // ② P1-1 引擎外来标记
  const lifeSrc = read(path.join(SHELL, 'engine-lifecycle.js'));
  const mainSrc = read(path.join(SHELL, 'main.js'));
  const bootSrc = read(path.join(SHELL, 'ipc', 'boot.js'));
  const tickSrc = read(path.join(SHELL, 'timer-tick.js'));
  const bad2 = [];
  if (!/get\s+engineIsForeign\s*\(\s*\)/.test(lifeSrc)) bad2.push('engine-lifecycle.js 的返回对象上没有 get engineIsForeign()（会退化成加载那一刻的快照）');
  if (/const\s*\{[^}]*\bengineIsForeign\b[^}]*\}\s*=\s*engineLife/.test(mainSrc)) bad2.push('main.js 又把 engineIsForeign 按值解构了（拿到的是加载那一刻的 false）');
  if (/if\s*\(\s*engineIsForeign\s*\)/.test(bootSrc)) bad2.push('ipc/boot.js 把 engineIsForeign 当布尔用了（应为 isEngineForeign()）');
  if (/!\s*engineIsForeign\s*&&/.test(tickSrc)) bad2.push('timer-tick.js 把 engineIsForeign 当布尔用了（应为 !isEngineForeign()）');
  if (bad2.length) add('引擎外来标记', 'fail', 'engineIsForeign 退化回快照 ' + bad2.length + ' 处', bad2);
  else add('引擎外来标记', 'ok', 'engine-lifecycle 是 getter · main.js 不解构 · boot / timer 都按函数调用');
}

// ── 2. 静默 catch 回归：已接日志的三个文件不许再出现"块里只有注释/空"的 catch ──────────
// 规矩：catch 里要么写日志，要么注释写 `/* 可静默：原因 */` 明确放行；两者都没有 = 吞错误。
// 其余文件走存量水位（silent-catch-baseline.json）：只许降不许升，新增直接 ✗。
const CATCH_RE = /catch\s*\(\s*[A-Za-z_$][\w$]*\s*\)\s*\{\s*(?:\/\*[^}]*?\*\/)?\s*\}/g;
// 判断某个下标是否落在字符串字面量里（注入脚本里也会写 catch(e){}，不能误报）
function outsideString(line, idx) {
  let inS = null;
  for (let i = 0; i < idx; i++) {
    const ch = line[i];
    if (inS) { if (ch === '\\') { i++; continue; } if (ch === inS) inS = null; }
    else if (ch === "'" || ch === '"') inS = ch;
  }
  return inS === null;
}
function countSilentCatch(file) {
  const src = read(file);
  let n = 0;
  src.split(/\r?\n/).forEach((line) => {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*') || t.includes('`')) return;
    if (line.includes('fs.appendFileSync(LOG_FILE')) return; // log() 自己的兜底：再往里记会递归
    CATCH_RE.lastIndex = 0;
    let m;
    while ((m = CATCH_RE.exec(line))) {
      if (!outsideString(line, m.index)) continue;
      // 显式声明可静默：注释写成 `/* 可静默：原因 */` 就不算吞错误（原因必须写清，不许空口）
      if (/\/\*\s*可静默/.test(m[0])) continue;
      n++;
    }
  });
  return n;
}
const GUARDED_CATCH = ['main.js', 'renderer\\renderers.js', 'renderer\\renderer.js'];

// 存量基线：{ 文件相对路径: 允许的处数 }。规矩是「只许降不许升」——
// 新文件吞错误 / 老文件多吞一处 → ✗；少了 → ! 提醒可以下调基线。
const CATCH_BASE = path.join(HERE, 'silent-catch-baseline.json');

function catchRows() {
  return listDir(SHELL, (n) => n.endsWith('.js'))
    .concat(listDir(path.join(SHELL, 'renderer'), (n) => n.endsWith('.js') && n !== 'wb-warn.js'))
    .map((f) => ({ file: f, key: rel(f), n: countSilentCatch(f) }))
    .filter((o) => o.n > 0);
}

function loadCatchBase() {
  if (!exists(CATCH_BASE)) return { 文件: {} };
  try {
    const o = JSON.parse(read(CATCH_BASE));
    return o && typeof o === 'object' && o.文件 ? o : { 文件: {} };
  } catch (e) {
    console.error('silent-catch-baseline.json 解析失败：' + e.message);
    return { 文件: {} };
  }
}

// --catch-baseline：重算并落盘（只下调；新出现的文件不写进基线，仍按 0 判）
if (argv.includes('--catch-baseline')) {
  const firstTime = !exists(CATCH_BASE);  // 首次建档：现有存量照单全收（之后只许降）
  const old = loadCatchBase().文件;
  const next = {};
  for (const o of catchRows()) {
    const prev = Object.prototype.hasOwnProperty.call(old, o.key) ? old[o.key] : null;
    if (prev === null) { if (firstTime) next[o.key] = o.n; continue; }  // 非首次：新文件不许进基线
    next[o.key] = Math.min(prev, o.n);    // 只降不升
  }
  const out = { _说明: '静默 catch 存量基线（只许降不许升）。重算：node 12-源码照搬\\外壳\\scripts\\test.mjs --catch-baseline', 文件: next };
  fs.writeFileSync(CATCH_BASE, JSON.stringify(out, null, 2) + '\n', 'utf8');
  const total = Object.values(next).reduce((a, b) => a + b, 0);
  console.log('✓ 基线已重算：' + Object.keys(next).length + ' 个文件 / ' + total + ' 处 → ' + rel(CATCH_BASE));
  process.exit(0);
}

function checkCatch() {
  const bad = [];
  for (const f of GUARDED_CATCH.map((n) => path.join(SHELL, n))) {
    if (exists(f)) { const n = countSilentCatch(f); if (n) bad.push(rel(f) + ' → ' + n + ' 处静默 catch'); }
  }
  const base = loadCatchBase().文件;
  const rows = catchRows();
  const up = [], down = [], fresh = [];
  let heldCount = 0, heldFiles = 0;
  for (const o of rows) {
    const b = Object.prototype.hasOwnProperty.call(base, o.key) ? base[o.key] : null;
    if (b === null) { fresh.push(o.key + ' → ' + o.n + ' 处（基线里没有这个文件）'); continue; }
    if (o.n > b) up.push(o.key + ' → 现在 ' + o.n + ' 处，基线 ' + b);
    else if (o.n < b) down.push(o.key + ' → 现在 ' + o.n + ' 处，基线 ' + b);
    else { heldFiles++; heldCount += o.n; }
  }
  const gone = Object.keys(base).filter((k) => !rows.some((o) => o.key === k));

  if (bad.length) add('静默兜底', 'fail', '已接日志的文件又出现吞错误', bad);
  else add('静默兜底', 'ok', 'main.js / renderers.js / renderer.js 已 0 处静默 catch（wbWarn / warnOnce 兜底）');

  const grow = up.concat(fresh);
  if (grow.length) add('静默兜底（不许新增）', 'fail', '吞错误的地方变多了：新 catch 里要么写日志，要么写清为什么可以静默；确属存量重算跑 --catch-baseline', grow);
  else add('静默兜底（不许新增）', 'ok', '没有新增静默 catch；存量 ' + heldFiles + ' 个文件 / ' + heldCount + ' 处与基线持平');

  if (down.length) add('静默兜底（可降基线）', 'warn', '这些文件比基线少了，跑一次 --catch-baseline 把水位降下来', down);
  if (gone.length) add('静默兜底（基线过期）', 'warn', '基线里的文件已清零（或改名），重算基线会把它们删掉', gone);
}

// ── 3. IPC 配对：preload 用到的通道，main 必须有实现；反之报"只实现没人用" ──────────────
function channelsOf(src, kind) {
  const re = kind === 'preload'
    ? /ipcRenderer\.(invoke|send|on)\(\s*'([^']+)'/g
    : /ipcMain\.(handle|handleOnce|on)\(\s*'([^']+)'/g;
  const out = new Map();
  let m;
  while ((m = re.exec(src))) out.set(m[2], m[1]);
  return out;
}
function checkIpc() {
  // main 侧的通道实现不只在 main.js：还分散在 require('./xxx') 的模块里（项目切换 / 社交 / 桥接 / 桌宠设置 / scripts\sidebar.js）
  const mainSrc = [read(path.join(SHELL, 'main.js'))];
  for (const m of read(path.join(SHELL, 'main.js')).matchAll(/require\('\.\/([^']+)'\)/g)) {
    const p = path.join(SHELL, m[1].endsWith('.js') ? m[1] : m[1] + '.js');
    if (exists(p)) mainSrc.push(read(p));
  }
  const main = new Map();
  for (const src of mainSrc) for (const [k, v] of channelsOf(src, 'main')) main.set(k, v);
  const pre = channelsOf(read(path.join(SHELL, 'preload.js')), 'preload');
  // preload 里 invoke/send 是"渲染层 → 主进程"，必须在 main 有实现；
  // on 是"主进程 → 渲染层"的广播（webContents.send），不需要主进程 handler，只核对有没有人发。
  const toMain = [...pre.entries()].filter(([, kind]) => kind === 'invoke' || kind === 'send').map(([k]) => k);
  const fromMain = [...pre.entries()].filter(([, kind]) => kind === 'on').map(([k]) => k);
  const missing = toMain.filter((k) => !main.has(k));
  const orphan = [...main.keys()].filter((k) => !pre.has(k));
  if (missing.length) add('IPC 配对', 'fail', 'preload 用了但 main 没实现的通道 ' + missing.length + ' 个', missing.map((k) => 'preload → ' + k));
  else add('IPC 配对', 'ok', 'preload 的 ' + toMain.length + ' 个上行通道都有 main 侧实现（含 ' + (mainSrc.length - 1) + ' 个本地模块）');
  if (orphan.length) add('IPC 配对（反向）', 'warn', 'main 实现但 preload 没暴露的通道 ' + orphan.length + ' 个（可能是内部或 webview 用）', orphan.slice(0, 12));
  if (fromMain.length) add('IPC 广播通道', 'ok', '主进程 → 渲染层的广播 ' + fromMain.length + ' 个（' + fromMain.slice(0, 6).join(', ') + '…）');
}

// ── 3b. IPC 域模块的 ctx 依赖顺序（TDZ 护栏，2026-11-27）──────────────────────────────
// 拆 main.js 时踩到两次真崩：require('./ipc/dispatch') 插在 APPROVAL_FILE 之前、require('./ipc/scene')
// 插在 ACTIVE_SCENE_FILE 之前 → 启动报 ReferenceError: Cannot access 'X' before initialization。
// node --check 与 no-undef 都抓不到「名字存在、但初始化在 require 之后」，只能靠行号判。
// 判据：模块里 `const X = ctx.X` 的每个名字，main.js 里 const/let 定义的最后一处必须早于 require 行。
// function 声明会 hoist，不参与；ctx 传的是 let 变量的快照（如 mainWindow）另需人工改 getter，这里只护顺序。
function checkIpcCtxOrder() {
  const files = listDir(path.join(SHELL, 'ipc'), (n) => n.endsWith('.js'));
  if (!files.length) return;
  const mainLines = read(path.join(SHELL, 'main.js')).replace(/\r\n/g, '\n').split('\n');
  const bad = [];
  for (const f of files) {
    const base = path.basename(f, '.js');
    const src = read(f);
    // 退役模块：main.js 不再 require，文件留在原地供以后恢复；不参与 TDZ 检查（2026-12-03 appwin）
    if (src.includes('@ipc-retired')) continue;
    const names = [...src.matchAll(/const\s+(\w+)\s*=\s*ctx\.\w+/g)].map((m) => m[1]);
    if (!names.length) continue;
    const reqLine = mainLines.findIndex((s) => s.includes("require('./ipc/" + base + "')"));
    if (reqLine < 0) { bad.push(path.basename(f) + ' → main.js 里没有 require 它'); continue; }
    let lastLine = -1; let last = '';
    for (const n of names) {
      const re = new RegExp('(^|\\W)(const|let)\\s+' + n + '\\b');
      for (let i = 0; i < mainLines.length; i++) {
        if (i > lastLine && re.test(mainLines[i])) { lastLine = i; last = n; }
      }
    }
    if (lastLine >= reqLine) bad.push(path.basename(f) + ' → require 在 main.js L' + (reqLine + 1) + '，但 ' + last + ' 定义在 L' + (lastLine + 1) + '（启动会 ReferenceError）');
  }
  if (bad.length) add('IPC 依赖顺序', 'fail', 'ctx 依赖定义晚于 require（TDZ）' + bad.length + ' 处', bad);
  else add('IPC 依赖顺序', 'ok', files.length + ' 个 ipc 域模块的 ctx 依赖都早于 require');
}

// ── 4. 场景 JSON 契约：id / name 唯一；面板 type 必填；AI 面板 sessionId 与 sessionTitle 成对 ──
function checkScenarios() {
  const files = listDir(path.join(SHELL, 'scenarios'), (n) => n.endsWith('.json'));
  const ids = new Map(); const names = new Map(); const bad = [];
  const types = new Set();
  const sharedSession = new Map(); // sessionId → 归属面板列表（铁律 8：所有 AI 面板共用一条主会话）
  const drawerSides = new Set(['left', 'right', 'top', 'bottom', 'modal', 'swap']); // 渲染层 renderer.js 抽屉方位白名单
  for (const f of files) {
    let json;
    try { json = JSON.parse(read(f)); } catch (e) { bad.push(rel(f) + ' → JSON 解析失败：' + e.message); continue; }
    const where = path.basename(f);
    if (!json.id) bad.push(where + ' → 缺 id');
    if (!json.name) bad.push(where + ' → 缺 name');
    if (json.id) { if (ids.has(json.id)) bad.push(where + ' → id 重复：' + json.id); ids.set(json.id, where); }
    if (json.name) { if (names.has(json.name)) bad.push(where + ' → name 重复：' + json.name); names.set(json.name, where); }
    // ── cols 合法：渲染层 `Math.round(Number(cols)) || 4` 对 0/非数字兜底成 4，负数却会透传给 CSS 列数导致网格异常；这里拦非法值。
    if (json.cols !== undefined && json.cols !== null) {
      const cc = Number(json.cols);
      if (!Number.isInteger(cc) || cc < 1) bad.push(where + ' → cols 非法（应 ≥1 整数）：' + JSON.stringify(json.cols));
    }
    const panels = Array.isArray(json.panels) ? json.panels : [];
    if (!panels.length) bad.push(where + ' → panels 为空');
    const panelIds = new Set(); // 场景内面板 id 查重：渲染层按 data-panel-id 在当前场景内定位，重复会命中错乱
    for (const p of panels) {
      const tag = where + ' · 面板 ' + (p.id || '(无 id)');
      if (!p.type) bad.push(tag + ' → 缺 type');
      else types.add(p.type);
      if (!p.id) bad.push(tag + ' → 缺 id');
      else if (panelIds.has(p.id)) bad.push(tag + ' → 面板 id 在场景内重复：' + p.id);
      else panelIds.add(p.id);
      if (!p.title) bad.push(tag + ' → 缺 title');
      if ((p.sessionId && !p.sessionTitle) || (!p.sessionId && p.sessionTitle)) bad.push(tag + ' → sessionId / sessionTitle 必须成对');
      // ── drawer 方位合法：渲染层只认 left/right/top/bottom/modal/swap；拼错会被三元兜底静默落到 right，方位错乱且不报错。
      if (p.drawer !== undefined && p.drawer !== null && p.drawer !== '' && !drawerSides.has(p.drawer)) {
        bad.push(tag + ' → drawer 方位非法：' + JSON.stringify(p.drawer) + '（应为 left/right/top/bottom/modal/swap）');
      }
      // ── 网格坐标合法：常驻面板必须给正整数 col/w/row/h，且横向不越出 cols（抽屉面板无坐标，不在此列）。
      if (!p.drawer && p.col !== undefined && p.col !== null) {
        const cols = Number(json.cols) || 4;
        const c = Number(p.col), w = Number(p.w), r = Number(p.row), h = Number(p.h);
        if (!Number.isInteger(c) || c < 1) bad.push(tag + ' → col 非法（应 ≥1 整数）：' + p.col);
        if (!Number.isInteger(w) || w < 1) bad.push(tag + ' → w 非法（应 ≥1 整数）：' + p.w);
        if (!Number.isInteger(r) || r < 1) bad.push(tag + ' → row 非法（应 ≥1 整数）：' + p.row);
        if (!Number.isInteger(h) || h < 1) bad.push(tag + ' → h 非法（应 ≥1 整数）：' + p.h);
        if (Number.isInteger(c) && Number.isInteger(w) && c + w - 1 > cols) {
          bad.push(tag + ' → 横向越界：col ' + c + ' + w ' + w + ' 到第 ' + (c + w - 1) + ' 列，超出 cols ' + cols);
        }
      }
      // ── 铁律 7：AI 面板必须挂主会话，缺会话归属开出来拿不到会话；通道面板（channels/msgflow）不在此列。
      if (p.type === 'harness' && (!p.sessionId || !p.sessionTitle)) {
        bad.push(tag + ' → AI 面板必须挂主会话（缺 sessionId / sessionTitle）');
      }
      // ── 铁律 9：只有程序开发的 cd-ai 放开引擎原生侧栏 / 目录跟随；其余面板保持只显示聊天框。
      if (p.nativeSidebar === true && (json.id !== 'code-dev' || p.id !== 'cd-ai')) {
        bad.push(tag + ' → nativeSidebar:true 仅 code-dev/cd-ai 可开（其余面板只显示聊天框）');
      }
      if (p.sessionProjectFollow && (json.id !== 'code-dev' || p.id !== 'cd-ai')) {
        bad.push(tag + ' → sessionProjectFollow 仅 code-dev/cd-ai 可配');
      }
    }
    // ── 铁律 7：一个场景只有一块 AI 面板，多视图靠换场景，不靠同格 swap。
    const harnesses = panels.filter((p) => p.type === 'harness');
    if (harnesses.length > 1) {
      bad.push(where + ' → 有 ' + harnesses.length + ' 块 AI 面板（只留一块，多视图换场景）');
    }
    for (const h of harnesses) {
      if (!h.sessionId) continue;
      if (!sharedSession.has(h.sessionId)) sharedSession.set(h.sessionId, []);
      sharedSession.get(h.sessionId).push(where + ' · ' + h.id);
    }
    // ── 工具条「能力」按钮必须最后一枚（2026-11-30 用户定）：以后新增按钮一律插在它前面。
    //    渲染层 renderers.rail 还会再兜一次（把 scene-abil:* 挪到最后），这里管的是 json 数据本身写对。
    for (const r of panels.filter((p) => p.type === 'rail')) {
      const list = Array.isArray(r.items) ? r.items : [];
      const abilAt = list.map((it, i) => (/^scene-abil:/.test(String((it && it.open) || '')) ? i : -1)).filter((i) => i >= 0);
      const tag = where + ' · 工具条 ' + (r.id || '(无 id)');
      if (abilAt.length > 1) bad.push(tag + ' → 「能力」按钮有 ' + abilAt.length + ' 枚（只留一枚）');
      if (abilAt.length && abilAt[abilAt.length - 1] !== list.length - 1) {
        bad.push(tag + ' → 「能力」按钮不在最后一枚（第 ' + (abilAt[abilAt.length - 1] + 1) + '/' + list.length + ' 位，后面还有 ' + (list.length - 1 - abilAt[abilAt.length - 1]) + ' 枚）');
      }
    }
    // ── 行列覆盖（2026-11-25）：面板可以少铺，但「空着的列 / 行」在界面上就是一块留白。
    //    记忆场景就因为 mem-chat 只写到 w:6（占 17–22 列）而把第 23 列整列空着，右侧看着就是一条空白带。
    const grid = panels.filter((p) => !p.drawer && p.col && p.w);
    if (grid.length) {
      const cols = Number(json.cols) || 4;
      const rows = Math.max(...grid.map((p) => (Number(p.row) || 1) + Math.max(1, Number(p.h) || 1) - 1));
      const colHit = new Array(cols + 1).fill(0); const rowHit = new Array(rows + 1).fill(0);
      for (const p of grid) {
        const c = Number(p.col) || 1, w = Math.max(1, Number(p.w) || 1);
        const r = Number(p.row) || 1, h = Math.max(1, Number(p.h) || 1);
        for (let i = c; i < c + w && i <= cols; i++) colHit[i]++;
        for (let i = r; i < r + h && i <= rows; i++) rowHit[i]++;
      }
      const holes = [];
      for (let i = 1; i <= cols; i++) if (!colHit[i]) holes.push('第 ' + i + ' 列');
      for (let i = 1; i <= rows; i++) if (!rowHit[i]) holes.push('第 ' + i + ' 行');
      if (holes.length) bad.push(where + ' → 网格有空位（界面上就是一块留白）：' + holes.join(' / '));
    }
  }
  // ── 铁律 8：所有 AI 面板共用一条主会话，「换会话」不再按面板轮换。
  if (sharedSession.size > 1) {
    bad.push('AI 面板分属 ' + sharedSession.size + ' 条主会话：' + [...sharedSession.entries()].map(([s, l]) => s.slice(0, 12) + '… ×' + l.length).join(' / '));
  }
  if (bad.length) add('场景 JSON 契约', 'fail', '违规 ' + bad.length + ' 条', bad);
  else add('场景 JSON 契约', 'ok', files.length + ' 个场景 · id/name 唯一 · 面板字段齐全 · AI 面板 id 成对 · 工具条「能力」收尾');
  return { types, scenarioCount: files.length };
}

// ── 5. 渲染器注册：场景 json 里用到的 type，renderers.js 必须有实现 ───────────────────────
function checkRenderers(used) {
  // 2026-11-27：渲染器按类型拆到 renderer/renderers-<type>.js，注册表必须合并着读，
  //   否则拆出去的 type 会被误判成「场景用到但没注册」。
  const rd = path.join(SHELL, 'renderer');
  const src = [path.join(rd, 'renderers.js')]
    .concat(listDir(rd, (n) => /^renderers-.+\.js$/.test(n)))
    .map(read)
    .join('\n');
  const re = /renderers(?:\[['"]([^'"]+)['"]\]|\.([A-Za-z_$][\w$]*))\s*=\s*(?:function|\()/g;
  const reg = new Set();
  let m;
  while ((m = re.exec(src))) reg.add(m[1] || m[2]);
  const miss = [...used].filter((t) => !reg.has(t));
  // 2026-11-14：反向也看一眼 —— 注册了却没有任何场景引用的 type，是「代码在、用户点不到」的死面板
  //   （控制台收到 2 块之后 feature-find/recent/triage 就是这么变成未用的，靠人肉发现，没有告警）
  // 2026-12-01 两条误报修正：
  //   ① 被别的渲染器内部调用的不算死（channels 面板里 renderers.chan(cell, m, head) 就是复用）；
  //   ② 已登记进 renderer\reserved-panels.json 的历史面板不再每次刷 warning，但把总量报出来，
  //      免得「登记一次就隐身」越攒越多。
  const called = new Set();
  for (const t of reg) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // 两种调用写法都要认：renderers.foo(...) 和 renderers['foo'](...)。
    // 后半种是 hyphen 类型唯一能用的写法（mem-ledger 里复用 mem-entries / mem-decay 就是这样），
    // 以前只认点号，会把这种内部复用误报成「注册了没人用」（2026-12-04 记忆台账合并时补）。
    if (new RegExp('renderers\\.' + esc + '\\s*\\(|renderers\\s*\\[\\s*[\'"]' + esc + '[\'"]\\s*\\]\\s*\\(').test(src)) called.add(t);
  }
  let reserved = new Set();
  try {
    const rp = JSON.parse(read(path.join(rd, 'reserved-panels.json')));
    reserved = new Set((rp && rp.types) || []);
  } catch { /* 没有登记表就全算未处理 */ }
  const unused = [...reg].filter((t) => !used.has(t) && !called.has(t));
  const fresh = unused.filter((t) => !reserved.has(t));
  const kept = unused.filter((t) => reserved.has(t));
  if (miss.length) add('渲染器注册', 'fail', '场景用到但没注册的 type：' + miss.join(', '), []);
  else add('渲染器注册', 'ok', '场景用到的 ' + used.size + ' 个 type 都已注册（总注册 ' + reg.size + ' 个）');
  if (fresh.length) add('渲染器注册（反向）', 'warn', '注册但无场景引用、也没登记预留 ' + fresh.length + ' 个（删或挂，属产品口径）', fresh.slice(0, 24));
  if (kept.length) add('渲染器注册（反向·预留）', 'ok', '已登记预留的历史面板 ' + kept.length + ' 个（见 renderer\\reserved-panels.json）');
}

// ── 5.5 main.js 体量（只许降不许升）────────────────────────────────────────────
// 2026-12-01 审计：8352 行（含空行；`Get-Content | Measure-Object -Line` 给 8000 是因为它只数非空行，
//   对口径时别混）。最近 8 次提交全在装配层加东西（原生侧栏 +183 / 布局注入 +112 /
//   会话归属 +74 / 记忆条目 +94 …），没有一次往回拆 —— 光靠「记得搬 ipc 域」拦不住。
//   这里把水位钉住：涨一行就 fail，逼新代码进 ipc\<域>.js。
// 目标 <1500（V1 M2-④）。每拆完一个域，把 MAIN_BUDGET 改小（改小会立刻报 warn 催你落盘）。
const MAIN_BUDGET = 1433;
function checkMainSize() {
  const lineCount = (p) => read(p).replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length;
  const n = lineCount(path.join(SHELL, 'main.js'));
  const ipcLines = listDir(path.join(SHELL, 'ipc'), (x) => x.endsWith('.js')).reduce((a, f) => a + lineCount(f), 0);
  if (n > MAIN_BUDGET) add('main.js 体量', 'fail', 'main.js ' + n + ' 行，超基线 ' + MAIN_BUDGET + ' 行 ' + (n - MAIN_BUDGET) + ' 行 —— 新代码搬到 ipc\\<域>.js，别往装配层堆（红线 <1500，V1 M2-④）', []);
  else if (n < MAIN_BUDGET) add('main.js 体量', 'warn', 'main.js 已降到 ' + n + ' 行（基线 ' + MAIN_BUDGET + '）—— 把 test.mjs 的 MAIN_BUDGET 改成 ' + n + ' 把水位固定下来', []);
  else add('main.js 体量', 'ok', 'main.js ' + n + ' 行 = 基线（只许降不许升；ipc 域已拆 ' + ipcLines + ' 行；目标 <1500，V1 M2-④）');
}

// ── 6. 图标：登记表的值不重复、pet≠social、图标文件都在、兜底池够用 ──────────────────────
function checkIcons() {
  const src = read(path.join(SHELL, 'renderer', 'scene-icons.js'));
  const mapBlock = src.match(/var MAP = \{[\s\S]*?\}/);
  const poolBlock = src.match(/var POOL = \[[\s\S]*?\]/);
  if (!mapBlock || !poolBlock) { add('场景图标', 'fail', 'scene-icons.js 结构变了（找不到 MAP / POOL）', []); return; }
  const map = {};
  mapBlock[0].replace(/'([^']+)'\s*:\s*'([^']+)'/g, (_, id, name) => { map[id] = name; });
  const pool = (poolBlock[0].match(/'[^']+'/g) || []).map((s) => s.slice(1, -1));
  const bad = [];
  const all = { ...map };
  const seen = new Map();
  for (const [id, name] of Object.entries(map)) {
    if (seen.has(name)) bad.push('登记表撞图：' + id + ' 与 ' + seen.get(name) + ' 都用 ' + name);
    seen.set(name, id);
    if (!exists(path.join(SHELL, 'renderer', 'assets', 'icons', name + '.svg'))) bad.push(id + ' → 图标文件缺：assets/icons/' + name + '.svg');
  }
  if (map.pet && map.social && map.pet === map.social) bad.push('「胡闹的大肥鱼」与「社交」又撞同一枚图标了');
  for (const name of pool) {
    if (all[name]) continue;
    if (!exists(path.join(SHELL, 'renderer', 'assets', 'icons', name + '.svg'))) bad.push('兜底池图标文件缺：' + name + '.svg');
  }
  const scenarioDir = path.join(SHELL, 'scenarios');
  const ids = (listDir(scenarioDir, (n) => n.endsWith('.json')) || []).map((f) => { try { return JSON.parse(read(f)).id; } catch { return null; } }).filter(Boolean);
  // 2026-11-27：手绘图 / 官方图那一层（renderers.js 的 SCENARIO_ICONS）也算"有图标" ——
  //   「胡闹的大肥鱼」换成自己的立绘图标后不再进 MAP，原来这里会把它算成未登记，
  //   未登记数刚好顶满兜底池（6 = 6），再加一个场景就误报"必然撞图"。两层一起看才对。
  // 2026-12-07：SCENARIO_ICONS 随超线拆分搬到 renderers-topbar.js，按全部分区一起找。
  const renderersAll = listDir(path.join(SHELL, 'renderer'), (n) => /^renderers(-[\w-]+)?\.js$/.test(n))
    .map(read).join('\n');
  const customBlock = (renderersAll.match(/var SCENARIO_ICONS = \{[\s\S]*?\n\};/) || [''])[0];
  const customIds = new Set();
  for (const m of customBlock.matchAll(/^ {2,6}'([^']+)':/gm)) customIds.add(m[1]);
  const unregistered = ids.filter((id) => !map[id] && !customIds.has(id));
  if (unregistered.length > pool.length) bad.push('未登记场景 ' + unregistered.length + ' 个 > 兜底池 ' + pool.length + ' 个，必然撞图');
  if (bad.length) add('场景图标', 'fail', '违规 ' + bad.length + ' 条', bad);
  else add('场景图标', 'ok', '登记 ' + Object.keys(map).length + ' 个 · 兜底池 ' + pool.length + ' 个 · 未登记场景 ' + unregistered.length + ' 个（各领一枚不重复的）');
}

// ── 7. 语法：外壳与脚本一遍解析（拦"改了忘跑就重启"的低级崩）────────────────────────
// 一个进程解析全部文件（syntax-check.mjs：CJS 走 vm.Script、ESM 走 vm.SourceTextModule）。
// 以前是一文件一次 `node --check`，跑一遍要起 180 多个短命进程；内存紧张时它们成批崩，
// 每次崩都留下收不回的提交额度（2026-12-01 系统提交被打满，连 git 都推不出去）。
function checkSyntax() {
  // 插件源码也纳入语法闸：出站扫描早就在扫插件，但语法检查漏了目录，插件 .js 写崩不会被拦。
  let plugFiles = [];
  try {
    const plugDir = path.join(path.dirname(SHELL), '插件');
    plugFiles = fs.readdirSync(plugDir, { recursive: true })
      .map((n) => path.join(plugDir, n))
      .filter((p) => /\.(js|mjs)$/.test(p));
  } catch { /* 没有插件目录不算错 */ }
  const groups = [
    ...listDir(SHELL, (n) => n.endsWith('.js')),
    ...listDir(path.join(SHELL, 'renderer'), (n) => n.endsWith('.js')),
    ...listDir(path.join(SHELL, 'scripts'), (n) => n.endsWith('.mjs')),
    ...listDir(TOOLS, (n) => n.endsWith('.mjs')),
    ...plugFiles,
  ].filter((f) => !/node_modules/.test(f));
  const bad = [];
  let how = '单进程';
  const worker = path.join(HERE, 'syntax-check.mjs');
  const r = spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', worker],
    { input: JSON.stringify(groups), encoding: 'utf8', timeout: 180000 });
  let parsed = null;
  try { parsed = JSON.parse(String(r.stdout || '')); } catch (e) { parsed = null; }
  if (parsed && Array.isArray(parsed.bad)) {
    for (const b of parsed.bad) bad.push(b.file + ' → ' + (b.msg || '') + (b.line ? '（' + b.line + '）' : ''));
  } else {
    // 兜底：批量解析器起不来就退回逐文件 --check（慢、但结论一样）
    how = '逐文件兜底';
    for (const f of groups) {
      const rr = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
      if (rr.status !== 0) bad.push(rel(f) + ' → ' + (rr.stderr || '').split('\n').filter(Boolean).slice(-1)[0]);
    }
  }
  if (bad.length) add('语法', 'fail', bad.length + ' 个文件语法不过（' + how + '）', bad.slice(0, 20));
  else add('语法', 'ok', groups.length + ' 个文件语法全过（' + how + '解析）');
}

// ── 8. 元数据对齐：package.json 描述里的场景数与 scenarios\*.json 数量一致 ──────────────
function checkMeta(count) {
  const pkg = JSON.parse(read(path.join(SHELL, 'package.json')));
  const num = (pkg.description || '').match(/(\d+)\s*个场景|(\d+)\s*场景/);
  if (!num) add('元数据对齐', 'warn', 'package.json description 没写场景数，无法核对', []);
  else if (Number(num[1] || num[2]) !== count) add('元数据对齐', 'fail', 'description 写 ' + (num[1] || num[2]) + ' 个场景，实际 ' + count + ' 个', []);
  else add('元数据对齐', 'ok', 'package.json description 的场景数与 scenarios/ 一致（' + count + ' 个）');
}

// ── 9. 功能台登记表：每项都得有说明 / 动作 / 白名单脚本；症状表不许指向空卡 ──────────────
//    为什么：功能台是「点错就改真实文件」的地方，登记项写歪了界面不会报，只会静默少一张卡。
function checkFeatureDesk() {
  let desk;
  try { desk = req(path.join(SHELL, 'feature-console.js')); } catch (e) { add('功能台登记表', 'fail', 'feature-console.js 加载失败：' + e.message, []); return; }
  let o;
  try { o = desk.list(); } catch (e) { add('功能台登记表', 'fail', 'list() 抛错：' + e.message, []); return; }
  const bad = [];
  const groups = new Set(o.groups.map((g) => g.id));
  const ids = new Set();
  o.groups.forEach((g) => g.features.forEach((f) => {
    if (ids.has(f.id)) bad.push('功能 id 重复：' + f.id);
    ids.add(f.id);
    if (!groups.has(f.group)) bad.push(f.id + ' 的 group 不在 GROUPS：' + f.group);
    if (!f.name) bad.push(f.id + ' 缺 name');
    if (!f.plain || !String(f.plain).trim() || String(f.plain).trim().length < 8) bad.push(f.id + ' 的 plain 太短（一句话得说清这是什么）');
    if (!(f.actions || []).length) bad.push(f.id + ' 一个动作都没有');
    if (!(/^工具\\/.test(f.script) || /^外壳\\scripts\\/.test(f.script))) bad.push(f.id + ' 的脚本不在白名单目录（工具\\ 或 外壳\\scripts\\）：' + f.script);
    if (!f.ok) bad.push(f.id + ' 的脚本不存在：' + f.script);
    // 配置位：每项都得声明；plugin 必须能落到一个真实动作，none 必须说清为什么没有
    const cfg = f.cfg || {};
    if (['plugin', 'machine', 'external', 'none'].indexOf(cfg.kind) < 0) bad.push(f.id + ' 的 cfg.kind 非法：' + cfg.kind);
    if (cfg.kind === 'plugin') {
      if (!cfg.action) bad.push(f.id + ' 是 plugin 但没写 cfg.action');
      else if (!(f.actions || []).some((a) => a.id === cfg.action)) bad.push(f.id + ' 的 cfg.action 不在动作列表：' + cfg.action);
      if (!(cfg.fields || []).length) bad.push(f.id + ' 是 plugin 但 fields 为空');
      if (!cfg.source) bad.push(f.id + ' 是 plugin 但没写 source');
    }
    if (cfg.kind === 'none' && (!cfg.noWhy || String(cfg.noWhy).trim().length < 6)) bad.push(f.id + ' 是 none 但 noWhy 太短（得说清为什么没有配置项）');
    if ((cfg.kind === 'machine' || cfg.kind === 'external') && !cfg.source) bad.push(f.id + ' 是 ' + cfg.kind + ' 但没写 source');
    const acts = new Set();
    (f.actions || []).forEach((a) => {
      if (acts.has(a.id)) bad.push(f.id + ' 动作 id 重复：' + a.id);
      acts.add(a.id);
      if (!a.label || !String(a.label).trim()) bad.push(f.id + '.' + a.id + ' 缺按钮名');
      if (a.danger !== 'read' && a.danger !== 'write' && a.danger !== 'destructive') bad.push(f.id + '.' + a.id + ' 的 danger 值非法：' + a.danger);
      // okCodes：声明了就得是「非负整数数组」；写成单值 / 字符串 / 重复 / 含 0 都会被运行时清洗吞掉或语义冗余，提前拦下
      if (a.okCodes !== undefined) {
        if (!Array.isArray(a.okCodes)) bad.push(f.id + '.' + a.id + ' 的 okCodes 必须是数组：' + JSON.stringify(a.okCodes));
        else {
          if (a.okCodes.length > 6) bad.push(f.id + '.' + a.id + ' 的 okCodes 超过 6 个（运行时只取前 6 个）');
          const seenCodes = new Set();
          for (const c of a.okCodes) {
            if (!Number.isInteger(c) || c < 0) bad.push(f.id + '.' + a.id + ' 的 okCodes 元素非法（需非负整数）：' + JSON.stringify(c));
            if (seenCodes.has(c)) bad.push(f.id + '.' + a.id + ' 的 okCodes 重复：' + c);
            seenCodes.add(c);
            if (c === 0) bad.push(f.id + '.' + a.id + ' 的 okCodes 不必写 0（退出码 0 默认就算正常）');
          }
        }
      }
      (a.inputs || []).forEach((s) => {
        if (!s.key || !s.label) bad.push(f.id + '.' + a.id + ' 的输入项缺 key / label');
        if (['text', 'number', 'select', 'scene', 'memscene', 'file', 'dir'].indexOf(s.kind) < 0) bad.push(f.id + '.' + a.id + '.' + s.key + ' 的 kind 不认识：' + s.kind);
      });
    });
    (f.next || []).forEach((n) => {
      if (!n.ok) bad.push(f.id + ' 的「接着做」指向不存在的功能：' + n.id);
    });
    if (f.also && String(f.also).trim().length < 6) bad.push(f.id + ' 的 also 说明太短（得说清顶栏哪里也有）');
  }));
  const tri = o.triage || [];
  if (!tri.length) bad.push('症状表是空的（TRIAGE 至少留一条）');
  tri.forEach((t) => {
    if (!ids.has(t.feature)) bad.push('症状表指向不存在的功能：' + t.feature);
    else if (!t.ok) bad.push('症状表指向的脚本不在：' + t.feature);
  });
  if (bad.length) add('功能台登记表', 'fail', '违规 ' + bad.length + ' 条', bad);
  else add('功能台登记表', 'ok', (o.stats.features || 0) + ' 项 / ' + (o.stats.actions || 0) + ' 个动作 · 说明齐全 · 脚本都在白名单目录 · 配置位 ' + (o.cfgStats.plugin || 0) + '/' + (o.cfgStats.machine || 0) + '/' + (o.cfgStats.external || 0) + '/' + (o.cfgStats.none || 0) + ' · 症状表 ' + tri.length + ' 条都能落到卡上');
  // 自动发现：没声明也没手写的脚本要报出来（内部 / 已有入口只提示数量，不算违规）
  const un = o.unregistered || [];
  const open = un.filter((x) => !x.internal);
  if (open.length) add('未登记脚本', 'warn', open.length + ' 个脚本没进功能台（写一行 @功能台 声明，或到管理总览一键收进）', open.map((x) => x.script + ' — ' + x.reason));
  else add('未登记脚本', 'ok', '扫到的脚本都有归属：手写 / @功能台 声明 / 一键收进 / 内部入口（内部 ' + un.filter((x) => x.internal).length + ' 个）');
}

// ── 定时补偿判定：关机错过那一分钟后，重启还能不能补上（2026-11-24）──────────────
// 为什么单列：timerTick 原来靠 HH:MM 精确匹配，机器在计划那一分钟关着就永久漏；
//   这个纯函数把「今天这格 / 昨天那格」的判定固定下来，改逻辑先看这里。
function checkTimerCatchUp() {
  const { timerDecision, pruneTimerState } = req(path.join(SHELL, 'pet', 'cron-eval.js'));
  const bad = [];
  const task = { id: 'daily-memory-check', time: '09:30', enabled: true };
  const at = (h, m) => new Date(2026, 10, 24, h, m);   // 2026-11-24 本地时间
  let d;

  // ① 今天已过点、今天没跑 ⇒ 补今天这格
  d = timerDecision(task, at(10, 0), {});
  if (!d.run || d.mode !== 'due' || d.stateKey !== 'daily-memory-check@2026-11-24') bad.push('今天过点没跑却不补');
  // ② 今天这格已经跑过 ⇒ 不重复
  d = timerDecision(task, at(10, 0), { 'daily-memory-check@2026-11-24': 1 });
  if (d.run) bad.push('今天已跑还重复起进程');
  // ③ 今天还没到点、昨天已跑 ⇒ 等今天到点
  d = timerDecision(task, at(8, 0), { 'daily-memory-check@2026-11-23': 1 });
  if (d.run) bad.push('昨天跑过、今天没到点却提前跑');
  // ④ 今天还没到点、昨天那格漏了（有更早历史）⇒ 开机补一次
  d = timerDecision(task, at(8, 0), { 'daily-memory-check@2026-11-22': 1 });
  if (!d.run || d.mode !== 'catch-up-yesterday' || d.stateKey !== 'daily-memory-check@2026-11-24') bad.push('昨天漏跑却不补');
  // ⑤ 全新任务没有历史 ⇒ 今天没到点不凭空补昨天
  d = timerDecision(task, at(8, 0), {});
  if (d.run) bad.push('全新任务凭空补昨天');
  // ⑥ 补跑后把今天记成已跑 ⇒ 今天到点不再跑第二次
  const seen = { 'daily-memory-check@2026-11-22': 1, 'daily-memory-check@2026-11-24': 1 };
  d = timerDecision(task, at(9, 31), seen);
  if (d.run) bad.push('昨天补跑后今天到点又跑一次');
  // ⑦ 时间写坏 ⇒ 不起进程
  d = timerDecision({ id: 'x', time: '25:00' }, at(10, 0), {});
  if (d.run) bad.push('非法时间仍起进程');
  // ⑧ 状态裁剪：45 天前的旧键清掉，昨天保留
  const pruned = pruneTimerState({ 'a@2026-08-01': 1, 'a@2026-11-23': 1 }, at(10, 0), 45);
  if (!pruned['a@2026-11-23'] || pruned['a@2026-08-01']) bad.push('状态裁剪把该留/该删的弄反');

  // ⑨ 定时任务只尊重免打扰，不被 proactive=low 挡住（2026-11-24 实测旧逻辑每天被挡）
  const pet = req(path.join(SHELL, 'pet-settings.js'));
  const cfgLow = { persona: { proactive: 'low' }, quiet: { from: '23:30', to: '08:00', proactiveMaxPerHour: 2 } };
  const q1 = pet.proactiveGate(cfgLow, { quietOnly: true, now: new Date(2026, 10, 24, 10, 0) });
  if (!q1.ok) bad.push('定时任务在非免打扰时段仍被「少吭声」挡住');
  const q2 = pet.proactiveGate(cfgLow, { quietOnly: true, now: new Date(2026, 10, 24, 3, 0) });
  if (q2.ok) bad.push('定时任务在免打扰时段没被拦住');

  // ⑩ 起进程后还没收尾（pending）：窗口内不重复起；超过 15 分钟视为上次没收尾，补跑
  const now = at(10, 0).getTime();
  d = timerDecision(task, at(10, 0), { 'daily-memory-check@2026-11-24': { pending: true, at: now - 2 * 60 * 1000, pid: 999999 } });
  if (d.run) bad.push('pending 还在窗口内却重复起进程');
  d = timerDecision(task, at(10, 0), { 'daily-memory-check@2026-11-24': { pending: true, at: now - 20 * 60 * 1000, pid: 999999 } });
  if (!d.run) bad.push('pending 超过 15 分钟却不补跑');

  // ⑪ 子进程失败：10 分钟内不重复；过了窗口补一次（mode=retry）
  d = timerDecision(task, at(10, 0), { 'daily-memory-check@2026-11-24': { ok: false, at: now - 2 * 60 * 1000, code: 1 } });
  if (d.run) bad.push('失败才过 2 分钟就重试');
  d = timerDecision(task, at(10, 0), { 'daily-memory-check@2026-11-24': { ok: false, at: now - 20 * 60 * 1000, code: 1 } });
  if (!d.run || d.mode !== 'retry') bad.push('失败过 20 分钟却不重试');

  // ⑫ 新格式的完成态（{ok:true}）与旧数字时间戳一样，不重复
  d = timerDecision(task, at(10, 0), { 'daily-memory-check@2026-11-24': { ok: true, at: now, code: 0 } });
  if (d.run) bad.push('ok:true 的完成态仍重复起进程');

  // ⑬ 状态裁剪不能把新格式对象丢掉
  const prunedObj = pruneTimerState({ 'a@2026-11-23': { ok: true, at: now, code: 0 } }, at(10, 0), 45);
  if (!prunedObj['a@2026-11-23'] || typeof prunedObj['a@2026-11-23'] !== 'object') bad.push('裁剪把新格式完成态丢了');

  if (bad.length) add('定时补偿判定', 'fail', '违规 ' + bad.length + ' 条', bad);
  else add('定时补偿判定', 'ok', '今天过点补今天 · 昨天漏跑开机补一次 · 今天已跑不重复 · pending/失败可重试 · 非法时间不派 · 45 天裁剪 · 定时任务只避免打扰');
}

// ── 换会话交接闸门：唯一实现 + 生产/消费契约（2026-11-20）─────────────────────
// 为什么单列：2026-11-20 的假失败（面板交接刚写、§〇 停在前一天 ⇒ 退出码 3）就是没有测试盯这个口径。
//   这里锁死四件事：① 面板交接新鲜即可；② 收据放行不看墙钟；③ 收据不能掩盖缺文件/空文件；
//   ④ 生产方（handoff-switch-session.mjs）与消费方（switch-session.mjs / sessions.mjs）必须同源，不许再各写一套。
function checkHandoffGate() {
  const bad = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-gate-'));
  const dsh = path.join(tmp, 'dsh');
  const scene = '测试场景';
  const panel = 'p1';
  const so = path.join(dsh, '场景记忆', scene, '场景私有记忆.md');
  const pf = path.join(dsh, '场景记忆', scene, '面板交接', panel + '.md');
  fs.mkdirSync(path.dirname(pf), { recursive: true });
  fs.writeFileSync(so, '§〇 正文');
  fs.writeFileSync(pf, '面板交接正文');
  const now = Date.now();
  const old = new Date(now - 3 * 3600 * 1000);
  const freshT = new Date(now - 5 * 60 * 1000);
  const setT = (p, t) => fs.utimesSync(p, t, t);
  try {
    // ① 两份都超 2 小时、无收据 ⇒ 必须拦（手工 CLI 的硬规矩）
    setT(so, old); setT(pf, old);
    const r1 = evaluateHandoff(so, { dshHome: dsh, panelId: panel, now });
    if (r1.ok) bad.push('两份都超 2 小时却放行');
    // ② 面板交接刚写、§〇 旧 ⇒ 放行（2026-11-20 的真实故障场景）
    setT(pf, freshT);
    const r2 = evaluateHandoff(so, { dshHome: dsh, panelId: panel, now });
    if (!r2.ok || path.basename(r2.file) !== panel + '.md') bad.push('面板交接刚写却仍被拦（假失败回归）');
    // ③ 收据 + 两份都旧 ⇒ 放行（按钮流程 1/3 刚写完并过了 check）
    setT(so, old); setT(pf, old);
    const r3 = evaluateHandoff(so, { dshHome: dsh, panelId: panel, receipt: true, now });
    if (!r3.ok) bad.push('带收据却仍被墙钟拦');
    // ④ 收据不能掩盖缺文件：两份都不存在 ⇒ 仍要拦
    const r4 = evaluateHandoff(path.join(dsh, '场景记忆', '不存在', '场景私有记忆.md'), { dshHome: dsh, panelId: 'p2', receipt: true, now });
    if (r4.ok) bad.push('收据掩盖了缺文件');
    // ⑤ 空文件 = 没写：写失败留下 0 字节不能算
    const emptySo = path.join(dsh, '场景记忆', '空场景', '场景私有记忆.md');
    fs.mkdirSync(path.dirname(emptySo), { recursive: true });
    fs.writeFileSync(emptySo, '');
    const r5 = evaluateHandoff(emptySo, { dshHome: dsh, panelId: 'p3', now });
    if (r5.ok) bad.push('空文件被当成写好');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 清理失败不影响结论 */ }
  }
  // 契约扫描：改脚本时若把收据/统一判定拆掉，这里必须报 ✗（别等用户点到才发现）
  const producer = read(path.join(TOOLS, 'handoff-switch-session.mjs'));
  const consumers = [
    ['switch-session.mjs', read(path.join(SHELL, 'scripts', 'switch-session.mjs'))],
    ['sessions.mjs', read(path.join(SHELL, 'scripts', 'sessions.mjs'))],
  ];
  if (!/args\.push\(RECEIPT_FLAG\)/.test(producer)) bad.push('handoff-switch-session.mjs 没把收据传给换会话.mjs');
  for (const [name, src] of consumers) {
    if (!/evaluateHandoff\(/.test(src)) bad.push(name + ' 没用 工具\\handoff-gate.mjs 的统一判定');
    if (!/RECEIPT_FLAG/.test(src)) bad.push(name + ' 不认收据 ' + RECEIPT_FLAG);
  }
  if (bad.length) add('换会话交接闸门', 'fail', '交接判定回归/契约漂移 ' + bad.length + ' 处', bad);
  else add('换会话交接闸门', 'ok', '判定唯一实现 · 面板交接优先 · 收据放行 · 缺文件/空文件仍拦 · 生产消费同源');
}

// ── 分层口径：手不许替大脑做决定（2026-11-25）───────────────────────────
// 为什么单列：这套工作台分「大脑 / 手 / 性格 / 人」四层（doc\分层设计理念.md）。
//   场景 SKILL 是写给"手"看的，一旦里面出现「我挑 / 我决定 / 这不归我管」，
//   AI 就会在业务场景里越位决策，或把活推回给用户——这轮就是靠人肉复查才发现的。
//   四类越位句式锁成红灯；「你是手」这条正向口径缺了只报 warning（SKILL 可能整体重写）。
const LAYER_BAD = [
  { re: /不归我管/, why: '把活推回去（跨场景任务应派给该场景）' },
  { re: /你去(那个|别的|其他)场景/, why: '把活推回去（应派给该场景）' },
  { re: /(我|自己)(来)?(挑|选|决定)(了|看|学|做|这条|哪条|一条)/, why: '手替大脑做决定（应取回候选等大脑定）' },
  { re: /我说了算/, why: '手替大脑做决定' },
  { re: /不用问(他|她|用户|主人)/, why: '该回执却自作主张' },
  { re: /默认选(一个|一条)/, why: '多候选应回执，不默认挑' },
  { re: /自己决定(就|吧|看|算)/, why: '手替大脑做决定' },
]
const LAYER_NEG = /别|不要|不许|不准|不能|勿|⛔/   // 「别自己选」这类规劝不算越位
const HAND_SCENES = ['life', 'code-dev', 'memory', 'pc-cleanup', 'self-review']

function checkLayerWords() {
  const bad = []
  const warn = []
  const skills = path.join(REPO, '12-源码照搬', '引擎数据', '.dsh', 'skills')
  let scanned = 0
  try {
    for (const d of fs.readdirSync(skills, { withFileTypes: true })) {
      if (!d.isDirectory()) continue
      const f = path.join(skills, d.name, 'SKILL.md')
      if (!fs.existsSync(f)) continue
      scanned++
      const text = read(f)
      text.split(/\r?\n/).forEach((line, i) => {
        for (const b of LAYER_BAD) {
          if (!b.re.test(line)) continue
          if (LAYER_NEG.test(line)) continue
          bad.push(d.name + '/SKILL.md:' + (i + 1) + ' ' + b.why + ' → ' + line.trim().slice(0, 60))
          break   // 同一行只报第一条，别重复刷屏
        }
      })
      if (HAND_SCENES.includes(d.name) && !/你是手/.test(text)) {
        warn.push(d.name + '/SKILL.md 没写「你是手，不是大脑」')
      }
    }
  } catch (e) {
    bad.push('扫 SKILL 失败：' + e.message)
  }
  // 理念文档与入口：删了或没接到入口，等于规矩丢失
  const doc = path.join(REPO, 'doc', '分层设计理念.md')
  if (!fs.existsSync(doc)) bad.push('doc\\分层设计理念.md 不见了')
  const agentsF = path.join(REPO, 'AGENTS.md')
  if (!fs.existsSync(agentsF) || !/分层理念/.test(read(agentsF))) bad.push('AGENTS.md 没接「分层理念」入口')
  // 性格分叉回归（2026-11-30）：通道只做传输，不许借「社交回复规范」再写一套语气
  //   真源只有人格卡（设置.json persona.speech）；这条红了 = 微信/QQ 里说话不像她。
  for (const f of [path.join(REPO, '12-源码照搬', '插件', '社交策略', 'index.js'), path.join(SHELL, 'social-reply.js')]) {
    if (!exists(f)) { bad.push(rel(f) + ' 不见了'); continue }
    const src = read(f)
    if (/- 语气：|global\.tone|p\.global\.tone/.test(src)) bad.push(rel(f) + ' 又在通道规范里写语气（口吻只归人格卡）')
  }
  if (bad.length) add('分层口径', 'fail', '越位写法 / 理念丢失 ' + bad.length + ' 处', bad)
  else if (warn.length) add('分层口径', 'warn', '句式干净（' + scanned + ' 份 SKILL），' + warn.length + ' 份缺「你是手」', warn)
  else add('分层口径', 'ok', scanned + ' 份 SKILL 无越位写法 · ' + HAND_SCENES.length + ' 份业务场景都有「你是手」· 通道规范不再写语气 · 理念文档与入口在位')
}

// ── 桌宠身体：dsh-pet 源码在位 / 路由段对齐 / 令牌头 / 设置字段（2026-11-27）──────────
// 为什么单列：身体从「引擎插件」改成「壳托管独立模式」后，三处最容易静默退化成不可用——
//   源码目录被挪走、上游换版本换了路由段、客户端只带 ?token= 不带 x-dsh-pet-token。
function checkPet() {
  const bad = [];
  const warn = [];
  const procFile = path.join(SHELL, 'pet-process.js');
  const bodyFile = path.join(SHELL, 'pet-body.js');
  const vendor = path.join(path.dirname(SHELL), '桌宠', 'dsh-pet');
  if (!exists(procFile)) bad.push('外壳\\pet-process.js 不见了（壳托管独立模式没进程面）');
  else {
    const src = read(procFile);
    if (!/ROUTE_SEGMENT\s*=\s*'\/dsh-pet-7340'/.test(src)) bad.push('pet-process.js 的 ROUTE_SEGMENT 与上游 dsh-pet 服务端路由段不一致');
    if (!/x-dsh-pet-token/.test(read(bodyFile) || '')) bad.push('pet-body.js 没带 x-dsh-pet-token（独立模式的写操作会 403）');
  }
  if (!exists(path.join(vendor, 'lib', 'standalone.js'))) bad.push('dsh-pet 源码没落盘：12-源码照搬\\桌宠\\dsh-pet\\lib\\standalone.js');
  else {
    let pkg = {};
    try { pkg = JSON.parse(read(path.join(vendor, 'package.json'))); } catch (e) { bad.push('dsh-pet package.json 解析失败：' + e.message); }
    if (!pkg.version) bad.push('dsh-pet package.json 没有 version');
    if (!pkg.dsh || !pkg.dsh.compatibility) warn.push('dsh-pet 没声明 dsh.compatibility（引擎插件方式无法核对）');
    let webmOk = false;
    try { webmOk = fs.readdirSync(path.join(vendor, 'assets', 'webm')).some((n) => /\.webm$/.test(n)); } catch (e) { webmOk = false; }
    if (!webmOk) warn.push('assets\\webm 是空的（动画会缺，跑 工具\\pet-body.mjs install）');
    if (!fs.existsSync(path.join(vendor, 'node_modules', 'zod'))) warn.push('生产依赖没装（跑 工具\\pet-body.mjs install）');
  }
  try {
    const dft = JSON.parse(read(path.join(SHELL, 'pet', 'settings.default.json')));
    const b = dft.body || {};
    if (!b.mode) bad.push('settings.default.json 的 body 缺 mode');
    if (typeof b.port !== 'number') bad.push('settings.default.json 的 body 缺 port（0 = 用 工具\\machine-config.mjs 的默认口）');
    if (b.autoRestart === undefined) bad.push('settings.default.json 的 body 缺 autoRestart');
  } catch (e) { bad.push('settings.default.json 解析失败：' + e.message); }
  const mainSrc = read(path.join(SHELL, 'main.js'));
  // 2026-12-01：桌宠的 15 个通道搬到 ipc/pet.js，通道检查要同时认两处（否则搬完必然误报）
  // 2026-12-01 批 22：身体桥 / ticker / 说话 / 右键菜单 / 通知整段搬进 pet-body-service.js，再扩一处
  const petChSrc = mainSrc + '\n' + read(path.join(SHELL, 'ipc', 'pet.js')) + '\n' + read(path.join(SHELL, 'pet-body-service.js')) + '\n' + read(path.join(SHELL, 'webai-bridge.js'));
  if (!/petProc\(\).ensure\(/.test(petChSrc)) bad.push('main.js 没走 桌宠进程 的 ensure（身体不会被壳拉起）');
  if (!/petProcSvc\.stopSync\(\)/.test(petChSrc)) bad.push('main.js 退出时没 stopSync（会留下孤儿桌宠进程）');
  // P0–P2 收敛：菜单补丁 / 工作台菜单去重 / 人格待办 / 社交回声
  const patchFile = path.join(path.dirname(SHELL), '桌宠', 'patch', 'workbench-menu.mjs');
  if (!exists(patchFile)) bad.push('工作台菜单补丁不见了：桌宠\\patch\\workbench-menu.mjs');
  else if (!/workbench|DSH_PET_WORKBENCH/.test(read(patchFile))) bad.push('工作台菜单补丁没写工作台标志');
  if (!/DSH_PET_WORKBENCH/.test(read(procFile) || '')) bad.push('pet-process.js 没注入 DSH_PET_WORKBENCH');
  if (!/SKIP_SCENE_IDS/.test(petChSrc)) bad.push('buildPetMenu 没跳过 console/pet 重复项（菜单会回到 11 项）');
  if (/map\['对话'\] = map\['人格会话'\]/.test(petChSrc)) bad.push('buildPetMenu 又把「对话」接成打开人格场景窗口了（对话应是输入框）');
  if (!/petChatBridgeUrl\(\)/.test(petChSrc)) bad.push('main.js 没把 /pet/chat 地址传给桌面身体（输入框会退回未配置的原生 AI）');
  if (!/u === '\/pet\/chat'/.test(petChSrc)) bad.push('main.js 的 webAiServer 没开 /pet/chat 路由（对话输入框发不出去）');
  if (!/Access-Control-Allow-Origin/.test(petChSrc)) bad.push('main.js 的 /pet/chat 没给 CORS（dsh-pet 从 file:// 渲染端起 fetch 会被浏览器拦掉）');
  const menuPatchSrc = exists(patchFile) ? read(patchFile) : '';
  if (!/tools\.push\(\{ label: .*对话.*action: .*chat.*\}/.test(menuPatchSrc)) bad.push('工作台菜单补丁没把「对话」留成本地输入框（会弹未配置的原生 AI 或另开窗口）');
  if (!/baseUrl:.*chatUrl.*pet\/chat/.test(menuPatchSrc)) bad.push('工作台菜单补丁没把对话提交地址指到 /pet/chat');
  if (/clickLabel: '人格会话'|leaf\.clickLabel \|\| leaf\.label/.test(menuPatchSrc)) bad.push('工作台菜单补丁还留着 clickLabel（对话已改本地输入框，不该再借人格会话 label 上报）');
  if (!/readPersonaTodo/.test(petChSrc)) bad.push('main.js 没接 _待办.md（人格待办真源没接顶栏）');
  const socialFile = path.join(SHELL, 'pet-social-echo.js');
  if (!exists(socialFile)) bad.push('pet-social-echo.js 不见了（社交通道消息不会冒泡）');
  else {
    const soc = read(socialFile);
    if (!/role !== 'them'/.test(soc)) bad.push('社交通道回声没按 role 区分进站消息');
    if (!/role === 'her' && c\.outgoing/.test(soc)) bad.push('社交通道回声没按 outgoing 放行她发出去的回复');
    if (!/speak: false/.test(soc)) bad.push('社交通道回声没关 TTS（会双嗓子）');
  }
  // 人格 / 关系 / 情绪同步：工作台 persona → dsh-pet 的 name + whisperPrompt；
  // 不允许把 dsh-pet 独有的 workStatusTexts / sleep*Texts 丢掉，也不允许 PUT /config 走 save.ts 白名单。
  const personaFile = path.join(SHELL, 'pet-persona.js');
  if (!exists(personaFile)) bad.push('pet-persona.js 不见了（人格 / 好感 / 熟悉 / 情绪不会同步到桌面身体）');
  else {
    const ps = read(personaFile);
    if (!/whisperPrompt/.test(ps)) bad.push('pet-persona.js 没写 whisperPrompt（dsh-pet 读不到工作台人格）');
    if (!/relationSnapshot|relationBlock/.test(ps)) bad.push('pet-persona.js 没接关系 / 情绪快照');
    if (/target\.workStatusTexts\s*=/.test(ps)) bad.push('pet-persona.js 在覆盖 dsh-pet 独有的 workStatusTexts（应只改 name + whisperPrompt）');
    if (!/\.bak/.test(ps)) bad.push('pet-persona.js 写 main-config.jsonc 前没留 .bak');
  }
  if (!/petPersona\.sync\(/.test(petChSrc)) bad.push('main.js 启动/保存性格时没调用 petPersona.sync（桌面身体会读旧人格）');
  if (!/pet:persona-sync/.test(petChSrc)) bad.push('main.js / ipc/pet.js 没挂 pet:persona-sync（设置面板无法手动同步）');
  if (!/pet:body-open-settings/.test(petChSrc)) bad.push('main.js / ipc/pet.js 没挂 pet:body-open-settings（设置页只能裸开，会 chat HTTP 403）');
  const preloadSrc = read(path.join(SHELL, 'preload.js'));
  // 2026-12-07：桌宠设置 / 形象弹窗已拆到 renderers-pet-settings.js，契约扫描要跟过去
  const gitRenderer = read(path.join(SHELL, 'renderer', 'renderers-git.js'))
    + '\n' + read(path.join(SHELL, 'renderer', 'renderers-pet-settings.js'));
  // 形象面板：右侧按钮 → openPetAppearance；所有外观字段走 pet:appearance-get/set；
  // 只改 display/size/position/fixed/font/clickSound/confine，不碰人格与台词。
  const lookFile = path.join(SHELL, 'pet-appearance.js');
  if (!exists(lookFile)) bad.push('pet-appearance.js 不见了（形象面板没有数据面）');
  else {
    const ls = read(lookFile);
    if (!/before-appearance/.test(ls)) bad.push('pet-appearance.js 写 main-config.jsonc 前没留 .before-appearance');
    if (/target\.whisperPrompt\s*=/.test(ls)) bad.push('pet-appearance.js 不应碰 whisperPrompt（人格归 pet-persona.js）');
    if (!/display|sizePercent|fixedEnabled|font/.test(ls)) bad.push('pet-appearance.js 没接形象字段');
  }
  if (!/pet:appearance-get/.test(petChSrc) || !/pet:appearance-set/.test(petChSrc)) bad.push('main.js / ipc/pet.js 没挂 pet:appearance-get/set（形象面板读不到 / 存不了）');
  // 动作导演：空闲时按情绪 / 作息选动作；工作状态仍归 work-status，不能被随机链或导演抢。
  const behaviorFile = path.join(SHELL, 'pet-behavior.js');
  if (!exists(behaviorFile)) bad.push('pet-behavior.js 不见了（桌面动作不会按情绪 / 作息变化）');
  else {
    const bh = req(behaviorFile);
    if (typeof bh.createDirector !== 'function') bad.push('pet-behavior.js 没导出 createDirector');
    if (!/petBehavior\.createDirector\(/.test(petChSrc)) bad.push('main.js 没启动动作导演（动作仍只会走 dsh-pet 随机链）');
    if (!/body\.anim\(/.test(read(path.join(SHELL, 'pet-behavior.js')))) bad.push('动作导演没走 body.anim（不会真正点播动作）');
    if (!/anim:\s*anim/.test(read(bodyFile) || '') || !/\/anim\?pet=.*surface=desktop/.test(read(bodyFile) || '')) bad.push('pet-body.js 没暴露 anim 或没带 surface（动作导演发不出 /anim）');
    // 动作名必须落在 assets/webm 的真实文件里；错名会被 dsh-pet /anim 拒绝。
    try {
      const webm = new Set(fs.readdirSync(path.join(vendor, 'assets', 'webm')).map((n) => n.replace(/\.webm$/, '')));
      for (const name of Object.keys(bh.MOOD_ACTIONS).reduce((all, k) => all.concat(bh.MOOD_ACTIONS[k]), [])
        .concat(bh.NIGHT_ACTIONS, bh.MORNING_ACTIONS, bh.LUNCH_ACTIONS, bh.DINNER_ACTIONS, bh.LATE_ACTIONS)) {
        if (!webm.has(name)) bad.push('动作导演用了不存在的动作：' + name);
      }
      for (const name of (Array.isArray(bh.ACTION_NAMES) ? bh.ACTION_NAMES : [])) {
        if (!webm.has(name)) bad.push('动作表用了不存在的动作：' + name);
      }
      for (const rule of (Array.isArray(bh.ACTION_INTENTS) ? bh.ACTION_INTENTS : [])) {
        if (!webm.has(rule.anim)) bad.push('动作意图「' + rule.id + '」指向不存在的动作：' + rule.anim);
      }
    } catch (e) { warn.push('动作池无法核对 assets/webm：' + e.message); }
    // 作息边界：23:40 夜间、08:45 晨间、12:00 午间、18:00 晚间。
    const cfg = { quiet: { from: '23:30', to: '08:00' }, speak: { wakeFrom: '08:30', wakeTo: '00:30' } };
    if (bh.phaseOf(cfg, new Date(2026, 10, 27, 23, 40)) !== 'night') bad.push('动作导演 23:40 不是夜间');
    if (bh.phaseOf(cfg, new Date(2026, 10, 27, 8, 45)) !== 'morning') bad.push('动作导演 08:45 不是晨间');
    if (bh.phaseOf(cfg, new Date(2026, 10, 27, 12, 0)) !== 'lunch') bad.push('动作导演 12:00 不是午间');
    if (bh.phaseOf(cfg, new Date(2026, 10, 27, 18, 0)) !== 'dinner') bad.push('动作导演 18:00 不是晚间');
    if (bh.normalizeMood({ label: '烦躁', intensity: 4 }).label !== '平静') bad.push('动作导演把低强度情绪当成高情绪');
    if (bh.normalizeMood({ label: '烦躁', intensity: 40 }).label !== '烦躁') bad.push('动作导演没接住高强度情绪');
    // 身体命令按“类型”认，不是单个短语：歇着 / 休息 / 困 / 累 / 躺 / 眯 / 安静 都归 rest；
    // 起来 / 醒 / 起床 / 别睡 / 干活 都归 wake；第一人称自述和状态问句不能误触。
    if (typeof bh.commandOf !== 'function') bad.push('pet-behavior.js 没导出 commandOf');
    else {
      const cases = [
        ['歇着吧', 'rest'], ['歇着了', 'rest'], ['你歇会儿', 'rest'], ['去睡', 'rest'],
        ['睡觉', 'rest'], ['困了', 'rest'], ['你累了吧', 'rest'], ['没精神', 'rest'],
        ['安静点', 'rest'], ['别动了', 'rest'], ['停一下', 'rest'], ['你还不睡？', 'rest'],
        ['咱们歇会儿', 'rest'],
        ['起来吧', 'wake'], ['醒醒', 'wake'], ['起床', 'wake'], ['别睡了', 'wake'],
        ['别休息了', 'wake'], ['不要睡了', 'wake'], ['该干活了', 'wake'], ['动起来', 'wake'],
        ['我有点想歇着', null], ['我困了', null], ['我累了', null], ['你困了吗', null],
        ['你睡了吗', null], ['你起来了吗', null], ['别起来', null],
        ['我昨天qq给你发消息了，你不理我', null], ['困难', null]
      ];
      for (const [text, want] of cases) {
        const got = bh.commandOf(text);
        if (got !== want) bad.push('身体意图「' + text + '」=> ' + got + '，应为 ' + want);
      }
      if (!Array.isArray(bh.BODY_INTENTS) || bh.BODY_INTENTS.length < 2) bad.push('pet-behavior.js 没导出 BODY_INTENTS 类型表');
      if (typeof bh.intentOf !== 'function') bad.push('pet-behavior.js 没导出 intentOf（动作命令接不上）');
      else {
        const actionCases = [
          ['跳个舞吧', '轻快摇摆舞'], ['给我跳一个', '轻快摇摆舞'], ['唱首歌', '悠闲哼歌'],
          ['放个烟花', '放烟花'], ['吃西瓜', '吃西瓜'], ['打个哈欠', '哈欠连天'],
          ['照镜子', '照镜子'], ['变魔术', '扑克魔术'], ['庆祝一下', '工作状态-雀跃庆祝'],
          ['工作状态-雀跃庆祝', '工作状态-雀跃庆祝'],
          ['我想吃西瓜', null], ['你会跳舞吗', null], ['我有点想歇着', null]
        ];
        for (const [text, want] of actionCases) {
          const got = bh.intentOf(text);
          const anim = got && got.kind === 'action' ? got.anim : null;
          if (anim !== want) bad.push('动作意图「' + text + '」=> ' + anim + '，应为 ' + want);
        }
      }
      if (!Array.isArray(bh.ACTION_NAMES) || bh.ACTION_NAMES.length < 100) bad.push('pet-actions.js 没导出完整动作名表');
      if (!Array.isArray(bh.ACTION_INTENTS) || bh.ACTION_INTENTS.length < 20) bad.push('pet-actions.js 没导出动作语义表');
      // 手动动作保护：输入框点播后导演要暂停自动点播；busy / 非 idle 分支只能改 nextAt，
      // 不能把这个保护窗口清掉，否则“跳个舞”刚起势就被待机动作盖掉。
      if (typeof bh.MANUAL_HOLD_MS !== 'number' || bh.MANUAL_HOLD_MS < 20000) bad.push('pet-behavior.js 没导出足够长的 MANUAL_HOLD_MS');
      if (!/if \(now < manualUntil\) return;/.test(read(behaviorFile))) bad.push('动作导演没有 manualUntil 保护窗口（手动动作会被自动点播盖掉）');
      if (!/(?:petBehaviorDirector|getBehaviorDirector\(\))\.noteManualAction\(bodyIntent\.anim/.test(petChSrc)) bad.push('main.js 的手动动作没通知导演加保护窗口');
      if (typeof bh.createDirector === 'function') {
        const dir = bh.createDirector({
          body: { anim: async function () { return { ok: true }; } },
          tickMs: 600000,
          startDelayMs: 600000,
        });
        const started = Date.now();
        dir.noteManualAction('轻快摇摆舞', bh.MANUAL_HOLD_MS);
        const st = dir.state();
        if (st.lastAction !== '轻快摇摆舞') bad.push('手动动作保护没写进导演 lastAction（下一拍可能重播）');
        if (st.manualUntil - started < bh.MANUAL_HOLD_MS - 1000) bad.push('手动动作保护窗口没有落到 manualUntil');
        if (st.nextAt < st.manualUntil) bad.push('手动动作保护窗口没有把 nextAt 推到窗口之后');
        dir.stop();
      }
    }
    if (!exists(path.join(SHELL, 'pet-actions.js'))) bad.push('pet-actions.js 不见了（动作名 / 语义别名没真源）');
    if (!/body\.sleep\(/.test(read(behaviorFile)) || !/body\.wake\(/.test(read(behaviorFile))) bad.push('动作导演没接 sleep / wake（命令只会写日志）');
    if (!/body\.anim\(command\.anim\)/.test(read(behaviorFile))) bad.push('动作导演没接动作命令');
    if (!/sleep\?pet=.*surface=desktop/.test(read(bodyFile) || '') || !/wake\?pet=.*surface=desktop/.test(read(bodyFile) || '')) bad.push('pet-body.js 没暴露 sleep / wake 或没带 surface');
    if (!/if \(resting\) return \{ ok: false, reason: 'resting' \}/.test(read(bodyFile) || '')) bad.push('pet-body.js 的 say 没拦休息态（任务气泡会把睡姿叫醒）');
    if (!/正在休息，跳过气泡/.test(petChSrc)) bad.push('main.js 的 speakPetText 没拦休息态');
    if (!/petBehavior\.commandOf\(/.test(petChSrc) || !/petBehavior\.intentOf\(/.test(petChSrc) || !/(?:petBodyClient|getBodyClient\(\))\.sleep\(/.test(petChSrc)) bad.push('main.js 的对话入口没接身体命令（桌面输入“歇着吧”仍会投给大脑）');
  }
  if (!/appearanceGet/.test(preloadSrc) || !/appearanceSet/.test(preloadSrc)) bad.push('preload.js 没暴露 appearanceGet/appearanceSet');
  if (!/openPetAppearance/.test(gitRenderer)) bad.push('renderers-git.js 没实现 openPetAppearance');
  // 上游监控：只查形象 / 动作，不自动覆盖本地；壳要真的定时跑它。
  const upstreamFile = path.join(path.dirname(SHELL), '工具', 'pet-upstream-monitor.mjs');
  if (!exists(upstreamFile)) bad.push('pet-upstream-monitor.mjs 不见了（上游形象 / 动作更新没人看）');
  else {
    const us = read(upstreamFile);
    if (!/PC2005-cloud\/dsh-pet/.test(us)) bad.push('上游监控没指向 PC2005-cloud/dsh-pet');
    if (!/assets\/webm/.test(us) || !/assets\/pic/.test(us)) bad.push('上游监控没筛 assets/webm 与 assets/pic');
    if (!/--stage/.test(us) || !/manifest\.json/.test(us)) bad.push('上游监控没有 --stage / manifest（素材只能看不能暂存）');
    if (!/上游监控\.json/.test(us)) bad.push('上游监控没落状态文件（无法判断上次检查）');
    if (!/PET_UPSTREAM_TOOL/.test(petChSrc) || !/startPetUpstreamWatch\(/.test(petChSrc)) bad.push('main.js 没启动上游监控（只能手动查）');
    if (!/newRelevant/.test(petChSrc)) bad.push('main.js 没只按 newRelevant 提示（会把历史变更反复弹）');
  }
  const petScene = read(path.join(SHELL, 'scenarios', 'pet.json'));
  if (!/openPetAppearance/.test(petScene)) bad.push('pet.json 右侧工具栏没接「形象」按钮');
  if (!/bodyPersonaSync/.test(preloadSrc)) bad.push('preload.js 没暴露 bodyPersonaSync');
  if (!/bodyOpenSettings/.test(preloadSrc)) bad.push('preload.js 没暴露 bodyOpenSettings');
  if (!/bodyPersonaSync/.test(gitRenderer)) bad.push('设置面板没接「同步人格与关系」按钮');
  if (!/bodyOpenSettings/.test(gitRenderer)) bad.push('设置面板没接「打开设置页」按钮');
  if (bad.length) add('桌宠身体接入', 'fail', '违规 ' + bad.length + ' 条', bad);
  else if (warn.length) add('桌宠身体接入', 'warn', '结构在位，' + warn.length + ' 项待补', warn);
  else add('桌宠身体接入', 'ok', 'dsh-pet 源码在位 · 路由段 / 令牌头 / 设置字段 / 壳启停都对齐');
}

// ── 路由口径：一个 agent 多工位 · routes 只能归工位，不能派给独立会话（2026-11-30）────
// 为什么单列：2026-11-27 合并成一个 agent 后，同步路由表的那一步漏了 ——
//   生活 / 程序开发·工作区 / 本地电脑 / 自我复盘 / 记忆 五条 route 仍写着 to=<旧会话标题>，
//   桌宠一认就真的派进旧独立会话（一个 agent 长出五个分身）。这里把「不许有独立会话目标」锁成红灯。
function checkRoutes() {
  const bad = []
  const readJson = (p) => { try { return JSON.parse(read(p).replace(/^\uFEFF/, '')) } catch { return null } }
  const mainId = (() => {
    const pet = readJson(path.join(SHELL, 'scenarios', 'pet.json'))
    const panel = pet && Array.isArray(pet.panels) ? pet.panels.find((x) => x && x.id === 'pet-ai') : null
    return String((panel && panel.sessionId) || '')
  })()
  const files = [
    // 入库模板：换机器 / 新装都从它起，必须干净
    [path.join(SHELL, 'pet', 'settings.default.json'), true],
    // 本机运行配置：可能在，也可能还没生成
    [path.join(SHELL, 'data', 'pet', '设置.json'), false]
  ]
  for (const [file, template] of files) {
    if (!exists(file)) continue
    const j = readJson(file)
    if (!j || !Array.isArray(j.routes)) { bad.push(rel(file) + ' 读不到 routes'); continue }
    j.routes.forEach((r, i) => {
      const to = String((r && r.to) || '').trim()
      if (!to) {
        if (!String((r && r.scene) || '').trim()) bad.push(rel(file) + ' routes[' + i + '] 没写 scene（归哪个工位看不出来）')
        return
      }
      if (!template && mainId && to === mainId) return          // 指回主会话 = 自己，算合规
      if (!template && to === '胡闹的大肥鱼') return
      bad.push(rel(file) + ' routes[' + i + '] to=「' + to + '」——一个 agent 多工位，不许派给独立会话')
    })
  }
  if (bad.length) add('路由口径', 'fail', 'routes 仍指向独立会话 / 缺工位名 ' + bad.length + ' 处', bad)
  else add('路由口径', 'ok', '模板与本机 routes 都只归工位（to 为空，或指回主会话），没有独立会话目标')
}

// ── 跑 ───────────────────────────────────────────────────────────────────────────────
const want = (k) => !ONLY || ONLY.includes(k);
let types = new Set();
let count = 0;
try {
  if (want('ports')) checkPorts();
  if (want('outbound')) { checkOutbound(); checkSafetyShape(); }
  if (want('catch')) checkCatch();
  if (want('ipc')) { checkIpc(); checkIpcCtxOrder(); }
  const sc = checkScenarios();
  types = sc.types; count = sc.scenarioCount;
  if (want('renderers')) checkRenderers(types);
  if (want('mainSize')) checkMainSize();
  if (want('icons')) checkIcons();
  if (want('timers')) checkTimerCatchUp();
  if (want('pet')) checkPet();
  if (want('handoff')) checkHandoffGate();
  if (want('layers')) checkLayerWords();
  if (want('routes')) checkRoutes();
  if (want('syntax')) checkSyntax();
  if (want('meta')) checkMeta(count);
  if (want('features')) checkFeatureDesk();
} catch (e) {
  add('脚本自身', 'fail', '测试脚本异常：' + e.message, [String(e.stack || '').split('\n')[1] || '']);
}

const fails = results.filter((r) => r.level === 'fail');
const warns = results.filter((r) => r.level === 'warn');
if (JSON_OUT) {
  console.log(JSON.stringify({ ok: fails.length === 0, fails: fails.length, warns: warns.length, results }, null, 2));
} else {
  console.log('外壳静态测试 · ' + new Date().toLocaleString('zh-CN'));
  for (const r of results) {
    const mark = r.level === 'ok' ? '✓' : r.level === 'warn' ? '!' : '✗';
    console.log(mark + ' ' + r.name + '：' + r.msg);
    if (r.detail && r.detail.length) for (const d of r.detail.slice(0, 15)) console.log('    - ' + d);
  }
  console.log('---');
  console.log(fails.length ? '✗ ' + fails.length + ' 项违规（退出码 1）' : '✓ 全部通过（warning ' + warns.length + '）');
}
process.exit(fails.length ? 1 : 0);
