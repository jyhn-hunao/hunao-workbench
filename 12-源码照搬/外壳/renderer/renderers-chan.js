// 渲染分区 · chan（从 renderers.js 拆出 · 2026-11-27 · M2 解耦）
//
// 为什么单独一个文件：renderers.js 已 3 万行，改一个面板就是一整文件 diff；
//   一个类型一个文件，回滚、review、查「这个面板在哪」都不必再翻 3 万行。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
// ============ chan：单个平台的状态卡（2026-11-13；2026-11-24 重做）============
// 为什么重做：过去把「默认接入 QQ 号 / 会话路由 / 群旁听参数 / 语音参数 / 微信账号下拉 / 17 项自检」
// 全铺在卡片里，社交场景三列并排后就是一堵文字墙，用户无从看起。
// 现在固定分层：
//   面板 = 状态与消息（通没通、接的哪个号、今日几条、最近一条、有没有问题、能立即做的动作）
//   设置 = 参数（QQ 群聊与语音在「设置 → QQ 群聊与语音」、QQ 接入在「设置 → QQ 接入」、微信在「设置 → 鲸鲸设置」）
// 每张卡固定七段，顺序不变：头部 → 概览 → 标签 → 问题 → 动作 → 最近一条 → 详情折叠。
// 「详情」默认收起；出现红项时自动展开一次，问题条只列前两条，余下写「还有 N 条」。
/* global renderers, wbWarn */
renderers.chan = function (body, meta) {
  body.classList.add('ch-panel');
  var POLL_MS = 4000;
  var KEY = String(meta.channel || '');
  var st = {
    ch: null, err: '', others: 0, at: 0, busy: false, toasted: false,
    checks: null, checking: false, action: '',
    auto: null, autoErr: '', routes: null, routesErr: '', routesSig: '',
    qqGroup: null, qqGroupErr: '', qqGroupSig: '',
    qqMedia: null, qqMediaErr: '', qqMediaSig: '',
    autoSig: '', foldOpen: false, foldForced: false
  };

  var card = document.createElement('div');
  card.className = 'ch-card';
  body.appendChild(card);

  function hhmm(ms) {
    if (!ms) return '';
    var d = new Date(Number(ms) || 0);
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function stateWord(s) { return s === 'ok' ? '通' : (s === 'warn' ? '待' : '无'); }
  function toast(msg, bad, ms) {
    try { if (typeof window.__tbsToast === 'function') window.__tbsToast(msg, !!bad, ms || (bad ? 8000 : 3000)); } catch (e) { wbWarn(e) }
  }
  function mk(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function chBtn(text, title, fn, disabled) {
    var b = document.createElement('button');
    b.className = 'ch-btn';
    b.textContent = text;
    b.title = title || '';
    b.disabled = !!disabled;
    b.addEventListener('click', function () {
      if (b.disabled) return;
      try { fn(); } catch (e) { toast('操作失败：' + String((e && e.message) || e), true); }
    });
    return b;
  }

  // ---------- 微信通道：启动 / 停止 / 自检 / 发测试 ----------
  // 账号钉住不在这里：它属于「设置 → 鲸鲸设置 → 连接」，避免面板和弹窗各有一套账号控件。
  function wxApi() { return (window.app && window.app.wechat) || null; }
  function wxReady() {
    var api = wxApi();
    if (!api || typeof api.selfCheck !== 'function') {
      toast('需重启一次工作台：主进程/preload 还是旧的（没有 wechat.selfCheck）', true);
      return false;
    }
    return true;
  }
  function startWx() {
    if (!wxReady() || st.action) return;
    var accounts = (st.ch && Array.isArray(st.ch.accounts)) ? st.ch.accounts : [];
    var pinned = String((st.ch && st.ch.pinnedAccount) || '');
    if (accounts.length && !pinned) {
      toast('还没选要接的账号：先打开「设置 → 鲸鲸设置 → 连接」选小号并保存，再启动', true, 10000);
      return;
    }
    var pinnedLabel = String((st.ch && (st.ch.pinnedAccountLabel || st.ch.pinnedAccount)) || '');
    var go = true;
    try {
      go = window.confirm(pinned
        ? ('确定要接的账号是「' + pinnedLabel + '」？\n如果这是主号，先到设置里换成小号；接主号有封号/隐私风险。')
        : '确定现在微信登录的是要接的小号？\n如果还是主号，先切小号再启动；接主号有封号/隐私风险。');
    } catch (e) { go = true; }
    if (!go) return;
    st.action = 'start'; draw();
    Promise.resolve(wxApi().start()).then(function (r) {
      st.action = '';
      if (!r || r.ok === false) {
        toast('启动失败：' + ((r && r.error) || '未知原因') + '（日志 外壳\\data\\微信通道\\）', true, 10000);
      } else {
        var b = r.bridge || {};
        toast('微信通道已启动' + (b.online ? '（桥接在线）' : '（等微信登录/桥接心跳）'));
        setTimeout(function () { if (!st.checking && !st.action) runCheck(); }, 20000);
      }
      load();
    }).catch(function (e) {
      st.action = '';
      toast('启动失败：' + String((e && e.message) || e), true);
      draw();
    });
  }
  function stopWx() {
    if (!wxReady() || st.action) return;
    st.action = 'stop'; draw();
    Promise.resolve(wxApi().stop()).then(function (r) {
      st.action = '';
      st.checks = null;
      toast(r && r.ok === false ? ('停止失败：' + ((r && r.error) || '未知原因')) : '微信通道已停止', !!(r && r.ok === false));
      load();
    }).catch(function (e) {
      st.action = '';
      toast('停止失败：' + String((e && e.message) || e), true);
      draw();
    });
  }
  function runCheck() {
    if (!wxReady() || st.checking) return;
    st.checking = true; st.action = 'check'; draw();
    Promise.resolve(wxApi().selfCheck()).then(function (r) {
      st.checking = false; st.action = '';
      if (!r || !Array.isArray(r.checks)) {
        toast('自检没返回结果：' + ((r && r.error) || '主进程没响应'), true);
        draw();
        return;
      }
      st.checks = r;
      draw();
      load();
    }).catch(function (e) {
      st.checking = false; st.action = '';
      toast('自检失败：' + String((e && e.message) || e), true);
      draw();
    });
  }
  // B站回评（2026-12-04）：手动起一轮「收 + 回」，判定与真实发送都在 工具\bili-inbox.mjs
  function pollBili() {
    var api = window.app && window.app.bili;
    if (!api || typeof api.pollNow !== 'function') { toast('B站回评没接上：重启一次工作台', true, 8000); return; }
    if (st.action) return;
    st.action = 'poll'; draw();
    Promise.resolve(api.pollNow()).then(function (r) {
      st.action = '';
      if (!r || r.ok === false) toast('检查失败：' + ((r && r.error) || '未知原因'), true, 10000);
      else {
        toast('消息中心 ' + (Number(r.fetched) || 0) + ' 条 · 新收 ' + (Number(r.added) || 0) + ' 条 · 回了 '
          + ((r.replied || []).length) + ' 条' + (r.skipped ? '（' + r.skipped + '）' : ''), false, 6000);
      }
      load();
    }).catch(function (e) {
      st.action = '';
      toast('检查失败：' + String((e && e.message) || e), true);
      draw();
    });
  }

  function sendTest() {
    if (!wxReady() || st.action) return;
    st.action = 'test'; draw();
    Promise.resolve(wxApi().sendTest({ chat: '文件传输助手' })).then(function (r) {
      st.action = '';
      var d = (r && r.delivery) || {};
      var ds = String(d.status || '');
      var confirmed = d.confirmed === true || ds === 'confirmed' || ds === 'sent' || ds === 'delivered';
      var failed = ds === 'failed' || ds === 'error' || (d.error && !confirmed);
      var bad = !r || r.ok === false || failed;
      var msg = bad
        ? ('测试消息失败：' + ((r && r.error) || d.error || ds || '未知原因'))
        : ('测试消息已提交' + (confirmed ? '（已确认落屏，去看文件传输助手）' : '（未确认，去看文件传输助手是否收到）'));
      toast(msg, bad);
      draw();
    }).catch(function (e) {
      st.action = '';
      toast('测试消息失败：' + String((e && e.message) || e), true);
      draw();
    });
  }

  // ---------- 卡片右上「控制台」：只在 meta.console 指定时出现 ----------
  function openConsole() {
    var api = window.app && window.app.bridge;
    var prep = (api && typeof api.snowlumaStart === 'function')
      ? api.snowlumaStart()
      : Promise.resolve({ ok: false, error: '需重启一次工作台：主进程/preload 还是旧的（没有 bridge.snowlumaStart）' });
    return Promise.resolve(prep).then(function (r) {
      if (!r || r.ok === false) {
        toast('控制台没起来：' + ((r && r.error) || '未知原因') + '（细节见 外壳\\data\\桥接\\snowluma.log）', true);
        return;
      }
      // 2026-11-25：常驻面板 sl-console 已改成「设置 → 控制台」弹窗（同一 webview 分区，登录态不变）
      if (typeof window.openSnowLumaConsole === 'function') window.openSnowLumaConsole();
      else toast('控制台弹窗还没接上（点右上角 ⟳ 刷新一次界面再点）', true);
    }).catch(function (e) { toast('控制台启动失败：' + String((e && e.message) || e), true); });
  }

  // ---------- 只读数据：QQ 接入 / 路由 / 群旁听 / 语音，4 秒一次 ----------
  function loadAuto() {
    if (KEY !== 'qq') return;
    var api = window.app && window.app.bridge;
    if (!api || typeof api.qqAutoLoadStatus !== 'function') {
      st.autoErr = '默认接入状态没接上：重启一次工作台';
      paint();
      return;
    }
    Promise.resolve(api.qqAutoLoadStatus()).then(function (r) {
      if (!r || r.ok === false) {
        st.autoErr = '读取默认接入失败：' + ((r && r.error) || '主进程没返回');
        paint();
        return;
      }
      st.autoErr = '';
      var sig = JSON.stringify({
        mode: r.mode, uin: r.targetUin, status: r.status, detail: r.detail,
        pid: r.pid, online: r.uin, candidates: r.candidates, selfUin: r.selfUin
      });
      st.auto = r;
      if (sig !== st.autoSig) { st.autoSig = sig; paint(); }
    }).catch(function (e) {
      st.autoErr = '读取默认接入失败：' + String((e && e.message) || e);
      paint();
    });
  }
  function loadQqRoutes() {
    if (KEY !== 'qq') return;
    var api = window.app && window.app.qqChats;
    if (!api || typeof api.status !== 'function') { st.routesErr = 'QQ 路由没接上：重启一次工作台'; paint(); return; }
    Promise.resolve(api.status()).then(function (r) {
      if (!r || r.ok === false) { st.routesErr = '读取 QQ 路由失败：' + ((r && r.error) || '主进程没返回'); paint(); return; }
      st.routesErr = '';
      st.routes = r;
      var sig = JSON.stringify({ shared: r.shared, independent: r.independent, routes: r.routes });
      if (sig !== st.routesSig) { st.routesSig = sig; paint(); }
    }).catch(function (e) {
      st.routesErr = '读取 QQ 路由失败：' + String((e && e.message) || e);
      paint();
    });
  }
  function loadQqGroup() {
    if (KEY !== 'qq') return;
    var api = window.app && window.app.qqGroups;
    if (!api || typeof api.status !== 'function') { st.qqGroupErr = 'QQ 群旁听没接上：重启一次工作台'; paint(); return; }
    Promise.resolve(api.status()).then(function (r) {
      if (!r || r.ok === false) { st.qqGroupErr = '读取 QQ 群旁听失败：' + ((r && r.error) || '主进程没返回'); paint(); return; }
      st.qqGroupErr = '';
      st.qqGroup = r;
      var sig = JSON.stringify({ settings: r.settings, connected: r.connected, counts: r.counts, groups: r.groups, lastDecision: r.lastDecision, lastReply: r.lastReply, lastError: r.lastError });
      if (sig !== st.qqGroupSig) { st.qqGroupSig = sig; paint(); }
    }).catch(function (e) {
      st.qqGroupErr = '读取 QQ 群旁听失败：' + String((e && e.message) || e);
      paint();
    });
  }
  function loadQqMedia() {
    if (KEY !== 'qq') return;
    var api = window.app && window.app.qqMedia;
    if (!api || typeof api.status !== 'function') { st.qqMediaErr = 'QQ 语音能力没接上：重启一次工作台'; paint(); return; }
    Promise.resolve(api.status()).then(function (r) {
      if (!r || r.ok === false) { st.qqMediaErr = '读取 QQ 语音能力失败：' + ((r && r.error) || '主进程没返回'); paint(); return; }
      st.qqMediaErr = '';
      st.qqMedia = r;
      var sig = JSON.stringify({ config: r.config, asr: r.asr, tts: r.tts, directVoice: r.directVoice });
      if (sig !== st.qqMediaSig) { st.qqMediaSig = sig; paint(); }
    }).catch(function (e) {
      st.qqMediaErr = '读取 QQ 语音能力失败：' + String((e && e.message) || e);
      paint();
    });
  }
  function load() {
    if (st.busy) return;
    var api = window.app && window.app.social;
    if (!api || typeof api.flow !== 'function') {
      st.err = '需重启一次工作台：主进程/preload 还是旧的（没有 social.flow）';
      paint();
      return;
    }
    st.busy = true;
    Promise.resolve(api.flow({
      sessionId: String(meta.sessionId || ''),
      sessionTitle: String(meta.sessionTitle || ''),
      limit: 40
    })).then(function (r) {
      st.busy = false;
      if (!r || r.ok === false) {
        st.err = '取不到通道数据：' + ((r && r.error) || '主进程没返回数据');
        if (!st.toasted) { st.toasted = true; toast(st.err, true); }
        paint();
        return;
      }
      st.err = '';
      st.toasted = false;
      st.at = r.at || Date.now();
      st.others = Number(r.others) || 0;
      st.ch = (r.channels || []).filter(function (x) { return x && x.key === KEY; })[0] || null;
      paint();
    }).catch(function (e) {
      st.busy = false;
      st.err = '取不到通道数据：' + String((e && e.message) || e);
      if (!st.toasted) { st.toasted = true; toast(st.err, true); }
      paint();
    });
  }

  // ---------- 问题收集：问题条只回答「有没有事、什么事」，细节留给折叠区 ----------
  function short(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; }
  function problemsOf(c) {
    var out = [];
    function add(level, text) { if (text) out.push({ level: level, text: String(text) }); }
    if (st.routesErr) add('bad', st.routesErr);
    if (st.autoErr) add('bad', st.autoErr);
    if (st.qqGroupErr) add('bad', st.qqGroupErr);
    if (st.qqMediaErr) add('bad', st.qqMediaErr);
    if (KEY === 'qq') {
      var a = st.auto;
      if (a && a.status === 'error') add('bad', 'QQ 注入出错：' + (a.detail || '见 SnowLuma 日志'));
      if (a && a.targetUin && a.selfUin && String(a.selfUin) !== String(a.targetUin)) {
        add('warn', '插件 selfUin=' + a.selfUin + '，和要接的 ' + a.targetUin + ' 不一致');
      }
      if (st.routes && Number(st.routes.shared)) add('warn', Number(st.routes.shared) + ' 个聊天还在共用人格主会话');
      if (st.qqGroup && st.qqGroup.lastError) add('warn', '群旁听最近错误：' + short(st.qqGroup.lastError, 80));
      var m = st.qqMedia;
      if (m && m.tts && m.tts.breeze && m.tts.breeze.last && m.tts.breeze.last.error) {
        add('warn', '最近语音合成失败：' + short(m.tts.breeze.last.error, 80));
      }
    }
    if (st.checks) {
      var items = st.checks.checks || [];
      var bads = items.filter(function (x) { return x && x.level === 'bad'; });
      var warns = items.filter(function (x) { return x && x.level === 'warn'; });
      var names = function (arr, n) {
        return arr.slice(0, n).map(function (x) { return String(x.label || x.key || ''); }).filter(Boolean).join('、');
      };
      if (bads.length) add('bad', '自检 ' + bads.length + ' 项未通过：' + names(bads, 3) + (bads.length > 3 ? ' 等' : ''));
      else if (warns.length) add('warn', '自检 ' + warns.length + ' 项待确认：' + names(warns, 3) + (warns.length > 3 ? ' 等' : ''));
    }
    // 通用问题条（2026-12-04）：主进程给的 level + text，渲染层只负责画
    if (c && Array.isArray(c.problems)) {
      c.problems.forEach(function (p) {
        if (p && p.text) add(p.level === 'bad' ? 'bad' : 'warn', p.text);
      });
    }
    if (!out.length && c && c.state !== 'ok') {
      add(c.state === 'warn' ? 'warn' : 'bad', short(c.detail || '通道没在听', 110));
    }
    return out;
  }

  // ---------- 标签（只读摘要）：一行小胶囊，不写句子 ----------
  function chipsOf(c) {
    var out = [];
    if (KEY === 'qq') {
      var a = st.auto;
      if (a) {
        var mode = String(a.mode || '');
        out.push({
          text: mode === 'uin' ? ('默认号 ' + (a.targetUin || '未填')) : mode === 'all' ? '默认号 本机全部' : '默认号 手动',
          title: '默认接入哪个 QQ 号；点「设置 → QQ 接入」改',
          cls: mode === 'uin' && a.targetUin ? 'is-ok' : (mode === 'all' ? 'is-warn' : '')
        });
      }
      var r = st.routes;
      if (r) {
        out.push({
          text: '路由 私聊' + (Number(r.privates) || 0) + '/群' + (Number(r.groups) || 0),
          title: '已接入并各建独立会话的聊天数；点「设置 → QQ 接入 → 会话路由」管理',
          cls: Number(r.shared) ? 'is-warn' : (Number(r.independent) ? 'is-ok' : '')
        });
        if (Number(r.shared)) out.push({ text: '共用 ' + r.shared, title: '这些聊天还在共用「胡闹的大肥鱼」人格会话', cls: 'is-warn' });
      }
      var g = st.qqGroup && st.qqGroup.settings;
      if (g) {
        out.push({
          text: '群接话 ' + (g.freeChat === true ? ('开 ' + (Number(g.chancePct) || 0) + '%') : '关'),
          title: '群里没有叫她也可能插话；默认关。参数在「设置 → QQ 群聊与语音」',
          cls: g.freeChat === true ? 'is-warn' : ''
        });
      }
      var mc = (st.qqMedia && st.qqMedia.config) || null;
      if (mc) {
        var voices = [];
        if (mc.voiceReplyGroups === true) voices.push('群');
        if (mc.voiceReplyMentions === true) voices.push('@');
        if (mc.voiceReplyPrivate === true) voices.push('私聊');
        out.push({
          text: '语音 ' + (mc.voiceReply === false ? '总关' : (voices.length ? voices.join('·') : '关')),
          title: '语音出站：群随机 / 普通 @ / 私聊，各自有概率；参数在「设置 → QQ 群聊与语音」',
          cls: mc.voiceReply === false ? '' : (voices.length ? 'is-warn' : '')
        });
        out.push({ text: '表情 ' + (mc.stickers !== false ? '开' : '关'), title: '表情包发送开关；参数在「设置 → QQ 群聊与语音」', cls: '' });
      }
    } else if (meta.selfCheck) {
      var iso = c && c.sessionIsolation;
      if (iso) {
        out.push({
          text: '会话隔离 ' + (iso.enabled ? '已生效' : '未生效'),
          title: '每个私聊/每个群各自一条 DSH 会话；不用手填 id',
          cls: iso.enabled ? 'is-ok' : 'is-warn'
        });
        out.push({ text: '群 ' + (Number(iso.groups) || 0) + ' / 私聊 ' + (Number(iso.privates) || 0), title: '已建立的微信独立会话数', cls: '' });
      } else {
        out.push({ text: '会话隔离 未上报', title: '重启一次通道再看', cls: 'is-warn' });
      }
    }
    // 通用标签（2026-12-04）：主进程已经算好的只读摘要，渲染层不再按平台写第二份判定
    if (c && Array.isArray(c.chips)) {
      c.chips.forEach(function (x) {
        if (x && x.text) out.push({ text: String(x.text), title: x.title || '', cls: x.cls || '' });
      });
    }
    return out;
  }

  // ---------- 详情折叠：只有排障才需要看的长内容 ----------
  function subTitle(box, text) { box.appendChild(mk('div', 'ch-sub-t', text)); }
  function line(box, text, cls, title) {
    var n = mk('div', 'ch-line' + (cls ? ' ' + cls : ''), text);
    if (title) n.title = title;
    box.appendChild(n);
    return n;
  }
  // 自检清单只在折叠区：默认只列红/黄项，通过的项压成一行计数，避免又变成一堵字墙。
  function checksList(box) {
    var items = st.checks.checks || [];
    var bad = items.filter(function (it) { return (it.level || 'warn') !== 'ok'; });
    var okCount = items.length - bad.length;
    bad.forEach(function (it) {
      var row = mk('div', 'ch-check is-' + (it.level || 'warn'));
      row.appendChild(mk('span', 'ch-check-dot', it.level === 'warn' ? '○' : '×'));
      row.appendChild(mk('span', 'ch-check-label', it.label || it.key || ''));
      if (it.detail) row.appendChild(mk('span', 'ch-check-detail', it.detail));
      box.appendChild(row);
    });
    if (okCount) line(box, '其余 ' + okCount + ' 项通过', 'is-dim');
    if (!items.length) line(box, '自检没有返回明细', 'is-warn');
  }
  function drawDetails(c) {
    var box = mk('div', 'ch-fold-body');
    if (KEY === 'qq') {
      subTitle(box, '会话路由');
      var r = st.routes;
      if (st.routesErr) line(box, st.routesErr, 'is-bad');
      else if (!r) line(box, '读取中…');
      else {
        line(box, '私聊 ' + (Number(r.privates) || 0) + ' · 群 ' + (Number(r.groups) || 0)
          + ' · 独立 ' + (Number(r.independent) || 0) + (Number(r.shared) ? ' · 共用 ' + r.shared : ''));
        var rows = Array.isArray(r.routes) ? r.routes : [];
        rows.slice(0, 8).forEach(function (x) {
          var nm = String(x.chatTitle || '');
          line(box, (x.kind === 'group' ? '群 ' : '私聊 ') + x.id + (nm ? ' · ' + nm : '') + ' · '
            + (x.independent ? '独立会话' : (x.shared ? '共用人格主会话' : '未绑定会话'))
            + (x.sessionTitle && x.sessionTitle !== nm ? ' · ' + x.sessionTitle : ''),
          x.independent ? '' : 'is-warn',
          'DSH 会话：' + (x.sessionId || '（空）'));
        });
        if (rows.length > 8) line(box, '还有 ' + (rows.length - 8) + ' 个聊天，去「设置 → QQ 接入 → 会话路由」看全部');
        if (!rows.length) line(box, '还没有接入任何 QQ 聊天；去「设置 → QQ 接入 → 会话路由」加一个号。');
      }
      subTitle(box, '群旁听');
      var g = st.qqGroup;
      if (st.qqGroupErr) line(box, st.qqGroupErr, 'is-bad');
      else if (!g) line(box, '读取中…');
      else {
        var bound = (g.groups || []).filter(function (x) { return x && x.managed !== false; });
        line(box, (g.connected ? '已连 OneBot' : '未连 OneBot') + ' · 绑定群 ' + bound.length + ' 个'
          + ' · 已处理事件 ' + Number((g.counts && g.counts.events) || 0));
        if (bound.length) {
          line(box, '旁听群：' + bound.slice(0, 8).map(function (x) { return x.name || ('群 ' + x.id); }).join('、')
            + (bound.length > 8 ? ' 等 ' + bound.length + ' 个' : ''));
        }
        var last = g.lastReply || g.lastDecision;
        if (last) {
          line(box, (last.ok === true ? '最近接话' : '最近跳过')
            + (last.groupId ? ' · 群 ' + last.groupId : '')
            + (last.text ? ' · ' + short(last.text, 60) : '')
            + (last.reason ? ' · ' + short(last.reason, 60) : '')
            + (last.at ? ' · ' + hhmm(last.at) : ''),
          last.ok === true ? '' : 'is-warn');
        } else line(box, '还没有群消息进入判定。');
        if (g.lastError) line(box, '最近错误：' + g.lastError, 'is-warn');
      }
      subTitle(box, '默认接入');
      var a = st.auto;
      if (st.autoErr) line(box, st.autoErr, 'is-bad');
      else if (!a) line(box, '读取中…');
      else {
        var mode = String(a.mode || '');
        line(box, '方式：' + (mode === 'uin' ? '只接指定号 ' + (a.targetUin || '未填')
          : mode === 'all' ? '本机全部 QQ（双开都接）'
            : mode === 'off' ? '不自动接（手动在 5099 加载）' : '未设置')
          + ' · ' + (a.status === 'connected' ? '已接' : a.status === 'probing' ? '识别中' : a.status === 'error' ? '出错' : '等 QQ'));
        if (a.detail) line(box, short(a.detail, 140));
        var cs = Array.isArray(a.candidates) ? a.candidates : [];
        if (cs.length) {
          line(box, '本机 QQ：' + cs.map(function (x) {
            return 'pid ' + x.pid + (x.loggedIn ? '（' + x.uin + ' 在线）' : (x.injected ? '（已注入）' : '（未接）'));
          }).join(' · '));
        }
      }
      subTitle(box, '语音 / 表情');
      var m = st.qqMedia;
      if (st.qqMediaErr) line(box, st.qqMediaErr, 'is-bad');
      else if (!m) line(box, '读取中…');
      else {
        var mc = m.config || {};
        line(box, '语音总开关 ' + (mc.voiceReply !== false ? '开' : '关')
          + ' · 转写 ' + (mc.voice !== false ? '开' : '关') + (m.asr && m.asr.configured ? '（ASR 已配置）' : '（ASR 未配置）')
          + ' · 合成 ' + (mc.ttsProvider === 'breeze' ? 'BreezeBlue' : 'Windows SAPI'));
        line(box, '群随机 ' + (mc.voiceReplyGroups === true ? '开' : '关')
          + ' · @ ' + (mc.voiceReplyMentions === true ? '开' : '关')
          + ' · 私聊 ' + (mc.voiceReplyPrivate === true ? '开' : '关')
          + ' · 表情 ' + (mc.stickers !== false ? '开' : '关'));
        var dv = (m.directVoice || {}).last;
        if (dv && dv.at) {
          line(box, '最近直接语音 ' + (dv.ok ? '成功' : '失败')
            + (dv.chatType ? ' · ' + (dv.chatType === 'group' ? '群 ' : '私聊 ') + dv.chatId : '')
            + (dv.error ? ' · ' + short(dv.error, 60) : '') + ' · ' + hhmm(dv.at),
          dv.ok ? '' : 'is-warn');
        }
      }
      if (c && c.detail) { subTitle(box, '通道原始状态'); line(box, c.detail); }
    } else if (meta.selfCheck) {
      subTitle(box, '连接详情');
      line(box, (c && c.detail) || '（还没有状态）');
      var iso = c && c.sessionIsolation;
      if (iso) {
        subTitle(box, '会话隔离');
        line(box, (iso.enabled ? '已生效' : '未生效')
          + ' · 群 ' + (Number(iso.groups) || 0) + ' 个 / 私聊 ' + (Number(iso.privates) || 0) + ' 个'
          + (Number(iso.count) ? ' · ' + iso.count + ' 条独立会话' : ' · 还没有微信独立会话'),
        iso.enabled ? '' : 'is-warn');
      }
      subTitle(box, '自检');
      if (st.checks) {
        line(box, (st.checks.summary || '') + ' · ' + (st.checks.state === 'ok' ? '可以过' : (st.checks.state === 'warn' ? '待确认' : '还过不了')));
        checksList(box);
      } else {
        line(box, '还没跑过自检。点上面的「自检」逐项检查鲸鲸内核 / 桥接 / UIA / 账号 / 插件 / 适配器 / DSH 会话 / 真实发送。');
      }
    } else if (KEY === 'bilibili') {
      var bi = (c && c.bili) || null;
      var bd = (bi && bi.dm) || null;
      subTitle(box, '待回的 @');
      if (!bi || !(bi.pending || []).length) line(box, '没有待回的 @。');
      else {
        bi.pending.forEach(function (p) {
          line(box, hhmm(p.at) + ' ' + p.who + '：' + p.text + (p.error ? '（' + p.error + '）' : ''), p.error ? 'is-warn' : '');
        });
      }
      subTitle(box, '私信');
      if (!bd || !(bd.pending || []).length) line(box, '没有待回的私信。');
      else {
        (bd.pending || []).forEach(function (p) {
          line(box, hhmm(p.at) + ' ' + p.who + '：' + p.text + (p.error ? '（' + p.error + '）' : ''), p.error ? 'is-warn' : '');
        });
      }
      if (bd && (bd.hold || []).length) {
        (bd.hold || []).forEach(function (p) {
          line(box, '只收不回 ' + hhmm(p.at) + ' ' + p.who + '（mid ' + p.mid + '）：' + p.text, 'is-warn');
        });
      }
      subTitle(box, '规则');
      line(box, '只收视频评论里的 @ 和私信文字；同一条只回一次；排队超过 3 天不再回');
      line(box, '自动回评 ' + (bi && bi.auto ? '开' : '关') + ' · 自动回私信 ' + (bd && bd.auto ? '开' : '关') + ' · 上次检查 ' + (bi && bi.lastPollAt ? hhmm(bi.lastPollAt) : '还没'));
      line(box, '私信只自动回主人和名单里的人（发布.json 的 dmAllow），官方号与陌生人不回');
      if (bi && bi.lastError) line(box, '上次错误：' + bi.lastError, 'is-bad');
      if (bd && bd.lastError) line(box, '私信错误：' + bd.lastError, 'is-bad');
    } else {
      line(box, (c && c.detail) || '（还没有状态）');
    }
    if (st.others) {
      line(box, '另有 ' + st.others + ' 条未标来源（老消息没带平台前缀，归到「全部消息」面板）');
    }
    box.classList.toggle('is-open', st.foldOpen);
    return box;
  }

  // ---------- 画卡片 ----------
  // 4 秒轮询会反复调 load()：先比对签名，数据没变就不重建 DOM，
  // 否则用户刚展开的折叠区、刚滚动到的位置每 4 秒被重置一次。
  function signature() {
    return JSON.stringify({
      ch: st.ch, err: st.err, others: st.others, minute: Math.floor((st.at || 0) / 60000),
      checks: st.checks, fold: st.foldOpen, action: st.action, checking: st.checking,
      auto: st.auto, autoErr: st.autoErr, routes: st.routes, routesErr: st.routesErr,
      g: st.qqGroup, gErr: st.qqGroupErr, m: st.qqMedia, mErr: st.qqMediaErr
    });
  }
  function paint() {
    var s = signature();
    if (s === st.sig) return;
    draw();
  }
  function draw() {
    st.sig = signature();
    card.textContent = '';
    var c = st.ch;

    // 1. 头部：名字 + 状态（这张卡不放设置按钮：参数统一去场景「设置」卡点开，2026-11-25）
    var head1 = document.createElement('div');
    head1.className = 'ch-head';
    head1.appendChild(mk('span', 'ch-name', (c && c.label) || KEY || '通道'));
    head1.appendChild(mk('span', 'ch-state is-' + ((c && c.state) || 'off'), stateWord(c && c.state)));
    card.appendChild(head1);
    if (st.err) {
      line(card, st.err, 'is-bad');
      var actsErr = mk('div', 'ch-actions');
      actsErr.appendChild(chBtn('重试', '重新取一次通道状态', load));
      card.appendChild(actsErr);
      return;
    }

    // 2. 概览：账号 / 运行 / 今日 / 更新，四格固定顺序
    var kvBox = mk('div', 'ch-kv');
    function kv(k, v, cls) {
      var it = mk('div', 'ch-kv-item');
      it.appendChild(mk('span', 'ch-kv-k', k));
      var val = mk('span', 'ch-kv-v' + (cls ? ' ' + cls : ''), v);
      val.title = String(v);
      it.appendChild(val);
      kvBox.appendChild(it);
    }
    var acct = (c && (c.accountLabel || c.account)) || '—';
    kv('账号', acct);
    kv('运行', c && c.running ? '在线' : (c && c.state === 'ok' ? '在听' : '离线'), c && (c.running || c.state === 'ok') ? 'is-ok' : 'is-off');
    kv('今日', ((c && c.today) || 0) + ' 条');
    kv('更新', st.at ? hhmm(st.at) : '—');
    card.appendChild(kvBox);

    // 3. 标签：只读摘要，长句一律不进面板
    var chips = chipsOf(c);
    if (chips.length) {
      var chipBox = mk('div', 'ch-chips');
      chips.forEach(function (x) {
        var n = mk('span', 'ch-chip' + (x.cls ? ' ' + x.cls : ''), x.text);
        if (x.title) n.title = x.title;
        chipBox.appendChild(n);
      });
      card.appendChild(chipBox);
    }

    // 4. 问题：最多两条；余下写「还有 N 条」。没有红项时不出现「全部正常」废话。
    var problems = problemsOf(c);
    var hasBad = problems.some(function (p) { return p.level === 'bad'; });
    if (hasBad && !st.foldForced) { st.foldOpen = true; st.foldForced = true; }
    problems.slice(0, 2).forEach(function (p) {
      var n = mk('div', 'ch-alert is-' + p.level, p.text);
      n.title = p.text;
      card.appendChild(n);
    });
    if (problems.length > 2) line(card, '还有 ' + (problems.length - 2) + ' 条，展开「更多状态」看', 'is-dim');
    if (st.checks && st.checks.state === 'ok') line(card, '自检 ' + ((st.checks.checks || []).length) + ' 项全部通过', 'is-ok');

    // 5. 动作：能立即做的事只放这里，一行放完
    var acts = mk('div', 'ch-actions');
    if (meta.selfCheck) {
      var running = !!(c && c.running);
      var busy = !!st.action;
      acts.appendChild(chBtn(st.action === 'start' ? '启动中…' : (st.action === 'stop' ? '停止中…' : (running ? '■ 停止' : '▶ 启动')),
        running ? '停止壳拉起的鲸鲸内核/桥接/适配器' : '启动鲸鲸内核/桥接/31241 适配器（需已装 whale_girl）',
        running ? stopWx : startWx, busy));
      acts.appendChild(chBtn(st.checking ? '自检中…' : '自检',
        '逐项检查：鲸鲸 / 内核 / 桥接 / UIA / 账号 / 插件 / 适配器 / DSH 会话 / 真实发送',
        runCheck, st.checking || busy));
      acts.appendChild(chBtn(st.action === 'test' ? '发送中…' : '发测试',
        '往文件传输助手发一条，走鲸鲸账号保护与桥接队列；confirmed 才是落屏证据',
        sendTest, busy));
    }
    if (KEY === 'bilibili') {
      acts.appendChild(chBtn(st.action === 'poll' ? '检查中…' : '立即检查',
        '现在就拉一次 B 站消息中心；有新的 @ 会按她的语气回（额度与出口审批照旧）',
        pollBili, !!st.action));
      acts.appendChild(chBtn('生活设置', '改自动回评开关与评论额度（发布出口那一栏）', function () {
        try { if (typeof window.openLifeConfig === 'function') window.openLifeConfig(); else toast('生活设置没接上，重启一次工作台', true); } catch (e) { wbWarn(e); }
      }, false));
    }
    if (KEY === 'qq' && meta.console) {
      acts.appendChild(chBtn('控制台', '确保 SnowLuma 桥接在跑，并滚到下面对应面板展开（本地页面，随工作台启停）', openConsole));
    }
    if (KEY === 'qq' && !meta.console) {
      acts.appendChild(chBtn('打开桥接控制台', '确保 SnowLuma 桥接在跑，再打开本机 5099 控制台', openConsole));
    }
    if (acts.children.length) card.appendChild(acts);

    // 6. 最近一条：只给一行，详细聊天去「全部消息」
    if (c && c.last) {
      var recent = mk('div', 'ch-recent');
      recent.appendChild(mk('span', 'ch-who', c.last.role === 'her' ? '她' : '对面'));
      recent.appendChild(mk('span', 'ch-time', hhmm(c.last.at)));
      var txt = String(c.last.text || '');
      var body1 = mk('span', 'ch-text', short(txt, 80));
      body1.title = txt;
      recent.appendChild(body1);
      if (txt.length > 80) recent.appendChild(mk('span', 'ch-more', '全文看「全部消息」'));
      card.appendChild(recent);
    } else {
      card.appendChild(mk('div', 'ch-empty', '这个平台还没有消息。'));
    }

    // 7. 详情折叠：默认收起；排障内容全在这里
    var fold = mk('div', 'ch-fold');
    var foldBtn = mk('button', 'ch-fold-btn',
      (st.foldOpen ? '▾ 收起状态' : '▸ 更多状态')
      + (problems.length ? '（' + problems.length + ' 项待看）' : ''));
    foldBtn.type = 'button';
    foldBtn.title = '路由 / 旁听 / 自检 / 连接详情；默认收起';
    foldBtn.addEventListener('click', function () {
      st.foldOpen = !st.foldOpen;
      st.foldForced = true;
      draw();
    });
    fold.appendChild(foldBtn);
    fold.appendChild(drawDetails(c));
    card.appendChild(fold);
  }

  draw();
  load();
  loadAuto();
  loadQqRoutes();
  loadQqGroup();
  loadQqMedia();
  var timer = setInterval(function () {
    try { if (document.hidden) return; } catch (e) { wbWarn(e) }
    load();
    loadAuto();
    loadQqRoutes();
    loadQqGroup();
    loadQqMedia();
  }, POLL_MS);
  return function () { clearInterval(timer); };
};
