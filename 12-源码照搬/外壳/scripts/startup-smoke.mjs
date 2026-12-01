#!/usr/bin/env node
// @功能台 {"name":"启动冒烟","group":"壳维护","freq":"改 main.js 后","plain":"用假 electron 加载 main.js，验证模块初始化不抛错、IPC 通道没重复注册","why":"node --check 只验语法；TDZ（Cannot access X before initialization）和通道重复注册都只在真加载时才暴露","label":"跑一遍"}
// 启动冒烟（2026-11-27）
//
// 为什么要有：把 main.js 按 IPC 域拆出去以后，`require('./ipc/dispatch')` 如果插在 APPROVAL_FILE
// 定义之前，语法检查全过、no-undef 也全过，一启动就 ReferenceError。这个脚本用假 electron
// 真加载 main.js，让每个 ipc 域的 require 走一遍初始化，把这类错在启动前拦住。
//
// 能抓三类：
//   ① TDZ（const/let 定义晚于 require，初始化期就抛）
//   ② ipcMain.handle 同一通道注册两次（Electron 真环境会直接崩）
//   ③ 模块级任何异常（顶层读文件失败、路径算错、JSON 解析失败）
//
// 抓不到：渲染层、引擎、真实窗口行为、需要用户操作的分支。这是冒烟，不是端到端。
//
// 用法：node 外壳\scripts\startup-smoke.mjs            # 有 ✗ 退出码 1
//       node 外壳\scripts\startup-smoke.mjs --json     # 给 CI

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.dirname(HERE);
const JSON_OUT = process.argv.includes('--json');

// 数据目录隔离到临时区：冒烟只该读，绝不该往真实 外壳\data 写。
// 引擎 home 仍指向真实目录（有些模块 require 时就要读机器配置，指临时会刷一堆 ENOENT 噪音）。
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-smoke-'));

// SMOKE_CASE：打包判定的两条用例（父进程用 --打包判定 逐条起子进程跑）。
//   packaged = 没设 DSH_SOURCE、electron 判 isPackaged → 数据必须落 %LOCALAPPDATA%\胡闹的工作台
//   source   = 设了 DSH_SOURCE=1、electron 仍判 isPackaged → 数据必须留在 外壳\data
// 这两条覆盖 main.js 顶部 `PACKAGED = process.env.DSH_SOURCE ? false : !!app.isPackaged`：
// rcedit 改过资源的 exe 会被误判 packaged，只靠 isPackaged 会让源码数据全读不到（2026-12-01 踩过）。
const CASE = process.env.SMOKE_CASE || '';

if (CASE) {
  process.env.LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(TMP, 'la');
  // 安装版分支要读 process.resourcesPath（真机上是 resources\，种子数据与引擎都在这一级）
  process.resourcesPath = path.dirname(SHELL);
} else {
  process.env.DSH_DATA_HOME = TMP;
  process.env.DSH_SHELL_DATA = path.join(TMP, 'data');
  process.env.DSH_CUSTOMER_HOME = process.env.DSH_CUSTOMER_HOME || path.join(SHELL, '..', '引擎数据', '.dsh');
}

// ── 父模式：--打包判定 逐条起子进程（同一个 main.js 在不同 env 下各算一次路径）──────────
if (process.argv.includes('--打包判定')) {
  const self = fileURLToPath(import.meta.url);
  const cases = [
    { id: 'packaged', label: '打包版（无 DSH_SOURCE，electron 判 isPackaged）→ 数据落 %LOCALAPPDATA%\\胡闹的工作台', env: {} },
    { id: 'source', label: '源码版（DSH_SOURCE=1，electron 仍判 isPackaged）→ 数据留在 外壳\\data', env: { DSH_SOURCE: '1' } },
  ];
  let bad = 0;
  for (const c of cases) {
    const env = { ...process.env };
    for (const k of ['DSH_DATA_HOME', 'DSH_SHELL_DATA', 'DSH_CUSTOMER_HOME', 'DSH_SOURCE', 'SMOKE_CASE']) delete env[k];
    Object.assign(env, c.env);
    env.SMOKE_CASE = c.id;
    const lap = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lap-'));
    env.LOCALAPPDATA = lap;
    const r = spawnSync(process.execPath, [self], { env: env, encoding: 'utf8', timeout: 120000 });
    const ok = r.status === 0;
    if (!ok) bad++;
    console.log((ok ? '✓ ' : '✗ ') + c.label);
    if (!ok) {
      for (const l of String(r.stdout || '').trim().split('\n')) if (l.trim()) console.log('    ' + l.trim());
      for (const l of String(r.stderr || '').trim().split('\n').slice(-4)) if (l.trim()) console.log('    ! ' + l.trim());
    }
    try { fs.rmSync(lap, { recursive: true, force: true }); } catch (e) { /* 临时目录清不掉不影响结论 */ }
  }
  console.log(bad ? '结论：✗ 打包判定 ' + bad + ' 条不对' : '结论：✓ 打包判定两条都对（DSH_SOURCE 能顶掉 isPackaged）');
  process.exit(bad ? 1 : 0);
}

const handlers = new Map();
const ons = new Map();
const dup = [];
const ipcMain = {
  handle(ch, fn) {
    if (handlers.has(ch)) dup.push('ipcMain.handle 重复注册：' + ch);
    handlers.set(ch, fn);
  },
  handleOnce(ch, fn) { handlers.set(ch, fn); },
  on(ch, fn) { if (!ons.has(ch)) ons.set(ch, []); ons.get(ch).push(fn); },
  once(ch, fn) { this.on(ch, fn); },
  removeHandler(ch) { handlers.delete(ch); },
  removeAllListeners(ch) { ons.delete(ch); },
  emit() {},
};

const noop = () => {};
const neverReady = () => new Promise(() => {});   // 永不 resolve → 启动后段（建窗/起引擎）不跑

class FakeBW {
  constructor() {
    this.id = 1;
    this.webContents = {
      id: 1, on: noop, once: noop, send: noop, postMessage: noop, openDevTools: noop,
      setWindowOpenHandler: noop, getURL: () => '', executeJavaScript: async () => {},
      session: { setPermissionRequestHandler: noop, setPermissionCheckHandler: noop, webRequest: { onBeforeRequest: noop } },
    };
    this._b = { x: 0, y: 0, width: 1200, height: 800 };
  }
  on() { return this } once() { return this } emit() {}
  show() {} hide() {} focus() {} blur() {} loadURL() {} loadFile() {} reload() {}
  isDestroyed() { return false } isMinimized() { return false } isMaximized() { return false } isVisible() { return true }
  restore() {} maximize() {} unmaximize() {} minimize() {} setFullScreen() {}
  setAlwaysOnTop() {} setSkipTaskbar() {} setBounds() {} getBounds() { return this._b }
  getPosition() { return [this._b.x, this._b.y] } setPosition() {}
  getSize() { return [this._b.width, this._b.height] } setSize() {}
  setTitle() {} getTitle() { return '' } setMenuBarVisibility() {} setAutoHideMenuBar() {}
  destroy() {} close() {} setOpacity() {} setResizable() {}
  setRepresentedFilename() {} setDocumentEdited() {} flashFrame() {}
  get webContentsId() { return 1 }
}
FakeBW.getAllWindows = () => [];
FakeBW.getFocusedWindow = () => null;
FakeBW.fromWebContents = () => null;
FakeBW.fromId = () => null;

const app = {
  isPackaged: !!CASE,   // 打包判定用例统一按「electron 认为是安装版」起
  getPath: (k) => (k === 'appData' ? TMP : path.join(TMP, String(k))),
  setPath: noop, setName: noop, getName: () => 'workbench-smoke', getVersion: () => '43.0.0',
  whenReady: neverReady, on: noop, once: noop, off: noop, quit: noop, exit: noop,
  requestSingleInstanceLock: () => true, releaseSingleInstanceLock: noop,
  setAppUserModelId: noop, disableHardwareAcceleration: noop, enableSandbox: noop,
  isReady: () => false, getAppPath: () => SHELL,
  commandLine: { appendSwitch: noop, appendArgument: noop, hasSwitch: () => false, getSwitchValue: () => '' },
};

const fake = {
  app, BrowserWindow: FakeBW, ipcMain,
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true, filePath: '' }),
    showMessageBox: async () => ({ response: 0 }),
    showErrorBox: noop,
  },
  shell: { openExternal: async () => {}, openPath: async () => '', showItemInFolder: noop, trashItem: async () => {} },
  clipboard: { readText: () => '', writeText: noop, write: noop, readImage: () => ({ isEmpty: () => true }) },
  webContents: { getAllWebContents: () => [], fromId: () => null, fromFrame: () => null },
  nativeImage: {
    createFromPath: () => ({ isEmpty: () => true, resize: () => ({ isEmpty: () => true }), toDataURL: () => '' }),
    createEmpty: () => ({ isEmpty: () => true, resize: () => ({ isEmpty: () => true }), toDataURL: () => '' }),
    createFromDataURL: () => ({ isEmpty: () => true, resize: () => ({ isEmpty: () => true }) }),
  },
  screen: {
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 }, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }),
    getAllDisplays: () => [],
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 }, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }),
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    on: noop,
  },
  powerMonitor: { on: noop, getSystemIdleTime: () => 0 },
  Menu: { setApplicationMenu: noop, buildFromTemplate: () => ({ popup: noop, closePopup: noop }), getApplicationMenu: () => null },
  MenuItem: class { constructor(o) { Object.assign(this, o) } },
  Tray: class { setToolTip() {} setContextMenu() {} setImage() {} setTitle() {} on() {} destroy() {} popUpContextMenu() {} },
  nativeTheme: { on: noop, shouldUseDarkColors: false, themeSource: 'system' },
  globalShortcut: { register: () => true, unregister: noop, unregisterAll: noop },
  Notification: class { constructor() {} show() {} on() {} close() {} },
  session: { defaultSession: { setPermissionRequestHandler: noop, webRequest: { onBeforeRequest: noop } } },
  protocol: { registerFileProtocol: noop, handle: noop },
  utilityProcess: { fork: () => ({ postMessage: noop, on: noop, kill: noop }) },
};

// 拦 require('electron')：main.js 与它引的模块全部拿到假对象
const origLoad = Module._load;
Module._load = function load(req, parent, isMain) {
  if (req === 'electron') return fake;
  return origLoad.apply(this, arguments);
};

const out = { ok: false, handlers: 0, events: 0, dup: [], error: null };

try {
  // main.js 是 CJS；用 createRequire 走正常解析，__dirname/相对 require 都对
  const req = Module.createRequire(path.join(SHELL, 'main.js'));
  req('./main.js');
  out.handlers = handlers.size;
  out.events = ons.size;
  out.dup = dup;
  out.ok = dup.length === 0;

  // 打包判定用例：main.js 会把算好的目录写回 env（41–47 行），这里核对照单
  if (CASE) {
    const norm = (p) => path.resolve(String(p || '')).toLowerCase();
    const lap = path.join(process.env.LOCALAPPDATA, '胡闹的工作台');
    const want = CASE === 'packaged'
      ? {
        data: lap,
        shellData: path.join(lap, 'data'),
        dsh: path.join(lap, 'engine-data', '.dsh'),
      }
      : {
        data: path.join(SHELL, 'data'),
        shellData: path.join(SHELL, 'data'),
        dsh: path.join(path.dirname(SHELL), '引擎', '.dsh'),
      };
    const got = {
      data: process.env.DSH_DATA_HOME,
      shellData: process.env.DSH_SHELL_DATA,
      dsh: process.env.DSH_HOME,
    };
    out.paths = got;
    const miss = Object.keys(want).filter((k) => norm(got[k]) !== norm(want[k]));
    out.ok = out.ok && miss.length === 0;
    if (miss.length) {
      out.pathMismatch = miss.map((k) => k + '：期望 ' + want[k] + '，实际 ' + got[k]);
    }
  }
} catch (e) {
  out.error = { name: e.name, message: e.message, stack: String(e.stack || '').split('\n').slice(0, 6) };
}

if (JSON_OUT) {
  console.log(JSON.stringify(out, null, 2));
} else {
  if (out.error) {
    console.log('✗ 模块初始化抛错：' + out.error.name + ': ' + out.error.message);
    for (const l of out.error.stack) console.log('    ' + l);
  } else {
    console.log('✓ main.js 模块主体执行完成（8 个 ipc 域的 require 都走过了初始化）');
    console.log('  注册 handler ' + out.handlers + ' 个 · on 事件 ' + out.events + ' 个');
    if (out.dup.length) {
      console.log('✗ 通道重复注册 ' + out.dup.length + ' 处（Electron 真环境会直接报错）：');
      for (const d of out.dup.slice(0, 20)) console.log('    ' + d);
    } else {
      console.log('✓ 无通道重复注册');
    }
    if (out.pathMismatch) {
      console.log('✗ 数据目录算错 ' + out.pathMismatch.length + ' 处：');
      for (const d of out.pathMismatch) console.log('    ' + d);
    }
  }
}

try { fs.rmSync(TMP, { recursive: true, force: true }) } catch { /* 临时目录清不掉不影响结论 */ }

// main.js 顶层的定时器 / socket 会让进程挂住，这里主动退出
process.exit(out.ok ? 0 : 1);
