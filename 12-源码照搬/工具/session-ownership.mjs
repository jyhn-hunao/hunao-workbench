#!/usr/bin/env node
// @功能台 {"name":"会话归属表","group":"场景","freq":"按需","plain":"列出/查询/登记/清理「这条会话属于哪个工位、哪个目录」的唯一账本：列表、查一条、按场景查、迁移旧账、清理过期。","why":"同一件事原来记在四处（场景 json / 当前场景 seats / 引擎会话库 / 渲染层内存），切一次只改一两处，其余靠轮询与标题猜；收敛成一张表后只认它。","label":"对话归属"}
//
// session-ownership.mjs —— 一张表的命令行入口（2026-12-01 · 架构收敛第一步）
//
// 方案：08-升级与改造清单\会话归属表-架构收敛方案-2026-12-01.md
//
// 用法：
//   node 12-源码照搬\工具\session-ownership.mjs                     列表
//   node 12-源码照搬\工具\session-ownership.mjs 列 --json            JSON 输出
//   node 12-源码照搬\工具\session-ownership.mjs 查 <sessionId>       查一条（也可只给尾 8 位）
//   node 12-源码照搬\工具\session-ownership.mjs 按场景 code-dev      这个工位挂了哪些会话
//   node 12-源码照搬\工具\session-ownership.mjs 登记 --会话 <id> --场景 code-dev [--面板 cd-ai] [--目录 <path>] [--项目 mlw] [--主]
//   node 12-源码照搬\工具\session-ownership.mjs 移除 <sessionId>
//   node 12-源码照搬\工具\session-ownership.mjs 迁移                 从 scenarios + 当前场景.json 灌表（幂等，只补空）
//   node 12-源码照搬\工具\session-ownership.mjs 清理 [--天 60]       删非主会话且 N 天没确认的行

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..');                 // 12-源码照搬
const SHELL = path.join(PROJECT, '外壳');
const DSH_HOME = process.env.DSH_HOME || path.join(PROJECT, '引擎数据', '.dsh');
const requireCJS = createRequire(import.meta.url);

const { createStore } = requireCJS(path.join(SHELL, 'session-ownership.js'));
const createSceneAbilities = requireCJS(path.join(SHELL, 'scene-capability.js'));

// 1) 数据面注入的薄 fs：工具侧走真磁盘，与 main.js 的 FSX 同口径
const FSX = {
  readText: function (p) { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; } },
  writeText: function (p, t) { fs.writeFileSync(p, t, 'utf8'); },
  exists: function (p) { try { return fs.existsSync(p); } catch (e) { return false; } },
  readDir: function (p) { try { return fs.readdirSync(p); } catch (e) { return []; } },
  rename: function (a, b) { fs.renameSync(a, b); },
  unlink: function (p) { fs.unlinkSync(p); },
};

// 2) 场景记忆目录名（中文）由 scene-capability.js 现算，不手写
const sceneAbil = createSceneAbilities({ dataDir: path.join(SHELL, 'data'), dshHome: DSH_HOME });

const store = createStore({
  fsx: FSX,
  scenesDir: path.join(SHELL, 'scenarios'),
  activeFile: path.join(SHELL, 'data', '当前场景.json'),
  projectFile: path.join(DSH_HOME, '场景记忆', '_共享记忆', '项目.json'),
  sceneDirOf: function (id) {
    const r = sceneAbil.list(id);
    return (r && r.memoryDir) || '';
  },
  onWarn: function (m) { console.error('[警告] ' + m); },
});

function shortId(sid) {
  return String(sid || '').replace(/^session-/, '').slice(0, 8);
}

function fmtAt(at) {
  if (!at) return '-';
  const d = new Date(Number(at));
  const p = function (n) { return String(n).padStart(2, '0'); };
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

// 3) 输出：中文按 2 个宽度估算，够读即可，不做像素级对齐
function printRows(rows) {
  if (!rows.length) {
    console.log('（空表 —— 先跑一次：node 12-源码照搬\\工具\\session-ownership.mjs 迁移）');
    return;
  }
  const head = ['会话', '场景', '面板', '项目', '目录', '挂载', '主', '确认时间'];
  const body = rows.map(function (r) {
    return [
      shortId(r.sessionId),
      String(r.scene || '-'),
      String(r.panel || '-'),
      String(r.project || '-'),
      String(r.dir || '-'),
      String((r.refs || []).length) + ' 处',
      r.primary ? '是' : '',
      fmtAt(r.at),
    ];
  });
  const widths = head.map(function (h, i) {
    return body.reduce(function (m, line) { return Math.max(m, String(line[i] || '').length); }, h.length);
  });
  const pad = function (v, i) {
    const s = String(v || '');
    const w = (s.match(/[^\x00-\xff]/g) || []).length + s.length;
    return s + ' '.repeat(Math.max(0, widths[i] - w + 2));
  };
  console.log(head.map(pad).join(''));
  for (const line of body) console.log(line.map(pad).join(''));
  console.log('\n共 ' + body.length + ' 条；主会话 = 当前场景那条。');
}

// 4) 参数
const argv = process.argv.slice(2);
const cmd = (argv[0] && !argv[0].startsWith('--')) ? argv[0] : '列';
const rest = (argv[0] && !argv[0].startsWith('--')) ? argv.slice(1) : argv;
const asJson = argv.indexOf('--json') >= 0;
function opt(name, def) {
  const i = rest.indexOf('--' + name);
  if (i < 0) return def;
  const v = rest[i + 1];
  return v === undefined || v.startsWith('--') ? def : v;
}
const has = function (name) { return rest.indexOf('--' + name) >= 0; };

if (cmd === '列' || cmd === 'list') {
  const all = store.all();
  if (asJson) console.log(JSON.stringify(all, null, 2));
  else {
    console.log('表：' + store.file + (all.updatedAt ? '（更新于 ' + fmtAt(all.updatedAt) + '）' : '（还没写过）'));
    printRows(all.sessions);
  }
} else if (cmd === '查' || cmd === '的') {
  const key = String(rest[0] || '');
  if (!key) { console.error('用法：session-ownership.mjs 查 <sessionId | 尾 8 位>'); process.exit(2); }
  const all = store.all().sessions;
  const hit = key.startsWith('session-')
    ? all.find(function (r) { return r.sessionId === key; })
    : all.find(function (r) { return shortId(r.sessionId) === key; });
  if (!hit) {
    console.log('未归属：' + key);
    console.log('（查不到就是查不到 —— 不按标题猜、不拿旧 seats 兜）');
    process.exit(1);
  }
  console.log(JSON.stringify(hit, null, 2));
} else if (cmd === '按场景') {
  const scene = String(rest[0] || '');
  if (!scene) { console.error('用法：session-ownership.mjs 按场景 <sceneId>'); process.exit(2); }
  const rows = store.byScene(scene);
  if (asJson) console.log(JSON.stringify(rows, null, 2));
  else { console.log('场景 ' + scene + '：'); printRows(rows); }
} else if (cmd === '登记' || cmd === 'upsert') {
  const sid = opt('会话', opt('session', ''));
  if (!sid) { console.error('用法：session-ownership.mjs 登记 --会话 <sessionId> [--场景 id] [--面板 id] [--目录 path] [--项目 名] [--主]'); process.exit(2); }
  const patch = {};
  if (opt('场景', '')) patch.scene = opt('场景', '');
  if (opt('场景目录', '')) patch.sceneDir = opt('场景目录', '');
  if (opt('面板', '')) patch.panel = opt('面板', '');
  if (opt('目录', '')) patch.dir = opt('目录', '');
  if (opt('项目', '')) patch.project = opt('项目', '');
  if (has('主')) patch.primary = true;
  const r = store.upsert(sid, patch);
  if (!r.ok) { console.error('登记失败：' + r.err); process.exit(1); }
  console.log('已登记：' + JSON.stringify(r.session));
} else if (cmd === '移除' || cmd === 'remove') {
  const sid = String(rest[0] || opt('会话', ''));
  if (!sid) { console.error('用法：session-ownership.mjs 移除 <sessionId>'); process.exit(2); }
  const r = store.remove(sid);
  if (!r.ok) { console.error('移除失败：' + r.err); process.exit(1); }
  console.log(r.removed ? '已移除：' + sid : '表里没有这条，未改动：' + sid);
} else if (cmd === '迁移' || cmd === 'migrate') {
  const r = store.sync();
  if (!r.ok) { console.error('迁移失败：' + r.err); process.exit(1); }
  console.log('迁移完成：新增 ' + r.added + ' 条，补空 ' + r.filled + ' 条，表内共 ' + r.total + ' 条。');
  printRows(store.all().sessions);
} else if (cmd === '清理' || cmd === 'cleanup') {
  const days = Number(opt('天', 60));
  const r = store.cleanup(days);
  if (!r.ok) { console.error('清理失败：' + r.err); process.exit(1); }
  console.log('清理完成：删掉 ' + r.removed + ' 条（非主会话且超过 ' + days + ' 天没确认）。');
} else {
  console.error('未知子命令：' + cmd);
  console.error('可用：列 / 查 / 按场景 / 登记 / 移除 / 迁移 / 清理');
  process.exit(2);
}
