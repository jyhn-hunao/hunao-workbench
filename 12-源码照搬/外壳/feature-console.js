// feature-console.js —— 把「只能命令行」的工作台功能接出界面入口（2026-11-14）
//
// 为什么单文件：main.js 已经 380KB，这份清单还要能脱离 Electron 自测（node feature-console.js --json）。
// 三条硬约定：
//   ① 只跑白名单里的脚本：脚本路径写死在这里，界面只能传 feature id + action id + 白名单输入项；
//   ② 不进 shell：spawn(process.execPath, [脚本, ...参数])，参数逐项进 argv，不拼命令行；
//   ③ 配置只写「真实那一份」：开关改 profile 的 patch，
//      本文件只存界面偏好（上次结果 / 常用参数），⛔ 不另造一套影子状态。
//
// 数据去向：外壳\data\功能台.json（本机，不入库）—— { ui: {...}, params: {...}, last: {...} }
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const SHELL = __dirname;                              // 外壳
const ROOT = path.resolve(SHELL, '..');               // 12-源码照搬
const CFG_DIR = process.env.DSH_SHELL_DATA || path.join(SHELL, 'data');
const CFG_FILE = path.join(CFG_DIR, '功能台.json');
const SCEN_DIR = path.join(SHELL, 'scenarios');
const DSH = process.env.DSH_CUSTOMER_HOME || process.env.DSH_HOME || path.join(ROOT, '引擎数据', '.dsh');
const MEM_DIR = path.join(DSH, '场景记忆');


// 1-2. 分组与功能登记（2026-12-07 · 超线拆分）：纯数据整段搬到 feature-console-data.js（864 行），
//     这里只解构出来用；改登记表 / 参数 / 危险等级去那个文件，别再往本文件堆。
const { GROUPS, BASE_FEATURES } = require('./feature-console-data');

// 2a. 自动登记（2026-11-19）：新脚本不用每次手改下面那张表。
//     ① 脚本头部写一行 `// @功能台 {...}` → 自动并入目录（默认只有只读「跑一遍」，复杂按钮仍手写）；
//     ② 没声明也没手写的脚本 → 进「未登记」清单；管理总览里可一键收进 外壳\data\功能台自动.json（本机、不入库）。
//     ⛔ 自动条目不带参数：声明只认 name / id / group / freq / plain / why / label / timeout / statusArgs，
//        脚本路径由文件本身决定（不让声明指定别的脚本，防越权）。
const AUTO_TAG = /^\s*\/\/\s*@功能台\s+(\{[^\n]*\})\s*$/;
const AUTO_DIRS = [path.join(ROOT, '工具'), path.join(SHELL, 'scripts')];
const ADOPT_FILE = path.join(CFG_DIR, '功能台自动.json');
// 内部模块 / 已有面板入口 / 后台定时活：不登记也不算漏，未登记清单里标出来，不催人收进
const INTERNAL = [
  'machine-config.mjs', 'engine-token.mjs', 'dispatch-common.mjs', 'plugin-common.mjs', '_shared-scene-memory.mjs', 'handoff-gate.mjs',
  'profile-bundle-lib.mjs',   // 个性化包的共享零件：被 profile-bundle.mjs import，没有自己的卡片
  'skill-evolution-lib.mjs',  // 技能进化的纯函数零件：被 skill-evolution.mjs import，入口在它那张卡
  'scene-memory-parts.mjs',   // 场景记忆的检查 / 索引 / 分条命令分区：入口在 scene-memory 那张卡
  'dispatch.mjs', 'receipt.mjs', 'wait-receipt.mjs', 'watchdog.mjs', 'handoff-switch-session.mjs',
  'sync-bridge-route.mjs', 'message-flow.mjs', 'auto-memory-organize.mjs',
  // 壳维护 / 面板按钮 / 调试用：入口在顶栏或场景里，不重复占功能台
  'check-gui.mjs', 'backup-manifest.mjs', 'restore-gui.mjs', 'backup-gui.mjs', 'attach-project.mjs',
  'syntax-check.mjs',   // test.mjs 的批量语法解析器：只吃 stdin 清单，没有自己的卡片
  'switch-session.mjs', 'create-session.mjs', 'archive-session.mjs', 'main-session-bind.mjs', 'project-switch-selfcheck.mjs',
  'icon-library.mjs', 'pc-scan.mjs', 'refresh-panel.mjs',
];

function scanFiles() {
  const out = [];
  AUTO_DIRS.forEach((dir) => {
    let ds = [];
    try { ds = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (e) { if (e && e.code !== 'ENOENT') console.warn('[功能台] 自动登记扫描失败', dir, e.message); return; }
    ds.forEach((d) => {
      if (!d.isFile() || d.name.slice(-4) !== '.mjs' || d.name.charAt(0) === '_') return;
      out.push(path.join(dir, d.name));
    });
  });
  return out;
}
const relOf = (p) => path.relative(ROOT, p).replace(/\//g, '\\');

// 只读头部 60 行：声明在文件最上面的注释块里，不扫正文（正文里的字符串不算）
function declaredOf(file) {
  let head = '';
  try { head = fs.readFileSync(file, 'utf8').split(/\r?\n/).slice(0, 60).join('\n'); }
  catch (e) { return null; }
  const line = head.split(/\r?\n/).filter((l) => AUTO_TAG.test(l))[0];
  if (!line) return null;
  const m = line.match(AUTO_TAG);
  try {
    const d = JSON.parse(m[1]);
    return (d && typeof d === 'object') ? d : { bad: '@功能台 声明不是对象' };
  } catch (e) { return { bad: '@功能台 声明 JSON 写坏了：' + e.message }; }
}
// 自动条目的 id 只留安全字符：`.` 必须去掉，否则运行键「id.action」会被点号拆错
const slugOf = (s) => String(s).replace(/\s+/g, '').replace(/[\\/:*?"<>|.]/g, '-');
function autoFeature(file, d) {
  const rel = relOf(file);
  const base = path.basename(file, '.mjs');
  const group = GROUPS.some((g) => g.id === d.group) ? d.group : 'guard';
  const freq = (d.freq === 'daily' || d.freq === 'weekly' || d.freq === 'rare') ? d.freq : 'rare';
  const timeout = Math.min(Math.max(Number(d.timeout) || 120000, 10000), 900000);
  // 2026-12-03：@功能台 补两个可选字段（原来只有 label，按钮和体检都只能跑无参数）：
  //   args    —— 点卡片时真正带的参数。安装 / 检查类脚本无参数会打「用法」退 2，按钮等于半废；
  //              声明成 ["--check"] 或 ["查"] 后，点一下就是只读检查。
  //   okCodes —— 哪些退出码也算正常。引擎插件类脚本「没装」时按约定退 1，那不是故障，
  //              体检不该把 5 条「未启用」常年报成 run-bad（会淹没真失败）。
  const args = Array.isArray(d.args) ? d.args.map(String).slice(0, 6) : [];
  const okCodes = Array.isArray(d.okCodes) ? d.okCodes.map(Number).filter((n) => Number.isFinite(n)).slice(0, 6) : null;
  return {
    id: 'auto-' + slugOf(d.id || base),
    group: group,
    name: String(d.name || base).slice(0, 40),
    plain: String(d.plain || (base + '（脚本自己声明，只读跑一遍）')).slice(0, 400),
    why: d.why ? String(d.why).slice(0, 400) : '',
    script: rel, timeout: timeout,
    statusArgs: Array.isArray(d.statusArgs) ? d.statusArgs.map(String).slice(0, 4) : null,
    freq: freq,
    // 2026-12-03：重活（打引擎包 / 长套件）声明 verify:false，体检不实跑 ——
    // 它们的耗时比单条 90s 预算大一个量级，实跑只会每条 timeout、把体检拖成半小时。
    verify: d.verify === false ? false : undefined,
    actions: [{ id: 'run', label: String(d.label || '跑一遍').slice(0, 20), danger: 'read', args: () => args.slice(), okCodes: okCodes || undefined }],
  };
}
function readAdopted() {
  try {
    const o = JSON.parse(fs.readFileSync(ADOPT_FILE, 'utf8'));
    return { items: (o && Array.isArray(o.items)) ? o.items.filter((x) => x && typeof x.script === 'string') : [] };
  } catch (e) { return { items: [] }; }
}
function writeAdopted(o) {
  fs.mkdirSync(CFG_DIR, { recursive: true });
  const tmp = ADOPT_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ items: o.items || [] }, null, 1), 'utf8');
  fs.renameSync(tmp, ADOPT_FILE);
}

// 2b. 清单重建：手写优先，其次脚本声明，最后一键收进；id / 脚本都不许重
let FEATURES = BASE_FEATURES.slice();
function reloadFeatures() {
  const usedScript = new Set(BASE_FEATURES.map((f) => f.script));
  const usedId = new Set(BASE_FEATURES.map((f) => f.id));
  const out = BASE_FEATURES.slice();
  const add = (f) => {
    if (!f || usedScript.has(f.script) || usedId.has(f.id)) return false;
    usedScript.add(f.script); usedId.add(f.id); out.push(f); return true;
  };
  scanFiles().forEach((file) => {
    const rel = relOf(file);
    if (usedScript.has(rel)) return;
    const d = declaredOf(file);
    if (!d || d.bad) return;
    add(autoFeature(file, d));
  });
  readAdopted().items.forEach((it) => {
    const rel = String(it.script);
    if (!/^(工具|外壳\\scripts)\\[^\\]+\.mjs$/.test(rel)) return;
    if (!fs.existsSync(path.join(ROOT, rel))) return;
    const base = path.basename(rel, '.mjs');
    add({
      id: 'adopt-' + slugOf(base), group: 'guard', name: String(it.name || base).slice(0, 40),
      plain: '一键收进（脚本没写 @功能台 声明）：只读跑一遍；要按钮 / 参数就照 feature-console.js 手写一条。',
      why: '脚本是新的、登记表还没跟上；先收进目录，别让它在界面上不存在。',
      script: rel, timeout: 120000, freq: 'rare',
      actions: [{ id: 'run', label: '跑一遍', args: () => [] }],
    });
  });
  FEATURES = out;
}

// 2c. 未登记：扫到却没进目录的脚本（声明写坏了也在这里说原因）
function unregistered() {
  const used = new Set(FEATURES.map((f) => f.script));
  const out = [];
  scanFiles().forEach((file) => {
    const rel = relOf(file);
    if (used.has(rel)) return;
    const d = declaredOf(file);
    let at = 0, size = 0;
    try { const st = fs.statSync(file); at = Math.floor(st.mtimeMs / 1000); size = st.size; }
    catch (e) { if (e && e.code !== 'ENOENT') console.warn('[功能台] 未登记脚本读不到', rel, e.message); }
    out.push({
      script: rel,
      name: (d && !d.bad && d.name) ? String(d.name) : path.basename(file, '.mjs'),
      reason: (d && d.bad) ? d.bad : '没写 @功能台 声明，也没一键收进',
      internal: INTERNAL.indexOf(path.basename(file)) >= 0,
      at: at, size: size,
    });
  });
  return out.sort((a, b) => ((a.internal ? 1 : 0) - (b.internal ? 1 : 0)) || (b.at - a.at));
}

// 2d. 配置模型（2026-11-18）：每项都要有配置位，允许为空，但空必须写清为什么。
//     kind: plugin   = 真插件，值从脚本 --status --json 读，写入走对应动作
//           machine  = 机器层只读（机器配置.json）
//           external = 配置真源在别处，这里只指路
//           none     = 无持久配置（只读检查 / 一次性动作），noWhy 必填
const CFG = {
  'token-switch': {
    kind: 'plugin',
    source: '引擎数据\\.dsh\\profiles\\web\\cordis.patch.yml',
    sourceAbs: path.join(DSH, 'profiles', 'web', 'cordis.patch.yml'),
    action: 'on',
    fields: [
      { key: 'threshold', label: '摘要阈值', kind: 'number', from: 'thresholdRatio', hint: '占上下文多少就摘要（0–1）' },
      { key: 'retain', label: '摘要后留', kind: 'number', from: 'retainRatio', hint: '保留比例，必须小于阈值' },
    ],
    fixed: '工具返回裁剪：4096 / 头 1536 / 尾 512（脚本内固定）',
  },
  'token-guard': {
    kind: 'plugin',
    source: '引擎数据\\.dsh\\profiles\\web\\package.json + node_modules\\dsh-token-guard\\cordis.patch.yml',
    sourceAbs: path.join(DSH, 'profiles', 'web', 'package.json'),
    action: 'on',
    fields: [
      { key: 'mode', label: '模式', kind: 'select', from: 'mode', options: [{ v: 'shadow', t: 'shadow（只记不拦）' }, { v: 'enforce', t: 'enforce（真拦）' }] },
    ],
  },
  'mem-recall': {
    kind: 'plugin',
    source: '引擎数据\\.dsh\\profiles\\web\\cordis.patch.yml',
    sourceAbs: path.join(DSH, 'profiles', 'web', 'cordis.patch.yml'),
    action: 'mode',
    fields: [
      { key: 'mode', label: '模式', kind: 'select', from: 'mode', options: [{ v: 'shadow', t: 'shadow（只记日志）' }, { v: 'enforce', t: 'enforce（真注入）' }] },
    ],
  },
  'chat-archive': {
    kind: 'plugin',
    source: '引擎数据\\.dsh\\profiles\\web\\cordis.patch.yml + node_modules\\dsh-chat-archive\\index.js',
    sourceAbs: path.join(DSH, 'profiles', 'web', 'cordis.patch.yml'),
    action: 'mode',
    fields: [
      { key: 'mode', label: '模式', kind: 'select', from: 'mode', options: [{ v: 'shadow', t: 'shadow（只看不查）' }, { v: 'enforce', t: 'enforce（真查真记）' }] },
    ],
    fixed: '档案库：引擎数据\\.dsh\\社交档案\\chat-archive.db（面板只读查看；原文不进 git）',
  },
  'social-policy': {
    kind: 'plugin',
    source: '引擎数据\\.dsh\\profiles\\web\\cordis.patch.yml',
    sourceAbs: path.join(DSH, 'profiles', 'web', 'cordis.patch.yml'),
    action: 'mode',
    fields: [
      { key: 'mode', label: '模式', kind: 'select', from: 'mode', options: [{ v: 'shadow', t: 'shadow（只记不注入）' }, { v: 'enforce', t: 'enforce（真注入）' }] },
    ],
    fixed: '回复策略真源：外壳\\data\\社交回复.json（保存后镜像到 场景记忆\\_共享记忆\\社交回复.json）',
  },
  'env-selftest': {
    kind: 'machine',
    source: '引擎数据\\.dsh\\机器配置.json',
    sourceAbs: path.join(DSH, '机器配置.json'),
    note: '机器层只读展示；端口真源是 机器配置.json 的 ports（改完重启整壳生效），路径 / node 用「环境适配」。',
  },
  'auto-maint': {
    kind: 'external',
    source: '外壳\\data\\自动换会话.json + 外壳\\data\\自动维护.json',
    sourceAbs: path.join(CFG_DIR, '自动维护.json'),
    note: '真源是这两个本机 JSON；本卡直接改它们，外壳下一次 5 分钟 tick / 下一次定时检查生效（staging 与回滚下次启动生效）。',
  },
  'sync-persona': {
    kind: 'external',
    source: '外壳\\scenarios\\*.json + 引擎数据\\.dsh\\qq-bridge.config.json',
    sourceAbs: path.join(SCEN_DIR, 'pet.json'),
    note: '唯一真源是 pet.json 的 pet-ai；这里只指路，点「对齐」才写。',
  },
  'pet-runtime': {
    kind: 'external',
    source: '外壳\\data\\pet\\设置.json + 引擎数据\\.dsh\\qq-bridge.config.json',
    sourceAbs: path.join(CFG_DIR, 'pet', '设置.json'),
    note: '路由 / 主动闸门 / 桥接的设置，在「胡闹的大肥鱼」场景的 ⚙ 里改。',
  },
  'outbound-selftest': {
    kind: 'external',
    source: '外壳\\data\\安全闸门.json（模式 / 渠道开关 / 规则动作 / 回话）+ 外壳\\data\\安全资产.json（本机资产指纹）',
    sourceAbs: path.join(CFG_DIR, '安全闸门.json'),
    note: '启用 / 关闭与每类规则的动作在「社交」场景的「外发设置」面板里改；这里只跑用例、看状态。',
  },
  'recent-mem': { kind: 'none', noWhy: '按场景一次性生成，没有跨次策略可配' },
  'persona-mem': { kind: 'none', noWhy: '记忆条目按次写入，没有跨次策略可配' },
  'persona-diary': { kind: 'none', noWhy: '日记按天落 Markdown，没有开关；写不写由「自动维护」的 23:00 定时决定' },
  'channel-mem': { kind: 'none', noWhy: '按条数一次性捞取，无持久配置' },
  'scene-mem-check': { kind: 'none', noWhy: '只读体检，没有可配项' },
  'scene-mem-index': { kind: 'none', noWhy: '重建索引是一次性动作，无持久配置' },
  'mem-pack': { kind: 'none', noWhy: '打包 / 恢复按次给目录，无持久配置' },
  'scene-mem-finish': { kind: 'none', noWhy: '一次收尾动作，无持久配置' },
  'scene-mem-maint': { kind: 'none', noWhy: '天数 / 序号按次传入，无持久配置' },
  'mem-tool-check': { kind: 'none', noWhy: '按项目一次性体检，无持久配置' },
  'mem-selftest': { kind: 'none', noWhy: '只读自检，无配置' },
  'publish-check': { kind: 'none', noWhy: '只读红线检查，无配置' },
  'pet-selftest': { kind: 'none', noWhy: '只读行为用例，无配置' },
  'render-selftest': { kind: 'none', noWhy: '只读渲染自检，无配置' },
  'usage-selftest': { kind: 'none', noWhy: '只读自检，无配置' },
  'shell-test': { kind: 'none', noWhy: '只读静态测试，无配置' },
  'engine-after': { kind: 'none', noWhy: '只读接线核对，无配置' },
  'session-bind': { kind: 'none', noWhy: '只读绑定核对，无配置' },
  'rename-check': { kind: 'none', noWhy: '只读五处对齐核对，无配置' },
  'engine-update-check': { kind: 'none', noWhy: '只读版本查询，无配置' },
  'engine-update': { kind: 'none', noWhy: '版本 / 保留份数按次传入，不在界面存' },
  'engine-snapshot': { kind: 'none', noWhy: '代次按次传入，无持久配置' },
  'cache-clean': { kind: 'none', noWhy: '只统计 / 真删两种一次性动作，无配置' },
  'usage-ledger': { kind: 'none', noWhy: '按次选会话口径，无持久配置' },
  'undef-check': { kind: 'none', noWhy: '只读扫描；缺 eslint 会退 2（不等于通过），无配置可写' },
  'patrol': { kind: 'none', noWhy: '只读巡检，无持久配置；结果落 外壳\\data\\巡检.json（清理由巡检自己按天节流）' },
  'send-msg': { kind: 'none', noWhy: '每次发一条，无持久配置' },
  'rename-session': { kind: 'none', noWhy: '每次改一条会话，无持久配置' },
  'dispatch': { kind: 'none', noWhy: '会话 / 任务 / 授权范围按次传入，无跨次策略可配' },
  'dispatch-watch': { kind: 'none', noWhy: '只读巡检；补投是一次性动作，无持久配置' },
  'package-build': { kind: 'none', noWhy: '输出目录按次传入，无持久配置' },
};

// 2c. 界面侧策略值（2026-11-18）：原来写死在本文件里的数字，收进本机 工具策略.json。
//     缺文件 = 用下面这份默认；改完立即生效，不需要重启整壳（只有插件配置才要重启）。
const POLICY_FILE = path.join(CFG_DIR, '工具策略.json');
const POLICY_DEF = {
  statusCacheSec: 60, maxRunning: 2, outputCapChars: 40000, outputHeadChars: 2000, outputTailChars: 37000,
  uiTextChars: 6000, logKeepPerFeature: 20, recentCount: 10, logListCount: 8,
};
const POLICY_RANGE = {
  statusCacheSec: [5, 600], maxRunning: [1, 4], outputCapChars: [10000, 200000],
  outputHeadChars: [200, 20000], outputTailChars: [1000, 190000], uiTextChars: [500, 30000],
  logKeepPerFeature: [5, 100], recentCount: [3, 50], logListCount: [3, 30],
};

// 3. 使用频率：决定「界面上先给你看什么」。分三档，别按代码域排 —— 你按「什么时候会用」找东西。
//    daily = 每次开工/写记忆/烧 token 时；weekly = 每周或发布前；rare = 只有出问题才想起来（默认折叠）
const FREQ = {
  'usage-ledger': 'daily', 'scene-mem-maint': 'daily', 'send-msg': 'daily',
  'pet-runtime': 'daily', 'recent-mem': 'daily', 'persona-diary': 'daily',
  'channel-mem': 'daily', 'scene-mem-check': 'daily',
  'publish-check': 'weekly', 'shell-test': 'weekly',
  'mem-recall': 'weekly', 'token-guard': 'weekly', 'token-switch': 'weekly',
  'chat-archive': 'weekly', 'social-policy': 'weekly', 'undef-check': 'weekly', 'patrol': 'weekly',
  'scene-mem-index': 'weekly', 'mem-tool-check': 'weekly', 'scene-mem-finish': 'weekly',
  'pet-selftest': 'rare', 'render-selftest': 'rare', 'usage-selftest': 'rare',
  'env-selftest': 'rare', 'engine-after': 'rare', 'session-bind': 'rare',
  'outbound-selftest': 'rare',
  'mem-selftest': 'rare', 'sync-persona': 'rare', 'rename-session': 'rare', 'package-build': 'rare',
};
const freqOf = (id) => FREQ[id] || 'weekly';
const FREQ_N = { daily: 0, weekly: 1, rare: 2 };

// 3c. 下一步：一条动作跑成功后，界面在下面给「接着做」（把工序写进登记表，不靠人记）
const NEXT = {
  'scene-mem-check': ['scene-mem-index', 'scene-mem-finish'],
  'scene-mem-index': ['scene-mem-finish'],
  'scene-mem-finish': ['scene-mem-maint'],
  'channel-mem': ['scene-mem-finish'],
  'recent-mem': ['scene-mem-check'],
  'publish-check': ['shell-test', 'undef-check', 'package-build'],
  'shell-test': ['undef-check', 'publish-check'],
  'chat-archive': ['social-policy'],
  'sync-persona': ['pet-runtime'],
  'session-bind': ['env-selftest'],
  'env-selftest': ['session-bind'],
  'engine-after': ['shell-test'],
};

// 3d. 同一个能力在别处也有入口（写清楚，免得以为界面上是两套数据）
const ALSO = {
  'usage-ledger': '命令行账本：同一套算法，按面板钉的会话看得更细',
  'scene-mem-check': '顶栏 ⋯ 体检：只读快照；这里是真跑 check',
  'shell-test': '命令行 `npm test` 同效（CI 里跑这条）',
  'usage-selftest': '顶栏「用量」面板自带自检入口',
  'chat-archive': '社交「通道」的「聊天档案库」按钮：同一份库的只读浏览视图；这里管插件装没装、什么模式',
  'social-policy': '社交「回复风格」面板：策略内容（表情 / 边界 / 频率）在那边改；这里管插件装没装、什么模式',
  'outbound-selftest': '社交「外发设置」面板：启用 / 关闭与每类规则的动作在那边改；这里只跑用例',
  'patrol': '引擎就绪 60 秒后每天最多自动跑一次；这里手动补跑',
};

// 3b. 症状 → 该点哪张卡。界面上不指望你记 100 项功能，只记 6 条「出什么事点哪个」。
//     点进去只做「跳到那张卡」，不自动执行 —— 会不会真跑，由你在卡上决定。
const TRIAGE = [
  { symptom: '面板空白 / 换机器后没会话', tip: '场景 json 里的 sessionId 旧了，不是代码坏了', feature: 'session-bind', action: 'check' },
  { symptom: '界面白屏 · 认证失败', tip: '别在壳外重启引擎，旧 token 立刻失效', feature: 'engine-after', action: 'run' },
  { symptom: '她该出声却没出声', tip: '先看闸门档位，再看桥接 routes 指没指回当前会话', feature: 'pet-runtime', action: 'proactive' },
  { symptom: 'token 烧得飞快', tip: '默认只算钉了面板的会话，--all 才看得见「偷偷烧」的那条', feature: 'usage-ledger', action: 'all' },
  { symptom: '记忆写乱了 / 记完没生效', tip: '体检 → 索引 → 收工，三步按顺序', feature: 'scene-mem-check', action: 'all' },
  { symptom: '发布前心里没底', tip: '红线检查 → 外壳静态测试 → 出包，出包要连点两次', feature: 'publish-check', action: 'run' },
];

// 4. 输入校验：只认 action 声明过的 key；真值一律字符串、去首尾、拒 NUL 与超长
function checkInputs(action, raw) {
  const out = {};
  const specs = action.inputs || [];
  for (const s of specs) {
    const v = String((raw && raw[s.key] != null) ? raw[s.key] : '').trim();
    if (!v) {
      if (s.required) return { error: '「' + s.label + '」必填' };
      out[s.key] = '';
      continue;
    }
    if (v.indexOf('\u0000') >= 0) return { error: '「' + s.label + '」里有非法字符' };
    if (v.length > 4000) return { error: '「' + s.label + '」太长了（上限 4000 字）' };
    if (s.kind === 'number' && !/^[0-9.]+$/.test(v)) return { error: '「' + s.label + '」要填数字' };
    out[s.key] = v;
  }
  return { values: out };
}

const featureOf = (id) => FEATURES.filter((f) => f.id === id)[0] || null;
const actionOf = (f, id) => (f && (f.actions || []).filter((a) => a.id === id)[0]) || null;
const scriptOf = (f) => path.join(ROOT, f.script);
const available = (f) => { try { return fs.statSync(scriptOf(f)).isFile(); } catch (e) { return false; } };

// 4. 配置：只存界面偏好与常用参数（真实开关状态不从这儿读，一律问脚本 --status）
function defaultCfg() { return { ui: { confirmAgain: true, showWhy: true }, params: {}, last: {}, hits: {}, seen: {} }; }
function readCfg() {
  try {
    const o = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'));
    return {
      ui: Object.assign(defaultCfg().ui, o.ui || {}),
      params: (o.params && typeof o.params === 'object') ? o.params : {},
      last: (o.last && typeof o.last === 'object') ? o.last : {},
      hits: (o.hits && typeof o.hits === 'object') ? o.hits : {},
      seen: (o.seen && typeof o.seen === 'object') ? o.seen : {},
    };
  } catch (e) { return defaultCfg(); }
}
function writeCfg(cfg) {
  fs.mkdirSync(CFG_DIR, { recursive: true });
  const tmp = CFG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 1), 'utf8');
  fs.renameSync(tmp, CFG_FILE);
}

// 4a. 工具策略：本机 外壳\data\工具策略.json；缺文件 / 坏 JSON 一律用默认（只读不写）
function policy() {
  const out = Object.assign({}, POLICY_DEF);
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(POLICY_FILE, 'utf8')); } catch (e) { return out; }
  Object.keys(POLICY_DEF).forEach((k) => {
    const v = Number(raw && raw[k]);
    const rg = POLICY_RANGE[k];
    if (Number.isFinite(v) && v >= rg[0] && v <= rg[1]) out[k] = v;
  });
  // 头 + 尾超过单条上限会把「留头留尾」失效，整组退回默认，不拿半套值硬跑
  if (out.outputHeadChars + out.outputTailChars > out.outputCapChars) {
    out.outputCapChars = POLICY_DEF.outputCapChars;
    out.outputHeadChars = POLICY_DEF.outputHeadChars;
    out.outputTailChars = POLICY_DEF.outputTailChars;
  }
  return out;
}
function writePolicy(next) {
  fs.mkdirSync(CFG_DIR, { recursive: true });
  const clean = {};
  Object.keys(POLICY_DEF).forEach((k) => { clean[k] = Number(next[k]); });
  const tmp = POLICY_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(clean, null, 1), 'utf8');
  fs.renameSync(tmp, POLICY_FILE);
}
// 只校验不落盘：先让整份 patch 过完校验，再写 cfg / policy，避免一半成功一半失败
function policyApply(raw) {
  const next = policy();
  for (const k of Object.keys(POLICY_DEF)) {
    if (!raw || raw[k] == null || String(raw[k]).trim() === '') continue;
    const v = Number(raw[k]);
    const rg = POLICY_RANGE[k];
    if (!Number.isFinite(v) || v < rg[0] || v > rg[1]) return { error: k + ' 要在 ' + rg[0] + '–' + rg[1] + ' 之间' };
    next[k] = v;
  }
  if (next.outputHeadChars + next.outputTailChars > next.outputCapChars) {
    return { error: '头 ' + next.outputHeadChars + ' + 尾 ' + next.outputTailChars + ' 不能超过单条上限 ' + next.outputCapChars };
  }
  return { ok: true, next: next };
}

// 4b. 机器层与配置源：给右栏总览看的只读快照（缺失不猜值）
function machineCfg() {
  try { return JSON.parse(fs.readFileSync(path.join(DSH, '机器配置.json'), 'utf8')); } catch (e) { return null; }
}
function fileRow(label, p, note) {
  try {
    const st = fs.statSync(p);
    return { label: label, path: p, exists: true, size: st.size, at: Math.floor(st.mtimeMs / 1000), note: note || '' };
  } catch (e) {
    return { label: label, path: p, exists: false, size: 0, at: 0, note: note || '' };
  }
}
function configSources() {
  return [
    fileRow('cordis.patch.yml', path.join(DSH, 'profiles', 'web', 'cordis.patch.yml'), '插件真源（省 token / 记忆回响 / 聊天档案 / 社交策略）'),
    fileRow('profile package.json', path.join(DSH, 'profiles', 'web', 'package.json'), '插件 bundle 清单（守卫）'),
    fileRow('机器配置.json', path.join(DSH, '机器配置.json'), '引擎来源 / 端口 / node；有表单，不用手改'),
    fileRow('工具策略.json', POLICY_FILE, '本机策略值；缺文件时用代码默认'),
    fileRow('功能台自动.json', ADOPT_FILE, '一键收进的脚本（本机、不入库；删一项 = 移出目录）'),
  ];
}

// 配置快照：把「未登记 / 已收进」一起带回去，面板收进后不用再单独问一次
function configSnap(cfg) {
  return {
    ok: true, cfg: cfg || readCfg(), file: CFG_FILE, policy: policy(), policyFile: POLICY_FILE,
    adoptFile: ADOPT_FILE, adopted: readAdopted().items, unregistered: unregistered(),
  };
}
function configGet() { return configSnap(null); }

function configSet(patch) {
  reloadFeatures();
  const p = patch || {};
  // 收进 / 移出：只认白名单目录下的 .mjs，写本机 功能台自动.json；脚本本身一个字不改
  if (typeof p.adopt === 'string' && p.adopt) {
    const rel = String(p.adopt).replace(/\//g, '\\');
    if (!/^(工具|外壳\\scripts)\\[^\\]+\.mjs$/.test(rel)) return Object.assign(configSnap(null), { ok: false, error: '只能收进 工具\\ 或 外壳\\scripts\\ 下的 .mjs：' + rel });
    if (!fs.existsSync(path.join(ROOT, rel))) return Object.assign(configSnap(null), { ok: false, error: '脚本不在：' + rel });
    const ad = readAdopted();
    if (!ad.items.some((x) => x.script === rel)) {
      const d = declaredOf(path.join(ROOT, rel));
      ad.items.push({ script: rel, name: (d && !d.bad && d.name) ? String(d.name) : path.basename(rel, '.mjs'), at: Date.now() });
      writeAdopted(ad);
    }
  }
  if (typeof p.drop === 'string' && p.drop) {
    const rel = String(p.drop).replace(/\//g, '\\');
    const ad = readAdopted();
    const next = ad.items.filter((x) => x.script !== rel);
    if (next.length !== ad.items.length) writeAdopted({ items: next });
  }
  const pol = p.policy ? policyApply(p.policy) : null;
  if (pol && pol.error) return Object.assign(configSnap(null), { ok: false, error: pol.error });
  const cfg = readCfg();
  if (p.ui && typeof p.ui === 'object') {
    const ui = cfg.ui;
    if (typeof p.ui.confirmAgain === 'boolean') ui.confirmAgain = p.ui.confirmAgain;
    if (typeof p.ui.showWhy === 'boolean') ui.showWhy = p.ui.showWhy;
  }
  if (p.params && typeof p.params === 'object') {
    for (const k of Object.keys(p.params)) {
      const dot = k.indexOf('.');
      if (dot < 0) continue;
      const f = featureOf(k.slice(0, dot));
      const a = actionOf(f, k.slice(dot + 1));
      if (!a) continue;
      const allowed = {};
      for (const s of (a.inputs || [])) {
        const v = p.params[k][s.key];
        if (v != null && String(v).length <= 4000) allowed[s.key] = String(v);
      }
      cfg.params[k] = allowed;
    }
  }
  // 重置只清「界面侧的记忆」（上次结果 / 点击计数）：不碰 profile patch、不碰历史日志目录
  if (p.reset === true) {
    cfg.last = {};
    cfg.hits = {};
  }
  writeCfg(cfg);
  if (pol && pol.ok) writePolicy(pol.next);
  return configSnap(cfg);
}

// 5a. 子进程用哪个 node（2026-11-18 修「功能台一直读取中」）：
//     本文件在 Electron 主进程里被 require，process.execPath = **electron.exe**；
//     不带 ELECTRON_RUN_AS_NODE 去 spawn 它，等于又起一个工作台（不出 stdout、不退出），
//     status 只能等满 25 秒超时才回，面板就整块白在「读取中」。
//     顺序照 main.js 的 toolNode()：DSH_NODE → nvm → ProgramFiles → PATH 的 node；都没有才退回 electron 的 node 模式。
let NODE_SPEC = null;
function nodeSpec(extraEnv) {
  if (!NODE_SPEC) {
    const cands = [];
    if (process.env.DSH_NODE) cands.push(process.env.DSH_NODE);
    if (process.env.NVM_SYMLINK) cands.push(path.join(process.env.NVM_SYMLINK, 'node.exe'));
    if (process.env.ProgramFiles) cands.push(path.join(process.env.ProgramFiles, 'nodejs', 'node.exe'));
    if (process.env['ProgramFiles(x86)']) cands.push(path.join(process.env['ProgramFiles(x86)'], 'nodejs', 'node.exe'));
    let exe = '';
    for (let i = 0; i < cands.length; i++) {
      try { if (fs.existsSync(cands[i])) { exe = cands[i]; break; } }
      catch (e) { console.warn('[功能台] node 候选路径不可用', cands[i], e && e.message); }
    }
    if (exe) NODE_SPEC = { exe: exe, env: {} };                              // 系统 Node：工具脚本的统一口径
    else if (process.versions && process.versions.electron) NODE_SPEC = { exe: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
    else NODE_SPEC = { exe: process.execPath || 'node', env: {} };           // 纯 node 跑（自测）
  }
  return { exe: NODE_SPEC.exe, env: Object.assign({}, process.env, NODE_SPEC.env, extraEnv || {}) };
}

// 5. 跑一条动作：spawn 脚本、逐项进 argv；超时或「停」都能结束；结果落 last + 历史日志 + 点击计数
const RUNNING = {};                                  // key -> { child, t0, killed }
function tailReason(text) {
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const pick = lines.slice(-3).map((s) => (s.length > 110 ? s.slice(0, 110) + '…' : s));
  return pick.join(' / ').slice(0, 320);
}

// 5a. 历史日志：每条动作留全文（.log，最近 20 份/功能），界面点「打开完整日志」直接看
function saveLog(id, actionId, text) {
  const dir = path.join(CFG_DIR, '历史');
  // 时间戳带毫秒：同一秒内跑两次（连点 / 重跑）原来会写同一个文件名，后一次把前一次的全文覆盖掉
  const ts = new Date().toISOString().replace(/[:T.]/g, '-').slice(0, 23);
  const file = path.join(dir, id + '.' + ts + '.log');
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, '[' + ts + '] ' + id + '.' + actionId + '\n' + text, 'utf8');
    const mine = fs.readdirSync(dir).filter((n) => n.indexOf(id + '.') === 0).sort();
    const keep = policy().logKeepPerFeature;
    while (mine.length > keep) {
      const old = mine.shift();
      try { fs.unlinkSync(path.join(dir, old)); } catch (e) { if (e && e.code !== 'ENOENT') console.warn('[功能台] 旧日志删不掉', old, e.message); }
    }
    return file;
  } catch (e) { console.warn('[功能台] 历史日志没落盘', e && e.message); return ''; }
}

function run(id, actionId, rawInputs) {
  reloadFeatures();
  const f = featureOf(id), a = actionOf(f, actionId);
  if (!f || !a) return Promise.resolve({ ok: false, error: '没有这个功能 / 动作：' + id + '.' + actionId });
  if (!available(f)) return Promise.resolve({ ok: false, error: '脚本不在了：' + f.script });
  const key = id + '.' + actionId;
  if (RUNNING[key]) return Promise.resolve({ ok: false, error: '这条正在跑，等它回来再点（或先按「停」）' });
  // 全局同时可跑几条：默认 2（5 个 node 一起抢 CPU 会让人以为整块卡死）；不排队（排队更让人困惑）
  const maxRun = policy().maxRunning;
  if (Object.keys(RUNNING).length >= maxRun) {
    return Promise.resolve({ ok: false, error: '已经在跑 ' + maxRun + ' 条（同时上限 ' + maxRun + '）：等一条回来，或去那张卡点「停」再点这条' });
  }
  const chk = checkInputs(a, rawInputs);
  if (chk.error) return Promise.resolve({ ok: false, error: chk.error });

  let argv;
  try { argv = a.args(chk.values); } catch (e) { return Promise.resolve({ ok: false, error: '参数拼不起来：' + e.message }); }
  const entry = { child: null, t0: Date.now(), killed: false };
  RUNNING[key] = entry;
  const ms = a.timeout || f.timeout || 120000;
  return new Promise((resolve) => {
    let out = '', done = false;
    const launch = nodeSpec({ DSH_WORKBENCH_ROOT: ROOT });
    const child = spawn(launch.exe, [scriptOf(f)].concat(argv), {
      cwd: ROOT,
      env: launch.env,
      windowsHide: true,
    });
    entry.child = child;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      delete RUNNING[key];
      try { child.kill(); } catch (e) { if (e && e.code !== 'ESRCH') console.warn('[功能台] kill 失败', e.message); }
      resolve(finish(false, '超时（' + Math.round(ms / 1000) + ' 秒）还没跑完，已杀掉', '超时'));
    }, ms);
    // 输出上限与「留头留尾」比例走工具策略（默认 4 万字 / 头 2000 / 尾 37000）：
    // 超了只砍中间、头尾都留 —— 原来是一次 slice(0,40000) 砍掉尾部，
    // 长日志（封装 / 发布前检查）失败时 tailReason 从“被截断的尾巴”取原因，等于报错原因取错。
    const pol = policy();
    const CAP = pol.outputCapChars, KEEP_HEAD = pol.outputHeadChars, KEEP_TAIL = pol.outputTailChars;
    let dropped = 0;
    const push = (b) => {
      out += String(b || '');
      if (out.length > CAP) {
        dropped += out.length - CAP;
        out = out.slice(0, KEEP_HEAD) + '\n…（中间省略约 ' + dropped + ' 字）…\n' + out.slice(-KEEP_TAIL);
      }
    };
    child.stdout.on('data', push);
    child.stderr.on('data', push);
    child.on('error', (e) => {
      if (done) return;
      done = true; clearTimeout(timer); delete RUNNING[key];
      resolve(finish(false, '起不来：' + e.message, e.message));
    });
    child.on('close', (code) => {
      if (done) return;
      done = true; clearTimeout(timer); delete RUNNING[key];
      const tail = out.trim();
      // 「不能主动开口」这类判据用退出码 1 表示「结论是否」，不是失败 ⇒ 按动作声明的 okCodes 认
      const okCodes = Array.isArray(a.okCodes) ? [0].concat(a.okCodes) : [0];
      const ok = okCodes.indexOf(code) >= 0;
      const reason = ok ? '' : (entry.killed ? '已手动停掉' : (tailReason(out) || '退出码 ' + code));
      const msg = entry.killed
        ? '已停（你按的「停」）'
        : (ok ? (code === 0 ? '完成（退出码 0）' : ('结论已出（退出码 ' + code + '，属正常返回）'))
          : ('退出码 ' + code + (tail ? '' : '（没有输出）')));
      resolve(finish(ok, msg, reason));
    });

    // 5b. 收尾：last（带动作名与失败原因）/ 点击计数 / 历史日志；关掉面板再开也看得见上次结论
    function finish(ok, msg, reason) {
      const text = out.trim().slice(0, policy().uiTextChars);
      let logPath = '';
      try { logPath = saveLog(id, actionId, out.trim()); } catch (e) { console.warn('[功能台] 历史日志异常', e && e.message); }
      try {
        const cfg = readCfg();
        cfg.last[id] = {
          action: actionId, at: Math.floor(Date.now() / 1000), ok: !!ok, reason: reason || '',
          text: text.slice(0, 700),
        };
        cfg.hits = cfg.hits || {};
        cfg.hits[id] = (cfg.hits[id] || 0) + 1;
        // seen 是审计证据，跟 last（展示）分开存：清「上次结果」不会把「什么时候用过」一起清掉
        cfg.seen = cfg.seen || {};
        cfg.seen[id] = cfg.last[id].at;
        writeCfg(cfg);
        // 改过开关/配置就作废这 60 秒探针缓存：不然刚切成 on，卡片上还写着「未装」
        if (ok && a.danger !== 'read') {
          STATUS_CACHE = { at: 0, data: null };
        }
      } catch (e) { console.warn('[功能台] 上次结果没落盘', e && e.message); }
      return {
        ok: !!ok, at: Math.floor(Date.now() / 1000), ms: Date.now() - entry.t0,
        msg: msg, reason: reason || '', out: text, argv: argv, logPath: logPath, killed: entry.killed,
      };
    }
  });
}

// 5c. 停：`kill(id, actionId)` 只停那一条；不带 actionId 时停这个功能下所有在跑的（兼容旧调用）
function kill(id, actionId) {
  let n = 0;
  const wantKey = actionId ? (id + '.' + actionId) : '';
  Object.keys(RUNNING).forEach((k) => {
    if (wantKey ? k !== wantKey : k.indexOf(id + '.') !== 0) return;
    const e = RUNNING[k];
    e.killed = true;
    try { if (e.child) e.child.kill(); } catch (err) { if (err && err.code !== 'ESRCH') console.warn('[功能台] 停失败', err.message); }
    n += 1;
  });
  return { ok: n > 0, killed: n, msg: n ? ('已发停止信号：' + n + ' 条') : '这条现在没在跑' };
}
// 6. 只读探针：五个插件开关的当下状态（--status / --check），60 秒内复用，别每展开一次都跑 dump-config
let STATUS_CACHE = { at: 0, data: null };
let STATUS_JOB = null;                               // 同一时刻多块面板一起开：只起一轮子进程，其余复用它
function status() {
  reloadFeatures();
  if (STATUS_CACHE.data && Date.now() - STATUS_CACHE.at < policy().statusCacheSec * 1000) return Promise.resolve(STATUS_CACHE.data);
  if (STATUS_JOB) return STATUS_JOB;
  const launch = nodeSpec();
  const jobs = FEATURES.filter((f) => f.statusArgs && available(f)).map((f) => new Promise((resolve) => {
    // 结构化优先：只有 plugin 类脚本支持 --json；别的状态动作不塞未知开关
    const args = f.statusArgs.concat(cfgOf(f.id).kind === 'plugin' ? ['--json'] : []);
    const child = spawn(launch.exe, [scriptOf(f)].concat(args), { cwd: ROOT, env: launch.env, windowsHide: true });
    let out = '';
    const timer = setTimeout(() => { try { child.kill(); } catch (e) { if (e && e.code !== 'ESRCH') console.warn('[功能台] kill 失败', e.message); } }, 25000);
    child.stdout.on('data', (b) => { out += String(b || ''); });
    child.stderr.on('data', (b) => { out += String(b || ''); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ id: f.id, code: code, text: out.trim().slice(0, 1600), json: jsonOf(out) });
    });
    child.on('error', (e) => { clearTimeout(timer); resolve({ id: f.id, code: -1, text: '起不来：' + e.message, json: null }); });
  }));
  STATUS_JOB = Promise.all(jobs).then((rows) => {
    const data = { ok: true, at: Date.now(), rows: rows };
    STATUS_CACHE = { at: Date.now(), data: data };
    STATUS_JOB = null;
    return data;
  });
  return STATUS_JOB;
}

// 6a. 从输出里取最后一段可解析的 JSON（脚本可能先打日志）；取不到返回 null
function jsonOf(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  try { return JSON.parse(s); } catch (e) { /* 继续找最后一段 */ }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
  }
  return null;
}

// 7. 界面要的两个下拉：场景（scenario）与场景记忆目录（memscene）
function scenarioList() {
  try {
    return fs.readdirSync(SCEN_DIR).filter((n) => n.endsWith('.json')).map((n) => {
      try { const o = JSON.parse(fs.readFileSync(path.join(SCEN_DIR, n), 'utf8')); return { id: o.id, name: o.name }; } catch (e) { return null; }
    }).filter(Boolean);
  } catch (e) { return []; }
}
function memSceneList() {
  try {
    return fs.readdirSync(MEM_DIR, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.charAt(0) !== '_').map((d) => d.name);
  } catch (e) { return []; }
}

// 8. 清单：给界面的是「能序列化的那一半」，args 函数不出主进程
function cfgOf(id) {
  const c = CFG[id];
  // 未声明 = 按「无配置」处理（测试会拦）；不在这里猜一个类型出来
  return c ? Object.assign({}, c) : { kind: 'none', noWhy: '登记表没声明配置类型（按无配置处理）' };
}
function serialize(f, hits) {
  return {
    id: f.id, group: f.group, name: f.name, plain: f.plain, why: f.why || '',
    script: f.script, restart: !!f.restart, ok: available(f), freq: freqOf(f.id),
    cfg: cfgOf(f.id),
    also: ALSO[f.id] || '',
    next: (NEXT[f.id] || []).map((nid) => {
      const nf = FEATURES.filter((x) => x.id === nid)[0];
      return { id: nid, name: nf ? nf.name : '', ok: !!nf };
    }),
    hits: (hits || {})[f.id] || 0,
    actions: (f.actions || []).map((a) => ({
      id: a.id, label: a.label,
      danger: (a.danger === 'write' || a.danger === 'destructive') ? a.danger : 'read',
      okCodes: a.okCodes,
      inputs: (a.inputs || []).map((s) => ({
        key: s.key, label: s.label, kind: s.kind || 'text', def: s.def || '',
        required: !!s.required, hint: s.hint || '', long: !!s.long, options: s.options || [],
      })),
    })),
  };
}
// 5e. 最近日志：给配置面板列最近 8 份（只读文件名 / 大小 / 时间，点一下直接看全文）
function recentLogs(n) {
  const dir = path.join(CFG_DIR, '历史');
  try {
    const names = fs.readdirSync(dir).filter((x) => x.toLowerCase().endsWith('.log'));
    const rows = names.map((x) => {
      const full = path.join(dir, x);
      let size = 0, at = 0;
      try {
        const st = fs.statSync(full);
        size = st.size;
        at = Math.floor(st.mtimeMs / 1000);
      } catch (e) { if (e && e.code !== 'ENOENT') console.warn('[功能台] 日志元信息读不到', x, e.message); }
      return { name: x, path: full, size: size, at: at };
    });
    return rows.sort((a, b) => b.at - a.at).slice(0, Number(n) || policy().logListCount);
  } catch (e) {
    if (e && e.code !== 'ENOENT') console.warn('[功能台] 历史目录读不到', e.message);
    return [];
  }
}

function list() {
  reloadFeatures();
  const cfg = readCfg();
  const pol = policy();
  const cfgHits = cfg.hits || {};
  const groups = GROUPS.map((g) => ({
    id: g.id, title: g.title, plain: g.plain,
    features: FEATURES.filter((f) => f.group === g.id)
      .slice()
      .sort((a, b) => (FREQ_N[freqOf(a.id)] - FREQ_N[freqOf(b.id)]) || 0)   // 日常在前、低频在后（同档保持登记顺序）
      .map((f) => serialize(f, cfgHits)),
  }));
  const actions = FEATURES.reduce((a, f) => a + (f.actions || []).length, 0);
  // 最近操作：按 at 倒序（条数走工具策略），界面那块「最近做了什么」直接读它，不另存一份
  const recent = Object.keys(cfg.last).map((id) => {
    const rec = cfg.last[id] || {};
    const f = featureOf(id), a = actionOf(f, rec.action);
    return {
      id: id, feature: f ? f.name : id, action: a ? a.label : String(rec.action || ''),
      at: Number(rec.at) || 0, ok: !!rec.ok, reason: String(rec.reason || '').slice(0, 160),
      hits: Number((cfgHits[id] || 0)),
    };
  }).sort((x, y) => y.at - x.at).slice(0, pol.recentCount);
  const triage = TRIAGE.map((t) => {
    const f = featureOf(t.feature), a = actionOf(f, t.action);
    return {
      symptom: t.symptom, tip: t.tip, feature: t.feature, action: t.action,
      featureName: f ? f.name : t.feature, actionLabel: a ? a.label : t.action,
      ok: !!(f && a && available(f)),
    };
  });
  // 配置位统计：右栏要一句话说清「几项能改 / 几项只读 / 几项没有」
  const cfgStats = { plugin: 0, machine: 0, external: 0, none: 0 };
  FEATURES.forEach((f) => { const k = cfgOf(f.id).kind; cfgStats[k] = (cfgStats[k] || 0) + 1; });
  return {
    ok: true, file: CFG_FILE, logDir: path.join(CFG_DIR, '历史'), groups: groups, triage: triage, recent: recent,
    logs: recentLogs(pol.logListCount),
    policy: pol, policyDef: POLICY_DEF, policyFile: POLICY_FILE, configSources: configSources(), machine: machineCfg(), cfgStats: cfgStats,
    stats: { features: FEATURES.length, actions: actions, groups: GROUPS.length, daily: FEATURES.filter((f) => freqOf(f.id) === 'daily').length, rare: FEATURES.filter((f) => freqOf(f.id) === 'rare').length },
    scenes: scenarioList(), memScenes: memSceneList(),
    unregistered: unregistered(), adopted: readAdopted().items, adoptFile: ADOPT_FILE,
  };
}

// 5d. 审计：90 天没人点过的卡（防「功能越加越多、界面越来越没人用」）
function audit(days) {
  reloadFeatures();
  const cfg = readCfg();
  const seen = cfg.seen || {};
  const d = Number(days) || 90;
  const now = Math.floor(Date.now() / 1000);
  const rows = FEATURES.map((f) => {
    // 用 seen（独立的使用痕迹），不用 last —— 清「上次结果」是展示操作，不该把审计证据一起抹掉
    const at = Number(seen[f.id]) || 0;
    return { id: f.id, name: f.name, freq: freqOf(f.id), hits: Number((cfg.hits || {})[f.id] || 0), at: at, age: at ? Math.floor((now - at) / 86400) : -1 };
  });
  const stale = rows.filter((r) => !r.at || r.age > d);
  return { ok: true, days: d, total: rows.length, used: rows.length - stale.length, stale: stale };
}

// 9. 体检：逐条动作核「脚本在 / 开关名对得上 / 只读的真能跑」（2026-11-18）
//    界面上的按钮最终就是一条 argv，这里按同一份登记表把 argv 拼出来核，不另写第二份命令：
//      ① 脚本在不在（available）
//      ② argv 里每个 --开关 在脚本源码（连同它 import 的同级 / 上一级本地模块）里出不出得现
//         —— 防「脚本改了开关字，按钮还指旧的」这种静默按钮变砖
//      ③ 只读、无必填输入、不依赖引擎会话的动作真跑一次，看是不是真给出结论
//    ⛔ 写 / 破坏性动作一律不跑，只做 ①②（跑一下就会改真实配置或搬文件）。
const BAD_OUT = [/用法[:：]/, /未知的?(命令|参数|动作|开关)/, /Unknown (command|argument|option)/i, /Cannot find module/, /ERR_MODULE_NOT_FOUND/, /SyntaxError/, /TypeError:/];
const ENGINE_HINT = ['engine-token.mjs', 'process.env.DSH_TOKEN', 'process.env["DSH_TOKEN"]'];   // 真依赖引擎 token 才算（光在文案里提到 server.log 不算）

// 9a. 拼 argv 用的假输入：只取声明过的默认值 / 下拉首项；必填项留给「界面里填」，体检不代填
function sampleInputs(a) {
  const v = {};
  (a.inputs || []).forEach((s) => {
    if (s.required) return;
    if (s.def) v[s.key] = s.def;
    else if (s.kind === 'select' && s.options && s.options[0]) v[s.key] = s.options[0].v;
  });
  return v;
}
const flagsOf = (argv) => (argv || []).filter((x) => typeof x === 'string' && x.indexOf('--') === 0);

// 9b. 脚本全文（含它 import 的本地模块）：开关名可能在公共解析文件里
const SRC_CACHE = {};
function scriptTextOf(f) {
  if (SRC_CACHE[f.script] != null) return SRC_CACHE[f.script];
  let txt = '';
  try {
    const self = scriptOf(f);
    txt = fs.readFileSync(self, 'utf8');
    const dir = path.dirname(self);
    // 只读「直接 import 的本地模块」一层。
    // ⛔ 2026-12-03 修死循环：旧版在**不断增长的 txt** 上继续 re.exec(txt)，模块间一旦循环引用
    //    （A import B、B import A），就会把同一批文件反复追加，字符串滚到 GB、单核 100%，
    //    整条体检永远跑不完 —— 实测挂 18 分钟 / 3GB / 1 核，这就是注释里那次「体检变僵尸」的真根因。
    const re = /from\s+['"](\.\.?\/[^'"]+)['"]/g;
    const imports = [];
    let m;
    while ((m = re.exec(txt)) !== null) imports.push(m[1]);
    const seen = new Set([path.resolve(self)]);
    for (const rel of imports) {
      const p = path.resolve(dir, rel);
      if (seen.has(p)) continue;
      seen.add(p);
      try { if (fs.existsSync(p)) txt += '\n' + fs.readFileSync(p, 'utf8'); }
      catch (e) { console.warn('[功能台] 体检读不到导入模块', rel, e && e.message); }
    }
  } catch (e) { txt = ''; }
  SRC_CACHE[f.script] = txt;
  return txt;
}

// 9c. 一条动作的判定：先静态，再决定要不要真跑
// 9c. 体检跑子进程的两条护栏（2026-12-01 实测过两次「体检自己变僵尸」）：
//   ① 输出只留头尾各 64KB —— 有脚本一直刷屏时，父进程把整段输出攒在内存里，涨到 3GB；
//   ② 超时杀整棵进程树（taskkill /T）并销毁管道 —— 只 kill 直系子进程的话，孙子进程还攥着
//      stdout 不放，父进程永远等不到 close，进程退不出去（实测挂了 35 分钟、烧了 2 个核）。
const VERIFY_OUT_CAP = 128 * 1024;
let verifySeq = 0;
// 体检当前在跑的子进程（2026-12-03）：verify 总预算到点时要能一次杀干净。
// 只靠每条 90s 超时不够 —— 实测整体能挂 18 分钟、烧 1 个核、内存 3GB（儿孙进程串成串）。
const VERIFY_LIVE_CPS = new Set();
// 读子进程输出：最多头 64KB + 尾 64KB，中间省略。
// 体检改成「输出落临时文件、父进程不接管道」，原因见 verifyOne 里的注释。
function readCapped(file) {
  const size = fs.statSync(file).size;
  if (!size) return '';
  if (size <= VERIFY_OUT_CAP) return fs.readFileSync(file, 'utf8');
  const half = Math.floor(VERIFY_OUT_CAP / 2);
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.allocUnsafe(half), tail = Buffer.allocUnsafe(half);
    const n1 = fs.readSync(fd, head, 0, half, 0);
    const n2 = fs.readSync(fd, tail, 0, half, size - half);
    return head.toString('utf8', 0, n1) + '\n…（中间省略 ' + (size - VERIFY_OUT_CAP) + ' 字节）…\n' + tail.toString('utf8', 0, n2);
  } finally { try { fs.closeSync(fd); } catch (e) { /* 已关 */ } }
}

function killTree(cp) {
  try {
    // timeout：taskkill 自己也会挂（目标进程卡在内核态时它就一直等）⇒ 5 秒拿不下就放手，
    // 别把父进程一起拖死（2026-12-01 实测：CPU 不再涨、进度停在 106，就是卡在这一步）
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(cp.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
    else cp.kill('SIGKILL');
  } catch (e) { if (e && e.code !== 'ESRCH') console.warn('[功能台] 体检停不下来', e.message); }
  try { if (cp.stdout) cp.stdout.destroy(); } catch (e) { /* 管道已关 */ }
  try { if (cp.stderr) cp.stderr.destroy(); } catch (e) { /* 管道已关 */ }
  try { cp.unref(); } catch (e) { /* 进程已退 */ }
}

function verifyOne(job) {
  const f = job.f, a = job.a;
  const row = { feature: f.id, name: f.name, action: a.id, label: a.label, danger: a.danger || 'read', state: '', note: '', missing: [] };
  if (!available(f)) { row.state = 'missing-script'; row.note = '脚本不在了：' + f.script; return Promise.resolve(row); }
  let argv;
  try { argv = a.args(sampleInputs(a)); } catch (e) { row.state = 'args-error'; row.note = String((e && e.message) || e); return Promise.resolve(row); }
  if (!Array.isArray(argv)) { row.state = 'args-error'; row.note = 'args() 没给出数组'; return Promise.resolve(row); }

  const src = scriptTextOf(f);
  row.missing = flagsOf(argv).filter((x) => src.indexOf(x) < 0);
  const required = (a.inputs || []).some((s) => s.required);
  const write = a.danger === 'write' || a.danger === 'destructive';
  const needEngine = ENGINE_HINT.some((h) => src.indexOf(h) >= 0);

  // 只核开关名就收工的三类：会改东西的、要人现场填的、要引擎 token 的
  if (write || required || needEngine) {
    row.state = row.missing.length ? 'flag-missing' : (write ? 'static-ok' : (required ? 'needs-input' : 'needs-engine'));
    row.note = [
      row.missing.length ? ('开关在脚本里找不到：' + row.missing.join(' ')) : '',
      write ? '写/破坏性动作：只核开关名，不实跑' : '',
      required ? '有必填输入：只在界面里填了才跑' : '',
      needEngine ? '要引擎会话（token 只在壳里）：命令行验不了' : '',
    ].filter(Boolean).join(' / ');
    return Promise.resolve(row);
  }

  // 9d. 真跑：只读、无必填、不碰引擎
  //   自带长任务的功能（发布前检查 / 自检套件：3–5 分钟、还会再派子进程）标 verify:false，
  //   体检不实跑——它们的预算比 90 秒大一个量级，实跑只会每条都 timeout、把体检拖成半小时。
  if (f.verify === false) {
    row.state = 'skipped-heavy'; row.note = '自带长任务，体检不实跑（在面板里单独跑）';
    return Promise.resolve(row);
  }
  return new Promise((resolve) => {
    const launch = nodeSpec();
    const cap = Math.min(a.timeout || f.timeout || 60000, 90000);
    const t0 = Date.now();
    let done = false;
    // 输出落到临时文件，父进程不接管道：管道 + 孙进程 = 父进程被输出洪水压住，
    // 连 90 秒超时都排不上（2026-12-01 实测两次「体检自己变僵尸」都是这条路：
    // auto-maint.inspect 下面还挂着 test.mjs，子进程退了孙进程还攥着 stdout）。
    verifySeq += 1;
    const outFile = path.join(os.tmpdir(), 'wb-ft-' + process.pid + '-' + verifySeq + '.log');
    let outFd = null;
    try { outFd = fs.openSync(outFile, 'w'); } catch (e) { outFd = null; }
    const cp = spawn(launch.exe, [scriptOf(f)].concat(argv), {
      cwd: ROOT, env: launch.env, windowsHide: true,
      stdio: outFd === null ? 'ignore' : ['ignore', outFd, outFd],
    });
    VERIFY_LIVE_CPS.add(cp);
    try { if (outFd !== null) fs.closeSync(outFd); } catch (e) { /* 句柄给了子进程，父进程这份可以关 */ }
    const readOut = () => { try { return readCapped(outFile); } catch (e) { return ''; } };
    const cleanup = () => { try { fs.unlinkSync(outFile); } catch (e) { /* 已删 */ } };
    // 排障开关：WB_FT_DEBUG=1 时逐条报「起 / 收」，用来定位到底哪一条挂住（默认不输出）
    const dbg = process.env.WB_FT_DEBUG ? (m) => { try { process.stderr.write('[ft] ' + m + '\n'); } catch (e) { /* 没 stderr */ } } : () => {};
    dbg('start ' + f.id + '.' + a.id + ' pid=' + cp.pid + ' cap=' + cap);
    // 统一收尾：close / 超时 / 强杀兜底都走这里（2026-12-03：原来只有 close 分支会 resolve，
    //   孙进程攥着 stdout 时 close 永远不来 ⇒ 整条体检挂死，见 VERIFY_LIVE_CPS 的注释）
    const settle = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      VERIFY_LIVE_CPS.delete(cp);
      const text = readOut();
      cleanup();
      const okCodes = Array.isArray(a.okCodes) ? [0].concat(a.okCodes) : [0];
      const bad = BAD_OUT.filter((re) => re.test(text))[0];
      row.exit = code; row.ms = Date.now() - t0;
      row.state = (row.missing.length || okCodes.indexOf(code) < 0 || bad) ? 'run-bad' : 'run-ok';
      row.note = [
        row.missing.length ? ('开关在脚本里找不到：' + row.missing.join(' ')) : '',
        okCodes.indexOf(code) < 0 ? ('退出码 ' + code) : '',
        bad ? ('输出像出错：' + String(bad)) : '',
      ].filter(Boolean).join(' / ') || ('退出码 ' + code);
      row.head = text.trim().split(/\r?\n/).slice(0, 2).join(' / ').slice(0, 200);
      dbg('settle ' + f.id + '.' + a.id + ' code=' + code + ' text=' + text.length);
      resolve(row);
    };
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      VERIFY_LIVE_CPS.delete(cp);
      dbg('timeout ' + f.id + '.' + a.id);
      killTree(cp);
      cleanup();
      row.state = 'timeout'; row.ms = Date.now() - t0; row.note = '超过 ' + Math.round(cap / 1000) + ' 秒';
      resolve(row);
    }, cap);
    // 子进程退了但孙进程还在写文件 ⇒ 不耽误收尾，3 秒后杀树；再 2 秒 close 还没来就按已拿到的输出收尾。
    // （能走到这里说明孙进程攥着 stdout fd：旧版只 killTree 不 resolve，整条体检就停在这条上。）
    cp.on('exit', (code) => {
      setTimeout(() => {
        if (done) return;
        dbg('exit-early ' + f.id + '.' + a.id + ' code=' + code);
        killTree(cp);
        setTimeout(() => { if (!done) { dbg('exit-forced ' + f.id + '.' + a.id); settle(code); } }, 2000);
      }, 3000);
    });
    cp.on('error', (e) => {
      if (done) return;
      done = true; clearTimeout(timer); VERIFY_LIVE_CPS.delete(cp); cleanup();
      row.state = 'spawn-error'; row.ms = Date.now() - t0; row.note = String((e && e.message) || e);
      resolve(row);
    });
    cp.on('close', (code) => settle(code));
  });
}

// 9e. 全量体检：最多两条并行（再多人机都卡）；顺序按登记表，报告按功能归组
//   2026-12-01：加总预算（默认 20 分钟）。单条有 90s 超时，但 100 多条串下来能跑一小时，
//   命令行一声不响，看起来就像卡死。到点收工：done < total 就是「没验完」，不假装全过。
function verify(opts) {
  opts = opts || {};
  const overall = Math.min(Math.max(Number(opts.overallMs) || 20 * 60 * 1000, 60000), 60 * 60 * 1000);
  reloadFeatures();
  const jobs = [];
  FEATURES.forEach((f) => (f.actions || []).forEach((a) => jobs.push({ f: f, a: a })));
  return new Promise((resolve) => {
    const rows = [];
    const deadline = Date.now() + overall;
    let next = 0, live = 0, settled = false;
    let hardTimer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      // 到点收工：在跑的子进程一次杀干净（不能留着孙子进程继续烧 CPU / 内存）
      for (const cp of VERIFY_LIVE_CPS) { try { killTree(cp); } catch (e) { /* 可静默：进程已经退出，再报 taskkill 失败只会刷屏 */ } }
      VERIFY_LIVE_CPS.clear();
      resolve({ ok: true, at: Date.now(), total: jobs.length, done: rows.length, rows: rows });
    };
    // 硬兜底（2026-12-03）：pump 的 deadline 只在"有任务收尾"时检查，万一两条 in-flight 都不收尾，
    // 总预算形同虚设（实测挂 18 分钟 / 3GB / 1 核满载）。这里用独立定时器强制 finish。
    hardTimer = setTimeout(() => {
      if (settled) return;
      rows.push({ feature: '(overall)', name: '总预算', action: 'budget', label: '体检总预算', state: 'timeout', missing: [], note: '到点收工：还有 ' + Math.max(0, jobs.length - rows.length) + ' 条没验完' });
      finish();
    }, overall + 15000);
    const pump = () => {
      if (settled) return;
      if (rows.length >= jobs.length || Date.now() > deadline) { finish(); return; }
      while (live < 2 && next < jobs.length) {
        const job = jobs[next]; next += 1; live += 1;
        verifyOne(job).then((row) => {
          if (settled) return;
          rows.push(row); live -= 1;
          if (typeof opts.onProgress === 'function') { try { opts.onProgress(rows.length, jobs.length); } catch (e) { /* 进度只是提示，不能挡住体检 */ } }
          pump();
        })
          .catch((e) => {
            if (settled) return;
            rows.push({ feature: job.f.id, action: job.a.id, state: 'exception', note: String((e && e.message) || e) });
            live -= 1; pump();
          });
      }
    };
    pump();
  });
}

module.exports = { list, run, status, kill, audit, verify, configGet, configSet, unregistered, CFG_FILE, POLICY_FILE };

// 命令行自测：node 12-源码照搬\外壳\feature-console.js [--json] [--audit 90]
if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv.indexOf('--audit') >= 0) {
    const i = argv.indexOf('--audit');
    const a = audit(argv[i + 1] || 90);
    console.log('功能台审计 · ' + a.days + ' 天窗口：' + a.used + ' / ' + a.total + ' 项用过，' + a.stale.length + ' 项没动');
    a.stale.forEach((r) => console.log('  · [' + r.freq + '] ' + r.name + '（' + (r.at ? r.age + ' 天前' : '从未点过') + '）'));
    process.exit(0);
  } else if (argv.indexOf('--verify') >= 0) {
    let lastTick = 0;
    verify({
      // 每 5 条往 stderr 报一次进度：原来全程无输出，被当成卡死（stdout 留给 --json）
      onProgress: (done, total) => {
        if (done - lastTick < 5 && done !== total) return;
        lastTick = done;
        try { process.stderr.write('体检进度 ' + done + '/' + total + '\n'); } catch (e) { /* 没有 stderr 就算了 */ }
      },
    }).then((v) => {
      const clean = ['run-ok', 'static-ok', 'needs-input', 'needs-engine', 'skipped-heavy'];
      const bad = v.rows.filter((r) => clean.indexOf(r.state) < 0);
      const cnt = {};
      v.rows.forEach((r) => { cnt[r.state] = (cnt[r.state] || 0) + 1; });
      if (process.argv.includes('--json')) console.log(JSON.stringify(v, null, 1));
      else {
        console.log('功能台体检 · ' + v.done + '/' + v.total + ' 条动作：' + Object.keys(cnt).sort().map((k) => k + ' ' + cnt[k]).join(' / '));
        v.rows.forEach((r) => {
          const mark = clean.indexOf(r.state) < 0 ? '✗' : (r.state === 'run-ok' ? '✓' : '·');
          console.log('  ' + mark + ' [' + r.feature + '.' + r.action + '] ' + r.label + ' — ' + r.state + (r.note ? '：' + r.note : ''));
        });
      }
      process.exit(bad.length ? 1 : 0);
    });
  } else {
  const o = list();
  if (process.argv.includes('--json')) console.log(JSON.stringify(o, null, 1));
  else {
    console.log('功能台 · ' + o.stats.features + ' 个功能 / ' + o.stats.actions + ' 个动作 / ' + o.stats.groups + ' 组');
    console.log('配置位 · 可改 ' + o.cfgStats.plugin + ' / 机器层 ' + o.cfgStats.machine + ' / 在别处 ' + o.cfgStats.external + ' / 无配置 ' + o.cfgStats.none);
    o.groups.forEach((g) => {
      console.log('[' + g.title + '] ' + g.features.length + ' 项');
      g.features.forEach((f) => console.log('  ' + (f.ok ? '✓' : '✗') + ' [' + f.freq + '] ' + f.name + ' — ' + f.actions.map((a) => a.label).join(' / ')));
    });
  }
  }
}
