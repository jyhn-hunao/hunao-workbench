// main-session.js —— 一个 agent 一条主会话的壳侧服务（2026-11-30）
// 职责：列出/新建/切换/归档「胡闹的大肥鱼」的对话，并在换人时把整台工作台的绑定一起改。
// ⛔ 不在这里读写场景 json 细节：唯一换绑实现在 scripts\main-session-bind.mjs，本文件只做流程串接与 IPC 可用的返回。
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const PET_SCENE = 'pet';
const PET_PANEL = 'pet-ai';
const PET_NAME = '胡闹的大肥鱼';

function createMainSessionSvc(deps) {
  const shellRoot = path.resolve(deps.shellRoot);
  const scenariosDir = path.join(shellRoot, 'scenarios');
  const activeFile = path.join(shellRoot, 'data', '当前场景.json');
  const DSH_HOME = String(deps.dshHome || '');

  let helperP = null;
  function helper() {
    if (!helperP) {
      helperP = import(pathToFileURL(path.join(shellRoot, 'scripts', 'main-session-bind.mjs')).href);
    }
    return helperP;
  }

  function panelOf() {
    const sc = deps.getScenario(PET_SCENE) || {};
    const panel = (sc.panels || []).find((p) => String(p.id || '') === PET_PANEL) || null;
    return { scene: sc, panel };
  }

  function mainInfo() {
    const { scene, panel } = panelOf();
    if (!panel || !String(panel.sessionId || '').trim()) return null;
    return {
      id: String(panel.sessionId || '').trim(),
      title: String(panel.sessionTitle || PET_NAME).trim(),
      panelId: PET_PANEL,
      sceneId: String(scene.id || PET_SCENE),
      sceneName: String(scene.name || PET_NAME),
    };
  }

  // 场景 json 已经漂成多条主会话时，拒绝猜一条来换 —— 先把漂移修掉，否则越换越乱。
  function distinctMainIds() {
    const ids = new Set();
    for (const f of fs.readdirSync(scenariosDir)) {
      if (!f.endsWith('.json') || f.charAt(0) === '_') continue;
      let sc = null;
      try { sc = JSON.parse(fs.readFileSync(path.join(scenariosDir, f), 'utf8')); } catch (e) { continue; }
      for (const p of ((sc && sc.panels) || [])) {
        if (String(p.type || '') !== 'harness') continue;
        const id = String(p.sessionId || '').trim();
        if (id && id !== '__待填__') ids.add(id);
      }
    }
    return Array.from(ids);
  }

  function uniqueTitle() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const base = PET_NAME + '-对话-' + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
    const all = deps.sessAll();
    const taken = new Set(Array.from(all.values()).map((s) => String(s.title || '').trim()));
    if (!taken.has(base)) return base;
    for (let i = 2; i < 100; i++) {
      const t = base + '-' + i;
      if (!taken.has(t)) return t;
    }
    return base + '-' + Date.now();
  }

  function runScript(script, args, timeoutMs) {
    return new Promise((resolve) => {
      let child = null;
      let done = false;
      let out = '';
      const finish = (code, err) => {
        if (done) return;
        done = true;
        try { clearTimeout(timer); } catch (e) { if (e) console.warn('[主会话] clearTimeout: ' + ((e && e.message) || e)); }
        resolve({ ok: code === 0, code: code == null ? 'ERR' : code, out: out, err: err || '' });
      };
      const timer = setTimeout(() => {
        try { if (child && child.pid) deps.killTree(child.pid); } catch (e) { try { if (child) child.kill(); } catch (e2) { if (e2) console.warn('[主会话] kill: ' + ((e2 && e2.message) || e2)); } }
        finish(null, '超时（' + Math.round((timeoutMs || 120000) / 1000) + ' 秒）已中止');
      }, timeoutMs || 120000);
      try {
        child = spawn(deps.toolNode(), [script].concat(args || []), {
          cwd: shellRoot,
          env: deps.scriptEnv({ DSH_HOME: DSH_HOME, DSH_ROTATE_SELF_RELOAD: '0' }),
          windowsHide: true,
        });
      } catch (e) {
        return finish(null, '启动脚本失败：' + ((e && e.message) || e));
      }
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      child.on('error', (e) => finish(null, '脚本启动失败：' + ((e && e.message) || e)));
      child.on('close', (code) => finish(code, ''));
    });
  }

  async function bindTo(newId, newTitle, oldId) {
    const mod = await helper();
    return mod.rebind({
      shellRoot: shellRoot,
      scenariosDir: scenariosDir,
      activeFile: activeFile,
      oldId: oldId,
      newId: newId,
      newTitle: newTitle,
    });
  }

  async function syncBridgeAndStamp() {
    const warnings = [];
    const bridge = path.join(shellRoot, '..', '工具', 'sync-bridge-route.mjs');
    if (fs.existsSync(bridge)) {
      const r = await runScript(bridge, [], 120000);
      if (!r.ok) warnings.push('桥接路由同步没成功：' + String(r.out || r.err).trim().slice(0, 200));
    } else warnings.push('找不到 工具\\sync-bridge-route.mjs，QQ/飞书路由需要手动对齐');
    const mem = path.join(shellRoot, '..', '工具', 'scene-memory.mjs');
    if (fs.existsSync(mem)) {
      const r = await runScript(mem, ['stamp', '--场景', PET_NAME], 120000);
      if (!r.ok) warnings.push('场景记忆重盖章没成功：' + String(r.out || r.err).trim().slice(0, 200));
    } else warnings.push('找不到 工具\\scene-memory.mjs，身份卡未重盖章');
    return warnings;
  }

  /**
   * 新建对话：建一条新会话，把整台工作台切过去；旧对话**不归档**（留在列表里，用户自己决定归档哪条）。
   * 这是和旧的「换会话」最大的区别：旧流程会顺手归档旧会话，导致列表永远只有一条，不能当历史用。
   */
  async function newConversation() {
    const main = mainInfo();
    if (!main) return { ok: false, err: '人格面板 pet-ai 没有绑定主会话，先跑 sessions.mjs --check' };
    const ids = distinctMainIds();
    if (ids.length > 1) return { ok: false, err: '场景绑定已经漂成 ' + ids.length + ' 条主会话，先跑 sessions.mjs --check 修好再新建' };
    const d = await helper();
    const mo = d.mainOf(scenariosDir, PET_PANEL);
    if (!mo.ok || mo.distinct.length > 1) return { ok: false, err: '读不到统一的主会话（' + (mo.distinct || []).join(' / ') + '）' };
    const { panel } = panelOf();
    const cwd = deps.sessCwdOf(panel, deps.sessAll());
    const title = uniqueTitle();
    const created = await deps.sessionCreate(title, cwd);
    if (!created || !created.ok) return { ok: false, err: (created && created.err) || '建会话失败', log: (created && created.log) || '' };
    const rb = await bindTo(created.id, title, main.id);
    if (!rb || !rb.ok) {
      return { ok: false, err: '新会话已建（' + created.id + '），但全局换绑失败：' + ((rb && rb.err) || '未知'), newId: created.id, oldId: main.id };
    }
    const warnings = await syncBridgeAndStamp();
    return { ok: true, newId: created.id, oldId: main.id, title: title, warnings: warnings, rebind: rb.changed };
  }

  // 路由会话（QQ/微信/飞书，一个聊天一条上下文）也挂人格 preset，但它们不在工作台桌子上：
  // cwd 在 _临时\QQ对话、标题也不是场景名。列表按 cwd + 标题已经筛掉，这里再挡一道，
  // 防止渲染层/脚本误把路由会话「切成主会话」或归档掉。
  function belongsToPersona(hit) {
    if (!hit) return false;
    const all = deps.sessAll();
    const mainPanel = panelOf().panel;
    const cwd = deps.sessCwdOf(mainPanel, all);
    const norm = (p) => String(p || '').replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
    if (!cwd) return false;
    if (norm(hit.cwd) !== norm(cwd)) return false;
    const t = String(hit.title || '')
      .replace(/^已归档\s*·\s*/, '')
      .replace(/\s*·\s*\d{4}-\d{2}-\d{2}\s+\d{4}\s*$/, '');
    return t === PET_NAME || t.indexOf(PET_NAME + '-') === 0;
  }

  /**
   * 切到一条已有对话：只换绑，不归档任何一边；旧对话继续留在列表里。
   */
  async function switchTo(targetId) {
    const id = String(targetId || '').trim();
    if (!id) return { ok: false, err: '缺 sessionId' };
    const all = deps.sessAll();
    let hit = all.get(id) || all.get(id.replace(/^session-/, '')) || null;
    if (!hit) hit = Array.from(all.values()).find((s) => String(s.id) === 'session-' + id) || null;
    if (!hit) return { ok: false, err: '找不到这条会话：' + id };
    const main = mainInfo();
    if (!main) return { ok: false, err: '人格面板 pet-ai 没有绑定主会话' };
    if (!belongsToPersona(hit)) return { ok: false, err: '这条不是「胡闹的大肥鱼」的对话（路由会话/别的目录不进人格列表）' };
    const arch = deps.sessArchived();
    if (arch.has(String(hit.id))) return { ok: false, err: '这条会话已归档，不能切过去（恢复入口在工作台设置页）' };
    const ids = distinctMainIds();
    if (ids.length > 1) return { ok: false, err: '场景绑定已经漂成 ' + ids.length + ' 条主会话，先跑 sessions.mjs --check 修好再切' };
    const title = String(hit.title || '').trim() || main.title;
    if (String(hit.id) === main.id) return { ok: true, noop: true, newId: main.id, oldId: main.id, title: title, warnings: [] };
    const rb = await bindTo(String(hit.id), title, main.id);
    if (!rb || !rb.ok) return { ok: false, err: (rb && rb.err) || '全局换绑失败' };
    const warnings = await syncBridgeAndStamp();
    return { ok: true, newId: String(hit.id), oldId: main.id, title: title, warnings: warnings, rebind: rb.changed };
  }

  /**
   * 归档一条非当前对话：当前正在用的那条不能归档（先新建/切走）。
   */
  async function archive(targetId) {
    const id = String(targetId || '').trim();
    if (!id) return { ok: false, err: '缺 sessionId' };
    const all = deps.sessAll();
    let hit = all.get(id) || all.get(id.replace(/^session-/, '')) || null;
    if (!hit) hit = Array.from(all.values()).find((s) => String(s.id) === 'session-' + id) || null;
    if (!hit) return { ok: false, err: '找不到这条会话：' + id };
    const main = mainInfo();
    if (!main) return { ok: false, err: '人格面板 pet-ai 没有绑定主会话' };
    if (!belongsToPersona(hit)) return { ok: false, err: '这条不是「胡闹的大肥鱼」的对话（路由会话/别的目录不进人格列表）' };
    if (String(hit.id) === main.id) return { ok: false, err: '当前对话不能归档；要归档它，先新建一条对话或切到别的对话' };
    if (deps.sessArchived().has(String(hit.id))) return { ok: true, noop: true, id: String(hit.id), title: String(hit.title || '') };
    const script = path.join(shellRoot, 'scripts', 'archive-session.mjs');
    if (!fs.existsSync(script)) return { ok: false, err: '缺脚本：' + script };
    const r = await runScript(script, [String(hit.id), '--go'], 120000);
    const ok = /已真归档/.test(String(r.out || ''));
    return {
      ok: ok,
      id: String(hit.id),
      title: String(hit.title || ''),
      out: String(r.out || '').trim().slice(0, 2000),
      err: ok ? '' : (String(r.out || r.err).trim().slice(-600) || '归档失败'),
    };
  }

  return { newConversation: newConversation, switchTo: switchTo, archive: archive, mainInfo: mainInfo };
}

module.exports = { createMainSessionSvc: createMainSessionSvc };
