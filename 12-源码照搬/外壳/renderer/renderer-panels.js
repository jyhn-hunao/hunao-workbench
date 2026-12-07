// renderer 分区 · panels（2026-12-07 · 超线拆分）
//
// 模型平台控制台 / 工具 / 远程访问 / 设置 / 模型 / 标题栏 / 主题 / 余额 / 启动加载页。
// 块内实现一行未改；从 renderer.js 整段切出，加载顺序见 index.html。
//
/* global A, F, HOME, SCENE_CACHE_MAX, SCENE_GUEST_MAX, activeStageId, applyTheme, bootFail, closeModal, currentTab, currentThemeMode, detachedScenes, disposeStage, el, ensureBalancePop, fillQwenBalanceRow, fillBalanceRow, forceLocalScene, harnessView, hotSwitchTo, initBalance, initBoot, initTheme, initTitlebar, kRender, kUtils, loadHarness, loadModelPlatforms, loadQwenBalance, loadScenario, mkEl, mkPanel, openModal, openModelPlatform, placeholderSceneId, reloadScene, renderBalancePop, renderPlatformCards, safeStep, sceneStages, scenarioView, setStatus, showModels, showPlugins, showSettings, showSkills, showTools, showView, soloSceneId, stageHost, suspendActiveStage, tabsNav, wbConfirm, wbWarn, webview */
// ---------- 模型平台控制台（2026-12-03）：千问 / 火山方舟 / DeepSeek 的充值、余额与 API 接入 ----------
// 一份数据（models:consoles）+ 一个卡片渲染器：顶栏「工具」、「模型与提供方」、底部余额悬浮卡共用。
// 网页本身走 renderers.js 的 WEB_AI 浮动窗口（webview 内嵌，登录态持久），失败才退系统浏览器。
var MODEL_PLATFORMS = null;
var MODEL_CONSOLE_WEB_KEY = { deepseek: 'ds-platform', qwen: 'qwen-console', ark: 'ark-console' };
var QWEN_BALANCE = null;
var QWEN_BALANCE_AT = 0;
var QWEN_BALANCE_PROMISE = null;

function loadModelPlatforms(force) {
  if (MODEL_PLATFORMS && !force) return Promise.resolve(MODEL_PLATFORMS);
  if (!window.app || !window.app.models || !window.app.models.consoles) return Promise.resolve(null);
  return Promise.resolve(window.app.models.consoles()).then(function (r) {
    MODEL_PLATFORMS = (r && r.platforms) || [];
    return MODEL_PLATFORMS;
  }).catch(function () { return null; });
}

// 千问余额：走主进程的 webai-qwen-console 登录态，按面板打开 / 刷新取一次，不跟 DeepSeek 轮询。
function loadQwenBalance(force) {
  if (!window.app || !window.app.qwenBalance || !window.app.qwenBalance.get) return Promise.resolve(null);
  // 只缓存成功结果；错误不缓存，登录 / 充值后重新打开面板就能立刻再取一次。
  if (!force && QWEN_BALANCE && QWEN_BALANCE.ok && Date.now() - QWEN_BALANCE_AT < 60000) return Promise.resolve(QWEN_BALANCE);
  if (QWEN_BALANCE_PROMISE && !force) return QWEN_BALANCE_PROMISE;
  if (BALANCE_POP && !BALANCE_POP.hidden) fillQwenBalanceRow(BALANCE_POP, { loading: true });
  QWEN_BALANCE_PROMISE = Promise.resolve(window.app.qwenBalance.get(!!force)).then(function (v) {
    QWEN_BALANCE = v || { ok: false, code: 'EMPTY', err: '千问余额没有返回数据' };
    QWEN_BALANCE_AT = Date.now();
    if (BALANCE_POP && !BALANCE_POP.hidden) fillQwenBalanceRow(BALANCE_POP, QWEN_BALANCE);
    return QWEN_BALANCE;
  }).catch(function (e) {
    QWEN_BALANCE = { ok: false, code: 'IPC', err: (e && e.message) || String(e) };
    QWEN_BALANCE_AT = Date.now();
    if (BALANCE_POP && !BALANCE_POP.hidden) fillQwenBalanceRow(BALANCE_POP, QWEN_BALANCE);
    return QWEN_BALANCE;
  }).then(function (v) {
    QWEN_BALANCE_PROMISE = null;
    return v;
  });
  return QWEN_BALANCE_PROMISE;
}

function modelPlatformOf(id) {
  return (MODEL_PLATFORMS || []).filter(function (p) { return p.id === id; })[0] || null;
}

function modelPlatformUrl(id, which) {
  var p = modelPlatformOf(id);
  if (!p) return '';
  return which === 'recharge' ? p.rechargeUrl : (which === 'key' ? p.keyUrl : p.consoleUrl);
}

function platformStateText(p) {
  if (p.id === 'deepseek' || p.engineIntegrated) return '已接入';
  return p.keySet ? 'Key 已配' : '未接入';
}

function moneySym(c) {
  if (c === 'CNY') return '¥';
  if (c === 'USD') return '$';
  return c ? c + ' ' : '';
}

function platformBrief(p) {
  if (!p) return '';
  if (p.id === 'deepseek') return '内置对话引擎';
  if (p.engineIntegrated) return '对话引擎已接入';
  if (p.id === 'qwen') {
    if (p.keySet && p.note && p.note.indexOf('表情包生图') >= 0) return 'Key 已配 · 表情包生图';
    return p.keySet ? 'Key 已配 · 未接入对话' : '未接入 · 可用 Key 接入';
  }
  return p.keySet ? 'Key 已配 · 未接入引擎' : '未接入 · 预留';
}

// 打开平台网页：优先内嵌 webview（登录态留在工作台）；内嵌不可用再退系统浏览器。
function openModelPlatform(id, which) {
  var url = modelPlatformUrl(id, which);
  var key = MODEL_CONSOLE_WEB_KEY[id];
  if (key && typeof window.__dshOpenModelConsole === 'function') {
    try {
      if (window.__dshOpenModelConsole(key, url)) {
        if (typeof BALANCE_POP_HIDE === 'function') BALANCE_POP_HIDE(true);
        else if (typeof BALANCE_POP !== 'undefined' && BALANCE_POP) { BALANCE_POP.hidden = true; BALANCE_POP.classList.remove('on'); }
        closeModal();
        return true;
      }
    } catch (e) { wbWarn(e); }
  }
  // 千问控制台必须留在工作台内嵌窗口：退系统浏览器登录，Cookie 不会进 webai-qwen-console 分区。
  if (id === 'qwen' && (which || 'console') === 'console') {
    if (typeof window.__tbsToast === 'function') window.__tbsToast('千问控制台内嵌窗口没起来，重启一次工作台再试', true, 8000);
    return false;
  }
  if (window.app && window.app.models && window.app.models.openConsole) {
    window.app.models.openConsole(id, which || 'console');
    closeModal();
    return true;
  }
  return false;
}

// 平台卡片（工具 / 模型弹窗共用）：状态点 + API 基址 + 接入说明 + 三个动作
function renderPlatformCards(container, opts) {
  var list = MODEL_PLATFORMS || [];
  if (!list.length) {
    container.appendChild(mkEl('div', 'stat-sub', '模型平台未加载：主进程接口没起来（重启一次工作台再开）'));
    return;
  }
  var compact = !!(opts && opts.compact);
  var head = mkEl('div', 'plt-head');
  head.appendChild(mkEl('span', 'plt-head-t', '模型平台'));
  head.appendChild(mkEl('span', 'plt-head-s', compact ? '充值 / 余额 / API 接入' : '控制台内嵌打开 · 登录一次后保持登录态'));
  container.appendChild(head);
  var grid = mkEl('div', 'plt-grid' + (compact ? ' compact' : ''));
  list.forEach(function (p) {
    var card = mkEl('div', 'plt-card' + (p.engineIntegrated ? '' : ' idle'));
    var top = mkEl('div', 'plt-top');
    top.appendChild(mkEl('span', 'plt-dot ' + (p.engineIntegrated ? 'ok' : (p.keySet ? 'warn' : 'off'))));
    top.appendChild(mkEl('span', 'plt-name', p.name));
    top.appendChild(mkEl('span', 'plt-state ' + (p.engineIntegrated ? 'ok' : 'warn'), platformStateText(p)));
    card.appendChild(top);
    card.appendChild(mkEl('div', 'plt-api', p.apiBase || ''));
    var meta = p.note || '';
    if (p.keySet && p.keyFrom) meta += (meta ? ' · ' : '') + '密钥：' + p.keyFrom;
    else if (!p.keySet) meta += (meta ? ' · ' : '') + '密钥未配置（' + p.keyEnv + '）';
    card.appendChild(mkEl('div', 'plt-note', meta));
    var acts = mkEl('div', 'plt-acts');
    var b1 = mkEl('button', 'plt-btn primary', '充值 / 余额');
    b1.title = '内嵌打开 ' + p.name + ' 的充值 / 余额页（首次需登录）';
    b1.addEventListener('click', function () { openModelPlatform(p.id, 'recharge'); });
    acts.appendChild(b1);
    var b2 = mkEl('button', 'plt-btn', '控制台');
    b2.title = '内嵌打开 ' + p.name + ' 控制台';
    b2.addEventListener('click', function () { openModelPlatform(p.id, 'console'); });
    acts.appendChild(b2);
    var b3 = mkEl('button', 'plt-btn', 'API 密钥');
    b3.title = '打开 ' + p.name + ' 的 API 密钥页';
    b3.addEventListener('click', function () { openModelPlatform(p.id, 'key'); });
    acts.appendChild(b3);
    card.appendChild(acts);
    grid.appendChild(card);
  });
  container.appendChild(grid);
}

// 余额面板：底部胶囊点开 / 悬停预览；DeepSeek 做主余额，其它平台做二级入口，API 细节折叠。
var BALANCE_POP = null;
var BALANCE_POP_HIDE = null;
function ensureBalancePop() {
  if (BALANCE_POP && BALANCE_POP.isConnected) return BALANCE_POP;
  var pop = document.createElement('div');
  pop.className = 'balance-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', '账户余额与模型平台');
  pop.hidden = true;
  document.body.appendChild(pop);
  BALANCE_POP = pop;
  return pop;
}

function positionBalancePop(pop, chip) {
  try {
    var r = chip.getBoundingClientRect();
    var w = pop.offsetWidth || 420;
    var h = pop.offsetHeight || 380;
    var left = Math.max(10, Math.min(r.right - w, window.innerWidth - w - 10));
    var top = Math.max(10, r.top - h - 10);
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
    var arrow = Math.max(18, Math.min(w - 18, r.left + r.width / 2 - left));
    pop.style.setProperty('--bp-arrow', Math.round(arrow) + 'px');
  } catch (e) { wbWarn(e); }
}

function bpAction(label, cls, title, fn) {
  var b = mkEl('button', cls, label);
  if (title) b.title = title;
  b.addEventListener('click', function (e) { e.stopPropagation(); fn(); });
  return b;
}

function platformBadge(p) {
  var cls = (p.id === 'deepseek' || p.engineIntegrated) ? 'ok' : (p.keySet ? 'warn' : 'off');
  return mkEl('span', 'bp-badge ' + cls, platformStateText(p));
}

function platformLogo(p) {
  var txt = p.id === 'deepseek' ? 'D' : (p.id === 'qwen' ? '千' : '火');
  return mkEl('span', 'bp-logo bp-logo-' + p.id, txt);
}

function openDeepseekUsage() {
  if (modelPlatformOf('deepseek') && openModelPlatform('deepseek', 'console')) return;
  if (window.app && window.app.balance) window.app.balance.open();
}

function refreshBalancePanel() {
  if (!window.app || !window.app.balance) return;
  loadQwenBalance(true);
  Promise.resolve(window.app.balance.refresh()).then(function (v) {
    if (typeof window.__dshPaintBalance === 'function') window.__dshPaintBalance(v);
    return loadModelPlatforms(true).then(function () {
      if (!BALANCE_POP || BALANCE_POP.hidden) return;
      renderBalancePop(BALANCE_POP, v);
      if (BALANCE_POP._chip) positionBalancePop(BALANCE_POP, BALANCE_POP._chip);
    });
  }).catch(function (e) { wbWarn(e); });
}

// 只改 DeepSeek 主卡里的数字：10 秒一次刷新不重建整张面板（按钮不会在鼠标底下被换掉）
function fillBalanceRow(pop, b) {
  var val = pop._dsVal;
  if (!val) return false;
  val.className = 'bp-value';
  if (pop._dsUnit) pop._dsUnit.textContent = (b && b.ok && b.currency) ? b.currency : 'CNY';
  function part(n, txt, cls) {
    var el = pop['_ds' + n];
    if (!el) return;
    el.textContent = txt;
    el.className = 'bp-split-v' + (cls ? ' ' + cls : '');
  }
  if (!b) {
    val.textContent = '¥ …';
    part('Topped', '—'); part('Granted', '—'); part('Status', '读取中', 'dim');
    if (pop._dsNote) { pop._dsNote.hidden = true; pop._dsNote.textContent = ''; }
    return true;
  }
  if (b.ok) {
    var sym = moneySym(b.currency);
    val.textContent = sym + b.total;
    part('Topped', sym + (b.toppedUp || '0.00'));
    part('Granted', sym + (b.granted || '0.00'));
    var low = Number(b.total) <= 5;
    part('Status', b.isAvailable ? (low ? '偏低' : '可用') : '不足', b.isAvailable && !low ? 'ok' : 'warn');
    if (pop._dsNote) {
      pop._dsNote.hidden = !!b.isAvailable;
      pop._dsNote.className = 'bp-hero-note' + (b.isAvailable ? '' : ' warn');
      pop._dsNote.textContent = b.isAvailable ? '' : '余额不足，可能影响 DeepSeek 对话';
    }
    return true;
  }
  val.textContent = '获取失败';
  val.classList.add('err');
  part('Topped', '—'); part('Granted', '—'); part('Status', '失败', 'err');
  if (pop._dsNote) {
    pop._dsNote.hidden = false;
    pop._dsNote.className = 'bp-hero-note err';
    pop._dsNote.textContent = b.err || '余额读取失败';
  }
  return true;
}

// 只改千问这一行的金额：打开面板先出「¥ …」，主进程读回来再替换，不重建整张面板。
function fillQwenBalanceRow(pop, q) {
  var el = pop._qwenBal;
  if (!el) return false;
  var box = pop._qwenBalBox;
  box.className = 'bp-p-bal';
  if (!q || q.loading) {
    el.textContent = '¥ …';
    box.classList.add('dim');
    box.title = '正在读取千问可用余额';
    return true;
  }
  if (q.ok) {
    var n = Number(q.availableAmount);
    if (!isFinite(n)) n = 0;
    var sym = moneySym(q.currency);
    el.textContent = (n < 0 ? '-' : '') + sym + Math.abs(n).toFixed(2);
    box.classList.add('ok');
    if (n <= 5) box.classList.add('low');
    box.title = '千问可用余额：现金 + 信控 - 欠费（' + (q.currency || 'CNY') + '）';
    return true;
  }
  var code = q.code ? String(q.code) : 'ERROR';
  box.classList.add('err');
  if (code === 'NEED_LOGIN') {
    el.textContent = '未登录';
    box.title = '千问控制台登录态已过期；点「控制台」在内嵌页登录一次，再点 ⟳';
  } else if (code === 'NO_IPC') {
    el.textContent = '需重启';
    box.title = '当前壳还没有千问余额通道，重启一次工作台';
  } else if (code === 'NO_SESSION') {
    el.textContent = '需重启';
    box.title = '主进程没有 Electron session，重启一次工作台';
  } else if (code === 'NETWORK') {
    el.textContent = '重试';
    box.title = '千问余额接口超时或网络异常，点 ⟳ 重试';
  } else {
    el.textContent = '接口异常';
    box.title = '千问接口异常（' + code + '），点 ⟳ 重试';
  }
  return true;
}

function renderBalancePop(pop, balance) {
  var keepTop = pop._scroll ? (pop._scroll.scrollTop || 0) : 0;
  var apiOpen = !!pop._apiOpen;
  pop.innerHTML = '';
  pop._scroll = null;
  pop._dsVal = null; pop._dsUnit = null;
  pop._dsTopped = null; pop._dsGranted = null; pop._dsStatus = null; pop._dsNote = null;
  pop._qwenBal = null; pop._qwenBalBox = null;

  var scroll = mkEl('div', 'bp-scroll');
  pop.appendChild(scroll);
  pop._scroll = scroll;

  var head = mkEl('div', 'bp-head');
  var hmain = mkEl('div', 'bp-head-main');
  hmain.appendChild(mkEl('div', 'bp-title', '账户余额'));
  hmain.appendChild(mkEl('div', 'bp-sub', '模型平台 · 充值 / 用量 / API 接入'));
  head.appendChild(hmain);
  head.appendChild(bpAction('⟳', 'bp-icon', '刷新余额与平台状态', refreshBalancePanel));
  head.appendChild(bpAction('✕', 'bp-icon bp-close', '关闭（Esc）', function () {
    if (typeof BALANCE_POP_HIDE === 'function') BALANCE_POP_HIDE(true);
    else { pop.hidden = true; pop.classList.remove('on'); }
  }));
  scroll.appendChild(head);

  var list = MODEL_PLATFORMS || [];
  if (!list.length) {
    var empty = mkEl('div', 'bp-empty');
    empty.appendChild(mkEl('div', 'bp-empty-t', '模型平台还没加载'));
    empty.appendChild(mkEl('div', 'bp-empty-s', '主进程的 models:consoles 没注册：重启一次工作台再开。'));
    scroll.appendChild(empty);
  }

  var ds = list.filter(function (p) { return p.id === 'deepseek'; })[0] || null;
  if (ds) {
    var hero = mkEl('div', 'bp-hero');
    var top = mkEl('div', 'bp-hero-top');
    var brand = mkEl('div', 'bp-brand');
    brand.appendChild(platformLogo(ds));
    var bt = mkEl('div', 'bp-brand-txt');
    bt.appendChild(mkEl('div', 'bp-name', 'DeepSeek'));
    bt.appendChild(mkEl('div', 'bp-brand-sub', platformBrief(ds)));
    brand.appendChild(bt);
    top.appendChild(brand);
    top.appendChild(platformBadge(ds));
    hero.appendChild(top);

    var amount = mkEl('div', 'bp-amount');
    var val = mkEl('span', 'bp-value', '¥ …');
    amount.appendChild(val);
    var unit = mkEl('span', 'bp-unit', 'CNY');
    amount.appendChild(unit);
    hero.appendChild(amount);

    var sp = mkEl('div', 'bp-split');
    var c1 = mkEl('div', 'bp-split-cell');
    c1.appendChild(mkEl('div', 'bp-split-k', '充值'));
    var v1 = mkEl('div', 'bp-split-v', '—');
    c1.appendChild(v1);
    sp.appendChild(c1);
    var c2 = mkEl('div', 'bp-split-cell');
    c2.appendChild(mkEl('div', 'bp-split-k', '赠送'));
    var v2 = mkEl('div', 'bp-split-v', '—');
    c2.appendChild(v2);
    sp.appendChild(c2);
    var c3 = mkEl('div', 'bp-split-cell');
    c3.appendChild(mkEl('div', 'bp-split-k', '状态'));
    var v3 = mkEl('div', 'bp-split-v dim', '读取中');
    c3.appendChild(v3);
    sp.appendChild(c3);
    hero.appendChild(sp);

    var note = mkEl('div', 'bp-hero-note');
    note.hidden = true;
    hero.appendChild(note);

    var acts = mkEl('div', 'bp-hero-acts');
    acts.appendChild(bpAction('充值', 'bp-btn primary', '打开 DeepSeek 充值页', function () { openModelPlatform('deepseek', 'recharge'); }));
    acts.appendChild(bpAction('用量明细', 'bp-btn', '打开 DeepSeek 用量页', openDeepseekUsage));
    acts.appendChild(bpAction('API 密钥', 'bp-btn ghost', '打开 DeepSeek API 密钥页', function () { openModelPlatform('deepseek', 'key'); }));
    hero.appendChild(acts);
    scroll.appendChild(hero);

    pop._dsVal = val; pop._dsUnit = unit;
    pop._dsTopped = v1; pop._dsGranted = v2; pop._dsStatus = v3; pop._dsNote = note;
    fillBalanceRow(pop, balance);
  }

  var others = list.filter(function (p) { return p.id !== 'deepseek'; });
  if (others.length) {
    var sec = mkEl('div', 'bp-section');
    var sh = mkEl('div', 'bp-sec-head');
    sh.appendChild(mkEl('span', 'bp-sec-t', '其他平台'));
    sh.appendChild(mkEl('span', 'bp-sec-s', '千问可用余额 · 火山看控制台'));
    sec.appendChild(sh);
    others.forEach(function (p) {
      var row = mkEl('div', 'bp-platform');
      var left = mkEl('div', 'bp-p-left');
      left.appendChild(platformLogo(p));
      var txt = mkEl('div', 'bp-p-txt');
      var nm = mkEl('div', 'bp-p-name');
      nm.appendChild(mkEl('span', 'bp-name', p.name));
      nm.appendChild(platformBadge(p));
      txt.appendChild(nm);
      txt.appendChild(mkEl('div', 'bp-p-sub', platformBrief(p)));
      left.appendChild(txt);
      row.appendChild(left);
      if (p.id === 'qwen') {
        var bal = mkEl('div', 'bp-p-bal');
        bal.appendChild(mkEl('span', 'bp-p-bal-k', '可用'));
        var balV = mkEl('span', 'bp-p-bal-v', '—');
        bal.appendChild(balV);
        row.appendChild(bal);
        pop._qwenBalBox = bal;
        pop._qwenBal = balV;
      }
      var acts = mkEl('div', 'bp-p-acts');
      acts.appendChild(bpAction('控制台', 'bp-mini primary', '打开 ' + p.name + ' 控制台', function () { openModelPlatform(p.id, 'console'); }));
      acts.appendChild(bpAction('充值', 'bp-mini', '打开 ' + p.name + ' 充值 / 费用页', function () { openModelPlatform(p.id, 'recharge'); }));
      row.appendChild(acts);
      sec.appendChild(row);
    });
    scroll.appendChild(sec);
    fillQwenBalanceRow(pop, (window.app && window.app.qwenBalance)
      ? (QWEN_BALANCE || { loading: true })
      : { ok: false, code: 'NO_IPC', err: '当前壳还没有千问余额通道，重启一次工作台' });
  }

  if (list.length) {
    var det = mkEl('details', 'bp-api-box');
    var sum = mkEl('summary', 'bp-api-sum');
    sum.appendChild(mkEl('span', 'bp-api-sum-t', 'API 接入信息'));
    var keyed = list.filter(function (p) { return p.keySet; }).length;
    sum.appendChild(mkEl('span', 'bp-api-sum-s', keyed + '/' + list.length + ' 个 Key 已配置'));
    det.appendChild(sum);
    var box = mkEl('div', 'bp-api-list');
    list.forEach(function (p) {
      var row = mkEl('div', 'bp-api-row');
      row.appendChild(mkEl('span', 'bp-api-name', p.name));
      row.appendChild(mkEl('span', 'bp-api-key ' + (p.keySet ? 'ok' : 'off'), p.keySet ? '已配置' : '未配置'));
      var url = mkEl('code', 'bp-api-url', p.apiBase || '—');
      url.title = p.apiBase || '';
      row.appendChild(url);
      row.appendChild(mkEl('span', 'bp-api-env', p.keyEnv || ''));
      box.appendChild(row);
    });
    det.appendChild(box);
    det.open = apiOpen;
    det.addEventListener('toggle', function () {
      pop._apiOpen = det.open;
      setTimeout(function () {
        if (BALANCE_POP && !BALANCE_POP.hidden && BALANCE_POP._chip) positionBalancePop(BALANCE_POP, BALANCE_POP._chip);
      }, 0);
    });
    scroll.appendChild(det);
  }

  var foot = mkEl('div', 'bp-foot');
  var fl = mkEl('div', 'bp-foot-l');
  fl.appendChild(mkEl('span', 'bp-foot-dot'));
  fl.appendChild(mkEl('span', '', 'DeepSeek 10 秒 · 千问按需'));
  foot.appendChild(fl);
  var fr = mkEl('div', 'bp-foot-r');
  fr.appendChild(bpAction('用量', 'bp-foot-link', '打开 DeepSeek 用量明细', openDeepseekUsage));
  fr.appendChild(bpAction('平台设置', 'bp-foot-link', '打开工具里的模型平台卡片', function () {
    if (typeof BALANCE_POP_HIDE === 'function') BALANCE_POP_HIDE(true);
    if (typeof showTools === 'function') showTools();
  }));
  foot.appendChild(fr);
  scroll.appendChild(foot);
  scroll.scrollTop = keepTop;
}

// ---------- 工具面板（2026-10-21）：引擎原有 + 新增工具，位置 + 大白话 ----------
async function showTools() {
  openModal('工具（Tools）', async (body) => {
    body.classList.add('sk-body');
    body.appendChild(mkEl('div', 'stat-sub', '正在读取工具清单…'));
    try {
      const r = await window.app.toolsCatalog();
      body.innerHTML = '';
      const groups = (r && r.groups) || [];
      const countOf = (g) => (g.sections || []).reduce((a, s) => a + ((s.items || []).length), 0) || ((g.items || []).length);
      const total = groups.reduce((a, g) => a + countOf(g), 0);
      const bar = mkEl('div', 'sk-bar');
      const left = mkEl('div', 'sk-bar-left');
      // 2026-11-12：未附清单是常态（模板不带 data\工具清单.json）⇒ 计数显示「未附清单」给人话；
      //   有文件却解析失败才是真异常，保留 error 原样显示
      left.appendChild(mkEl('span', 'sk-count', (r && r.missing) ? '未附清单' : (total + ' 个工具')));
      left.appendChild(mkEl('span', 'sk-dir', '清单：外壳\\data\\工具清单.json' + (r.updated ? ' · ' + r.updated : '') + ' · 一行四个 · 可折叠'));
      bar.appendChild(left);
      const acts = mkEl('div', 'sk-bar-acts');
      const foldAll = mkEl('button', 'sk-btn', '全部收起');
      foldAll.title = '折叠 / 展开两组工具';
      acts.appendChild(foldAll);
      bar.appendChild(acts);
      body.appendChild(bar);
      // 模型平台控制台：充值 / 余额 / API 接入的常驻入口（千问 / 火山方舟 / DeepSeek）
      if (await loadModelPlatforms(true)) renderPlatformCards(body);
      if (r && r.missing) body.appendChild(mkEl('div', 'stat-sub', r.hint || '本模板未附工具清单'));
      else if (r && r.error) body.appendChild(mkEl('div', 'stat-sub', '读取失败：' + r.error));

      const contents = [];
      groups.forEach((g) => {
        const gbox = mkEl('div');
        gbox.style.marginTop = '10px';
        const gh = mkEl('div', 'stat-sub');
        gh.style.cssText = 'cursor:pointer;user-select:none;padding:7px 8px;border:1px solid rgba(255,255,255,.09);border-radius:var(--r-md, 8px);';
        const title = (g.title || '') + '（' + countOf(g) + '）' + (g.note ? ' · ' + g.note : '');
        gh.textContent = '▾ ' + title;
        const content = mkEl('div');
        contents.push({ gh, content, title });
        gh.addEventListener('click', () => {
          const open = content.style.display !== 'none';
          content.style.display = open ? 'none' : '';
          gh.textContent = (open ? '▸ ' : '▾ ') + title;
        });
        (g.sections && g.sections.length ? g.sections : [{ title: '', items: g.items || [] }]).forEach((sec) => {
          if (sec.title) {
            const sh = mkEl('div', 'stat-sub');
            sh.style.cssText = 'margin:9px 0 3px;opacity:.78;';
            sh.textContent = sec.title;
            content.appendChild(sh);
          }
          const grid = mkEl('div', 'sk-list');
          // 2026-10-21 宿主：一行四个；组内再按用途分块。
          grid.style.cssText = 'display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;align-items:stretch;';
          (sec.items || []).forEach((it) => {
            const card = mkEl('div', 'sk-card');
            card.style.minWidth = '0';
            const h = mkEl('div', 'sk-head');
            h.appendChild(mkEl('span', 'sk-name', it.name || ''));
            h.appendChild(mkEl('span', 'sk-chip', it.tag || ''));
            card.appendChild(h);
            card.appendChild(mkEl('div', 'sk-desc', it.plain || ''));
            if (it.how) {
              const how = mkEl('div', 'sk-when');
              how.appendChild(mkEl('span', 'sk-when-k', '生效'));
              how.appendChild(mkEl('span', 'sk-when-v', it.how));
              card.appendChild(how);
            }
            const path = mkEl('div', 'sk-path', it.where || '');
            path.title = it.where || '';
            card.appendChild(path);
            grid.appendChild(card);
          });
          content.appendChild(grid);
        });
        gbox.appendChild(gh);
        gbox.appendChild(content);
        body.appendChild(gbox);
      });
      let allFolded = false;
      foldAll.addEventListener('click', () => {
        allFolded = !allFolded;
        contents.forEach(({ gh, content, title }) => {
          content.style.display = allFolded ? 'none' : '';
          gh.textContent = (allFolded ? '▸ ' : '▾ ') + title;
        });
        foldAll.textContent = allFolded ? '全部展开' : '全部收起';
      });
      if (r && r.note) body.appendChild(mkEl('div', 'stat-sub', r.note));
      if (!total) body.appendChild(mkEl('div', 'stat-sub', '（清单为空）'));
    } catch (e) {
      body.innerHTML = '';
      body.appendChild(mkEl('div', 'stat-sub', '读取失败: ' + (e && e.message || e)));
    }
  });
}

// ---------- 手机远程访问：扫码引导（右上角 📱）----------
// 数据来自 dsh-plugin-remote-access 插件的路由，经主进程 IPC 转发（见 preload.js）。
async function showRemoteAccess() {
  if (!window.app || !window.app.remoteAccess) {
    openModal('手机远程访问', (body) => {
      body.appendChild(mkEl('div', 'stat-sub', '该功能需要重启一次工作台才会生效（插件接口尚未加载）。'));
    });
    return;
  }
  openModal('手机远程访问', (body) => {
    body.innerHTML = '';
    const NS = 'rgba(255,255,255,.12)';
    const box = document.createElement('div');
    box.style.cssText = 'max-width:620px;font-size:13.5px;line-height:1.65;';
    body.appendChild(box);

    const statusBox = document.createElement('div');
    statusBox.style.cssText = 'padding:10px 12px;border:1px solid ' + NS + ';border-radius:var(--r-md, 10px);';
    statusBox.textContent = '正在读取隧道状态…';
    box.appendChild(statusBox);

    const addrBox = document.createElement('div');
    addrBox.style.cssText = 'margin:10px 0 4px;padding:9px 10px;border:1px solid ' + NS + ';border-radius:var(--r-md, 8px);'
      + 'font:12px/1.5 ui-monospace,Consolas,monospace;word-break:break-all;opacity:.85;display:none;';
    box.appendChild(addrBox);

    const actions = document.createElement('div');
    actions.style.cssText = 'margin:10px 0 4px;display:flex;gap:8px;flex-wrap:wrap;';
    box.appendChild(actions);

    const steps = document.createElement('div');
    box.appendChild(steps);

    const tip = document.createElement('div');
    tip.style.cssText = 'margin-top:10px;opacity:.6;font-size:12.5px;line-height:1.7;';
    tip.textContent = '隧道断了会自动重连；DSH 重启后令牌会变，点「刷新二维码」拿最新的即可。';
    box.appendChild(tip);

    function mkBtn(label, fn) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = 'padding:7px 14px;border-radius:var(--r-md, 9px);border:1px solid ' + NS + ';'
        + 'background:rgba(255,255,255,.05);color:inherit;cursor:pointer;font-size:13px;';
      b.addEventListener('click', fn);
      return b;
    }

    /** 一个「图片步骤」块：序号 + 标题 + 说明 + 可选图片。 */
    function addStep(n, title, desc, imgUrl) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:12px;align-items:flex-start;padding:12px 0;border-top:1px solid ' + NS + ';margin-top:8px;';
      const num = document.createElement('div');
      num.textContent = String(n);
      num.style.cssText = 'flex:0 0 24px;height:24px;line-height:24px;text-align:center;border-radius:50%;'
        + 'background:var(--accent-soft);color:var(--accent);font-size:12.5px;';
      const main = document.createElement('div');
      main.style.cssText = 'flex:1 1 auto;min-width:0;';
      const t = document.createElement('div');
      t.textContent = title;
      t.style.cssText = 'font-weight:600;margin-bottom:2px;';
      const d = document.createElement('div');
      d.textContent = desc;
      d.style.cssText = 'opacity:.72;font-size:12.5px;';
      main.appendChild(t);
      main.appendChild(d);
      if (imgUrl) {
        const img = document.createElement('img');
        img.src = imgUrl;
        img.alt = '步骤 ' + n + ' 配图';
        img.style.cssText = 'display:block;width:176px;margin-top:9px;background:#fff;padding:7px;border-radius:var(--r-md, 9px);';
        main.appendChild(img);
      } else {
        const ph = document.createElement('div');
        ph.textContent = '（此步无需扫码）';
        ph.style.cssText = 'margin-top:8px;opacity:.45;font-size:12px;';
        main.appendChild(ph);
      }
      row.appendChild(num);
      row.appendChild(main);
      return row;
    }

    let currentUrl = '';

    async function render() {
      steps.innerHTML = '';
      addrBox.style.display = 'none';
      const s = await window.app.remoteAccess.status().catch(() => null);
      if (!s || s.ok === false) {
        statusBox.textContent = '读取失败：' + ((s && s.error) || '插件未响应');
        return;
      }
      const t = s.tunnel || {};
      const stateText = t.healthy ? '✅ 已连通' : (t.ssh ? '⏳ 连接中…' : '❌ 未连接');
      const keeperText = t.keeper ? '运行中' : '未运行';
      statusBox.textContent = '隧道守护：' + keeperText + '　|　隧道连接：' + stateText
        + '　|　中转服务器：' + (s.server && s.server.host ? s.server.host : '—');
      currentUrl = (s.access && s.access.url) || '';
      if (currentUrl) {
        addrBox.textContent = currentUrl;
        addrBox.style.display = 'block';
      }

      let wgImg = '';
      let qrImg = '';
      try { wgImg = await window.app.remoteAccess.guideImage(); } catch (e) { wbWarn(e) }
      try { qrImg = await window.app.remoteAccess.qr(); } catch (e) { wbWarn(e) }

      steps.appendChild(addStep(1, '手机装好 WireGuard，扫码导入隧道',
        '打开 WireGuard App → 右下角「+」→ 扫描二维码，扫下面这张。这是本机专用配置，只让 <内网IP>/24 的流量走隧道，不影响手机其它上网。', wgImg));
      steps.appendChild(addStep(2, '打开隧道开关，再扫这张打开 DSH',
        '二维码里带着当前登录令牌，第一次必须用它扫（之后长期免登录，Cookie 10 年，直接访问 ' + ((s.access && s.access.plainUrl) || 'http://<内网IP>:13080') + ' 即可）。', qrImg));
      steps.appendChild(addStep(3, '建议「添加到主屏幕」',
        '手机浏览器菜单 → 添加到主屏幕；之后像 App 一样一点就开，还能直接让我操作这台电脑。', ''));
    }

    actions.appendChild(mkBtn('复制访问地址', () => {
      const u = currentUrl;
      if (!u) { tip.textContent = '暂时没有拿到访问地址（DSH 可能刚启动）。'; return; }
      navigator.clipboard.writeText(u).then(
        () => { tip.textContent = '✅ 访问地址已复制到剪贴板'; },
        () => { tip.textContent = '复制失败，请长按上方地址手动复制'; });
    }));
    actions.appendChild(mkBtn('刷新二维码', async () => {
      tip.textContent = '正在按最新令牌重新生成二维码…';
      const r = await window.app.remoteAccess.action('refresh').catch(() => null);
      tip.textContent = (r && r.ok) ? '✅ 二维码已按最新令牌刷新' : '刷新失败：' + ((r && r.error) || '插件未响应');
      render();
    }));
    actions.appendChild(mkBtn('重启隧道', async () => {
      tip.textContent = '正在重启隧道…';
      const r = await window.app.remoteAccess.action('restart').catch(() => null);
      if (!r || !r.ok) {
        tip.textContent = '重启失败：' + ((r && r.error) || '插件未响应');
        return;
      }
      // 硬断开后服务器最长约 45 秒才回收旧会话，这里轮询到真正恢复为止（最多 60 秒）
      tip.textContent = '⏳ 已断开，守护进程正在重连…';
      render();
      const t0 = Date.now();
      const timer = setInterval(async () => {
        const sec = Math.round((Date.now() - t0) / 1000);
        const s = await window.app.remoteAccess.status().catch(() => null);
        if (s && s.tunnel && s.tunnel.healthy) {
          clearInterval(timer);
          tip.textContent = '✅ 隧道已恢复（用时 ' + sec + ' 秒）';
          render();
        } else if (sec >= 60) {
          clearInterval(timer);
          tip.textContent = '⚠️ 已等 60 秒仍未恢复，请点「刷新二维码」再看状态；仍不通就重启工作台。';
        } else {
          tip.textContent = '⏳ 正在重连…已等 ' + sec + ' 秒（服务器回收旧会话最长约 45 秒，属正常）';
        }
      }, 3000);
    }));

    render();
  });
}

// ---------- 设置弹窗：内嵌 Harness 原生设置（通用 / 模型 / 插件） ----------
async function showSettings() {
  openModal('设置', (body) => {
    // 设置面板需要更宽的空间
    const mask = document.getElementById('modal-mask');
    const modal = mask ? mask.querySelector('.modal') : null;
    if (modal) modal.classList.add('set-modal');
    body.classList.add('set-modal-body');
    const msg = mkEl('div', 'stat-sub', '正在打开 Harness 原生设置…');
    body.appendChild(msg);
    const load = async () => {
      try {
        const url = await window.app.getHarnessUrl();
        if (!url) { msg.textContent = 'Harness 引擎尚未就绪，请稍后重试。'; return; }
        body.innerHTML = '';
        const wv = document.createElement('webview');
        wv.className = 'set-wv';
        wv.setAttribute('partition', 'persist:harness');   // 与主界面同一会话
        wv.setAttribute('src', url);
        body.appendChild(wv);
        // 注入：先隐藏整页首帧（避免闪现 Harness 主界面），打开原生设置面板并撑满整个视口后显示
        const INJECT = `(() => {
          try {
            const root = document.documentElement;
            const show = () => { try { root.style.removeProperty('opacity'); } catch (e) { wbWarn(e) } };
            // 触发按钮：0.2.1-alpha.4 起 aria-label 走本地化 t('trigger')，写死的「设置」可能失配
            // ⇒ 三级退化：精确 label → 标签含"设置/Settings/偏好"的 → 任意 aria-haspopup=dialog 的按钮
            const pickTrigger = () => {
              const exact = document.querySelector('button[aria-haspopup="dialog"][aria-label="设置"]')
                || document.querySelector('button[aria-haspopup="dialog"][aria-label="Settings"]');
              if (exact) return exact;
              const all = Array.prototype.slice.call(document.querySelectorAll('button[aria-haspopup="dialog"]'));
              const hit = all.filter((b) => /设置|settings|偏好|preferences/i.test(
                (b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '')));
              return hit[0] || all[0] || null;
            };
            const btn = pickTrigger();
            if (btn && btn.getAttribute('aria-expanded') !== 'true') { try { btn.click(); } catch (e) { wbWarn(e) } }
            // 设置面板：[role=dialog][aria-modal=true]，全视口 overlay 内居中
            const stretch = () => {
              const panel = document.querySelector('[role="dialog"][aria-modal="true"]');
              if (!panel) return false;
              panel.style.setProperty('width', '100vw', 'important');
              panel.style.setProperty('height', '100vh', 'important');
              panel.style.setProperty('max-width', '100vw', 'important');
              panel.style.setProperty('max-height', '100vh', 'important');
              panel.style.setProperty('border-radius', '0', 'important');
              const ov = panel.parentElement;
              if (ov) {
                ov.style.setProperty('align-items', 'stretch', 'important');
                ov.style.setProperty('justify-content', 'stretch', 'important');
                ov.style.setProperty('z-index', '999999', 'important');
              }
              return true;
            };
            if (stretch()) { show(); return true; }   // 面板已在 → 只显示不隐藏
            // 连触发按钮都没找到 ⇒ ⛔ 绝不黑屏：把引擎主界面原样露出来（用户可自己点设置）
            if (!btn) { show(); return false; }
            // 面板未出现：隐藏首帧（用户看不到主界面闪现），轮询直到面板出现再显示
            root.style.setProperty('opacity', '0', 'important');
            // 兜底：1.5s 还没开 ⇒ 试一次 Ctrl+, （引擎设置面板自带的快捷键）
            const shortcut = () => {
              try {
                const ev = { key: ',', code: 'Comma', ctrlKey: true, bubbles: true };
                document.dispatchEvent(new KeyboardEvent('keydown', ev));
                window.dispatchEvent(new KeyboardEvent('keydown', ev));
              } catch (e) { wbWarn(e) }
            };
            let n = 0;
            const t = setInterval(() => {
              const ok = stretch();
              if (!ok && n === 10) shortcut();
              if (ok || ++n > 40) { clearInterval(t); show(); }   // 6s 兜底显示，避免永久空白
            }, 150);
            return true;
          } catch (e) { return false; }
        })()`;
        const tryInject = () => {
          try {
            if (wv && wv.executeJavaScript) wv.executeJavaScript(INJECT).catch(() => { /* ignore */ });
          } catch (e) { wbWarn(e) }
        };
        wv.addEventListener('dom-ready', tryInject);
        // SPA 渲染侧栏需要时间，轮询注入最多 20 秒
        let tries = 0;
        const timer = setInterval(() => {
          tryInject();
          if (++tries > 20) clearInterval(timer);
        }, 1000);
      } catch (e) {
        body.innerHTML = '';
        body.appendChild(mkEl('div', 'stat-sub', '打开设置失败：' + (e && e.message || e)));
      }
    };
    load();
  });
}

async function showModels() {
  openModal('模型与提供方', async (body) => {
    body.appendChild(mkEl('div', 'stat-sub', '正在读取模型配置…'));
    try {
      const r = await window.app.models.list();
      body.innerHTML = '';
      const info = mkEl('div', 'modal-note');
      info.appendChild(mkEl('div', 'modal-note-line', '📁 配置存储：' + r.settingsPath + '（项目文件夹，未落 C 盘）'));
      body.appendChild(info);
      // 平台控制台：和「工具」弹窗同一份卡片（千问 / 火山方舟 / DeepSeek）
      if (await loadModelPlatforms(true)) renderPlatformCards(body);
      // 当前默认模型
      const def = mkEl('div', 'mdl-default');
      def.appendChild(mkEl('div', 'mdl-def-label', '当前默认模型'));
      def.appendChild(mkEl('div', 'mdl-def-val',
        (r.default && r.default.model || '—') + (r.default && r.default.provider ? '  @ ' + r.default.provider : '')));
      body.appendChild(def);
      if (!r.providers.length) body.appendChild(mkEl('div', 'stat-sub', '未发现自定义提供方（内置 deepseek-official 始终可用）。'));
      r.providers.forEach(p => {
        const card = mkEl('div', 'mdl-card');
        const top = mkEl('div', 'plg-top');
        top.appendChild(mkEl('span', 'plg-name', p.displayName || p.id));
        top.appendChild(mkEl('span', 'tag ' + (p.apiKeySet ? 'ok' : 'warn'),
          p.apiKeySet ? '密钥已配置' : '密钥未设置'));
        card.appendChild(top);
        const meta = mkEl('div', 'mdl-meta');
        meta.appendChild(mkEl('div', 'mdl-meta-line', '提供方 ID：' + p.id));
        if (p.baseURL) meta.appendChild(mkEl('div', 'mdl-meta-line', 'BaseURL：' + p.baseURL));
        if (p.apiKeyEnv) meta.appendChild(mkEl('div', 'mdl-meta-line', '密钥环境变量：' + p.apiKeyEnv));
        meta.appendChild(mkEl('div', 'mdl-meta-line', '模型数量：' + p.models.length));
        card.appendChild(meta);
        const chips = mkEl('div', 'mdl-chips');
        (p.models || []).slice(0, 15).forEach(m => chips.appendChild(mkEl('span', 'mdl-chip', m)));
        if (p.models.length > 15) chips.appendChild(mkEl('span', 'mdl-chip dim', '…共 ' + p.models.length + ' 个'));
        card.appendChild(chips);
        body.appendChild(card);
      });
    } catch (e) {
      body.innerHTML = '';
      body.appendChild(mkEl('div', 'stat-sub', '读取失败: ' + (e && e.message || e)));
    }
  });
}

// ---------- 自定义标题栏：窗口控制 + 刷新 + 插件/模型 ----------
function initTitlebar() {
  document.getElementById('btn-refresh').addEventListener('click', reloadScene);

// 外部刷新通道（main.js 的 data/reload-panels.cmd）用：把热更新挂成全局钩子，
// 主进程 executeJavaScript 万一够不到闭包里的名字，还能走这个。
window.__dshReloadScene = reloadScene;
  // 2026-10-16：给顶栏状态区一个"跳到某个场景"的入口（用户：「待办点击要跳转才行 不然我也不知道在哪」）。
  // 复用渲染层自己的 currentTab + loadScenario（不新造机制）；找不到就返回 false，调用方会退化成"打开出处文件"。
  window.__dshGotoScene = function (id) {
    try {
      if (!id) return false;
      currentTab = id;
      showView('scenario');   // 2026-11-18：从引擎视图跳场景时也要把场景视图真的切出来（否则只在后台建好了没人看见）
      Promise.resolve(loadScenario(id)).catch(function () { /* ignore */ });
      return true;
    } catch (e) { return false; }
  };
  const btnRemote = document.getElementById('btn-remote');
  if (btnRemote) btnRemote.addEventListener('click', showRemoteAccess);
  // 2026-10-16 用户要求删掉顶栏「设置」按钮（改从主界面进设置，那个弹窗"一直跳来跳去"）
  // ⇒ 这里**必须判空**：元素不存在时直接 addEventListener 会抛错，把后面所有按钮的绑定一起带崩。
  const bsBtn = document.getElementById('btn-settings');
  if (bsBtn) bsBtn.addEventListener('click', showSettings);
  document.getElementById('btn-plugins').addEventListener('click', showPlugins);
  document.getElementById('btn-skills').addEventListener('click', showSkills);
  document.getElementById('btn-tools').addEventListener('click', showTools);
  document.getElementById('btn-models').addEventListener('click', showModels);
  document.getElementById('modal-close').addEventListener('click', closeModal);
  document.getElementById('modal-mask').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeModal();
  });
  document.getElementById('btn-min').addEventListener('click', () => window.app.minimize());
  const btnMax = document.getElementById('btn-max');
  btnMax.addEventListener('click', async () => {
    const max = await window.app.toggleMaximize();
    btnMax.textContent = max ? '❐' : '□';
  });
  document.getElementById('btn-close').addEventListener('click', () => window.app.close());
  // 窗口最大化状态变化时更新图标
  window.addEventListener('resize', async () => {
    const max = await window.app.isMaximized();
    btnMax.textContent = max ? '❐' : '□';
  });
}

function setStatus(text, busy) {
  document.getElementById('status-text').textContent = text;
  document.getElementById('status-dot').className = 'status-dot' + (busy ? ' busy' : '');
}

// ---------- 外观切换：浅色（默认）/ 深色 / 跟随系统（同 DSH 自带设置的三档） ----------
// 2026-11-10：全量视觉重设计（Vercel / Linear 极简无边框）后，默认画布改成浅色 #fafafa。
// 老版本的键 `guiTheme` 只有 dark（当时的默认）/ light / system 三种值 ⇒ 用 v2 键迁移一次：
//   light / system 原样保留（那是用户真选过的），dark 与空值落到新的浅色默认。
var THEME_KEY = 'guiTheme.v2';
var THEME_MIGRATE_KEY = 'guiTheme.v2.migrated';
function migrateThemeKey() {
  try {
    if (localStorage.getItem(THEME_MIGRATE_KEY)) return;
    const legacy = localStorage.getItem('guiTheme');
    const next = (legacy === 'light' || legacy === 'system') ? legacy : 'light';
    if (!localStorage.getItem(THEME_KEY)) localStorage.setItem(THEME_KEY, next);
    localStorage.setItem(THEME_MIGRATE_KEY, '1');
  } catch (e) { wbWarn(e) }
}
function currentThemeMode() {
  const v = localStorage.getItem(THEME_KEY);
  return (v === 'dark' || v === 'light' || v === 'system') ? v : 'light';
}
function applyTheme(mode) {
  const light = window.matchMedia('(prefers-color-scheme: light)').matches;
  const resolved = mode === 'system' ? (light ? 'light' : 'dark') : mode;
  document.documentElement.dataset.theme = resolved;
  // 皮肤令牌按深浅重铺（2026-12-03）：skins.js 是唯一真源，深浅只是选它的哪一套
  try { if (window.__wbSkins) window.__wbSkins.refresh(); } catch (e) { wbWarn(e) }
  const btn = document.getElementById('btn-theme');
  if (btn) {
    btn.textContent = resolved === 'light' ? '☀️' : '🌙';
    btn.title = '外观：' + (mode === 'system' ? '跟随系统' : (mode === 'dark' ? '深色' : '浅色'))
      + '（当前 ' + (resolved === 'light' ? '浅色' : '深色') + '）';
  }
  // 同步窗口底色，避免浅色下缩放/重绘闪黑；颜色跟当前皮肤的画布走
  try {
    if (window.app.theme && window.app.theme.setWindowBg) {
      const core = window.__wbSkins ? window.__wbSkins.current().core : null;
      window.app.theme.setWindowBg(core ? core.canvas : (resolved === 'light' ? '#e9e6df' : '#171614'));
    }
  } catch (e) { wbWarn(e) }
}
function initTheme() {
  const btn = document.getElementById('btn-theme');
  if (!btn) return;
  migrateThemeKey();
  let menu = null;
  function closeMenu() {
    if (menu) { menu.remove(); menu = null; document.removeEventListener('click', onDoc, true); }
  }
  function onDoc(e) { if (menu && !menu.contains(e.target) && e.target !== btn) closeMenu(); }
  const openMenu = () => {
    closeMenu();
    menu = mkEl('div', 'theme-menu');
    [['dark', '🌙', '深色'], ['light', '☀️', '浅色'], ['system', '🌗', '跟随系统']].forEach((it) => {
      const b = mkEl('button', 'theme-item' + (currentThemeMode() === it[0] ? ' on' : ''));
      b.appendChild(mkEl('span', 'theme-item-ico', it[1]));
      b.appendChild(mkEl('span', 'theme-item-txt', it[2]));
      b.addEventListener('click', () => {
        localStorage.setItem(THEME_KEY, it[0]);
        applyTheme(it[0]);
        closeMenu();
      });
      menu.appendChild(b);
    });
    // 2026-12-03：底部补「皮肤」入口 —— 「外观」本来就该能换整套材质。
    //   点一下等于点顶栏 🎨（skins.js 的 btn-skin），不在这里重复实现一套 picker。
    var skinEntry = mkEl('button', 'theme-item theme-item-skin');
    skinEntry.type = 'button';
    skinEntry.appendChild(mkEl('span', 'theme-item-ico', '🎨'));
    skinEntry.appendChild(mkEl('span', 'theme-item-txt', '皮肤（雾墨 / 经典 / 青玉）'));
    skinEntry.addEventListener('click', function (ev) {
      ev.stopPropagation();
      closeMenu();
      var sb = document.getElementById('btn-skin');
      if (sb) sb.click();
    });
    menu.appendChild(skinEntry);
    document.body.appendChild(menu);
    // 2026-12-03 修「⋯ 里的外观点了没反应」：btn-theme 被 .tb-moved 设成 display:none 之后
    //   getBoundingClientRect() 全是 0，菜单会被算到 (top 5, right 窗口宽) 直接飞出屏幕。
    //   按钮不可见时退到右上角（⋯ 所在位置），菜单就出现在用户点的地方。
    var r = btn.getBoundingClientRect();
    if (!r.width) r = { bottom: 46, right: window.innerWidth - 12 };
    menu.style.top = (r.bottom + 5) + 'px';
    menu.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
    setTimeout(() => document.addEventListener('click', onDoc, true), 0);
  };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (menu) closeMenu(); else openMenu();
  });
  // 跟随系统：系统深浅色切换时实时生效
  const mq = window.matchMedia('(prefers-color-scheme: light)');
  const onSys = () => { if (currentThemeMode() === 'system') applyTheme('system'); };
  if (mq.addEventListener) mq.addEventListener('change', onSys);
  else if (mq.addListener) mq.addListener(onSys);
  applyTheme(currentThemeMode());
  // 2026-12-03：兜底补建顶栏 🎨（skins.js 的 mountPicker 走 DOMContentLoaded，
  //   外壳这边已经确定 DOM 就绪；幂等，已存在就直接返回）
  try { if (window.__wbSkinPicker) window.__wbSkinPicker(); } catch (e) { wbWarn(e) }
}

// ---------- 余额实时显示（DeepSeek 平台；密钥只在主进程，渲染层只拿数值） ----------
// 显示在底部场景栏右侧；点击打开「账户余额」面板，悬停只作快速预览。
// 2026-12-03 改版：胶囊加上「余额」标签与展开箭头；面板按「DeepSeek 主余额 / 其他平台 / API 折叠」分层。
function initBalance() {
  const chips = Array.from(document.querySelectorAll('.balance-chip'));
  if (!chips.length || !window.app.balance) return;
  let lastView = null;
  let hideTimer = null;
  let hovering = false;
  let pinned = false;
  let activeChip = null;
  let openSeq = 0;
  let focusGuard = false;
  const pop = ensureBalancePop();

  const setChipText = (chip, txt) => {
    const v = chip.querySelector('.bc-v');
    if (v) v.textContent = txt;
    else chip.textContent = txt;
  };

  const paint = (v) => {
    lastView = v;
    chips.forEach((chip) => {
      chip.classList.remove('ok', 'low', 'err');
      chip.removeAttribute('title');   // 原生 tooltip 会和面板叠两层
      if (!v) {
        setChipText(chip, '¥ …');
        chip.setAttribute('aria-label', '账户余额加载中 · 点击打开模型平台面板');
        return;
      }
      if (v.ok) {
        const sym = moneySym(v.currency);
        setChipText(chip, sym + v.total);
        chip.classList.add('ok');
        if (Number(v.total) <= 5) chip.classList.add('low');
        chip.setAttribute('aria-label', 'DeepSeek 余额 ' + sym + v.total
          + '（充值 ' + v.toppedUp + ' · 赠送 ' + v.granted + '）'
          + (v.isAvailable ? '' : ' · 账户余额不足')
          + ' · 点击打开模型平台面板');
      } else {
        setChipText(chip, '--');
        chip.classList.add('err');
        chip.setAttribute('aria-label', '余额获取失败：' + (v.err || '未知错误') + ' · 点击打开模型平台面板');
      }
    });
    if (pop && !pop.hidden) {
      if (!fillBalanceRow(pop, lastView)) renderBalancePop(pop, lastView);
      if (pop._chip) positionBalancePop(pop, pop._chip);   // 错误提示出现/消失会改高度，重新贴回胶囊
    }
  };
  window.__dshPaintBalance = paint;

  const openPanel = (chip, pin) => {
    if (!pop) return;
    activeChip = chip;
    pop._chip = chip;
    if (pin) pinned = true;
    hovering = true;
    clearTimeout(hideTimer);
    const seq = ++openSeq;
    loadModelPlatforms().then(function () {
      if (seq !== openSeq) return;                 // 后一次打开已经接管：旧结果作废
      if (!pinned && !hovering) return;            // 取数期间鼠标已经离开：不再弹出来
      pop.hidden = false;
      pop.style.visibility = 'hidden';
      renderBalancePop(pop, lastView);
      positionBalancePop(pop, chip);
      pop.style.visibility = '';
      pop.classList.add('on');
      pop.classList.toggle('pinned', pinned);
      chips.forEach((c) => {
        c.classList.toggle('open', c === chip);
        c.setAttribute('aria-expanded', c === chip ? 'true' : 'false');
      });
      loadQwenBalance(!!pin);   // 点开钉住时强制取一次；悬停预览走 60 秒缓存
    }).catch(function (e) { wbWarn(e); });
  };

  const closePop = (force) => {
    if (!force && pinned) return;
    pinned = false;
    hovering = false;
    clearTimeout(hideTimer);
    if (!pop) return;
    pop.hidden = true;
    pop.classList.remove('on', 'pinned');
    chips.forEach((c) => {
      c.classList.remove('open');
      c.setAttribute('aria-expanded', 'false');
    });
  };
  BALANCE_POP_HIDE = function (force) { closePop(force === true); };

  const scheduleHide = () => {
    if (pinned) return;
    hovering = false;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(function () {
      if (!pop || pop.contains(document.activeElement)) return;   // 键盘焦点还在面板里：先别收
      if (!pinned) closePop(false);
    }, 240);
  };

  const onClick = (chip) => {
    if (pop.hidden) openPanel(chip, true);
    else if (!pinned) {                         // 悬停预览中点了胶囊：钉住，别一移开就没了
      pinned = true;
      pop.classList.add('pinned');
    } else closePop(true);
  };

  chips.forEach((chip) => {
    chip.addEventListener('click', function () { onClick(chip); });
    chip.addEventListener('mouseenter', function () { if (!pinned) openPanel(chip, false); });
    chip.addEventListener('mouseleave', scheduleHide);
    chip.addEventListener('focus', function () { if (!focusGuard && !pinned && pop.hidden) openPanel(chip, false); });
    chip.addEventListener('blur', scheduleHide);
  });

  if (pop) {
    pop.addEventListener('mouseenter', function () { hovering = true; clearTimeout(hideTimer); });
    pop.addEventListener('mouseleave', scheduleHide);
    pop.addEventListener('focusout', function () { setTimeout(scheduleHide, 0); });   // 焦点离开面板再收
  }

  // 点面板外 / Esc 收起（pinned 也一起收）
  document.addEventListener('mousedown', function (e) {
    if (!pop || pop.hidden) return;
    if (pop.contains(e.target)) return;
    if (chips.some(function (c) { return c.contains(e.target); })) return;
    closePop(true);
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !pop || pop.hidden) return;
    closePop(true);
    if (activeChip) {
      focusGuard = true;
      activeChip.focus();
      setTimeout(function () { focusGuard = false; }, 300);
    }
  });

  // 窗口缩放时还开着就重新贴回胶囊（底部 dock 高度会变）
  const reposition = () => {
    if (pop && !pop.hidden && (activeChip || chips[0])) positionBalancePop(pop, activeChip || chips[0]);
  };
  window.addEventListener('resize', reposition);
  if (window.app.balance.onUpdate) window.app.balance.onUpdate(paint);
  Promise.resolve(window.app.balance.get()).then(paint).catch(() => paint(null));
}

function showView(name) {
  // 切到引擎视图（场景 0）= 本地场景整屏退场：外挂真窗口这类东西必须收走，
  // 不然它会继续挂在已经看不见的面板位置上。
  // 这里只暂停、不销毁面板（面板里还有聊天 webview / 滚动位置，销毁一次就全丢，
  // 而用户只是切去看引擎）。真正回收仍归 loadScenario / trimStages 的 disposeStage。
  if (name === 'harness') {
    window.dispatchEvent(new CustomEvent('dsh:scene-view-hidden'));
    suspendActiveStage();     // 2026-11-18：bl/embed 等按 wb:scene-deactivate 暂停（避免后台播放/轮询）
  }
  harnessView.classList.toggle('active', name === 'harness');
  scenarioView.classList.toggle('active', name === 'scenario');
  // 视图切换后立刻校正一次 webview 的"停车"状态（不等 MutationObserver 的下一拍）
  try { if (window.__dshParkSync) window.__dshParkSync(); } catch (e) { wbWarn(e) }
}

// 场景 0：加载 Harness（带 token）
// 注意：引擎未就绪时不再直接返回空界面——保留加载页进度条，
// 引擎就绪后由 onHarnessReady 自动触发加载（原来必须手动点一次标签才会加载）。
// 2026-11-11 修「启动页永远停在 92%」：
//   引擎的「端口通」和「打印 token」是两步——webServer 先 listen，`dsh web: …?token=` 要等插件树加载 + 审计完才打印。
//   从前这里 !ready 直接 return，那次 harness:ready 被吞掉后**没人再调 loadHarness** ⇒ 永久停在 92%（用户只能点「立即进入」）。
//   现在：短轮询等 token（主进程侧每次询问也会先等 3s），10s 仍等不到就明确报失败 + 露出「重试」，不静默停住。
var HARNESS_READY_WAIT_MS = 10000;    // 引擎已报就绪后，最多再等 token 10s
var HARNESS_READY_RETRY_MS = 400;     // 重试间隔（每轮主进程内部先等 3s，所以实际节奏更慢）
var harnessLoadSeq = 0;                 // 初始化 / harness:ready 事件 / 点标签 都会调，只认最新那一次
// 引擎当前处在哪一阶段（init/check/spawn/wait/ready/error）——用来区分
// 「引擎根本没起来（该继续显示进度条）」和「引擎起来了但 token 没到（该报错让用户重试）」。
async function bootStageNow() {
  try { const v = await window.app.bootState(); return (v && v.stage) || ''; } catch (e) { return ''; }
}
async function waitHarnessReady() {
  const started = Date.now();
  for (;;) {
    let ok = false;
    try { ok = await window.app.isHarnessReady(); } catch (e) { ok = false; }
    if (ok) return true;
    // 引擎还没报「ready」⇒ 启动页进度条还在跑，这里不抢戏、不干等，直接交还
    if (await bootStageNow() !== 'ready') return false;
    if (Date.now() - started >= HARNESS_READY_WAIT_MS) return false;
    if (window.__bootPaint) {
      window.__bootPaint({
        stage: 'ui', pct: 94, text: '引擎已就绪，正在等 token…',
        detail: '已等待 ' + Math.round((Date.now() - started) / 1000) + 's（token 由引擎启动时随机生成）'
      });
    }
    await new Promise((r) => setTimeout(r, HARNESS_READY_RETRY_MS));
  }
}
async function loadHarness() {
  // 1. 等 token 到手（端口通 ≠ token 到手）
  const seq = ++harnessLoadSeq;
  const ready = await waitHarnessReady();
  if (seq !== harnessLoadSeq) return;      // 期间又有新的一次调用 ⇒ 旧结果作废
  if (!ready) {
    // 2a. 引擎自己都没就绪（冷启动早期 / 启动失败）⇒ 保持原样：进度条 / 引擎自己的失败态归启动页管
    if (await bootStageNow() !== 'ready') { setStatus('引擎启动中…', true); return; }
    // 2b. 引擎已就绪但 token 始终没到 ⇒ 明确报错 + 露出「重试」，不要停在 92% 假等待
    setStatus('引擎已就绪但取不到 token', false);
    if (window.__bootPaint) {
      window.__bootPaint({
        stage: 'error', pct: 100, text: '引擎已就绪，但取不到 token',
        detail: '已等 ' + Math.round(HARNESS_READY_WAIT_MS / 1000) + ' 秒仍没等到（引擎没打印 dsh web URL）· 可点「重试」或看 server.log'
      });
    }
    return;
  }
  // 3. 拿到带 token 的地址后才挂 webview
  const url = await window.app.getHarnessUrl();
  if (webview.getAttribute('src') !== url) {
    webview.setAttribute('src', url);
    setStatus('加载界面…', true);
    if (window.__bootPaint) window.__bootPaint({ stage: 'ui', pct: 94, text: '界面渲染中…', detail: 'Harness 前端正在渲染' });
    watchHarnessReady();          // 轮询等待 SPA 真正渲染（did-finish-load 太早）
  } else {
    setStatus('Harness 已连接', false);
    if (window.__bootFinish) window.__bootFinish();
  }
}

// 轮询 webview 内部：#root 渲染出真实 UI 才算加载完成（文档 did-finish-load 早于 SPA 渲染）
var harnessWatchTimer = null;
function watchHarnessReady() {
  if (harnessWatchTimer) return;
  const started = Date.now();
  let pct = 94;
  const PROBE = `(() => {
    try {
      const root = document.getElementById('root');
      if (!root || root.children.length === 0) return false;
      if (document.querySelector('[data-side="sidebar"]') || document.querySelector('[data-chat-flow]') || document.querySelector('[data-phase]')) return true;
      const txt = (root.innerText || '').trim();
      return txt.length > 20;
    } catch (e) { return false; }
  })()`;
  harnessWatchTimer = setInterval(async () => {
    const elapsed = Date.now() - started;
    let ok = false;
    try { ok = await webview.executeJavaScript(PROBE); } catch (e) { ok = false; }
    if (ok) {
      clearInterval(harnessWatchTimer);
      harnessWatchTimer = null;
      setStatus('Harness 已连接', false);
      if (window.__bootFinish) window.__bootFinish();
      return;
    }
    // 进度条继续爬（94 → 99），让等待有感；12 秒兜底直接进入，避免一直卡在加载页
    if (pct < 99) {
      pct = Math.min(99, pct + 1);
      if (window.__bootPaint) window.__bootPaint({ stage: 'ui', pct: pct, text: '界面渲染中…', detail: '已等待 ' + Math.round(elapsed / 1000) + 's（可点「立即进入」）' });
    }
    if (elapsed > 12000) {
      clearInterval(harnessWatchTimer);
      harnessWatchTimer = null;
      if (window.__bootFinish) window.__bootFinish();
    }
  }, 400);
}

// 立即进入：重设 src 强制重新加载 + 立刻收起加载页（等同"切走再切回来"）
async function forceEnterHarness() {
  try {
    if (harnessWatchTimer) { clearInterval(harnessWatchTimer); harnessWatchTimer = null; }
    setStatus('Harness 已连接', false);
    if (window.__bootFinish) window.__bootFinish();
    const url = await window.app.getHarnessUrl();
    if (url) webview.setAttribute('src', url);
  } catch (e) { wbWarn(e) }
}

// ---------- 启动加载页：引擎启动进度（分阶段 + 炫酷进度条 + 失败可重试） ----------
function initBoot() {
  const overlay = document.getElementById('boot-overlay');
  if (!overlay) return;
  const bar = document.getElementById('boot-bar-in');
  const stage = document.getElementById('boot-stage');
  const pctEl = document.getElementById('boot-pct');
  const detail = document.getElementById('boot-detail');
  const retry = document.getElementById('boot-retry');
  const refresh = document.getElementById('boot-refresh');
  const download = document.getElementById('boot-download');
  const pick = document.getElementById('boot-pick');
  const hint = document.getElementById('boot-hint');
  let curPct = 0;

  const paint = (v) => {
    if (!v) return;
    const missing = v.stage === 'engine-missing';
    const installing = v.stage === 'engine-download' || v.stage === 'engine-install';
    overlay.classList.toggle('err', v.stage === 'error');
    // 首启装配阶段（0%）与失败重来：进度条要回到 0，不能沿用上一次的 92%
    if (missing && !v.pct) { curPct = 0; bar.style.width = '0%'; pctEl.textContent = '0%'; }
    if (typeof v.pct === 'number' && v.pct > curPct) {
      curPct = v.pct;
      bar.style.width = curPct + '%';
      pctEl.textContent = curPct + '%';
    }
    if (v.text) stage.textContent = v.text;
    if (v.detail) detail.textContent = v.detail;
    retry.style.display = (v.stage === 'error') ? '' : 'none';
    // 缺引擎时只留「下载引擎」一个动作；下载中连「立即进入」也收起来（进去也没有引擎界面）
    refresh.style.display = (missing || installing) ? 'none' : '';
    if (download) {
      download.style.display = missing ? '' : 'none';
      download.textContent = /失败/.test(v.text || '') ? '⬇ 重新下载引擎' : '⬇ 下载引擎（约 136 MB）';
    }
    if (pick) pick.style.display = missing ? '' : 'none';
    if (hint) {
      hint.textContent = (missing || installing)
        ? '安装器同目录的 引擎-*.tar.gz 会随安装拷入并在首启自动装载；没有的话可下载引擎，或选本地引擎包'
        : '首次启动较慢；点「立即进入」可直接进入界面（等同切场景再切回来）';
    }
  };
  window.__bootPaint = paint;
  // 引擎/界面就绪 → 100% 并淡出
  window.__bootFinish = () => {
    curPct = 100;
    bar.style.width = '100%';
    pctEl.textContent = '100%';
    stage.textContent = '已就绪';
    overlay.classList.add('hide');
  };

  if (window.app.onBootProgress) window.app.onBootProgress(paint);
  if (window.app.bootState) Promise.resolve(window.app.bootState()).then(paint).catch(() => { /* ignore */ });

  // 「⟳ 立即进入」：任何阶段都能点，点了马上进入界面
  if (refresh) refresh.addEventListener('click', forceEnterHarness);

  retry.addEventListener('click', () => {
    overlay.classList.remove('err');
    retry.style.display = 'none';
    stage.textContent = '正在重试启动…';
    detail.textContent = '—';
    Promise.resolve(window.app.bootRetry()).catch(() => { /* ignore */ });
  });

  // 首启「下载引擎」：主进程负责 下载 → sha256 → 解包 → 启动，进度仍走 boot:progress
  if (download) download.addEventListener('click', () => {
    overlay.classList.remove('err');
    download.style.display = 'none';
    stage.textContent = '正在连接下载源…';
    detail.textContent = '—';
    Promise.resolve(window.app.engineDownload()).then((r) => {
      if (!r || r.ok === false) {
        // 失败原因已由 boot:progress 写成 engine-missing；这里只兜底把按钮露出来
        download.style.display = '';
        if (r && r.err) detail.textContent = r.err;
      }
    }).catch((e) => {
      download.style.display = '';
      detail.textContent = (e && e.message) || String(e);
    });
  });

  // 没有下载源 / 内网离线：直接选本机引擎包（主进程仍走 sha256 + 解包 + 替换）
  if (pick) pick.addEventListener('click', () => {
    overlay.classList.remove('err');
    pick.style.display = 'none';
    stage.textContent = '请选择引擎包…';
    detail.textContent = '—';
    Promise.resolve(window.app.enginePickLocal()).then((r) => {
      if (!r || r.canceled) { pick.style.display = ''; stage.textContent = '未检测到 DSH 引擎'; return; }
      if (r.ok === false) {
        pick.style.display = '';
        stage.textContent = '本地引擎包安装失败';
        if (r.err) detail.textContent = r.err;
      }
    }).catch((e) => {
      pick.style.display = '';
      detail.textContent = (e && e.message) || String(e);
    });
  });
}
