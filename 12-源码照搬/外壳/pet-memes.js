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
let cache = { at: 0, key: '', entries: [] };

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

/** 扫目录 + 描述表，返回 [{name, file, desc}]；名字一律归到正常中文。 */
function list() {
  const dir = memesDir();
  let stat = null;
  try { stat = fs.statSync(dir); } catch (e) { return []; /* 可静默：图库目录不存在 = 没配图库，调用方本来就要退回纯文字 */ }
  const key = dir + '|' + stat.mtimeMs;
  if (cache.key === key && Date.now() - cache.at < TTL_MS) return cache.entries;

  const descs = descriptions();
  // 乱码名 → 正常名 的反查表，避免每张图都遍历描述表。
  const reverse = new Map();
  for (const name of Object.keys(descs)) reverse.set(garbledName(name), name);

  let files = [];
  try { files = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return []; /* 可静默：目录刚好被删/无权限，按空图库处理；status 会显示 0 张 */ }
  const out = [];
  for (const ent of files) {
    if (!ent || !ent.isFile() || !IMAGE_RE.test(ent.name)) continue;
    const base = ent.name.replace(IMAGE_RE, '');
    const name = reverse.get(base) || base;
    out.push({
      name: name,
      file: path.join(dir, ent.name),
      desc: descs[name] || ''
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  // 上游包里有同一张图存在两份（正常名 + 乱码名）的情况，归到同名后去重，避免提示词里出现重名。
  const seen = new Set();
  const unique = [];
  for (const item of out) {
    if (seen.has(item.name)) continue;
    seen.add(item.name);
    unique.push(item);
  }
  cache = { at: Date.now(), key: key, entries: unique };
  return unique;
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

/** 分类摘要，给 qq-capability 的 status / 图库分类用。 */
function summary() {
  const entries = list();
  return {
    dir: memesDir(),
    total: entries.length,
    categories: entries.length ? [{ name: 'dsh-pet', count: entries.length }] : []
  };
}

module.exports = {
  petRoot,
  memesDir,
  list,
  resolve,
  examples,
  summary,
  garbledName
};
