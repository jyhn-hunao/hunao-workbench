#!/usr/bin/env node
// attach-project.mjs —— 把一个新项目接进「程序开发」场景（技能 project-onboarding 的第 1–2 步）
//
// 2026-11-27 改口径：接项目**不再建会话**。一个 agent 多工位之后所有项目共用主会话，
//   「项目」只是一个 pinTarget 定位；建第二条会话反而会把面板从主会话换走（人格 / 工位卡全丢）。
//   只有显式要一条属于该项目的独立会话时才加 --session。
//
// 为什么还需要它：接一个项目要动三处（项目记忆骨架 / 项目.json 登记 / 面板 pinTarget），
//   手工做每处都能漏，漏了还不报错。这里一次做完并打印验收方法。
//
// 用法：
//   node 外壳\scripts\attach-project.mjs --root "D:\codeData\myself\新项目"
//   node 外壳\scripts\attach-project.mjs --root "D:\..." --name "显示名" --scene code-dev
//   node 外壳\scripts\attach-project.mjs --root "D:\..." --no-bind      只做记忆与登记，不写面板
//   node 外壳\scripts\attach-project.mjs --root "D:\..." --dry          只查不改
//   node 外壳\scripts\attach-project.mjs --root "D:\..." --memory-only  只补项目记忆与登记
//   node 外壳\scripts\attach-project.mjs --root "D:\..." --session      额外建一条属于该项目的工作区会话
//
// 做了四件事（默认路径）：
//   1) 建 项目记忆\<项目>.md 薄卡（只放指针，正文住项目根\memory\）并把 项目.json 的 memory 指过去——
//      业务记忆按项目隔离，场景私有记忆只放跨项目规矩；
//   2) 项目自己的 memory 库没建过就初始化（memory\ + _索引.json），并把 memoryRoot / memoryIndex
//      登记进 项目.json —— 记忆条目 / 记忆代谢 / 记忆图靠这两个字段认项目（2026-12-03 起自动）；
//   3) 把 pinTarget 写进 scenarios\<scene>.json 的 AI 面板（**不动 sessionId / sessionTitle**）；
//   4) 打印验收方法。
//   项目规矩不用再往项目里写 AGENTS.md：插件\记忆回响 每轮注入个人规范（铁律 + 偏好卡 + 栈纲要）。
//
// 前置：默认**不需要**工作台在跑（只改文件与记忆）；加 --session 才要 3083 与 server.log 的 token。

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));       // 外壳\scripts
const SHELL = path.resolve(HERE, '..');                          // 外壳
const PROJECT = path.resolve(SHELL, '..');                       // 12-源码照搬
const DSH_HOME = process.env.DSH_HOME || path.join(PROJECT, '引擎数据', '.dsh');
// 端口真源：唯一实现在 工具\machine-config.mjs（env > 机器配置 > 默认），脚本里不再写字面量（2026-11-13）
import { port } from '../../工具/machine-config.mjs';
import { engineTokens } from '../../工具/engine-token.mjs';
const BASE = process.env.DSH_GUI_BASE || process.env.DSH_WEB_URL || ('http://127.0.0.1:' + port('dsh'));
const PORT = (() => { try { return new URL(BASE).port || '80'; } catch (e) { return ''; } })();
const LOG = process.env.DSH_LOG || path.join(SHELL, 'server.log');

const argv = process.argv.slice(2);
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const has = (k) => argv.includes(k);

const rootArg = val('--root', '');
const scene = val('--scene', 'code-dev');
const dry = has('--dry');
const bind = !has('--no-bind');
// 默认不建会话：项目共用主会话（2026-11-27）。要独立会话才显式给 --session
const makeSession = has('--session');
const memoryOnly = has('--memory-only');
if (!rootArg) {
  console.error('用法：node 外壳\\scripts\\attach-project.mjs --root "<项目根目录>" [--name 名字] [--scene code-dev] [--no-bind] [--dry]');
  process.exit(2);
}

const root = path.resolve(rootArg);
const name = val('--name', path.basename(root));
const norm = (p) => String(p || '').replace(/[\\/]+$/, '').toLowerCase();

if (!fs.existsSync(root)) { console.error('✗ 目录不存在：' + root); process.exit(1); }

const say = (s) => console.log(s);
const WS_FILE = path.join(DSH_HOME, 'storages', 'workspace.json');
const SCEN_FILE = path.join(SHELL, 'scenarios', scene + '.json');

// ── 项目记忆（业务记忆隔离）：一项目一份 + 登记到 项目.json 的 memory ──
//   为什么：不同项目领域不同，业务知识（术语 / 数据来源 / 契约）只该被该项目读到；
//   场景私有记忆是共享区，只放跨项目规矩。
const SCENE_DIR = { 'code-dev': '程序开发' }[scene] || scene;
const MEMROOT = path.join(DSH_HOME, '场景记忆');
const PM_DIR = path.join(MEMROOT, SCENE_DIR, '项目记忆');
const PJ_FILE = path.join(MEMROOT, '_共享记忆', '项目.json');
const MEM_TOOL = path.join(PROJECT, '工具', 'memory.mjs');

// ── 项目自己的 memory 库（2026-12-03 起接入即初始化）──
//   为什么：记忆条目 / 记忆代谢 / 记忆图认的是「项目根 + memory\_索引.json + 项目.json 的 memoryRoot」；
//   旧流程只建了场景项目记忆（项目记忆\<项目>.md），所以新接的项目在记忆模块里根本看不见。
//   init 会往项目根建 memory\ 12 个模板文件，并往 .gitignore 追加 memory/、.memory-backup/；
//   AGENTS.md 只在项目本来没有它时才按 memory 产物忽略（已有的是项目规则，不能当私有记忆藏掉）。
//   已建过（_索引.json 在）就一个字节不动：接入是幂等的。
function seedLexicon() {
  const file = path.join(root, 'memory', '_词表.json');
  try {
    if (!fs.existsSync(file)) return;
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && typeof j === 'object' && !Array.isArray(j) && Object.keys(j).length) return;
    // memory init 建的是 {}，体检会报「词表空」；先给 5 组通用词，项目专有词以后按需加
    const seed = {
      '接口': ['API', '接口', '契约', '字段', 'contract'],
      '决策': ['decision', '方案', '取舍', '定稿'],
      '坑': ['pitfall', '踩坑', '报错', '例外', 'regression'],
      '构建': ['build', '编译', '打包', '发布'],
      '运行': ['run', '启动', '部署', '环境']
    };
    fs.writeFileSync(file, JSON.stringify(seed, null, 2) + '\n', 'utf8');
    say('✓ 项目词表：补了 5 组通用同义词（项目专有词以后按需加）');
  } catch (e) { say('⚠ 项目词表未补：' + String((e && e.message) || e)); }
}

function ensureProjectLibrary() {
  const mem = path.join(root, 'memory');
  const index = path.join(mem, '_索引.json');
  if (!fs.existsSync(index)) {
    try {
      // process.execPath：命令行跑是 node；壳经 ELECTRON_RUN_AS_NODE 调用时也仍是可执行的 node
      // 已有 AGENTS.md（项目自己的规则）时加 --keep-agents，别让 memory init 把它写进 .gitignore
      const args = [MEM_TOOL, 'init', '--project', root];
      if (fs.existsSync(path.join(root, 'AGENTS.md'))) args.push('--keep-agents');
      const out = execFileSync(process.execPath, args, {
        encoding: 'utf8', windowsHide: true, timeout: 120000, env: process.env
      });
      const lines = String(out || '').trim().split(/\r?\n/).filter(Boolean);
      say('✓ 项目 memory 已初始化：memory\\' + (lines.length ? ('（' + lines[lines.length - 1] + '）') : ''));
    } catch (e) {
      say('⚠ 项目 memory 未初始化：' + String((e && e.message) || e));
      say('  记忆条目 / 记忆代谢 / 记忆图里暂时看不到这个项目；修好权限后可重跑本脚本');
      return { ok: false, root: '', index: '' };
    }
  } else {
    say('• 项目 memory 已存在，保持不动：memory\\_索引.json');
  }
  seedLexicon();
  return { ok: true, root: root, index: index };
}

// 旧厚卡模板：只在「项目 memory 没初始化成功」时兜底用（否则新项目一律生成薄卡 + memory\ 正文）
function writeLegacyCard(file) {
  const today = new Date().toISOString().slice(0, 10);
  const body = [
    '# ' + name + ' · 项目记忆',
    '',
    '> 项目根：`' + root + '`｜场景：' + SCENE_DIR + '（' + scene + '）｜建单：' + today,
    '> **业务记忆只住这里**：术语 / 数据来源 / 契约 / 领域规则都写本文件；跨项目规矩去 场景私有记忆。',
    '',
    '## 状态区',
    '',
    '- **状态**：进行中',
    '- **一句话**：（待补：这个项目是什么、做到哪了）',
    '- **成果/证据**：（待补：产物路径、版本、验收结论）',
    '- **下一步**：（待补）',
    '- **已有档案**：（待补：README / 设计文档路径）',
    '',
    '## 一、领域与术语',
    '',
    '- 业务域：（待补）',
    '- 专有名词与口径：（待补）',
    '- 边界：不负责什么（待补）',
    '',
    '## 二、数据来源与业务规则',
    '',
    '- 数据从哪来：（待补：表 / 接口 / 文件）',
    '- 谁维护：（待补）',
    '- 脏字段与例外：（待补）',
    '',
    '## 三、接口与契约',
    '',
    '- （待补：对外接口、字段含义、跨端约定、版本）',
    '',
    '## 四、决策与坑（只追加）',
    '',
    '- ' + today + '：（待补）',
  ].join('\r\n') + '\r\n';
  fs.writeFileSync(file, body, 'utf8');
  say('✓ 项目记忆骨架（旧模板）：' + path.relative(PROJECT, file));
}

function ensureProjectMemory() {
  fs.mkdirSync(PM_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(PJ_FILE), { recursive: true });
  const file = path.join(PM_DIR, name + '.md');
  // 先初始化项目自己的 memory：薄卡要指向 memory\MEMORY_INDEX.md，顺序反了会生成一张空指向卡
  const lib = ensureProjectLibrary();
  if (fs.existsSync(file)) {
    say('• 项目记忆已存在，保持不动：' + path.relative(PROJECT, file));
  } else if (lib.ok) {
    // 新项目：薄卡（只放指针），业务正文住 项目根\memory\ —— 别再往场景记忆里塞厚卡
    try {
      execFileSync(process.execPath, [MEM_TOOL, 'card', '--project', root, '--card', file], {
        encoding: 'utf8', windowsHide: true, timeout: 120000, env: process.env
      });
      say('✓ 项目记忆薄卡：' + path.relative(PROJECT, file));
    } catch (e) {
      say('⚠ 薄卡生成失败，退回旧骨架：' + String((e && e.message) || e));
      writeLegacyCard(file);
    }
  } else {
    writeLegacyCard(file);
  }
  try {
    const reg = fs.existsSync(PJ_FILE) ? JSON.parse(fs.readFileSync(PJ_FILE, 'utf8')) : { projects: [] };
    reg.projects = Array.isArray(reg.projects) ? reg.projects : [];
    let it = reg.projects.find((p) => p && ((p.paths || []).some((x) => norm(x) === norm(root)) || p.name === name));
    if (!it) { it = { name, paths: [root], owner: SCENE_DIR, status: 'active', aliases: [] }; reg.projects.push(it); }
    it.memory = file;
    // 项目自己的 memory 库：记忆模块（记忆条目 / 代谢 / 图）靠这两个字段认项目
    if (lib.ok) { it.memoryRoot = lib.root; it.memoryIndex = lib.index; }
    fs.writeFileSync(PJ_FILE, JSON.stringify(reg, null, 1) + '\n', 'utf8');
    say('✓ 项目.json：' + name + ' 的 memory 指向该文件' + (lib.ok ? '；memoryRoot / memoryIndex 已登记' : ''));
  } catch (e) { say('⚠ 项目.json 未更新：' + e.message); }
}

if (memoryOnly) {
  say('项目根：' + root);
  say('项目名：' + name);
  ensureProjectMemory();
  say('\n--memory-only：只建/补项目记忆与登记，没有动工作区与会话。');
  process.exit(0);
}

// ── 1) 工作区：先查登记表，没有再走 RPC ──
function findWorkspace() {
  try {
    const tbl = (JSON.parse(fs.readFileSync(WS_FILE, 'utf8')).tables || {}).workspaces || {};
    for (const [id, v] of Object.entries(tbl)) {
      if (norm(v.path) === norm(root)) return { id, title: v.title || '' };
    }
  } catch (e) { /* 读不到就当没有 */ }
  return null;
}

// ── token → 签名 cookie（必须 redirect:'manual'）──
async function connect() {
  const toks = engineTokens(LOG, PORT);
  for (const t of toks.slice(0, 3)) {
    try {
      const r = await fetch(BASE + '/?token=' + t, { redirect: 'manual' });
      const sc = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
      if (sc.length) return sc.map((c) => c.split(';')[0]).join('; ');
    } catch (e) { /* 换下一条 */ }
  }
  return '';
}

let cookie = '';
const rpc = async (method, args) => {
  const r = await fetch(BASE + '/api/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8', cookie },
    body: JSON.stringify({ type: 'client-request', rpcId: 'r1', method, payload: { args } }),
  });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch (e) { /* 原样返回 */ }
  return { status: r.status, j, t };
};

const ws = findWorkspace();
say('项目根：' + root);
say('项目名：' + name);
say('会话：' + (makeSession ? '将新建一条属于该项目的工作区会话（--session）' : '不建 —— 项目共用主会话，只写 pinTarget'));

if (dry) { say('\n--dry：以上只是检查，没有建任何东西。去掉 --dry 即真做。'); process.exit(0); }

// ── 1) 可选：建一条独立会话（--session 才走这里；默认不建）──
let sessionId = '';
if (makeSession) {
  cookie = await connect();
  if (!cookie) { console.error('✗ 换不到 cookie（工作台没在跑？token 过期？先启动 启动.vbs 再重试）'); process.exit(1); }
  let wsId = ws ? ws.id : '';
  if (!wsId) {
    const r = await rpc('workspace/create', { request: { path: root } });
    wsId = (r.j && r.j.result && r.j.result.value && r.j.result.value.workspace && r.j.result.value.workspace.workspaceId) || '';
    if (!wsId) { console.error('✗ 建工作区失败：HTTP ' + r.status + ' ' + String(r.t).slice(0, 200)); process.exit(1); }
    say('✓ 工作区已建：' + wsId);
  }
  const c = await rpc('session/create', { request: { workspaceId: wsId } });
  sessionId = (c.j && c.j.result && c.j.result.value && c.j.result.value.sessionId) || '';
  if (!sessionId) { console.error('✗ 建会话失败：HTTP ' + c.status + ' ' + String(c.t).slice(0, 200)); process.exit(1); }
  say('✓ 新会话：' + sessionId);
  const rn = await rpc('session/rename', { request: { sessionId, title: name } });
  if (rn.status !== 200) { console.error('✗ 改名失败（HTTP ' + rn.status + '）⇒ 别把 id 写进 json'); process.exit(1); }
  say('✓ 已命名为「' + name + '」（独立会话，默认不写进面板）');
}

// ── 2) 回写面板：只改 pinTarget，会话字段一个字节都不碰 ──
if (!bind) {
  say('\n（--no-bind：没有写场景 json。要手动绑就把下面写进 ' + path.relative(PROJECT, SCEN_FILE) + ' 的 AI 面板）');
  say('  "pinTarget": ["' + name + '", "程序开发"]');
} else if (!fs.existsSync(SCEN_FILE)) {
  console.error('✗ 场景文件不存在：' + SCEN_FILE);
  process.exit(1);
} else {
  const t0 = fs.readFileSync(SCEN_FILE, 'utf8');
  const pt = '["' + name + '", "程序开发"]';
  const t = t0.replace(/"pinTarget":\s*\[[^\]]*\]/, '"pinTarget": ' + pt);
  if (t === t0) { console.error('✗ 回写没命中：' + path.basename(SCEN_FILE) + ' 里没有 pinTarget 字段'); process.exit(1); }
  // 写前自证：会话字段必须跟写前一致（切项目不换会话，这条一破就把面板从主会话换走）
  try {
    const a = JSON.parse(t0).panels.find((p) => p.type === 'harness') || {};
    const b = JSON.parse(t).panels.find((p) => p.type === 'harness') || {};
    if (a.sessionId !== b.sessionId || a.sessionTitle !== b.sessionTitle) {
      console.error('✗ 改写会动到会话字段（未写入）—— 切项目不该换会话');
      process.exit(1);
    }
  } catch (e) { console.error('✗ 写前自证失败：' + ((e && e.message) || e)); process.exit(1); }
  fs.writeFileSync(SCEN_FILE, t, 'utf8');
  say('✓ 已回写 ' + path.basename(SCEN_FILE) + ' 的 pinTarget（sessionId / sessionTitle 未动）');
}

// ── 3) 项目记忆（业务记忆隔离）+ 交回给人/AI 的一步 ──
ensureProjectMemory();

say('\n接下来（脚本不替你做，需要判断）：');
say('  ① 业务知识写进 项目根\\memory\\（architecture / interfaces / decisions / pitfalls 等分类目录，见各目录 README）；薄卡只放「当前状态」，不放业务正文');
say('  ② 项目规矩不用写 AGENTS.md：每轮由 插件\\记忆回响 注入个人规范（铁律 14 条 + 偏好卡 + 按 package.json / pom.xml 自动挑的栈纲要）');
say('  ③ 验收：node 外壳\\scripts\\project-switch-selfcheck.mjs  与  node 工具\\standards-card.mjs check  与  node 工具\\workstation-probe.mjs');
if (sessionId) say('\n（--session 建的会话 id = ' + sessionId + '；它不会自动写进面板）');
