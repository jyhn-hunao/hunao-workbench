#!/usr/bin/env node
// handoff-switch-session.mjs —— 「换会话」按钮的交接 + 轮换（2026-11-12 第二次改版）
//
// 为什么再改：用户点一次按钮要等模型跑完一整轮，慢且不可控；更糟的是壳里跑的是 Electron 内置
//   Node 24.18，zstd 只解 transcript 的第一帧 ⇒ 脚本根本看不到 turn/end，10 秒的交接也等满 600 秒。
//   现在默认**不投 prompt**：直接从旧会话 transcript 摘录，写**面板级**交接文件，秒级轮换。
//
// 三条路（--mode）：
//   transcript（默认）：读 transcript → 摘录最近 4 轮业务轮（元讨论单列）→ 写
//     `场景记忆\<场景>\面板交接\<panelId>.md`（旧版留一代 `-上一版.md`）→ §〇 里只留面板指针行
//     → 校验 → 轮换；不调模型。
//     · 指针写**绝对路径**：各面板 cwd 不同（cd-ai = 项目根、cd-ai-home = 12-源码照搬\工作区），
//       相对 12-源码照搬 的路径两边都解析不到（2026-11-12 实测死链）。
//     · 旧会话没有业务轮次也**落占位文件**，否则指针指向不存在的文件 = 死链。
//     · 面板交接里固定带「记忆联动」小节：身份卡 → §〇 → 项目薄卡 → 共享注册表，长期记忆只追加；
//       重写时自动保留旧文件的「面板职责」节，角色卡不随换会话丢。
//   prompt：老的「让旧会话自己写交接」，要等一整轮 LLM（慢），保留给确实需要模型总结的场合。
//   direct：不写交接，直接轮换（--force 跳过 2 小时闸）。
//
// 进度协议：每步一行 `P|<步>|<名称> · <说明>`，主进程解析后推给界面（按钮标签 + toast）；
//   结束时打 `NEWID: <session-id>`、`ELAPSED: <秒>`；失败打 `✗ ...` 并以非 0 退出。
//   归档旧会话不再由本脚本做：轮换走 sessions.mjs --defer-archive，回写全部成功后才由
//   switch-session.mjs 调 archive-session.mjs 补上 ⇒ 任何回写失败都不会留下"面板指向已归档空会话"。
//
// 用法：
//   node 工具\handoff-switch-session.mjs --panel cd-ai [--mode transcript] [--dry]
//   node 工具\handoff-switch-session.mjs --panel cd-ai --mode prompt [--timeout 600]
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DSH_HOME, ROOT, SHELL, loadSessions, getCookie, promptSession, transcriptOf, readEvents, turnStats } from './dispatch-common.mjs';
// 2026-11-20：交接判定与收据常量收敛到 工具\handoff-gate.mjs（生产方写完交接带收据，闸门凭收据放行）
import { RECEIPT_FLAG } from './handoff-gate.mjs';

const argv = process.argv.slice(2);
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] || d) : d; };
const PANEL = val('--panel', '');
const MODE = String(val('--mode', 'transcript')).toLowerCase();
const TIMEOUT = Math.max(30, Number(val('--timeout', '600')) || 600);
const DRY = argv.includes('--dry');
const HANDOFF_ONLY = argv.includes('--handoff-only');   // 只写交接不轮换（验证/手工补交接用）
const POLL_MS = 3000;
const say = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (k, name, msg) => console.log('P|' + k + ' ' + name + ' · ' + msg);

// 1. 子进程一律用**系统 Node**：Electron 的 Node 24.18 解不了多帧 zstd（见 派发-公共.unzstdAll 注释）
const NODE = process.env.DSH_NODE || (process.versions.electron ? 'node' : process.execPath);
const MEM_TOOL = path.join(ROOT, '工具', 'scene-memory.mjs');

if (!PANEL) { console.error('用法：node 工具\\handoff-switch-session.mjs --panel <面板id> [--mode transcript|prompt|direct] [--dry]'); process.exit(2); }
if (!['transcript', 'prompt', 'direct'].includes(MODE)) { console.error('✗ --mode 只认 transcript / prompt / direct'); process.exit(2); }

// 2. 面板 → 旧会话 id、场景名、交接文件（以场景 json 为准）
const scenDir = path.join(SHELL, 'scenarios');
let oldId = '', sceneId = '', sceneName = '', panelTitle = '', pinTarget = '';
for (const f of fs.readdirSync(scenDir).filter((x) => x.endsWith('.json') && x[0] !== '_')) {
  let sc; try { sc = JSON.parse(fs.readFileSync(path.join(scenDir, f), 'utf8')); } catch (e) { continue; }
  const p = (sc.panels || []).find((x) => x.id === PANEL);
  if (p) {
    oldId = String(p.sessionId || ''); sceneId = String(sc.id || f.replace(/\.json$/, '')); sceneName = String(sc.name || ''); panelTitle = String(p.title || p.id || '');
    pinTarget = Array.isArray(p.pinTarget) ? String(p.pinTarget[0] || '') : '';
    break;
  }
}
if (!oldId) { console.error('✗ 找不到面板或它没绑 sessionId：' + PANEL); process.exit(2); }

const sessions = loadSessions();
const old = sessions.get(oldId);
const oldTitle = (old && old.title) || '';
const HANDOFF = sceneName ? path.join(DSH_HOME, '场景记忆', sceneName, '场景私有记忆.md') : '';
const transcript = transcriptOf(oldId);
say('面板 ' + PANEL + '（场景 ' + sceneId + '）· 旧会话 ' + oldId + '「' + oldTitle + '」');
if (HANDOFF) say('§〇 文件：' + HANDOFF + '（本节只写指针行）');
if (HANDOFF) say('面板交接：' + path.join(DSH_HOME, '场景记忆', sceneName, '面板交接', PANEL + '.md'));

// 3. 小工具：§〇 读写、transcript 摘录、子进程
function nlOf(text) { return text.includes('\r\n') ? '\r\n' : '\n'; }
function clip(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length <= n ? t : t.slice(0, n) + '…';
}
function msgText(e) {
  const d = (e && e.data) || {};
  // user/message 正文在 data.content；assistant/message 在 data.message.content（2026-11-12 实测）
  const c = d.content || (d.message && d.message.content) || [];
  return c.filter((x) => x && x.type === 'text').map((x) => x.text || '').join('\n').trim();
}
// 引擎会把工作区/技能提醒塞进 user 正文；摘录前先剔掉，别把 <system-reminder> 写进 §〇
function stripReminders(s) {
  return String(s || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '').trim();
}
/** 剥掉记忆回响的每轮注入块（人格卡 / 工位卡 / 规范 / 收工规则）。
 *  为什么（2026-12-01 修）：注入块拼在 user 消息最前面，只剥 system-reminder 的话它会被整段抄进
 *  面板交接 → 下一轮再作为「面板交接」注入回去。于是人格卡与工位卡自我复制：交接里留着一份
 *  旧人格（改设置后不生效），还留着「当前工位：生活」这种与此刻工位矛盾的旧工位卡。
 *  实测 胡闹的大肥鱼\面板交接\pet-ai.md 第 37 / 39 / 40 轮各存了一份完整人格卡。 */
function stripInjection(s) {
  const t = String(s || '').replace(/\r/g, '');
  return t
    .replace(/^\s*【(?:人格|记忆)回想 · 场景：[^\n]*\n[\s\S]*?\n## 收工规则（本场景）\n(?:- [^\n]*\n?)*\n*/, '')
    .trim();
}
function sec0Range(body) {
  const m = body.match(/^## (?:§〇|〇、|§0).*$/m);
  if (!m) return null;
  const start = m.index;
  const after = body.indexOf('\n## ', start + 4);
  return { start, end: after < 0 ? body.length : after, after, sec: body.slice(start, after < 0 ? body.length : after) };
}
function splitSections(sec, nl) {
  const map = new Map();
  let key = '', buf = [];
  for (const line of sec.split(/\r?\n/)) {
    if (/^### /.test(line)) {
      if (key) map.set(key, buf.join(nl).trimEnd());
      key = line.trim(); buf = [];
    } else if (key) buf.push(line);
  }
  if (key) map.set(key, buf.join(nl).trimEnd());
  return map;
}
// 按 turn/start → turn/end 分组，只留每轮最后的 user 文本与 assistant 文本
function collectTurns(ev) {
  const out = [];
  let cur = null;
  for (const e of ev) {
    if (e.type === 'turn/start') { cur = { turn: Number(e.data && e.data.turn) || out.length + 1, users: [], assistants: [] }; continue; }
    if (!cur) continue;
    if (e.type === 'user/message') {
      const kind = e.data && e.data.source && e.data.source.kind;
      if (kind !== 'time-context') cur.users.push(e);
    } else if (e.type === 'assistant/message') cur.assistants.push(e);
    else if (e.type === 'turn/end') {
      out.push({
        turn: cur.turn,
        user: cur.users.length ? msgText(cur.users[cur.users.length - 1]) : '',
        assistant: cur.assistants.length ? msgText(cur.assistants[cur.assistants.length - 1]) : '',
      });
      cur = null;
    }
  }
  return out;
}
function runMem(cmd) {
  return spawnSync(NODE, [MEM_TOOL, cmd, '--场景', sceneName], { encoding: 'utf8', windowsHide: true, maxBuffer: 16 << 20 });
}

// ---- 2026-11-12（第四次改版）：面板级交接 -------------------------------------
// 为什么：同一场景可能挂两块 AI 面板（程序开发 = AI·项目 + AI多项目管理），它们原来抢同一段 §〇：
//   换 A 就把 B 的上下文写进去，换 B 又覆盖 A；而且整段 §〇 有 4 KB 红线，实测已 3814 B ⇒ 再换必爆。
// 现在：完整摘要写 `场景记忆\<场景>\面板交接\<面板id>.md`（容量宽松、各写各的），
//   人格场景 §〇 只保留「当前项目」表；其他场景保留原有 §〇 结构（含上次交接 / 下一步）。
//   新会话靠面板交接文件 + 场景 §〇 各取所需。
const META_TALK = /换会话|换一个会话|这个按钮|顶栏|toast|通知|重载|reload|日志|面板标题|这个功能|你刚才|上面说的|工作台这个/;

function panelHandoverFile() {
  return path.join(DSH_HOME, '场景记忆', sceneName, '面板交接', PANEL + '.md');
}

/** 换会话会重写面板交接：先把旧的「面板职责」抄回来，别让角色卡一轮换就丢（2026-11-24）。
    只取这一节；旧文件没有就返回空，不编造角色。 */
function readPanelRole() {
  try {
    const txt = fs.readFileSync(panelHandoverFile(), 'utf8').replace(/\r/g, '');
    const m = txt.match(/^## 面板职责\s*\n([\s\S]*?)(?=\n## |\n*$)/m);
    return m ? m[1].trim() : '';
  } catch (e) { return ''; }
}

/** 按句子边界截断：宁可少写一句，也不要在句子中间切出「…」（AI 读到半句话会误判）。 */
function clipAtSentence(s, n) {
  const t = String(s || '').replace(/\r/g, '').trim();
  if (!t) return '';
  if (t.length <= n) return t;
  const parts = t.split(/(?<=[。！？；\n])/);
  let out = '';
  for (const p of parts) { if ((out + p).length > n) break; out += p; }
  return (out || t.slice(0, n)).trim() + '…';
}
function isMetaTalk(t) { return META_TALK.test(String(t.user || '')) && String(t.user || '').length > 60; }

/** 生成面板级交接正文：业务轮次优先，工具讨论单列且最多一条，不再把元讨论占满交接。 */
function composePanelHandover(o) {
  // 先剥注入块再判业务 / 元讨论：不剥的话「工作台」「面板标题」这类词会把注入块误判成元讨论。
  const clean = (t) => stripInjection(stripReminders(t.user));
  const turns = o.turns.map((t) => Object.assign({}, t, { user: clean(t) }));
  const business = turns.filter((t) => !isMetaTalk(t));
  const meta = turns.filter(isMetaTalk).slice(-1);
  const tail = (business.length ? business : turns).slice(-4);
  const doing = tail.length ? String(tail[tail.length - 1].user || '') : '';
  const lines = [
    '# 面板交接 · ' + (o.panelTitle || o.panelId) + '（' + o.panelId + '）',
    '',
    '> 自动生成 ' + o.when + '｜旧会话 `' + o.oldId + '`｜共 ' + o.allTurns + ' 轮｜由「换会话」脚本从 transcript 直接摘录（未经模型改写）',
    '> 这是**面板级**交接：同一场景里的另一个 AI 面板有自己的文件，不会互相覆盖。',
    '',
  ];
  if (o.role) lines.push('## 面板职责', o.role, '');
  lines.push(
    '## 这次在做',
    '- ' + (clipAtSentence(doing, 300) || '（最近几轮没有业务文字，可能只有工具调用）'),
    '',
    '## 最近轮次',
  );
  if (!tail.length) lines.push('- （无）');
  for (const t of tail) {
    lines.push('- 第 ' + t.turn + ' 轮 · 用户：' + (clipAtSentence(t.user, 240) || '（无文字）'));
    lines.push('  结论：' + (clipAtSentence(t.assistant, 360) || '（无结论）'));
  }
  if (meta.length) {
    lines.push('', '## 工具讨论（不进业务交接）');
    for (const t of meta) lines.push('- 第 ' + t.turn + ' 轮：' + (clipAtSentence(t.user, 160) || '（无文字）'));
  }
  const personaScene = String(sceneName || '') === '胡闹的大肥鱼';
  lines.push('', '## 下一步 / 卡点', personaScene
    ? '- 待办见 `_近期` 的「答应没办」；完整交接与未完成口径见本文件最近轮次。'
    : '- 以 §〇 第 4 小节为准（脚本不改写人工结论，避免覆盖）');
  // 记忆联动清单（2026-11-12）：换会话不只是换一条会话，新会话要按这份顺序把记忆接上；
  //   路径一律绝对 —— 各面板 cwd 不同，相对路径在别处解析不到。
  const memDir = path.join(DSH_HOME, '场景记忆', sceneName || '');
  const memList = [
    ['身份卡（我是谁 / 在哪个面板 / 会话是哪条 / 能碰什么）', path.join(memDir, '身份卡.md')],
    ['场景 §〇（' + (personaScene ? '当前项目' : '当前项目 / 交接') + '）', path.join(memDir, '场景私有记忆.md')],
  ];
  if (o.pinTarget) memList.push(['项目薄卡 `' + o.pinTarget + '`（项目口径 / 记忆根）', path.join(memDir, '项目记忆', o.pinTarget + '.md')]);
  memList.push(['共享项目注册表（项目路径 / 别名 / 归属）', path.join(DSH_HOME, '场景记忆', '_共享记忆', '项目.json')]);
  lines.push('', '## 记忆联动（新会话接上下文按这个顺序，别只看本文件）');
  for (const [label, f] of memList) lines.push('- ' + label + '：`' + f + '`' + (fs.existsSync(f) ? '' : '（本次不存在，跳过）'));
  lines.push('- 长期记忆（§五 坑与决策 / §八 项目索引 / 项目薄卡）**只追加**：本文件只是"这一段的摘要"，不覆盖长期结论。');
  lines.push(personaScene
    ? '- 旧会话没说完的事，写进 `_近期` 的「答应没办」或本文件的未完成/卡点，不要塞回 §〇。'
    : '- 旧会话没说完的事，按本场景现有 §〇 结构写进「下一步/卡点」；完整摘要同时写进本文件。');
  lines.push('');
  return lines.join('\n');
}

/**
 * 只对「胡闹的大肥鱼」把 §〇 收敛成「当前项目」表。
 * 其他场景的 §〇 里还有各自的「上次交接 / 下一步·卡点」，一刀切会丢待办 ⇒ 原样保留。
 * 人格场景上次交接的完整正文在 `面板交接\<面板id>.md` 与 `归档\`，不再往 §〇 里塞指针/正文。
 * 返回 { ok, bytes, why, kept }；超 4 KB 不算成功（不写盘），由调用方决定报什么。
 */
function rewriteSec0ToCurrentProject() {
  const body0 = fs.readFileSync(HANDOFF, 'utf8');
  const nl = nlOf(body0);
  const range = sec0Range(body0);
  if (!range) return { ok: false, why: '场景私有记忆里没有 §〇 段' };
  // 非人格场景：保留原 §〇（含上次交接 / 变更 / 下一步），只让 交接 归档旧版，不做结构改写
  if (String(sceneName || '') !== '胡闹的大肥鱼') {
    return { ok: true, bytes: Buffer.byteLength(range.sec), kept: true };
  }
  const map = splitSections(range.sec, nl);
  let current = '';
  for (const [h, b] of map) {
    if (/^###[^\n]*当前项目/.test(h)) current = h + nl + b;
  }
  if (!current) {
    current = '### 当前项目' + nl
      + '| 项目 | 记忆文件 | 状态 | 下一步 |' + nl
      + '|---|---|---|---|' + nl
      + '| （暂无） | — | — | — |';
  }
  const header = '## §〇 当前交接（≤4 KB，新会话先读这一节）';
  const sec = header + nl + nl + current.trim() + nl;
  const bytes = Buffer.byteLength(sec);
  if (bytes > 4000) return { ok: false, bytes: bytes, why: '§〇 仍超 4 KB（' + bytes + ' B）' };
  const tail = range.after < 0 ? '' : body0.slice(range.after + 1);
  fs.writeFileSync(HANDOFF, body0.slice(0, range.start) + sec.trimEnd() + nl + nl + tail, 'utf8');
  return { ok: true, bytes: bytes, kept: false };
}
function fail(code, msg) { console.error('✗ ' + msg); process.exit(code); }
function mtimeOf(file) { try { return fs.statSync(file).mtimeMs; } catch { return 0; } }

if (!HANDOFF) fail(5, '场景 json 没有 name，找不到本场景的交接文件');
if (!fs.existsSync(HANDOFF)) fail(5, '交接文件不存在：' + HANDOFF);

// 4. --dry：只打印计划，不动任何东西
if (DRY) {
  const ev = readEvents(transcript);
  const n = ev ? (turnStats(ev) || { count: 0 }).count : 0;
  say('\n--dry（mode=' + MODE + '）');
  if (MODE === 'transcript') say('  读 ' + (transcript || '(找不到 transcript)') + '（' + n + ' 轮）→ 摘最近 4 轮业务轮写 面板交接\\' + PANEL + '.md（旧版留一代）→ §〇 只写指针行 → 轮换；不投 prompt。');
  else if (MODE === 'prompt') say('  给旧会话投交接提示并等这一轮结束（--timeout ' + TIMEOUT + ' 秒无进展才放弃）。');
  else say('  不写交接，直接轮换（--force）。');
  process.exit(0);
}

// 5. transcript 模式：脚本自己写 §〇（本轮默认路径）
function writeTranscriptHandoff() {
  step('1/3', '交接', '读取旧会话 transcript…');
  // 2026-11-16：先把 §〇 原文留一份。后面任何一环失败都要能真回滚 ——
  //   旧代码回滚时引用的是 rewriteSec0ToCurrentProject() 里的局部 body0，作用域外取不到，
  //   一失败就抛 ReferenceError，把真正的失败原因（索引缺文件 / 校验不过）全盖掉。
  const handoffSaved = fs.readFileSync(HANDOFF, 'utf8');
  const rollback = () => { try { fs.writeFileSync(HANDOFF, handoffSaved, 'utf8'); } catch (e) { /* 回滚写不动就保住原错误，别再抛 */ } };
  const ev = readEvents(transcript);
  if (!ev) fail(5, '读不到旧会话 transcript（' + (transcript || '文件不存在') + '）⇒ 未换会话');
  const all = collectTurns(ev).map((t) => Object.assign(t, { user: stripReminders(t.user) }));
  // 交接提示、开场消息（seed）都没有业务信息，摘录时剔掉；只剩这些 ⇒ 不重写 §〇
  const useful = all.filter((t) => t.user && !/^【换会话前交接】/.test(t.user) && !/^交接已写好：/.test(t.user) && !/^【场景：/.test(t.user));
  if (!useful.length) {
    // 旧会话是空的/只有开场消息：沿用现有 §〇，只刷新时间戳让 2 小时闸放行（别用噪声覆盖真交接）
    const now = new Date();
    const nowStr = now.toLocaleString('zh-CN', { hour12: false });
    try { fs.utimesSync(HANDOFF, now, now); } catch (e) { /* 时间戳刷不动就交给后面的闸门报错 */ }
    // 2026-11-12：没有业务轮次也要**落一个占位文件** —— §〇 指针指向 面板交接\<id>.md，
    //   文件不存在就是死链（新会话照路径读不到，还会以为记忆丢了）。占位只声明"沿用上次"，不编内容。
    const panelFile0 = panelHandoverFile();
    try {
      fs.mkdirSync(path.dirname(panelFile0), { recursive: true });
      const role0 = readPanelRole();
      const prev0 = panelFile0.replace(/\.md$/, '-上一版.md');
      if (fs.existsSync(panelFile0)) { try { fs.copyFileSync(panelFile0, prev0); } catch (e) { /* 留不下上一版不影响 */ } }
      const txt0 = composePanelHandover({
        turns: [], allTurns: all.length, oldId: oldId, when: nowStr, panelId: PANEL, panelTitle: panelTitle, sceneName: sceneName, pinTarget: pinTarget, role: role0,
      }).replace('（最近几轮没有业务文字，可能只有工具调用）', '（旧会话无新业务轮次 ⇒ 沿用上一次交接；上一版见 `' + PANEL + '-上一版.md` 或 归档\\）');
      fs.writeFileSync(panelFile0, txt0, 'utf8');
    } catch (e) { say('WARN: 面板交接占位没写成（' + ((e && e.message) || e) + '）—— §〇 指针会指空'); }
    // 2026-11-12：即使没有新轮次，人格场景也把 §〇 收敛成当前项目表 ——
    //   否则第一次「空轮次换会话」之后，那段 3.8 KB 的旧正文还留在 §〇 里，下一次交接仍然撞 4 KB 红线。
    //   其他场景保留原结构，这里只走 no-op（不删上次交接 / 下一步）。
    const rw0 = rewriteSec0ToCurrentProject();
    if (!rw0.ok) say('WARN: §〇 未收敛（' + rw0.why + '），下次交接可能撞 4 KB 红线');
    // 2026-11-12：定位卡/场景 json 可能刚被换会话或项目切换改过 ⇒ 卡指纹必过期。
    //   换会话流程**无条件先 stamp 再校验**，别把「卡过期」当失败抛给用户。
    const st = runMem('stamp');
    if (st.stdout) say(String(st.stdout).trimEnd());
    if (st.status !== 0) {
      rollback();
      if (st.stderr) console.error(String(st.stderr).trimEnd());
      fail(5, '盖章（stamp）失败（退出码 ' + st.status + '，已回滚 §〇）⇒ 未换会话');
    }
    const chk = runMem('check');
    if (chk.status !== 0) {
      rollback();
      const first = String(chk.stdout || '').split(/\r?\n/).filter((l) => l.includes('✗')).slice(0, 4).join('；');
      if (chk.stdout) console.error(String(chk.stdout).trimEnd());
      fail(5, '交接校验没过：' + (first || '见上方输出') + '（已回滚 §〇）⇒ 未换会话');
    }
    step('1/3', '交接', '旧会话没有新的业务轮次 ⇒ 沿用现有 §〇（已刷新时间戳 + stamp）');
    return { turns: 0 };
  }
  const turns = useful;

  // 5.1 先走场景记忆的「交接」：把旧版整份归档 + 补骨节 + 盖章（只追加，不覆盖历史）
  const h = runMem('交接');
  if (h.stdout) say(String(h.stdout).trimEnd());
  if (h.status !== 0) {
    rollback();
    if (h.stderr) console.error(String(h.stderr).trimEnd());
    fail(5, '场景记忆交接命令失败（退出码 ' + h.status + '，已回滚 §〇）⇒ 未换会话');
  }

  // 5.2 面板级交接文件：完整摘要写独立文件（容量宽松、各面板互不覆盖）
  const when = new Date().toLocaleString('zh-CN', { hour12: false });
  const panelFile = panelHandoverFile();
  const prevFile = panelFile.replace(/\.md$/, '-上一版.md');
  const role = readPanelRole();
  if (fs.existsSync(panelFile)) {
    try { fs.mkdirSync(path.dirname(prevFile), { recursive: true }); fs.copyFileSync(panelFile, prevFile); } catch (e) { /* 留不下上一版不影响本次 */ }
  }
  try {
    fs.mkdirSync(path.dirname(panelFile), { recursive: true });
    fs.writeFileSync(panelFile, composePanelHandover({
      turns: turns, allTurns: all.length, oldId: oldId, when: when, panelId: PANEL, panelTitle: panelTitle, sceneName: sceneName, pinTarget: pinTarget, role: role,
    }), 'utf8');
  } catch (e) { rollback(); fail(5, '写面板交接文件失败：' + ((e && e.message) || e) + ' ⇒ 未换会话（已回滚 §〇）'); }

  // 5.3 人格场景 §〇 只保留「当前项目」表（完整交接已进 归档\ 与 面板交接\，不再往 §〇 塞正文/指针）
  //   其他场景保留原有 §〇 结构，避免把各自的「下一步/卡点」删掉。
  //   这条同时解掉人格场景的两个老毛病：① 两个 AI 面板抢同一段 §〇；② 整段 §〇 4 KB 红线一撞就”换不动”。
  const rw = rewriteSec0ToCurrentProject();
  if (!rw.ok) { rollback(); fail(5, rw.why + ' ⇒ 未换会话；先精简当前项目表（这张表本身只有几十字节）'); }
  step('1/3', '交接', '已写面板交接（' + turns.length + ' 轮）→ ' + (rw.kept ? '§〇 保持原结构（非人格场景）' : '§〇 只留当前项目表') + '（' + rw.bytes + ' B）');

  // 5.4 无条件 stamp 再校验：定位卡可能刚被项目切换/上次换会话改过，卡指纹就会过期；
  //     这属于机械问题，不该把“卡过期”抛给用户。校验不过才回滚 §〇。
  const st = runMem('stamp');
  if (st.stdout) say(String(st.stdout).trimEnd());
  if (st.status !== 0) {
    rollback();
    if (st.stderr) console.error(String(st.stderr).trimEnd());
    fail(5, '盖章（stamp）失败（退出码 ' + st.status + '，已回滚 §〇）⇒ 未换会话');
  }
  const chk = runMem('check');
  if (chk.status !== 0) {
    rollback();
    const first = String(chk.stdout || '').split(/\r?\n/).filter((l) => l.includes('✗')).slice(0, 4).join('；');
    if (chk.stdout) console.error(String(chk.stdout).trimEnd());
    if (chk.stderr) console.error(String(chk.stderr).trimEnd());
    fail(5, '交接校验没过：' + (first || '见上方输出') + '（已回滚 §〇）⇒ 未换会话');
  }
  say('✓ 交接完成：§〇 已更新并通过结构校验（' + rw.bytes + ' B）');
  return { turns: turns.length };
}

// 6. prompt 模式：老路径（让旧会话自己写），等这一轮结束；默认不用
async function waitPromptHandoff() {
  step('1/3', '交接', '投递交接提示，等旧会话这一轮结束…');
  const personaScene = String(sceneName || '') === '胡闹的大肥鱼';
  const TIP = personaScene
    ? '【换会话前交接】请现在把本轮结论写进本场景的 `场景记忆\\<场景>\\场景私有记忆.md` 的 §〇 当前项目表：'
      + '只更新 `### 当前项目` 这张表（项目 / 记忆文件 / 状态 / 下一步）。'
      + '不要再写「上次交接 / 私有记忆变更 / 下一步·卡点 / 全貌」；完整交接写在 `面板交接\\<面板id>.md`。'
      + '只改这张表，别新建文件、别动历史段落。写完只回一句「交接已更新」即可，不要做别的事。'
    : '【换会话前交接】请现在把本轮结论写进本场景的 `场景记忆\\<场景>\\场景私有记忆.md` 的 §〇：'
      + '按本场景现有结构更新「上次交接 / 当前项目 / 私有记忆变更 / 下一步·卡点」，保留已有的职责与历史段落。'
      + '完整摘要同时写进 `面板交接\\<面板id>.md`。写完只回一句「交接已更新」即可，不要做别的事。';
  const ev0 = readEvents(transcript);
  if (!ev0) fail(5, '读不到旧会话 transcript ⇒ 未换会话');
  const turnsBefore = (turnStats(ev0) || { count: 0 }).count;
  const startsBefore = ev0.filter((e) => e.type === 'turn/start').length;
  const inFlight = (startsBefore - turnsBefore) === 1;
  const target = turnsBefore + 1 + (inFlight ? 1 : 0);
  const base = ev0.length;
  const sec0 = sec0Range(fs.readFileSync(HANDOFF, 'utf8'));
  try { await promptSession(oldId, TIP, await getCookie()); }
  catch (e) { fail(5, '投递失败，未换会话：' + ((e && e.message) || e)); }

  const t0 = Date.now();
  let deadline = t0 + TIMEOUT * 1000;
  let done = false, turnsNow = turnsBefore;
  let lastLen = ev0.length, lastMtime = mtimeOf(transcript);
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    const ev = readEvents(transcript);
    const st = turnStats(ev);
    turnsNow = st ? st.count : 0;
    let startIdx = -1;
    if (ev) {
      for (let i = ev.length - 1; i >= base; i--) {
        if (ev[i] && ev[i].type === 'user/message' && msgText(ev[i]).includes('【换会话前交接】')) { startIdx = i; break; }
      }
      if (startIdx >= 0) {
        if (ev.some((e, i) => i > startIdx && e.type === 'turn/end')) { done = true; break; }
      } else if (st && st.count >= target) { done = true; break; }
      const mt = mtimeOf(transcript);
      // 还在写（新事件/文件时间前进）⇒ 期限推到「最后一次进展 + TIMEOUT」，不按固定秒数硬切
      if (ev.length > lastLen || mt > lastMtime) {
        lastLen = Math.max(lastLen, ev.length);
        lastMtime = Math.max(lastMtime, mt);
        deadline = Math.max(deadline, Date.now() + TIMEOUT * 1000);
      }
    }
  }
  if (!done) {
    fail(4, '等交接超时（' + Math.round((Date.now() - t0) / 1000) + ' 秒）⇒ 交接可能还在进行，已放弃换会话，绑定没动；可稍后重试或改用默认的 --mode transcript');
  }
  // 复核 §〇 真变了
  const sec1 = sec0Range(fs.readFileSync(HANDOFF, 'utf8'));
  if (!sec0 || !sec1 || sec0.sec === sec1.sec) {
    fail(5, '旧会话这一轮没写 §〇（内容没变化）⇒ 未换会话；请改用默认 --mode transcript，或手工写好 §〇 再换');
  }
  step('1/3', '交接', '旧会话已写完（' + Math.round((Date.now() - t0) / 1000) + ' 秒，共 ' + turnsNow + ' 轮）');
  // 同样：stamp 无条件先跑，再校验（卡指纹过期属于机械问题，不该当失败抛给用户）
  const st = runMem('stamp');
  if (st.stdout) say(String(st.stdout).trimEnd());
  if (st.status !== 0) fail(5, '盖章（stamp）失败（退出码 ' + st.status + '）⇒ 未换会话');
  const chk = runMem('check');
  if (chk.status !== 0) {
    const first = String(chk.stdout || '').split(/\r?\n/).filter((l) => l.includes('✗')).slice(0, 4).join('；');
    if (chk.stdout) console.error(String(chk.stdout).trimEnd());
    fail(5, '交接校验没过：' + (first || '见上方输出') + ' ⇒ 未换会话');
  }
}

// 7. 轮换：流式转发 switch-session.mjs 的输出，抽新会话 id 与关键步骤
function rotate(force, receipt) {
  step('2/3', '建会话', '开始轮换…');
  return new Promise((resolve) => {
    // 2026-11-17：默认不写开场消息——交接由「记忆回响」插件每轮 pre-step 注入；
    //   --seed 才走旧行为（轮询 transcript 看轮次真的开始就取消，最多 3 秒）。
    const args = [path.join(SHELL, 'scripts', 'switch-session.mjs'), PANEL, '--go'];
    if (force) args.push('--force');
    // 2026-11-20：本流程（transcript / prompt）刚写完交接并过了 check ⇒ 带收据，
    //   闸门不再拿"文件修改时间"猜，避免每次使用都假失败一次。
    if (receipt) args.push(RECEIPT_FLAG);
    let child;
    try {
      child = spawn(NODE, args, { cwd: SHELL, env: Object.assign({}, process.env, { DSH_HOME }), windowsHide: true });
    } catch (e) { fail(6, '启动换会话失败：' + ((e && e.message) || e)); }
    let all = '', buf = '', newId = '', got3 = false, timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch (e) { /* ignore */ } }, 180000);
    const onLine = (line) => {
      if (!line.trim()) return;
      say(line);
      const m = line.match(/新会话已建[：:]\s*(session-[0-9a-f-]{8,})/);
      if (m && !newId) { newId = m[1]; step('2/3', '建会话', newId); }
      // 换绑 + 重载合并成第 3 行：面板重载提示出现时才算做完（不额外占一行）
      if (!got3 && /面板会自动重载|reload-panels/.test(line)) { got3 = true; step('3/3', '换绑', 'json / 索引已回写 · 面板重载已触发'); }
    };
    const pump = (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { all += d; pump(d); });
    child.stderr.on('data', (d) => { all += d; pump(d); });
    child.on('error', (e) => { clearTimeout(timer); fail(6, '换会话进程启动失败：' + ((e && e.message) || e)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (buf.trim()) onLine(buf.trim());
      if (timedOut) { fail(6, '轮换超过 180 秒被中止（可手动跑 switch-session.mjs ' + PANEL + ' --go 复查）'); }
      if (code !== 0) {
        console.error('✗ 轮换失败（退出码 ' + code + '）：' + (all.split(/\r?\n/).filter((l) => /^\s*[·✗]/.test(l)).slice(-3).join(' ') || '见上方输出'));
        process.exit(code || 1);
      }
      if (!newId) {
        const m = all.match(/(session-[0-9a-f]{8}-[0-9a-f-]{27,})/);
        if (m) newId = m[1];
      }
      if (!got3) step('3/3', '换绑', 'json / 索引已回写（重载提示未出现，面板可手动 ⟳）');
      resolve({ newId });
    });
  });
}

// 8. 主流程
(async () => {
  const t0 = Date.now();
  if (MODE === 'transcript') writeTranscriptHandoff();
  else if (MODE === 'prompt') await waitPromptHandoff();
  else step('1/3', '交接', 'direct 模式：跳过写交接');

  if (HANDOFF_ONLY) { console.log('（--handoff-only：交接已处理，按参数要求不轮换）'); process.exit(0); }

  // transcript / prompt：1/3 刚写完交接并过了 check ⇒ 带收据（不再看墙钟）；direct：不写交接，走 --force
  const r = await rotate(MODE === 'direct', MODE !== 'direct');
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  // 9. 换完再确认 §〇 在（transcript 模式刚写过，这里只兜底）
  if (r.newId && fs.existsSync(HANDOFF)) {
    const sec = sec0Range(fs.readFileSync(HANDOFF, 'utf8'));
    if (!sec || !/上次交接/.test(sec.sec)) console.log('WARN: 已换会话，但 §〇 里找不到「上次交接」小节');
  }
  console.log('✓ 换会话完成（' + elapsed + ' 秒）');
  if (r.newId) console.log('NEWID: ' + r.newId);
  console.log('ELAPSED: ' + elapsed);
  process.exit(0);
})().catch((e) => { console.error('✗ 未处理的异常：' + ((e && e.stack) || e)); process.exit(1); });
