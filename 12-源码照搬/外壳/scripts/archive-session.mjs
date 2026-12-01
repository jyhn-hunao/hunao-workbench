#!/usr/bin/env node
// archive-session.mjs —— 从**外面**把一条会话真正归档（= 写进 workspace.json 的 global.archivedSessionIds，
// 侧边栏里不再显示；工作台设置页「取消归档」可恢复）。
//
// 为什么需要它（2026-09-27 用户报）：让**会话自己**归档自己永远只成功一半 ——
//   引擎的 `session/rename` 会成功（标题变成「已归档 · X · 日期」），
//   但 `workspace/archiveSession` 会被拒（会话自己还在跑，活动没停）⇒ 结果"只改了个名字"。
//   ⇒ 正解就是从**另一条会话/脚本**里归档它（本工具干这个；switch-session.mjs / sessions.mjs --rotate 也是这么做的）。
//
// 用法：
//   node scripts\archive-session.mjs <会话id或标题>           只看计划（默认 dry-run）
//   node scripts\archive-session.mjs <会话id或标题> --go      真归档（带活动时自动 stopActivity 重试）
//   node scripts\archive-session.mjs --list                   列出：已归档 / 名字带「已归档」但没真归档的
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DSH_HOME = process.env.DSH_HOME || '<盘根>:\\software\\DSH全场景工作助手\\引擎\\.dsh';
// 端口真源：唯一实现在 工具\machine-config.mjs（env > 机器配置 > 默认），脚本里不再写字面量（2026-11-13）
import { port } from '../../工具/machine-config.mjs';
import { engineTokens } from '../../工具/engine-token.mjs';
const BASE = process.env.DSH_GUI_BASE || process.env.DSH_WEB_URL || ('http://127.0.0.1:' + port('dsh'));
const WS = path.join(DSH_HOME, 'storages', 'workspace.json');
const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--')));
const q = argv.filter((a) => !a.startsWith('--'))[0] || '';

const say = (s) => console.log(s);
const readWs = () => JSON.parse(fs.readFileSync(WS, 'utf8'));
const archivedIds = () => new Set((readWs().global || {}).archivedSessionIds || []);

// token：壳 spawn 子脚本时注入 DSH_TOKEN（2026-11-14 起日志里的 token 已打码，只能当兜底）
function findToken() {
  const toks = engineTokens(path.join(root, 'server.log'), '');
  return toks[0] || '';
}

async function connect() {
  const t = findToken();
  if (!t) throw new Error('拿不到 token（GUI 没在跑？或者 server.log 里没有 ?token=）');
  const r = await fetch(BASE + '/?token=' + t, { redirect: 'manual' });
  const cookie = (r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')])
    .filter(Boolean).map((c) => c.split(';')[0]).join('; ');
  if (!cookie) throw new Error('拿不到 cookie（token 过期？）');
  return async (method, args) => {
    const res = await fetch(BASE + '/api/' + method, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId: 'r1', method, payload: { args } }),
    });
    const txt = await res.text();
    let j = null; try { j = JSON.parse(txt); } catch (e) { /* 非 JSON */ }
    return { status: res.status, j, t: txt };
  };
}

// 会话清单（标题 + id）：用 sessions.mjs 的 **--json**，不再解析人看的表格行。
// 2026-11-12 用户报「归档名变成 D:\…」：表格第 2 列是 cwd，旧解析按多空格切分取第 2 段
//   ⇒ 标题恒等于 cwd，改名就成了「已归档 · D:\… · 日期」。表格列顺序还会变，JSON 才是契约。
async function listSessions() {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, [path.join(root, 'scripts', 'sessions.mjs'), '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 32 << 20 });
  const list = JSON.parse(out);
  if (!Array.isArray(list)) throw new Error('sessions.mjs --json 没返回数组');
  return list.map((s) => {
    const raw = String(s.id || '');
    return { id: raw.startsWith('session-') ? raw : 'session-' + raw, title: String(s.title || '').trim() };
  }).filter((s) => s.id !== 'session-');
}

(async () => {
  const arch = archivedIds();
  const all = await listSessions();

  if (flags.has('--list') || !q) {
    const renamedNotArchived = all.filter((s) => /^已归档\s*·/.test(s.title) && !arch.has(s.id));
    // 2026-11-12：反向核对 —— 台账已归档、标题却还是原名（以前只有「改名没归档」这一向，
    //   于是「真归档但标题没变」会被误读成没归档）。两边都列，口径才统一。
    const archivedNotRenamed = all.filter((s) => arch.has(s.id) && !/^已归档\s*·/.test(s.title));
    say('真归档（侧边栏看不到）：' + arch.size + ' 条');
    say('名字带「已归档」但**没真归档**：' + renamedNotArchived.length + ' 条');
    renamedNotArchived.forEach((s) => say('  ✗ ' + s.id + '  ' + s.title));
    say('台账已归档但**标题没带「已归档」**：' + archivedNotRenamed.length + ' 条' + (archivedNotRenamed.length > 8 ? '（列前 8）' : ''));
    archivedNotRenamed.slice(0, 8).forEach((s) => say('  · ' + s.id + '  ' + s.title));
    if (!q) say('\n用法：node scripts\\archive-session.mjs <会话id或标题> [--go]');
    return;
  }

  const hit = all.find((s) => s.id === q) || all.find((s) => (s.title || '').includes(q));
  if (!hit) { say('找不到会话：' + q); process.exit(2); }
  if (arch.has(hit.id)) { say('它已经是真归档状态 ✓ 不用动：' + hit.id); return; }
  say('目标：' + hit.id + '  「' + hit.title + '」');
  if (!flags.has('--go')) { say('\n（dry-run：加 --go 才归档）'); return; }

  const rpc = await connect();
  // 2026-11-11：老格式会话 id 没有 session- 前缀（例 199809da-…），引擎按**裸 id** 认人。
  //   上面 listSessions() 会把裸 id 统一补成 session-… ⇒ 必须两个形态都试，否则永远 session/not-found。
  const tryIds = [hit.id];
  if (hit.id.startsWith('session-')) tryIds.push(hit.id.slice('session-'.length));
  let r = null, used = hit.id, notFound = false;
  for (const sid of tryIds) {
    used = sid;
    r = await rpc('workspace/archiveSession', { request: { sessionId: sid } });
    // 引擎对未知会话回 **HTTP 200 + ok:false**（error.code=session/not-found）⇒ 不能只看状态码
    notFound = String(r.t || '').includes('session/not-found');
    if (r.status !== 200 && !notFound) {
      say('第一次没成（HTTP ' + r.status + '）⇒ 带 stopActivity 重试');
      r = await rpc('workspace/archiveSession', { request: { sessionId: sid, stopActivity: true } });
    }
    if (!notFound) break;
    if (sid !== tryIds[tryIds.length - 1]) say('  ↻ 引擎不认 ' + sid + '（session/not-found）⇒ 换裸 id 再试');
  }
  const ok = r.status === 200 && (archivedIds().has(used) || archivedIds().has(hit.id));
  say((ok ? '✓ 已真归档' : '✗ 归档失败（HTTP ' + r.status + '）') + '：' + used + (ok ? '（设置页「取消归档」可恢复）' : ' ' + String(r.t).slice(0, 160)));
  // 2026-11-12（用户拍板）：归档成功后统一改名，与轮换归档的口径一致
  //   ⛔ 改名失败**不影响**「已归档」这个事实（台账已经写进去了）⇒ 分开报，别把两者混成一句
  if (ok && !/^已归档\s*·/.test(hit.title || '')) {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const day = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
    // 2026-11-12：与 sessions.mjs 轮换归档同一口径 —— 同一天多次归档要能区分，加 HHmm。
    const hhmm = p(d.getHours()) + p(d.getMinutes());
    const rawBase = String(hit.title || '').trim();
    // 2026-11-12 防再犯：标题若已经是路径（历史 bug 留下的），别把路径再写进归档名，退回用会话 id
    const base = (!rawBase || /^[A-Za-z]:[\\/]/.test(rawBase)) ? used : rawBase;
    const archTitle = '已归档 · ' + base + ' · ' + day + ' ' + hhmm;
    try {
      const rn = await rpc('session/rename', { request: { sessionId: used, title: archTitle } });
      if (rn.status === 200) say('  ✓ 已改名：' + archTitle + '（归档状态不受影响）');
      else say('  ⚠ 归档已生效，但改名失败（HTTP ' + rn.status + '）：标题仍是「' + base + '」');
    } catch (e) {
      say('  ⚠ 归档已生效，但改名异常：' + ((e && e.message) || e) + '（标题仍是「' + base + '」）');
    }
  }
  process.exit(ok ? 0 : 1);
})().catch((e) => { say('出错：' + e.message); process.exit(1); });
