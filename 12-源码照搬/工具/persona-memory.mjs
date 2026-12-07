#!/usr/bin/env node
// persona-memory.mjs —— 「胡闹的大肥鱼」的记忆写入 / 召回 / 归档（2026-11-13）
//
// 为什么有它：人格层原先只在 AGENTS.md 写「该记的事写 记忆\ / 对话\ / _待办.md」，但没有可执行工具 ⇒
//   实际运行时记忆靠模型临时发挥，容易漏、容易重复、容易写成没索引的孤儿文件。这里给三件事一条固定路径：
//     · 记忆\<日期>-<标题>.md   长期的事（他是谁 / 偏好 / 答应过什么 / 判断错了的坑），带前置元数据，进 记忆\_索引.md
//     · 对话\<日期>-<来源>-<标题>.md  聊过什么（谁来找我、说了什么、我怎么回），进 对话\_索引.md
//     · _待办.md                答应没办的事，一行一条，同文不重复
//   隐私：这三个都在 12-源码照搬\.gitignore 里（本机不入库，与项目记忆分开）。
//
// 用法：
//   node 工具\persona-memory.mjs 写 --类 记忆 --标题 "用户偏好直接写代码交付" --要点 "不喜欢反复开浏览器验收|要求交付时就给代码" --性质 事实 --证据 "原话：以后别开浏览器测了" [--过期 2026-12-31] [--关于 胡闹]
//   node 工具\persona-memory.mjs 写 --类 记忆 --标题 "mlw 本地库名" --项目 mlw --要点 "..."   # 项目知识强制改投项目记忆
//   node 工具\persona-memory.mjs 写 --类 记忆 --标题 "他今天在 mlw 加班" --个人 --要点 "..."   # 个人事实，留在人格记忆
//   node 工具\persona-memory.mjs 写 --类 记忆 --标题 "..." --dry                                # 只判归属，不落盘
//   node 工具\persona-memory.mjs 写 --类 对话 --来源 QQ --标题 "和他在 QQ 上聊了桌宠设置" --正文 _临时\对话草稿.md
//   node 工具\persona-memory.mjs 写 --类 待办 --标题 "把 QQ 的主动钟接到人格设置"
//   node 工具\persona-memory.mjs 写 --类 记忆 --标题 "补昨天的日记提炼" --要点 "…" --日期 2026-11-24  （补写时用，默认今天）
//   node 工具\persona-memory.mjs 读 --词 "桌宠" --条 5 [--含过期]
//   node 工具\persona-memory.mjs 改 --路径 "记忆\2026-12-03-…md" --要点 "…" [--性质 推测] [--过期 无]
//   node 工具\persona-memory.mjs 软删 --路径 "记忆\…md" --原因 "记错了"
//   node 工具\persona-memory.mjs 回收站 / 恢复 --路径 … / 清空回收站
//   node 工具\persona-memory.mjs 归档 --天 180 [--dry]
//   node 工具\persona-memory.mjs 归档 --路径 "记忆\2026-12-01-xxx.md" [--到 项目迁移-20261207]   # 按条归档（迁出用）
//   node 工具\persona-memory.mjs 体检
//
// 退出码：0 成功 / 2 参数或前置不成立 / 3 需要人确认（设置里开了「写前确认」）/ 4 写失败或自检没过
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { withLock } from './dispatch-common.mjs';
import { classifyMemory, writeProjectMemory, findProject, suggestCommand } from './memory-attribution.mjs';

const require = createRequire(import.meta.url);
const pet = require('../外壳/pet-settings.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PERSONA = '胡闹的大肥鱼';
const MEM = path.join(pet.DSH_HOME, '场景记忆', PERSONA);
const DIR_LONG = path.join(MEM, '记忆');
const DIR_TALK = path.join(MEM, '对话');
const TODO = path.join(MEM, '_待办.md');
const IDX_LONG = path.join(DIR_LONG, '_索引.md');
const IDX_TALK = path.join(DIR_TALK, '_索引.md');
const CHECK = path.join(ROOT, '工具', 'scene-memory.mjs');
const WRITE_LOCK = path.join(pet.DSH_HOME, '.locks', '人格记忆写.lock');

const argv = process.argv.slice(2);
const cmd = String(argv[0] || '');
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] || d) : d; };
const has = (k) => argv.includes(k);
const say = (s) => console.log(s);

function today() { const d = new Date(); const p = (n) => (n < 10 ? '0' : '') + n; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }
function validDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), day = Number(m[3]);
  const d = new Date(y, mo - 1, day);
  return d.getFullYear() === y && d.getMonth() === mo - 1 && d.getDate() === day;
}
function slug(s) {
  return String(s || '').replace(/[\\/:*?"<>|\r\n]/g, ' ').trim().replace(/\s+/g, '-').slice(0, 40) || '未命名';
}
function ensureDirs() {
  fs.mkdirSync(DIR_LONG, { recursive: true });
  fs.mkdirSync(DIR_TALK, { recursive: true });
  if (!fs.existsSync(IDX_LONG)) fs.writeFileSync(IDX_LONG, '# 记忆索引\n\n> 一行一条：日期 · 标题 · 文件。只追加。\n\n', 'utf8');
  if (!fs.existsSync(IDX_TALK)) fs.writeFileSync(IDX_TALK, '# 对话索引\n\n> 一行一条：日期 · 来源 · 标题 · 文件。只追加。\n\n', 'utf8');
  if (!fs.existsSync(TODO)) fs.writeFileSync(TODO, '# 待办\n\n> 一行一条：`- [ ] 事情（登记日期）`。办完改成 `- [x]` 并写明结果。\n\n', 'utf8');
}
function addIndex(file, line) {
  const t = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (t.includes(line)) return false;
  fs.writeFileSync(file, t.replace(/\s*$/, '\n') + line + '\n', 'utf8');
  return true;
}

// 递归收 `记忆\` / `对话\` 下的 .md（`学习\` 这类子目录也算）；归档 / 回收站 / `_` 元文件跳过。
function walkMd(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('_') || e.name === '归档' || e.name === '回收站') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { out.push(...walkMd(p)); continue; }
    if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

// 一条记忆是不是已经过期：frontmatter 的 expires < 今天。
// 过期条目不进 `_近期.md`、不进 `读`，除非显式 `--含过期`。
function expiredFile(file) {
  try {
    if (!fs.existsSync(file)) return false;
    const fm = (fs.readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '';
    const exp = (fm.match(/^expires:\s*(\d{4}-\d{2}-\d{2})/m) || [])[1] || '';
    return !!exp && exp < today();
  } catch { return false; }
}
function addDays(d, n) {
  const x = new Date(String(d) + 'T00:00:00');
  x.setDate(x.getDate() + Number(n || 0));
  const p = (v) => String(v).padStart(2, '0');
  return x.getFullYear() + '-' + p(x.getMonth() + 1) + '-' + p(x.getDate());
}

// 3.2 近似去重：同一天的标题相等只是最粗的一层；这里按「去标点后的双字重合度」判近似，
//      命中就提示已有条目、不再写第二份（要强制另存加 --另存）。跨 记忆/对话 也一起查，防止同一件事两边各记一条。
function normTitle(s) { return String(s || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '').toLowerCase(); }
function grams(s) { const g = new Set(); for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2)); return g; }
function similarTitle(a, b) {
  const x = normTitle(a), y = normTitle(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const A = grams(x), B = grams(y);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const g of A) if (B.has(g)) hit += 1;
  return hit / Math.min(A.size, B.size);
}
function findSimilar(titleText) {
  for (const dir of [DIR_LONG, DIR_TALK]) {
    if (!fs.existsSync(dir)) continue;
    for (const full of walkMd(dir)) {
      const f = path.basename(full);
      const t = fs.readFileSync(full, 'utf8');
      const m = /^title:\s*(.+)$/m.exec(t) || /^#\s*(.+)$/m.exec(t);
      const old = m ? m[1].trim() : f.replace(/\.md$/, '');
      if (similarTitle(titleText, old) >= 0.7) return { file: full, title: old };
    }
  }
  return null;
}
// 待办近似：先去掉「的/了/和/我/他/去/写」这类虚词，再按双字重合度判。
// 只防「同一件事换句话再登记一遍」，不拦真正的新事项；阈值比记忆标题宽一点。
function todoCore(s) {
  return normTitle(s).replace(/[的了和与在到里还没等他她它去把被就都说要这那有你我先再一件下上中过会能可不也很太为跟给让将着呢吗啊]/g, '');
}
function todoNearDuplicate(titleText) {
  if (!fs.existsSync(TODO)) return '';
  for (const line of fs.readFileSync(TODO, 'utf8').split(/\r?\n/)) {
    if (!/^- \[ \]/.test(line.trim())) continue;
    const text = line.replace(/^- \[ \]\s*/, '').replace(/（\d{4}-\d{2}-\d{2}）\s*$/, '');
    if (similarTitle(todoCore(titleText), todoCore(text)) >= 0.55) return line.trim();
  }
  return '';
}

// 3.5 近期摘要：把「最近 10 条记忆索引 + 未办待办 5 条」压成一份 ≤2 KB 的小文件。
//     为什么有它：开场注入只带 §〇（人格卡），不读这份就等于「有记忆但想不起来」；
//     每轮读它成本很小，需要细节再用 读 --词 顺着看原文。
const RECENT = path.join(MEM, '_近期.md');
function rebuildRecent() {
  if (!fs.existsSync(IDX_LONG)) return;
  // 只把「还在活跃池」的条目放进近期：归档 / 过期的不再当现在说。
  const keep = (line) => {
    const m = line.match(/`([^`]+)`/);
    if (!m) return true;
    const rel = m[1].replace(/\\/g, '/');
    if (/(^|\/)(归档|回收站)(\/|$)/.test(rel)) return false;
    return !expiredFile(path.join(MEM, rel));
  };
  const lines = fs.readFileSync(IDX_LONG, 'utf8').split('\n').filter((x) => x.startsWith('- ') && keep(x)).slice(-10);
  const todo = fs.existsSync(TODO) ? fs.readFileSync(TODO, 'utf8').split('\n').filter((x) => /^- \[ \]/.test(x.trim())).slice(-5) : [];
  const talkIdx = fs.existsSync(IDX_TALK) ? fs.readFileSync(IDX_TALK, 'utf8').split('\n').filter((x) => x.startsWith('- ')).slice(-5) : [];
  const txt = [
    '# 近期记忆（工具自动生成，别手改）',
    '',
    '> 开场先读这份；要细节就 `node 12-源码照搬\\工具\\pet.mjs 记 读 --词 "…"` 顺着文件看原文。',
    '',
    '## 长期的事（最近 10 条）',
    lines.length ? lines.join('\n') : '（还没记）',
    '',
    '## 聊过什么（最近 5 条）',
    talkIdx.length ? talkIdx.join('\n') : '（还没记）',
    '',
    '## 答应没办',
    todo.length ? todo.join('\n') : '（没有未办）',
    ''
  ].join('\n');
  fs.writeFileSync(RECENT, txt, 'utf8');
}
function checkScene() {
  const r = spawnSync(process.execPath || 'node', [CHECK, 'check', '--场景', PERSONA], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  const out = String((r.stdout || '') + (r.stderr || '')).trim();
  return { ok: r.status === 0, out };
}
// 写完立刻刷分条索引：否则神经元与开场注入都要等下一次手动 `索引`
function refreshSceneIndex() {
  const r = spawnSync(process.execPath || 'node', [CHECK, '索引', '--场景', PERSONA], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  const out = String((r.stdout || '') + (r.stderr || '')).trim();
  return { ok: r.status === 0, out };
}

// 1. 写：记忆 / 对话 / 待办
//    入口先拿跨进程写锁：采集、通道、日记可能同时写，_索引.md 与 _近期.md 都是读改写，
//    不锁会互相覆盖；正文各自独立文件，锁只保护索引与近期这两份派生。
function cmdWrite() {
  return withLock(WRITE_LOCK, cmdWriteInner);
}
function cmdWriteInner() {
  const kind = String(val('--类', '记忆'));
  const title = String(val('--标题', '')).trim();
  const date = String(val('--日期', today())).trim();
  const sys = pet.getSettings().memory || {};
  if (!title) { say('✗ 缺 --标题 "<一句话标题>"'); return 2; }
  if (!validDay(date)) { say('✗ --日期 要真实存在的 YYYY-MM-DD：' + date); return 2; }
  if (kind === '待办') {
    // 待办是「答应没办」，留在人格层；但明确属于某个项目时加 [项目名] 前缀，方便一眼归类
    const p = findProject(title, path.dirname(MEM));
    const named = p && [p.name].concat(p.aliases).some((n) => title.toLowerCase().startsWith(String(n).toLowerCase()));
    const text = p && !named && !title.startsWith('[' + p.name + ']') ? '[' + p.name + '] ' + title : title;
    if (has('--dry')) { say('[dry] 将登记待办：' + text); return 0; }
    ensureDirs();
    const line = '- [ ] ' + text + '（' + date + '）';
    const t = fs.readFileSync(TODO, 'utf8');
    const near = todoNearDuplicate(text);
    if (t.includes(text)) { say('✓ 待办里已有这条，不重复登记：' + text); return 0; }
    if (near) { say('✓ 待办里已有相近条目，不重复登记：' + near); return 0; }
    fs.writeFileSync(TODO, t.replace(/\s*$/, '\n') + line + '\n', 'utf8');
    rebuildRecent();
    refreshSceneIndex();
    say('✓ 已登记待办：' + text);
    return 0;
  }
  if (kind !== '记忆' && kind !== '对话') { say('✗ --类 只认 记忆 / 对话 / 待办'); return 2; }

  // 1.5 正文先组出来：归属判定要看内容（--正文 优先，其次 --要点）
  let body = '';
  const src = String(val('--正文', ''));
  if (src) {
    const p = path.isAbsolute(src) ? src : path.resolve(process.cwd(), src);
    if (!fs.existsSync(p)) { say('✗ --正文 指向的文件不存在：' + p); return 2; }
    body = fs.readFileSync(p, 'utf8').trim();
  } else {
    const pts = String(val('--要点', '')).split(/[|｜]/).map((x) => x.trim()).filter(Boolean);
    if (!pts.length) { say('✗ 缺内容：给 --要点 "a|b" 或 --正文 <md路径>'); return 2; }
    body = pts.map((x) => '- ' + x).join('\n');
  }
  body = body.replace(/^\s*#\s+[^\r\n]*\r?\n/, '').trim().replace(/\r?\n/g, '\r\n');

  // 1.6 归属判定（2026-12-07）：项目业务知识改投 项目根\memory\；技术味重但没点名项目先问。
  //   为什么放在人格设置/去重之前：否则会先被「已有相近条目」挡住，项目记忆永远补不上。
  if (kind === '记忆' && !has('--个人')) {
    const cls = classifyMemory({ title, body, memRoot: path.dirname(MEM), project: String(val('--项目', '')).trim() });
    if (cls.target === 'project') {
      const ev = String(val('--证据', '')).trim();
      const r = writeProjectMemory({
        project: cls.project, category: cls.category, title, body,
        evidence: ev ? [ev] : [],
        noEvidence: ev ? '' : '人格场景自动改投（来源：' + String(val('--来源', '工作台')) + '）',
        dry: has('--dry'),
      });
      say('· 归属：项目知识 → 项目记忆 ' + cls.project.name + ' / ' + cls.category + '（不写人格记忆）');
      if (r.out.trim()) say(r.out.trim());
      return r.code === 0 ? 0 : 4;
    }
    if (cls.target === 'ask') {
      say('✗ 这段像项目知识，但没点名项目：' + cls.reasons.join('；'));
      say('  补 --项目 <名字> 再写；确认是个人事实就加 --个人。示例：' + suggestCommand({ root: '<项目根>' }, cls.category, title));
      return 3;
    }
  }

  // 开关与确认：设置里关掉就不写；开了「写前确认」必须人点头。
  //   `--自动` 只给 日记 / 周记 这类系统流水线用：它们写的是「从她自己的记录里提炼」，
  //   没人坐在屏幕前可点头；不放行会让当天候选静默丢掉（2026-12-03 实查出来的坑）。
  const autoChain = has('--自动') && /^(日记|周记)$/.test(String(val('--来源', '')).trim());
  const allowed = kind === '记忆' ? (sys.writeLongTerm !== false) : (sys.writeDialog !== false);
  if (!allowed) { say('✗ 设置里关掉了「' + (kind === '记忆' ? '写长期记忆' : '写对话流水') + '」⇒ 不写（要写请在人格面板 ⚙ 设置 里打开）'); return 2; }
  if (sys.confirmBeforeWrite && !has('--确认') && !autoChain) {
    say('⚠ 设置里开了「写之前先问我」⇒ 这条等你确认。确认后加 --确认 再跑：');
    say('  node 12-源码照搬\\工具\\persona-memory.mjs 写 --类 ' + kind + ' --标题 "' + title + '" --确认');
    return 3;
  }

  ensureDirs();
  // 近似去重：命中就提示已有条目，不再写第二份（--另存 可强制写新的）
  if (!has('--另存')) {
    const dup = findSimilar(title);
    if (dup) {
      say('✓ 已有相近条目，不重复写：' + path.relative(ROOT, dup.file) + '（标题：' + dup.title + '）');
      say('  要改旧的：node 12-源码照搬\\工具\\scene-memory.mjs 改 --场景 胡闹的大肥鱼 --路径 "<条目路径>" --要点 "…"');
      say('  或开「胡闹的大肥鱼 → 记忆 → 记忆条目 → 纠错」；要强制另存一份：加 --另存');
      return 0;
    }
  }
  const source = String(val('--来源', '工作台')).trim();
  // 2026-12-03：默认从「事实」改成「推测」。事实是强断言，必须能给出处（--证据），
  //   否则模型的一句推断、日记里的转述都会变成「他明确说过」——指南第四天明令区分。
  const confRaw = String(val('--性质', '推测')).trim();
  const CONF = { '事实': 'fact', fact: 'fact', '状态': 'state', state: 'state', '推测': 'guess', guess: 'guess', '猜测': 'guess' };
  let confidence = CONF[confRaw] || '';
  if (!confidence) { say('✗ --性质 只认 事实 / 状态 / 推测：' + confRaw); return 2; }
  let evidence = String(val('--证据', '')).trim();
  if (confidence === 'fact' && !evidence) {
    say('⚠ 标了「事实」但没给 --证据（原话 / 文件::片段）⇒ 按「推测」落盘；补出处后可再改成事实。');
    confidence = 'guess';
  }
  let expires = String(val('--过期', '')).trim();
  if (confidence === 'state' && !expires) expires = addDays(date, 30);   // 状态默认 30 天，免得旧心情被当成现在
  if (expires && !validDay(expires)) { say('✗ --过期 要真实存在的 YYYY-MM-DD：' + expires); return 2; }
  const about = String(val('--关于', '')).trim();
  const dir = kind === '记忆' ? DIR_LONG : DIR_TALK;
  const name = (kind === '记忆' ? date + '-' : date + '-' + slug(source) + '-') + slug(title) + '.md';
  const file = path.join(dir, name);
  if (fs.existsSync(file)) { say('✓ 同标题已有同一天的条目，不覆盖：' + path.relative(MEM, file)); return 0; }

  // 2. 落盘：前置元数据 + 正文；日期/类/来源写进 frontmatter，索引只加一行指针。
  //    人格记忆多三格：confidence（事实/状态/推测）、expires（状态会过期）、about（关于谁）。
  const fmLines = [
    '---',
    'title: ' + title,
    'date: ' + date,
    'kind: ' + (kind === '记忆' ? 'memory' : 'talk'),
    'source: ' + source,
  ];
  if (kind === '记忆') {
    fmLines.push('confidence: ' + confidence);
    if (evidence && confidence === 'fact') fmLines.push('evidence: ' + evidence.replace(/\s*\r?\n\s*/g, ' ').slice(0, 300));
    if (expires) fmLines.push('expires: ' + expires);
    if (about) fmLines.push('about: ' + about);
    if (has('--个人')) fmLines.push('scope: personal');   // check 的归属扫描见到它就跳过
  }
  fmLines.push('---', '', '# ' + title, '', body, '');
  const fm = fmLines.join('\n');
  if (has('--dry')) { say('[dry] 将写人格记忆：' + path.relative(MEM, file) + '（' + Buffer.byteLength(fm) + ' B）'); return 0; }
  fs.writeFileSync(file, fm, 'utf8');
  const rel = path.relative(MEM, file).replace(/\\/g, '\\');
  const mark = kind === '记忆'
    ? (confidence === 'guess' ? ' · [推测]' : confidence === 'state' ? ' · [状态]' : '') + (expires ? ' · 至 ' + expires : '')
    : '';
  addIndex(kind === '记忆' ? IDX_LONG : IDX_TALK,
    '- ' + date + ' · ' + (kind === '记忆' ? title : source + ' · ' + title) + mark + ' · `' + rel + '`');
  rebuildRecent();
  refreshSceneIndex();
  say('✓ 已写入 ' + path.relative(ROOT, file));

  // 3. 写完当场复核：只提示，不把「这条没落盘」和「场景还有别的问题」混成一个失败
  const c = checkScene();
  (c.out ? c.out.split('\n') : []).forEach((l) => l && say('  ' + l));
  return 0;
}

// 4. 读：按词召回（记忆 → 对话 → 待办 → 索引），带文件与行号，便于顺着看原文
function cmdRead() {
  const q = String(val('--词', '')).trim();
  const lim = Math.max(1, Number(val('--条', 5)) || 5);
  if (!q) { say('✗ 缺 --词 "<关键词>"'); return 2; }
  ensureDirs();
  const hits = [];
  const files = [];
  const includeExpired = has('--含过期');
  [DIR_LONG, DIR_TALK].forEach((d) => walkMd(d).forEach((f) => { if (includeExpired || !expiredFile(f)) files.push(f); }));
  [TODO, IDX_LONG, IDX_TALK, path.join(MEM, '_场景索引.md')].forEach((f) => { if (fs.existsSync(f)) files.push(f); });
  const indexFiles = new Set([IDX_LONG, IDX_TALK]);
  const usableIndexLine = (line) => {
    const m = line.match(/`([^`]+)`/);
    if (!m) return true;
    const rel = m[1].replace(/\\/g, '/');
    if (/(^|\/)(归档|回收站)(\/|$)/.test(rel)) return false;
    return !expiredFile(path.join(MEM, rel));
  };
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    if (!t.includes(q)) continue;
    const line = (indexFiles.has(f) && !includeExpired)
      ? t.split('\n').find((x) => x.includes(q) && usableIndexLine(x)) || ''
      : t.split('\n').find((x) => x.includes(q)) || '';
    if (!line) continue;
    hits.push('- ' + path.relative(MEM, f).replace(/\\/g, '\\') + ' :: ' + line.trim().slice(0, 120));
    if (hits.length >= lim) break;
  }
  say('召回「' + q + '」' + (hits.length ? '：' : '（没找到）'));
  hits.forEach((x) => say(x));
  if (!hits.length) say('  ⇒ 要么确实没记过，要么换个词；也可以直接读 场景记忆\\胡闹的大肥鱼\\场景私有记忆.md 的 §〇');
  return 0;
}

// 5. 归档：把超过 N 天的记忆条目搬进 记忆\归档\YYYY\（对话流水不动，人工决定）
function cmdArchive() {
  const days = Number(val('--天', 180)) || 180;
  const dry = has('--dry');
  ensureDirs();

  // 1. 按条归档（2026-12-07 加）：迁出人格记忆时用，支持 --到 指定 记忆\归档\ 下的子目录
  const one = String(val('--路径', '')).trim();
  if (one) {
    const abs = path.resolve(MEM, one);
    if (!abs.startsWith(MEM + path.sep) || !abs.endsWith('.md') || !fs.existsSync(abs)) {
      say('✗ --路径 必须是 胡闹的大肥鱼 下的 .md：' + one); return 2;
    }
    const rel = path.relative(MEM, abs);
    const sub = String(val('--到', '')).trim() || String(new Date().getFullYear());
    const dst = path.join(DIR_LONG, '归档', sub, rel.replace(/^记忆[\\/]/, ''));
    if (fs.existsSync(dst)) { say('✗ 归档目标已存在：' + path.relative(MEM, dst)); return 2; }
    if (dry) { say('[dry] 将归档：' + rel + ' → ' + path.relative(MEM, dst)); return 0; }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(abs, dst);
    // 索引指针跟着走，_近期 和召回不会指向旧位置
    const oldRel = rel.replace(/\//g, '\\');
    const newRel = path.relative(MEM, dst).replace(/\//g, '\\');
    const idx = fs.readFileSync(IDX_LONG, 'utf8').split('`' + oldRel + '`').join('`' + newRel + '`');
    fs.writeFileSync(IDX_LONG, idx, 'utf8');
    rebuildRecent();
    refreshSceneIndex();
    say('✓ 已归档：' + oldRel + ' → ' + newRel);
    return 0;
  }

  // 2. 按天数批量归档（原逻辑）
  const cut = Date.now() - days * 24 * 3600 * 1000;
  const moved = [];
  for (const f of fs.readdirSync(DIR_LONG)) {
    if (!f.endsWith('.md') || f.startsWith('_')) continue;
    const full = path.join(DIR_LONG, f);
    const st = fs.statSync(full);
    if (st.mtimeMs >= cut) continue;
    const year = String(new Date(st.mtimeMs).getFullYear());
    const dst = path.join(DIR_LONG, '归档', year, f);
    moved.push({ f, dst, year });
    if (dry) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(full, dst);
  }
  say((dry ? '（--dry）会归档 ' : '已归档 ') + moved.length + ' 条（>' + days + ' 天）');
  moved.slice(0, 10).forEach((m) => say('  · ' + m.f));
  if (!dry && moved.length) {
    // 把 `_索引.md` 里的旧指针改成 `记忆\归档\年\文件`，否则 _近期 和召回会指向不存在的旧位置。
    let idx = fs.readFileSync(IDX_LONG, 'utf8');
    for (const m of moved) {
      const oldRel = '记忆\\' + m.f;
      const newRel = '记忆\\归档\\' + m.year + '\\' + m.f;
      idx = idx.split('`' + oldRel + '`').join('`' + newRel + '`');
    }
    fs.writeFileSync(IDX_LONG, idx, 'utf8');
    rebuildRecent();
    refreshSceneIndex();
    say('  ✓ 索引指针已改到 记忆\\归档\\，并重建 _近期.md');
  }
  return 0;
}

// 6. 体检：目录/索引/待办在不在、有多少条、最旧/最新、有没有孤儿文件（不在索引里的）
function cmdDoctor() {  ensureDirs();
  rebuildRecent();
  const longTop = fs.readdirSync(DIR_LONG).filter((f) => f.endsWith('.md') && !f.startsWith('_'));
  const nested = walkMd(DIR_LONG).filter((abs) => path.dirname(abs) !== DIR_LONG);
  const talkAll = walkMd(DIR_TALK);
  const idxL = fs.readFileSync(IDX_LONG, 'utf8');
  const idxT = fs.readFileSync(IDX_TALK, 'utf8');
  const relOf = (abs) => path.relative(MEM, abs).replace(/\\/g, '\\');
  const orphanL = longTop.filter((f) => !idxL.includes(f));
  const orphanT = talkAll.filter((abs) => !idxT.includes(relOf(abs)));
  const todo = fs.readFileSync(TODO, 'utf8').split('\n').filter((x) => /^- \[ \]/.test(x.trim()));
  say('记忆：' + longTop.length + ' 条（索引缺 ' + orphanL.length + '）' + (nested.length ? ' · 学习子目录 ' + nested.length + ' 条（不进 _索引）' : ''));
  say('对话：' + talkAll.length + ' 条（索引缺 ' + orphanT.length + '）');
  say('待办：' + todo.length + ' 条未办');
  orphanL.concat(orphanT).slice(0, 8).forEach((x) => say('  ⚠ 索引里没有：' + (String(x).includes(path.sep) ? relOf(x) : x)));
  const c = checkScene();
  (c.out ? c.out.split('\n') : []).forEach((l) => l && say('  ' + l));
  return c.ok && !orphanL.length && !orphanT.length ? 0 : 4;
}

// 6.1 重建 _近期.md（自主记忆抓完对话后要刷，否则开场注入还是旧的）
function cmdRecent() {
  ensureDirs();
  rebuildRecent();
  say('✓ 已重建 _近期.md：' + path.relative(ROOT, RECENT));
  return 0;
}

// 7. 条目纠错 / 软删 / 回收站：单一真源在 scene-memory.mjs，这里只把「人格场景」固定好转发过去。
//    为什么不在本文件再写一套：软删清单、索引刷新、恢复后的 `_索引.md` 补行都容易漂。
function cmdScene(sub) {
  const passthrough = process.argv.slice(3);
  const r = spawnSync(process.execPath || 'node', [CHECK, sub, ...passthrough, '--场景', PERSONA], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000
  });
  const out = String((r.stdout || '') + (r.stderr || '')).trim();
  if (out) say(out);
  return r.status == null ? 4 : r.status;
}

const table = {
  写: cmdWrite, 读: cmdRead, 归档: cmdArchive, 体检: cmdDoctor, 近期: cmdRecent,
  改: () => cmdScene('改'),
  软删: () => cmdScene('软删'),
  回收站: () => cmdScene('回收站'),
  恢复: () => cmdScene('恢复'),
  清空回收站: () => cmdScene('清空回收站')
};
if (!table[cmd]) {
  say('用法：node 工具\\persona-memory.mjs <写|读|改|软删|回收站|恢复|清空回收站|归档|体检|近期> [参数]');
  process.exit(2);
}
process.exit(table[cmd]());
