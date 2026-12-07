// @功能台 {"name":"pet-capability-audit","group":"桌宠","freq":"低","plain":"核对 dsh-pet 已有的路由、壳封装、AI 工具是否对齐；升级 dsh-pet 后跑一次，新增但没接的会直接报出来","why":"dsh-pet 升级会新增路由，人眼盯不住；漏接会导致「身体有功能、AI 用不了」","label":"桌宠能力对账"}
// 桌宠能力对账（2026-12-02）
//
// 干什么：扫 dsh-pet 的路由定义、壳的 pet-body.js/pet-body-service.js 封装、workbench_pet 的 body_* 动作，
//   按一张显式映射表输出「dsh-pet 有 → 壳封装 → AI 可达」矩阵。
// 为什么：能力缺口不能靠用户一个个发现；dsh-pet 升级后新增路由，这个脚本要能直接报「未登记」。
// 边界：只读源码，不启动 dsh-pet、不读 token；映射表是人工判定，新增路由必须补一行才算过。
// 退出码：未登记 / 映射表里的封装或工具不存在 → 1；只有「待接」→ 0（--strict 时也 1）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const PET = path.join(ROOT, '12-源码照搬', '桌宠', 'dsh-pet');
const SHELL = path.join(ROOT, '12-源码照搬', '外壳');
const PLUGIN = path.join(ROOT, '12-源码照搬', '插件', '工作台按钮');
const JSON_OUT = process.argv.includes('--json');
const STRICT = process.argv.includes('--strict');

// 人工判定表：每行 = 一个能力。route 用 dsh-pet 路由的子路径（不带 /dsh-pet-7340 前缀）。
// status：已接 / 内部用 / 等价 / 不适用 / 待接
const MAP = [
  { cap: '本体状态', route: 'state', method: 'GET', wrapped: ['state'], ai: ['body_status'], status: '已接', note: '探活 + 睡眠/动作/位置快照；body_status 汇总成一行' },
  { cap: '工作状态', route: 'work-status', method: 'POST/DELETE', wrapped: ['work-status'], ai: [], status: '内部用', note: '壳 push() 写 thinking/working/result/success/error' },
  { cap: '模型目录', route: 'models', method: 'GET', wrapped: [], ai: [], status: '不适用', note: '工作台用自己的模型，不用 dsh-pet 的模型清单' },
  { cap: '会话跳转', route: 'focus-session', method: 'POST', wrapped: [], ai: [], status: '不适用', note: 'dsh-pet 网页端才消费；工作台单主会话，没有第二块页面' },
  { cap: '余额', route: 'balance', method: 'GET', wrapped: [], ai: [], status: '等价', note: '工作台顶栏余额条是等价入口（ipc/balance.js）' },
  { cap: '城市天气', route: 'environment', method: 'GET', wrapped: ['environment'], ai: ['body_environment'], status: '已接', note: 'body_environment 读城市+当前天气；fresh=true 强制重查；查不到返回空字段不编数值' },
  { cap: '占用锁', route: 'lock', method: 'POST', wrapped: ['lock'], ai: ['body_lock'], status: '已接', note: '「安静一会儿」用；body_lock 拿锁，body_unlock 放' },
  { cap: '释放占用锁', route: 'lock/release', method: 'POST', wrapped: ['lock/release'], ai: ['body_unlock'], status: '已接', note: '同上' },
  { cap: '碎碎念', route: 'whisper', method: 'POST', wrapped: [], ai: [], status: '等价', note: '工作台统一走 say() → /broadcast；社交新消息由 pet-social-echo 冒泡' },
  { cap: '第三方投喂', route: 'broadcast', method: 'POST', wrapped: ['broadcast'], ai: ['body_say'], status: '已接', note: '说一句/带动作/带语音都走这条' },
  { cap: '清气泡', route: 'bubble/clear', method: 'POST', wrapped: ['bubble/clear'], ai: ['body_bubble_clear'], status: '已接', note: '幂等；只收说话气泡' },
  { cap: '点播动作', route: 'anim', method: 'POST', wrapped: ['anim'], ai: ['body_anim'], status: '已接', note: 'body_anim 可 wait=true 等 playback 回执' },
  { cap: '移动位置', route: 'position', method: 'POST', wrapped: ['position'], ai: ['body_move'], status: '已接', note: '归一化中心坐标 + instant/spring/line' },
  { cap: '抛掷', route: 'throw', method: 'POST', wrapped: ['throw'], ai: ['body_throw'], status: '已接', note: '角度/力度可选' },
  { cap: '读实况', route: 'pose', method: 'GET', wrapped: ['pose'], ai: ['body_pose'], status: '已接', note: '位置 + 朝向 + updatedAt' },
  { cap: '实况上报', route: 'pose/report', method: 'POST', wrapped: [], ai: [], status: '内部用', note: '渲染端变化时上报，宿主只存内存快照' },
  { cap: '播放回执', route: 'playback/*', method: 'GET', wrapped: ['playback/'], ai: ['body_playback'], status: '已接', note: '含 /playback/<id>/report；?wait=ended,failed,cancelled&timeout=' },
  { cap: '睡下', route: 'sleep', method: 'POST', wrapped: ['sleep'], ai: ['body_sleep'], status: '已接', note: '「歇着吧」；body_sleep 直接睡下' },
  { cap: '叫醒', route: 'wake', method: 'POST', wrapped: ['wake'], ai: ['body_wake'], status: '已接', note: '「起来吧」；body_wake 直接叫醒' },
  { cap: '原生对话', route: 'chat', method: 'POST', wrapped: [], ai: [], status: '等价', note: '工作台 /pet/chat 投人格主会话；不借 dsh-pet 第二套大脑' },
  { cap: '对话记忆', route: 'chat/memory', method: 'GET', wrapped: [], ai: [], status: '不适用', note: 'dsh-pet 自己的对话记忆；工作台记忆在引擎侧' },
  { cap: '对话图片', route: 'attachment', method: 'GET', wrapped: [], ai: [], status: '不适用', note: '工作台桌宠输入框只投文字到人格主会话；图片走 AI 面板附件，不用 dsh-pet 原生附件路由' },
  { cap: '待办', route: 'todos', method: 'GET/POST/DELETE', wrapped: [], ai: [], status: '等价', note: '人格待办真源是 场景记忆\\胡闹的大肥鱼\\_待办.md；D 键已改开人格待办' },
  { cap: '语音清单', route: 'voice/voices', method: 'GET', wrapped: [], ai: [], status: '内部用', note: '壳从 /config 的 voice 字段读，不单独调 /voice/voices' },
  { cap: '语音合成', route: 'voice/speak', method: 'POST', wrapped: [], ai: [], status: '等价', note: 'say 的 speak=true 由 /broadcast 带语音；不单独调 /voice/speak' },
  { cap: '语音识别', route: 'voice/hear', method: 'POST', wrapped: [], ai: [], status: '内部用', note: 'dsh-pet 输入框 M 键直连；是否可用取决于独立模式有没有配 ASR' },
  { cap: '语音供应商', route: 'voice/hear-providers', method: 'GET', wrapped: [], ai: [], status: '不适用', note: '输入框自己的语音供应商清单；工作台不接管 dsh-pet 的耳朵' },
  { cap: '头像', route: 'pet-avatar', method: 'POST', wrapped: [], ai: [], status: '不适用', note: '源码明确拒绝 root=main；工作台默认主宠就是 main' },
  { cap: '角色参考图', route: 'character', method: 'GET', wrapped: [], ai: [], status: '不适用', note: '角色图供 dsh-pet 原生身体显示；工作台桌面身体用 3D 模型，不读这张图' },
  { cap: '素材', route: 'assets/*', method: 'GET', wrapped: [], ai: [], status: '内部用', note: '形象面板与渲染端读图片/字体/声音' },
  { cap: '配置读写', route: 'config', method: 'GET/PUT', wrapped: ['config'], ai: ['settings_get', 'settings_set', 'appearance_get', 'appearance_set'], status: '已接', note: '设置 / 形象面板的真源；写前留 .bak' },
  { cap: '配置元信息', route: 'config/meta', method: 'GET', wrapped: ['config'], ai: ['settings_get'], status: '已接', note: '设置面板读版本/路径等元信息' },
  { cap: '宠物配置', route: 'pet-config', method: 'POST', wrapped: ['config'], ai: ['settings_set'], status: '已接', note: '多宠基础字段；工作台默认只动 main' },
  { cap: '显示位置', route: 'pet-display', method: 'POST', wrapped: ['config'], ai: ['appearance_set'], status: '已接', note: 'display 字段；切显示方式会重启身体' },
  { cap: '重载配置', route: 'reload', method: 'POST', wrapped: [], ai: [], status: '内部用', note: '右键菜单「重载配置」保留；AI 不直接调' },
  { cap: '退出', route: 'quit', method: 'POST', wrapped: [], ai: [], status: '不适用', note: '危险动作，只留菜单/壳退出，不给 AI' },
  { cap: '菜单项', route: 'menu/item', method: 'GET/POST', wrapped: ['menu/item'], ai: [], status: '内部用', note: 'syncPetMenu 写工作台 9 项菜单' },
  { cap: '菜单事件', route: 'menu/events', method: 'GET', wrapped: ['menu/events'], ai: [], status: '内部用', note: '壳长轮询菜单点击' },
  { cap: '菜单点击', route: 'menu/click', method: 'POST', wrapped: [], ai: [], status: '内部用', note: 'dsh-pet 内部处理菜单点击，壳不直接调' },
  { cap: '浏览器唤起', route: 'focus-browser', method: 'POST', wrapped: [], ai: [], status: '不适用', note: 'web 模式点系统通知时叫浏览器窗口；工作台是独立桌面模式，没有浏览器宿主' },
  { cap: '宿主窗口唤起', route: 'reveal', method: 'POST', wrapped: [], ai: [], status: '不适用', note: '把 DSH 宿主主窗口叫回前台；独立模式回 not-desktop，工作台主窗口由壳自己管' },
  { cap: '记忆实现清单', route: 'memory/providers', method: 'GET', wrapped: [], ai: [], status: '不适用', note: 'dsh-pet 自己的长期记忆 provider 列表；工作台记忆在引擎侧，不用它的回忆' },
];

function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

function walk(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function scanPetRoutes() {
  const dir = path.join(PET, 'src', 'host', 'routes');
  // dsh-pet 源码属本机外置 fork，不进公开仓；干净 clone / 分发包里目录可能缺失，
  // 此时优雅降级返回空集合，不 readdirSync 崩栈，也不把整份 MAP 误报成「上游删除」
  if (!fs.existsSync(dir)) {
    return { routes: [], missing: ['dsh-pet 源码目录缺失，跳过路由对账：' + path.relative(ROOT, dir)] };
  }
  const files = walk(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && path.relative(dir, f) !== 'index.ts' && path.basename(f) !== 'types.ts');
  const out = [];
  for (const f of files) {
    const text = readText(f);
    const set = new Set();
    for (const re of [/rest\s*===\s*'([^']+)'/g, /rest\s*!==\s*'([^']+)'/g, /rest\.startsWith\('([^']+)'\)/g]) {
      let m;
      while ((m = re.exec(text))) set.add(m[1]);
    }
    if (path.basename(f) === 'assets.ts') set.add('assets/*');
    if (path.basename(f) === 'playback.ts') {
      // playback/<id> 与 playback/<id>/report 是同一条能力的查询/上报，合并成 playback/*
      set.delete('playback');
      set.delete('playback/');
      set.add('playback/*');
    }
    for (const p of set) out.push({ file: path.relative(dir, f), path: p });
  }
  return { routes: out, missing: [] };
}

function scanWrapped() {
  const files = ['pet-body.js', 'pet-body-service.js'].map((n) => path.join(SHELL, n)).filter((f) => fs.existsSync(f));
  const set = new Set();
  for (const f of files) {
    const text = readText(f);
    // 只认以 / 开头的路径字面量；多行 request、模板拼接、带 query 的都能覆盖到第一段
    for (const m of text.matchAll(/'(\/[a-z0-9][^']*)'/gi)) {
      const p = m[1].split('?')[0].replace(/^\//, '');
      if (p) set.add(p);
    }
  }
  return set;
}

function scanAi() {
  const file = path.join(PLUGIN, 'lib.js');
  if (!fs.existsSync(file)) {
    return { set: new Set(), missing: ['工作台按钮插件 lib.js 缺失，跳过 AI 可达对账：' + path.relative(ROOT, file)] };
  }
  const text = readText(file);
  const set = new Set();
  for (const m of text.matchAll(/action === '([a-z_]+)'/g)) set.add(m[1]);
  return { set, missing: [] };
}

const petScan = scanPetRoutes();
const wrapped = scanWrapped();
const aiScan = scanAi();
const routes = petScan.routes;
const ai = aiScan.set;
const missingSources = [...petScan.missing, ...aiScan.missing];
const petSourceMissing = petScan.missing.length > 0;
const problems = [];
const rows = [];

for (const r of routes) {
  const hit = MAP.find((m) => m.route === r.path);
  if (!hit) {
    problems.push('未登记路由：' + r.file + ' → /' + r.path + '（新增能力，必须在 MAP 里补一行判定）');
    rows.push({ cap: '?', route: r.path, wrapped: '-', ai: '-', status: '未登记', note: r.file });
    continue;
  }
  const missingWrap = (hit.wrapped || []).filter((w) => !wrapped.has(w));
  const missingAi = (hit.ai || []).filter((a) => !ai.has(a));
  if (missingWrap.length) problems.push('映射表说已封装，但 pet-body.js/pet-body-service.js 里没找到：' + hit.route + ' → ' + missingWrap.join(', '));
  if (missingAi.length) problems.push('映射表说 AI 可达，但 lib.js 里没找到：' + hit.route + ' → ' + missingAi.join(', '));
  rows.push({
    cap: hit.cap,
    route: hit.route,
    wrapped: (hit.wrapped || []).length ? hit.wrapped.join(', ') : '-',
    ai: (hit.ai || []).length ? hit.ai.join(', ') : '-',
    status: hit.status,
    note: hit.note,
  });
}

// 反向检查：MAP 里写了但 dsh-pet 路由里没有（dsh-pet 删了/改名了）
// 源码目录缺失时跳过：没读到源码，不能把整份 MAP 判成「上游删除」
if (!petSourceMissing) {
  for (const m of MAP) {
    if (!routes.some((r) => r.path === m.route)) {
      problems.push('映射表有、dsh-pet 源码里没有：/' + m.route + '（上游可能已删除或改名）');
    }
  }
}

const counts = {};
for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;

if (JSON_OUT) {
  console.log(JSON.stringify({ ok: problems.length === 0, counts, rows, problems, missingSources }, null, 2));
} else {
  console.log('桌宠能力对账 · ' + new Date().toLocaleString('zh-CN'));
  for (const m of missingSources) console.log('⚠ ' + m);
  console.log('路由 ' + routes.length + ' 条 · ' + Object.keys(counts).map((k) => k + ' ' + counts[k]).join(' · '));
  console.log('');
  const widths = [14, 22, 22, 26, 8];
  const pad = (s, n) => {
    const str = String(s);
    return str + ' '.repeat(Math.max(0, n - str.length));
  };
  console.log(pad('能力', widths[0]) + pad('路由', widths[1]) + pad('壳封装', widths[2]) + pad('AI 可达', widths[3]) + '判定');
  console.log('-'.repeat(100));
  for (const r of rows) {
    console.log(pad(r.cap, widths[0]) + pad('/' + r.route, widths[1]) + pad(r.wrapped, widths[2]) + pad(r.ai, widths[3]) + r.status);
  }
  console.log('');
  for (const p of problems) console.log('✗ ' + p);
  const pending = rows.filter((r) => r.status === '待接');
  for (const r of pending) console.log('… 待接：/' + r.route + ' — ' + r.note);
  if (petSourceMissing) {
    console.log('\n提示：dsh-pet 源码不在本仓，路由 / 封装 / AI 可达对账按空集跳过，不判定为缺口');
  } else {
    console.log(problems.length
      ? '\n结论：✗ ' + problems.length + ' 个缺口'
      : (pending.length ? '\n结论：✓ 已有能力全部对上（待接 ' + pending.length + ' 项见上）' : '\n结论：✓ 已有能力全部对上（无待接）'));
  }
}

process.exit(problems.length || (STRICT && rows.some((r) => r.status === '待接')) ? 1 : 0);
