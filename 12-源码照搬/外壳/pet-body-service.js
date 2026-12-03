// pet-body-service.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 22）
//
// 桌面身体（dsh-pet 0.4.9）的壳侧全套：
//   · 连接与重连：两种接法（standalone 由壳拉进程 / engine 连引擎插件），进程没起来只记一次日志、自动重试；
//   · 状态推送 ticker：人格四态、任务进度、待办计数 → 身体的 work-status；
//   · 说话：长回复按句读切气泡，串行队列，说的时候暂停状态推送（否则正文被 work-status 顶掉）；
//   · 右键菜单：dsh-pet 只回 label，动作表在这边（petMenuMap）；菜单注册是进程内存态，重载就清空，
//     所以轮询发现 unknown-owner 会立刻重注册；
//   · 通知：sections.notify 是单槽，长轮询抓到就广播 topbar:toast（系统通知由 dsh-pet 自己发，启动时关掉统一走顶栏）；
//   · 上游形象/动作检查：6 小时一次，停身体/退出时一并收掉。
//
// ⛔ 不借它的 chat/whisper/balance：人格、场景路由、待批准、记忆都在我们这边，只是把状态推过去。
// ⚠ 所有可变状态（client / timer / runId / director / 队列 / 计数器）都归本模块，
//   外面一律经 getter 取现值 —— 按值传等于传快照，重连后就失效了。

const petState = require('./pet-state');
const petBody = require('./pet-body');
const petProcMod = require('./pet-process');
const petPersona = require('./pet-persona');
const petSocialSvc = require('./pet-social-echo');
const petChatMod = require('./pet-dialog');
const petBehavior = require('./pet-behavior');

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const spawn = ctx.spawn;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const broadcast = ctx.broadcast;
  const petSvc = ctx.petSvc;
  const openSceneWindow = ctx.openSceneWindow;
  const BASE = ctx.BASE;
  const DSH_HOME = ctx.DSH_HOME;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;
  const PACKAGED = ctx.PACKAGED;
  const app = ctx.app;
  const resolveNodeExe = ctx.resolveNodeExe;
  const petChatBridgeUrl = ctx.petChatBridgeUrl;
  const pendingApprovalCount = ctx.pendingApprovalCount;
  const socialStateSvc = ctx.socialStateSvc;
  const getAutoMaint = ctx.getAutoMaint;
  const getMainWindow = ctx.getMainWindow;
  const getHarnessToken = ctx.getHarnessToken;
  const findSceneWindow = ctx.findSceneWindow;
  const listScenarios = ctx.listScenarios;
  const PET_UPSTREAM_TOOL = ctx.PET_UPSTREAM_TOOL;

  let petBodyClient = null;
  let petBodyTimer = null;
  let petBehaviorDirector = null;  // 动作导演：随身体启动，停身体时一起收掉
  let petUpstreamTimer = null;     // dsh-pet 上游形象/动作更新：6 小时查一次
  let petUpstreamKick = null;      // 启动后的第一次延迟检查
  let petUpstreamProc = null;      // 正在跑的检查进程，停身体 / 退出时一并收掉
  let petBodyRunId = 0;            // 每次重连 +1：旧的菜单轮询/通知长轮询看到它变了就自己退场
  // 桌面气泡分段的串行队列：说长回复时暂停状态推送，避免 dsh-pet 的 work-status 气泡把正文顶掉。
  let petSpeechQueue = Promise.resolve();
  let petSpeechPending = 0;
  const petSpokenTurns = new Map(); // sessionId → 已由「对话」输入框说过的一轮，防止任务完成时再重复说一遍
  const PET_BUBBLE_MAX = 40;        // 一屏气泡约 4 行；超长回复按句读切成多个气泡
  const PET_BUBBLE_SEGMENTS = 6;    // 一次最多 6 个气泡，剩下的用省略号收束，避免把桌面刷屏
  // 桌面输入框的桥：投递到人格主会话，回复只回桌面气泡（不进第二套 AI）。
  const petChatSvc = petChatMod.create({
    base: BASE,
    dshHome: DSH_HOME,
    log: log,
    // 每轮投递前取一行本体状态：AI 不用猜「身体开没开」，也不用截图验证。
    bodyStatus: function () {
      return petBodyClient && typeof petBodyClient.status === 'function' ? petBodyClient.status() : null;
    },
    onReply: function (r) {
      if (!r) return;
      // 主会话可能正在跑别的活：队列里还没轮到，输入框已经收了，先给她一句「在忙」，别让桌面看起来没反应
      const text = r.ok && r.text ? r.text : (r.reason === 'timeout' ? '这会儿还在忙，等这轮完了再回你。' : '');
      if (!text) return;
      // 对话回复已经由这里负责说：记下这一轮，任务完成 watcher 不要再重复说一遍
      if (r.ok && r.turn) markPetSpoken(r.sessionId, r.turn);
      speakPetText(text, 'pet-chat');
    }
  });
  let petBodyStarting = null;      // 正在启动的 Promise（并发调用共享同一次，避免拉两个进程）
  let petProcSvc = null;           // dsh-pet 独立模式的进程面（只建一次）
  let petSocialEcho = null;        // 社交通道 → 桌宠气泡（随身体启停；standalone/engine 都可）
  let petMenuMap = {};             // 菜单 label → 动作；dsh-pet 只回 label，动作表留在这边
  let petNotifyCounter = 0;        // 已转发过的 notify 帧序号，防同一帧重复弹顶栏

  function markPetSpoken(sessionId, turn) {
    const s = String(sessionId || '');
    const t = Number(turn) || 0;
    if (!s || !t) return;
    petSpokenTurns.set(s, Math.max(Number(petSpokenTurns.get(s)) || 0, t));
    if (petSpokenTurns.size > 50) {
      const first = petSpokenTurns.keys().next().value;
      if (first) petSpokenTurns.delete(first);
    }
  }

  function petBubbleSegments(text) {
    let t = String(text == null ? '' : text).replace(/\r/g, '')
      .replace(/```[a-zA-Z0-9_-]*\s*/g, '')
      .replace(/```/g, '')
      .replace(/^#{1,6}\s*/gm, '')
      .replace(/^>\s*/gm, '')
      .replace(/^\s*[-+]\s+/gm, '')
      .replace(/[*_`]/g, '')
      .replace(/\|/g, ' ');
    t = t.replace(/[ \t]+/g, ' ').trim();
    if (!t) return [];
    const chars = Array.from(t);
    const parts = [];
    let i = 0;
    while (i < chars.length && parts.length < PET_BUBBLE_SEGMENTS) {
      let end = Math.min(i + PET_BUBBLE_MAX, chars.length);
      if (end < chars.length) {
        for (let j = end; j > i + 8; j -= 1) {
          if ('。！？；，,.!?;:\n'.indexOf(chars[j - 1]) >= 0) { end = j; break; }
        }
      }
      const part = chars.slice(i, end).join('').trim();
      if (part) parts.push(part);
      i = end;
      while (i < chars.length && /\s/.test(chars[i])) i += 1;
    }
    if (i < chars.length && parts.length) parts[parts.length - 1] += '…';
    return parts;
  }

  // 1. 说一段正文：按 40 码点切气泡，串行发，发完一个等它显示再发下一个
  //    为什么串行：dsh-pet 的 broadcast 是单气泡槽，连发会把前一段顶掉。
  function speakPetText(text, source) {
    const t = String(text == null ? '' : text).trim();
    if (!t) return;
    // 用户明确让她歇着：自动任务完成 / 社交回声的气泡不再取锁，取锁会把睡姿叫醒。
    // 桌宠对话例外——handlePetChat 在 ask 之前已经 wake，到这里 isResting 必为 false。
    if (petBodyClient && typeof petBodyClient.isResting === 'function' && petBodyClient.isResting()) {
      log('[pet-say] 正在休息，跳过气泡' + (source ? '（' + source + '）' : ''));
      return;
    }
    petSpeechPending += 1;
    petSpeechQueue = petSpeechQueue.then(async function () {
      const c = petBodyClient;
      if (!c) {
        log('[pet-say] 回复到了但桌面身体没连上，跳过气泡' + (source ? '（' + source + '）' : ''));
        return;
      }
      const parts = petBubbleSegments(t);
      for (let i = 0; i < parts.length; i += 1) {
        const duration = Math.max(2800, Math.min(7000, 2600 + Array.from(parts[i]).length * 70));
        const r = await c.say(parts[i], { speak: false, duration: duration });
        if (!r || !r.ok) {
          log('[pet-say] 气泡失败：' + ((r && (r.reason || r.error)) || 'unknown'));
          break;
        }
        if (i < parts.length - 1) {
          await new Promise(function (resolve) { setTimeout(resolve, duration + 350); });
        }
      }
    }).catch(function (e) {
      log('[pet-say] 气泡异常：' + ((e && e.message) || e));
    }).finally(function () {
      petSpeechPending = Math.max(0, petSpeechPending - 1);
    });
  }

  function petProc() {
    if (petProcSvc) return petProcSvc;
    // 源码版：源码照搬\桌宠\dsh-pet；安装版：resources\桌宠\dsh-pet（由 package.json 的 extraResources 带过去）
    const vendorDir = PACKAGED
      ? path.join(process.resourcesPath, '桌宠', 'dsh-pet')
      : path.join(path.dirname(__dirname), '桌宠', 'dsh-pet');
    // 开发态复用壳自带的 electron.exe（137MB 不重复下载）；安装版交给 dsh-pet 自己下载到 DSH_HOME\electron
    const electronExe = PACKAGED ? '' : petProcMod.electronExeOf(__dirname);
    petProcSvc = petProcMod.createService({
      vendorDir: vendorDir,
      dshHome: DSH_HOME,
      nodeExe: resolveNodeExe(),
      electronExe: electronExe,
      log: log,
      packaged: PACKAGED,
    });
    return petProcSvc;
  }

  // 关掉桥：清定时器 + 丢客户端；设置里停用身体后下一拍就不再推状态。
  function stopPetBodyBridge() {
    petBodyRunId++;
    if (petBodyTimer) {
      try { clearInterval(petBodyTimer); } catch (e) { log('[pet-body] 清定时器失败: ' + ((e && e.message) || e)); }
      petBodyTimer = null;
    }
    if (petBehaviorDirector) {
      try { petBehaviorDirector.stop(); } catch (e) { log('[pet-behavior] 停止失败: ' + ((e && e.message) || e)); }
      petBehaviorDirector = null;
    }
    stopPetUpstreamWatch();
    if (petSocialEcho) {
      try { petSocialEcho.stop(); } catch (e) { log('[pet-social] 停止失败: ' + ((e && e.message) || e)); }
      petSocialEcho = null;
    }
    petBodyClient = null;
  }
  // 退出时不等 HTTP：直接收掉壳拉起的 dsh-pet（别人的实例由 stopSync 里的 adopted 判定放过）
  app.on('before-quit', function () {
    stopPetBodyBridge();
    if (petProcSvc) {
      try { petProcSvc.stopSync(); } catch (e) { log('[pet-body] 退出清理失败: ' + ((e && e.message) || e)); }
    }
  });

  function startPetBodyBridge() {
    if (petBodyClient) return petBodyClient;
    if (petBodyStarting) return petBodyStarting;
    const s = petSvc.getSettings() || {};
    const b = s.body || {};
    if (b.enabled === false || String(b.kind || 'dsh-pet') !== 'dsh-pet') {
      log('[pet-body] 已关闭（设置 body.enabled=false 或 kind≠dsh-pet）');
      return null;
    }
    // 1.5 无论壳托管还是引擎插件，都先把「人格 + 关系」写进 dsh-pet 用户配置：
    //     独立模式启动时才读 main-config.jsonc，先写后起才能保证第一帧就是她的口吻。
    const ps = petPersona.sync({ settings: s, petId: b.pet, dshHome: DSH_HOME, logger: log });
    if (!ps.ok) log('[pet-body] 人格同步没成：' + (ps.reason || ps.error || 'unknown'));
    petBodyStarting = (async function () {
      try {
        // 1. 定基址与令牌：显式填了 base 或 mode=engine 走引擎插件；否则壳托管独立模式
        let base = String(b.base || '').trim();
        let token = getHarnessToken() || '';
        let mode = String(b.mode || 'auto');
        if (mode === 'engine' || (mode === 'auto' && base)) {
          base = base || (BASE + '/dsh-pet-7340');
          mode = 'engine';
        } else {
          const r = await petProc().ensure({ port: b.port, autoRestart: b.autoRestart !== false, petId: b.pet, chatUrl: petChatBridgeUrl() });
          if (!r.ok) {
            log('[pet-body] 桌面身体起不来：' + (r.error || 'unknown'));
            return null;
          }
          base = r.base;
          token = r.token;
          mode = 'standalone';
        }
        // 2. 建薄客户端：只推状态 / 说话 / 待办 / 菜单，不借它的大脑
        const client = petBody.createClient({
          base: base,
          // 工作台默认把 main 当她的皮肤；dsh-pet 支持多宠时，用户可在设置里选另一只接状态，
          // 其余宠物仍由 dsh-pet 自己管，工作台不删。
          pet: String(b.pet || 'main').trim() || 'main',
          token: token,
          mode: mode,
        });
        petBodyClient = client;
        startPetBodyTicker(client, mode);
        startPetSocialEcho(client);
        return client;
      } finally {
        petBodyStarting = null;
      }
    })();
    return petBodyStarting;
  }
  // 社交回声：只把通道新消息冒个泡，不生成回复、不发送、不占身体 TTS
  function startPetSocialEcho(client) {
    if (petSocialEcho) {
      try { petSocialEcho.stop(); } catch (e) { warnOnce('pet-social-stop', e); }
      petSocialEcho = null;
    }
    const s = petSvc.getSettings() || {};
    const c = s.socialEcho || {};
    if (c.enabled === false) {
      log('[pet-social] 已关闭（设置 socialEcho.enabled=false）');
      return;
    }
    petSocialEcho = petSocialSvc.createService({
      dshHome: DSH_HOME,
      log: log,
      getSettings: function () { return petSvc.getSettings() || {}; },
      say: function (text, opts) { return client.say(text, opts); },
      quietCheck: function () { return petSvc.proactiveGate(petSvc.getSettings(), { quietOnly: true }); },
    });
    const r = petSocialEcho.start();
    log('[pet-social] 启动：' + (r && r.ok ? 'ok' : ((r && r.reason) || 'unknown')));
  }

  // 状态推送 + 菜单/通知轮询：每 2 秒吃一帧；bodyRunId 一变（重连）旧长轮询自己退场
  function startPetBodyTicker(client, mode) {
    const bodyRunId = petBodyRunId;
    let busy = false;
    let lastLine = '';
    let warned = false;
    let announceReady = false;   // 第一次 tick 只记旧轮次，避免启动时把历史回复全播一遍
    async function tick() {
      if (busy) return;
      busy = true;
      try {
        // 1. 全会话算态：审批队列非空时强制 waiting（人的动作优先）
        const st = petState.stateAll(DSH_HOME, { pendingApprovals: pendingApprovalCount() });
        const rows = Array.isArray(st.sessions) ? st.sessions : [];
        if (!announceReady) {
          // 启动 / 重连：把现有轮次当已读；只接之后真正新完成的轮
          for (const row of rows) if (row && row.sessionId && row.lastTurn) markPetSpoken(row.sessionId, row.lastTurn);
          announceReady = true;
        } else {
          const top = st;
          // 只播展示优先级最高的那一条，避免多个场景同时完成时轮番刷屏；对话输入框已经说过的轮次跳过
          if (top && top.state === 'success' && top.sessionId && top.lastTurn && top.lastText
            && top.lastEndKind === 'completed'
            && Number(top.lastTurn) > (Number(petSpokenTurns.get(top.sessionId)) || 0)
            && top.lastTurnEnd && Date.now() - Number(top.lastTurnEnd) < 15000
            && !(petChatSvc && petChatSvc.busy())
            && petSpeechPending === 0) {
            markPetSpoken(top.sessionId, top.lastTurn);
            log('[pet-say] 任务完成 → 说最终正文 ' + Array.from(String(top.lastText)).length + ' 字');
            speakPetText(top.lastText, 'task');
          }
        }
        // 2. 说长回复期间不推状态：dsh-pet 的 work-status 气泡会把刚说的正文顶掉
        if (petSpeechPending > 0) return;
        // 2.1 这一轮已经由对话 / 任务完成播报说过：不再推 success 预览，否则会把完整回复换成前 40 字截断版
        if (st.state === 'success' && st.sessionId && st.lastTurn
          && Number(petSpokenTurns.get(st.sessionId)) >= Number(st.lastTurn)) return;
        // 3. 推给桌面身体；相同 state+task 客户端内部会跳过
        const r = await client.push(st.state, st.task);
        const line = st.state + ' | ' + (st.task || '') + ' | ' + (st.scene || '');
        if (line !== lastLine) {
          log('[pet-body] ' + line + (r && r.ok ? '' : '（未生效：' + ((r && (r.reason || r.error)) || 'unknown') + '）'));
          lastLine = line;
        }
        if (!r || !r.ok) {
          if (!warned) { warned = true; log('[pet-body] 桌面身体未就绪，稍后自动重试：' + ((r && (r.reason || r.error)) || 'unknown')); }
        } else if (warned) {
          warned = false;
          log('[pet-body] 桌面身体已就绪（' + mode + '）');
        }
      } catch (e) {
        warnOnce('pet-body', e);
      } finally {
        busy = false;
      }
    }
    tick();
    petBodyTimer = setInterval(tick, 2000);
    if (petBodyTimer.unref) petBodyTimer.unref();
    // 3.5 动作导演：只在空闲时按情绪 / 作息挑一个动作；工作和完成态仍交给 dsh-pet 的 work-status。
    if (petBehaviorDirector) {
      try { petBehaviorDirector.stop(); } catch (e) { warnOnce('pet-behavior-restart', e); }
      petBehaviorDirector = null;
    }
    petBehaviorDirector = petBehavior.createDirector({
      body: client,
      social: socialStateSvc,
      petState: petState,
      dshHome: DSH_HOME,
      getSettings: function () { return petSvc.getSettings() || {}; },
      getPendingApprovals: pendingApprovalCount,
      isBusy: function () { return !!(petSpeechPending > 0 || (petChatSvc && petChatSvc.busy())); },
      isResting: function () { return !!(petBodyClient && typeof petBodyClient.isResting === 'function' && petBodyClient.isResting()); },
      log: log,
    });
    log('[pet-behavior] 已启动（空闲时按情绪 / 作息选动作，工作状态不抢）');
    startPetUpstreamWatch();
    // 4. 注册右键菜单（工作台 / 人格会话 / 待办 + 全部场景）
    syncPetMenu(client, bodyRunId).catch(function (e) { warnOnce('pet-menu-sync', e); });
    // 5. 持续收菜单点击（长轮询；dsh-pet 重载后自动重注册）
    pollPetMenu(client, bodyRunId).catch(function (e) { warnOnce('pet-menu-poll', e); });
    // 6. 通知桥只在 engine 模式启动：standalone 没有 DSH 事件帧，watch 会一直空转
    if (mode === 'engine') {
      watchPetNotify(client, bodyRunId).catch(function (e) { warnOnce('pet-notify-watch', e); });
      ensurePetTopbarNotify(client, bodyRunId).catch(function (e) { warnOnce('pet-notify-switch', e); });
    } else {
      log('[pet-notify] standalone 模式不启通知桥（没有 DSH 事件帧，系统通知已在配置里关闭）');
    }
  }
  // 换身体设置 / 退出时停上游定时器：清理启动检查、6 小时轮询与在跑的子进程
  function stopPetUpstreamWatch() {
    if (petUpstreamKick) {
      try { clearTimeout(petUpstreamKick); } catch (e) { log('[pet-upstream] 清启动检查失败: ' + ((e && e.message) || e)); }
      petUpstreamKick = null;
    }
    if (petUpstreamTimer) {
      try { clearInterval(petUpstreamTimer); } catch (e) { log('[pet-upstream] 清定时器失败: ' + ((e && e.message) || e)); }
      petUpstreamTimer = null;
    }
    if (petUpstreamProc) {
      try { petUpstreamProc.kill(); } catch (e) { log('[pet-upstream] 清进程失败: ' + ((e && e.message) || e)); }
      petUpstreamProc = null;
    }
  }

  // 上游只报「形象 / 动作」：脚本自己过滤，壳只负责定时跑 + 有新增时弹顶栏。
  function startPetUpstreamWatch() {
    if (petUpstreamTimer || petUpstreamKick) return;
    try {
      if (!getAutoMaint().autoMaintConfig().petUpstream.enabled) {
        log('[pet-upstream] 已关闭（自动维护 → 桌宠上游检查）');
        return;
      }
    } catch (e) {
      log('[pet-upstream] 读开关失败，本轮不启动：' + ((e && e.message) || e));
      return;
    }
    if (!fs.existsSync(PET_UPSTREAM_TOOL)) {
      log('[pet-upstream] 跳过：没有 工具\\pet-upstream-monitor.mjs');
      return;
    }
    function run() {
      if (!fs.existsSync(PET_UPSTREAM_TOOL)) return;
      let out = '';
      let done = false;
      const proc = getAutoMaint().spawnTool(null, PET_UPSTREAM_TOOL, ['check', '--auto', '--json'], { stdio: ['ignore', 'pipe', 'pipe'] });
      petUpstreamProc = proc;
      const killTimer = setTimeout(function () {
        if (done) return;
        done = true;
        try { proc.kill(); } catch (e) { log('[pet-upstream] 超时清进程失败: ' + ((e && e.message) || e)); }
        petUpstreamProc = null;
        log('[pet-upstream] 检查超时（45s），下次再试');
      }, 45000);
      if (killTimer.unref) killTimer.unref();
      proc.stdout.on('data', function (d) { out += String(d); });
      proc.stderr.on('data', function (d) { const s = String(d).trim(); if (s) log('[pet-upstream] ' + s.slice(0, 300)); });
      proc.on('error', function (e) {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        if (petUpstreamProc === proc) petUpstreamProc = null;
        log('[pet-upstream] 起进程失败: ' + ((e && e.message) || e));
      });
      proc.on('exit', function (code) {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        if (petUpstreamProc === proc) petUpstreamProc = null;
        if (code !== 0) {
          log('[pet-upstream] 检查退出码=' + code + (out ? '：' + out.trim().slice(0, 300) : ''));
          return;
        }
        let doc = null;
        try { doc = JSON.parse(out); } catch (e) {
          log('[pet-upstream] 输出不是 JSON：' + out.trim().slice(0, 300));
          return;
        }
        if (!doc || doc.skipped) {
          if (doc && doc.skipped) log('[pet-upstream] 跳过：冷却中');
          return;
        }
        const items = Array.isArray(doc.newRelevant) ? doc.newRelevant : [];
        log('[pet-upstream] 检查完成 · 上游 ' + String((doc.head && doc.head.sha) || '').slice(0, 7) + ' · 新增形象/动作 ' + items.length);
        if (!items.length) return;
        const counts = {};
        for (const x of items) counts[x.category] = (counts[x.category] || 0) + 1;
        const parts = Object.keys(counts).map(function (k) { return k + ' ' + counts[k]; });
        const text = '桌宠上游有 ' + items.length + ' 个新更新（' + parts.join(' / ') + '）；在功能台跑「桌宠上游监控」看清单';
        log('[pet-upstream] ' + text);
        try { broadcast('topbar:toast', { text: text, bad: false, ms: 12000 }); } catch (e) { warnOnce('pet-upstream-toast', e); }
      });
    }
    petUpstreamKick = setTimeout(run, 60000);
    if (petUpstreamKick.unref) petUpstreamKick.unref();
    petUpstreamTimer = setInterval(run, 6 * 3600000);
    if (petUpstreamTimer.unref) petUpstreamTimer.unref();
    log('[pet-upstream] 已启动（每 6 小时查一次，只报形象/动作）');
  }

  // 换身体设置后重来：先等上一次启动落地，再停进程、重建客户端（不能一边停一边启）
  async function restartPetBodyBridge() {
    if (petBodyStarting) { try { await petBodyStarting; } catch (e) { warnOnce('pet-body-start', e); } }
    stopPetBodyBridge();
    if (petProcSvc) {
      try { await petProcSvc.stop(); } catch (e) { warnOnce('pet-proc-stop', e); }
    }
    return startPetBodyBridge();
  }

  // ---- 桌面身体右键菜单（2026-11-20）----
  // dsh-pet 只负责画菜单、回报 label；点下去做什么由工作台决定。
  // 菜单注册是进程内存态，dsh-pet 重载就清空，所以轮询发现 unknown-owner 会立刻重注册。
  function focusIfAlive(win) {
    if (!win || win.isDestroyed || win.isDestroyed()) return false;
    try {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return true;
    } catch (e) { warnOnce('pet-menu-focus', e); return false; }
  }
  function openMainOrConsole() {
    if (focusIfAlive(getMainWindow())) return { ok: true, target: 'main' };
    return openSceneWindow('console');
  }
  function openTopbarPending() {
    let win = getMainWindow();
    if (!focusIfAlive(win)) {
      const r = openSceneWindow('console');
      win = findSceneWindow('console');
      if (!win) return r;
    }
    const run = function () {
      try {
        win.webContents.executeJavaScript('window.__tbsOpenPending && window.__tbsOpenPending();').catch(function (e) {
          log('[pet-menu] 打开待办失败: ' + ((e && e.message) || e));
        });
      } catch (e) { log('[pet-menu] 打开待办失败: ' + ((e && e.message) || e)); }
    };
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', run);
    else run();
    return { ok: true, target: 'pending' };
  }
  function buildPetMenu() {
    const map = {};
    // 固定入口只留「工作台 / 人格会话 / 待办」；console 与 pet 的 scenario 同名项会重复，
    // 下面按 id 跳过——否则右键菜单 11 项里只有 9 个唯一目标（2026-11-27 收敛）。
    const SKIP_SCENE_IDS = new Set(['console', 'pet']);
    map['工作台'] = openMainOrConsole;
    map['人格会话'] = function () { return openSceneWindow('pet'); };
    map['待办'] = openTopbarPending;
    try {
      for (const s of listScenarios()) {
        if (!s || !s.name || !s.id) continue;
        if (SKIP_SCENE_IDS.has(s.id)) continue;
        if (map[s.name]) continue;
        map[s.name] = (function (id) {
          return function () { return openSceneWindow(id); };
        })(s.id);
      }
    } catch (e) { warnOnce('pet-menu-scenes', e); }
    // 右键「对话」由 dsh-pet 自己的输入框处理（弹在宠物旁，不另开窗口），不再走这里；
    // 「人格会话」才是打开整块人格场景窗口的入口。两个名字语义分开，别再加「对话」别名。
    return map;
  }
  async function syncPetMenu(client, runId) {
    if (runId !== petBodyRunId || client !== petBodyClient) return { ok: false, reason: 'stale' };
    const map = buildPetMenu();
    // 「对话」是 dsh-pet 本地输入框，不经过 /menu/item 注册；这里只注册场景/顶栏入口。
    const labels = Object.keys(map);
    petMenuMap = map;
    const r = await client.setMenuItems(labels);
    if (r && r.ok) log('[pet-menu] 已注册 ' + labels.length + ' 项：' + labels.join(' / '));
    else log('[pet-menu] 注册失败：' + ((r && (r.reason || r.error)) || 'unknown'));
    return r;
  }
  function delayMs(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
  async function pollPetMenu(client, runId) {
    let warned = false;
    while (runId === petBodyRunId && client === petBodyClient) {
      let r;
      try { r = await client.pollMenu(10000); } catch (e) { r = { ok: false, reason: String((e && e.message) || e) }; }
      if (runId !== petBodyRunId || client !== petBodyClient) return;
      if (!r || !r.ok) {
        if (!warned) { warned = true; log('[pet-menu] 轮询未就绪：' + ((r && (r.reason || r.error)) || 'unknown')); }
        // dsh-pet 重载会清空内存菜单；unknown-owner 立刻重注册，其它错误等一拍再试
        if (r && /unknown-owner/.test(String(r.reason || ''))) await syncPetMenu(client, runId);
        await delayMs(1500);
        continue;
      }
      warned = false;
      const events = r.events || {};
      for (const label of Object.keys(events)) {
        if (!events[label]) continue;
        const fn = petMenuMap[label];
        if (typeof fn !== 'function') { log('[pet-menu] 未识别的菜单项：' + label); continue; }
        try {
          const out = fn();
          log('[pet-menu] 点击「' + label + '」 → ' + JSON.stringify(out || {}));
        } catch (e) { warnOnce('pet-menu-click', e); }
      }
    }
  }

  // ---- 桌面身体通知 → 工作台顶栏（2026-11-20）----
  // dsh-pet 的 sections.notify 是单槽，长轮询能第一时间抓到；抓到就广播 topbar:toast。
  // 系统通知由 dsh-pet 自己发，这里不重复发；启动时把它的系统通知关掉，统一走顶栏。
  function notifyText(frame) {
    const f = frame || {};
    if (f.type === 'session/event' && f.event && f.event.type === 'turn/end') {
      const d = f.event.data || {};
      const kind = d.reason && d.reason.kind;
      if (kind === 'completed') return '对话完成' + (d.text ? '：' + String(d.text).slice(0, 80) : '');
      if (kind === 'error') return '生成失败' + (d.reason && d.reason.error && d.reason.error.message ? '：' + d.reason.error.message : '');
      if (kind === 'max-tokens') return '输出被截断：已达到输出 token 上限';
      return '对话结束';
    }
    if (f.type === 'approval/requested') {
      return '需要你批准' + (f.toolName ? '：工具「' + f.toolName + '」' : '') + (f.reason ? '（' + f.reason + '）' : '');
    }
    if (f.type === 'question/requested') {
      const q = Array.isArray(f.questions) && f.questions[0] && f.questions[0].question;
      return '等你回答' + (q ? '：' + String(q).slice(0, 80) : '');
    }
    if (f.type === 'host/agent-error') return '生成失败：' + String(f.message || '未知错误').slice(0, 100);
    return '';
  }
  async function watchPetNotify(client, runId) {
    let since = 0;
    while (runId === petBodyRunId && client === petBodyClient) {
      let r;
      try { r = await client.waitState(since, 10000); } catch (e) { r = { ok: false, reason: String((e && e.message) || e) }; }
      if (runId !== petBodyRunId || client !== petBodyClient) return;
      if (!r || !r.ok || !r.json) {
        await delayMs(1500);
        continue;
      }
      const n = r.json.sections && r.json.sections.notify;
      if (n && Number(n.counter) && Number(n.counter) !== petNotifyCounter && n.data) {
        petNotifyCounter = Number(n.counter);
        const text = notifyText(n.data);
        if (text) {
          const bad = /失败|出错|错误|截断/.test(text);
          try { broadcast('topbar:toast', { text: '桌宠 · ' + text, bad: bad, ms: bad ? 12000 : 6000 }); } catch (e) { warnOnce('pet-notify', e); }
          log('[pet-notify] ' + text);
        }
      }
      const prev = since;
      since = Math.max(since, Number(r.json.counter) || since);
      // counter 没变说明是超时返回，稍等再挂；变了就立刻从新 counter 继续等
      if (Number(r.json.counter) === prev) await delayMs(200);
    }
  }
  async function ensurePetTopbarNotify(client, runId) {
    if (runId !== petBodyRunId || client !== petBodyClient) return;
    try {
      const v = await client.getVoice();
      if (!v || !v.ok || !v.voice) return;
      if (v.voice.notificationsEnabled === false) return;   // 已经是顶栏口径
      const r = await client.setVoice({ notificationsEnabled: false });
      log('[pet-notify] 已把 dsh-pet 系统通知切到顶栏口径：' + ((r && r.ok) ? 'ok' : ((r && r.reason) || 'failed')));
    } catch (e) { warnOnce('pet-notify-switch', e); }
  }

  // ---- 对外 getter：可变状态一律现取，不导出快照 ----
  function getBodyClient() { return petBodyClient; }
  function getBodyTimer() { return petBodyTimer; }
  function getBodyStarting() { return petBodyStarting; }
  function getProcSvc() { return petProcSvc; }
  function getSocialEcho() { return petSocialEcho; }
  function getBehaviorDirector() { return petBehaviorDirector; }


  return {
    startPetBodyBridge: startPetBodyBridge,
    stopPetBodyBridge: stopPetBodyBridge,
    restartPetBodyBridge: restartPetBodyBridge,
    petProc: petProc,
    petChatSvc: petChatSvc,
    speakPetText: speakPetText,
    markPetSpoken: markPetSpoken,
    getBodyClient: getBodyClient,
    getBodyTimer: getBodyTimer,
    getBodyStarting: getBodyStarting,
    getProcSvc: getProcSvc,
    getSocialEcho: getSocialEcho,
    getBehaviorDirector: getBehaviorDirector,
    openTopbarPending: openTopbarPending,
  };
};