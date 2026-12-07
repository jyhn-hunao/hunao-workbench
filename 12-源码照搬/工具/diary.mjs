#!/usr/bin/env node
// @功能台 {"name":"写日记","group":"memory","freq":"daily","plain":"让「胡闹的大肥鱼」写今天或某天的日记；默认只给自己看、不进开场注入。","why":"她要像个独立虚拟人，得有自己过日子的痕迹；每天 23:00 自动写，漏了可手动补。","label":"写日记","timeout":960000}
// diary.mjs —— 「胡闹的大肥鱼」每晚写日记（2026-11-25）
//
// 为什么要有它：她要像个独立的虚拟人，就得有「自己的日子」——每天睡前把今天写给自己看，
//   而不是只在你问的时候才开口。日记默认只给自己看、不进开场注入；你想看就主动读。
//
// 它做什么（复用 dispatch-common.mjs 的引擎调用，不另写一套）：
//   1) 收集这一天的人格素材（聊过什么 / 记住了什么 / 答应没办）；
//   2) 把「写日记」的指令投给「胡闹的大肥鱼」会话，让她用自己的语气写；
//   3) 等她写完那一轮，把正文落盘 场景记忆\胡闹的大肥鱼\日记\YYYY-MM-DD.md，并进索引。
//
// 用法：
//   node 工具\diary.mjs 写 [--dry] [--timeout 900] [--日 YYYY-MM-DD] [--覆盖]
//     写今天；--日 可补写某天（已存在默认不覆盖，--覆盖 才重写）；--dry 只打印将投递的指令
//   node 工具\diary.mjs 读 [--天 YYYY-MM-DD]              读某天日记（默认今天）
//   node 工具\diary.mjs 读 --最近 7                        列最近 7 篇（日期 · 首行）
//
// 退出码：0 成功 / 1 引擎没在线或等不到她写完 / 2 参数或前置不成立

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DSH_HOME, SHELL, loadSessions, resolveSession, transcriptOf, nowStamp
} from './dispatch-common.mjs';
import { submitAndWait } from './task-client.mjs';
import { classifyMemory, writeProjectMemory } from './memory-attribution.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PERSONA = '胡闹的大肥鱼';
const MEM = path.join(DSH_HOME, '场景记忆', PERSONA);
const PERSONA_TOOL = path.join(HERE, 'persona-memory.mjs');
const SCENE_TOOL = path.join(HERE, 'scene-memory.mjs');
const DIARY_DIR = path.join(MEM, '日记');
const IDX = path.join(DIARY_DIR, '_索引.md');
const IDX_LONG = path.join(MEM, '记忆', '_索引.md');
const IDX_TALK = path.join(MEM, '对话', '_索引.md');
const TODO = path.join(MEM, '_待办.md');

const argv = process.argv.slice(2);
const cmd = String(argv[0] || '');
const has = (k) => argv.includes(k);
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] || d) : d; };
const say = (s) => console.log(s);

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
function validDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), day = Number(m[3]);
  const d = new Date(y, mo - 1, day);
  return d.getFullYear() === y && d.getMonth() === mo - 1 && d.getDate() === day;
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { return ''; }
}

function ensureDirs() {
  fs.mkdirSync(DIARY_DIR, { recursive: true });
  if (!fs.existsSync(IDX)) fs.writeFileSync(IDX, '# 日记索引\n\n> 一行一条：日期 · 首行。只追加。\n\n', 'utf8');
}

// 3.0 认她「此刻」的会话：pet.json 的 pet-ai 是面板真身，标题只是备份。
//   2026-12-02 修：主会话换过之后，旧会话仍叫「胡闹的大肥鱼」且已归档（投进去必然 blocked），
//   只按标题认会一直投到那条死会话上 —— 日记连续一周 exit 1 就是这个原因。
function personaSession(sessions) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(SHELL, 'scenarios', 'pet.json'), 'utf8'));
    const p = (Array.isArray(j.panels) ? j.panels : []).find((x) => x && x.id === 'pet-ai');
    const sid = String((p && p.sessionId) || '');
    if (sid && (sessions.has(sid) || transcriptOf(sid))) {
      return sessions.get(sid) || { id: sid, title: String(p.sessionTitle || PERSONA) };
    }
  } catch (e) { /* 场景文件读不了就按标题兜底 */ }
  return resolveSession(sessions, PERSONA);
}

// 1. 收集素材：默认今天，也可指定补写日期；对话 / 记忆索引里只要含这一天，各限 12 行
function collectMaterial(d = today()) {
  const rows = [];
  const pick = (file, label) => {
    const lines = readText(file).split(/\r?\n/).filter((l) => l.startsWith('- ') && l.includes(d)).slice(-12);
    if (lines.length) rows.push('## ' + label + '（' + d + '）', lines.join('\n'));
  };
  pick(IDX_TALK, '聊过什么');
  pick(IDX_LONG, '记住了什么');
  const todo = readText(TODO).split(/\r?\n/).filter((l) => /^- \[ \]/.test(l.trim())).slice(0, 8);
  if (todo.length) rows.push('## 答应还没办', todo.join('\n'));
  return rows.length ? rows.join('\n') : '（今天没有新的聊天、记忆和未办事项）';
}

// 2. 写日记指令：第一人称、只给自己看、用她平时的语气；明确要写多句，别被聊天风格裁成两行
function diaryPrompt(material, marker, d = today()) {
  const when = d === today() ? '今天' : d + ' 这一天';
  return [
    '【系统日记任务 ' + marker + '】',
    '写' + when + '的日记。这不是有人找你聊天，是写给自己看的私密日记。',
    '',
    '要求：',
    '1. 第一人称，像睡前自己写给自己，不汇报、不回复谁、不列点、不写「作为AI」。',
    '2. 用你平时说话的样子：短句、淡一点、不装可爱、不硬找话。',
    '3. 写四样：' + when + '主要聊了什么 / 记住了谁、记下哪件事 / 现在什么感受 / 明天想做什么或提醒自己什么。',
    '4. 只写 8~14 句，最多 3 段。',
    '5. 正文写完后，空一行，再写两块给系统提炼用（没有就写「（无）」）：',
    '记忆候选每条开头标性质：事实 / 状态 / 推测。',
    '【记忆候选】',
    '- 事实：他明确说过、你确认过的偏好或事实 ｜ 要点一 ｜ 要点二',
    '- 状态：最近 / 这几天 / 今天的状态，会过时（能写就写「至 YYYY-MM-DD」）｜ 要点',
    '- 推测：你自己的判断、感觉、猜的 ｜ 要点',
    '【待办候选】',
    '- 谁答应了谁、要办什么',
    '6. 记忆候选只写「以后还会用到」的事；当天流水、空泛总结（如「今天没什么可记」「各干各的」）不要写；没有就写（无）。',
    '7. 项目里的技术细节（库名 / 端口 / 依赖 / 构建 / 接口 / 配置 / 报错）不要写进「记忆候选」——那是项目记忆的事；「记忆候选」只写关于他、你们关系、你自己的感受。',
    '这两块不进日记正文，正文里不要提到它们。',
    '',
    '这一天的素材（只有这些，别编）：',
    material,
    '',
    '直接开始写正文，不要标题、不要「日记」两个字、不要复述上面这些要求。'
  ].join('\n');
}

// 3.1 把日记拆成「正文 + 记忆候选 + 待办候选」：模型偶尔会漏写标记，漏了就整篇当正文
function trivialCandidate(s) {
  const t = String(s || '').replace(/^\d{4}-\d{2}-\d{2}\s*/, '').trim();
  return /^（?无）?$/.test(t) ||
    /基本没什么可记|没什么可记|没什么新东西|各干各的|一切照旧|和平时一样/.test(t);
}
function splitCandidates(text) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  const at = clean.search(/【记忆候选】/);
  if (at < 0) return { body: clean, memory: [], todo: [] };
  const body = clean.slice(0, at).trim();
  const tail = clean.slice(at);
  const memRaw = (tail.match(/【记忆候选】([\s\S]*?)(?=【待办候选】|$)/) || [])[1] || '';
  const todoRaw = (tail.match(/【待办候选】([\s\S]*)$/) || [])[1] || '';
  const rows = (s) => s.split('\n')
    .map((l) => l.replace(/^[-*]\s*/, '').replace(/\*\*/g, '').trim())
    .filter((l) => l && l !== '（无）' && l !== '(无)');
  return {
    body: body || clean,
    memory: rows(memRaw).filter((l) => !trivialCandidate(l)).slice(0, 3),
    todo: rows(todoRaw).filter((l) => !trivialCandidate(l)).slice(0, 2)
  };
}

// 3.2 候选写回人格记忆：仍走 persona-memory.mjs 的闸门（相似拒写 / 确认开关都在它那边）
//     2026-12-03：候选必须带性质（事实 / 状态 / 推测），避免「她自己的判断」被当成用户事实；
//     没标性质按「推测」处理（宁可标轻，不把猜测写成事实），状态没写截止日就默认 30 天后过期。
function addDays(d, n) {
  const x = new Date(String(d) + 'T00:00:00');
  x.setDate(x.getDate() + Number(n || 0));
  const p = (v) => String(v).padStart(2, '0');
  return x.getFullYear() + '-' + p(x.getMonth() + 1) + '-' + p(x.getDate());
}

function parseMemoryCandidate(raw, d) {
  let text = String(raw || '').replace(/^\d{4}-\d{2}-\d{2}\s*/, '').trim();
  let conf = '推测';
  const tag = text.match(/^(事实|状态|推测|猜测|判断)\s*[:：]\s*/);
  if (tag) {
    conf = tag[1] === '事实' ? '事实' : tag[1] === '状态' ? '状态' : '推测';
    text = text.slice(tag[0].length).trim();
  }
  let expires = '';
  const exp = text.match(/[（(]?\s*至\s*(\d{4}-\d{2}-\d{2})\s*[）)]?/);
  if (exp) { expires = exp[1]; text = text.replace(exp[0], '').trim(); }
  if (conf === '状态' && !expires) expires = addDays(d, 30);
  return { text, conf, expires };
}

function rememberCandidates(cands, d = today()) {
  let mem = 0, todo = 0;
  const run = (args) => spawnSync(process.execPath || 'node', [PERSONA_TOOL, ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000
  });
  for (const r of cands.memory) {
    const parsed = parseMemoryCandidate(r, d);
    const parts = parsed.text.split(/[｜|]/).map((x) => x.trim()).filter(Boolean);
    if (!parts.length) continue;
    const title = parts[0].replace(/^\d{4}-\d{2}-\d{2}\s*/, '').trim();
    if (!title || trivialCandidate(title)) continue;

    // 1. 归属判定：项目知识改投 项目根\memory\，技术味重但没项目名不进人格记忆
    const points = parts.slice(1).length ? parts.slice(1) : [title];
    const cls = classifyMemory({ title, body: points.join('\n'), memRoot: path.dirname(MEM) });
    if (cls.target === 'project') {
      const w = writeProjectMemory({
        project: cls.project, category: cls.category, title, points,
        noEvidence: '日记候选自动改投（' + d + '）',
      });
      if (w.code === 0) { mem++; say('· 项目记忆：' + cls.project.name + ' / ' + cls.category + ' · ' + title); }
      else say('✗ 项目记忆写入失败：' + title + ' → ' + (w.out.trim().split(/\r?\n/).pop() || w.code));
      continue;
    }
    if (cls.target === 'ask') {
      say('· 跳过疑似项目知识（没点名项目）：' + title + ' ⇒ ' + cls.reasons.join('；'));
      continue;
    }

    // 2. 个人事实：仍走 persona-memory 的闸门（相似拒写 / 确认开关都在它那边）
    const args = ['写', '--类', '记忆', '--标题', title, '--要点', points.join('|'), '--日期', d,
      '--来源', '日记', '--性质', parsed.conf, '--自动'];
    if (parsed.expires) args.push('--过期', parsed.expires);
    const res = run(args);
    if (res.status === 0) mem++;
  }
  for (const r of cands.todo) {
    const title = String(r || '').replace(/^\d{4}-\d{2}-\d{2}\s*/, '').trim();
    if (!title || trivialCandidate(title)) continue;
    const res = run(['写', '--类', '待办', '--标题', title, '--日期', d]);
    if (res.status === 0) todo++;
  }
  if (mem || todo) say('✓ 从日记提炼：记忆 ' + mem + ' 条（含项目改投）· 待办 ' + todo + ' 条');
  return mem + todo;
}

// 3.3 写完立刻刷分条索引，神经元与下钻页不用等人手动跑
function refreshSceneIndex() {
  const res = spawnSync(process.execPath || 'node', [SCENE_TOOL, '索引', '--场景', PERSONA], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000
  });
  say(res.status === 0 ? '✓ 索引已刷' : '⚠ 索引刷新失败：' + String((res.stdout || '') + (res.stderr || '')).trim());
}

// 3. 写某一天：投任务 → 等引擎收口 → 落盘（默认今天；--日 可补写，已存在则拒绝覆盖）
async function cmdWrite() {
  const dry = has('--dry');
  const timeoutSec = Number(val('--timeout', '900')) || 900;
  const d = String(val('--日', today())).trim();
  if (!validDay(d)) { say('✗ --日 要真实存在的 YYYY-MM-DD：' + d); return 2; }
  const outFile = path.join(DIARY_DIR, d + '.md');

  ensureDirs();
  if (fs.existsSync(outFile) && fs.statSync(outFile).size > 0 && !has('--覆盖') && !dry) {
    say('✓ ' + d + ' 的日记已经存在，不覆盖：' + path.relative(ROOT, outFile) + '（要重写加 --覆盖）');
    return 0;
  }
  const material = collectMaterial(d);
  const marker = 'diary-' + d + '-' + crypto.randomBytes(3).toString('hex');
  const prompt = diaryPrompt(material, marker, d);

  if (dry) {
    say('--dry：不投递，只打印将投给「' + PERSONA + '」的指令（' + prompt.length + ' 字，日期 ' + d + '）');
    say('---\n' + prompt + '\n---');
    return 0;
  }

  const sessions = loadSessions();
  const to = personaSession(sessions);
  if (!to) { say('✗ 找不到她的面板会话（pet.json 的 pet-ai）：先在工作台开着她，或引擎没在跑'); return 2; }

  say('日记：投给「' + (to.title || to.id) + '」写 ' + d + ' 的日记');
  const task = await submitAndWait({
    kind: 'diary',
    sessionId: to.id,
    prompt,
    title: d,
    timeoutMs: timeoutSec * 1000,
  });
  if (!task.ok || !task.text) {
    say('✗ 任务没写完（' + (task.state || 'unknown') + '）：' + (task.error || '空正文'));
    say('  引擎可能忙、或这一轮被别的活占了；晚点再跑一次：node 12-源码照搬\\工具\\diary.mjs 写' + (d !== today() ? (' --日 ' + d) : ''));
    return 1;
  }
  say('✓ 她写完了（task ' + task.task.id + '）');

  const cands = splitCandidates(task.text);
  const body = cands.body;
  const file = outFile;
  const fm = '---\ndate: ' + d + '\n---\n\n' + body + '\n';
  fs.writeFileSync(file, fm.replace(/\n/g, '\r\n'), 'utf8');
  const line = '- ' + d + ' · ' + firstLine(body);
  if (!readText(IDX).includes(line)) {
    fs.writeFileSync(IDX, readText(IDX).replace(/\s*$/, '\r\n') + line + '\r\n', 'utf8');
  }
  say('✓ 日记已落盘：' + path.relative(ROOT, file) + '（' + body.length + ' 字）');
  rememberCandidates(cands, d);
  refreshSceneIndex();
  return 0;
}

function firstLine(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > 60 ? t.slice(0, 60) + '…' : t;
}

// 5. 读：读某天 / 今天，或列最近 N 篇
function cmdRead() {
  ensureDirs();
  if (has('--最近')) {
    const n = Math.max(1, Number(val('--最近', '7')) || 7);
    const files = fs.readdirSync(DIARY_DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().slice(-n);
    if (!files.length) { say('还没有日记（跑一次「写」就有了）'); return 0; }
    say('最近 ' + files.length + ' 篇：');
    for (const f of files) {
      const body = readText(path.join(DIARY_DIR, f)).replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '').trim();
      say('- ' + f.replace(/\.md$/, '') + ' · ' + firstLine(body));
    }
    return 0;
  }
  const d = String(val('--天', today())).trim();
  const file = path.join(DIARY_DIR, d + '.md');
  if (!fs.existsSync(file)) { say('没有 ' + d + ' 的日记（' + (d === today() ? '今天还没写' : '这天没写') + '）'); return 0; }
  say('【' + d + ' 的日记】');
  say(readText(file).replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '').trim());
  return 0;
}

const table = { 写: cmdWrite, 读: cmdRead };
if (!table[cmd]) {
  say('用法：node 工具\\diary.mjs 写 [--dry] [--timeout 秒] ｜ 读 [--天 YYYY-MM-DD] ｜ 读 --最近 N');
  process.exit(2);
}

Promise.resolve(table[cmd]()).then((code) => process.exit(code)).catch((e) => {
  say('✗ ' + ((e && e.message) || e));
  process.exit(1);
});
