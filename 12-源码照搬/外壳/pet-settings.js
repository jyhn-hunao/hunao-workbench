// pet-settings.js —— 桌宠层的机器可读参数（2026-11-13）
//
// 干什么：给「胡闹的大肥鱼」场景的 petset 面板和 工具\pet.mjs 提供同一份配置的读写，
//   并负责「一句话 → 派给哪个场景会话」的路由打分 + 派发日志。
//
// 分工（别把东西塞错地方）：
//   · 人格正文（我是谁 / 语气 / 边界）在 场景记忆\胡闹的大肥鱼\场景私有记忆.md，⛔ 不进这里
//   · 通道凭据 / token 在 %USERPROFILE%\.dsh\qq-bridge.config.json，⛔ 不进这里
//   · 会话 id 在 外壳\scenarios\pet.json（换会话脚本回写），这里只显示不存
//
// 落点：外壳\data\pet\设置.json（本机，整个 外壳/data/ 已 gitignore）；
//   默认值在 外壳\pet\settings.default.json（入库，可当模板/换机器重建用）。
'use strict';

const fs = require('fs');
const path = require('path');
// 端口默认值只在 工具\machine-config.mjs 的 DEFAULT_PORTS（2026-12-07 收敛）。
const machineCfg = require('../工具/machine-config.mjs');

const SHELL = __dirname;
const ROOT = path.resolve(SHELL, '..');
const DEFAULT_FILE = path.join(SHELL, 'pet', 'settings.default.json');
const DATA_FILE = path.join(process.env.DSH_SHELL_DATA || path.join(SHELL, 'data'), 'pet', '设置.json');
const DSH_HOME = process.env.DSH_CUSTOMER_HOME || path.join(ROOT, '引擎数据', '.dsh');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}

// 1. 读：默认值打底，运行值覆盖（键缺了就沿用默认，别把面板读成空白）
function getSettings() {
  const def = readJson(DEFAULT_FILE) || {};
  const cur = readJson(DATA_FILE) || {};
  const s = merge(def, cur);
  // 1.1 身体端口 0 / 缺省 = 用机器默认口：默认值只在 工具\machine-config.mjs，这里回填成真实端口，
  //     面板与 工具\pet.mjs 读到的始终是能用的数（写盘仍是用户填的那个值）。
  if (s && s.body && !Number(s.body.port)) s.body.port = machineCfg.port('pet');
  return s;
}

function merge(a, b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return b === undefined ? a : b;
  const out = Array.isArray(a) ? a.slice() : Object.assign({}, a || {});
  for (const k of Object.keys(b)) out[k] = merge(out[k], b[k]);
  return out;
}

// 2. 写：只接受认识的结构，原子落盘（先写 .tmp 再改名，避免写一半被面板读到半截 JSON）
const ALLOWED = ['persona', 'body', 'socialEcho', 'tools', 'routes', 'approval', 'channels', 'memory', 'quiet', 'speak', 'log'];
function setSettings(patch) {
  const cur = getSettings();
  const clean = {};
  for (const k of ALLOWED) if (patch && patch[k] !== undefined) clean[k] = patch[k];
  if (!Object.keys(clean).length) return { ok: false, error: '没有可写的字段（只认 ' + ALLOWED.join(' / ') + '）' };
  const next = merge(cur, clean);
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  // 1.1 留上一版（2026-12-03）：人格卡是整卡覆盖，没有回滚就只能认命。
  //     每次保存前把现值复制成 .bak；复制失败不阻塞保存（只是少了后悔药，日志里能看出来）。
  try {
    if (fs.existsSync(DATA_FILE)) fs.copyFileSync(DATA_FILE, DATA_FILE + '.bak');
  } catch (e) { console.warn('[pet-settings] 上一版备份没写成：' + (e && e.message)); }
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, DATA_FILE);
  return { ok: true, settings: next, file: DATA_FILE };
}

// 2.1 恢复上一版：把 .bak 换回来，换之前先把「现在这版」留成 .prev，
//     并把 .prev 放回 .bak —— 再点一次就能换回来（连点两次可来回切）。
function restoreBackup() {
  const bak = DATA_FILE + '.bak';
  if (!fs.existsSync(bak)) return { ok: false, error: '还没有上一版：保存过一次之后才会生成' };
  let parsed = null;
  try { parsed = JSON.parse(fs.readFileSync(bak, 'utf8')); } catch (e) { return { ok: false, error: '上一版读不出来：' + (e && e.message) }; }
  if (!parsed || typeof parsed !== 'object') return { ok: false, error: '上一版不是对象，没敢用' };
  let prevOk = false;
  try { if (fs.existsSync(DATA_FILE)) { fs.copyFileSync(DATA_FILE, DATA_FILE + '.prev'); prevOk = true; } } catch (e) { console.warn('[pet-settings] 回滚前备份没写成：' + (e && e.message)); }
  fs.copyFileSync(bak, DATA_FILE);
  // 换完把「刚被换下去的那版」放回 .bak：再点一次就是换回来（不然连点两次还是同一版）
  if (prevOk) { try { fs.copyFileSync(DATA_FILE + '.prev', bak); } catch (e) { console.warn('[pet-settings] 回滚后 .bak 没换回：' + (e && e.message)); } }
  return { ok: true, settings: getSettings(), file: DATA_FILE };
}

// 3. 路由：一句话 → 场景会话
//    打分口径：命中关键词个数多的优先；同分取 routes 里靠前的（配置顺序 = 人的偏好顺序）。
//    routes 全没命中时，用 外壳\scene-capability.js 的 KEYWORDS 兜底（与 dispatch.mjs --词 / 能力弹窗 同一套）
//    —— 否则新场景、新词只写在能力表里，桌宠这边又会「认不出该派给谁」（2026-11-25 用户问到这点）。
//    认不出就返回 null + 候选（⛔ 不按目录名猜，让调用方列候选问人）。
let _abil = null;
function abilSvc() {
  if (_abil) return _abil;
  try { _abil = require('./scene-capability.js')({}); } catch (e) { _abil = null; }
  return _abil;
}
function resolveRoute(text, settings) {
  const s = settings || getSettings();
  const t = String(text || '');
  const routes = s.routes || [];
  const cand = routes.map((r) => String((r.to || r.scene || '')).trim()).filter((x) => x);
  if (!t.trim()) return { hit: null, candidates: cand };
  // 代码类动作词优先于通道词：「把天气接进QQ / 给QQ通道加接口」是改造代码，归程序开发，
  // 不让单个 QQ 词把它抢去社交（2026-12-06）。
  const codeWords = ['代码', '项目', '仓库', 'bug', '需求', '提交', '重构', '部署', '端口', '变更', '接口', '接入', '改造', '脚本', '面板', '修复', '开发', '加进', '加上', '实现', '天气查询', '消息推送', '推送'];
  // 结构动作词（把…接进/加上/加进/实现…）带对象时，整句按改造类归程序开发；
  // 纯通道查询（回我了吗 / 回了没 / 消息流）仍归社交。
  const actionVerbs = ['接进', '加上', '加进', '接入', '实现', '改造', '修一下', '修了', '加上'];
  const mentionsCode = codeWords.some((w) => t.includes(w))
    || (actionVerbs.some((w) => t.includes(w)) && !/(回我了吗|回了没|回了吗|消息流|档案|状态|回评|私信|回私信)/.test(t));
  let best = null;
  for (const r of routes) {
    const kws = (r.keywords || []).filter((k) => k && t.includes(k));
    if (!kws.length) continue;
    if (!best || kws.length > best.n) best = { n: kws.length, route: r, matched: kws };
  }
  if (best) {
    if (mentionsCode && best.route.scene !== '程序开发') {
      // 命中了 routes 但原话是代码动作：改归程序开发工位，不自作主张派会话
      const svc2 = abilSvc();
      const cd = svc2 && svc2.list ? svc2.list('code-dev') : null;
      if (cd) return { hit: { to: String(cd.session || ''), level: 'self', matched: best.matched, from: 'routes+code', scene: cd.name, sceneId: 'code-dev' }, candidates: cand };
      // 能力表读不到程序开发会话：不静默落社交，返回 null 让上层列候选问人
      return { hit: null, candidates: cand };
    }
    const to = String(best.route.to || '').trim();
    // to 留空 = 这活归 routes 里写的那个工位 ⇒ 不派，本会话切过去做（一个 agent 多工位）
    if (!to) {
      return {
        hit: { to: '', level: 'self', matched: best.matched, from: 'routes', scene: best.route.scene || '本场景' },
        candidates: cand
      };
    }
    return {
      hit: { to, level: best.route.level || 'confirm', matched: best.matched, from: 'routes' },
      candidates: cand
    };
  }
  try {
    const svc = abilSvc();
    const r = svc && svc.find(t);
    if (r && r.scene) {
      const sess = String(r.scene.session || '');
      // 2026-12-06：代码 / 需求 / 项目 / 接口改造这一类，默认归程序开发工位；它和人格共用主会话，
      // 也标成「切到该工位做」，不再回落 read/self 让人格会话误以为自己没权限干活。
      // 通道类原话（QQ / 微信 / 飞书…）只走社交，不在这里抢。
      const isCode = r.scene.id === 'code-dev';
      const codeWords = ['代码', '项目', '仓库', 'bug', '需求', '提交', '重构', '部署', '端口', '变更', '接口', '接入', '改造', '脚本', '面板', '修复', '开发'];
      const mentionsCode = codeWords.some((w) => t.includes(w))
    || (actionVerbs.some((w) => t.includes(w)) && !/(回我了吗|回了没|回了吗|消息流|档案|状态|回评|私信|回私信)/.test(t));
      const resolve = (isCode || mentionsCode) ? svc.list('code-dev') : null;
      if ((isCode || mentionsCode) && resolve) {
        const cdSess = String(resolve.session || '');
        return {
          hit: cdSess
            ? { to: cdSess, level: 'self', matched: r.matched, from: 'abil', scene: resolve.name, sceneId: 'code-dev' }
            : { to: '', level: 'self', matched: r.matched, from: 'abil', scene: resolve.name, sceneId: 'code-dev' },
          candidates: cand
        };
      }
      return {
        // 没绑会话的场景（社交 / 工作台控制台）：这活归它，但不用派 —— 人格自己就能做
        hit: sess
          ? { to: sess, level: isCode ? 'self' : 'read', matched: r.matched, from: 'abil', scene: r.scene.name, sceneId: r.scene.id }
          : { to: '', level: 'self', matched: r.matched, from: 'abil', scene: r.scene.name, sceneId: r.scene.id },
        candidates: cand
      };
    }
  } catch (e) { /* 能力模块不在：保持旧口径 */ }
  return { hit: null, candidates: cand };
}

// 4. 派发日志：一行一次，落在人格场景记忆里（面板「最近派发」也从这里读）
//    路径读设置里的 log.dispatchLog（相对 DSH_HOME），不写死 —— 否则改了设置也不生效
function logPath(settings) {
  let rel = '';
  try { rel = String(((settings || getSettings()).log || {}).dispatchLog || ''); } catch (e) { rel = ''; }
  if (!rel) rel = path.join('场景记忆', '胡闹的大肥鱼', '派发日志.md');
  return path.isAbsolute(rel) ? rel : path.join(DSH_HOME, rel);
}
function ensureLog() {
  const f = logPath();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (!fs.existsSync(f)) {
    fs.writeFileSync(f, '# 派发日志\n\n> 一行一次：时间 · 命令原话 · 派给谁 · 动作级别 · 结果 · 耗时。只追加。\n\n', 'utf8');
  }
  return f;
}
function logDispatch(entry) {
  const f = ensureLog();
  const e = entry || {};
  const line = '- ' + (e.at || new Date().toISOString())
    + ' · 原话「' + String(e.text || '').replace(/\n/g, ' ') + '」'
    + ' · 派给「' + (e.to || '—') + '」'
    + ' · ' + (e.level || '—')
    + ' · ' + (e.ok ? '✓ ' + String(e.summary || '完成') : '✗ ' + String(e.summary || '失败'))
    + ' · 耗时 ' + (e.ms == null ? '—' : Math.round(e.ms) + 'ms')
    + ' · 单号 ' + (e.ticket || '—') + '\n';
  fs.appendFileSync(f, line, 'utf8');
  return f;
}
function tailLog(n) {
  const f = ensureLog();
  const rows = fs.readFileSync(f, 'utf8').split('\n').filter((x) => x.startsWith('- '));
  return rows.slice(-(Number(n) || 10));
}

// 5. 会话 id 与桥接配置（面板只展示/同步用，不把它存进设置.json）
// 人格卡现状：设置弹窗要能一眼看到「她是谁 / 记了多少」，而不是让人去翻目录（2026-11-13）
function personaStats() {
  let st = {};
  try { st = getSettings() || {}; } catch (e) { st = {}; }
  const name = String((st.persona && st.persona.name) || '胡闹的大肥鱼');
  const dir = path.join(DSH_HOME, '场景记忆', name);
  const countMd = (sub) => {
    const base = path.join(dir, sub);
    if (!fs.existsSync(base)) return 0;
    let n = 0;
    const walk = (d) => {
      let ents = [];
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
      for (const e of ents) {
        if (e.name.startsWith('_') || e.name === '归档' || e.name === '回收站') continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.md')) n++;
      }
    };
    walk(base);
    return n;
  };
  const bytes = (f) => { try { return fs.statSync(f).size; } catch (e) { return 0; } };
  let todo = 0;
  try {
    const t = fs.readFileSync(path.join(dir, '_待办.md'), 'utf8');
    todo = (t.match(/^\s*- \[ \]/gm) || []).length;
  } catch (e) { todo = 0; }
  return {
    name,
    dir,
    exists: fs.existsSync(dir),
    记忆: countMd('记忆'),
    对话: countMd('对话'),
    决策: countMd('决策'),
    坑: countMd('坑'),
    待办: todo,
    私忆字节: bytes(path.join(dir, '场景私有记忆.md')),
    近期字节: bytes(path.join(dir, '_近期.md')),
  };
}
function petSession() {
  const j = readJson(path.join(SHELL, 'scenarios', 'pet.json')) || {};
  const p = (j.panels || []).filter((x) => x && x.id === 'pet-ai')[0] || {};
  return { sessionId: String(p.sessionId || ''), sessionTitle: String(p.sessionTitle || '') };
}

// 5.5 可派活的场景清单：给设置弹窗的「派给谁」下拉用，免去手写会话标题（2026-11-13）
//     只收有 sessionTitle 的 AI 面板；人格自己那条排除掉（自己派给自己没意义）。
function listScenes() {
  const dir = path.join(SHELL, 'scenarios');
  const out = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('_')); } catch (e) { return out; }
  for (const f of files) {
    const j = readJson(path.join(dir, f));
    if (!j || !Array.isArray(j.panels)) continue;
    for (const p of j.panels) {
      if (!p || !p.sessionTitle) continue;
      if (String(j.id) === 'pet') continue;
      if (String(p.type) === 'chan') continue;          // 通道卡片不是人，别出现在下拉里
      out.push({ scene: String(j.name || j.id || f), panelId: String(p.id || ''), title: String(p.sessionTitle) });
    }
  }
  const seen = {};
  return out.filter((x) => (seen[x.title] ? false : (seen[x.title] = true)));
}

// 6. 审批策略：一处判定，所有入口（pet.mjs 派 / 未来面板按钮 / 定时任务）都调它，别各写一份
//    输入：text 原话、rv 路由命中 {to, level}、settings
//    输出：{ level: read|confirm|never, reason, confirm: 需不需要人点头 }
//    规则（顺序即优先级）：
//      a) 通道来的一律降一级（QQ/飞书 前缀）——防止「那头的我」指使她改仓库/对外发消息
//      b) 路由自带的 never 最高
//      c) 全局 approval.read !== auto 时，连 read 级也要确认
const CHANNEL_PREFIX = [/^（QQ/, /^（飞书/, /^\[QQ/, /^\[飞书/];
function channelOf(text) {
  const t = String(text || '');
  for (const re of CHANNEL_PREFIX) if (re.test(t)) return 'im';
  return '';
}

const ACTION_LABEL = { read: '只看资料', write_mem: '记下事情', write_code: '改代码 / 仓库', outbound: '对外发消息' };

// 6.1 动作类型：路由条目可写 action；没写就按「去哪个场景」推
//      记忆场景 = 写记忆；开发 / 本机 / 命令 = 改代码；其余 = 只读
//      outbound 不靠场景名猜（B站 是查视频不是对外发），要对外就显式写 action: "outbound"
//      为什么要有：设置弹窗的 approval 四类一直有值没人读，等于四格里只有一格生效（2026-11-18 实测）
function actionOfRoute(rv) {
  if (rv && rv.action) return String(rv.action);
  const to = String((rv && rv.to) || '');
  if (/记忆/.test(to)) return 'write_mem';
  if (/程序开发|本地电脑|命令/.test(to)) return 'write_code';
  return 'read';
}

// 6.2 审批值归一：面板存 read / confirm / never，默认文件写 auto / ask / never —— 两套都认
//      原来只认 auto，面板存进来的 read 被当成「要问」，连只读派发都进待批准队列（2026-11-18 修）
function approvalAsk(v, dft) {
  const x = String(v == null ? dft : v).toLowerCase();
  if (x === 'never' || x === 'deny' || x === '禁止') return 'never';
  if (x === 'confirm' || x === 'ask' || x === '先问我') return 'ask';
  return 'auto';
}

// 6.3 审批策略：一处判定，所有入口（pet.mjs 派 / 未来面板按钮 / 定时任务）都调它，别各写一份
//    输入：text 原话、rv 路由命中 {to, level, action?}、settings
//    输出：{ level: read|confirm|never, confirm, reason, action }
//    规则（顺序即优先级）：
//      a) 通道来的一律降一级（QQ/飞书 前缀）——防止「那头的我」指使她改仓库/对外发消息
//      b) 动作类型对应的 approval（read / write_mem / write_code / outbound）为 never ⇒ 直接禁
//      c) 该动作要求先问（ask / confirm）⇒ 只读级也要升到 confirm
//      d) 路由自带的 never 最高
function dispatchPolicy(text, rv, settings) {
  const s = settings || getSettings();
  const ap = s.approval || {};
  const rank = { read: 0, confirm: 1, never: 2 };
  let level = rank[(rv && rv.level) || 'confirm'];
  if (level == null) level = 1;
  const reasons = [];
  const action = actionOfRoute(rv);
  const label = ACTION_LABEL[action] || action;

  if (channelOf(text)) {
    level = Math.min(2, level + 1);
    reasons.push('来自外部通道的指令，权限降一级');
  }
  const cls = approvalAsk(ap[action], 'auto');
  if (cls === 'never') {
    return { level: 'never', confirm: false, reason: reasons.concat('设置里「' + label + '」是禁止').join('；'), action };
  }
  if (cls === 'ask' && level === 0) {
    level = 1;
    reasons.push('设置里「' + label + '」要求先问');
  }
  if (level >= 2) return { level: 'never', confirm: false, reason: reasons.concat('该场景被设为禁止').join('；'), action };
  return { level: level === 1 ? 'confirm' : 'read', confirm: level === 1, reason: reasons.join('；') || '按路由级别执行', action };
}

// 7. 主动闸门：档位 + 免打扰 + 每小时上限（计数落盘，跨进程有效）
//    quietOnly=true 只查免打扰：定时任务是用户显式配置的，不该被「少吭声」或主动次数上限挡住；
//    但半夜补跑仍然尊重免打扰，壳会在静默时段先不派、时段结束后再补（2026-11-24）。
const PROACTIVE_STATE = path.join(process.env.DSH_SHELL_DATA || path.join(SHELL, 'data'), 'pet', '主动记录.json');
function proactiveGate(settings, opts) {
  const s = settings || getSettings();
  const o = opts || {};
  // o.now 传坏（如 '2026-11-13T10:0:00'，分钟不是两位）会得到 Invalid Date：
  //   hourKey 变 NaN、record 时 now.toISOString() 直接抛 RangeError，整个闸门炸掉。
  //   退回当前时间——宁可「按现在算」，也不要抛错。
  const nowIn = o.now ? new Date(o.now) : new Date();
  const now = isNaN(nowIn.getTime()) ? new Date() : nowIn;
  const p = String((s.persona || {}).proactive || 'low');
  if (!o.quietOnly && p === 'low') return { ok: false, reason: '档位是「少吭声」（只答不说）' };
  const q = s.quiet || {};
  const toMin = (x) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(x || '')); return m ? (+m[1]) * 60 + (+m[2]) : null; };
  const hh = now.getHours() * 60 + now.getMinutes();
  const a = toMin(q.from), b = toMin(q.to);
  if (a != null && b != null) {
    const inside = a <= b ? (hh >= a && hh < b) : (hh >= a || hh < b);
    if (inside) return { ok: false, reason: '免打扰时段（' + q.from + '–' + q.to + '）' };
  }
  if (o.quietOnly) return { ok: true, reason: '定时任务：已过免打扰时段' };
  // 关系权重（2026-11-27）：主动开口是「她愿不愿意先找你」，于是按主人档折算额度。
  // 只压低上限、不放宽：人格档位与免打扰判定在上面已经先生效。
  let relStage = '';
  let relFactor = 1;
  try {
    const social = o.relation === false ? null : require('./social-state');
    if (social && typeof social.readRelations === 'function') {
      const rel = social.readRelations();
      const owner = typeof social.ownerProfileOf === 'function' ? social.ownerProfileOf(rel, rel.config, now.getTime()) : null;
      if (owner && typeof social.stageOf === 'function' && typeof social.relationPlan === 'function') {
        const stx = social.stageOf(owner, rel.config, now.getTime());
        relStage = stx.key;
        relFactor = 0.2 + 0.8 * Math.max(0, Number(social.relationPlan(stx.key).initiative) || 0);
      }
    }
  } catch (e) { relStage = ''; relFactor = 1; }
  const baseCap = Number(q.proactiveMaxPerHour == null ? 2 : q.proactiveMaxPerHour);
  const cap = baseCap > 0 ? Math.max(0, Math.round(baseCap * relFactor)) : 0;
  const stateFile = o.stateFile || PROACTIVE_STATE;
  const st = readJson(stateFile) || {};
  const hourKey = now.getFullYear() + '-' + String(now.getMonth() + 1) + '-' + now.getDate() + 'T' + now.getHours();
  const used = Number((st.hours || {})[hourKey] || 0);
  if (cap <= 0) return { ok: false, reason: '这段关系还不到主动找你的时候（' + (relStage || '生人') + '）', used, cap, baseCap, relStage, relFactor };
  if (used >= cap) return { ok: false, reason: '这一小时已主动 ' + used + '/' + cap + ' 次', used, cap, baseCap, relStage, relFactor };
  // record=true 才记账（查询不该消耗额度）
  if (o.record) {
    const hours = st.hours || {};
    hours[hourKey] = used + 1;
    const keys = Object.keys(hours).sort().slice(-48);      // 只留最近 48 个小时桶，文件不会越长越大
    const keep = {};
    for (const k of keys) keep[k] = hours[k];
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ hours: keep, last: now.toISOString() }, null, 2), 'utf8');
  }
  return { ok: true, reason: '可以主动开口（本小时 ' + (o.record ? used + 1 : used) + '/' + cap + '）', used: o.record ? used + 1 : used, cap, baseCap, relStage, relFactor };
}

module.exports = {
  DEFAULT_FILE, DATA_FILE, DSH_HOME, ACTION_LABEL,
  getSettings, setSettings, restoreBackup, resolveRoute,
  logPath, logDispatch, tailLog,
  petSession, listScenes, personaStats,
  channelOf, actionOfRoute, approvalAsk, dispatchPolicy, proactiveGate
};
