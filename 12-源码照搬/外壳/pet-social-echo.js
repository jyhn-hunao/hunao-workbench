// pet-social-echo.js（2026-11-27）—— 把社交通道新消息回显到桌面身体气泡
//
// 定位：只做「看得见」，不做第二套聊天。通道消息已经由 QQ / 微信 / 飞书插件写进 DSH
// transcript；这里用 外壳\social.js 的只读聚合层轮询增量，把「谁 · 哪条通道 · 说了什么」
// 交给 pet-body.js 的 say() 弹一个气泡。不生成回复、不发送、不改 transcript。
//
// 边界：
//   · 只回显 role=them（对面进来的）和她发出去的 role=her（outgoing=true 才开）。
//     她发出去的消息只能证明「已交付通道」，不代表通道确认发送成功；气泡前缀「她 →」区分。
//   · 私聊默认回显；群聊默认跳过，开了 groups 也只回显带 @ 的消息，避免群聊刷屏。
//   · 免打扰时段 / 频率上限 / 去重都在这里；气泡不念 TTS（speak:false），
//     通道语音归 外壳\sound.js，身体再念一遍就是双嗓子。
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const socialSvc = require('./social');

const DEFAULTS = {
  enabled: true,
  channels: ['qq', 'wechat', 'feishu'],
  groups: false,
  outgoing: false,
  maxPerMinute: 6,
  minIntervalMs: 3000,
  maxChars: 120,
  quiet: true,
  pollMs: 2500,
};

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}

function createService(opts) {
  const o = opts || {};
  const dshHome = String(o.dshHome || process.env.DSH_HOME || '');
  const log = typeof o.log === 'function' ? o.log : function () {};
  const getSettings = typeof o.getSettings === 'function' ? o.getSettings : function () { return {}; };
  const say = typeof o.say === 'function' ? o.say : null;
  const quietCheck = typeof o.quietCheck === 'function' ? o.quietCheck : null;
  const stateFile = String(o.stateFile || path.join(process.env.DSH_SHELL_DATA || path.join(__dirname, 'data'), '桌宠社交回声.json'));
  const social = socialSvc.createService({ dshHome });

  let timer = null;
  let running = false;
  let cursor = 0;
  let started = false;
  let lastError = '';
  let lastEvent = null;
  let said = [];
  const seen = new Set();

  function cfg() {
    const s = getSettings() || {};
    return Object.assign({}, DEFAULTS, s.socialEcho || {});
  }

  function loadState() {
    const j = readJson(stateFile);
    if (j && Number(j.lastAt) > 0) return Number(j.lastAt);
    return 0;
  }

  function saveState() {
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = stateFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ lastAt: cursor, at: Date.now() }, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, stateFile);
    } catch (e) { log('[pet-social] 存游标失败：' + ((e && e.message) || e)); }
  }

  function hashOf(m) {
    return crypto.createHash('sha1')
      .update(String(m.sessionId || '') + '|' + String(m.at || 0) + '|' + String(m.role || '') + '|' + String(m.text || ''))
      .digest('hex').slice(0, 16);
  }

  function pushSeen(id) {
    seen.add(id);
    if (seen.size > 300) {
      const first = seen.values().next().value;
      seen.delete(first);
    }
  }

  function channelLabel(m) {
    if (m.channelLabel) return String(m.channelLabel);
    if (m.key === 'qq') return 'QQ';
    if (m.key === 'wechat') return '微信';
    if (m.key === 'feishu') return '飞书';
    return '其他';
  }

  function peerOf(m) {
    return String(m.chatTitle || m.senderName || m.title || m.chatId || '').trim();
  }

  function mentions(text) {
    return /@|＠|\[at\]|@全体成员/i.test(String(text || ''));
  }

  function eligible(m, c) {
    if (!m) return false;
    const role = String(m.role || '');
    // 进站消息默认回显；她发出去的回复要显式开 outgoing（只代表「已交付通道」，不代表通道确认发送成功）
    if (role !== 'them' && !(role === 'her' && c.outgoing)) return false;
    const key = String(m.key || m.channel || 'other');
    if (!Array.isArray(c.channels) || c.channels.indexOf(key) < 0) return false;
    if (String(m.chatType || '') === 'group') {
      if (!c.groups) return false;
      // 群聊的进站消息只回显带 @ 的；她的群回复不再要求 @，避免开了 outgoing 后一条都不出
      if (role === 'them' && !mentions(m.text)) return false;
    }
    return true;
  }

  function withinRate(c) {
    const now = Date.now();
    said = said.filter(function (t) { return now - t < 60000; });
    if (said.length >= Math.max(1, Number(c.maxPerMinute) || 6)) return false;
    if (said.length && now - said[said.length - 1] < Math.max(500, Number(c.minIntervalMs) || 3000)) return false;
    return true;
  }

  function bubbleText(m, c) {
    const max = Math.max(20, Math.min(300, Number(c.maxChars) || 120));
    let body = String(m.text || '').replace(/\s+/g, ' ').trim();
    // 通道 prompt 头很长：「（关于他：…）（时间）…（QQ 私聊…）内容」。只取最后一段正文。
    const markers = body.match(/（(?:QQ|微信|飞书)[^）]*）\s*/g);
    if (markers && markers.length) {
      const last = body.lastIndexOf(markers[markers.length - 1]);
      body = body.slice(last + markers[markers.length - 1].length).trim();
    }
    if (body.length > max) body = body.slice(0, max - 1) + '…';
    const ch = channelLabel(m);
    const peer = peerOf(m);
    const head = (String(m.role || '') === 'her' ? '她 → ' : '') + ch + (peer ? ' · ' + peer : '');
    return head + '：' + body;
  }

  async function tick() {
    if (!running) return;
    const c = cfg();
    if (!c.enabled || !say) return;
    if (quietCheck) {
      const q = quietCheck();
      if (q && q.ok === false) {
        log('[pet-social] 免打扰跳过：' + (q.reason || 'quiet'));
        return;
      }
    }
    if (!cursor) cursor = Math.max(1, Date.now() - 2000);
    let r;
    try { r = await social.flow({ allSessions: true, limit: 100, since: cursor }); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) {
      lastError = (r && (r.error || r.reason)) || 'read-failed';
      return;
    }
    lastError = '';
    let maxAt = cursor;
    for (const m of (r.messages || [])) {
      maxAt = Math.max(maxAt, Number(m.at) || 0);
      if (!eligible(m, c)) continue;
      const id = hashOf(m);
      if (seen.has(id)) continue;
      pushSeen(id);
      if (!withinRate(c)) {
        log('[pet-social] 频率上限，跳过：' + channelLabel(m) + ' · ' + peerOf(m));
        continue;
      }
      const text = bubbleText(m, c);
      if (!text) continue;
      try {
        const out = await say(text, { duration: 9000, anim: true, speak: false });
        if (out && out.ok !== false) {
          said.push(Date.now());
          lastEvent = { at: Date.now(), channel: m.key, peer: peerOf(m), text: text.slice(0, 120) };
          log('[pet-social] ' + text.slice(0, 100));
        } else {
          log('[pet-social] 气泡失败：' + ((out && (out.reason || out.error)) || 'unknown'));
        }
      } catch (e) { log('[pet-social] 气泡异常：' + ((e && e.message) || e)); }
    }
    if (maxAt > cursor) { cursor = maxAt; saveState(); }
  }

  function start() {
    if (running) return { ok: true, already: true };
    const c = cfg();
    if (!c.enabled) return { ok: false, reason: 'disabled' };
    running = true;
    const saved = loadState();
    cursor = saved ? Math.max(saved - 1000, Date.now() - 5 * 60 * 1000) : Math.max(1, Date.now() - 2000);
    started = true;
    const loop = function () {
      if (!running) return;
      tick().catch(function (e) { log('[pet-social] tick 失败：' + ((e && e.message) || e)); }).then(function () {
        if (running) timer = setTimeout(loop, Math.max(800, Math.min(10000, Number(cfg().pollMs) || 2500)));
      });
    };
    loop();
    log('[pet-social] 已启动（私聊回显' + (c.groups ? ' + 群聊 @' : '；群聊默认跳过') + '）');
    return { ok: true };
  }

  function stop() {
    running = false;
    if (timer) { clearTimeout(timer); timer = null; }
  }

  function status() {
    return {
      enabled: cfg().enabled, running: running, started: started, cursor: cursor,
      lastEvent: lastEvent, lastError: lastError, seen: seen.size, saidLastMinute: said.length,
      stateFile: stateFile,
    };
  }

  return { start: start, stop: stop, status: status, tick: tick, config: cfg };
}

module.exports = { createService, DEFAULTS };
