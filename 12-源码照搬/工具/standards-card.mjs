#!/usr/bin/env node
// @功能台 {"name":"规范卡","group":"记忆","freq":"偶尔","plain":"校验个人规范常驻注入卡与三份原文的指纹，防止摘要悄悄过期","why":"原文改了、摘要没跟上，注入的就是旧规矩；这条命令把漂移变成 exit 1","label":"规范卡"}
/**
 * standards-card.mjs —— 个人规范「常驻注入卡」的指纹校验（standards\cards\常驻卡.md）
 *
 * 为什么要有它：注入卡是摘要，原文才是真源。原文一改、摘要不跟上，就是静默过期——
 * 每轮还在注，只是注的是旧规矩。这里把这件事变成一次 exit 1，而不是让它无声漂移。
 *
 * 用法：
 *   node 12-源码照搬\工具\standards-card.mjs check            指纹对不上 exit 1，逐项列出
 *   node 12-源码照搬\工具\standards-card.mjs check --fix      把当前指纹写回卡（人确认摘要仍有效时用）
 *   node 12-源码照搬\工具\standards-card.mjs show             打印卡正文、体积、各段字数
 *   node 12-源码照搬\工具\standards-card.mjs check --json     机器读
 *   --home <DSH_HOME>                                指定引擎 home（默认按本脚本位置推）
 *
 * 口径：指纹只证明「摘要对应的原文还没变」，不证明摘要写得好。质量靠人看 show。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));      // 12-源码照搬\工具
const ROOT = path.resolve(HERE, '..');                          // 12-源码照搬

const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'check';
const FIX = argv.includes('--fix');
const JSON_OUT = argv.includes('--json');
const homeIdx = argv.indexOf('--home');
const HOME = homeIdx >= 0 && argv[homeIdx + 1]
  ? argv[homeIdx + 1]
  : path.join(ROOT, '引擎数据', '.dsh');

const STD = path.join(HOME, 'standards');
const CARD = path.join(STD, 'cards', '常驻卡.md');

// 三份「有摘要」的原文。铁律不在此列：它是原文直注，没有摘要，也就没有漂移风险。
// 用户画像.md 属个人身份数据、不进代码库，不参与内置卡指纹对账。
const SOURCES = [
  { key: '个人偏好', rel: path.join('specs', '个人偏好.md') },
  { key: '提交准则', rel: path.join('specs', '附录-提交准则.md') }
];

// ---------- 1) 读与算 ----------
function sha12(file) {
  try {
    // 计算口径先把 CRLF / 单独 CR 折成 LF 再哈希：跨平台行尾抖动不被判成「原文变了」；
    // 只归一哈希输入，不改写文件落盘行尾
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
  } catch (e) { return ''; }
}

function readFingerprint(text) {
  const m = String(text || '').match(/^来源指纹:\s*(.+)$/m);
  const out = {};
  if (!m) return out;
  for (const part of m[1].trim().split(/\s+/)) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i)] = part.slice(i + 1);
  }
  return out;
}

function stripFm(text) {
  return String(text || '').replace(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/, '').trim();
}

function current() {
  const out = {};
  for (const s of SOURCES) out[s.key] = sha12(path.join(STD, s.rel));
  return out;
}

// ---------- 2) check ----------
function cmdCheck() {
  if (!fs.existsSync(CARD)) {
    console.error('✗ 注入卡不存在：' + CARD);
    process.exit(1);
  }
  const text = fs.readFileSync(CARD, 'utf8');
  const saved = readFingerprint(text);
  const now = current();
  const rows = SOURCES.map((s) => {
    const nowV = now[s.key];
    const savedV = saved[s.key] || '(卡里没记)';
    return { key: s.key, rel: s.rel, saved: savedV, now: nowV, same: !!nowV && savedV === nowV };
  });
  const bad = rows.filter((r) => !r.same);
  const missing = SOURCES.filter((s) => !fs.existsSync(path.join(STD, s.rel))).map((s) => s.rel);

  if (JSON_OUT) {
    console.log(JSON.stringify({ ok: bad.length === 0 && missing.length === 0, card: CARD, rows, missing }, null, 2));
  } else {
    console.log('注入卡：' + CARD);
    for (const r of rows) {
      console.log('  ' + (r.same ? '✓' : '✗') + ' ' + r.key + '  卡里=' + r.saved + '  现在=' + (r.now || '(读不到)'));
    }
    for (const m of missing) console.log('  ✗ 原文缺失：' + m);
    if (bad.length) {
      console.log('\n⚠ 有 ' + bad.length + ' 份原文变了，摘要可能已经过期：');
      for (const r of bad) console.log('  - ' + r.rel + '（摘要卡改完再 --fix 刷新指纹）');
    }
  }

  if (!bad.length && !missing.length) {
    if (!JSON_OUT) console.log('\n结论：指纹一致（摘要对应的原文没变）。');
    process.exit(0);
  }

  // --fix：只在「原文都在、卡也在」时写回指纹；写前留一份 .bak，写后自证能读回
  if (FIX) {
    if (missing.length) {
      console.error('✗ 原文缺失，不能刷新指纹（先把文件补回来）');
      process.exit(1);
    }
    const line = '来源指纹: ' + SOURCES.map((s) => s.key + '=' + now[s.key]).join(' ');
    const next = text.replace(/^来源指纹:\s*.+$/m, line);
    if (next === text && !/^来源指纹:/m.test(text)) {
      console.error('✗ 卡里没有「来源指纹:」这一行，没法定位刷新点');
      process.exit(1);
    }
    try {
      fs.writeFileSync(CARD + '.bak', text, 'utf8');
      fs.writeFileSync(CARD, next, 'utf8');
      // 3. 写后自证：读回来重新解析，指纹必须全部一致，否则算失败（不静默报成功）
      const back = readFingerprint(fs.readFileSync(CARD, 'utf8'));
      const nowV = current();
      if (SOURCES.some((s) => back[s.key] !== nowV[s.key])) {
        console.error('✗ 已写入但读回不一致，检查 ' + CARD);
        process.exit(1);
      }
      if (JSON_OUT) console.log(JSON.stringify({ ok: true, fixed: true, card: CARD }, null, 2));
      else console.log('\n✓ 指纹已刷新（改前的卡留了一份 ' + path.basename(CARD) + '.bak）');
      process.exit(0);
    } catch (e) {
      console.error('✗ 写回失败：' + ((e && e.message) || e));
      process.exit(1);
    }
  }
  process.exit(1);
}

// ---------- 3) show ----------
function cmdShow() {
  if (!fs.existsSync(CARD)) { console.error('✗ 注入卡不存在：' + CARD); process.exit(1); }
  const raw = fs.readFileSync(CARD, 'utf8');
  const body = stripFm(raw);
  const chars = body.length;
  const bytes = Buffer.byteLength(body, 'utf8');
  console.log('注入卡：' + CARD);
  console.log('正文：' + chars + ' 字符 / ' + bytes + ' 字节（每轮随记忆回响注入）\n');
  // 按 ## 段统计，方便判断哪段在吃预算
  const segs = [];
  let cur = { title: '开头', body: [] };
  for (const l of body.split(/\r?\n/)) {
    if (/^##\s/.test(l)) {
      if (cur.body.length) segs.push(cur);
      cur = { title: l.replace(/^##\s*/, '').trim(), body: [l] };
    } else cur.body.push(l);
  }
  segs.push(cur);
  for (const s of segs) {
    const t = s.body.join('\n').trim();
    if (!t) continue;
    console.log('  ' + String(t.length).padStart(5) + ' 字  ' + s.title.replace(/（.*$/, ''));
  }
  console.log('\n--- 正文 ---');
  console.log(body);
  process.exit(0);
}

if (cmd === 'check') cmdCheck();
else if (cmd === 'show') cmdShow();
else {
  console.error('用法：node standards-card.mjs check [--fix] [--json] | show  [--home <DSH_HOME>]');
  process.exit(2);
}
