#!/usr/bin/env node
// project-manage.mjs —— 项目登记的改名 / 别名 / 取消登记（功能台 → 项目 的界面入口，2026-12-01）
//
// 为什么单独一条：壳的「项目 ▾」按钮 2026-12-01 下线后，改名 / 别名 / 取消登记的数据接口还在
//   （project-switch.js 的 saveProject / unregister），但用户没有任何入口，只能手改 项目.json。
//
// 用法：
//   node 外壳\scripts\project-manage.mjs 列
//   node 外壳\scripts\project-manage.mjs 改名 --从 mlw --到 米乐网 [--别名 米乐,mlw] [--dry]
//   node 外壳\scripts\project-manage.mjs 取消 --名 mlw [--yes]
//
// 口径：
//   · 项目只是 pinTarget 定位：三条命令都不动 sessionId，不换会话；
//   · 改名会同步 项目.json / 各场景 pinTarget / 项目记忆文件名；
//   · 取消登记只删登记：磁盘目录、项目记忆文件都留着，重接即可恢复；
//   · 取消不带 --yes 时只打印「会清掉哪些场景的定位」，不写盘。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));       // 外壳\scripts
const SHELL = path.resolve(HERE, '..');
const PROJECT = path.resolve(SHELL, '..');
const DSH_HOME = process.env.DSH_HOME || path.join(PROJECT, '引擎数据', '.dsh');
const SCEN_DIR = path.join(SHELL, 'scenarios');

const pj = require('../project-switch.js');
const fsx = {
  // 与 main.js 的 FSX 同一套：database.js 的原子写要 writeText / rename / unlink
  readText: (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; } },
  writeText: (p, t) => { fs.writeFileSync(p, t, 'utf8'); },
  exists: (p) => { try { return fs.existsSync(p); } catch (e) { return false; } },
  isDir: (p) => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } },
  readDir: (p) => { try { return fs.readdirSync(p); } catch (e) { return []; } },
  readText: (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; } },
  rename: (a, b) => fs.renameSync(a, b),
  unlink: (p) => fs.unlinkSync(p),
};
const svc = pj.createService({ scenariosDir: SCEN_DIR, dshHome: DSH_HOME, exclude: [SHELL, PROJECT], fsx });

const argv = process.argv.slice(2);
const cmd = argv[0] || '列';
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const has = (k) => argv.includes(k);

// 1. 列项目（也是功能台这张卡的状态探针）
function rows() {
  const r = svc.list('code-dev', 'cd-ai');
  if (!r || !r.ok) { console.error(r && r.err ? r.err : '读不到项目列表'); process.exit(1); }
  return r.projects || [];
}
// 按名字或别名找一条（找不到就把现有项目打出来，别让人猜）
function pick(needle, list) {
  const n = String(needle || '').trim();
  const hit = list.filter((p) => p.name === n || (p.aliases || []).indexOf(n) >= 0)[0];
  if (hit) return hit;
  console.error('没有这个项目：' + (n || '（空）'));
  console.error('现有：' + list.map((p) => p.name).join(' / '));
  process.exit(2);
}
// 哪些场景的面板正定位在这个项目上（取消登记会清掉这些定位）
function scenesPinnedTo(names) {
  const out = [];
  for (const f of fsx.readDir(SCEN_DIR)) {
    if (!/\.json$/i.test(f)) continue;
    const doc = (() => { try { return JSON.parse(fs.readFileSync(path.join(SCEN_DIR, f), 'utf8')); } catch (e) { return null; } })();
    if (!doc || !Array.isArray(doc.panels)) continue;
    for (const p of doc.panels) {
      const pin = Array.isArray(p.pinTarget) ? String(p.pinTarget[0] || '') : '';
      if (pin && names.indexOf(pin) >= 0) out.push(String(doc.name || f) + ' · ' + String(p.id || ''));
    }
  }
  return out;
}

if (cmd === '列') {
  const list = rows();
  console.log('已登记项目：' + list.length + ' 个');
  for (const p of list) {
    const ali = (p.aliases || []).length ? '（别名 ' + p.aliases.join(' / ') + '）' : '';
    console.log('  ' + (p.current ? '★ ' : '  ') + p.name + ali + '  ' + String(p.root || ''));
  }
  console.log('★ = 程序开发当前项目；改当前项目请直接在对话窗口左侧切目录');
  process.exit(0);
}

if (cmd === '改名') {
  const from = val('--从', '');
  const to = val('--到', '');
  if (!from || !to) { console.error('用法：project-manage.mjs 改名 --从 <原项目名> --到 <新名字> [--别名 a,b] [--dry]'); process.exit(2); }
  const list = rows();
  const hit = pick(from, list);
  const aliases = val('--别名', null);
  const pin = scenesPinnedTo([hit.name].concat(hit.aliases || []));
  console.log('改名：' + hit.name + ' → ' + to + (aliases != null ? '（别名 ' + aliases + '）' : ''));
  console.log('目录：' + hit.root);
  console.log('会同步：项目.json / 项目记忆文件名' + (pin.length ? ' / 这些面板的 pinTarget：' + pin.join('、') : ''));
  if (has('--dry')) { console.log('（--dry：只看了会改什么，没有写盘）'); process.exit(0); }
  const r = svc.saveProject({ root: hit.root, name: to, aliases: aliases == null ? undefined : aliases });
  if (!r || !r.ok) { console.error('没改成：' + ((r && r.err) || '未知')); process.exit(1); }
  console.log('✓ 已改：' + hit.name + ' → ' + to);
  if (r.warnings && r.warnings.length) console.log('⚠ ' + r.warnings.join('；'));
  process.exit(0);
}

if (cmd === '取消') {
  const name = val('--名', '');
  if (!name) { console.error('用法：project-manage.mjs 取消 --名 <项目名或别名> [--yes]'); process.exit(2); }
  const list = rows();
  const hit = pick(name, list);
  const pin = scenesPinnedTo([hit.name].concat(hit.aliases || []));
  console.log('取消登记：' + hit.name + '（' + hit.root + '）');
  console.log('只删登记：磁盘目录、项目记忆文件都留着，重接一次即可恢复。');
  console.log(pin.length ? '会清掉这些面板的定位：' + pin.join('、') : '没有面板定位在这个项目上。');
  if (!has('--yes')) { console.log('确认无误就加 --yes 再跑一次。'); process.exit(0); }
  const r = svc.unregister({ root: hit.root });
  if (!r || !r.ok) { console.error('没取消成：' + ((r && r.err) || '未知')); process.exit(1); }
  console.log('✓ 已取消登记：' + (r.removed && r.removed.name || hit.name));
  if (r.warnings && r.warnings.length) console.log('⚠ ' + r.warnings.join('；'));
  process.exit(0);
}

console.error('未知命令：' + cmd + '（可用：列 / 改名 / 取消）');
process.exit(2);
