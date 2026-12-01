// 渲染分区 · msgflow（从 renderers.js 拆出 · 2026-11-27 · M2 解耦）
//
// 为什么单独一个文件：renderers.js 已 3 万行，改一个面板就是一整文件 diff；
//   一个类型一个文件，回滚、review、查「这个面板在哪」都不必再翻 3 万行。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
// ============ msgflow：「社交」场景的消息流 + 通道状态（2026-11-13）============
// 为什么有这个面板（用户原话）：「如果我的面板里没有社交软件的场景，本身就会产生割裂感；
//   虽然桌宠不会通过面板查看消息，但为了让功能看上去是连上的，没有这个场景的面板就会让产品有割裂」。
//   ⇒ 通道（协议端 / dsh-im 凭据）归别人，**看得见**归工作台：这一格只做「消息流 + 通道亮没亮」。
//
// 数据：window.app.social.flow({ sessionId, sessionTitle, limit }) → 外壳\social.js
//   · messages：role 'them' = 对面（IM 通道投进来的也是它），'her' = 她；
//   · channels：ok = 真在听；warn = 装了没通；off = 没有 —— ⛔ 不许把 warn 画成绿。
// 规矩：只读轮询（4 s）；样式全走 styles.css 的 .mf-* 组件类 + 设计令牌（不内联写死颜色）；
//   动态文字一律 textContent（消息正文里可能有尖括号）；失败只留一行原因 + 一次 toast，不刷屏。
/* global renderers, wbWarn */
renderers.msgflow = function (body, meta, head) {
  body.classList.add('mf-panel');
  var POLL_MS = 4000;
  var RANGES = ['today', '7', '30', 'all'];
  var st = { channels: [], messages: [], err: '', at: 0, title: '', found: false, busy: false, toasted: false,
    range: (RANGES.indexOf(String(meta && meta.defaultRange)) >= 0 ? String(meta.defaultRange) : '7'),
    q: '', archivedBefore: 0, page: null, loadedMore: false, loadingMore: false,
    // 按聊天独立 DSH 会话后，一个面板要能看多条会话（全部消息 / 人格场景的通道消息）。
    // aggregate 来自场景 JSON；false 时行为与旧版完全一致（只读 meta.sessionId）。
    aggregate: !!(meta && meta.aggregate),
    sessions: [], sessionFilter: '', sessionSig: '' };

  // 视图偏好优先存主进程 userData（2026-11-17：localStorage 可能被清理软件连带清掉）；
  // localStorage 只作兜底/一次性迁移。⚠ 归档游标只影响这个面板的显示，不动会话转录。
  try {
    var savedRange = localStorage.getItem('app.social.msg.range');
    if (savedRange && RANGES.indexOf(savedRange) >= 0) st.range = savedRange;
    st.archivedBefore = Math.max(0, Number(localStorage.getItem('app.social.msg.archivedBefore')) || 0);
  } catch (e) { wbWarn(e) }

  var chips = document.createElement('div');
  chips.className = 'mf-chips';
  var list = document.createElement('div');
  list.className = 'mf-list';
  var tools = document.createElement('div');
  tools.className = 'mf-tools';
  body.appendChild(tools);
  body.appendChild(chips);
  body.appendChild(list);

  // ---------- 管理工具栏（2026-11-17）：范围 / 搜索 / 更早 / 归档 / 计数 ----------
  // 为什么放在面板 body 顶上而不是标题行：标题行已经有「打开桥接」，再塞四个控件会挤成一团；
  // 这里跟消息列表同一列，范围/搜索是"看哪些消息"的一部分。
  var rangeSel = document.createElement('select');
  rangeSel.className = 'mf-range';
  rangeSel.title = '时间范围';
  [['today', '今天'], ['7', '7 天'], ['30', '30 天'], ['all', '全部']].forEach(function (o) {
    var op = document.createElement('option');
    op.value = o[0];
    op.textContent = o[1];
    rangeSel.appendChild(op);
  });
  rangeSel.value = st.range;

  // 会话下拉（仅 aggregate）：把「每种私聊/群聊各自一条 DSH 会话」直接摆到界面上。
  // 默认「全部会话」；选了就只读那一条会话。入口常驻、默认安全（不改源数据、不切会话）。
  var sessionSel = null;
  if (st.aggregate) {
    sessionSel = document.createElement('select');
    sessionSel.className = 'mf-session';
    sessionSel.title = '按会话过滤：每个私聊 / 每个群各自一条 DSH 会话，互不串消息';
    sessionSel.addEventListener('change', function () {
      st.sessionFilter = String(sessionSel.value || '');
      st.loadedMore = false;
      load({ reset: true });
    });
  }

  var search = document.createElement('input');
  search.className = 'mf-search';
  search.type = 'search';
  search.placeholder = '搜消息…';
  search.title = '按正文关键字过滤（300ms 防抖）';

  var more = document.createElement('button');
  more.className = 'file-refresh';
  more.textContent = '⬅ 更早';
  more.title = '往前翻 50 条（只读，不改源数据）';

  var archBtn = document.createElement('button');
  archBtn.className = 'file-refresh';
  archBtn.textContent = '📦 归档';
  archBtn.title = '只隐藏这个面板里早于今天 0 点的消息（不动会话转录）';

  var unarchBtn = document.createElement('button');
  unarchBtn.className = 'file-refresh';
  unarchBtn.textContent = '↩ 恢复';
  unarchBtn.title = '取消归档游标，恢复显示全部消息';

  var count = document.createElement('span');
  count.className = 'mf-count';

  tools.appendChild(rangeSel);
  if (sessionSel) tools.appendChild(sessionSel);
  tools.appendChild(search);
  tools.appendChild(more);
  tools.appendChild(archBtn);
  tools.appendChild(unarchBtn);
  tools.appendChild(count);

  rangeSel.addEventListener('change', function () {
    st.range = rangeSel.value;
    try { localStorage.setItem('app.social.msg.range', st.range); } catch (e) { wbWarn(e) }
    savePrefs({ range: st.range });
    st.loadedMore = false;
    load({ reset: true });
  });

  var searchTimer = null;
  search.addEventListener('input', function () {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      st.q = String(search.value || '').trim();
      st.loadedMore = false;
      load({ reset: true });
    }, 300);
  });

  more.addEventListener('click', function () {
    if (st.busy || st.loadingMore) return;
    if (!st.messages.length) return;
    var first = st.messages[0];
    if (!first || !first.at) return;
    st.loadingMore = true;
    // +1ms：同一毫秒的多条消息不丢；前端 mergeMessages 会按 at|role|text 去重
    load({ prepend: true, before: first.at + 1, limit: 50 });
  });

  archBtn.addEventListener('click', function () {
    var d = new Date();
    d.setHours(0, 0, 0, 0);
    st.archivedBefore = d.getTime();
    try { localStorage.setItem('app.social.msg.archivedBefore', String(st.archivedBefore)); } catch (e) { wbWarn(e) }
    savePrefs({ archivedBefore: st.archivedBefore });
    drawTools();
    load({ reset: true });
    toast('已归档到今天 0 点：更早的消息不再显示（源数据没动）', false);
  });

  unarchBtn.addEventListener('click', function () {
    st.archivedBefore = 0;
    try { localStorage.removeItem('app.social.msg.archivedBefore'); } catch (e) { wbWarn(e) }
    savePrefs({ archivedBefore: 0 });
    drawTools();
    load({ reset: true });
    toast('已恢复显示全部消息', false);
  });

  // 范围 → since（毫秒）；今天 = 今天 0 点，7 天 = 今天 0 点往前 6 天（含今天共 7 天）
  function rangeSince() {
    var d = new Date();
    var t0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (st.range === 'today') return t0;
    if (st.range === '7') return t0 - 6 * 86400000;
    if (st.range === '30') return t0 - 29 * 86400000;
    return 0;
  }
  function effectiveSince() {
    var since = rangeSince();
    if (st.archivedBefore) since = Math.max(since, st.archivedBefore);
    return since;
  }
  function msgKey(m) {
    // 聚合视图里两个会话可能在同一毫秒说出同样的话；sessionId 必须进去，否则「更早」会把其中一条吃掉。
    return String(m.at || 0) + '|' + String(m.role || '') + '|' + String(m.sessionId || '') + '|' + String(m.text || '');
  }
  function mergeMessages(a, b) {
    var map = {};
    (a || []).concat(b || []).forEach(function (m) {
      if (!m) return;
      var k = msgKey(m);
      if (!map[k]) map[k] = m;
    });
    return Object.keys(map).map(function (k) { return map[k]; })
      .sort(function (x, y) { return (x.at || 0) - (y.at || 0); });
  }
  function syncSessionOptions() {
    if (!sessionSel) return;
    // 用户正拉开会话下拉时不重建选项（轮询有新消息时重建会把下拉关掉）；失焦后的下一轮再补新会话。
    if (st.sessionSig && document.activeElement === sessionSel) return;
    var list = Array.isArray(st.sessions) ? st.sessions : [];
    var sig = list.map(function (s) {
      return String(s.sessionId || '') + '|' + String(s.label || '') + '|' + String(s.n || 0);
    }).join('~');
    if (sig === st.sessionSig) { sessionSel.value = st.sessionFilter || ''; return; }
    st.sessionSig = sig;
    clearAll(sessionSel);
    var all = document.createElement('option');
    all.value = '';
    all.textContent = '全部会话' + (list.length ? '（' + list.length + '）' : '');
    sessionSel.appendChild(all);
    list.forEach(function (s) {
      var op = document.createElement('option');
      op.value = String(s.sessionId || '');
      op.textContent = (s.label || s.sessionId || '会话') + ' · ' + (Number(s.n) || 0) + ' 条';
      sessionSel.appendChild(op);
    });
    // 选中的会话如果已经不在了（例如换过会话/聊天下线），退回「全部会话」，不让面板空在一个死 id 上。
    if (st.sessionFilter && list.length && !list.some(function (s) { return String(s.sessionId) === st.sessionFilter; })) {
      st.sessionFilter = '';
    }
    sessionSel.value = st.sessionFilter || '';
  }
  function drawTools() {
    syncSessionOptions();
    var total = st.page ? st.page.total : st.messages.length;
    var shown = st.messages.length;
    var hasMore = !!(st.page && st.page.hasMore);
    if (hasMore && st.page && shown >= total) hasMore = false;   // 已经加载全了就别再提示「更早还有」
    var txt = '共 ' + total + ' 条 · 显示 ' + shown + ' 条';
    if (st.aggregate) {
      var live = st.sessionFilter ? 1 : (Array.isArray(st.sessions) ? st.sessions.length : 0);
      txt += ' · ' + live + ' 个会话';
    }
    if (hasMore) txt += ' · 更早还有';
    if (st.page && st.page.truncated) txt += ' · 缓存只留最近 2 万条';
    count.textContent = txt;
    more.disabled = !hasMore || st.loadingMore;
    unarchBtn.style.display = st.archivedBefore ? '' : 'none';
  }
  // 视图偏好走主进程 userData（localStorage 只作兜底/迁移）；写失败不阻断面板
  function applyPrefs(p) {
    if (!p) return;
    // 主进程还没存过（exists:false）⇒ 保留 localStorage 里的旧值，别用默认值盖掉它
    if (p.exists) {
      if (p.range && RANGES.indexOf(p.range) >= 0) st.range = p.range;
      if (Number.isFinite(Number(p.archivedBefore)) && Number(p.archivedBefore) >= 0) st.archivedBefore = Number(p.archivedBefore);
    }
    rangeSel.value = st.range;
    drawTools();
  }
  function savePrefs(patch) {
    var api = window.app && window.app.social;
    if (api && typeof api.viewSet === 'function') {
      Promise.resolve(api.viewSet(patch)).catch(function (e) { wbWarn(e) });
    }
  }

  // ---------- 标题栏「打开桥接」：按需打开 SnowLuma 控制台（2026-11-25 改成网页弹窗）----------
  // 点一下：先确认运行时在不在（随壳启动已经拉过一次）→ 没在跑就先让主进程拉起 →
  //   再开 window.openSnowLumaConsole()（弹窗顶行带 admin + 可复制的控制台密码，体里是 embed 的 webview）。
  // 2026-11-17 曾改成「滚到场景面板并展开」，2026-11-25 又收回弹窗（用户不想占栅格、也不想记密码）。
  if (head && head.appendChild) {
    var bridgeBtn = document.createElement('button');
    bridgeBtn.className = 'file-refresh';
    bridgeBtn.textContent = '打开桥接';
    bridgeBtn.title = '打开 SnowLuma 桥接控制台（QQ 个人号通道）：没起就先拉起，再开控制台弹窗（弹窗里可直接复制控制台密码）。'
      + '控制台是本地页面（127.0.0.1:5099），随工作台启动，关工作台时一起收。';
    bridgeBtn.addEventListener('click', function () {
      var api = window.app && window.app.bridge;
      bridgeBtn.disabled = true;
      var prep = (api && typeof api.snowlumaStart === 'function')
        ? api.snowlumaStart()
        : Promise.resolve({ ok: false, error: '需重启一次工作台：主进程/preload 还是旧的（没有 bridge.snowlumaStart）' });
      Promise.resolve(prep).then(function (r) {
        if (!r || r.ok === false) {
          toast('桥接没起来：' + ((r && r.error) || '未知原因') + '（细节见 外壳\\data\\桥接\\snowluma.log）', true);
          return;
        }
        try {
          if (typeof window.openSnowLumaConsole === 'function') window.openSnowLumaConsole();
          else toast('控制台弹窗还没接上（点右上角 ⟳ 刷新一次界面再点）', true);
        } catch (e) { toast('打开控制台失败：' + String((e && e.message) || e), true); }
        if (r.starting) toast('桥接在启动，控制台 1~2 秒后出现', false, 4000);
      }).catch(function (e) {
        toast('桥接启动失败：' + String((e && e.message) || e), true);
      }).then(function () { bridgeBtn.disabled = false; });
    });
    head.appendChild(bridgeBtn);
  }

  // ---------- 小工具 ----------
  // 清空容器：真 DOM 里 textContent='' 连子节点一起清；渲染自检的假 DOM 只清字符串、children 还留着，
  // 所以补一句「children 是数组时也清掉」（真 DOM 的 children 是 HTMLCollection，不是数组，走不到这句）。
  function clearAll(n) {
    if (!n) return;
    n.textContent = '';
    if (Array.isArray(n.children) && n.children.length) n.children.length = 0;
  }

  function hhmm(ms) {
    var d = new Date(Number(ms) || 0);
    if (!ms) return '';
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function badge(state) {
    if (state === 'ok') return '通';
    if (state === 'warn') return '待';
    return '无';
  }

  function toast(msg, bad, ms) {
    try { if (typeof window.__tbsToast === 'function') window.__tbsToast(msg, !!bad, ms || (bad ? 8000 : 3000)); } catch (e) { wbWarn(e) }
  }

  // ---------- 画通道 ----------
  // 1. 一条通道一颗胶囊：名字 + 状态字（通 / 待 / 无），完整原因挂在 title 上（鼠标悬停可读）
  function drawChips() {
    clearAll(chips);
    if (st.err && !st.channels.length) {
      var e1 = document.createElement('span');
      e1.className = 'mf-chip is-off';
      e1.textContent = st.err;
      chips.appendChild(e1);
      return;
    }
    st.channels.forEach(function (c) {
      var n = document.createElement('span');
      n.className = 'mf-chip is-' + (c.state === 'ok' ? 'ok' : (c.state === 'warn' ? 'warn' : 'off'));
      n.title = c.detail || '';
      var a = document.createElement('span');
      a.className = 'mf-chip-name';
      a.textContent = c.label || c.key || '';
      var b = document.createElement('span');
      b.className = 'mf-chip-state';
      b.textContent = badge(c.state);
      n.appendChild(a);
      n.appendChild(b);
      chips.appendChild(n);
    });
    if (st.at) {
      var t = document.createElement('span');
      t.className = 'mf-chip-time';
      t.textContent = '更新 ' + hhmm(st.at);
      chips.appendChild(t);
    }
  }

  // ---------- 画消息 ----------
  // 2. 一条一行：「她」靠右、「对面」靠左；上方是时间 + 说话人，下方是正文（换行保留）
  function drawList(opts) {
    var opt = opts || {};
    var oldH = 0, oldTop = 0;
    if (opt.keepScroll) {
      try { oldH = list.scrollHeight; oldTop = list.scrollTop; } catch (e) { wbWarn(e) }
    }
    clearAll(list);
    if (st.err) {
      var e2 = document.createElement('div');
      e2.className = 'mf-empty';
      e2.textContent = st.err;
      list.appendChild(e2);
      return;
    }
    if (!st.messages.length) {
      var e3 = document.createElement('div');
      e3.className = 'mf-empty';
      e3.textContent = st.q
        ? '没有匹配「' + st.q + '」的消息。'
        : (st.found
          ? (st.aggregate
            ? '这个筛选范围内还没有通道消息（切到「全部」或点「↩ 恢复」看看更早的）。'
            : '这个筛选范围内还没有消息（切到「全部」或点「↩ 恢复」看看更早的）。')
          : (st.aggregate
            ? '还没有可读的社交会话转录（先在各通道发一条需要回的消息，或检查会话是否被换掉）。'
            : '场景会话的转录没找到（可能刚换过会话）：' + (meta.sessionId || '未绑定 sessionId')));
      list.appendChild(e3);
      return;
    }
    st.messages.forEach(function (m) {
      var row = document.createElement('div');
      row.className = 'mf-row ' + (m.role === 'her' ? 'is-her' : 'is-them');
      var top = document.createElement('div');
      top.className = 'mf-meta';
      var who = document.createElement('span');
      who.className = 'mf-who';
      who.textContent = m.role === 'her' ? '她' : '对面';
      // 聚合视图里必须能区分「微信 · 静音胡闹」和「微信群 · 一个儿子多个爹」；
      // 单会话视图不重复标来源（面板标题已经写了）。
      if (st.aggregate && (m.label || m.chatTitle)) {
        var src = document.createElement('span');
        src.className = 'mf-src';
        src.textContent = m.label || m.chatTitle;
        src.title = String(m.label || m.chatTitle || '') + '\n会话：' + String(m.sessionId || '') + (m.chatId ? '\n聊天：' + m.chatId : '');
        top.appendChild(who);
        top.appendChild(src);
      } else {
        top.appendChild(who);
      }
      var tm = document.createElement('span');
      tm.className = 'mf-time';
      tm.textContent = hhmm(m.at);
      top.appendChild(tm);
      var txt = document.createElement('div');
      txt.className = 'mf-text';
      txt.textContent = m.text;
      row.appendChild(top);
      row.appendChild(txt);
      list.appendChild(row);
    });
    if (opt.keepScroll) {
      // 往前加载更早：保住视口里那条消息的位置（否则列表会跳回顶/底）
      try { list.scrollTop = Math.max(0, oldTop + (list.scrollHeight - oldH)); } catch (e) { wbWarn(e) }
    } else {
      // 滚到底：新消息在末尾 ⇒ 默认看最新一句（用户手动上翻时不打断）
      try {
        var near = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
        if (near || !list.__seen) list.scrollTop = list.scrollHeight;
        list.__seen = true;
      } catch (e) { wbWarn(e) }
    }
  }

  // ---------- 取数 ----------
  // opts.prepend = 往前翻（把结果拼到现有列表前面）
  // opts.merge   = 轮询时把新消息并进现有列表（用户已经加载过更早，旧页别丢）
  // 其余（范围/搜索切换）走默认：整列表替换成最新一页
  function load(opts) {
    var opt = opts || {};
    if (st.busy) return;
    var api = window.app && window.app.social;
    if (!api || typeof api.flow !== 'function') {
      st.err = '需重启一次工作台：主进程/preload 还是旧的（没有 social.flow）';
      drawChips(); drawList(); drawTools();
      return;
    }
    st.busy = true;
    var p = Promise.resolve(api.flow({
      sessionId: String(meta.sessionId || ''),
      sessionTitle: String(meta.sessionTitle || ''),
      limit: opt.limit || 50,
      since: effectiveSince(),
      before: opt.before || 0,
      q: st.q,
      allSessions: !!st.aggregate,
      onlySession: st.aggregate ? st.sessionFilter : ''
    })).then(function (r) {
      st.busy = false;
      st.loadingMore = false;
      if (!r || r.ok === false) {
        st.err = '取不到消息流：' + ((r && r.error) || '主进程没返回数据');
        if (!st.toasted) { st.toasted = true; toast(st.err, true); }
        drawChips(); drawList(); drawTools();
        return;
      }
      st.err = '';
      st.toasted = false;
      st.channels = r.channels || [];
      st.sessions = st.aggregate ? (Array.isArray(r.sessions) ? r.sessions : []) : [];
      st.page = r.page || null;
      st.at = r.at || Date.now();
      st.title = (r.session && r.session.title) || '';
      st.found = !!(r.session && r.session.found);
      if (opt.prepend) {
        st.messages = mergeMessages(r.messages || [], st.messages);
        st.loadedMore = true;
      } else if (opt.merge) {
        st.messages = mergeMessages(st.messages, r.messages || []);
      } else {
        st.messages = r.messages || [];
        st.loadedMore = false;
      }
      drawChips(); drawTools();
      drawList({ keepScroll: !!opt.prepend });
    }).catch(function (e) {
      st.busy = false;
      st.loadingMore = false;
      st.err = '取不到消息流：' + String((e && e.message) || e);
      if (!st.toasted) { st.toasted = true; toast(st.err, true); }
      drawChips(); drawList(); drawTools();
    });
    return p;
  }

  // 1. 先读主进程持久化的视图偏好（localStorage 只作兜底/迁移），再画消息
  var legacyRange = st.range;
  var legacyArchived = st.archivedBefore;
  var prefsReady = (window.app && window.app.social && typeof window.app.social.viewGet === 'function')
    ? Promise.resolve(window.app.social.viewGet()).then(function (p) {
        var had = !!(p && p.exists);
        applyPrefs(p);
        // 主进程还没存过 ⇒ 把 localStorage 里的旧偏好迁过去（一次性）
        if (!had && (legacyRange !== '7' || legacyArchived)) {
          savePrefs({ range: legacyRange, archivedBefore: legacyArchived });
        }
      }).catch(function (e) { wbWarn(e); })
    : Promise.resolve();

  var dead = false;
  var timer = null;
  prefsReady.then(function () {
    if (dead) return;
    drawChips();
    drawTools();
    drawList();
    load({ reset: true });
    // 3. 轮询：窗口看不见时不发请求；用户加载过更早就合并，保旧页
    timer = setInterval(function () {
      try { if (document.hidden) return; } catch (e) { wbWarn(e) }
      load({ merge: st.loadedMore });
    }, POLL_MS);
  });
  return function () { dead = true; if (timer) clearInterval(timer); };
};
