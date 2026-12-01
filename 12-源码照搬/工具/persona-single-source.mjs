#!/usr/bin/env node
// @功能台 {"name":"人格单一真源","group":"记忆","freq":"偶尔","plain":"扫每轮会进上下文的注入源，找第二份人格描述","why":"同一个 agent 在两个工位说话不一样，用户第一眼就能听出来；真源只该有一处","label":"人格单一真源"}
/**
 * persona-single-source.mjs —— 找「第二份人格描述」（V1 迭代 L1 的验收脚本）
 *
 * 为什么要有它：人格卡的真源只有一处 —— `外壳\data\pet\设置.json` 的 `persona`。
 *   一旦有人在场景私有记忆 / 定位卡 / 技能里又写一遍「你是饭团，要这么说话」，
 *   两处就会各自漂移：同一个 agent 在程序开发说一套、在生活说另一套，用户听得出来。
 *   这里把「又写了一遍」变成一次 exit 1，而不是靠人翻文件发现。
 *
 * 判据：只认「定义句式」，不认「提到名字」。
 *   场景名就叫「胡闹的大肥鱼」，名字满仓都是，光匹配名字等于天天误报。
 *   所以只匹配「你就是 X / 名字叫 X / 语气要短句 / 慢热」这类**规定人格**的写法。
 *
 * 用法：
 *   node 12-源码照搬\工具\persona-single-source.mjs           0 命中 exit 0，有疑似 exit 1
 *   node 12-源码照搬\工具\persona-single-source.mjs --json    机器读
 *   node 12-源码照搬\工具\persona-single-source.mjs --all     连归档 / 历史 / 决策一起扫（考古用，会很多）
 *
 * 口径：这里报的是「疑似」。命中的行要人看一眼 —— 是历史记录就归档，是有效期就删，别直接判定违规。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));   // 12-源码照搬\工具
const ROOT = path.resolve(HERE, '..');                       // 12-源码照搬
const DSH = path.join(ROOT, '引擎数据', '.dsh');
const TRUTH = path.join(ROOT, '外壳', 'data', 'pet', '设置.json');

const JSON_OUT = process.argv.includes('--json');
const SCAN_ALL = process.argv.includes('--all');

// 判据：定义句式，四条足够。
// ⛔ 不要把「饭团」「大肥鱼」单独当特征 —— 场景名与 B 站系列名都含它，会满屏误报。
const RULES = [
  { id: '定义身份', re: /你就是[^。\n]{0,12}(饭团|大肥鱼)/ },
  { id: '定义名字', re: /(名字叫|名字是|自称|叫做)[^。\n]{0,8}饭团/ },
  { id: '定义语气', re: /(语气|口吻|说话方式|说话风格)[^。\n]{0,12}(短句|淡一点|不撒娇|不感叹|别装|不要)/ },
  { id: '复述性格', re: /慢热|不装可爱|不卖惨/ },
];

// 每轮真会进上下文的地方；不在这里的文件（doc / 编号板块 / 归档）不算注入源。
const SOURCES = [
  () => [path.join(DSH, 'AGENTS.md')],
  () => mdIn(path.join(DSH, 'standards', 'cards')),
  () => mdIn(path.join(DSH, 'standards', 'specs')),
  () => mdIn(path.join(DSH, 'skills'), 2),
  () => mdIn(path.join(ROOT, '插件'), 2).filter((p) => !/说明\.md$/i.test(p)),   // 说明.md 是文档，会引述注入块，不算定义
  () => mdIn(path.join(ROOT, '外壳', 'scenarios')),                          // *-context.md
  () => sceneMemoryFiles(),                                                  // 各工位私有记忆 / 面板交接 / 共享记忆
];

// 工具生成的元数据卡：由 stamp / scene-memory.mjs 全量重写，本来就不该有人格描述。
const GENERATED = new Set(['身份卡.md', '场景画像.md', '_文件索引.md', '_近期.md', 'README.md']);
// 历史与归档：只在 --all 时扫，平时它不是「现在的第二份人格」。
const HISTORY = /[\\/](归档|历史|日记|决策|定论|坑|错|待复盘)[\\/]/;

function mdIn(dir, depth = 1) {
  const out = [];
  const walk = (d, left) => {
    let list = [];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (left > 1) walk(p, left - 1); continue; }
      if (e.name.toLowerCase().endsWith('.md')) out.push(p);
    }
  };
  walk(dir, depth);
  return out;
}

function sceneMemoryFiles() {
  const base = path.join(DSH, '场景记忆');
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { return out; }
  for (const d of dirs) {
    const dir = path.join(base, d.name);
    for (const name of ['场景私有记忆.md']) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) out.push(p);
    }
    out.push(...mdIn(path.join(dir, '面板交接'), 1));
    if (d.name === '_共享记忆') out.push(...mdIn(dir, 1));
  }
  return out;
}

function uniq(list) {
  return [...new Set(list.map((p) => path.resolve(p)))];
}

function relOf(p) {
  return path.relative(ROOT, p).replace(/\//g, '\\');
}

function scan(files) {
  const hits = [];
  for (const f of files) {
    const name = path.basename(f);
    if (GENERATED.has(name)) continue;
    const rel = relOf(f);
    if (!SCAN_ALL && HISTORY.test(rel)) continue;
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      for (const r of RULES) {
        if (!r.re.test(line)) continue;
        hits.push({ file: rel, line: i + 1, rule: r.id, text: line.trim().slice(0, 160) });
        break;   // 一行只报一次，别让一条命中刷三遍
      }
    }
  }
  return hits;
}

function readTruth() {
  try {
    const j = JSON.parse(fs.readFileSync(TRUTH, 'utf8'));
    const p = j && j.persona;
    if (!p || typeof p !== 'object') return { ok: false, fields: 0, name: '' };
    const keys = ['identity', 'personality', 'speech', 'reactions', 'counterExamples', 'care', 'never'];
    return { ok: true, fields: keys.filter((k) => String(p[k] || '').trim()).length, name: String(p.name || '') };
  } catch { return { ok: false, fields: 0, name: '' }; }
}

function main() {
  const files = uniq(SOURCES.flatMap((fn) => fn()));
  const truth = readTruth();
  const hits = scan(files);

  if (JSON_OUT) {
    console.log(JSON.stringify({ truth, scanned: files.length, hits }, null, 2));
    process.exit(hits.length ? 1 : 0);
  }

  console.log('人格单一真源 · ' + new Date().toLocaleString('zh-CN', { hour12: false }));
  console.log('  真源  ' + relOf(TRUTH) + (truth.ok ? ' → persona ' + truth.fields + ' 段（' + truth.name + '）' : ' → ⚠ 读不到 persona'));
  console.log('  扫描  ' + files.length + ' 个注入源文件' + (SCAN_ALL ? '（含归档 / 历史 / 决策）' : ''));
  console.log('');

  if (!truth.ok) {
    console.log('✗ 真源读不到：检查 外壳\\data\\pet\\设置.json 存在且有 persona 对象');
    process.exit(1);
  }
  if (!hits.length) {
    console.log('✓ 0 处疑似第二份人格描述');
    process.exit(0);
  }
  console.log('✗ 疑似第二份人格描述 ' + hits.length + ' 处（看一眼：历史记录就归档，有效就并回真源）');
  for (const h of hits) {
    console.log('  - ' + h.file + ':' + h.line + ' [' + h.rule + ']');
    console.log('      ' + h.text);
  }
  process.exit(1);
}

main();
