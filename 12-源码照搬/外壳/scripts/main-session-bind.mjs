#!/usr/bin/env node
// main-session-bind.mjs —— 「一个 agent 一条主会话」的唯一换绑实现（2026-11-30）
//
// 背景：8 个场景的 AI 面板已经共用同一条会话（一个 agent 多工位）。原来 sessions.mjs
//   --rotate 只回写被点的那一个面板，其余 6 个场景继续指向旧会话；旧会话一旦归档，
//   下次切过去就是「选择工作区」空白页。所以换绑必须**整台工作台一次改完**：
//   场景 json（所有面板）→ 定位卡 → 身份索引 → 当前场景.json，失败整体回滚。
//
// 本文件只做「找到主会话」和「原子换绑」，不建会话、不归档、不写交接 —— 那些留在
// sessions.mjs / main-session.js / archive-session.mjs 各自的位置，避免一处脚本背全部流程。
import fs from 'node:fs';
import path from 'node:path';

const PANEL_TYPES = new Set(['harness']);

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}

function scenarioFiles(dir) {
  try {
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.json') && f.charAt(0) !== '_')
      .map((f) => path.join(dir, f));
  } catch (e) { return []; }
}

function stampNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function atomicWrite(file, text) {
  const tmp = file + '.main-tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function pruneBackups(root, keep) {
  try {
    const dirs = fs.readdirSync(root)
      .map((f) => ({ f, full: path.join(root, f) }))
      .filter((x) => {
        try { return fs.statSync(x.full).isDirectory(); } catch (e) { return false; }
      })
      .sort((a, b) => String(b.f).localeCompare(String(a.f)));
    for (const x of dirs.slice(keep)) {
      try { fs.rmSync(x.full, { recursive: true, force: true }); } catch (e) { /* 占用：下次再删 */ }
    }
  } catch (e) { /* 清理失败不影响换绑 */ }
}

/**
 * 找当前主会话：优先 pet-ai（人格本体），否则取第一个 harness 面板。
 * 返回 { ok, id, title, panelId, sceneId, panels, distinct }；
 * distinct > 1 说明场景之间已经漂了 —— 调用方应当拒绝在猜一条来换。
 */
export function mainOf(scenariosDir, preferredPanel) {
  const want = String(preferredPanel || 'pet-ai');
  const panels = [];
  for (const file of scenarioFiles(scenariosDir)) {
    const sc = readJson(file);
    if (!sc) continue;
    for (const p of (sc.panels || [])) {
      if (!p || !PANEL_TYPES.has(String(p.type || ''))) continue;
      const id = String(p.sessionId || '').trim();
      if (!id || id === '__待填__') continue;
      panels.push({
        file: file,
        sceneId: String(sc.id || path.basename(file, '.json')),
        sceneName: String(sc.name || ''),
        panelId: String(p.id || ''),
        sessionId: id,
        sessionTitle: String(p.sessionTitle || '').trim(),
      });
    }
  }
  const hit = panels.find((p) => p.panelId === want) || panels[0] || null;
  const distinct = Array.from(new Set(panels.map((p) => p.sessionId)));
  return {
    ok: !!hit,
    id: hit ? hit.sessionId : '',
    title: hit ? hit.sessionTitle : '',
    panelId: hit ? hit.panelId : '',
    sceneId: hit ? hit.sceneId : '',
    sceneName: hit ? hit.sceneName : '',
    panels: panels,
    distinct: distinct,
  };
}

/**
 * 原子换绑：所有 sessionId === oldId 的场景面板一起改，连带定位卡 / 身份索引 / 当前场景。
 * 任一写盘或复核失败 ⇒ 全部还原；不会留下「一半场景新、一半场景旧」。
 *
 * opts: { shellRoot, scenariosDir, activeFile, oldId, newId, newTitle, dry }
 * 返回 { ok, dry, changed: { scenarioFiles, panels, docs, active }, backups, err }
 */
export function rebind(opts) {
  const shellRoot = path.resolve(String(opts.shellRoot || ''));
  const scenariosDir = path.resolve(String(opts.scenariosDir || path.join(shellRoot, 'scenarios')));
  const activeFile = opts.activeFile === false
    ? ''
    : String(opts.activeFile || path.join(shellRoot, 'data', '当前场景.json'));
  const oldId = String(opts.oldId || '').trim();
  const newId = String(opts.newId || '').trim();
  const newTitle = String(opts.newTitle || '').trim();
  const dry = !!opts.dry;
  if (!oldId || !newId) return { ok: false, err: '换绑缺 oldId / newId' };
  if (oldId === newId) return { ok: true, noop: true, changed: { scenarioFiles: 0, panels: 0, docs: 0, active: false } };

  // 1. 先算所有要改的文本（内存里算完，再统一落盘；算的时候不碰磁盘）
  const changes = [];
  let panelCount = 0;
  for (const file of scenarioFiles(scenariosDir)) {
    const text = fs.readFileSync(file, 'utf8');
    if (text.indexOf(oldId) < 0) continue;
    const obj = readJson(file);
    if (!obj) continue;
    let n = 0;
    for (const p of (obj.panels || [])) {
      if (!p || String(p.sessionId || '') !== oldId) continue;
      p.sessionId = newId;
      // sessionTitle 必须跟着人走：sessions.mjs --check 是按「id 与标题逐字一致」验身份的
      if (newTitle) p.sessionTitle = newTitle;
      n++;
    }
    if (!n) continue;
    panelCount += n;
    // 保留原文件的换行风格：场景 json 在仓里是 CRLF，别每次换绑把整份文件改成 LF
    const nl = text.includes('\r\n') ? '\r\n' : '\n';
    const next = JSON.stringify(obj, null, 2).replace(/\n/g, nl) + nl;
    changes.push({ file, text: next, kind: 'scenario' });
  }
  if (!panelCount) {
    return { ok: false, err: '没有任何面板还绑在旧会话 ' + oldId + '（可能已被别处改过）' };
  }

  // 2. 定位卡 / 身份索引：所有写着旧 id 的行一起换。只换 session- 开头的整串，不碰历史说明里的省略写法。
  const docs = [];
  const docFiles = [...scenarioFiles(scenariosDir).filter((f) => f.endsWith('.json'))];
  try {
    for (const f of fs.readdirSync(scenariosDir)) {
      if (f.endsWith('.md')) docFiles.push(path.join(scenariosDir, f));
    }
  } catch (e) { /* 目录不存在就只改 json */ }
  for (const file of new Set(docFiles)) {
    if (!file.endsWith('.md')) continue;
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { continue; }
    if (text.indexOf(oldId) < 0) continue;
    const out = text.split(oldId).join(newId);
    if (out !== text) docs.push({ file, text: out, kind: 'doc' });
  }

  // 3. 当前场景状态：会话 id 跟着换，panel / pin / card 不动（下一轮切场景会按新 json 重算）
  let activeChange = null;
  try {
    if (fs.existsSync(activeFile)) {
      const obj = readJson(activeFile);
      if (obj && String(obj.sessionId || '') === oldId) {
        obj.sessionId = newId;
        if (newTitle && obj.sessionTitle) obj.sessionTitle = newTitle;
        const raw = fs.readFileSync(activeFile, 'utf8');
        const nl = raw.includes('\r\n') ? '\r\n' : '\n';
        activeChange = { file: activeFile, text: JSON.stringify(obj, null, 2).replace(/\n/g, nl) + nl, kind: 'active' };
      }
    }
  } catch (e) { /* 当前场景坏了不阻塞换绑；后面写盘会告警 */ }

  const all = [...changes, ...docs];
  if (activeChange) all.push(activeChange);

  if (dry) {
    return {
      ok: true,
      dry: true,
      changed: { scenarioFiles: changes.length, panels: panelCount, docs: docs.length, active: !!activeChange },
      files: all.map((x) => x.file),
    };
  }

  // 4. 备份（一份目录，回滚按原相对路径还原）
  const stamp = stampNow();
  const backupRoot = path.join(shellRoot, 'data', '主会话备份', stamp);
  const manifest = [];
  try {
    fs.mkdirSync(backupRoot, { recursive: true });
    for (const x of all) {
      const rel = path.relative(shellRoot, x.file).replace(/[\\/]+/g, '__');
      const bak = path.join(backupRoot, rel);
      fs.copyFileSync(x.file, bak);
      manifest.push({ file: x.file, bak });
    }
  } catch (e) {
    return { ok: false, err: '备份失败，未动任何文件：' + ((e && e.message) || e) };
  }

  // 5. 落盘 + 复核
  const written = [];
  const rollback = () => {
    for (const m of manifest) {
      try { fs.copyFileSync(m.bak, m.file); } catch (e) { /* 还原失败也要继续还原别的 */ }
    }
  };
  try {
    for (const x of all) {
      atomicWrite(x.file, x.text);
      written.push(x.file);
    }
    // 复核 1：场景 json 里不能再有旧 id，且被改的面板现在必须都是新 id
    for (const x of changes) {
      const obj = readJson(x.file);
      const left = (obj && (obj.panels || []).filter((p) => String(p.sessionId || '') === oldId).length) || 0;
      if (left) throw new Error('复核失败：' + path.basename(x.file) + ' 仍有 ' + left + ' 个面板绑旧会话');
    }
    // 复核 2：当前场景（如果改了）必须指向新 id
    if (activeChange) {
      const obj = readJson(activeChange.file);
      if (!obj || String(obj.sessionId || '') !== newId) throw new Error('复核失败：当前场景.json 没换成新会话');
    }
    pruneBackups(path.join(shellRoot, 'data', '主会话备份'), 20);
    return {
      ok: true,
      dry: false,
      changed: { scenarioFiles: changes.length, panels: panelCount, docs: docs.length, active: !!activeChange },
      backups: backupRoot,
      files: written,
    };
  } catch (e) {
    rollback();
    return { ok: false, err: ((e && e.message) || e) + ' ⇒ 已整体回滚（备份 ' + backupRoot + '）', backups: backupRoot };
  }
}
