#!/usr/bin/env node
// token-save-switch.mjs —— 把引擎自带的三个省 token 机制按需打开 / 关掉。
//
// 为什么要有它（而不是让人手改 YAML）：
//   ① 这是**行为变更**（会摘要历史、会截断工具返回），必须一条命令能回滚；
//   ② patch 文件是 YAML，手改缩进错一位，引擎启动就报错——脚本能写前校验、写完复核；
//   ③ 现状是 **disabled**：web 层把 `compaction-basic` 和 `command-compact` 关掉了
//      （`dsh --profile web --dump-config` 里能看到 `disabled: true`），所以今天那条
//      会话才会一路涨到 57.9 万上下文、每一步都重读一遍。
//
// 用法：
//   node 工具\token-save-switch.mjs --status              看现在开没开（读配置 + 跑 dump-config 复核）
//   node 工具\token-save-switch.mjs --on                  打开（默认 阈值 50% / 摘要后留 12%）
//   node 工具\token-save-switch.mjs --on --threshold 0.7 --retain 0.12   # 保守：只给超长会话兜底
//   node 工具\token-save-switch.mjs --on --threshold 0.3 --retain 0.10   # 激进：长会话的记忆会被重写多次
//   node 工具\token-save-switch.mjs --off                 关掉（整段删掉，回到出厂状态）
//   node 工具\token-save-switch.mjs --dry                 只打印要写的字节，不落盘
//   node 工具\token-save-switch.mjs --file <yml>          指定别的 patch 文件（自检用）
//
// 生效：改完**重启工作台**（引擎只在启动时读 profile patch）。
// 回滚：`--off`，再重启。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));          // 12-源码照搬\工具
const BASE = path.resolve(HERE, '..');                              // 12-源码照搬
const DSH_HOME = process.env.DSH_HOME || path.join(BASE, '引擎数据', '.dsh');
const DEFAULT_FILE = path.join(DSH_HOME, 'profiles', 'web', 'cordis.patch.yml');

const BEGIN = '# >>> 省token · 工具\\token-save-switch.mjs 管理（--off 删掉这一整段）';
const END = '# <<< 省token';

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const file = path.resolve(val('--file', DEFAULT_FILE));
const dry = has('--dry');
// 默认取 50%/12% 而不是 30%/10%：30% 会让今天那种 336 步的会话压两次（每次把记忆重写成摘要），
// 50% 只压一次，省得少一些但"记得更细"；要极限省钱再显式 --threshold 0.3。
const threshold = Number(val('--threshold', '0.5'));
const retain = Number(val('--retain', '0.12'));
// --only pruner：只开裁剪，不碰压缩；缺省 all
const only = String(val('--only', 'all')).toLowerCase();

function die(msg) { console.error('✗ ' + msg); process.exit(1); }

// ---------- 1. 生成要插入的那段 ----------
// --only pruner：只开裁剪（截断大块工具返回），不动压缩与 /compact。
//   为什么要有：压缩会摘要历史（有损），有人只想先要"大段文本进不来"这一条无争议的。
function block(t, r, only) {
  if (!(t > 0 && t <= 1)) die('--threshold 要在 (0,1] 之间：' + t);
  if (!(r > 0 && r < t)) die('--retain 要在 (0, threshold) 之间：' + r);
  const pruner = [
    '- id: tool-result-pruner',
    "  name: '@deepseek-ai/dsh-compaction-tool-result-pruner'",
    '  config:',
    '    thresholdChars: 4096',
    '    headChars: 1536',
    '    tailChars: 512',
  ];
  if (only === 'pruner') {
    return [
      BEGIN,
      '# 只开裁剪：单条工具返回超 4096 字符就截成 head 1536 + tail 512。',
      '# 效果：整读大文件/整份日志在物理上进不了上下文，模型只能改用 offset/limit 或只看尾巴。',
      '# 不动压缩（不动历史摘要），所以没有"记忆被重写"的副作用。',
    ].concat(pruner, [END]).join('\n');
  }
  return [
    BEGIN,
    '# 引擎自带、但 web 层默认 disabled 的三个机制：',
    '#   compaction-basic      上下文到 thresholdRatio 就摘要，摘要后只留 retainRatio',
    '#   command-compact       /compact：手动压一次（不想等自动阈值时用）',
    '#   tool-result-pruner    单条工具返回超 thresholdChars 就截断成 head+tail',
    '# 判据：重启后 `node 工具\\usage-ledger.mjs` 看「上下文」是否被压住、不再一路涨。',
    '- id: compaction-basic',
    "  name: '@deepseek-ai/dsh-compaction-basic'",
    '  disabled: false',
    '  config:',
    '    thresholdRatio: ' + t,
    '    retainRatio: ' + r,
    '- id: command-compact',
    "  name: '@deepseek-ai/dsh-command-compact'",
    '  disabled: false',
  ].concat(pruner, [END]).join('\n');
}

// ---------- 2. 读现状 ----------
if (!fs.existsSync(file)) die('找不到配置：' + file);
const before = fs.readFileSync(file, 'utf8');
const eol = before.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
const b = before.split(/\r?\n/);
const i0 = b.findIndex((l) => l.trim() === BEGIN);
const i1 = b.findIndex((l) => l.trim() === END);
const on = i0 >= 0 && i1 > i0;

// 状态对象：给功能台读（--status --json）；字段只报真值，解析不到给 null。
// ⛔ dump-config 默认不读 user layer，看不到这一段，别拿它判断「没生效」；
//    这里只自证「文件里有这一段、整份 YAML 能解析」。
function statusJson() {
  const seg = on ? b.slice(i0, i1 + 1).join('\n') : '';
  const pick = (re) => { const m = seg.match(re); return m ? Number(m[1]) : null; };
  let yaml = { ok: true };
  try {
    const reqYaml = createRequire(path.join(BASE, '引擎', 'node_modules', '_.js'));
    reqYaml('js-yaml').load(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    yaml = { ok: false, error: String((e && e.message) || e).slice(0, 160) };
  }
  return {
    at: Date.now(), installed: true, on: !!on, source: file,
    lines: on ? [i0 + 1, i1 + 1] : [],
    values: {
      thresholdRatio: pick(/thresholdRatio:\s*([0-9.]+)/),
      retainRatio: pick(/retainRatio:\s*([0-9.]+)/),
      prunerThresholdChars: pick(/thresholdChars:\s*([0-9.]+)/),
      prunerHeadChars: pick(/headChars:\s*([0-9.]+)/),
      prunerTailChars: pick(/tailChars:\s*([0-9.]+)/),
    },
    yaml: yaml,
  };
}

if (has('--status') || (!has('--on') && !has('--off') && !has('--dry'))) {
  const sj = statusJson();
  if (has('--json')) { console.log(JSON.stringify(sj, null, 0)); process.exit(0); }
  console.log('配置文件：' + file);
  console.log('脚本块：' + (on ? '已写入（第 ' + (i0 + 1) + '–' + (i1 + 1) + ' 行）' : '未写入（= 出厂状态，省 token 的三条都没开）'));
  console.log('配置校验：' + (sj.yaml.ok ? 'YAML 可解析 ✓（真正生效以重启后的行为为准）' : '✗ ' + sj.yaml.error));
  if (!on) console.log('\n要开：node 工具\\token-save-switch.mjs --on   然后重启工作台');
  process.exit(0);
}

// ---------- 3. 写入 / 删除 ----------
let next;
if (has('--off')) {
  if (!on) { console.log('本来就没开，不用动。'); process.exit(0); }
  // 连同块前那个空行一起删掉，并保持文件原来的结尾形态（有没有末尾空行）——否则 --on 再 --off 回不到原样
  const head = b.slice(0, i0);
  while (head.length && head[head.length - 1].trim() === '') head.pop();
  next = head.join(eol) + (/\r?\n$/.test(before) ? eol : '');
} else {
  const seg = block(threshold, retain, only).split('\n');
  const body = before.replace(/(\r?\n)+$/, '');
  next = on
    ? b.slice(0, i0).concat(seg, b.slice(i1 + 1)).join(eol)   // 已存在：整段替换（参数可改）
    : body + eol + eol + seg.join(eol) + eol;
}

// 写完前先自证：标记还在、数量正确、YAML 顶层仍是列表
const check = next.split(/\r?\n/);
const c0 = check.filter((l) => l.trim() === BEGIN).length;
const c1 = check.filter((l) => l.trim() === END).length;
if (has('--on') || (on && !has('--off'))) {
  if (c0 !== 1 || c1 !== 1) die('标记数量不对（BEGIN=' + c0 + ' END=' + c1 + '），未写入');
  const firstReal = check.find((l) => l.trim() && !l.trim().startsWith('#'));
  if (firstReal && firstReal.trim() !== '[]' && firstReal.trim()[0] !== '-') die('改完第一行不是列表项，未写入：' + firstReal);
}

if (dry) {
  console.log('---- 将要写回（--dry，未落盘）----');
  console.log(next);
  console.log('---- 结束 ----');
  process.exit(0);
}

// 落盘：先备份，再原编码写回（保留 CRLF）
const bak = path.join(os.tmpdir(), 'cordis.patch.' + Date.now() + '.bak.yml');
fs.writeFileSync(bak, before, 'utf8');
fs.writeFileSync(file, next, 'utf8');
console.log((has('--off') ? '已关闭' : '已打开') + '：' + file);
console.log('备份：' + bak);
console.log('下一步：重启工作台 —— 引擎只在启动时读这份 patch。');
console.log('复核：node 工具\\token-save-switch.mjs --status');
