// 桌宠对话（2026-11-27）
//
// 干什么：桌面身体右键「对话」弹出的输入框，按回车后把这句话投进**人格主会话**，
//   等这一轮 turn/end，再把她的回复推回桌面气泡。输入框是 dsh-pet 自带的 DOM 弹窗，
//   不另开窗口；工作台只提供 /pet/chat 这个本地桥。
//
// 为什么不用 dsh-pet 原生 /chat：独立模式的 AI 是第二套大脑（未配置、也没有人格与记忆）。
//   这里只借它的输入框与气泡，生成仍归人格主会话。
//
// 边界：
//   · 只收文字；图片附件明确回「先不支持」，不静默丢。
//   · 一次只投一句（busy 锁），避免两句话抢同一轮。
//   · 投递失败必须回 502 给输入框显示原因，不静默；回复为空/超时只记日志，不伪造。
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const SHELL = __dirname;
const ROOT = path.dirname(SHELL);
const SCENARIOS_DIR = path.join(SHELL, 'scenarios');
const PET_SCENE = path.join(SCENARIOS_DIR, 'pet.json');
const LIB_FILE = path.join(ROOT, '工具', 'dispatch-common.mjs');
const POLL_MS = 500;
const DEFAULT_TIMEOUT_MS = 118000;
const MAX_TEXT = 8000;

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

// 1. 主会话只认 pet.json 的 pet-ai 面板；读不到就硬失败，不拿别的场景顶替
function resolveSessionId() {
  const j = readJson(PET_SCENE);
  const panels = (j && Array.isArray(j.panels)) ? j.panels : [];
  const p = panels.find(function (x) { return x && x.id === 'pet-ai'; }) ||
    panels.find(function (x) { return x && x.type === 'harness' && x.sessionId; });
  const sid = String((p && p.sessionId) || '').trim();
  if (!sid) throw new Error('pet.json 里没有 pet-ai 的 sessionId');
  return sid;
}

// 2. 等本轮回复：只认 turn/end 且 turn > 投递前的最后一轮，避免把上一轮当成新回复
async function waitReply(lib, sessionId, before, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let file = lib.transcriptOf(sessionId);
  let lastSize = -1;
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    if (!file) file = lib.transcriptOf(sessionId);
    if (!file) continue;
    let st = null;
    try { st = fs.statSync(file); } catch (e) { continue; }
    if (st.size === lastSize) continue;
    lastSize = st.size;
    const events = lib.readEvents(file);
    if (!events) continue;
    const ends = events.filter(function (e) {
      return e && e.type === 'turn/end' && Number(e.data && e.data.turn) > before;
    });
    if (!ends.length) continue;
    const turn = Number(ends[ends.length - 1].data.turn);
    return { turn: turn, text: String(lib.finalTextOf(events, turn) || '').trim(), timeout: false };
  }
  return { turn: 0, text: '', timeout: true };
}

function create(opts) {
  const o = opts || {};
  const log = typeof o.log === 'function' ? o.log : function () {};
  const onReply = typeof o.onReply === 'function' ? o.onReply : function () {};
  const timeoutMs = Number(o.timeoutMs) || DEFAULT_TIMEOUT_MS;
  let libPromise = null;
  let busy = false;

  async function lib() {
    if (libPromise) return libPromise;
    if (o.base) process.env.DSH_WEB_URL = o.base;
    if (o.dshHome) process.env.DSH_HOME = o.dshHome;
    libPromise = import(pathToFileURL(LIB_FILE).href);
    return libPromise;
  }

  // 3. 投一句：只等引擎「收下」，回复在后台等；收下失败直接抛给 HTTP 层
  async function ask(text) {
    const t = String(text || '').trim().slice(0, MAX_TEXT);
    if (!t) return { ok: false, reason: 'empty', message: '先写一句再发' };
    if (busy) return { ok: false, reason: 'busy', message: '上一句还在想，等它说完再说' };
    busy = true;
    let sessionId = '';
    try {
      const L = await lib();
      sessionId = o.sessionId || resolveSessionId();
      const file = L.transcriptOf(sessionId);
      let before = 0;
      if (file) {
        const ev = L.readEvents(file);
        if (ev) before = Number((L.turnStats(ev) || {}).lastTurn) || 0;
      }
      // 每轮带一行本体状态：AI 不用猜「身体开没开」，也不用截图验证。
      let bodyLine = '';
      try {
        if (typeof o.bodyStatus === 'function') {
          const bs = await o.bodyStatus();
          if (bs && bs.line) bodyLine = String(bs.line) + '\n';
        }
      } catch (e) {
        log('[pet-chat] 读身体状态失败：' + ((e && e.message) || e));
      }
      await L.promptSession(sessionId, bodyLine + t, await L.getCookie());
      log('[pet-chat] 已投递 ' + t.length + ' 字 → ' + sessionId + '（上一轮 ' + before + '）');
      // 后台等：输入框已经可以关，回复走桌面气泡
      waitReply(L, sessionId, before, timeoutMs).then(function (r) {
        if (r.text) {
          onReply({ ok: true, text: r.text, sessionId: sessionId, turn: r.turn });
          log('[pet-chat] 回复 ' + r.text.length + ' 字（turn ' + r.turn + '）');
        } else {
          log('[pet-chat] 这一轮没有正文' + (r.timeout ? '（超时）' : ''));
          onReply({ ok: false, reason: r.timeout ? 'timeout' : 'empty', sessionId: sessionId });
        }
      }).catch(function (e) {
        log('[pet-chat] 等回复失败：' + ((e && e.message) || e));
      }).finally(function () { busy = false; });
      return { ok: true, sessionId: sessionId };
    } catch (e) {
      busy = false;
      log('[pet-chat] 投递失败：' + ((e && e.message) || e));
      throw e;
    }
  }

  return { ask: ask, busy: function () { return busy; }, sessionId: resolveSessionId };
}

module.exports = { create: create, resolveSessionId: resolveSessionId };

// 4. HTTP 入口本体放在 main.js 的 webAiServer 里（127.0.0.1 专用），本模块只管投递与等回复。
