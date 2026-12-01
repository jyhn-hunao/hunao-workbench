#!/usr/bin/env node
// @功能台 {"name":"会话体征","group":"维护","freq":"按需","plain":"读当前主会话的上下文压力（surface / 窗口、pressure、轮次、每轮注入量），看离自动换会话阈值还有多远；只读，不换会话","why":"8 个工位共用一条主会话，聊肿或被污染就是 8 个工位一起变慢；自动换会话只在 88% 触发且带冷却，人看不到现在到哪了","label":"会话体征"}
// session-vitals.mjs —— 主会话现在多肿，一条命令看清。
//
// 为什么需要它（2026-11-30）：改成「一个 agent 多工位」后，8 个 UI 场景共用同一条主会话。
// 一条会话被聊肿 / 被污染，8 个工位一起遭殃 —— 这是单 agent 故障半径的问题。
// 已有的兜底是 自动换会话（阈值 88%、冷却 30 分钟）与 崩溃回滚，但**人看不到进度**：
// 不知道现在是 20% 还是 85%，只能等它自己换、或者某天突然变慢。
// 这里把引擎自己记的 contextPressure / sessionStats 读出来（不自己估 token，不猜口径）。
//
// 数据源：<DSH_HOME>\storages\session_projcache\sessions\<主会话id>.json 的 record.rows
//         （contextPressure / contextBreakdown / sessionStats，引擎每步更新）
// 只读：不改会话、不触发换会话、不写任何文件。
//
// 用法：node 工具\session-vitals.mjs [--json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));          // 12-源码照搬\工具
const BASE = path.resolve(HERE, '..');                              // 12-源码照搬
const DSH_HOME = process.env.DSH_HOME || path.join(BASE, '引擎数据', '.dsh');
const SHELL_DATA = path.join(BASE, '外壳', 'data');
const SCEN_DIR = path.join(BASE, '外壳', 'scenarios');

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }

/** 主会话：当前工位状态的 sessionId 优先；否则场景 JSON 里出现最多的 harness sessionId */
function mainSession() {
  const act = readJson(path.join(SHELL_DATA, '当前场景.json'));
  if (act && act.sessionId) return String(act.sessionId);
  const cnt = new Map();
  try {
    for (const f of fs.readdirSync(SCEN_DIR).filter((x) => x.endsWith('.json'))) {
      const j = readJson(path.join(SCEN_DIR, f));
      for (const p of (j && j.panels) || []) {
        if (p.type === 'harness' && p.sessionId) cnt.set(String(p.sessionId), (cnt.get(String(p.sessionId)) || 0) + 1);
      }
    }
  } catch { /* 读不到就退回空 */ }
  let best = '', n = 0;
  for (const [k, v] of cnt) if (v > n) { best = k; n = v; }
  return best;
}

/** 会话物理体量（zstd 压缩后字节）：sessions\<cwd-key>\<sid>\session.v4.jsonl.zstd */
function zstdSize(sid) {
  try {
    const root = path.join(DSH_HOME, 'sessions');
    for (const d of fs.readdirSync(root)) {
      const p = path.join(root, d, sid, 'session.v4.jsonl.zstd');
      if (fs.existsSync(p)) return { bytes: fs.statSync(p).size, file: p };
    }
  } catch { /* 没有会话目录 */ }
  return { bytes: 0, file: '' };
}

/** 每轮注入量：memory-recall.jsonl 最近 20 段的均值（字符） */
function injectAvg() {
  try {
    const file = path.join(DSH_HOME, 'logs', 'memory-recall.jsonl');
    const rows = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(-20);
    const vals = rows.map((r) => { try { return Number(JSON.parse(r).bytes) || 0; } catch { return 0; } }).filter((x) => x > 0);
    if (!vals.length) return { avg: 0, n: 0 };
    return { avg: Math.round(vals.reduce((a, b) => a + b, 0) / vals.length), n: vals.length };
  } catch { return { avg: 0, n: 0 }; }
}

const sid = mainSession();
if (!sid) {
  console.error('✗ 找不到主会话：当前场景.json 没有 sessionId，场景 JSON 里也没有 harness 面板绑定');
  process.exit(1);
}

const proj = readJson(path.join(DSH_HOME, 'storages', 'session_projcache', 'sessions', sid + '.json'));
const rows = (proj && proj.record && proj.record.rows) || {};
const cp = (rows.contextPressure && rows.contextPressure.val) || null;
const cb = (rows.contextBreakdown && rows.contextBreakdown.val) || null;
const st = (rows.sessionStats && rows.sessionStats.val) || null;
const auto = readJson(path.join(SHELL_DATA, '自动换会话.json')) || {};
const threshold = Number(auto.threshold) || 88;
const zs = zstdSize(sid);
const inj = injectAvg();

const surface = cp ? Number(cp.surfaceTokens) || 0 : 0;
const window = cp ? Number(cp.contextWindow) || 0 : 0;
const pressure = cp ? Number(cp.pressureTokens) || 0 : 0;
const surfacePct = window ? Math.round((surface / window) * 1000) / 10 : 0;
const pressurePct = window ? Math.round((pressure / window) * 1000) / 10 : 0;
const turns = st ? Number(st.turns) || 0 : 0;
const steps = st ? Number(st.steps) || 0 : 0;
const msgTokens = cb && cb.breakdown ? Number(cb.breakdown.messageTokens) || 0 : 0;
const toolTokens = cb && cb.breakdown ? Number(cb.breakdown.toolsTokens) || 0 : 0;

// 判定：以引擎 pressure 为准（自动换会话也按它算），surface 作参考
const pct = pressure ? pressurePct : surfacePct;
let level = '正常', advice = '不用动';
if (pct >= threshold) { level = '该换了'; advice = '已到自动换会话阈值：新建对话（右栏第一枚「新对话」），旧对话保留可翻'; }
else if (pct >= 60) { level = '留意'; advice = '过半了：切换大工位前可以先换一条，旧对话不归档还能翻'; }
else if (pct >= 40) { level = '偏长'; advice = '还够用；这轮大活干完可以顺手换一条，省得下次开局就背 20 万 token'; }

const out = {
  at: Date.now(),
  session: sid,
  window: window,
  surface: surface,
  surfacePct: surfacePct,
  pressure: pressure,
  pressurePct: pressurePct,
  threshold: threshold,
  turns: turns,
  steps: steps,
  messageTokens: msgTokens,
  toolTokens: toolTokens,
  zstdBytes: zs.bytes,
  injectAvgChars: inj.avg,
  injectSamples: inj.n,
  level: level,
  advice: advice,
};

if (asJson) {
  console.log(JSON.stringify(out, null, 0));
  process.exit(0);
}

const fmt = (n) => n.toLocaleString('en-US');
console.log('会话体征 · ' + new Date().toLocaleString('zh-CN'));
console.log('  主会话      ' + sid);
console.log('  窗口        ' + fmt(window) + ' tokens');
console.log('  当前 surface ' + fmt(surface) + '（' + surfacePct + '%）· 消息 ' + fmt(msgTokens) + ' / 工具 ' + fmt(toolTokens));
console.log('  引擎压力    ' + fmt(pressure) + '（' + pressurePct + '%）· 自动换会话阈值 ' + threshold + '%');
console.log('  轮次        ' + turns + ' 轮 · ' + steps + ' 步');
console.log('  物理体量    ' + (zs.bytes ? (zs.bytes / 1024 / 1024).toFixed(2) + ' MB（zstd）' : '—') + (zs.file ? '\n              ' + zs.file : ''));
console.log('  每轮注入    ' + (inj.avg ? fmt(inj.avg) + ' 字（最近 ' + inj.n + ' 段均值；每轮重发，走缓存）' : '—'));
console.log('  判定        ' + level + ' —— ' + advice);
