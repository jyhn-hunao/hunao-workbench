// bili-inbox.js —— B 站评论 @ 入站 + 私信入站 + 自动回（2026-12-04）
//
// 为什么有它：B 站没有消息推送，网页端只有两张表 —— 评论 @ 走 x/msgfeed/at，
//   私信走 session_svr 会话列表 + svr_sync 消息。以前壳只接了出口（评论 / 私信 / 动态 / 关注），
//   入站一条都收不到 —— 实测「@ 了没回」「私信没人管」。
//
// 分工：
//   · 抓取 / 去重 / 生成 / 回都在 工具\bili-inbox.mjs（ESM，和任务总线、bilibili-ops 同一侧）
//   · 壳只做两件事：每 5 分钟起一次 轮询 --go；把状态摊给 社交 → 通道 的 B 站卡片
//   · ⛔ 判定只有一份：读数 / 状态口径不在这里复制，渠道卡用下面 channelStateOf（工具写、壳读）
//
// 数据：外壳\data\B站收件.json（运行状态，不是配置，不进场景记忆）

module.exports = function createBiliInbox(deps) {
  const fs = deps.fs;
  const path = deps.path;
  const execFile = deps.execFile;
  const log = deps.log || function () {};
  const warnOnce = deps.warnOnce || log;
  const dataDir = deps.dataDir;
  const dshHome = deps.dshHome;
  const shellDir = deps.shellDir;
  const getNodeExe = deps.getNodeExe || function () { return ''; };
  const TOOL = path.join(shellDir, '..', '工具', 'bili-inbox.mjs');
  const INTERVAL_MS = 5 * 60 * 1000;
  const FIRST_DELAY_MS = 90 * 1000;
  let timer = null;
  let polling = false;
  let lastRun = null;

  function readJson(file, fb) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fb; }
  }

  // 1. 起一次 轮询 --go（--json 让工具最后一行打机器可读结果）；不阻塞界面
  function pollNow() {
    if (polling) return Promise.resolve({ ok: false, error: '上一轮还在跑，等它收口', busy: true });
    if (!fs.existsSync(TOOL)) return Promise.resolve({ ok: false, error: '缺工具：' + TOOL });
    polling = true;
    const startedAt = Date.now();
    const node = getNodeExe();
    return new Promise(function (resolve) {
      execFile(node || process.execPath, [TOOL, '轮询', '--go', '--json'], {
        cwd: path.join(shellDir, '..'),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 660000,
        maxBuffer: 4 * 1024 * 1024,
        env: node ? process.env : Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }),
      }, function (err, stdout, stderr) {
        polling = false;
        lastRun = { at: Date.now(), ms: Date.now() - startedAt, ok: !err };
        const out = String(stdout || '').trim();
        const lines = out.split('\n').filter(Boolean);
        let parsed = null;
        for (let i = lines.length - 1; i >= 0; i--) {
          const s = lines[i].trim();
          if (s.charAt(0) !== '{' || s.charAt(s.length - 1) !== '}') continue;
          try { parsed = JSON.parse(s); break; } catch (e) { /* 可静默：不是结果行，继续往上找 */ }
        }
        if (parsed) {
          if (parsed.ok === false) log('[bili-inbox] 轮询未成：' + (parsed.error || ''));
          else log('[bili-inbox] 轮询：评论新收 ' + parsed.added + ' 条 · 回了 ' + (parsed.replied || []).length + ' 条 · 待回 ' + parsed.pending
            + (parsed.dm ? ('；私信新收 ' + (parsed.dm.added || 0) + ' 条 · 回了 ' + ((parsed.dm.replied || []).length) + ' 条 · 待回 ' + (parsed.dm.pending || 0) + (parsed.dm.ok === false ? '（读不到：' + parsed.dm.error + '）' : '')) : ''));
          return resolve(parsed);
        }
        const msg = err ? String((err && err.message) || err) : (String(stderr || '').trim() || '工具没给出结果');
        log('[bili-inbox] 轮询失败：' + msg);
        resolve({ ok: false, error: msg, out: out.slice(-400) });
      });
    });
  }

  // 2. 定时：启动 90 秒后第一轮（等引擎与主会话就绪），之后每 5 分钟一拍
  function schedule() {
    if (timer) return;
    const kick = function () { pollNow().catch(function (e) { warnOnce('bili-inbox', e); }); };
    const first = setTimeout(function () {
      kick();
      timer = setInterval(kick, INTERVAL_MS);
      if (timer.unref) timer.unref();
    }, FIRST_DELAY_MS);
    if (first.unref) first.unref();
    log('[bili-inbox] 已排程：90 秒后第一轮，之后每 5 分钟检查一次消息中心与私信');
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  return { pollNow: pollNow, schedule: schedule, stop: stop, status: function () { return channelStateOf({ fs: fs, path: path, dataDir: dataDir, dshHome: dshHome }); }, lastRun: function () { return lastRun; } };
};

// 3. 通道卡状态（唯一口径）：社交 → 通道 的 B 站卡片只读这一份
//    读不到文件就按「没登录」处理，不抛错（面板不能因为一个文件坏了整块空白）
function dayKeyOf() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function channelStateOf(o) {
  const fs = o.fs;
  const path = o.path;
  const read = function (file, fb) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fb; } };
  const st = read(path.join(o.dataDir, 'B站收件.json'), null) || {};
  const acc = read(path.join(o.dataDir, 'bili-account.json'), null);
  const pub = read(path.join(o.dshHome, '场景记忆', '生活', '发布.json'), null) || {};
  const hasAcc = !!(acc && acc.sessdata);
  const mid = String((st.account && st.account.mid) || (acc && acc.dedeUserID) || '');
  const uname = String((st.account && st.account.uname) || '');
  const lastPollAt = Number(st.lastPollAt) || 0;
  const fresh = !!lastPollAt && Date.now() - lastPollAt < 15 * 60 * 1000;
  const all = Array.isArray(st.pending) ? st.pending : [];
  const pending = all.filter(function (x) { return x.state === 'new' || x.state === 'failed'; });
  const failed = all.filter(function (x) { return x.state === 'failed'; });
  const today = st.today && st.today.day === dayKeyOf() ? (Number(st.today.count) || 0) : 0;
  const auto = pub.replyEnabled !== false;
  // 私信（2026-12-04）：只收文字；名单内自动回，名单外只收不回
  const dm = st.dm && typeof st.dm === 'object' ? st.dm : {};
  const dmAll = Array.isArray(dm.pending) ? dm.pending : [];
  const dmPending = dmAll.filter(function (x) { return x.state === 'new' || x.state === 'failed'; });
  const dmHold = dmAll.filter(function (x) { return x.state === 'hold'; });
  const dmFailed = dmAll.filter(function (x) { return x.state === 'failed'; });
  const dmAuto = pub.dmReplyEnabled !== false;
  const dmToday = dm.today && dm.today.day === dayKeyOf() ? (Number(dm.today.count) || 0) : 0;

  let state = 'warn';
  if (!hasAcc) state = 'off';
  else if (fresh && !st.lastError && auto) state = 'ok';

  const problems = [];
  if (!hasAcc) problems.push({ level: 'bad', text: '还没有小号登录态：生活场景网页登录后点「同步账号」' });
  if (hasAcc && !(acc && acc.biliJct)) problems.push({ level: 'bad', text: 'cookie 缺 bili_jct，回复会被平台拒（重新登录后点「同步账号」）' });
  if (st.lastError) problems.push({ level: 'bad', text: '上次轮询出错：' + String(st.lastError).slice(0, 90) });
  if (hasAcc && !fresh) problems.push({ level: 'warn', text: '还没检查过消息中心（或距上次超过 15 分钟）' });
  if (failed.length) problems.push({ level: 'warn', text: failed.length + ' 条评论没回成：' + String(failed[0].error || '未知').slice(0, 60) });
  if (!auto) problems.push({ level: 'warn', text: '自动回评关着：只收不回（生活设置可开）' });
  if (!dmAuto) problems.push({ level: 'warn', text: '自动回私信关着：只收不回（生活设置可开）' });
  if (dmFailed.length) problems.push({ level: 'warn', text: dmFailed.length + ' 条私信没回成：' + String(dmFailed[0].error || '未知').slice(0, 60) });
  if (dmHold.length) problems.push({ level: 'warn', text: dmHold.length + ' 条私信不在自动回名单：只收不回（卡里能看到）' });
  if (dm.lastError) problems.push({ level: 'warn', text: '私信上次出错：' + String(dm.lastError).slice(0, 90) });

  const chips = [
    { text: '评论待回 ' + pending.length, cls: pending.length ? 'is-warn' : '' },
    { text: '私信待回 ' + dmPending.length, cls: dmPending.length ? 'is-warn' : '' },
    { text: '自动回 ' + (auto ? '开' : '关'), cls: auto ? '' : 'is-warn' }
  ];

  // 最近一条：待回里最新的；没有就看最近回过的
  let last = null;
  const dmRecent = dmPending.slice().sort(function (a, b) { return Number(b.atTime) - Number(a.atTime); })[0] || null;
  const recent = dmRecent || pending.slice().sort(function (a, b) { return Number(b.atTime) - Number(a.atTime); })[0] || null;
  if (recent) {
    const where = dmRecent ? '私信' : '评论';
    last = { role: 'other', at: Number(recent.atTime) * 1000, text: (recent.uname || '有人') + '（' + where + '）：' + String(recent.text || '').slice(0, 70) };
  } else if (Array.isArray(st.replied) && st.replied[0]) {
    const r = st.replied[0];
    last = { role: 'self', at: r.at ? new Date(r.at).getTime() : 0, text: '回过 ' + (r.uname || '有人') + '：' + String(r.text || '').slice(0, 70) };
  }

  return {
    key: 'bilibili',
    label: 'B站',
    state: state,
    detail: '评论 @ 我的 + 私信：都只收文字；同一条只回一次',
    account: hasAcc ? ((uname || '小号') + (mid ? '（mid ' + mid + '）' : '')) : '还没登录小号',
    running: hasAcc && fresh,
    today: today,
    chips: chips,
    problems: problems,
    last: last,
    bili: {
      pending: pending.slice(-5).reverse().map(function (x) {
        return { id: x.id, who: x.uname || '有人', text: String(x.text || '').slice(0, 80), at: Number(x.atTime) * 1000, draft: x.draft || '', error: x.error || '' };
      }),
      lastPollAt: lastPollAt,
      lastError: String(st.lastError || ''),
      auto: auto,
      dm: {
        pending: dmPending.slice(-5).reverse().map(function (x) {
          return { id: x.id, who: x.uname || '有人', mid: x.mid, text: String(x.text || '').slice(0, 80), at: Number(x.atTime) * 1000, draft: x.draft || '', error: x.error || '' };
        }),
        hold: dmHold.slice(-5).reverse().map(function (x) {
          return { id: x.id, who: x.uname || '有人', mid: x.mid, text: String(x.text || '').slice(0, 80), at: Number(x.atTime) * 1000 };
        }),
        count: dmPending.length,
        holdCount: dmHold.length,
        today: dmToday,
        auto: dmAuto,
        lastPollAt: dm.lastPollAt || 0,
        lastError: String(dm.lastError || '')
      }
    }
  };
}

module.exports.channelStateOf = channelStateOf;
