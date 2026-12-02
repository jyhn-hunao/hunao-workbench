'use strict';

// pet-behavior.js — 桌面身体的动作导演（2026-11-27）
//
// 要解决的不是「动作不够多」，而是「动作跟此刻的她没关系」：
//   dsh-pet 自带的随机链只会按权重抽待机 / 转向 / 走位 / 分类动作，不知道工作台的
//   情绪、作息、当前任务态；所以待机时容易一直磨同一个动作。
// 本模块只做一件事：在「空闲、没在说话、没在跑桌宠对话」时，按
//   情绪（社交情绪.json 的当前 mood）+ 作息（设置.json 的 quiet / speak 时段 + 饭点）
//   选一个动作，POST 给 dsh-pet 的 /anim 播一次；工作状态（thinking/working/success/error）
//   仍交给 dsh-pet 的 work-status，绝不抢。
//
// 边界：
//   1. 不生成文字、不弹气泡、不碰情绪数据；只读情绪与设置，只写动作。
//   2. 动作名必须来自 assets/webm 的真实文件；这里只列已核对过的名字，错名会在 /anim 被拒。
//   3. 节奏按情绪 / 时段拉开（夜间 55–90 秒、兴奋 20–35 秒），不连续刷同一个动作。
//   4. 任何异常只记日志并退避，不阻塞状态推送 / 气泡 / 菜单。

const petActions = require('./pet-actions');

// 手动动作保护窗口：输入框点播的动作播完后，导演暂停自动点播 30 秒。
// 不靠“猜动画时长”，而是明确留出一个大于常见动作时长的窗口；窗口内只认新的用户命令，
// 不再选待机 / 随机动作，避免“点个舞刚起势就被待机呼吸盖掉”。
const MANUAL_HOLD_MS = 30000;

const NIGHT_ACTIONS = ['原地小憩沉眠', '哈欠连天', '打瞌睡被惊醒', '待机呼吸休闲'];
const MORNING_ACTIONS = ['晨间刷牙', '超大伸懒腰', '吃早餐', '待机呼吸休闲'];
const LUNCH_ACTIONS = ['吃午餐', '吃白饭', '摇扇纳凉', '待机呼吸休闲'];
const DINNER_ACTIONS = ['吃晚餐', '吃白饭', '摇扇纳凉', '待机呼吸休闲'];
const LATE_ACTIONS = ['原地小憩沉眠', '哈欠连天', '照镜子', '待机呼吸休闲'];

// 情绪池：只放 assets/webm 里存在的动作名；平静不放“戏剧化”动作，避免没情绪也演。
const MOOD_ACTIONS = {
  '平静': ['待机呼吸休闲', '东张西望', '照镜子', '摇扇纳凉', '超大伸懒腰'],
  '开心': ['悠闲哼歌', '轻快摇摆舞', '可爱宅舞', '小幅度原地360度旋转展示', '待机呼吸休闲'],
  '兴奋': ['轻快摇摆舞', '可爱宅舞', '原地跳跃抓碎头顶物品', '小幅度原地360度旋转展示'],
  '得意': ['女仆屈膝礼仪', '整体换装试色', '照镜子', '轻快记录'],
  '低落': ['哈欠连天', '原地小憩沉眠', '待机呼吸休闲', '打瞌睡被惊醒'],
  '委屈': ['原地小憩沉眠', '待机呼吸休闲', '偷吃零食被抓住'],
  '烦躁': ['用鲸鱼尾巴拍打地面', '玩游戏气急败坏', '侧身急躁跑', '被吓一跳'],
  '疲惫': ['哈欠连天', '原地小憩沉眠', '打瞌睡被惊醒', '待机呼吸休闲'],
  '心虚': ['照镜子', '原地敲击桌面互动', '偷吃零食被抓住', '待机呼吸休闲']
};

const MOOD_LABELS = Object.keys(MOOD_ACTIONS);

// 用户口头意图：按“身体状态”这一类型做语义联想，不靠单个短语。
// rest 这一族：歇着 / 休息 / 困了 / 累了 / 躺会儿 / 眯一会儿 / 安静点 / 别动了 / 停一下 → /sleep
// wake 这一族：起来 / 醒醒 / 起床 / 别睡了 / 该干活了 / 动起来 → /wake
// 判据：先排除“我有点想歇着”这类第一人称自述；再处理“还不睡？”这类反问式催促；
//      最后按族的 veto / cue 表匹配。以后要加“开心点→开心动作”这类新类型，往 BODY_INTENTS 里加一条。
const COMMAND_PUNCT = /[\s，。！？、,.!?;；:："'“”‘’（）()\[\]【】…~～]/g;
const REST_CUES = [
  '歇', '休息', '歇息', '睡觉', '睡', '困了', '困死', '好困', '犯困', '困得', '太困', '很困', '有点困',
  '累了', '好累', '累死', '累坏', '累得', '太累', '很累', '有点累', '疲了', '疲惫', '乏了',
  '躺', '眯', '趴', '打盹', '打瞌睡', '小憩', '没精神', '睁不开眼',
  '安静', '消停', '别动', '别折腾', '停一下', '停会'
];
const REST_VETO = [
  '不困', '不累', '不想睡', '睡不着', '不用歇', '不用休息', '不要睡', '不要休息',
  '别睡', '别歇', '别休息', '别躺', '别眯', '别趴', '别停', '困难', '困住',
  '睡不睡', '歇不歇', '安静不安静'
];
const WAKE_CUES = [
  '起来', '起床', '醒醒', '醒一醒', '醒了', '醒过来', '别睡', '别歇', '别休息', '别躺', '别眯', '别趴',
  '别偷懒', '偷懒', '动起来', '该起', '干活', '睁眼', '出来', '还不起来', '还不醒', '别懒',
  '不要睡', '不用休息', '不用歇'
];
const WAKE_VETO = ['不想起', '不起床', '不想醒', '不用起来', '别起来', '不干活', '不起来', '没起来', '起不来', '起不起来', '醒不醒'];
const BODY_INTENTS = [
  { id: 'wake', kind: 'state', label: '叫醒', cues: WAKE_CUES, veto: WAKE_VETO },
  { id: 'rest', kind: 'state', label: '歇下', cues: REST_CUES, veto: REST_VETO }
];

function commandOf(text) {
  const raw = String(text || '').trim();
  const t = raw.replace(COMMAND_PUNCT, '').trim();
  if (!t) return null;
  const hasYou = t.includes('你');
  const hasMe = /我|咱/.test(t);
  const group = /咱们|我们/.test(t);
  // “我有点想歇着 / 我困了”是他自己的状态，不是对桌宠下的命令；但“咱们歇会儿”是。
  if (hasMe && !hasYou && !group) return null;
  // “你还不睡？”是催她睡，“你睡了吗”才是问状态。
  if (/还不起来|还不醒|怎么不起来/.test(t)) return 'wake';
  if (/还不睡|还不歇|还不休息|怎么不睡/.test(t)) return 'rest';
  const question = /[?？]/.test(raw) || /(?:吗|呢|么)$/.test(t);
  if (question && !/吧|去|快|赶紧|该|给我|马上/.test(t)) return null;
  for (const rule of BODY_INTENTS) {
    if (rule.veto.some(function (c) { return t.includes(c); })) continue;
    if (rule.cues.some(function (c) { return t.includes(c); })) return rule.id;
  }
  return null;
}

function isRestCommand(text) { return commandOf(text) === 'rest'; }
function isWakeCommand(text) { return commandOf(text) === 'wake'; }

// /pet/chat 直接执行过的话，导演不要再从 lastUserText 里重复认一遍（动作会播两次）。
const handledCommands = [];
function markCommandHandled(text) {
  const t = String(text || '').trim();
  if (!t) return;
  handledCommands.push({ text: t, at: Date.now() });
  if (handledCommands.length > 20) handledCommands.shift();
}
function commandHandled(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  const now = Date.now();
  return handledCommands.some(function (x) { return x.text === t && now - x.at < 120000; });
}

// 动作命令和状态命令共用一套“这是不是在对她说话”的门槛：
// 第一人称自述（“我想吃西瓜”）不是命令；状态问句（“你会跳舞吗”）不是命令。
function actionIntentOf(text) {
  const raw = String(text || '').trim();
  const t = raw.replace(COMMAND_PUNCT, '').trim();
  if (!t) return null;
  const hasYou = t.includes('你');
  const hasMe = /我|咱/.test(t);
  const group = /咱们|我们/.test(t);
  const toMe = /给我|帮我|替你|让你|叫你/.test(t);
  if (hasMe && !hasYou && !group && !toMe) return null;
  const question = /[?？]/.test(raw) || /(?:吗|呢|么)$/.test(t);
  if (question && !/吧|去|快|赶紧|该|给我|马上|来|整|做|表演|展示/.test(t)) return null;
  return petActions.actionOf(raw);
}

function intentOf(text) {
  const state = commandOf(text);
  if (state) {
    return { kind: 'state', id: state, label: state === 'rest' ? '歇下' : '叫醒', anim: '' };
  }
  const action = actionIntentOf(text);
  if (!action) return null;
  return { kind: 'action', id: action.id, label: action.label, anim: action.anim };
}


function str(v, fallback) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  return s || fallback || '';
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseHM(v, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '').trim());
  if (!m) return fallback;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return fallback;
  return h * 60 + mi;
}

function minuteOf(date) {
  const d = date instanceof Date ? date : new Date();
  return d.getHours() * 60 + d.getMinutes();
}

// 跨午夜窗口：from=23:30、to=08:00 时，23:40 与 07:00 都算在内。
function inWindow(min, from, to) {
  if (from === to) return true;
  if (from < to) return min >= from && min < to;
  return min >= from || min < to;
}

/**
 * 把设置里的作息压成导演能用的相位。
 * 夜间优先于饭点；quiet 与 wake 任一说不清醒，就按夜间低活动处理。
 */
function phaseOf(settings, date) {
  const s = settings || {};
  const quiet = s.quiet || {};
  const speak = s.speak || {};
  const min = minuteOf(date);
  const quietNow = inWindow(min, parseHM(quiet.from, 23 * 60 + 30), parseHM(quiet.to, 8 * 60));
  const awake = inWindow(min, parseHM(speak.wakeFrom, 8 * 60 + 30), parseHM(speak.wakeTo, 24 * 60 + 30));
  if (quietNow || !awake) return 'night';
  if (min >= 7 * 60 && min < 9 * 60 + 30) return 'morning';
  if (min >= 11 * 60 + 30 && min < 13 * 60 + 30) return 'lunch';
  if (min >= 17 * 60 + 30 && min < 19 * 60 + 30) return 'dinner';
  if (min >= 22 * 60) return 'late';
  return 'day';
}

function normalizeMood(mood) {
  const m = mood || {};
  const label = str(m.label, '平静');
  const intensity = Math.max(0, Math.min(100, num(m.intensity, 0)));
  // 低强度不放大情绪：不到 6 分就按平静，避免“情绪标签还在但人已经没事了”继续演戏。
  // 6 与 social-state 的 curves.mood.visible 对齐：面板显示什么情绪，桌宠就演什么。
  return { label: MOOD_LABELS.indexOf(label) >= 0 && intensity >= 6 ? label : '平静', intensity };
}

function poolOf(mood, phase) {
  if (phase === 'night') return NIGHT_ACTIONS;
  if (phase === 'morning') return MORNING_ACTIONS;
  if (phase === 'lunch') return LUNCH_ACTIONS;
  if (phase === 'dinner') return DINNER_ACTIONS;
  if (phase === 'late') return LATE_ACTIONS;
  return MOOD_ACTIONS[mood.label] || MOOD_ACTIONS['平静'];
}

function chooseAction(mood, phase, last, recent, rnd) {
  const pool = poolOf(mood, phase);
  const recentSet = new Set(Array.isArray(recent) ? recent.slice(-3) : []);
  let candidates = pool.filter(function (n) { return n !== last && !recentSet.has(n); });
  if (!candidates.length) candidates = pool.filter(function (n) { return n !== last; });
  if (!candidates.length) candidates = pool.slice();
  const r = typeof rnd === 'function' ? rnd() : Math.random();
  return candidates[Math.floor(r * candidates.length)] || '';
}

function randomBetween(min, max, rnd) {
  const r = typeof rnd === 'function' ? rnd() : Math.random();
  return Math.floor(min + r * (max - min));
}

// 节奏：夜间/疲惫慢，兴奋/烦躁快；动作本身播一次，不靠等待循环来续。
function nextGapMs(mood, phase, rnd) {
  if (phase === 'night') return randomBetween(55000, 90000, rnd);
  if (phase === 'late') return randomBetween(45000, 70000, rnd);
  if (mood.label === '疲惫' || mood.label === '低落' || mood.label === '委屈') return randomBetween(50000, 80000, rnd);
  if (mood.label === '兴奋') return randomBetween(20000, 35000, rnd);
  if (mood.label === '开心' || mood.label === '得意') return randomBetween(25000, 40000, rnd);
  if (mood.label === '烦躁') return randomBetween(25000, 40000, rnd);
  if (phase === 'morning' || phase === 'lunch' || phase === 'dinner') return randomBetween(25000, 40000, rnd);
  return randomBetween(25000, 40000, rnd);
}

/**
 * 创建导演。定时器由调用方决定生命周期（壳停身体时必须 stop）。
 * 只读 petState / social / 设置，写动作只经 body.anim。
 */
function createDirector(opts) {
  const o = opts || {};
  const body = o.body || null;
  const social = o.social || null;
  const petState = o.petState || null;
  const dshHome = str(o.dshHome, '');
  const getSettings = typeof o.getSettings === 'function' ? o.getSettings : function () { return {}; };
  const getPendingApprovals = typeof o.getPendingApprovals === 'function' ? o.getPendingApprovals : function () { return 0; };
  const isBusy = typeof o.isBusy === 'function' ? o.isBusy : function () { return false; };
  const isResting = typeof o.isResting === 'function' ? o.isResting : function () {
    return !!(body && typeof body.isResting === 'function' && body.isResting());
  };
  const log = typeof o.log === 'function' ? o.log : function () {};
  const tickMs = Math.max(2000, num(o.tickMs, 5000));

  let timer = null;
  let busy = false;
  let stopped = false;
  let nextAt = Date.now() + Math.max(0, num(o.startDelayMs, 10000));
  let lastAction = '';
  let recent = [];
  let moodCache = null;
  let moodAt = 0;
  let pendingCommand = '';
  let lastCommandKey = '';
  let restAt = 0;
  let manualUntil = 0;      // 手动动作保护窗口（输入框点播后，导演不自动点播）
  let manualAnim = '';

  function latestCommand(snap, now) {
    const rows = snap && Array.isArray(snap.sessions) && snap.sessions.length ? snap.sessions : (snap ? [snap] : []);
    let best = null;
    for (const row of rows) {
      const text = row && row.lastUserText ? String(row.lastUserText) : '';
      const at = Number(row && row.lastUserAt) || 0;
      if (!text || !at || now - at > 120000) continue;
      if (commandHandled(text)) continue;
      const intent = intentOf(text);
      if (!intent) continue;
      if (!best || at > best.at) {
        best = {
          intent: intent,
          at: at,
          text: text,
          key: String(row.sessionId || '') + '|' + at + '|' + text.slice(0, 40),
        };
      }
    }
    return best;
  }

  function readMood(now) {
    if (moodCache && now - moodAt < 20000) return moodCache;
    moodAt = now;
    try {
      const snap = social && typeof social.inspect === 'function' ? social.inspect() : null;
      moodCache = normalizeMood(snap && snap.mood);
    } catch (e) {
      moodCache = normalizeMood(null);
    }
    return moodCache;
  }

  // 手动动作（输入框 / 命令点播）的保护窗口：只压自动点播，不拦新的用户命令。
  // 返回实际保护到的时间，方便调用方 / 自检读。
  function noteManualAction(anim, holdMs) {
    const name = String(anim || '').trim();
    const now = Date.now();
    const wait = Math.max(10000, num(holdMs, MANUAL_HOLD_MS));
    if (name) {
      lastAction = name;
      recent.push(name);
      if (recent.length > 4) recent = recent.slice(-4);
    }
    pendingCommand = null; // 手动动作优先于之前排队的自动命令，避免动作播到一半又去睡 / 醒
    manualAnim = name;
    manualUntil = now + wait;
    nextAt = Math.max(nextAt, manualUntil);
    log('[pet-behavior] 手动动作「' + (name || '?') + '」→ 自动点播暂停 ' + Math.round(wait / 1000) + ' 秒');
    return manualUntil;
  }

  // 手动动作没播成时撤掉保护窗口，不让她白静 30 秒。
  function clearManualAction(anim) {
    const name = String(anim || '').trim();
    if (name && manualAnim && name !== manualAnim) return false;
    manualUntil = 0;
    manualAnim = '';
    return true;
  }

  async function tick() {
    if (busy || stopped || !body || typeof body.anim !== 'function') return;
    const now = Date.now();
    let snap = null;
    try {
      snap = petState && typeof petState.stateAll === 'function'
        ? petState.stateAll(dshHome, { pendingApprovals: getPendingApprovals() })
        : null;
    } catch (e) {
      log('[pet-behavior] 读状态失败：' + ((e && e.message) || e));
    }

    // 1. 先认用户命令，不受 nextAt 限制：否则“歇着吧”会在下一个空闲动作前被动作盖过去
    const cmd = latestCommand(snap, now);
    if (cmd && cmd.key !== lastCommandKey) {
      lastCommandKey = cmd.key;
      pendingCommand = cmd.intent;
      log('[pet-behavior] 收到「' + cmd.text.slice(0, 20) + '」→ ' + cmd.intent.kind + ':' + cmd.intent.label);
    }

    // 2. 正在说话 / 桌宠对话 / 工作：先等这一轮完，别在工作中间躺下或叫醒
    if (isBusy()) {
      nextAt = now + 6000;
      return;
    }

    // 3. 命令只在空闲态执行；回合结束后的 success 窗口也先等它过去
    if (pendingCommand) {
      if (!snap || snap.state !== 'idle') {
        nextAt = now + 8000;
        return;
      }
      const command = pendingCommand;
      pendingCommand = null;
      const kind = command.kind || 'state';
      const id = command.id || '';
      try {
        if (kind === 'state' && id === 'rest') {
          if (typeof body.sleep === 'function') {
            const r = await body.sleep();
            if (r && r.ok) restAt = now;
            log('[pet-behavior] 歇着 → ' + (r && r.ok ? '已睡下（自动来源已停）' : '没睡下：' + ((r && r.reason) || 'unknown')));
            nextAt = now + (r && r.ok ? 30000 : 12000);
          } else {
            log('[pet-behavior] 身体没有 sleep()，歇着命令没生效');
            nextAt = now + 12000;
          }
          return;
        }
        if (kind === 'state' && id === 'wake') {
          if (typeof body.wake === 'function') {
            const r = await body.wake();
            if (r && r.ok) restAt = 0;
            log('[pet-behavior] 起来 → ' + (r && r.ok ? '已叫醒' : '没叫醒：' + ((r && r.reason) || 'unknown')));
            nextAt = now + 10000;
          } else {
            log('[pet-behavior] 身体没有 wake()，起来命令没生效');
            nextAt = now + 12000;
          }
          return;
        }
        if (kind === 'action' && command.anim) {
          // 睡着时点了一个动作：先叫醒，再播；否则 /anim 会被 resting 门禁拒掉。
          if (typeof body.wake === 'function' && isResting()) {
            const wr = await body.wake();
            if (wr && wr.ok) restAt = 0;
            log('[pet-behavior] 动作前叫醒 → ' + (wr && wr.ok ? 'ok' : ((wr && wr.reason) || 'unknown')));
          }
          const r = await body.anim(command.anim);
          if (r && r.ok) {
            lastAction = command.anim;
            recent.push(command.anim);
            if (recent.length > 4) recent = recent.slice(-4);
            nextAt = now + 12000;
          } else {
            nextAt = now + 12000;
          }
          log('[pet-behavior] 动作「' + command.label + '」→ ' + command.anim + '：' + (r && r.ok ? 'ok' : ((r && (r.reason || r.error)) || 'unknown')));
          return;
        }
      } catch (e) {
        log('[pet-behavior] 执行「' + (command.label || id) + '」失败：' + ((e && e.message) || e));
        nextAt = now + 12000;
        return;
      }
    }

    // 4. 已在休息：不点播待机动作。工作状态非 idle 不自动叫醒——用户是在任务进行中说的“歇着吧”，
    //    这时后端还在跑，但她可以继续睡；只有“休息之后又来了新的用户话”才叫醒，避免自动唤醒把命令吃掉。
    if (isResting()) {
      const lastUserAt = Number(snap && snap.lastUserAt) || 0;
      const lastUserText = snap && snap.lastUserText ? String(snap.lastUserText) : '';
      if (restAt && lastUserAt > restAt && !commandOf(lastUserText)) {
        try {
          const r = typeof body.wake === 'function' ? await body.wake() : { ok: false, reason: 'no-wake' };
          if (r && r.ok) restAt = 0;
          log('[pet-behavior] 休息后有新对话，叫醒 → ' + (r && r.ok ? 'ok' : ((r && r.reason) || 'unknown')));
        } catch (e) {
          log('[pet-behavior] 新对话叫醒失败：' + ((e && e.message) || e));
        }
      }
      nextAt = now + 10000;
      return;
    }

    // 5. 工作 / 等待 / 成功 / 出错时，dsh-pet 的 work-status 已经在演；导演只接空闲
    if (!snap || snap.state !== 'idle') {
      nextAt = now + 8000;
      return;
    }
    // 手动动作播放 / 收尾期间不自动点播：这一步必须在 nextAt 之前看，
    // 因为上面的 busy / 非 idle 分支会把 nextAt 改成 6/8 秒，不能让它清掉保护窗口。
    if (now < manualUntil) return;
    if (now < nextAt) return;

    busy = true;
    try {
      const phase = phaseOf(getSettings(), new Date(now));
      const mood = readMood(now);
      const anim = chooseAction(mood, phase, lastAction, recent);
      if (!anim) {
        nextAt = now + 30000;
        return;
      }
      const r = await body.anim(anim);
      if (r && r.ok) {
        lastAction = anim;
        recent.push(anim);
        if (recent.length > 4) recent = recent.slice(-4);
        nextAt = now + nextGapMs(mood, phase);
        log('[pet-behavior] ' + mood.label + '/' + phase + ' → ' + anim);
      } else {
        nextAt = now + 12000;
        log('[pet-behavior] 动作没播成：' + ((r && (r.reason || r.error)) || 'unknown'));
      }
    } catch (e) {
      nextAt = now + 12000;
      log('[pet-behavior] 选动作失败：' + ((e && e.message) || e));
    } finally {
      busy = false;
    }
  }

  timer = setInterval(tick, tickMs);
  if (timer.unref) timer.unref();

  return {
    tick: tick,
    noteManualAction: noteManualAction,
    clearManualAction: clearManualAction,
    stop: function () {
      stopped = true;
      if (timer) {
        try { clearInterval(timer); } catch (e) { /* 退出路径不吵 */ }
        timer = null;
      }
    },
    state: function () {
      return {
        running: !!timer && !stopped,
        nextAt: nextAt,
        manualUntil: manualUntil,
        manualAnim: manualAnim,
        lastAction: lastAction,
        recent: recent.slice(),
        mood: moodCache,
        pendingCommand: pendingCommand,
        resting: !!isResting(),
      };
    },
  };
}

module.exports = {
  createDirector: createDirector,
  phaseOf: phaseOf,
  normalizeMood: normalizeMood,
  chooseAction: chooseAction,
  nextGapMs: nextGapMs,
  poolOf: poolOf,
  commandOf: commandOf,
  isRestCommand: isRestCommand,
  isWakeCommand: isWakeCommand,
  actionIntentOf: actionIntentOf,
  intentOf: intentOf,
  markCommandHandled: markCommandHandled,
  MANUAL_HOLD_MS: MANUAL_HOLD_MS,
  BODY_INTENTS: BODY_INTENTS,
  ACTION_INTENTS: petActions.ACTION_INTENTS,
  ACTION_NAMES: petActions.ACTION_NAMES,
  MOOD_ACTIONS: MOOD_ACTIONS,
  NIGHT_ACTIONS: NIGHT_ACTIONS,
  MORNING_ACTIONS: MORNING_ACTIONS,
  LUNCH_ACTIONS: LUNCH_ACTIONS,
  DINNER_ACTIONS: DINNER_ACTIONS,
  LATE_ACTIONS: LATE_ACTIONS,
};
