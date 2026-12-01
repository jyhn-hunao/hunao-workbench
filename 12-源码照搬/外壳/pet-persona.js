'use strict';

// pet-persona.js — 把工作台的人格与社交状态同步进 dsh-pet 的用户配置（2026-11-27）
//
// 边界：
//   1. 工作台是唯一人格源（外壳\data\pet\设置.json 的 persona）；dsh-pet 只当「桌面身体」，
//      它的 name / whisperPrompt 由这里注入，不反过来当第二个人格。
//   2. 关系档位 / 熟悉 / 好感 / 当前情绪来自 外壳\data\社交关系.json、社交情绪.json（social-state.js），
//      dsh-pet 没有关系字段，所以作为「内部状态」写进 whisperPrompt，供它的设置页与原生 chat 读。
//   3. dsh-pet 独有的 workStatusTexts / sleep*Texts / memes / 物理 / 字体 / 多宠等字段一律保留：
//      这里只改目标宠物的 name + whisperPrompt，其余对象原样写回。
//   4. 生成密码：直接写 main-config.jsonc 而不是 PUT /config。dsh-pet 的 save.ts 只白名单构造 pets，
//      走 HTTP 写会把 workStatusTexts / sleep*Texts 丢掉（源码已核对）。
//
// 落盘前留 main-config.jsonc.bak；写失败返回可读 error，不静默当成功。

const fs = require('fs');
const path = require('path');
const socialState = require('./social-state');
const { readJsonc } = require('./pet-process');

function str(v, fallback) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  return s || fallback || '';
}

function configPaths(opts) {
  const o = opts || {};
  const dshHome = String(o.dshHome || process.env.DSH_HOME || path.join(__dirname, '..', '引擎数据', '.dsh'));
  return {
    userFile: String(o.userFile || path.join(dshHome, 'dsh-pet', 'main-config.jsonc')),
    seedFile: String(o.seedFile || path.join(__dirname, 'pet', 'dsh-pet.默认.jsonc')),
  };
}

function readFile(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { return ''; }
}

function ensureUserConfig(files) {
  if (fs.existsSync(files.userFile)) return { ok: true, seeded: false };
  const seed = readFile(files.seedFile);
  if (!seed) return { ok: false, error: 'dsh-pet 用户配置不存在，首次运行模板也读不到：' + files.seedFile };
  try {
    fs.mkdirSync(path.dirname(files.userFile), { recursive: true });
    fs.writeFileSync(files.userFile, seed, 'utf8');
    return { ok: true, seeded: true };
  } catch (e) {
    return { ok: false, error: '播种 dsh-pet 用户配置失败：' + String((e && e.message) || e) };
  }
}

// 关系快照：人不在档案里也回落到 ownerPreferredName / ownerRole，不让 dsh-pet 显示成「陌生」
function relationSnapshot(now) {
  const at = Number(now) || Date.now();
  const empty = { owner: '', role: '', stage: '', stageKey: '', familiarity: null, affinity: null, mood: '', moodIntensity: 0, visible: false };
  try {
    const rel = socialState.readRelations();
    const cfg = (rel && rel.config) || {};
    if (cfg.enabled === false) return empty;
    const owner = socialState.ownerProfileOf(rel, cfg, at);
    const fallbackName = str(cfg.ownerPreferredName, '');
    const fallbackRole = str(cfg.ownerRole, '主人');
    const name = owner ? str(owner.preferredName, str(owner.name, fallbackName)) : fallbackName;
    const role = owner ? str(owner.role, fallbackRole) : fallbackRole;
    const stage = owner ? socialState.stageOf(owner, cfg, at) : null;
    const mood = socialState.effectiveMood(socialState.readMood(), cfg, at);
    return {
      owner: name,
      role: role,
      stage: stage ? str(stage.label, '') : '',
      stageKey: stage ? str(stage.key, '') : '',
      familiarity: stage ? Math.round(Number(stage.familiarity) || 0) : null,
      affinity: stage ? Math.round(Number(stage.affinity) || 0) : null,
      mood: mood && mood.visible ? str(mood.label, '平静') : '',
      moodIntensity: mood && mood.visible ? Number(mood.intensity) || 0 : 0,
      moodCause: mood && mood.visible ? str(mood.cause, '') : '',
      visible: !!(stage || mood),
    };
  } catch (e) {
    return empty;
  }
}

function relationBlock(snapshot) {
  if (!snapshot || (!snapshot.owner && !snapshot.stage && !snapshot.mood)) return '';
  const lines = ['【关系与情绪（工作台社交状态 · 内部，不对外报数值）】'];
  if (snapshot.owner) {
    let row = '- 主人：' + snapshot.owner + (snapshot.role ? '（' + snapshot.role + '）' : '');
    if (snapshot.stage) row += '；关系档位：' + snapshot.stage;
    if (Number.isFinite(snapshot.familiarity)) row += '；熟悉 ' + snapshot.familiarity + '/100';
    if (Number.isFinite(snapshot.affinity)) row += '，好感 ' + snapshot.affinity + '/100';
    lines.push(row + '。');
  } else if (snapshot.stage) {
    lines.push('- 关系档位：' + snapshot.stage + '。');
  }
  if (snapshot.mood) {
    lines.push('- 当前情绪：' + snapshot.mood
      + (snapshot.moodIntensity ? '（强度 ' + snapshot.moodIntensity + '/100）' : '')
      + (snapshot.moodCause ? '；起因：' + snapshot.moodCause : '') + '。');
  }
  lines.push('- 称呼与分寸按档位走；不向对方报分数、档位、关系值，也不拿这些当谈资。');
  return lines.join('\n');
}

function personaBlock(p) {
  const persona = p || {};
  const name = str(persona.name, '胡闹的大肥鱼');
  const selfName = str(persona.selfName, name);
  const lines = [
    '【工作台人格（唯一真源：外壳\\data\\pet\\设置.json 的 persona）】',
    '你是「' + name + '」，自称「' + selfName + '」。这是工作台里的同一个人，不是第二套人格；不要另起名字或改口吻。',
  ];
  const fields = [
    ['身份', persona.identity],
    ['性格', persona.personality],
    ['说话', persona.speech],
    ['遇到消息的判断顺序', persona.reactions],
    ['在意的事', persona.care],
    ['不做的事', persona.never],
    ['不要这样回', persona.counterExamples],
  ];
  for (const [label, value] of fields) {
    const text = str(value, '');
    if (text) lines.push('【' + label + '】\n' + text);
  }
  const guard = persona.styleGuard || {};
  if (guard.enabled !== false) {
    const g = [];
    if (Number(guard.maxChars) > 0) g.push('最多 ' + Number(guard.maxChars) + ' 字');
    if (Number(guard.maxSentences) > 0) g.push('最多 ' + Number(guard.maxSentences) + ' 句');
    if (Number(guard.maxQuestions) > 0) g.push('最多 ' + Number(guard.maxQuestions) + ' 个问号');
    if (Number(guard.maxExclamations) > 0) g.push('最多 ' + Number(guard.maxExclamations) + ' 个感叹号');
    if (g.length) lines.push('【回复边界】' + g.join('，') + '；超了就收短，宁可回「' + str(guard.fallback, '嗯。') + '」。');
  }
  lines.push('【桌面身体边界】你现在是工作台的桌面身体：只负责形象、动作、状态气泡与待办提醒；聊天正文、主动开口、记忆、派发都由工作台主会话决定。不要因为自己在桌面上就自行发起对话，也不要解释自己是 AI 或第二套人格。');
  return lines.join('\n');
}

function buildPrompt(settings, opts) {
  const o = opts || {};
  const p = (settings && settings.persona) || {};
  const snapshot = o.relation || relationSnapshot(o.now);
  const personaText = personaBlock(p);
  const relationText = relationBlock(snapshot);
  return {
    text: relationText ? personaText + '\n\n' + relationText : personaText,
    personaText: personaText,
    relationText: relationText,
    snapshot: snapshot,
  };
}

function writeAtomic(file, text) {
  const before = readFile(file);
  fs.writeFileSync(file + '.bak', before, 'utf8');
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    // Windows 某些文件锁/权限下 rename 覆盖会失败：退化为覆盖写，tmp 清掉，仍然不静默。
    fs.writeFileSync(file, text, 'utf8');
    try { fs.unlinkSync(tmp); } catch (e2) { console.warn('[pet-persona] 清理临时文件失败：' + String((e2 && e2.message) || e2)); }
  }
}

let lastState = {
  ok: false,
  reason: '还没同步过',
  at: 0,
  petId: '',
  file: '',
  personaName: '',
  promptChars: 0,
  relation: null,
};

/**
 * 同步一次。
 * @param {object} opts settings / petId / dshHome / userFile / seedFile / now / logger
 * @returns {{ok:boolean, changed?:boolean, error?:string, ...}}
 */
function sync(opts) {
  const o = opts || {};
  const files = configPaths(o);
  const settings = o.settings || {};
  const petId = str(o.petId, str((settings.body || {}).pet, 'main'));
  const built = buildPrompt(settings, { now: o.now });
  const base = {
    petId: petId,
    file: files.userFile,
    personaName: str((settings.persona || {}).name, '胡闹的大肥鱼'),
    promptChars: built.text.length,
    personaChars: built.personaText.length,
    relationChars: built.relationText.length,
    relation: built.snapshot,
  };

  const seed = ensureUserConfig(files);
  if (!seed.ok) {
    lastState = Object.assign({ ok: false, reason: seed.error, at: Date.now(), changed: false }, base);
    return Object.assign({}, lastState);
  }

  const cfg = readJsonc(files.userFile);
  if (!cfg || typeof cfg !== 'object') {
    lastState = Object.assign({ ok: false, reason: 'main-config.jsonc 解析失败（注释/尾逗号之外还有语法错）', at: Date.now(), changed: false }, base);
    return Object.assign({}, lastState);
  }
  const pets = Array.isArray(cfg.pets) ? cfg.pets : [];
  const target = pets.find(function (p) { return p && str(p.id, '') === petId; });
  if (!target) {
    lastState = Object.assign({ ok: false, reason: 'body.pet=' + petId + ' 不在 main-config.jsonc 的宠物里', at: Date.now(), changed: false }, base);
    return Object.assign({}, lastState);
  }

  const beforeName = str(target.name, '');
  const beforePrompt = str(target.whisperPrompt, '');
  target.name = str((settings.persona || {}).name, beforeName || petId);
  target.whisperPrompt = built.text;
  const changed = beforeName !== target.name || beforePrompt !== target.whisperPrompt;

  if (changed) {
    try {
      writeAtomic(files.userFile, JSON.stringify(cfg, null, 2) + '\n');
    } catch (e) {
      lastState = Object.assign({ ok: false, reason: '写 main-config.jsonc 失败：' + String((e && e.message) || e), at: Date.now(), changed: false }, base);
      return Object.assign({}, lastState);
    }
  }
  lastState = Object.assign({ ok: true, reason: seed.seeded ? '首次播种后已同步' : (changed ? '已同步' : '已是最新'), at: Date.now(), changed: changed }, base);
  if (typeof o.logger === 'function') o.logger('[pet-persona] ' + petId + '：' + lastState.reason + '（人格 ' + built.personaText.length + ' 字 / 关系 ' + built.relationText.length + ' 字）');
  return Object.assign({}, lastState);
}

function status() {
  return Object.assign({}, lastState);
}

module.exports = { sync, status, buildPrompt, relationSnapshot, personaBlock, configPaths };
