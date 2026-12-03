// @功能台 {"name":"浏览器侧栏","group":"window","freq":"rare","plain":"主窗口上贴一个原生浏览器（独立会话），查文档 / 看页面用","why":"官方能力搬迁只做了 IPC 和命令文件，界面上一直没有入口（2026-12-03 补）","label":"跑一遍"}
// browser-sidebar.mjs —— 原生浏览器侧栏的命令行入口（2026-12-03）
//
// 背景：scripts/sidebar.js 早就实现了 WebContentsView 侧栏，但只有 IPC（渲染层没做面板）
//   和 data\sidebar-command.cmd 这条命令文件通道 —— 用户不知道有、也找不到入口。
//   这个脚本给功能台一张卡：写命令文件、读状态文件，不碰场景 / 会话 / 引擎。
//
// 用法：
//   node 12-源码照搬\外壳\scripts\browser-sidebar.mjs --status
//   node 12-源码照搬\外壳\scripts\browser-sidebar.mjs open [--url https://…]
//   node 12-源码照搬\外壳\scripts\browser-sidebar.mjs right
//   node 12-源码照搬\外壳\scripts\browser-sidebar.mjs close
//   node 12-源码照搬\外壳\scripts\browser-sidebar.mjs bounds 0,80,420,700
// 退出码：0 成功；2 参数不对；3 主进程没在跑（状态文件不存在）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.DSH_SHELL_DATA || path.join(HERE, '..', 'data');
const CMD = path.join(DATA, 'sidebar-command.cmd');
const STATE = path.join(DATA, 'sidebar-state.json');

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) { return null; }
}
function writeCmd(line) {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(CMD, line + '\n', 'utf8');
}

const argv = process.argv.slice(2);
const cmd = String(argv[0] || '--status').toLowerCase();
const flag = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? String(argv[i + 1] || '') : dflt; };

if (cmd === '--status' || cmd === 'state') {
  const st = readState();
  if (!st) {
    console.log('浏览器侧栏：还没启动过（主进程启动后写 ' + STATE + '；先开着工作台再跑这条）');
    process.exit(3);
  }
  console.log('浏览器侧栏：' + (st.attached ? '已贴在主窗口上' : '没贴（视图可能在，但没挂到窗口）'));
  console.log('地址：' + (st.url || '—'));
  if (st.bounds) console.log('位置：x=' + st.bounds.x + ' y=' + st.bounds.y + ' w=' + st.bounds.width + ' h=' + st.bounds.height);
  console.log('最近事件：' + (st.event || '—') + ' · ' + (st.at || '—'));
} else if (cmd === 'open') {
  const url = flag('--url', '');
  writeCmd('open' + (url ? ' ' + url : ''));
  console.log('已让主进程打开 Browser 侧栏' + (url ? '：' + url : '（默认页）') + '；1 秒内生效，用 --status 核对');
} else if (cmd === 'right') {
  writeCmd('right');
  console.log('已让主进程把侧栏贴到窗口右侧；1 秒内生效，用 --status 核对');
} else if (cmd === 'close') {
  writeCmd('close');
  console.log('已让主进程收起侧栏（视图保留，可再打开）');
} else if (cmd === 'back' || cmd === 'forward') {
  writeCmd(cmd);
  console.log('已让主进程' + (cmd === 'back' ? '后退' : '前进') + '一页');
} else if (cmd === 'bounds') {
  const raw = String(argv[1] || '');
  const n = raw.split(',').map((x) => parseInt(x, 10));
  if (n.length !== 4 || !n.every((x) => Number.isFinite(x))) {
    console.error('bounds 要 4 个整数：x,y,w,h');
    process.exit(2);
  }
  writeCmd('bounds ' + n.join(','));
  console.log('已设置侧栏位置：' + n.join(','));
} else {
  console.error('用法：browser-sidebar.mjs --status | open [--url …] | right | close | back | forward | bounds x,y,w,h');
  process.exit(2);
}
