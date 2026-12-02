'use strict';
// pet-memes.js（2026-12-02）—— 把 dsh-pet 的表情包池接成工作台图库
//
// 为什么复用 dsh-pet：图已经在包里（37 张 PNG，assets/config.jsonc 带每张的适用场景），
// 工作台原来那套 pet3d 图库已于 2026-11-23 随个性化形象移除，不再另养第二套。
//
// 文件名有个坑：上游 zip 解包会把部分中文名解成 GBK 乱码（「深度睡眠」→「娣卞害鐫＄湢」）。
// 这里不猜编码方向，用「正常名按 UTF-8 取字节、再按 GBK 解码」正推出乱码名去比对，
// 比反推编码稳，也不依赖第三方 iconv。
//
// 只读：不改 dsh-pet 目录，不落任何缓存文件；索引内存缓存 30 秒。

const fs = require('fs');
const path = require('path');
const { readJsonc } = require('./pet-process');

/** dsh-pet 运行目录（壳托管的那份，不是 fork 仓）。 */
function petRoot() {
  const env = String(process.env.DSH_PET_ROOT || '').trim();
  if (env) return env;
  // 源码版在 12-源码照搬\桌宠；安装版由 extraResources 放到 resources\桌宠。
  const candidates = [
    path.join(__dirname, '..', '桌宠', 'dsh-pet'),
    path.join(String(process.resourcesPath || ''), '桌宠', 'dsh-pet')
  ];
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    } catch (e) { /* 可静默：候选目录探测失败就换下一个候选 */ }
  }
  return candidates[0];
}

/** 表情包图片目录。 */
function memesDir() {
  return path.join(petRoot(), 'assets', 'memes');
}

/** 引擎数据目录（用户配置在这里，优先于包内的默认配置）。 */
function dshHome() {
  const env = String(process.env.DSH_HOME || '').trim();
  if (env) return env;
  return path.join(__dirname, '..', '引擎数据', '.dsh');
}

const IMAGE_RE = /\.(?:png|jpg|jpeg|gif|webp)$/i;
const TTL_MS = 30000;
// 只缓存结果，不缓存目录指纹：生成 / 导入后由调用方 invalidate() 立刻失效。
let cache = { at: 0, entries: [] };

/** 生成 / 导入新图后必须调它，否则 30 秒内 list() 看不到新文件。 */
function invalidate() {
  cache = { at: 0, entries: [] };
}

/** 正常中文名 → 它被 GBK 解码后的乱码名；算不出就回原名。 */
function garbledName(name) {
  try {
    const buf = Buffer.from(String(name || ''), 'utf8');
    return new TextDecoder('gbk', { fatal: false }).decode(buf);
  } catch (e) {
    return String(name || ''); /* 可静默：没有 GBK 解码器时按原名比对，最多漏掉乱码别名，不影响正常名匹配 */
  }
}

/** 合并描述表：包内默认 ← 用户配置覆盖。返回 { 名称: 描述 }。 */
function descriptions() {
  const out = {};
  const pack = readJsonc(path.join(petRoot(), 'assets', 'config.jsonc'));
  const memes = pack && pack.memes && typeof pack.memes === 'object' ? pack.memes : {};
  for (const key of Object.keys(memes)) {
    if (typeof memes[key] === 'string' && memes[key].trim()) out[key] = memes[key].trim();
  }
  const user = readJsonc(path.join(dshHome(), 'dsh-pet', 'main-config.jsonc'));
  const um = user && user.memes && typeof user.memes === 'object' ? user.memes : {};
  for (const key of Object.keys(um)) {
    if (typeof um[key] === 'string' && um[key].trim()) out[key] = um[key].trim();
  }
  return out;
}

/** 工作台自己的图库根（生成的 / 导入的图，按分类子目录放）。 */
function workbenchRoot() {
  return path.join(process.env.DSH_SHELL_DATA || path.join(__dirname, 'data'), 'stickers');
}

/** 扫一个平铺图片目录；reverse 把「乱码名」映射回正常名；category 是发送时要用的分类名。 */
function scanFlat(dir, descs, source, out, seen, reverse, category) {
  try { fs.statSync(dir); } catch (e) { return; /* 可静默：单个目录不存在就跳过，图库按其它根继续 */ }
  let files = [];
  try { files = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; /* 可静默：单目录读失败按空处理，status 会显示少图 */ }
  for (const ent of files) {
    if (!ent || !ent.isFile() || !IMAGE_RE.test(ent.name)) continue;
    const base = ent.name.replace(IMAGE_RE, '');
    const name = (reverse && reverse.get(base)) || base;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({
      name: name,
      file: path.join(dir, ent.name),
      desc: descs[name] || '',
      source: source,
      category: category
    });
  }
}

/** 扫目录 + 描述表，返回 [{name, file, desc, source}]。
 *  两个根：工作台自己 data\stickers\<分类>（生成的图，优先）+ dsh-pet assets\memes（内置池）。 */
function list() {
  if (cache.at && Date.now() - cache.at < TTL_MS) return cache.entries;
  const out = [];
  const seen = new Set();

  // 1. 工作台图库：分类子目录，用户自己生成/导入的优先占名。
  const root = workbenchRoot();
  let cats = [];
  try { cats = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e && e.isDirectory()).map((e) => path.join(root, e.name)); } catch (e) { cats = []; /* 可静默：没生成过图就没有这个目录，正常状态 */ }
  for (const dir of cats) scanFlat(dir, {}, 'workbench', out, seen, null, path.basename(dir));

  // 2. dsh-pet 池：描述表 + 乱码名反查；发送分类统一叫「工作台」。
  const descs = descriptions();
  const reverse = new Map();
  for (const name of Object.keys(descs)) reverse.set(garbledName(name), name);
  scanFlat(memesDir(), descs, 'dsh-pet', out, seen, reverse, '工作台');

  out.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  cache = { at: Date.now(), entries: out };
  return out;
}

/** 名称归一：去括号、空白、标点，便于「死掉了！」命中「死掉了」。 */
function norm(value) {
  return String(value || '')
    .replace(/[\s\[\]【】「」『』（）()、，,。.!！?？:：;；'"“”‘’]/g, '')
    .toLowerCase();
}

/** 两个短文本的字面相关度：按 2 字片段重叠数打分，够用且不引依赖。 */
function overlapScore(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return 0;
  if (x.includes(y) || y.includes(x)) return 100;
  let hit = 0;
  for (let i = 0; i < x.length - 1; i += 1) {
    if (y.includes(x.slice(i, i + 2))) hit += 1;
  }
  return hit;
}

/**
 * 选图。顺序：名称全等 → 名称互相包含 → 描述包含 → 描述与情境重叠最高。
 * 都不中返回 null：宁可退纯文字，也不随机发一张不搭的图。
 * @param {string} label 模型写的名称或关键词
 * @param {string} situation 触发这条回复的上下文（群消息 / 对话）
 */
function resolve(label, situation) {
  const entries = list();
  if (!entries.length) return null;
  const want = norm(label);
  if (!want) return null;

  let hit = entries.find((e) => norm(e.name) === want);
  if (hit) return hit;

  hit = entries.find((e) => norm(e.name).includes(want) || want.includes(norm(e.name)));
  if (hit) return hit;

  hit = entries.find((e) => norm(e.desc).includes(want));
  if (hit) return hit;

  let best = null;
  let bestScore = 0;
  for (const e of entries) {
    const score = overlapScore(e.desc, situation);
    if (score > bestScore) { bestScore = score; best = e; }
  }
  return bestScore >= 2 ? best : null;
}

/** 给提示词用的示例名（优先带描述的），限制条数避免撑爆预算。 */
function examples(limit) {
  const n = Math.max(1, Number(limit) || 10);
  const entries = list();
  const withDesc = entries.filter((e) => e.desc);
  const picked = (withDesc.length ? withDesc : entries).slice(0, n);
  return picked.map((e) => e.name);
}

/** 分类摘要，给 qq-capability 的 status / 图库分类用（两个根各算一类）。 */
function summary() {
  const entries = list();
  const root = workbenchRoot();
  const cats = [];
  try {
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (!ent || !ent.isDirectory()) continue;
      const dir = path.join(root, ent.name);
      let n = 0;
      try { n = fs.readdirSync(dir).filter((f) => IMAGE_RE.test(f)).length; } catch (e) { n = 0; /* 可静默：单个分类读失败按 0 张算 */ }
      if (n) cats.push({ name: ent.name, count: n });
    }
  } catch (e) { /* 可静默：还没生成过图就没有这个目录，正常状态 */ }
  const petCount = entries.filter((e) => e.source === 'dsh-pet').length;
  if (petCount) cats.push({ name: 'dsh-pet', count: petCount });
  return {
    root: root,
    petDir: memesDir(),
    total: entries.length,
    categories: cats
  };
}

module.exports = {
  petRoot,
  memesDir,
  workbenchRoot,
  invalidate,
  list,
  resolve,
  examples,
  summary,
  garbledName
};
