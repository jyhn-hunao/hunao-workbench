// pet-process.js（2026-11-27）—— dsh-pet 独立模式的进程面（壳托管的「身体」）
//
// 为什么由壳托管：dsh-pet 0.4.9 是 Host + Client 双半侧插件，原来装在 DSH 的 profiles\web 里由引擎加载。
//   工作台现在跑 fork 引擎（profiles\workbench），两份 profile 不共用插件；AGENTS 的纪律又是
//   「引擎归壳管、不手改引擎目录」。所以改走 dsh-pet 自带的独立模式（lib\standalone.js，不需要 DSH）：
//   壳只做三件事——拉进程、读它写出的端口/令牌、退出时收干净。
//   人格 / 记忆 / 派发 / 余额仍在工作台，绝不调用它的 /chat /whisper /balance。
//
// 与上游的三处适配（都在这边补，不改 dsh-pet 源码）：
//   ① Electron 复用：DSH_PET_ELECTRON_PATH 指到壳自带的 electron.exe，不重复下载 137MB；
//   ② 令牌头：独立模式的写操作要 x-dsh-pet-token（pet-body.js 已补；?token= 只有引擎插件模式认）；
//   ③ 数据目录：DSH_HOME 与壳一致，配置/待办/日志落 引擎数据\.dsh\dsh-pet。
//
// 契约（dsh-pet 0.4.9 源码核对，2026-11-27）：
//   lib\standalone.js --port N        独立模式入口；被占用自动往后顺延（PORT_SCAN_LIMIT）
//   <DSH_HOME>\dsh-pet\standalone-runtime.json  { pid, port, token, settingsUrl, pluginRoot }
//   GET  /health                      探活（公开）
//   GET  /dsh-pet-7340/state          状态 / 长轮询（GET 公开）
//   POST /dsh-pet-7340/work-status    写状态（要 x-dsh-pet-token）
//   POST /shutdown                    停机（要 x-dsh-pet-token）
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

/** 与 dsh-pet src\shared\constants.ts 的 ROUTE_SEGMENT 对齐：服务端路由段，不带挂载前缀。 */
const ROUTE_SEGMENT = '/dsh-pet-7340';
// 端口真源（2026-12-07 收敛）：默认值只在 工具\machine-config.mjs 的 DEFAULT_PORTS；env PET_PORT > 机器配置 ports.pet > 默认。
const machineCfg = require('../工具/machine-config.mjs');
/** dsh-pet 独立模式的默认端口（上游 options.ts 的 DEFAULT_STANDALONE_PORT，经机器配置统一收口）。 */
const DEFAULT_PORT = machineCfg.port('pet');
/** 启动等待上限：Electron helper 首次起来 + 配置读取，实测 1–3 秒，留足 20 秒。 */
const START_TIMEOUT_MS = 20000;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

/** JSONC（main-config.jsonc 带注释）：去掉 // 与 block 注释、尾逗号后再 parse。
 *  扫描时保留字符串内的 //，避免把 URL / 路径里的双斜杠误删。 */
function readJsonc(file) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    let out = '';
    let inString = false;
    let quote = '';
    let lineComment = false;
    let blockComment = false;
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      const n = text[i + 1];
      if (lineComment) {
        if (c === '\n') { lineComment = false; out += c; }
        continue;
      }
      if (blockComment) {
        if (c === '*' && n === '/') { blockComment = false; i += 1; }
        else if (c === '\n') out += c;
        continue;
      }
      if (inString) {
        out += c;
        if (c === '\\') { if (n !== undefined) { out += n; i += 1; } continue; }
        if (c === quote) inString = false;
        continue;
      }
      if (c === '"' || c === "'") { inString = true; quote = c; out += c; continue; }
      if (c === '/' && n === '/') { lineComment = true; i += 1; continue; }
      if (c === '/' && n === '*') { blockComment = true; i += 1; continue; }
      out += c;
    }
    out = out.replace(/,\s*([}\]])/g, '$1');
    return JSON.parse(out);
  } catch (e) {
    return null;
  }
}

function fileOk(file) {
  try {
    return fs.statSync(file).isFile() && fs.statSync(file).size > 0;
  } catch (e) {
    return false;
  }
}

/** 进程在不在（0 号信号只探活，不真发信号）。 */
function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return false;
  }
}

/** 最薄的 HTTP 客户端：独立模式只在本机回环，业务失败也是 200，只把网络错误当异常。 */
function request(method, url, body, token, timeoutMs) {
  return new Promise(function (resolve) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (e) {
      resolve({ ok: false, error: 'bad-url' });
      return;
    }
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = {};
    if (payload) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.length);
    }
    if (token) headers['x-dsh-pet-token'] = String(token);
    const req = http.request({
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname + parsed.search,
      method: method,
      headers: headers,
    }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
        resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, json: json, text: text });
      });
    });
    req.on('error', function (e) { resolve({ ok: false, error: String((e && e.message) || e) }); });
    req.setTimeout(timeoutMs || 3000, function () { req.destroy(new Error('timeout')); });
    if (payload) req.write(payload);
    req.end();
  });
}

/** 平台对应的 Electron 可执行文件（开发态复用壳自带的 electron 包）。 */
function electronExeOf(root) {
  const dist = path.join(root, 'node_modules', 'electron', 'dist');
  if (process.platform === 'win32') return path.join(dist, 'electron.exe');
  if (process.platform === 'darwin') return path.join(dist, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  return path.join(dist, 'electron');
}

/**
 * 创建桌宠进程服务。
 * @param {object} opts vendorDir / dshHome / nodeExe / electronExe / log / packaged
 */
function createService(opts) {
  const o = opts || {};
  const vendorDir = String(o.vendorDir || '');
  const dshHome = String(o.dshHome || '');
  const nodeExe = String(o.nodeExe || '');
  const electronExe = String(o.electronExe || '');
  const log = typeof o.log === 'function' ? o.log : function () {};

  const runtimeFile = path.join(dshHome, 'dsh-pet', 'standalone-runtime.json');
  const userConfig = path.join(dshHome, 'dsh-pet', 'main-config.jsonc');
  const seedConfig = path.join(__dirname, 'pet', 'dsh-pet.默认.jsonc');
  const pkgFile = path.join(vendorDir, 'package.json');
  const standalone = path.join(vendorDir, 'lib', 'standalone.js');

  let child = null;
  let childPid = 0;
  let base = '';
  let token = '';
  let port = 0;
  let adopted = false;          // true = 连的是别人拉起的实例，本服务不负责关它
  let starting = null;          // 正在启动的 Promise（并发调用共享同一次）
  let stopping = false;
  let lastError = '';
  let restarts = 0;
  let stableTimer = null;
  let retryTimer = null;
  let autoRestart = true;
  let wantPort = DEFAULT_PORT;
  let wantChatUrl = '';          // 桌面「对话」的本地桥（webAiServer 的 /pet/chat）

  function version() {
    const j = readJson(pkgFile);
    return (j && j.version) || '';
  }

  /** 读它写出的运行状态；只认活着的 pid（崩溃残留的不会被当成实例）。 */
  function runtime() {
    const j = readJson(runtimeFile);
    if (!j || j.name !== 'dsh-pet-standalone' || !pidAlive(j.pid)) return null;
    return j;
  }

  function forget() {
    base = '';
    token = '';
    port = 0;
    adopted = false;
    childPid = 0;
  }

  /** 子进程退出后的现场清理：只清自己那份，不碰别的实例。 */
  function onExit(code, signal) {
    const pid = childPid;
    child = null;
    forget();
    if (stableTimer) { clearTimeout(stableTimer); stableTimer = null; }
    if (stopping) return;
    lastError = '进程退出（' + (signal || code || 'unknown') + '）';
    log('[pet-proc] dsh-pet 退出：pid=' + pid + ' code=' + code + ' signal=' + signal);
    scheduleRestart();
  }

  function scheduleRestart() {
    if (!autoRestart || stopping || retryTimer) return;
    if (restarts >= 5) {
      lastError = '连续 5 次起不来，已停止自动重试（看 引擎数据\\.dsh\\dsh-pet\\logs.txt）';
      log('[pet-proc] ' + lastError);
      return;
    }
    restarts += 1;
    const delay = Math.min(30000, 1500 * Math.pow(2, restarts - 1));
    log('[pet-proc] ' + Math.round(delay / 1000) + ' 秒后重试（第 ' + restarts + ' 次）');
    retryTimer = setTimeout(function () {
      retryTimer = null;
      ensure().catch(function (e) { log('[pet-proc] 重试失败：' + ((e && e.message) || e)); });
    }, delay);
    if (retryTimer.unref) retryTimer.unref();
  }

  /** 等运行状态文件出现，且 pid / 端口对得上、/health 能应答。failProbe 用于 spawn 失败的快速短路。 */
  async function waitReady(pid, timeoutMs, failProbe) {
    const deadline = Date.now() + (timeoutMs || START_TIMEOUT_MS);
    while (Date.now() < deadline) {
      const early = failProbe ? failProbe() : '';
      if (early) return { ok: false, error: early };
      if (child && child.exitCode !== null) return { ok: false, error: '进程提前退出（code=' + child.exitCode + '）' };
      const j = readJson(runtimeFile);
      if (j && j.name === 'dsh-pet-standalone' && Number(j.pid) === Number(pid) && j.port && j.token) {
        const h = await request('GET', 'http://127.0.0.1:' + j.port + '/health', undefined, '', 1500);
        if (h.status === 200 && h.json) {
          return {
            ok: true,
            base: 'http://127.0.0.1:' + j.port + ROUTE_SEGMENT,
            token: String(j.token),
            port: Number(j.port),
            pid: Number(pid),
            settingsUrl: String(j.settingsUrl || ''),
          };
        }
      }
      await new Promise(function (r) { setTimeout(r, 250); });
    }
    return { ok: false, error: '等了 ' + Math.round((timeoutMs || START_TIMEOUT_MS) / 1000) + ' 秒还没就绪' };
  }

  /**
   * 体检：不启动进程，只回答「现在的文件/依赖/Electron 能不能跑」。
   * @returns {{ok:boolean, version:string, items:Array, reasons:string[]}}
   */
  function check() {
    const items = [];
    const reasons = [];
    const add = function (name, ok, note) {
      items.push({ name: name, ok: !!ok, note: note || '' });
      if (!ok) reasons.push(name + (note ? '：' + note : ''));
    };
    add('源码目录', fileOk(standalone), standalone || '（没配 vendorDir）');
    add('包版本', !!version(), version() ? 'dsh-pet@' + version() : '读不到 package.json');
    const deps = ['zod', 'openai', '@anthropic-ai/sdk', '@electron/get', '@electron-internal/extract-zip'];
    const missing = deps.filter(function (d) { return !fs.existsSync(path.join(vendorDir, 'node_modules', d)); });
    add('运行依赖', missing.length === 0, missing.length ? '缺 ' + missing.join(' / ') + '（跑 工具\\pet.mjs 装）' : '生产依赖齐全');
    let webm = 0;
    try {
      webm = fs.readdirSync(path.join(vendorDir, 'assets', 'webm')).filter(function (n) { return /\.webm$/.test(n); }).length;
    } catch (e) { webm = 0; }
    add('动画素材', webm > 0, webm ? webm + ' 个 webm' : 'assets\\webm 是空的（跑 工具\\pet.mjs 装）');
    add('默认配置', fileOk(path.join(vendorDir, 'assets', 'config.jsonc')), '');
    let display = '';
    const cfgExists = fileOk(userConfig);
    const cfg = cfgExists ? (readJsonc(userConfig) || readJson(userConfig)) : null;
    if (!cfgExists) {
      add('用户配置', true, '还没建，用包内默认（会出桌面小窗）');
    } else if (!cfg) {
      add('用户配置', false, 'main-config.jsonc 解析失败（注释/尾逗号之外还有语法错）');
    } else if (Array.isArray(cfg.pets) && cfg.pets.length) {
      // 工作台只把一只当「胡闹的大肥鱼」的皮肤（优先 main），其余宠物是 dsh-pet 自己的多宠能力，保留不拦。
      const pet = cfg.pets.find(function (p) { return p && p.id === 'main'; }) || cfg.pets[0] || {};
      display = String(pet.display || '');
      const ids = cfg.pets.map(function (p) { return String((p && p.id) || ''); }).filter(Boolean);
      add('用户配置', !!pet.id, pet.id ? '工作台主宠=' + pet.id : 'pets[0] 没写 id');
      add('多宠', true, 'pets=' + cfg.pets.length + (ids.length ? '（' + ids.join(' / ') + '）' : ''));
      add('显示位置', true, display ? '主宠 display=' + display : '主宠 display 未写（默认 both）');
      const chat = pet.chatModel || {};
      const whisper = pet.whisperModel || {};
      add('独立 AI 关闭', !chat.provider && !chat.model && !whisper.provider && !whisper.model,
        'chatModel=' + (chat.provider || '-') + '/' + (chat.model || '-') + ' · whisperModel=' + (whisper.provider || '-') + '/' + (whisper.model || '-'));
      add('余额入口关闭', pet.balanceEnabled === false, 'pets[0].balanceEnabled=' + String(pet.balanceEnabled));
      add('碎碎念自动关闭', pet.whisperEnabled === false, 'pets[0].whisperEnabled=' + String(pet.whisperEnabled));
    } else {
      add('用户配置', true, '有配置但没写 pets（按包内默认跑）');
    }
    if (cfg) add('系统通知关闭', cfg.notificationsEnabled === false, 'notificationsEnabled=' + String(cfg.notificationsEnabled));
    // 第二套 AI / 余额 / 通知 / 待办：工作台模式下必须关掉或留空，避免同一件事两个入口
    const aiFile = path.join(dshHome, 'dsh-pet', 'ai-config.json');
    const ai = readJson(aiFile);
    add('独立 AI 未配置', !ai || (!ai.apiKey && !ai.hasKey), ai ? 'ai-config.json 里配了 key（工作台只走自己的模型）' : '没有 ai-config.json');
    const todosFile = path.join(dshHome, 'dsh-pet', 'todos.json');
    const todos = readJson(todosFile);
    const todoCount = todos && Array.isArray(todos.todos) ? todos.todos.length : 0;
    add('自带待办为空', todoCount === 0, todoCount ? (todoCount + ' 条（人格待办真源是 _待办.md，先清空）') : '0 条');
    const nodeInfo = nodeExe
      ? (function () {
        const r = spawnSync(nodeExe, ['-v'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
        return r.status === 0 ? ('Node ' + String(r.stdout || '').trim()) : 'Node 起不来';
      })()
      : '未配置 nodeExe（会退回 Electron 内置 Node）';
    add('Node', nodeExe ? !/起不来/.test(nodeInfo) : true, nodeInfo);
    if (electronExe) {
      add('Electron（复用壳的）', fileOk(electronExe), electronExe);
    } else {
      add('Electron（独立下载）', true, '没指壳的 electron，首次启动会下载到 引擎数据\\.dsh\\electron');
    }
    return { ok: reasons.length === 0, version: version(), vendorDir: vendorDir, items: items, reasons: reasons };
  }

  /** 启动前的硬闸：缺源码/依赖就不 spawn，免得只留一行看不懂的 Node 报错。
   *  petId：工作台设置里选的那只皮肤（body.pet）；只校验它在不在配置里，不限制多宠或显示方式。 */
  function hardMissing(petId) {
    if (!fileOk(standalone)) return '源码没落盘：' + standalone + '（跑 工具\\pet.mjs 装）';
    const need = ['zod', 'openai', '@anthropic-ai/sdk'];
    const missing = need.filter(function (d) { return !fs.existsSync(path.join(vendorDir, 'node_modules', d)); });
    if (missing.length) return '运行依赖缺失：' + missing.join(' / ') + '（跑 工具\\pet.mjs 装）';
    const cfg = readJsonc(userConfig);
    if (cfg && Array.isArray(cfg.pets)) {
      if (!cfg.pets.length) return 'main-config.jsonc 里没有宠物：至少留一只';
      const ids = cfg.pets.map(function (p) { return String((p && p.id) || ''); });
      if (ids.some(function (id) { return !id; })) return 'main-config.jsonc 有宠物没写 id';
      if (petId && ids.indexOf(String(petId)) < 0) {
        return '设置里的 body.pet=' + petId + ' 不在 main-config.jsonc 的宠物里（可选：' + ids.join(' / ') + '）';
      }
    }
    return '';
  }

  /**
   * 确保有一个可用的实例：
   *   ① 已经连上 → 直接回；② 有别人拉起的活实例 → 借用（不改它的设置）；③ 否则自己拉。
   * @param {{port?:number, autoRestart?:boolean, petId?:string, chatUrl?:string}} [options]
   */
  function ensure(options) {
    const op = options || {};
    if (op.port !== undefined) wantPort = Math.max(1, Math.min(65535, Number(op.port) || DEFAULT_PORT));
    if (op.autoRestart !== undefined) autoRestart = !!op.autoRestart;
    if (op.chatUrl !== undefined) wantChatUrl = String(op.chatUrl || '').trim();
    if (base && token) return Promise.resolve({ ok: true, base: base, token: token, port: port, pid: childPid || (runtime() || {}).pid, adopted: adopted });
    if (starting) return starting;
    if (stopping) return Promise.resolve({ ok: false, error: '正在停止' });

    // 首次运行播种工作台配置：只在用户配置不存在时写，已有配置绝不覆盖
    if (!fileOk(userConfig) && fileOk(seedConfig)) {
      try {
        fs.mkdirSync(path.dirname(userConfig), { recursive: true });
        fs.copyFileSync(seedConfig, userConfig);
        log('[pet-proc] 已播种工作台桌宠配置：' + userConfig);
      } catch (e) { log('[pet-proc] 播种配置失败：' + ((e && e.message) || e)); }
    }

    const hard = hardMissing(op.petId);
    if (hard) {
      lastError = hard;
      return Promise.resolve({ ok: false, error: hard });
    }

    // 借用已运行的实例：工作台重启时不必先杀再拉，桌宠窗口不会闪断
    const live = runtime();
    if (live) {
      return request('GET', 'http://127.0.0.1:' + live.port + '/health', undefined, '', 1500).then(function (h) {
        if (h.status === 200 && h.json) {
          base = 'http://127.0.0.1:' + live.port + ROUTE_SEGMENT;
          token = String(live.token || '');
          port = Number(live.port);
          adopted = true;
          log('[pet-proc] 发现已在运行的实例 pid=' + live.pid + ' port=' + live.port + '（借用，不接管）');
          return { ok: true, base: base, token: token, port: port, pid: Number(live.pid), adopted: true };
        }
        return spawnOwn();
      });
    }
    return spawnOwn();
  }

  function spawnOwn() {
    starting = new Promise(function (resolve) {
      const node = nodeExe && fileOk(nodeExe) ? nodeExe : process.execPath;
      const args = [standalone, '--port', String(wantPort)];
      const env = Object.assign({}, process.env, {
        DSH_HOME: dshHome,
        DSH_PET_LOG_DEBUG: process.env.DSH_PET_LOG_DEBUG || '0',
        // 工作台模式：dsh-pet 桌面菜单收起自带的第二套 AI / 余额 / 待办等入口（见 桌宠\patch\workbench-menu.mjs）
        DSH_PET_WORKBENCH: '1',
        // 桌面「对话」输入框的提交地址：不传就退回 dsh-pet 自己的 /chat（独立 AI，未配置会失败）
        DSH_PET_CHAT_URL: wantChatUrl,
        // 工作台待办桥：D 快捷键改开人格待办（真源 _待办.md），不再打开 dsh-pet 自己那份空列表
        DSH_PET_TODO_URL: wantChatUrl ? String(wantChatUrl).replace(/\/pet\/chat$/, '/pet/todo') : '',
      });
      // 别把壳的 Electron 身份带进子进程：node 由 nodeExe 跑，除非退回 Electron 内置 Node
      delete env.ELECTRON_RUN_AS_NODE;
      if (node === process.execPath && !/node\.exe$/i.test(path.basename(node))) env.ELECTRON_RUN_AS_NODE = '1';
      if (electronExe && fileOk(electronExe)) env.DSH_PET_ELECTRON_PATH = electronExe;
      else delete env.DSH_PET_ELECTRON_PATH;

      stopping = false;
      lastError = '';
      let proc;
      try {
        proc = spawn(node, args, {
          cwd: vendorDir,
          env: env,
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
        });
      } catch (e) {
        starting = null;
        lastError = 'spawn 失败：' + ((e && e.message) || e);
        log('[pet-proc] ' + lastError);
        resolve({ ok: false, error: lastError });
        return;
      }
      child = proc;
      childPid = proc.pid;
      adopted = false;
      let spawnFailed = '';
      proc.on('error', function (e) {
        spawnFailed = 'spawn 失败：' + String((e && e.message) || e);
        log('[pet-proc] ' + spawnFailed);
      });
      proc.stderr.on('data', function (d) {
        const text = String(d || '').trim();
        if (text) log('[pet-proc] ' + text.slice(0, 300));
      });
      proc.on('exit', onExit);
      log('[pet-proc] 启动 dsh-pet 独立模式：pid=' + proc.pid + ' port=' + wantPort + ' node=' + node);
      waitReady(proc.pid, START_TIMEOUT_MS, function () { return spawnFailed; }).then(function (r) {
        starting = null;
        if (!r.ok) {
          lastError = '启动失败：' + r.error;
          log('[pet-proc] ' + lastError);
          killTree(proc.pid);
          if (child === proc) { child = null; childPid = 0; }
          scheduleRestart();
          resolve({ ok: false, error: lastError });
          return;
        }
        base = r.base;
        token = r.token;
        port = r.port;
        adopted = false;
        restarts = 0;
        if (stableTimer) clearTimeout(stableTimer);
        stableTimer = setTimeout(function () { restarts = 0; }, 60000);
        if (stableTimer.unref) stableTimer.unref();
        // 设置页地址带 #token=，日志里必须打码（令牌等价登录态）
        const safeUrl = String(r.settingsUrl || '').replace(/(#token=)[^&]+/i, '$1***');
        log('[pet-proc] 就绪：' + base + '（pid ' + r.pid + (safeUrl ? '，设置页 ' + safeUrl : '') + '）');
        resolve({ ok: true, base: base, token: token, port: port, pid: r.pid, adopted: false, settingsUrl: r.settingsUrl });
      });
    });
    return starting;
  }

  /** Windows 下 child.kill 只杀 node，helper 是孙进程；整棵树一起收。 */
  function killTree(pid) {
    if (!pid) return;
    if (process.platform === 'win32') {
      try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 8000 }); } catch (e) {
        log('[pet-proc] 杀进程树失败 pid=' + pid + '：' + ((e && e.message) || e));
      }
      return;
    }
    try { process.kill(pid, 'SIGTERM'); } catch (e) { log('[pet-proc] 结束进程失败 pid=' + pid + '：' + ((e && e.message) || e)); }
  }

  /** 优雅停止：先 POST /shutdown（它会 dispose 掉 helper），再兜底杀树。 */
  async function stop() {
    stopping = true;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    if (starting) { try { await starting; } catch (e) { /* 启动失败也要继续收尾 */ } }
    if (adopted) {
      log('[pet-proc] 借用的是别的实例，不关它');
      forget();
      stopping = false;
      return { ok: true, skipped: true };
    }
    const pid = childPid;
    if (base && token && pid) {
      const r = await request('POST', 'http://127.0.0.1:' + port + '/shutdown', undefined, token, 1500);
      if (!r.ok) log('[pet-proc] /shutdown 未应答（' + (r.error || ('HTTP ' + (r.status || '?'))) + '），走杀进程树');
    }
    const deadline = Date.now() + 2500;
    while (pid && pidAlive(pid) && Date.now() < deadline) {
      await new Promise(function (r) { setTimeout(r, 200); });
    }
    if (pid && pidAlive(pid)) killTree(pid);
    child = null;
    forget();
    stopping = false;
    log('[pet-proc] 已停止');
    return { ok: true };
  }

  /** 进程退出兜底（app 的 before-quit 里同步调）：不等 HTTP，直接杀树。 */
  function stopSync() {
    stopping = true;
    if (retryTimer) { try { clearTimeout(retryTimer); } catch (e) { /* ignore */ } retryTimer = null; }
    const pid = childPid;
    if (pid && pidAlive(pid)) killTree(pid);
    child = null;
    forget();
  }

  /** 给设置面板/顶栏看的只读状态：令牌只说有没有，不回显。 */
  /** 带凭据的设置页地址：dsh-pet 的 /chat 必须带 token，裸开 /standalone-ai/ 会 chat HTTP 403。 */
  function settingsUrl() {
    const r = runtime() || {};
    const p = Number(port || r.port || 0);
    const t = String(token || r.token || '');
    if (!p || !t) return '';
    return 'http://127.0.0.1:' + p + '/standalone-ai/#token=' + encodeURIComponent(t);
  }

  function status() {
    return {
      running: !!(base && token),
      adopted: adopted,
      base: base,
      port: port,
      pid: childPid || (adopted && runtime() ? Number(runtime().pid) : 0),
      hasToken: !!token,
      version: version(),
      vendorDir: vendorDir,
      nodeExe: nodeExe,
      electronExe: electronExe,
      autoRestart: autoRestart,
      restarts: restarts,
      lastError: lastError,
      runtimeFile: runtimeFile,
    };
  }

  return {
    ensure: ensure,
    stop: stop,
    stopSync: stopSync,
    status: status,
    settingsUrl: settingsUrl,
    check: check,
    version: version,
    runtimeFile: runtimeFile,
    userConfig: userConfig,
  };
}

module.exports = { createService, ROUTE_SEGMENT, DEFAULT_PORT, electronExeOf, readJsonc };
