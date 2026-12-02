'use strict';
// sticker-service.js（2026-12-02）—— 表情包公共层：图库 + 选图 + 生图
//
// 定位：表情包是「所有通道通用」的能力，不绑定某一个通道。谁要用谁调这一层：
//   · 图库两个根（工作台自己生成/导入的优先，dsh-pet 内置池兜底）；
//   · 生图统一走千问（qwen-image.js），落进 data\stickers\<分类>，生成完自动进图库；
//   · 通道只负责把选中的文件发出去（QQ 走闸门、微信走内核表情队列、飞书明确不支持）。
//
// 目录：
//   data\stickers\<分类>\*.png   可写：生成 / 导入的图
//   桌宠\dsh-pet\assets\memes    只读：内置 27 张（带适用场景描述）

const fs = require('fs');
const path = require('path');
const petMemes = require('./pet-memes');
const qwenImage = require('./qwen-image');

// 图库根只认 pet-memes 一处算法（DSH_SHELL_DATA 或 外壳\data + stickers），别在这里再写一遍。
const ROOT = petMemes.workbenchRoot();
const DEFAULT_CATEGORY = '工作台';

/** 分类名只当目录名用：去路径分隔符与控制字符，空则回默认。 */
function safeCategory(value) {
  const s = String(value || '').replace(/[\\/:*?"<>|\r\n\x00-\x1f]/g, '').trim().slice(0, 20);
  return s || DEFAULT_CATEGORY;
}

function categoryDir(category) {
  return path.join(ROOT, safeCategory(category));
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 图库全量（两个根合并，工作台自己的图优先占名）。 */
function list() {
  return petMemes.list();
}

/** 选图：名称全等 → 名称包含 → 描述包含 → 情境重叠；都没中返回 null。 */
function pick(label, situation) {
  return petMemes.resolve(label, situation);
}

/**
 * 随机挑 n 张图（QQ / 微信共用的「从图库挑几张」）。
 * category 指定时只从该分类挑；不指定则全库挑。
 * 返回完整条目 [{name, file, category}] —— 一定要带 category：
 * 微信内核只能按分类发（不能指定文件），同分类多张时由内核自己挑一张，
 * 所以 file 只对能收文件的通道（QQ 群）有约束力，微信只保证「同一分类」。
 */
function pickRandom(count, category) {
  const n = Math.max(1, Math.min(8, Number(count) || 4));
  // 分类名先过 safeCategory，和 generate 的落盘目录同一套清洗，否则「惊讶/」这类输入永远对不上。
  const raw = String(category || '').trim();
  const cat = raw ? safeCategory(raw) : '';
  const pool = (cat ? list().filter((e) => e.category === cat) : list()).slice();
  const out = [];
  while (out.length < n && pool.length) {
    out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  }
  return out;
}

/** 生图提示词：固定模板 + 情绪词，保证风格一致、不写字。 */
function promptFor(label) {
  const mood = String(label || '').replace(/[\\/:*?"<>|\r\n]/g, '').slice(0, 12) || '开心';
  return '生成一张聊天表情包：' + mood + '。Q版蓝发小女仆角色，夸张可爱的面部表情，纯白背景，正方形构图，线条干净，高对比度，不要文字、不要水印、不要边框。';
}

/**
 * 按情绪生成一套表情包，落进 data\stickers\<分类>。
 * @param {object} opts label / prompt / count / apiKey / baseUrl / model / category
 * @returns {Promise<{ok:true, category:string, files:string[]} | {ok:false, error:string, files?:string[]}>}
 */
async function generate(opts) {
  const o = opts || {};
  // Key / 地址 / 模型：调用方没传就从公共配置读一次，QQ / 微信 / AI 工具都不必自己解析配置。
  const cfg = qwenImage.readConfig();
  const apiKey = String(o.apiKey || cfg.apiKey || '').trim();
  const category = safeCategory(o.category);
  const dir = ensureDir(categoryDir(category));
  const label = String(o.label || '').trim();
  const prompt = String(o.prompt || '').trim() || promptFor(label);
  const r = await qwenImage.generateStickers({
    apiKey: apiKey,
    baseUrl: o.baseUrl || cfg.baseUrl,
    model: o.model || cfg.model,
    prompt: prompt,
    n: o.count || 4,
    dir: dir,
    prefix: label || category
  });
  if (!r.ok) return { ok: false, error: r.error, files: r.files || [] };
  // 新图刚落盘，索引必须立刻失效，否则 30 秒内 list() 看不到它。
  petMemes.invalidate();
  return { ok: true, category: category, files: r.files };
}

/** 复制一张图进某个分类（通道要求「目录里必须有一份」时用，比如微信内核）。 */
function importFile(file, category, name) {
  const src = String(file || '');
  if (!src || !fs.existsSync(src)) return { ok: false, error: '源文件不存在' };
  const dir = ensureDir(categoryDir(category));
  const base = String(name || path.basename(src, path.extname(src)))
    .replace(/[\\/:*?"<>|\r\n]/g, '')
    .slice(0, 40) || 'sticker';
  const dst = path.join(dir, base + path.extname(src));
  try {
    fs.copyFileSync(src, dst);
  } catch (e) {
    return { ok: false, error: '复制失败：' + String((e && e.message) || e) };
  }
  petMemes.invalidate();
  return { ok: true, file: dst, category: safeCategory(category) };
}

/** 图库概览：给界面和工具看（总数 / 分类 / 示例 / 生图是否可用）。 */
function status() {
  const entries = list();
  const cfg = qwenImage.readConfig();
  return {
    root: ROOT,
    dirs: [ROOT, petMemes.memesDir()],
    total: entries.length,
    categories: petMemes.summary().categories,
    qwen: { configured: !!cfg.apiKey, model: cfg.model, category: cfg.category },
    examples: entries.slice(0, 30).map((e) => ({ name: e.name, desc: e.desc, source: e.source, category: e.category }))
  };
}

module.exports = {
  ROOT,
  DEFAULT_CATEGORY,
  safeCategory,
  list,
  pick,
  pickRandom,
  generate,
  importFile,
  status
};
