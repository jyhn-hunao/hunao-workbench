#!/usr/bin/env node
// @功能台 {"name":"护栏开关","group":"安全","freq":"按需","plain":"把「命令护栏」装进/摘出引擎 profile：盘格式化、递归删系统目录、强推、关机等不可逆命令在工具层硬拦；可切影子模式只记不拦","why":"单 agent 挂全套工具后权限边界只写在人格卡里是文字纪律；工具面按场景收窄在 0.2.2 走不通，但危险命令可以在 tools/pre-execute 硬拦","label":"护栏开关","timeout":180000}
// guardrail-switch.mjs —— 把「命令护栏」作为 **bundle** 组进引擎 profile（一条命令，可回滚）。
//
// 为什么走 bundle 而不是手写 cordis.patch.yml：
//   ① profile 的 patch 只支持「改已有条目 / 往已有 group 里 insert」，
//      直接写一个不存在的 id 会被引擎拒掉（`patch: entry "command-guard" not found`）；
//   ② bundle 才是官方的「新增一个插件」通道：包自带 cordis.patch.yml，
//      把包名加进 profile package.json 的 dsh.profile.bundles 就会在启动时被组进树里。
//
// 用法：
//   node 工具\guardrail-switch.mjs --status                 看装没装 / 组没组进 profile / 命中日志
//   node 工具\guardrail-switch.mjs --on                     装 + 组进 bundles（默认 enforce：真拦）
//   node 工具\guardrail-switch.mjs --on --mode shadow        装 + 组进 bundles（只记不拦，先看误伤率）
//   node 工具\guardrail-switch.mjs --off                    摘掉（从 bundles 移除 + 删副本）
//   node 工具\guardrail-switch.mjs --on --profile web        指定别的 profile（默认读机器配置，缺省 workbench）
//
// 生效：重启工作台。日志：引擎数据\.dsh\storages\command-guard.jsonl
// 回滚：`--off`，再重启。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));              // 12-源码照搬\工具
const BASE = path.resolve(HERE, '..');                                  // 12-源码照搬
const DSH_HOME = process.env.DSH_HOME || path.join(BASE, '引擎数据', '.dsh');
const MACHINE = path.join(DSH_HOME, '机器配置.json');
const SRC = path.join(BASE, '插件', '命令护栏');
const BUNDLE = 'dsh-command-guard';
const LOG = path.join(DSH_HOME, 'storages', 'command-guard.jsonl');

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')) || {}; } catch { return {}; } }
const machine = readJson(MACHINE);

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const dry = has('--dry');
const mode = String(val('--mode', 'enforce')).toLowerCase() === 'shadow' ? 'shadow' : 'enforce';
// profile：命令行 > 环境变量 > 机器配置 > workbench（fork 是当前默认变体）
const PROFILE_NAME = String(val('--profile', process.env.DSH_ENGINE_PROFILE || machine.forkEngineProfile || 'workbench')).trim();
const PROFILE = path.join(DSH_HOME, 'profiles', PROFILE_NAME);
const PKG_FILE = path.join(PROFILE, 'package.json');
const DEST = path.join(PROFILE, 'node_modules', BUNDLE);

function die(msg) { console.error('✗ ' + msg); process.exit(1); }

// 引擎入口：fork 优先（当前 engineVariant 就是 fork），bundled 兜底
function engineLaunch() {
  const variant = String(machine.engineVariant || 'bundled').toLowerCase();
  if (variant === 'fork' && machine.forkEngineDir) {
    const dir = String(machine.forkEngineDir);
    const built = path.join(dir, 'apps', 'cli', 'lib', 'bin.js');
    if (fs.existsSync(built)) return { bin: built, cwd: dir };
  }
  const bundled = path.join(BASE, '引擎', 'lib', 'bin.js');
  if (fs.existsSync(bundled)) return { bin: bundled, cwd: BASE };
  return null;
}

function readPkg() {
  try { return JSON.parse(fs.readFileSync(PKG_FILE, 'utf8')); } catch (e) { die('读不了 ' + PKG_FILE + '：' + e.message); }
}
function bundlesOf(pkg) {
  const d = (pkg && pkg.dsh) || {};
  const p = (d && d.profile) || {};
  return Array.isArray(p.bundles) ? p.bundles : [];
}
function withBundles(pkg, next) {
  const out = JSON.parse(JSON.stringify(pkg));
  out.dsh = out.dsh || {};
  out.dsh.profile = out.dsh.profile || {};
  out.dsh.profile.bundles = next;
  return out;
}

// 真话：dump-config 里有这一条，才说明它会被组进树里
function dumpHasGuard() {
  const eng = engineLaunch();
  if (!eng) return { ok: false, err: '找不到引擎入口（fork 与 bundled 都没有）' };
  try {
    const out = execFileSync(process.execPath, [eng.bin, '--profile', PROFILE_NAME, '--dump-config'], {
      encoding: 'utf8', timeout: 170000, cwd: eng.cwd,
      env: Object.assign({}, process.env, { DSH_HOME }),
    });
    return { ok: true, hit: /id:\s*command-guard\b/.test(out) };
  } catch (e) {
    return { ok: false, err: String((e && e.message) || e).split('\n')[0] };
  }
}

// 副本里的 patch 才是模式真源（--mode 只在写的时候用）
function modeOf() {
  try {
    const t = fs.readFileSync(path.join(DEST, 'cordis.patch.yml'), 'utf8');
    const m = t.match(/mode:\s*(\w+)/);
    return m ? m[1] : '';
  } catch { return ''; }
}

// 日志汇总：只聚合规则名 / 次数 / 最近时间，不打印完整命令（命令里可能有路径）
function logSummary() {
  let lines = 0, errors = 0, last = null;
  const rules = {};
  try {
    const rows = fs.readFileSync(LOG, 'utf8').trim().split(/\r?\n/).filter(Boolean);
    lines = rows.length;
    for (const row of rows.slice(-1000)) {
      try {
        const j = JSON.parse(row);
        if (j.error) errors++;
        const rule = String(j.rule || '(无规则)');
        rules[rule] = (rules[rule] || 0) + 1;
        last = j;
      } catch { /* 单行坏不挡统计 */ }
    }
  } catch { /* 还没有日志 */ }
  const top = Object.keys(rules).sort((a, b) => rules[b] - rules[a]).slice(0, 8).map((rule) => ({ rule: rule, n: rules[rule] }));
  return { lines: lines, rules: rules, top: top, errors: errors, lastAt: (last && last.at) || null, lastRule: (last && last.rule) || null, lastMode: (last && last.mode) || null, lastScene: (last && last.scene) || null };
}

const pkg = readPkg();
const inBundles = bundlesOf(pkg).includes(BUNDLE);
const installed = fs.existsSync(path.join(DEST, 'package.json'));

if (has('--status') || (!has('--on') && !has('--off') && !has('--dry'))) {
  const modeNow = modeOf();
  const log = logSummary();
  if (has('--json')) {
    console.log(JSON.stringify({
      at: Date.now(), profile: PROFILE_NAME, installed: installed, inBundles: inBundles,
      mode: modeNow || null, source: PKG_FILE, log: Object.assign({ path: LOG }, log), engine: null,
    }, null, 0));
    process.exit(0);
  }
  console.log('插件源码：' + SRC);
  console.log('目标 profile：' + PROFILE_NAME + '（' + PKG_FILE + '）');
  console.log('副本：' + (installed ? '已复制到 ' + DEST : '未安装'));
  console.log('profile bundles：' + (inBundles ? '已包含 ' + BUNDLE : '未包含'));
  console.log('模式：' + (modeNow || '未装 / 副本里没写'));
  const d = dumpHasGuard();
  if (!d.ok) console.log('引擎视图：跑不动 dump-config —— ' + d.err);
  else console.log('引擎视图：' + (d.hit ? '✓ 组进树里了（command-guard 在配置里）' : '✗ 配置里没有 command-guard（重启也不会加载）'));
  if (log.lines) {
    console.log('日志：' + LOG + '（' + log.lines + ' 行' + (log.errors ? ' · 失败 ' + log.errors + ' 行' : '') + '）');
    console.log('命中 Top：' + (log.top.length ? log.top.map((x) => x.rule + '×' + x.n).join(' / ') : '—'));
    console.log('最近一次：' + (log.lastAt || '—') + ' · ' + (log.lastRule || '—') + ' · ' + (log.lastMode || '—') + (log.lastScene ? ' · ' + log.lastScene : ''));
  } else console.log('日志：还没有（重启并跑一次任务后才会有）');
  if (!inBundles) console.log('\n要装：node 工具\\guardrail-switch.mjs --on    然后重启工作台');
  process.exit(0);
}

if (has('--off')) {
  if (inBundles) {
    fs.writeFileSync(PKG_FILE, JSON.stringify(withBundles(pkg, bundlesOf(pkg).filter((x) => x !== BUNDLE)), null, 2) + '\n', 'utf8');
  }
  if (installed) fs.rmSync(DEST, { recursive: true, force: true });
  console.log('已摘掉：' + (inBundles ? '从 bundles 移除 ' : '本来没在 bundles ') + (installed ? '+ 删了副本' : ''));
  console.log('下一步：重启工作台。');
  process.exit(0);
}

// ---------- 装 ----------
if (!fs.existsSync(path.join(SRC, 'index.js'))) die('找不到插件源码：' + SRC);
if (!fs.existsSync(PKG_FILE)) die('目标 profile 不存在：' + PKG_FILE + '（用 --profile 指定）');

// 副本 patch：只 insert 自己，不碰别的 bundle 管的条目
const patchText = [
  '# 由 工具\\guardrail-switch.mjs 生成：作为 bundle 被组进 ' + PROFILE_NAME + ' profile 时才生效',
  '- insert:',
  '    - id: command-guard',
  '      name: ' + BUNDLE,
  '      config:',
  '        mode: ' + mode,
  '',
].join('\n');

if (dry) {
  console.log('---- 会复制 ----\n' + SRC + '  →  ' + DEST);
  console.log('---- 会写进副本的 cordis.patch.yml ----\n' + patchText);
  console.log('---- 会写进 ' + PKG_FILE + ' 的 bundles ----');
  console.log(JSON.stringify(bundlesOf(pkg).includes(BUNDLE) ? bundlesOf(pkg) : bundlesOf(pkg).concat([BUNDLE]), null, 2));
  process.exit(0);
}

// 1. 复制源码（先删旧副本，再逐文件 copy —— ⛔ 不用 fs.cpSync：
//    2026-11-30 实测本机 node 24.9 + Windows，cpSync 递归复制直接让进程 0xC0000409 崩掉，
//    连 try/catch 都进不去；逐文件 copyFileSync 同一个目录完全正常）
fs.rmSync(DEST, { recursive: true, force: true });
fs.mkdirSync(DEST, { recursive: true });
for (const n of fs.readdirSync(SRC)) {
  const s = path.join(SRC, n);
  if (!fs.statSync(s).isFile()) continue;          // 插件目录是平的，没有子目录
  fs.copyFileSync(s, path.join(DEST, n));
}

// 2. 副本里写 bundle 清单（模式在这里定）
fs.writeFileSync(path.join(DEST, 'cordis.patch.yml'), patchText, 'utf8');

// 3. 组进 profile 的 bundles
const nextBundles = inBundles ? bundlesOf(pkg) : bundlesOf(pkg).concat([BUNDLE]);
fs.writeFileSync(PKG_FILE, JSON.stringify(withBundles(pkg, nextBundles), null, 2) + '\n', 'utf8');

// 4. 自证：引擎的配置树里真的出现了
const d = dumpHasGuard();
if (!d.ok) die('组进去了但 dump-config 跑不动：' + d.err);
if (!d.hit) die('组进去了但配置树里没有 command-guard —— 重启也不会加载，已中止（用 --off 收拾）');

console.log('已装好：' + DEST);
console.log('profile：' + PROFILE_NAME);
console.log('引擎视图：✓ command-guard 已在配置树里');
console.log('模式：' + mode + (mode === 'shadow' ? '（只记日志，不拦）' : '（真拦）'));
console.log('下一步：重启工作台 → 跑一次任务 → 看 ' + LOG);
