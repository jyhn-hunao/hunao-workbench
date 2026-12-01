#!/usr/bin/env node
// @功能台 {"name":"桌宠上游监控","group":"pet","freq":"daily","plain":"查 dsh-pet 上游仓库有没有新的形象/动作素材；只看 assets/webm 与形象图，不碰代码","why":"本地源码改过，不能整分支更新；先把相关素材列出来 / 可选暂存，避免把上游代码覆盖本地适配","label":"查上游"}
// pet-upstream-monitor.mjs —— 本地 dsh-pet 是带修改的 vendored 源码，上游不能直接 pull。
// 本脚本只做三件事：
//   1. 用 GitHub API 读 PC2005-cloud/dsh-pet 的 main / 最新 tag；
//   2. 只筛「形象」和「动作」相关文件（assets/webm、assets/pic、logo、main-character、动作配置）；
//   3. 可选把相关素材下载到 桌宠\上游更新\<sha>\，不改本地文件。
//
// 用法：
//   node 工具\pet-upstream-monitor.mjs check [--json] [--since <ref>] [--base <ref>] [--stage] [--force]
//   node 工具\pet-upstream-monitor.mjs baseline [--json]       把当前 main 记为已看过，不下载
//   node 工具\pet-upstream-monitor.mjs check --auto           给壳的定时检查用：6 小时内不重复打 GitHub
//
// 真源与状态：
//   本地版本：桌宠\dsh-pet\package.json 的 version
//   状态：引擎数据\.dsh\dsh-pet\上游监控.json（运行态，不入库）
//   暂存：桌宠\上游更新\<sha8>\（可选，只有 --stage 才产生；已在 .gitignore 挡住）
//
// ⛔ 不自动覆盖本地任何文件；⛔ 不读 token 文件，只认环境变量 GITHUB_TOKEN / GH_TOKEN。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const LOCAL_DIR = path.join(ROOT, '桌宠', 'dsh-pet');
const STATE_FILE = path.join(ROOT, '引擎数据', '.dsh', 'dsh-pet', '上游监控.json');
const STAGE_ROOT = path.join(ROOT, '桌宠', '上游更新');
const REPO_SLUG = 'PC2005-cloud/dsh-pet';
const API = 'https://api.github.com';
const RAW = 'https://raw.githubusercontent.com';
const COOLDOWN_HOURS = 6;

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : null;
};

const APPEARANCE_RE = /^assets\/(?:pic\/.+|logo\.png|main-character\.png|[^/]+\.(?:png|webp|jpg|jpeg|svg))$/i;
const MOTION_RE = /^assets\/webm\/.+\.webm$/i;
const MOTION_CONFIG_RE = /^assets\/config\.jsonc$/i;

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\r\n', 'utf8');
}

function localVersion() {
  const pkg = readJson(path.join(LOCAL_DIR, 'package.json'), {});
  return String(pkg.version || '0.0.0');
}

function localTag() {
  return 'v' + localVersion().replace(/^v/i, '');
}

function shortSha(s) {
  return String(s || '').slice(0, 7);
}

function localText(iso) {
  const ms = Date.parse(String(iso || ''));
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function rawUrl(filePath, sha) {
  return RAW + '/' + REPO_SLUG + '/' + sha + '/' + String(filePath).split('/').map(encodeURIComponent).join('/');
}

function localPathOf(upstreamPath) {
  // 上游仓库根下是 dsh-pet/；本地 vendored 目录就是 dsh-pet 的根。
  const p = String(upstreamPath || '').replace(/\\/g, '/');
  const prefix = 'dsh-pet/';
  const rel = p.startsWith(prefix) ? p.slice(prefix.length) : p;
  if (rel.startsWith('/') || rel.split('/').includes('..')) return '';
  return rel;
}

function classify(file) {
  const rel = localPathOf(file.filename);
  if (!rel) return null;
  if (MOTION_RE.test(rel)) return { category: '动作', localPath: rel, stage: true };
  if (APPEARANCE_RE.test(rel)) return { category: '形象', localPath: rel, stage: true };
  if (MOTION_CONFIG_RE.test(rel)) return { category: '动作配置', localPath: rel, stage: false };
  return null;
}

async function gh(pathname, timeoutMs) {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs || 20000);
  try {
    const headers = {
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'luanyujia-workbench/dsh-pet-upstream-monitor',
    };
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch(API + pathname, { headers, signal: ac.signal });
    const body = await res.text();
    if (!res.ok) {
      let detail = body.slice(0, 300);
      try { detail = JSON.parse(body).message || detail; } catch (e) { /* 保留原文 */ }
      const reset = res.headers.get('x-ratelimit-reset');
      throw new Error('GitHub API ' + res.status + (detail ? '：' + detail : '') + (reset ? '（限额重置 ' + localText(new Date(Number(reset) * 1000).toISOString()) + '）' : ''));
    }
    return JSON.parse(body);
  } finally {
    clearTimeout(timer);
  }
}

async function latestMain() {
  const j = await gh('/repos/' + REPO_SLUG + '/commits/main');
  return {
    sha: j.sha,
    date: (j.commit && j.commit.committer && j.commit.committer.date) || '',
    message: ((j.commit && j.commit.message) || '').split('\n')[0],
  };
}

async function tags() {
  const j = await gh('/repos/' + REPO_SLUG + '/tags?per_page=100');
  return (Array.isArray(j) ? j : []).map((x) => ({
    name: x.name,
    sha: x.commit && x.commit.sha,
  })).filter((x) => x.name && x.sha);
}

async function compare(base, head) {
  const b = await gh('/repos/' + REPO_SLUG + '/compare/' + encodeURIComponent(base) + '...' + encodeURIComponent(head));
  return {
    status: b.status || 'unknown',
    ahead: Number(b.ahead_by) || 0,
    behind: Number(b.behind_by) || 0,
    total: Number(b.total_commits) || 0,
    commits: Array.isArray(b.commits) ? b.commits : [],
    files: Array.isArray(b.files) ? b.files : [],
  };
}

function relevantOf(files) {
  const out = [];
  for (const f of files || []) {
    const c = classify(f);
    if (!c) continue;
    out.push({
      category: c.category,
      path: c.localPath,
      upstreamPath: f.filename,
      status: String(f.status || 'modified'),
      additions: Number(f.additions) || 0,
      deletions: Number(f.deletions) || 0,
      stage: c.stage,
    });
  }
  return out;
}

function countByCategory(items) {
  const m = { 形象: 0, 动作: 0, 动作配置: 0 };
  for (const x of items || []) m[x.category] = (m[x.category] || 0) + 1;
  return m;
}

function upToDate(state, forced) {
  if (forced || !state || !state.lastCheckedAt) return false;
  const t = Date.parse(String(state.lastCheckedAt));
  return Number.isFinite(t) && Date.now() - t < COOLDOWN_HOURS * 3600000;
}

async function downloadStaged(items, sha, stageDir) {
  const ok = [];
  const failed = [];
  for (const x of items) {
    if (!x.stage || x.status === 'removed') continue;
    const target = path.join(stageDir, x.path);
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const res = await fetch(rawUrl(x.upstreamPath, sha), {
        headers: { 'User-Agent': 'luanyujia-workbench/dsh-pet-upstream-monitor' },
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(target, buf);
      ok.push({ path: x.path, bytes: buf.length });
    } catch (e) {
      failed.push({ path: x.path, error: String((e && e.message) || e) });
    }
  }
  return { ok, failed };
}

function markdown(doc, jsonMode) {
  if (jsonMode) return '';
  const lines = [];
  lines.push('桌宠上游监控 · ' + REPO_SLUG);
  lines.push('本地版本 ' + localTag() + ' · 上游 main ' + shortSha(doc.head.sha) + '（' + localText(doc.head.date) + '） · 最新 tag ' + (doc.latestTag || '—'));
  lines.push('');
  if (doc.firstRun) lines.push('上次检查：首次（以本地 ' + doc.baseRef + ' 为起点）');
  else lines.push('上次检查：' + shortSha(doc.sinceRef) + '（' + localText(doc.sinceDate) + '）');
  lines.push('自 ' + doc.baseRef + ' 起：' + doc.outstanding.commits + ' 个提交 / ' + doc.outstanding.files + ' 个文件；形象/动作相关 ' + doc.outstanding.relevant.length + ' 个');
  lines.push('自上次检查后：' + doc.newSince.commits + ' 个提交 / ' + doc.newSince.files + ' 个文件；形象/动作相关 ' + doc.newSince.relevant.length + ' 个');
  lines.push('');
  const rel = doc.outstanding.relevant;
  if (!rel.length) {
    lines.push('✓ 没有形象/动作相关更新；其余 ' + Math.max(0, doc.outstanding.files - rel.length) + ' 个代码/文档文件按你的要求忽略。');
  } else {
    lines.push('待人工看的形象/动作更新：');
    for (const x of rel) {
      lines.push('- [' + x.category + '] ' + x.path + ' · ' + x.status + (x.status === 'removed' ? '' : ' · ' + x.additions + ' 增 / ' + x.deletions + ' 删'));
    }
    if (doc.staged) lines.push('暂存目录：' + doc.staged.dir + (doc.staged.failed.length ? '（失败 ' + doc.staged.failed.length + ' 个）' : ''));
    if (!doc.staged && doc.stageRequested) lines.push('没有可暂存的形象/动作文件（配置 / 删除项不下载）。');
    if (!doc.staged && !doc.stageRequested) lines.push('只查不下载。要拿素材：node 工具\\pet-upstream-monitor.mjs check --stage');
  }
  if (doc.newSince.relevant.length && doc.outstanding.relevant.length > doc.newSince.relevant.length) {
    lines.push('');
    lines.push('注意：其中 ' + doc.newSince.relevant.length + ' 个是上次检查后新增，其余是之前就存在但还没合并的。');
  }
  return lines.join('\n');
}

async function main() {
  const cmd = argv[0] || 'check';
  if (!['check', 'baseline'].includes(cmd)) {
    console.error('用法：node 工具\\pet-upstream-monitor.mjs check [--json] [--since <ref>] [--stage] [--force] | baseline [--json]');
    process.exit(2);
  }
  const jsonMode = has('--json');
  const auto = has('--auto');
  const stage = has('--stage');
  const force = has('--force');
  const state = readJson(STATE_FILE, {}) || {};
  const version = localVersion();
  const defaultBase = localTag();

  if (cmd === 'baseline') {
    const head = await latestMain();
    const next = Object.assign({}, state, {
      lastSeenSha: head.sha,
      lastSeenAt: new Date().toISOString(),
      lastCheckedAt: new Date().toISOString(),
      baseVersion: version,
    });
    writeJson(STATE_FILE, next);
    const out = { ok: true, action: 'baseline', head, state: STATE_FILE };
    if (jsonMode) console.log(JSON.stringify(out, null, 2));
    else console.log('✓ 已把上游 main ' + shortSha(head.sha) + ' 记为已看过；之后只报新变化。');
    return;
  }

  if (auto && upToDate(state, force)) {
    const out = { ok: true, skipped: true, reason: 'cooldown', lastCheckedAt: state.lastCheckedAt || '', cooldownHours: COOLDOWN_HOURS };
    if (jsonMode) console.log(JSON.stringify(out, null, 2));
    return;
  }

  const head = await latestMain();
  let allTags = [];
  try { allTags = await tags(); } catch (e) { /* tag 读取失败不影响 main */ }
  const latestTag = allTags.length ? allTags[0].name : '';
  const localVersionTag = defaultBase;
  const baseRef = String(val('--base') || localVersionTag);
  const sinceRef = String(val('--since') || state.lastSeenSha || localVersionTag);
  let sinceDate = '';
  try {
    const c = await gh('/repos/' + REPO_SLUG + '/commits/' + encodeURIComponent(sinceRef));
    sinceDate = (c.commit && c.commit.committer && c.commit.committer.date) || '';
  } catch (e) { /* 非必要，失败就空着 */ }

  let outstanding;
  try {
    outstanding = await compare(baseRef, head.sha);
  } catch (e) {
    // 基准 tag 不存在时，退到 sinceRef；仍失败就把原因抛给调用方
    if (sinceRef !== baseRef) outstanding = await compare(sinceRef, head.sha);
    else throw e;
  }
  const newSince = sinceRef === head.sha ? { status: 'identical', commits: [], total: 0, files: [] } : await compare(sinceRef, head.sha);

  const outRelevant = relevantOf(outstanding.files);
  const newRelevant = relevantOf(newSince.files);
  const counts = countByCategory(outRelevant);

  let staged = null;
  const stageable = outRelevant.filter((x) => x.stage && x.status !== 'removed');
  if (stage && stageable.length) {
    const stageDir = path.join(STAGE_ROOT, head.sha.slice(0, 8));
    const r = await downloadStaged(stageable, head.sha, stageDir);
    writeJson(path.join(stageDir, 'manifest.json'), {
      upstream: REPO_SLUG,
      base: baseRef,
      head: head.sha,
      checkedAt: new Date().toISOString(),
      items: outRelevant,
      downloaded: r.ok,
      failed: r.failed,
    });
    staged = { dir: stageDir, ok: r.ok, failed: r.failed };
  }

  const next = Object.assign({}, state, {
    lastSeenSha: head.sha,
    lastSeenAt: new Date().toISOString(),
    lastCheckedAt: new Date().toISOString(),
    lastHeadDate: head.date,
    lastLatestTag: latestTag,
    baseVersion: version,
    lastOutstanding: outRelevant.length,
    lastNew: newRelevant.length,
  });
  writeJson(STATE_FILE, next);

  const doc = {
    ok: true,
    repo: REPO_SLUG,
    local: { version, tag: localVersionTag, dir: LOCAL_DIR },
    latestTag,
    head,
    baseRef: baseRef,
    sinceRef,
    sinceDate,
    firstRun: !state.lastSeenSha,
    outstanding: {
      status: outstanding.status, commits: outstanding.total, files: outstanding.files.length,
      relevant: outRelevant, counts,
    },
    newSince: {
      status: newSince.status, commits: newSince.total, files: newSince.files.length,
      relevant: newRelevant,
    },
    newRelevant,
    staged,
    stageRequested: stage,
    stateFile: STATE_FILE,
  };
  if (jsonMode) console.log(JSON.stringify(doc, null, 2));
  else {
    console.log(markdown(doc, false));
    if (staged && staged.failed.length) {
      console.log('暂存失败：');
      for (const f of staged.failed) console.log('- ' + f.path + '：' + f.error);
    }
  }
}

main().catch((e) => {
  const msg = String((e && e.message) || e);
  if (argv.includes('--json')) console.error(JSON.stringify({ ok: false, error: msg }));
  else console.error('✗ 桌宠上游监控失败：' + msg);
  process.exit(1);
});

