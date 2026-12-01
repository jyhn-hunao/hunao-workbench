'use strict';

// pet-appearance.js — 桌面身体「形象」面板的数据面（2026-11-27）
//
// 边界：
//   1. 只读 / 只写 dsh-pet 用户配置 main-config.jsonc 与工作台 body 托管参数；
//      人格正文仍只在 pet-persona.js 里同步（这里不碰 name / whisperPrompt）。
//   2. 面板要把「所有能观察到的配置」摊开：当前宠物尺寸 / 显示方式 / 位置 /
//      固定开关 / 多宠清单 / 字体物理 / 全局开关 / 托管方式与进程状态 / 原始 JSON。
//   3. 不走 PUT /config：dsh-pet save.ts 会白名单重建 pets，把 workStatusTexts /
//      sleep*Texts / memes 等宠物级字段丢掉；这里整份读 → 改目标字段 → 整份写回，
//      写前留 main-config.jsonc.before-appearance。
//   4. 只改「形象」相关字段；其它字段（人格、台词、多宠、物理）原样保留。

const fs = require('fs');
const path = require('path');
const { readJsonc } = require('./pet-process');

const DISPLAYS = ['desktop', 'web', 'both', 'none'];
const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const FONTS = ['candy', 'yahei', 'youyuan', 'kaiti', 'simsun', 'comic', 'system'];

function str(v, fallback) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  return s || fallback || '';
}

function bool(v, fallback) {
  return typeof v === 'boolean' ? v : fallback;
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function configPaths(opts) {
  const o = opts || {};
  const dshHome = String(o.dshHome || process.env.DSH_HOME || path.join(__dirname, '..', '引擎数据', '.dsh'));
  return {
    userFile: String(o.userFile || path.join(dshHome, 'dsh-pet', 'main-config.jsonc')),
    runtimeFile: String(o.runtimeFile || path.join(dshHome, 'dsh-pet', 'standalone-runtime.json')),
    backupFile: String(o.backupFile || path.join(dshHome, 'dsh-pet', 'main-config.jsonc.before-appearance')),
  };
}

function petView(p, activeId) {
  const pos = p && p.position && typeof p.position === 'object' ? p.position : {};
  return {
    id: str(p && p.id, ''),
    name: str(p && p.name, '') || str(p && p.id, ''),
    isActive: str(p && p.id, '') === activeId,
    size: num(p && p.size, 0),
    sizePercent: Number.isFinite(Number(p && p.sizePercent)) ? Number(p.sizePercent) : null,
    display: str(p && p.display, ''),
    position: {
      corner: str(pos.corner, ''),
      marginX: num(pos.marginX, 0),
      marginY: num(pos.marginY, 0),
    },
    fixedEnabled: !!(p && p.fixedEnabled),
    balanceEnabled: !!(p && p.balanceEnabled),
    whisperEnabled: p && p.whisperEnabled !== false,
    workStatusEnabled: p && p.workStatusEnabled !== false,
    hasCustomPrompt: !!(p && String(p.whisperPrompt || '').trim()),
    promptChars: String((p && p.whisperPrompt) || '').length,
    assetRoot: str(p && p.assetRoot, ''),
    extra: !!(p && p.extra),
  };
}

function cleanGlobal(cfg) {
  const out = {};
  Object.keys(cfg || {}).forEach(function (k) {
    if (k === 'pets') return;
    out[k] = cfg[k];
  });
  return out;
}

function snapshot(opts) {
  const o = opts || {};
  const files = configPaths(o);
  const body = o.body || {};
  const activeId = str(body.pet, 'main');
  if (!fs.existsSync(files.userFile)) {
    return {
      ok: false,
      error: 'dsh-pet 用户配置不存在：' + files.userFile,
      file: files.userFile,
      body: body,
      proc: o.proc || null,
      runtime: o.runtime || null,
    };
  }
  const cfg = readJsonc(files.userFile);
  if (!cfg || typeof cfg !== 'object') {
    return {
      ok: false,
      error: 'main-config.jsonc 解析失败（注释 / 尾逗号之外还有语法错）',
      file: files.userFile,
      body: body,
      proc: o.proc || null,
      runtime: o.runtime || null,
    };
  }
  const pets = Array.isArray(cfg.pets) ? cfg.pets : [];
  const active = pets.find(function (p) { return p && str(p.id, '') === activeId; }) || null;
  let mtime = 0;
  try { mtime = fs.statSync(files.userFile).mtimeMs; } catch (e) { mtime = 0; }
  const rt = o.runtime || {};
  return {
    ok: true,
    file: files.userFile,
    backupFile: files.backupFile,
    updateAt: mtime,
    body: {
      enabled: body.enabled !== false,
      kind: str(body.kind, 'dsh-pet'),
      mode: str(body.mode, 'standalone'),
      port: num(body.port, 0),
      pet: activeId,
      base: str(body.base, ''),
      autoRestart: body.autoRestart !== false,
    },
    activePet: activeId,
    pet: active ? petView(active, activeId) : null,
    pets: pets.map(function (p) { return petView(p, activeId); }),
    globals: cleanGlobal(cfg),
    raw: cfg,
    proc: o.proc || null,
    runtime: {
      running: !!(o.proc && o.proc.running),
      pid: num(rt.pid, 0),
      port: num(rt.port, 0),
      // token / settingsUrl 不往渲染层回传；只暴露是否有运行实例。
      hasToken: !!rt.token,
    },
  };
}

function writeAtomic(file, text, backupFile) {
  if (backupFile && fs.existsSync(file)) {
    try { fs.copyFileSync(file, backupFile); }
    catch (e) { throw new Error('备份 main-config.jsonc 失败：' + String((e && e.message) || e)); }
  }
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text, 'utf8');
  try { fs.renameSync(tmp, file); }
  catch (e) {
    // Windows 文件锁 / 权限下 rename 覆盖会失败：退化为覆盖写，tmp 清掉，仍然不静默。
    fs.writeFileSync(file, text, 'utf8');
    try { fs.unlinkSync(tmp); } catch (e2) { console.warn('[pet-appearance] 清理临时文件失败：' + String((e2 && e2.message) || e2)); }
  }
}

function posOf(p) {
  return p && p.position && typeof p.position === 'object' ? p.position : {};
}

/**
 * 保存形象字段。只接受本面板明确展示的字段；未知字段忽略，不静默改别的。
 * @param {object} opts dshHome / userFile / backupFile / petId / patch
 */
function save(opts) {
  const o = opts || {};
  const files = configPaths(o);
  const patch = o.patch || {};
  const petId = str(o.petId, 'main');
  if (!fs.existsSync(files.userFile)) return { ok: false, error: 'dsh-pet 用户配置不存在：' + files.userFile };
  const cfg = readJsonc(files.userFile);
  if (!cfg || typeof cfg !== 'object' || !Array.isArray(cfg.pets)) return { ok: false, error: 'main-config.jsonc 解析失败或没有 pets' };
  const target = cfg.pets.find(function (p) { return p && str(p.id, '') === petId; });
  if (!target) return { ok: false, error: 'body.pet=' + petId + ' 不在 main-config.jsonc 的宠物里' };

  const changedFields = [];
  const before = JSON.stringify(target);

  if (patch.display !== undefined) {
    const v = str(patch.display, '');
    if (DISPLAYS.indexOf(v) < 0) return { ok: false, error: '显示方式不合法：' + v };
    if (target.display !== v) { target.display = v; changedFields.push('display'); }
  }
  if (patch.size !== undefined) {
    const v = Number(patch.size);
    if (!Number.isFinite(v) || v < 80 || v > 2000) return { ok: false, error: '尺寸要填 80–2000 的像素数' };
    if (Number(target.size) !== v) { target.size = v; changedFields.push('size'); }
  }
  if (patch.sizePercent !== undefined) {
    if (patch.sizePercent === null || String(patch.sizePercent).trim() === '') {
      if (target.sizePercent !== undefined) { delete target.sizePercent; changedFields.push('sizePercent'); }
    } else {
      const v = Number(patch.sizePercent);
      if (!Number.isFinite(v) || v < 1 || v > 150) return { ok: false, error: '网页占屏宽要填 1–150（%），空 = 不设置' };
      if (Number(target.sizePercent) !== v) { target.sizePercent = v; changedFields.push('sizePercent'); }
    }
  }
  if (patch.position !== undefined) {
    const pos = patch.position || {};
    const corner = str(pos.corner, '');
    const mx = Number(pos.marginX);
    const my = Number(pos.marginY);
    if (CORNERS.indexOf(corner) < 0) return { ok: false, error: '位置角落不合法：' + corner };
    if (!Number.isFinite(mx) || !Number.isFinite(my) || mx < 0 || my < 0 || mx > 5000 || my > 5000) {
      return { ok: false, error: '边距要填 0–5000 的像素数' };
    }
    const old = posOf(target);
    if (old.corner !== corner || Number(old.marginX) !== mx || Number(old.marginY) !== my) {
      target.position = { corner: corner, marginX: mx, marginY: my };
      changedFields.push('position');
    }
  }
  if (patch.fixedEnabled !== undefined) {
    if (typeof patch.fixedEnabled !== 'boolean') return { ok: false, error: 'fixedEnabled 必须是布尔' };
    if (!!target.fixedEnabled !== patch.fixedEnabled) { target.fixedEnabled = patch.fixedEnabled; changedFields.push('fixedEnabled'); }
  }
  if (patch.clickSoundEnabled !== undefined) {
    if (typeof patch.clickSoundEnabled !== 'boolean') return { ok: false, error: 'clickSoundEnabled 必须是布尔' };
    if (!!cfg.clickSoundEnabled !== patch.clickSoundEnabled) { cfg.clickSoundEnabled = patch.clickSoundEnabled; changedFields.push('clickSoundEnabled'); }
  }
  if (patch.confineToScreen !== undefined) {
    if (typeof patch.confineToScreen !== 'boolean') return { ok: false, error: 'confineToScreen 必须是布尔' };
    if (!!cfg.confineToScreen !== patch.confineToScreen) { cfg.confineToScreen = patch.confineToScreen; changedFields.push('confineToScreen'); }
  }
  if (patch.font !== undefined) {
    const f = patch.font || {};
    const family = str(f.family, 'candy');
    const size = Number(f.size);
    const followPet = f.followPet !== false;
    if (FONTS.indexOf(family) < 0) return { ok: false, error: '字体种类不合法：' + family };
    if (!Number.isFinite(size) || size < 4 || size > 200) return { ok: false, error: '字体大小要填 4–200' };
    const old = cfg.font || {};
    if (old.family !== family || Number(old.size) !== size || old.followPet !== followPet) {
      cfg.font = { family: family, size: size, followPet: followPet };
      changedFields.push('font');
    }
  }

  const after = JSON.stringify(target);
  if (!changedFields.length && before === after) {
    return { ok: true, changed: false, file: files.userFile, changedFields: [], petId: petId };
  }
  try {
    writeAtomic(files.userFile, JSON.stringify(cfg, null, 2) + '\n', files.backupFile);
  } catch (e) {
    return { ok: false, error: '写 main-config.jsonc 失败：' + String((e && e.message) || e), changedFields: changedFields, petId: petId };
  }
  return { ok: true, changed: true, file: files.userFile, backupFile: files.backupFile, changedFields: changedFields, petId: petId };
}

module.exports = { snapshot, save, configPaths, DISPLAYS, CORNERS, FONTS };
