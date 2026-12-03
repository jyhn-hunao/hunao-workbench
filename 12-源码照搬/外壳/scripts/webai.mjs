// @功能台 {"name":"网页版 AI","group":"window","freq":"按需","plain":"把问题派给顶栏那 5 个免费网页版（DeepSeek / 豆包 / 通义 / 智谱 / Kimi），用它们已登录的窗口回答","why":"主进程桥和渲染层通道都在，但注释里的 scripts\\webai.mjs 一直不存在，界面上没有入口（2026-12-03 补）","label":"跑一遍"}
// webai.mjs —— 网页版 AI 桥的命令行入口（2026-12-03）
//
// 背景：main.js 的 webai-bridge.js 起了一个只监听 127.0.0.1 的 HTTP 桥
//   GET  /webai/keys  有哪些 key
//   GET  /webai/state 队列里还有几个
//   GET  /webai/who   谁申报了哪个版本、现在会派给哪个窗口
//   POST /webai/ask   { key, text, timeoutMs } → 借渲染层里已登录的网页版回答
// 但注释里写的 scripts\webai.mjs 从来没建过，用户只能手动开网页版面板。
// 这个脚本把桥接出来，功能台「界面与窗口 → 网页版 AI」就是它的界面。
//
// 用法：
//   node 12-源码照搬\外壳\scripts\webai.mjs keys
//   node 12-源码照搬\外壳\scripts\webai.mjs who
//   node 12-源码照搬\外壳\scripts\webai.mjs state
//   node 12-源码照搬\外壳\scripts\webai.mjs ask deepseek "帮我读这段报错" [--timeout 180000]
// 退出码：0 成功；2 参数不对；3 桥没起（工作台没开）
import http from 'node:http';
import { port } from '../../工具/machine-config.mjs';

const PORT = port('webAi');
const BASE = 'http://127.0.0.1:' + PORT;
const argv = process.argv.slice(2);
const cmd = String(argv[0] || '').toLowerCase();

if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
  console.log([
    '用法：webai.mjs <命令>',
    '  keys                          看哪几家网页版可用',
    '  who                           看当前派给哪个窗口',
    '  state                         看桥与排队状态',
    '  ask <key> "问题" [--timeout]   派给指定网页版回答（窗口要开着并已登录）'
  ].join('\n'));
  process.exit(0);
}

function request(method, path, payload, timeoutMs) {
  return new Promise((resolve) => {
    const body = payload ? Buffer.from(JSON.stringify(payload), 'utf8') : null;
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: path, method: method, timeout: timeoutMs || 10000,
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {},
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; if (raw.length > 2 * 1024 * 1024) req.destroy(); });
      res.on('end', () => {
        let obj = null;
        try { obj = JSON.parse(raw || '{}'); } catch (e) { obj = { ok: false, err: '桥返回的不是 JSON：' + raw.slice(0, 200) }; }
        resolve({ status: res.statusCode, obj: obj });
      });
    });
    req.on('timeout', () => { req.destroy(new Error('超时（' + Math.round((timeoutMs || 10000) / 1000) + 's）')); });
    req.on('error', (e) => resolve({ status: 0, obj: { ok: false, err: String((e && e.message) || e) } }));
    if (body) req.write(body);
    req.end();
  });
}

function needBridge(r) {
  if (r.status !== 0) return false;
  console.error('网页版 AI 桥没起：先开着工作台（端口 ' + PORT + '）。');
  process.exit(3);
}

if (cmd === 'keys') {
  const r = await request('GET', '/webai/keys');
  if (needBridge(r)) { /* exit */ }
  console.log(JSON.stringify(r.obj, null, 2));
} else if (cmd === 'who') {
  const r = await request('GET', '/webai/who');
  if (needBridge(r)) { /* exit */ }
  console.log(JSON.stringify(r.obj, null, 2));
} else if (cmd === 'state') {
  const r = await request('GET', '/webai/state');
  if (needBridge(r)) { /* exit */ }
  console.log(JSON.stringify(r.obj, null, 2));
} else if (cmd === 'ask') {
  const key = String(argv[1] || '').trim();
  const text = argv.slice(2).filter((x) => x !== '--timeout').join(' ').trim();
  const ti = argv.indexOf('--timeout');
  const timeoutMs = ti >= 0 ? Math.max(5000, Number(argv[ti + 1]) || 180000) : 180000;
  if (!key || !text) {
    console.error('用法：webai.mjs ask <key> "问题" [--timeout 180000]；key 先跑 webai.mjs keys 看');
    process.exit(2);
  }
  console.log('派给网页版「' + key + '」…（要那个网页版窗口开着并已登录；最长等 ' + Math.round(timeoutMs / 1000) + ' 秒）');
  const r = await request('POST', '/webai/ask', { key: key, text: text, timeoutMs: timeoutMs }, timeoutMs + 15000);
  if (needBridge(r)) { /* exit */ }
  if (r.obj && r.obj.ok) {
    console.log('\n' + String(r.obj.text || r.obj.answer || '').trim());
  } else {
    console.error('没答上来：' + String((r.obj && (r.obj.err || r.obj.error)) || ('HTTP ' + r.status)));
    process.exit(1);
  }
} else {
  console.error('用法：webai.mjs keys | who | state | ask <key> "问题" [--timeout 180000]');
  process.exit(2);
}
