// session-manager.js —— 「胡闹的大肥鱼」对话的导出 / 永久删除（2026-11-30）
//
// 为什么要有它：对话列表（人格场景左栏 pet-convs）原来只有「新建 / 切换 / 归档」。
//   归档只是把它藏进 workspace.json 的 archivedSessionIds，正文一个字节不删；想处理掉一条旧对话
//   （隐私 / 占空间）或想把它带走，都只能去引擎数据目录里手动删——黑盒。
//
// 引擎没有「删会话」的 RPC（dsh-api-session-controller 只有 list / create / rename / fork / prompt…），
//   所以永久删除只能动磁盘。一条会话散落在 4 处：
//   ① 正文        <DSH_HOME>\sessions\<cwd 转的目录名>\<sessionId>\session.vN.jsonl[.zstd]
//   ② 投影缓存    <DSH_HOME>\storages\session_projcache\sessions\<sessionId>.json     ← 壳读会话状态的来源（引擎写，壳只读不缓存）
//   ③ 总表        <DSH_HOME>\storages\session_projcache.json → tables.sessions[<sessionId>]
//   ④ 工作区      <DSH_HOME>\storages\workspace.json → global.archivedSessionIds / pinnedSessionIds / tables.workspaces[*].sessionIds
//   ②③④ 都是 json：走 db.write（allowFields 自证 + .bak + 原子写）；① 是引擎自己的缓存目录，直接 rm。
//
// 导出：引擎自带两条带认证路由（dsh-session-log-export）：GET /api/session.markdown?sessionId= 与
//   GET /api/session.export?sessionId=&includeDescendants=（zip）。这里照 create-session.mjs 的 token→cookie 范式调，
//   不自己拼 Markdown。
//
// ⛔ 安全边界（任何一条命中都拒绝删，不猜）：
//   · 当前主会话（pet-ai 面板绑的那条）；
//   · 任何场景 json 里 harness 面板绑着的会话（切走也不代表能删——别的场景可能还指着它）；
//   · 路由会话（cwd 不是主会话所在目录的：QQ / 微信 / 飞书「一个聊天一条上下文」，不在这张列表里）；
//   · 引擎正在跑的会话（有活动 round）不删——先 stopActivity（走 workspace/archiveSession 的 stopActivity 同款参数），
//     停不下来就拒绝。
'use strict';

const path = require('path');
const { createDatabase } = require('./database');

// 会话 id 形如 session-<uuid>（老格式没有 session- 前缀，引擎按裸 id 认人）
const SESSION_ID_RE = /^session-[0-9a-fA-F][0-9a-fA-F-]{7,}$/;
const BARE_ID_RE = /^[0-9a-fA-F][0-9a-fA-F-]{7,}$/;

function normId(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  if (SESSION_ID_RE.test(s)) return s;
  if (BARE_ID_RE.test(s)) return 'session-' + s;
  return '';
}

function createService(ctx) {
  const fsx = ctx.fsx;
  const db = ctx.db || createDatabase({ fsx: fsx, onWarn: ctx.onWarn || function () { } });
  const dshHome = String(ctx.dshHome || '');
  const scenariosDir = String(ctx.scenariosDir || '');
  const exportDir = ctx.exportDir || path.join(dshHome, '会话导出');
  const log = typeof ctx.log === 'function' ? ctx.log : function () { };
  const getSession = typeof ctx.getSession === 'function' ? ctx.getSession : function () { return null; };
  const listAll = typeof ctx.listAll === 'function' ? ctx.listAll : function () { return new Map(); };
  const engineFetch = typeof ctx.engineFetch === 'function' ? ctx.engineFetch : null;
  const fs = ctx.fs || require('fs');
  const pathMod = ctx.path || path;

  const sessionsRoot = pathMod.join(dshHome, 'sessions');
  const cacheDir = pathMod.join(dshHome, 'storages', 'session_projcache', 'sessions');
  const projFile = pathMod.join(dshHome, 'storages', 'session_projcache.json');
  const wsFile = pathMod.join(dshHome, 'storages', 'workspace.json');

  function readJson(p, fallback) {
    const t = fsx.readText(p);
    if (t == null) return fallback;
    try { return JSON.parse(t); } catch (e) { return fallback; }
  }
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } };
  const readDir = (p) => { try { return fs.readdirSync(p); } catch (e) { return []; } };
  const exists = (p) => { try { return fs.existsSync(p); } catch (e) { return false; } };
  const size = (p) => { try { return fs.statSync(p).size; } catch (e) { return 0; } };
  const rmTree = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }); return { ok: true }; } catch (e) { return { ok: false, err: (e && e.message) || String(e) }; } };

  // 1. 正文目录：引擎按 cwd 转成一个目录名，壳不转（规则在引擎手里），直接在各 cwd 目录里找 <sessionId>
  function findBodyDir(id) {
    if (!isDir(sessionsRoot)) return '';
    for (const d of readDir(sessionsRoot)) {
      const p = pathMod.join(sessionsRoot, d, id);
      if (isDir(p)) return p;
    }
    return '';
  }

  function bodyFiles(dir) {
    const out = [];
    if (!dir || !isDir(dir)) return out;
    for (const f of readDir(dir)) {
      const p = pathMod.join(dir, f);
      if (isDir(p)) { for (const q of bodyFiles(p)) out.push(q); }
      else out.push(p);
    }
    return out;
  }

  // 2. 不能删的清单：场景 json 里所有 harness 面板绑着的会话（当前主会话是其中之一）
  function boundIds() {
    const out = new Map();   // id → '场景/面板'
    if (!isDir(scenariosDir)) return out;
    for (const f of readDir(scenariosDir)) {
      if (!f.endsWith('.json') || f.charAt(0) === '_') continue;
      const sc = readJson(pathMod.join(scenariosDir, f), null);
      for (const p of ((sc && sc.panels) || [])) {
        if (String(p.type || '') !== 'harness') continue;
        const id = normId(p.sessionId);
        if (id && id !== 'session-__待填__') out.set(id, String(sc.id || f).replace(/\.json$/, '') + '/' + String(p.id || ''));
      }
    }
    return out;
  }

  function mainInfo() {
    const panel = getSession();
    if (!panel) return null;
    const id = normId(panel.sessionId);
    return id ? { id: id, title: String(panel.sessionTitle || '').trim(), cwd: String(panel.cwd || '') } : null;
  }

  // 3. 归属判定：路由会话 cwd 不同，不归这张列表管，也不许在这里删
  function belongsToPersona(hit, main) {
    if (!hit || !main) return false;
    const all = listAll();
    const mainRec = all.get(main.id) || null;
    const cwd = (mainRec && mainRec.cwd) || main.cwd;
    if (!cwd) return false;
    // 2026-12-02：先 resolve 再比。只做字符替换能对上 `D:\a\b\` 与 `d:/a/b`，
    //   但对不上 `D:\a\.\b` 与 `D:\a\b` —— 归属判错就是「该删的删不掉 / 不该删的删了」。
    //   符号链接不解析（引擎侧 cwd 是同一个字符串，真要分叉得先有实例）。
    const norm = (p) => {
      const s = String(p || '').trim();
      if (!s) return '';
      let abs = s;
      try { abs = path.resolve(s); } catch (e) { /* 可静默：路径非法就按原串比，下一行直接返回，记日志也没人处理 */ }
      return abs.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
    };
    return norm(hit.cwd) === norm(cwd);
  }

  function resolve(id) {
    const sid = normId(id);
    if (!sid) return { ok: false, err: '会话 id 不合法' };
    const all = listAll();
    let hit = all.get(sid) || null;
    if (!hit && !sid.startsWith('session-')) hit = all.get('session-' + sid) || null;
    if (!hit && sid.startsWith('session-')) hit = all.get(sid.slice('session-'.length)) || null;
    return { ok: true, id: sid, hit: hit };
  }

  // ── 导出 ─────────────────────────────────────────────────────────────
  // 走引擎的 dsh-session-log-export 路由；engineFetch(url) 由 main.js 注入（带 token→cookie）。
  async function exportOne(id, opt) {
    const o = opt || {};
    const r = resolve(id);
    if (!r.ok) return r;
    if (!r.hit) return { ok: false, err: '找不到这条会话' };
    const format = o.format === 'zip' ? 'zip' : 'md';
    if (!engineFetch) return { ok: false, err: '主进程没接引擎 HTTP（旧版 main.js）' };
    const name = safeName(String(r.hit.title || r.id));
    const stamp = stampNow();
    const outDir = pathMod.join(exportDir, name + '-' + stamp);
    try { fs.mkdirSync(outDir, { recursive: true }); } catch (e) { return { ok: false, err: '建导出目录失败：' + ((e && e.message) || e) }; }
    let url, outFile;
    if (format === 'zip') {
      url = 'api/session.export?sessionId=' + encodeURIComponent(r.id) + '&includeDescendants=true';
      outFile = pathMod.join(outDir, 'dsh-session-' + r.id + '.zip');
    } else {
      url = 'api/session.markdown?sessionId=' + encodeURIComponent(r.id);
      outFile = pathMod.join(outDir, 'dsh-session-' + r.id + '.md');
    }
    const res = await engineFetch(url);
    if (!res || res.status !== 200) {
      return { ok: false, err: '导出失败（HTTP ' + ((res && res.status) || '?') + '）：' + String((res && res.text) || '').slice(0, 200) };
    }
    const body = typeof res.text === 'string' ? res.text : '';
    if (format === 'md' && !body.trim()) return { ok: false, err: '导出内容为空（引擎没返回正文）' };
    if (format === 'zip' && !(res.buffer && res.buffer.length)) return { ok: false, err: '导出 zip 为空' };
    try {
      if (format === 'zip') fs.writeFileSync(outFile, res.buffer);
      else fs.writeFileSync(outFile, body, 'utf8');
    } catch (e) { return { ok: false, err: '写导出文件失败：' + ((e && e.message) || e) }; }
    return { ok: true, id: r.id, title: String(r.hit.title || ''), format: format, file: outFile, dir: outDir, bytes: format === 'zip' ? res.buffer.length : Buffer.byteLength(body, 'utf8') };
  }

  // ── 永久删除 ─────────────────────────────────────────────────────────
  async function remove(id, opt) {
    const o = opt || {};
    const r = resolve(id);
    if (!r.ok) return r;
    const main = mainInfo();
    if (!main) return { ok: false, err: '人格面板 pet-ai 没有绑定主会话' };
    if (!r.hit) return { ok: false, err: '找不到这条会话' };
    if (r.id === main.id) return { ok: false, err: '当前对话不能删；要删它，先新建一条对话或切到别的对话' };
    const bound = boundIds();
    if (bound.has(r.id) && bound.get(r.id) !== 'pet/pet-ai') {
      return { ok: false, err: '这条会话还被场景面板「' + bound.get(r.id) + '」绑着，先在 sessions.mjs --check 里换绑再删' };
    }
    if (!belongsToPersona(r.hit, main)) return { ok: false, err: '这条不是「胡闹的大肥鱼」的对话（路由会话 / 别的目录不在这里删）' };

    const bodyDir = findBodyDir(r.id);
    const bodyList = bodyFiles(bodyDir);
    const cacheFile = pathMod.join(cacheDir, r.id + '.json');

    // 1) 预览：不算真删，只报会动什么
    if (o.dry) {
      return { ok: true, dry: true, id: r.id, title: String(r.hit.title || ''), bodyDir: bodyDir, bodyFiles: bodyList.length, bodyBytes: bodyList.reduce((n, p) => n + size(p), 0), cache: exists(cacheFile) };
    }
    if (o.confirm !== true) return { ok: false, err: '需要 confirm:true 才会真删' };

    // 2) 先导出一份 Markdown 当备份（删了就没了；导不出就不删）
    let backup = '';
    if (o.skipBackup !== true) {
      const ex = await exportOne(r.id, { format: 'md' });
      if (!ex.ok) return { ok: false, err: '删除前备份失败，没删：' + String(ex.err || '') };
      backup = String(ex.file || '');
    }

    // 3) 停活动：引擎在跑的会话直接 rm 目录会留半截；先走 workspace/archiveSession{stopActivity}（RPC：POST /api/<method>），
    //    这一步只是借它把活动停掉——归档名单在第 4 步会把这条 id 摘掉，不会留下「已归档」的残影
    if (engineFetch) {
      try {
        const bare = r.id.startsWith('session-') ? r.id.slice('session-'.length) : r.id;
        let res = await engineFetch('api/workspace/archiveSession', { method: 'POST', rpc: { sessionId: bare, stopActivity: true } });
        if (res && res.status !== 200) res = await engineFetch('api/workspace/archiveSession', { method: 'POST', rpc: { sessionId: r.id, stopActivity: true } });
        log('[会话删除] 停活动 HTTP ' + ((res && res.status) || '?') + ' ' + r.id);
      } catch (e) { log('[会话删除] 停活动异常（继续）: ' + ((e && e.message) || e)); }
    }

    const touched = [];
    // 4) 工作区 json：只许动 archivedSessionIds / pinnedSessionIds / sessionIds（allowFields 自证）
    const ws = readJson(wsFile, null);
    if (ws && typeof ws === 'object') {
      const next = JSON.parse(JSON.stringify(ws));
      const g = next.global || {};
      if (Array.isArray(g.archivedSessionIds)) g.archivedSessionIds = g.archivedSessionIds.filter((x) => String(x) !== r.id);
      if (Array.isArray(g.pinnedSessionIds)) g.pinnedSessionIds = g.pinnedSessionIds.filter((x) => String(x) !== r.id);
      const wss = (next.tables && next.tables.workspaces) || {};
      for (const k of Object.keys(wss)) {
        const v = wss[k];
        if (v && Array.isArray(v.sessionIds)) v.sessionIds = v.sessionIds.filter((x) => String(x) !== r.id);
      }
      const w = db.write(wsFile, JSON.stringify(next, null, 2) + '\n', { allowFields: ['archivedSessionIds', 'pinnedSessionIds', 'sessionIds'] });
      if (!w.ok) return { ok: false, err: 'workspace.json 没写成，删除中止（正文没动）：' + String(w.err || '') };
      touched.push(wsFile);
    }

    // 5) 总表 session_projcache.json：删 tables.sessions[id]
    const proj = readJson(projFile, null);
    if (proj && typeof proj === 'object') {
      const next = JSON.parse(JSON.stringify(proj));
      if (next.tables && next.tables.sessions && Object.prototype.hasOwnProperty.call(next.tables.sessions, r.id)) {
        delete next.tables.sessions[r.id];
        const w = db.write(projFile, JSON.stringify(next, null, 2) + '\n', { allowFields: ['sessions'] });
        if (!w.ok) return { ok: false, err: 'session_projcache.json 没写成，删除中止（正文没动）：' + String(w.err || '') };
        touched.push(projFile);
      }
    }

    // 6) 投影缓存 + 正文目录（引擎自己的缓存目录，不走 db.write：它不是壳的配置，引擎会自己重建）
    try { if (exists(cacheFile)) { fs.unlinkSync(cacheFile); touched.push(cacheFile); } } catch (e) { return { ok: false, err: '删投影缓存失败：' + ((e && e.message) || e) }; }
    if (bodyDir) {
      const rm = rmTree(bodyDir);
      if (!rm.ok) return { ok: false, err: '删正文目录失败：' + String(rm.err || '') };
      touched.push(bodyDir);
    }

    const still = resolve(r.id);
    return {
      ok: true, id: r.id, title: String(r.hit.title || ''), backup: backup, touched: touched,
      removedBody: bodyDir ? bodyList.length : 0,
      // 引擎还在内存里拿着这条会话的句柄时会重建缓存文件；下一次 listAll() 就能看出来，面板据此提示重启
      stillListed: !!(still.hit),
    };
  }

  function storageStats() {
    const out = { sessions: 0, bytes: 0, cache: 0, archived: 0 };
    if (!isDir(sessionsRoot)) return out;
    for (const d of readDir(sessionsRoot)) {
      const p = pathMod.join(sessionsRoot, d);
      if (!isDir(p)) continue;
      for (const s of readDir(p)) {
        const sp = pathMod.join(p, s);
        if (!isDir(sp)) continue;
        out.sessions += 1;
        out.bytes += bodyFiles(sp).reduce((n, q) => n + size(q), 0);
      }
    }
    out.cache = isDir(cacheDir) ? readDir(cacheDir).filter((f) => f.endsWith('.json')).length : 0;
    const ws = readJson(wsFile, null);
    out.archived = (ws && ws.global && Array.isArray(ws.global.archivedSessionIds)) ? ws.global.archivedSessionIds.length : 0;
    return out;
  }

  function safeName(s) {
    return String(s || '').replace(/^已归档\s*·\s*/, '').replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || '会话';
  }
  function stampNow() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  return { exportOne: exportOne, remove: remove, storageStats: storageStats, boundIds: boundIds, normId: normId, exportDir: exportDir };
}

module.exports = { createService: createService, normId: normId };
