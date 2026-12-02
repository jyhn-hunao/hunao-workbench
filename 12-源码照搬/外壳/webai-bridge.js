// webai-bridge.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 23）
//
// 一个只监听 127.0.0.1 的本地 HTTP 桥，让「任何会话 / 脚本」能免费问顶栏那 5 个网页版 AI：
//   · GET  /webai/keys  有哪些 key（glm / kimi / doubao / qwen / deepseek）；
//   · GET  /webai/state 队列里还有几个在等、等多久；
//   · GET  /webai/who   谁申报了哪个版本的桥、现在会派给哪个窗口（排障用）；
//   · POST /webai/ask   { key, text, timeoutMs } → 派给持有该网页版的前台窗口回答；
//   · POST /pet/chat    桌面身体「对话」输入框的入口 —— 这条不是网页版 AI，
//                       是转给我们自己的对话入口（handlePetChat：人格 / 场景路由 / 记忆）。
//
// 派活机制：请求进 webAiPending 排队 → 广播 window 事件让渲染层里持有该网页版的标签页去问 →
//   答案回来按 id 认领。窗口侧申报版本走 /webai/hello（ipc），版本低于 3.17 的桥不派活。
// ⛔ 端口必须与 petChatBridgeUrl 共用同一份启动快照（WEB_AI_PORT_BOOT）：
//   现读机器配置会出现「面板改了端口没重启，桥指向新端口、服务还在旧端口」。

const http = require('http');
const https = require('https');

module.exports = function register(ctx) {
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const ipcMain = ctx.ipcMain;
  const petBodySvc = ctx.petBodySvc;
  const petBehavior = ctx.petBehavior;
  const WEB_AI_PORT_BOOT = ctx.WEB_AI_PORT_BOOT;
  const getMainWindow = ctx.getMainWindow;
  const getFocusedWin = ctx.getFocusedWin;

  // ===== 内置网页版 AI 桥：让任何会话/脚本能“免费问顶栏那 5 个网页版”（2026-09-21 第 10 轮）=====
  // 需求：会话想省钱 / API 额度用完时，把活儿外包给免费网页版（DeepSeek·豆包·通义·智谱·Kimi）。
  // 链路：脚本 → POST http://127.0.0.1:31239/webai/ask → broadcast('webai:task')
  //      → 渲染层 renderer\webai-bridge.js 在对应 <webview> 里输入问题、等回答 → IPC webai:done → 回包。
  // 为什么这么绕：会话（引擎侧）只会跑命令，进程外只有 HTTP 进得来；而网页版是**渲染层**的 <webview>
  //   （partition=persist:webai-<key>，登录态在那儿），主进程碰不到它的 DOM —— 所以必须借渲染层的手。
  // 安全：只监听 127.0.0.1，不对外；claim 机制保证多窗口时只有一个窗口干活（不会问两遍）。
  const WEB_AI_PORT = WEB_AI_PORT_BOOT;   // 与 petChatBridgeUrl 同一个快照（2026-12-01）
  // 桌面身体「对话」输入框 → 人格主会话：dsh-pet 的输入框 POST 到这里。
  // 只监听 127.0.0.1；先回 ok 让输入框收起，回复由 petBodySvc.petChatSvc 后台等到后推桌面气泡。
  function handlePetChat(req, res) {
    const reply = function (code, obj) {
      // dsh-pet 的输入框从 file:// 渲染端起 fetch：必须给 CORS，否则浏览器先拦掉，表现为「对话失败」
      res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify(obj));
    };
    let body = '';
    let dead = false;
    req.on('data', function (chunk) {
      if (dead) return;
      body += chunk;
      if (body.length > 256 * 1024) { dead = true; reply(413, { ok: false, reason: 'bad-request', message: '话太长了' }); req.destroy(); }
    });
    req.on('end', async function () {
      if (dead) return;
      let p = null;
      try { p = JSON.parse(body || '{}'); } catch (e) {
        return reply(400, { ok: false, reason: 'bad-request', message: '请求格式不对' });
      }
      if (p && p.attachment) {
        return reply(200, { ok: false, reason: 'bad-request', message: '图片先不支持，先用文字' });
      }
      const text = String((p && p.text) || '').trim();
      if (!text) return reply(200, { ok: false, reason: 'bad-request', message: '先写一句再发' });
      // 「歇着吧」「起来吧」「跳个舞」是身体意图，不投给大脑：否则会先把回复说完再动，看起来像没停。
      // 只认很短的祈使句（intentOf 的具体规则在 pet-behavior.js / pet-actions.js），正常聊天不会误触。
      const bodyCmd = petBehavior.commandOf(text);
      const bodyIntent = petBehavior.intentOf(text);
      if (bodyCmd || bodyIntent) {
        if (!petBodySvc.getBodyClient()) {
          return reply(200, { ok: false, reason: 'pet-not-connected', message: '桌面身体还没连上' });
        }
        try {
          if (bodyIntent && bodyIntent.kind === 'action' && bodyIntent.anim) {
            // 先登记“这句已被对话入口处理”，再给导演加手动动作保护窗口。
            // 必须早于 await：导演的 timer 可能在 wake / anim 的 HTTP 往返里插进来，
            // 把刚点播的动作又用待机 / 随机动作盖掉。
            if (typeof petBehavior.markCommandHandled === 'function') petBehavior.markCommandHandled(text);
            if (petBodySvc.getBehaviorDirector() && typeof petBodySvc.getBehaviorDirector().noteManualAction === 'function') {
              petBodySvc.getBehaviorDirector().noteManualAction(bodyIntent.anim, petBehavior.MANUAL_HOLD_MS);
            }
            // 睡着时点动作：先叫醒，否则 /anim 会被 resting 门禁拒掉。
            if (typeof petBodySvc.getBodyClient().isResting === 'function' && petBodySvc.getBodyClient().isResting()) {
              await petBodySvc.getBodyClient().wake();
            }
            const r = await petBodySvc.getBodyClient().anim(bodyIntent.anim);
            log('[pet-chat] 动作「' + text + '」→ ' + bodyIntent.anim + '：' + (r && r.ok ? 'ok' : ((r && (r.reason || r.error)) || 'unknown')));
            if (!r || r.ok === false) {
              if (petBodySvc.getBehaviorDirector() && typeof petBodySvc.getBehaviorDirector().clearManualAction === 'function') {
                petBodySvc.getBehaviorDirector().clearManualAction(bodyIntent.anim);
              }
              return reply(200, { ok: false, reason: (r && r.reason) || 'body-failed', message: '这个动作没播成：' + ((r && (r.reason || r.error)) || 'unknown') });
            }
            // 动作受理后按真实回执提前释放保护窗口：播完 / 失败 / 取消都撤，别白静 30 秒。
            // 不 await：回复先出去，回执在后台收（最长 15 秒，超时就保留原保护窗口）。
            const playbackId = r && r.playbackId ? String(r.playbackId) : '';
            const director = petBodySvc.getBehaviorDirector();
            if (playbackId && director && typeof director.clearManualAction === 'function') {
              petBodySvc.getBodyClient().playback(playbackId, 15000).then(function (done) {
                if (done && done.matched) {
                  director.clearManualAction(bodyIntent.anim);
                  log('[pet-chat] 动作回执 ' + playbackId + ' → ' + done.status + '，保护窗口提前释放');
                }
              }).catch(function (e) {
                log('[pet-chat] 动作回执查询失败：' + ((e && e.message) || e));
              });
            }
            return reply(200, { ok: true, action: bodyIntent.anim, label: bodyIntent.label });
          }
          const r = bodyCmd === 'rest' ? await petBodySvc.getBodyClient().sleep() : await petBodySvc.getBodyClient().wake();
          log('[pet-chat] 身体命令「' + text + '」→ ' + bodyCmd + '：' + (r && r.ok ? 'ok' : ((r && r.reason) || 'unknown')));
          if (!r || r.ok === false) {
            const msg = bodyCmd === 'rest' ? '这会儿还在说话，等它说完再歇' : '没叫醒：' + ((r && r.reason) || 'unknown');
            return reply(200, { ok: false, reason: (r && r.reason) || 'body-failed', message: msg });
          }
          if (typeof petBehavior.markCommandHandled === 'function') petBehavior.markCommandHandled(text);
          return reply(200, { ok: true, command: bodyCmd });
        } catch (e) {
          log('[pet-chat] 身体命令失败：' + ((e && e.message) || e));
          return reply(200, { ok: false, reason: 'body-failed', message: '没执行：' + ((e && e.message) || e) });
        }
      }
      // 睡着时来了新对话：先叫醒再接话，别让她带着睡姿回消息；叫醒失败也继续投，气泡取锁时还会再叫醒。
      if (petBodySvc.getBodyClient() && typeof petBodySvc.getBodyClient().isResting === 'function' && petBodySvc.getBodyClient().isResting()) {
        try {
          const wr = await petBodySvc.getBodyClient().wake();
          log('[pet-chat] 新对话 → 先叫醒：' + (wr && wr.ok ? 'ok' : ((wr && wr.reason) || 'unknown')));
        } catch (e) {
          log('[pet-chat] 新对话叫醒失败：' + ((e && e.message) || e));
        }
      }
      try {
        const r = await petBodySvc.petChatSvc.ask(text);
        if (!r || r.ok === false) {
          return reply(200, { ok: false, reason: r && r.reason || 'bad-request', message: r && r.message || '这句没发出去' });
        }
        return reply(200, { ok: true });
      } catch (e) {
        log('[pet-chat] 投递失败：' + ((e && e.message) || e));
        return reply(502, { ok: false, reason: 'generate-error', message: '没投出去：' + ((e && e.message) || e) });
      }
    });
  }
  const WEB_AI_KEYS = [
    { key: 'deepseek', name: 'DeepSeek', url: 'https://chat.deepseek.com/' },
    { key: 'doubao', name: '豆包', url: 'https://www.doubao.com/chat/' },
    { key: 'tongyi', name: '通义千问', url: 'https://tongyi.aliyun.com/qianwen/' },
    { key: 'chatglm', name: '智谱清言', url: 'https://chatglm.cn/main/alltoolsdetail' },
    { key: 'kimi', name: 'Kimi', url: 'https://www.kimi.com/' }
  ];   // ⚠ 这份表必须和 renderer\renderers.js 的 WEB_AI 一致（check-gui.mjs 会比对）
  const webAiPending = new Map();
  let webAiSeq = 0;
  // ★多窗口安全（v3.17，2026-09-23）★
  // 每个窗口都是**独立一整套壳**（自带 preload + 渲染器 + 一份 webai-bridge.js），而分离窗口那份桥
  // 只在它自己那次加载/⟳ 时才更新 —— 用户分屏常驻时它可能很久都是旧代码。旧桥的判正文逻辑是老的，
  // 抢到活就把正文切错（实测：菜单墙 / 页脚 / 上一轮内容，现象像"你刚改的判据坏了"，能白查一整轮）。
  // 所以派发**必须挑窗口**，三道闸：
  //   闸 1：窗口加载完（did-finish-load）问一次它的桥版本；只挑**版本相等**的 ⇒ 旧桥窗口直接出局。
  //   闸 2：抢单必须来自派发目标。闸 3：交卷也必须来自派发目标（旧桥不一定申报）。
  const WEB_AI_BRIDGE_MIN = '3.17';               // 桥的**最低**可用版本（真正的派活基准见 WEB_AI_WANT）
  const webAiWinVer = new Map();                  // webContents.id → { ver, title }
  // ★2026-09-26★ 派活基准改成**动态 = 见过的最新桥版本**。
  //   原来拿上面那个常量判等 ⇒ 桥一升版（今天 3.17→3.24），所有新窗口都被判成"旧桥、不再派活"，
  //   现象却是"`[[peek]]` 偶尔能通、一打字必失败"，查了半天才发现是这儿 ⇒ 桥升级不该再改主进程。
  let WEB_AI_WANT = WEB_AI_BRIDGE_MIN;
  function webAiVerNum(v) { return String(v || '').split('.').map(function (x) { return parseInt(x, 10) || 0; }); }
  function webAiVerGt(a, b) {
    const x = webAiVerNum(a), y = webAiVerNum(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
    return false;
  }
  // 派发目标：**主窗口优先**（用户 2026-09-23 定的口径：分屏时以主窗口为基准）→ 聚焦 → 最后聚焦 → 任意
  // 为什么不再"聚焦优先"：分屏时焦点常在别的场景窗口上，任务就被派给那份可能很旧的桥了。
  function webAiTargetWindow() {
    const E = require('electron').BrowserWindow;
    const alive = function (w) { return w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed(); };
    const ready = function (w) {
      if (!alive(w)) return false;
      const rec = webAiWinVer.get(w.webContents.id);
      return !!rec && rec.ver === WEB_AI_WANT;   // 没申报 / 不是最新版 = 不派（基准是动态的最新版）
    };
    const cands = [getMainWindow(), E.getFocusedWindow(), getFocusedWin()];
    const all = E.getAllWindows().filter(alive);
    for (let i = 0; i < all.length; i++) cands.push(all[i]);
    for (let i = 0; i < cands.length; i++) if (ready(cands[i])) return cands[i];
    // 一个都没申报（比如刚启动还在加载）：退回旧口径，让闸 2/闸 3 去挡 —— 总比"没窗口可用"强
    for (let i = 0; i < cands.length; i++) if (alive(cands[i])) return cands[i];
    return null;
  }
  function webAiAsk(key, text, opts) {
    return new Promise(function (resolve) {
      const k = String(key || '').trim();
      const known = WEB_AI_KEYS.map(function (s) { return s.key; });
      if (known.indexOf(k) < 0) { resolve({ ok: false, key: k, err: '不认识的 key：' + k + '（可用：' + known.join(' / ') + '）' }); return; }
      const t = String(text || '');
      if (!t.trim()) { resolve({ ok: false, key: k, err: '问题是空的' }); return; }
      const target = webAiTargetWindow();
      if (!target) { resolve({ ok: false, key: k, err: '工作台窗口还没起来（GUI 正在启动？）' }); return; }
      const targetId = target.webContents.id;
      const targetTitle = (function () { try { return target.getTitle(); } catch (e) { return ''; } })();
      const id = 'w' + (++webAiSeq) + '-' + Date.now().toString(36);
      const timeoutMs = Math.max(5000, Math.min(600000, Number((opts && opts.timeoutMs) || 180000)));
      const timer = setTimeout(function () {
        if (!webAiPending.has(id)) return;
        webAiPending.delete(id);
        resolve({ ok: false, id: id, key: k, err: '超时（' + Math.round(timeoutMs / 1000) + 's）：网页版没回完话，或那个窗口没在跑' });
      }, timeoutMs + 8000);
      webAiPending.set(id, { id: id, key: k, text: t, t0: Date.now(), resolve: resolve, timer: timer, claimed: false, winId: targetId, winTitle: targetTitle });
      try { target.webContents.send('webai:task', { id: id, key: k, text: t, timeoutMs: timeoutMs }); }
      catch (e) {
        clearTimeout(timer); webAiPending.delete(id);
        resolve({ ok: false, key: k, err: '派发失败：' + String((e && e.message) || e) });
        return;
      }
      // 日志里带上窗口标题：多窗口时这一行就是"谁在抢单"的铁证
      log('[webai] → ' + k + ' 任务 ' + id + '（' + t.slice(0, 24) + '…）→ 窗口「' + targetTitle + '」');
    });
  }
  ipcMain.handle('webai:ask', function (e, key, text, opts) { return webAiAsk(key, text, opts); });
  ipcMain.handle('webai:claim', function (e, id) {
    const t = webAiPending.get(String(id || ''));
    if (!t || t.claimed) return false;          // 只有一个窗口能抢到
    // 只认派发目标的抢单：旧版桥（别的窗口）就算收到了也不让它接活
    if (t.winId && e.sender.id !== t.winId) {
      log('[webai] ⛔ 忽略抢单：窗口 id ' + e.sender.id + ' ≠ 目标 ' + t.winId +
        '（那是**旧桥**，正文可能被切错；关掉那个窗口再重开、或点它上面的 ⟳）');
      return false;
    }
    t.claimed = true; t.winId = e.sender.id;
    return true;
  });
  // 窗口加载完就来申报自己的桥版本 ⇒ 派发时只挑"版本相等"的窗口（旧桥窗口直接出局，不用等它抢单才发现）
  ipcMain.handle('webai:bridge', function (e, ver) {
    const E = require('electron').BrowserWindow;
    const w = E.fromWebContents(e.sender);
    let title = '';
    try { title = w ? w.getTitle() : ''; } catch (x) { warnOnce("main", x) }
    const v = String(ver || '?');
    const prev = webAiWinVer.get(e.sender.id);
    webAiWinVer.set(e.sender.id, { ver: v, title: title });
    if (webAiVerGt(v, WEB_AI_WANT)) WEB_AI_WANT = v;   // ★动态基准：谁报得比基准新，以后就派给这个版本
    const isMain = !!w && w === getMainWindow();
    if (!prev || prev.ver !== v) {
      log('[webai] 窗口申报桥版本 v' + v + (isMain ? '（主窗口）' : '（场景窗口）') + '：' + title +
        (v === WEB_AI_WANT ? ' ✓' : ' ⚠ 低于当前基准 v' + WEB_AI_WANT + ' ⇒ 不派活给它（点它的 ⟳ 或关掉重开）'));
    }
    return { ver: v, want: WEB_AI_WANT, ok: v === WEB_AI_WANT, isMain: isMain };
  });
  // 体检用：谁申报了什么版本、当前会派给谁 —— 排障时一条命令看清，不用靠猜
  ipcMain.handle('webai:who', function () {
    const E = require('electron').BrowserWindow;
    const list = [];
    webAiWinVer.forEach(function (rec, id) { list.push({ id: id, ver: rec.ver, title: rec.title, ok: rec.ver === WEB_AI_WANT }); });
    const t = webAiTargetWindow();
    let tTitle = ''; try { tTitle = t ? t.getTitle() : ''; } catch (e) { warnOnce("main", e) }
    return { want: WEB_AI_WANT, windows: list, target: tTitle, pending: webAiPending.size };
  });
  ipcMain.handle('webai:done', function (e, id, r) {
    const t = webAiPending.get(String(id || ''));
    if (!t) return false;
    // 闸 3：交卷也必须来自派发目标 —— 旧桥可能压根不申报、直接干完就交（那就把它的结果扔掉）
    if (t.winId && e.sender.id !== t.winId) {
      log('[webai] ⛔ 忽略交卷：窗口 id ' + e.sender.id + ' ≠ 目标 ' + t.winId + '（旧桥给的结果不可信，已丢弃）');
      return false;
    }
    clearTimeout(t.timer);
    webAiPending.delete(t.id);
    log('[webai] ← ' + t.key + ' 任务 ' + t.id + '：' + (r && r.ok ? '成功 ' + String((r && r.text) || '').length + ' 字' : '失败 ' + ((r && r.err) || '')));
    t.resolve(Object.assign({ id: t.id, key: t.key, elapsedMs: Date.now() - t.t0 }, r || {}));
    return true;
  });
  ipcMain.handle('webai:state', function () {
    return {
      port: WEB_AI_PORT,
      keys: WEB_AI_KEYS.map(function (s) { return s.key; }),
      pending: Array.from(webAiPending.values()).map(function (t) {
        return { id: t.id, key: t.key, claimed: t.claimed, ageMs: Date.now() - t.t0, winTitle: t.winTitle || '', text: t.text.slice(0, 40) };
      })
    };
  });
  const webAiServer = http.createServer(function (req, res) {
    const json = function (code, obj) {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(obj));
    };
    const u = (req.url || '/').split('?')[0];
    // 桌面「对话」输入框：dsh-pet helper 的 /chat 被补丁指到这里（见 桌宠\patch\workbench-menu.mjs）
    if (u === '/pet/chat' && req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'content-type',
        'Access-Control-Max-Age': '600',
      });
      res.end();
      return;
    }
    if (u === '/pet/chat' && req.method === 'POST') { handlePetChat(req, res); return; }
    // 工作台待办桥（2026-12-02）：dsh-pet 的 D 快捷键在工作台模式下不再打开它自己的空待办面板，
    // 改为 POST 这里，由壳把主窗口的「人格待办」弹出来。真源是 场景记忆\胡闹的大肥鱼\_待办.md。
    if (u === '/pet/todo' && req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'content-type',
        'Access-Control-Max-Age': '600',
      });
      res.end();
      return;
    }
    if (u === '/pet/todo' && req.method === 'POST') {
      const r = petBodySvc && typeof petBodySvc.openTopbarPending === 'function'
        ? petBodySvc.openTopbarPending()
        : { ok: false, error: '主进程没提供 openTopbarPending' };
      res.writeHead(r && r.ok ? 200 : 502, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify(r || { ok: true }));
      return;
    }
    if (u === '/webai/keys' && req.method === 'GET') { json(200, { keys: WEB_AI_KEYS }); return; }
    if (u === '/webai/state' && req.method === 'GET') {
      json(200, {
        port: WEB_AI_PORT,
        pending: Array.from(webAiPending.values()).map(function (t) { return { id: t.id, key: t.key, claimed: t.claimed, ageMs: Date.now() - t.t0 }; })
      });
      return;
    }
    // 排障：谁申报了哪个版本的桥、现在会派给哪个窗口（= 分屏/多窗口时"到底谁在答"，一条命令看清）
    if (u === '/webai/who' && req.method === 'GET') {
      const E = require('electron').BrowserWindow;
      const list = [];
      webAiWinVer.forEach(function (rec, id) { list.push({ id: id, ver: rec.ver, title: rec.title, ok: rec.ver === WEB_AI_WANT }); });
      const t = webAiTargetWindow();
      let tTitle = ''; try { tTitle = t ? t.getTitle() : ''; } catch (e) { warnOnce("main", e) }
      json(200, { want: WEB_AI_WANT, windows: list, target: tTitle, stale: list.filter(function (x) { return !x.ok; }).length });
      return;
    }
    if (u === '/webai/ask') {
      if (req.method !== 'POST') { json(405, { ok: false, err: '这个端点要用 POST' }); return; }
      let body = '';
      req.on('data', function (c) { body += c; if (body.length > 1e6) req.destroy(); });
      req.on('end', async function () {
        let p = null;
        try { p = JSON.parse(body || '{}'); } catch (e) { json(400, { ok: false, err: '请求体不是 JSON' }); return; }
        const r = await webAiAsk(p.key, p.text, p);
        json(r.ok ? 200 : 502, r);
      });
      return;
    }
    json(404, { ok: false, err: '没有这个端点', endpoints: ['GET /webai/keys', 'GET /webai/state', 'GET /webai/who', 'POST /webai/ask {key,text,timeoutMs}'] });
  });
  webAiServer.on('error', function (e) { log('[webai] 桥服务起不来（端口 ' + WEB_AI_PORT + '）：' + e.message); });

  // 启动监听（原来是 main.js 文件末尾的两行；搬过来保持同样时机）
  function start() {
    webAiServer.listen(WEB_AI_PORT, '127.0.0.1', function () {
      log('[webai] 网页版 AI 桥已就绪: http://127.0.0.1:' + WEB_AI_PORT + '/webai/keys（会话可用 scripts\\webai.mjs 问免费网页版）');
    });
  }

  return { webAiServer: webAiServer, WEB_AI_PORT: WEB_AI_PORT, start: start };
};
